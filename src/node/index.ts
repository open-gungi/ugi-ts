import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { type Connection, encode, GRACE_MS, type Receiver } from "../connection.js";
import { LineReader } from "../lines.js";
import { type ConnectOptions, openSession, type Session } from "../session.js";

export interface StartOptions extends ConnectOptions {
  /** The folder in which the engine is started. By default that of this program. */
  readonly cwd?: string | undefined;
  /** The environment of the engine. By default that of this program. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** Is given what the engine writes to standard error, piece by piece. */
  readonly onStderr?: ((text: string) => void) | undefined;
}

class ProgramConnection implements Connection {
  readonly #engine: ChildProcessWithoutNullStreams;
  readonly #gone: Promise<number | null>;
  #deadline: NodeJS.Timeout | undefined;

  constructor(engine: ChildProcessWithoutNullStreams) {
    this.#engine = engine;
    engine.on("error", () => {
      // It could not be killed, and there is nothing else to do.
    });
    this.#gone = new Promise((resolve) => {
      // This comes after the end of the program, when all that it wrote has been read.
      engine.once("close", (code) => {
        clearTimeout(this.#deadline);
        resolve(code);
      });
    });
  }

  open(receiver: Receiver): void {
    const engine = this.#engine;
    const lines = new LineReader(receiver);
    engine.stdout.on("data", (bytes: Buffer) => lines.push(bytes));
    engine.once("close", (code, signal) => {
      receiver.ended(`the engine ended with ${signal ?? `code ${code}`}`, code);
    });

    // Each of these is the beginning of the end. What is left, such as a program that the engine has
    // started and that holds its pipes open, gets no more time than after close().
    const end = (): void => {
      this.close();
    };
    engine.stdin.on("error", end);
    engine.stdout.once("end", end);
    engine.once("exit", end);
  }

  send(message: object): void {
    this.#engine.stdin.write(`${encode(message)}\n`);
  }

  close(): Promise<number | null> {
    const { stdin, stdout, stderr } = this.#engine;
    stdin.end();
    this.#deadline ??= setTimeout(() => {
      this.#engine.kill("SIGKILL");
      stdout.destroy();
      stderr.destroy();
    }, GRACE_MS);
    return this.#gone;
  }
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
