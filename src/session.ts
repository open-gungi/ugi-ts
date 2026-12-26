/// <reference lib="esnext.disposable" preserve="true" />
import * as check from "./check.js";
import type { Connection, Receiver, Source } from "./connection.js";
import { EngineError, type Exit, SessionError } from "./errors.js";
import type {
  ClientInfo,
  Clock,
  Error as ErrorObject,
  InitializeResult,
  LegalMovesResult,
  Position,
  ProgressParams,
  Rules,
  SearchParams,
  SearchResult,
  SetOptionsParams,
  StopResult,
  Ugi,
} from "./generated/types.js";
import { type Progress, ProgressQueue } from "./progress.js";

export interface CallOptions {
  /** After so many milliseconds without an answer the call fails with the reason `timeout`. */
  readonly timeoutMs?: number | undefined;
}

export interface ConnectOptions extends CallOptions {
  /** What the engine is told about this program. */
  readonly client?: ClientInfo | undefined;
}

export interface SearchOptions extends CallOptions {
  /** Gives the search up: the engine is told to stop, and `result` fails with the reason of the signal. */
  readonly signal?: AbortSignal | undefined;
}

export interface StopOptions extends CallOptions {
  /** With `true` the search ends with the error `cancelled` instead of the best move so far. */
  readonly discard?: boolean | undefined;
}

type Params<M extends check.Method> = Ugi[M]["params"];
type Result<M extends check.Method> = Ugi[M]["result"];

interface Message {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

/** A request without an answer. */
interface Call {
  readonly method: check.Method;
  readonly progress: ProgressQueue | undefined;
  /** Keeps the session object from being collected while the program waits for this call. */
  session: Session | undefined;
  resolve(result: unknown): void;
  reject(error: unknown): void;
}

interface RequestOptions extends SearchOptions {
  readonly session?: Session;
  readonly progress?: ProgressQueue;
}

/** Timers cannot wait any longer than this, which is 24 days. */
const LONGEST_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * What goes on between a session and its connection. The connection knows only this object and not the
 * `Session`, so that a session which the program has forgotten can be collected, and its engine ended.
 */
class Core implements Receiver {
  readonly #connection: Connection;
  readonly #calls = new Map<unknown, Call>();
  #lastId = 0;
  #greeted = false;
  #over: SessionError | undefined;
  #gone: Promise<Exit> = Promise.resolve(null);

  constructor(connection: Connection) {
    this.#connection = connection;
    connection.open(this);
  }

  request<M extends check.Method>(
    method: M,
    params: Params<M>,
    { session, progress, signal, timeoutMs }: RequestOptions = {},
  ): { readonly id: number; readonly answer: Promise<Result<M>> } {
    const id = ++this.#lastId;
    const { promise: answer, resolve, reject } = Promise.withResolvers<Result<M>>();
    const call: Call = {
      method,
      progress,
      session,
      resolve: (result) => resolve(result as Result<M>),
      reject,
    };

    // The call stays in the table, so that a late answer is still known for one.
    const giveUp = (reason: unknown): void => {
      reject(reason);
      if (method === "search") {
        this.request("stop", { search: id, discard: true });
      }
    };
    const abort = (): void => giveUp(signal?.reason);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      progress?.end();
      call.session = undefined;
    };
    // After this, a failure that nobody looks at is no unhandled rejection. Where it should be one, an async
    // method passes the answer on.
    answer.then(settled, settled);

    try {
      if (this.#over) throw this.#over;
      signal?.throwIfAborted();
      const problem = check.params[method](params);
      if (problem !== undefined) throw new TypeError(`${method}: params${problem}`);
      const message = { jsonrpc: "2.0", id, method, params };
      const flaw = check.flawOf(message);
      if (flaw !== undefined) throw new TypeError(`${method}: params with ${flaw}`);
      this.#calls.set(id, call);
      this.#connection.send(message);
      signal?.addEventListener("abort", abort, { once: true });
      if (timeoutMs !== undefined) {
        timer = setTimeout(
          () => giveUp(new SessionError("timeout", `no answer to ${method} in ${timeoutMs} ms`)),
          Math.min(timeoutMs, LONGEST_TIMEOUT_MS),
        );
      }
    } catch (error) {
      this.#calls.delete(id);
      reject(error);
    }
    return { id, answer };
  }

  message(message: unknown, source?: Source): void {
    if (this.#over) return;
    const problem = this.#take(message, source);
    if (problem !== undefined) this.broken(problem, source?.text ?? message);
  }

  broken(problem: string, read?: unknown): void {
    const quoted = read === undefined ? "" : `: "${quote(read)}"`;
    this.#finish(new SessionError("broken", `the engine broke the protocol: ${problem}${quoted}`));
  }

  ended(how: string, exit: Exit = null): void {
    this.#finish(new SessionError("ended", how, exit));
  }

  close(): Promise<Exit> {
    return this.#finish(new SessionError("closed", "the session was closed"));
  }

  #finish(why: SessionError): Promise<Exit> {
    if (this.#over) return this.#gone;
    this.#over = why;
    for (const call of this.#calls.values()) call.reject(why);
    this.#calls.clear();
    if (this.#greeted && why.reason !== "ended") {
      this.#connection.send({ jsonrpc: "2.0", method: "quit" });
    }
    this.#gone = this.#connection.close();
    return this.#gone;
  }

  /** Acts on a message of the engine. If it breaks the protocol, says how. */
  #take(message: unknown, source: Source | undefined): string | undefined {
    if (!check.isObject(message)) return "no object";
    const { jsonrpc, id, method, params }: Message = message;
    if (jsonrpc !== "2.0") return "no JSON-RPC 2.0";
    if (id !== undefined) return this.#takeAnswer(message);
    if (method === "progress") return this.#takeProgress(params, source);
    return typeof method === "string" ? undefined : "neither an answer nor a notification";
  }

  #takeAnswer({ id, result, error }: Message): string | undefined {
    const call = this.#calls.get(id);
    if (!call) return "an answer to no open request";
    if ((result === undefined) === (error === undefined)) {
      return "an answer with neither or both of result and error";
    }
    const problem = error === undefined ? check.results[call.method](result) : check.error(error);
    if (problem !== undefined) {
      return `${call.method}: ${error === undefined ? "result" : "error"}${problem}`;
    }
    this.#calls.delete(id);
    if (call.method === "initialize") this.#greeted = true;
    if (error === undefined) call.resolve(result);
    else call.reject(new EngineError(error as ErrorObject));
    return;
  }

  #takeProgress(params: unknown, source: Source | undefined): string | undefined {
    const problem = check.progress(params);
    if (problem !== undefined) return `progress: params${problem}`;
    const queue = this.#calls.get((params as ProgressParams).search)?.progress;
    if (!queue) return "progress of no open search";
    queue.push(source ?? { params, bytes: 0 });
    return;
  }
}

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}]/gu;

/** The start of what was read, fit for a line of a log. */
function quote(read: unknown): string {
  let text: string;
  try {
    text = typeof read === "string" ? read : JSON.stringify(read);
  } catch {
    text = "something that JSON cannot hold";
  }
  const start = text
    .slice(0, 200)
    .replace(INVISIBLE, (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`);
  return text.length > 200 ? `${start}...` : start;
}

/** Ends the engines of the sessions that the program has forgotten. */
const forgotten = new FinalizationRegistry<Core>((core) => {
  core.close();
});

/**
 * A conversation with one engine. Every method sends its message at once, before it returns.
 *
 * A call fails with an `EngineError` if the engine refuses it, and with a `SessionError` if there is no answer.
 */
export class Session {
  /** What the engine says about itself. */
  readonly info: InitializeResult;
  readonly #core: Core;

  /** @internal */
  constructor(core: Core, info: InitializeResult) {
    this.info = info;
    this.#core = core;
    forgotten.register(this, core);
  }

  /** Resolves when the engine has dealt with everything before, except for searches that still run. */
  async ping(options?: CallOptions): Promise<void> {
    await this.#request("ping", {}, options);
  }

  /** Sets options of the engine, all of them or, if one is refused, none. */
  async setOptions(options: SetOptionsParams["options"], callOptions?: CallOptions): Promise<void> {
    await this.#request("setOptions", { options }, callOptions);
  }

  /** Asks for every legal move in a position, and whether the game is over. */
  legalMoves(rules: Rules, position: Position, options?: CallOptions): Promise<LegalMovesResult> {
    return this.#request("legalMoves", { rules, position }, options);
  }

  /** Starts a search. An engine runs one at a time. */
  search(params: SearchParams, options?: SearchOptions): Search {
    return new Search(this, this.#core, params, options);
  }

  /**
   * Ends the session: calls that are still open fail, and the engine is told to quit. If it has not ended
   * two seconds later, it is killed. Resolves when it is gone, with how it ended: its exit code, the name of
   * the signal that ended it, or `null` if it had to be killed or is no program. May be called again.
   */
  close(): Promise<Exit> {
    return this.#core.close();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  async #request<M extends check.Method>(
    method: M,
    params: Params<M>,
    options?: CallOptions,
  ): Promise<Result<M>> {
    return await this.#core.request(method, params, { ...options, session: this }).answer;
  }
}

/** A search that an engine was asked for. */
export class Search {
  /** The move to play. A failure that nobody looks at is no unhandled rejection. */
  readonly result: Promise<SearchResult>;
  /**
   * What the engine says while it searches, until the search ends, however it ends. Each entry can be taken
   * once. If they come faster than they are taken, the oldest are left out.
   */
  readonly progress: AsyncIterable<Progress>;
  readonly #queue: ProgressQueue;
  readonly #session: Session;
  readonly #core: Core;
  readonly #id: number;

  /** @internal */
  constructor(session: Session, core: Core, params: SearchParams, options?: SearchOptions) {
    const progress = new ProgressQueue();
    const { id, answer } = core.request("search", params, { ...options, session, progress });
    this.result = answer;
    this.progress = progress;
    this.#queue = progress;
    this.#session = session;
    this.#core = core;
    this.#id = id;
  }

  /**
   * Tells the engine to stop. The search still ends through its `result`. May be called at any time, also
   * after the end of the search, which then gives `{ stopped: false }`. A failure that nobody looks at is
   * no unhandled rejection: `result` tells of it too.
   */
  stop(options: StopOptions = {}): Promise<StopResult> {
    const { discard, timeoutMs } = options;
    const params = { search: this.#id, ...(discard !== undefined && { discard }) };
    return this.#request("stop", params, timeoutMs);
  }

  /**
   * Gives the search to a function, and lets go of it when the function has ended, however it ends: if the
   * search still runs then, it is stopped with `discard`. Without that it would go on, and the next one would
   * be `busy`. Gives what the function gives.
   */
  async use<T>(body: (search: Search) => T | Promise<T>): Promise<T> {
    try {
      return await body(this);
    } finally {
      this.#letGo();
    }
  }

  /** The same for `await using`. */
  async [Symbol.asyncDispose](): Promise<void> {
    await this.#letGo();
  }

  /** The engine takes the next search only after it has stopped this one, so there is nothing to wait for. */
  #letGo(): void {
    if (!this.#queue.ended) this.stop({ discard: true });
  }

  /** Tells the engine that the expected move was played, with the new clocks if the limits have clocks. */
  async ponderHit(clock?: Clock, options?: CallOptions): Promise<void> {
    const params = { search: this.#id, ...(clock && { clock }) };
    await this.#request("ponderHit", params, options?.timeoutMs);
  }

  #request<M extends "stop" | "ponderHit">(
    method: M,
    params: Params<M>,
    timeoutMs: number | undefined,
  ): Promise<Result<M>> {
    return this.#core.request(method, params, { timeoutMs, session: this.#session }).answer;
  }
}

/** Opens a session over a connection. */
export async function openSession(
  connection: Connection,
  { client = { name: "ugi-client" }, timeoutMs }: ConnectOptions = {},
): Promise<Session> {
  const core = new Core(connection);
  try {
    const params = { versions: check.VERSIONS, client };
    return new Session(core, await core.request("initialize", params, { timeoutMs }).answer);
  } catch (error) {
    core.close();
    throw error;
  }
}
