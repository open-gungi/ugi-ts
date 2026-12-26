import {
  type Connection,
  encode,
  lengthInBytes,
  MAX_BYTES,
  type Receiver,
  receiveText,
  waitForEnd,
} from "./connection.js";
import { type ConnectOptions, openSession, type Session } from "./session.js";

/** What this library uses of a `WebSocket`. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: WebSocketEvent) => void): void;
}

export interface WebSocketEvent {
  readonly type: string;
  readonly data?: unknown;
  readonly code?: number;
}

const CONNECTING = 0;
const CLOSED = 3;

class WebSocketConnection implements Connection {
  readonly #socket: WebSocketLike;
  readonly #end: Promise<void>;
  /** What was sent before the socket was open. */
  #waiting: string[] = [];

  constructor(socket: WebSocketLike) {
    this.#socket = socket;
    this.#end = new Promise((resolve) => {
      socket.addEventListener("close", () => resolve());
    });
  }

  open(receiver: Receiver): void {
    const socket = this.#socket;
    socket.addEventListener("open", () => {
      for (const text of this.#waiting) socket.send(text);
      this.#waiting = [];
    });
    socket.addEventListener("message", ({ data }) => {
      if (typeof data !== "string") {
        receiver.broken("a frame that is no text");
        return;
      }
      const bytes = lengthInBytes(data);
      if (bytes > MAX_BYTES) receiver.broken(`a message of more than ${MAX_BYTES} bytes`, data);
      else receiveText({ text: data, bytes }, receiver);
    });
    socket.addEventListener("close", ({ code }) => {
      receiver.ended(`the socket was closed with code ${code}`);
    });
    if (socket.readyState === CLOSED) receiver.ended("the socket is closed");
  }

  send(message: object): void {
    const text = encode(message);
    if (this.#socket.readyState === CONNECTING) this.#waiting.push(text);
    else this.#socket.send(text);
  }

  async close(): Promise<null> {
    this.#socket.close();
    await waitForEnd(this.#end);
    return null;
  }
}

/**
 * Opens a session with an engine that is a server. The socket may still be connecting. From then on it
 * belongs to the session: closing the session closes it.
 */
export async function connectWebSocket(
  socket: WebSocketLike,
  options?: ConnectOptions,
): Promise<Session> {
  return await openSession(new WebSocketConnection(socket), options);
}
