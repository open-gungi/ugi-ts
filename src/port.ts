import { type Connection, GRACE_MS, type Receiver } from "./connection.js";
import { type ConnectOptions, openSession, type Session } from "./session.js";

/** What a `Worker` and a `MessagePort` have in common. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: WorkerEvent) => void): void;
  /** Only a `MessagePort` has these two. */
  start?(): void;
  close?(): void;
  /** Only a `Worker` has this. */
  terminate?(): void;
}

export interface WorkerEvent {
  readonly type: string;
  readonly data?: unknown;
  readonly message?: string;
}

class WorkerConnection implements Connection {
  readonly #worker: WorkerLike;
  #ended = false;

  constructor(worker: WorkerLike) {
    this.#worker = worker;
  }

  open(receiver: Receiver): void {
    const worker = this.#worker;
    worker.addEventListener("message", ({ data }) => receiver.message(data));
    worker.addEventListener("messageerror", () => receiver.broken("no message"));
    worker.addEventListener("error", ({ message }) =>
      receiver.ended(`the worker failed: ${message ?? "it does not say why"}`),
    );
    worker.addEventListener("close", () => {
      this.#ended = true;
      receiver.ended("the engine closed its port");
    });
    worker.start?.();
  }

  send(message: object): void {
    this.#worker.postMessage(message);
  }

  async close(): Promise<null> {
    if (this.#ended) return null;
    this.#worker.close?.();
    // Neither a worker nor a port that is closed on this side says when the engine has ended.
    await new Promise((resolve) => setTimeout(resolve, GRACE_MS));
    this.#worker.terminate?.();
    return null;
  }
}

/**
 * Opens a session with an engine that is a web worker, or that has the other end of a message port. From
 * then on the worker belongs to the session. Closing the session takes two seconds, after which a worker is
 * terminated: whether the engine has ended before cannot be seen.
 */
export async function connectWorker(worker: WorkerLike, options?: ConnectOptions): Promise<Session> {
  return await openSession(new WorkerConnection(worker), options);
}
