import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { type Connection, encode, GRACE_MS, type Receiver } from "../connection.js";
import type { Exit } from "../errors.js";
import { LineReader } from "../lines.js";
import { type ConnectOptions, openSession, type Session } from "../session.js";

/** An engine that has ended may have written something before, which is read for at most this long. */
const LAST_WORDS_MS = 1000;

export interface StartOptions extends ConnectOptions {
  /** The folder in which the engine is started. By default that of this program. */
  readonly cwd?: string | undefined;
  /** The environment of the engine. By default that of this program. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /**
   * Is given what the engine writes to standard error, piece by piece. An error that it throws is an uncaught
   * exception, and changes nothing for the engine and the session.
   */
  readonly onStderr?: ((text: string) => void) | undefined;
}

class ProgramConnection implements Connection {
  readonly #engine: ChildProcessWithoutNullStreams;
  readonly #gone: Promise<Exit>;
  #deadline: NodeJS.Timeout | undefined;
  #killed = false;

  constructor(engine: ChildProcessWithoutNullStreams) {
    this.#engine = engine;
    engine.on("error", () => {
      // It could not be killed, and there is nothing else to do.
    });
    this.#gone = new Promise((resolve) => {
      // This comes after the end of the program, when all that it wrote has been read.
      engine.once("close", (code, signal) => {
        clearTimeout(this.#deadline);
        resolve(this.#exit(code, signal));
      });
    });
  }

  #exit(code: number | null, signal: string | null): Exit {
    return code ?? (this.#killed ? null : signal);
  }

  open(receiver: Receiver): void {
    const engine = this.#engine;
    const lines = new LineReader(receiver);
    engine.stdout.on("data", (bytes: Buffer) => lines.push(bytes));
    engine.once("close", (code, signal) => {
      const exit = this.#exit(code, signal);
      receiver.ended(howItEnded(exit), exit);
    });

    // An engine that no longer reads or no longer writes gets no more time than after close().
    const end = (): void => {
      this.close();
    };
    engine.stdin.on("error", end);
    engine.stdout.once("end", end);
    // A program that the engine has started may hold its pipes open for as long as it likes.
    engine.once("exit", () => {
      clearTimeout(this.#deadline);
      this.#deadline = setTimeout(() => this.#closePipes(), LAST_WORDS_MS);
    });
  }

  send(message: object): void {
    this.#engine.stdin.write(`${encode(message)}\n`);
  }

  close(): Promise<Exit> {
    this.#engine.stdin.end();
    this.#deadline ??= setTimeout(() => {
      this.#killed = this.#engine.kill("SIGKILL");
      this.#closePipes();
    }, GRACE_MS);
    return this.#gone;
  }

  #closePipes(): void {
    this.#engine.stdout.destroy();
    this.#engine.stderr.destroy();
  }
}

function howItEnded(exit: Exit): string {
  if (exit === null) return "the engine closed its input or its output, and had to be killed";
  return typeof exit === "number"
    ? `the engine ended with code ${exit}`
    : `the engine was ended by ${exit}`;
}

/**
 * Starts an engine that is a program, and opens a session with it. No shell is involved: the arguments
 * reach the engine as they are given. Fails with the error of the system if the program cannot be started.
 */
export async function start(
  command: string,
  args: readonly string[] = [],
  { cwd, env, onStderr, ...options }: StartOptions = {},
): Promise<Session> {
  const engine = spawn(command, args, { cwd, env, shell: false, stdio: "pipe", windowsHide: true });
  await once(engine, "spawn");
  engine.stderr.setEncoding("utf8");
  if (onStderr) engine.stderr.on("data", onStderr);
  else engine.stderr.resume();
  return await openSession(new ProgramConnection(engine), options);
}
