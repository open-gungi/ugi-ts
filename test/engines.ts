// Engines without a will of their own: a test holds the other end of the connection and says what they do.
import assert from "node:assert/strict";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import {
  type ConnectOptions,
  connect,
  connectWebSocket,
  connectWorker,
  type Session,
  type WebSocketLike,
} from "ugi-client";
import { schemaOf } from "./schema.js";
import { within } from "./time.js";

export interface Message {
  readonly jsonrpc: string;
  readonly id?: number | string | null;
  readonly method?: string;
  readonly params?: unknown;
}

const fitsSchema = schemaOf("ClientMessage");

export abstract class ScriptedEngine {
  readonly #inbox: Message[] = [];
  #wake: () => void = () => undefined;
  readonly inputClosed: Promise<void>;
  protected closeInput: () => void = () => undefined;

  constructor() {
    this.inputClosed = new Promise((resolve) => {
      this.closeInput = resolve;
    });
  }

  abstract connect(options?: ConnectOptions): Promise<Session>;
  abstract write(message: unknown): void;
  /** Writes text as it is, with the end of the line if there are lines. */
  abstract writeText(text: string): void;
  /** Closes the engine's output. */
  abstract end(): void;

  protected receive(message: Message): void {
    assert.ok(fitsSchema(message), `does not fit the schema: ${JSON.stringify(message)}`);
    this.#inbox.push(message);
    this.#wake();
  }

  get unread(): number {
    return this.#inbox.length;
  }

  /** The next message from the library, waited for if need be. */
  async read(): Promise<Message> {
    if (this.#inbox.length === 0) {
      const arrival = new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      await within(5000, "a message from the library", arrival);
    }
    return this.#inbox.shift() as Message;
  }

  /** Opens a session with an engine that can do everything. */
  async ready(): Promise<Session> {
    const session = this.connect();
    const { id } = await this.read();
    this.write({ jsonrpc: "2.0", id, result: INFO });
    return await session;
  }
}

export const INFO = {
  version: "0.1",
  engine: { name: "Scripted" },
  rules: [{ format: "advanced", ruleset: "ligungi-0.26" }],
  limits: ["timeMs"],
  features: [],
  options: [],
};

/** The text of a message. In it, "$number 1e999" stands for a number that is written so. */
export function textOf(message: unknown): string {
  return JSON.stringify(message).replaceAll(/"\$number ([^"]*)"/g, "$1");
}

/** Lines over a pair of byte streams. */
export class StreamEngine extends ScriptedEngine {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  /** The lines from the library, as they came. */
  readonly lines: string[] = [];
  #output: ReadableStreamDefaultController<Uint8Array> | undefined;
  /** What the library writes waits for this. */
  #reading: Promise<void> = Promise.resolve();
  #readOn: () => void = () => undefined;

  constructor() {
    super();
    this.readable = new ReadableStream({
      start: (controller) => {
        this.#output = controller;
      },
      cancel: () => {
        this.#output = undefined;
      },
    });
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let rest = "";
    this.writable = new WritableStream({
      write: async (bytes) => {
        await this.#reading;
        const lines = (rest + decoder.decode(bytes, { stream: true })).split("\n");
        rest = lines.pop() ?? "";
        this.lines.push(...lines);
        for (const line of lines) this.receive(JSON.parse(line) as Message);
      },
      close: () => {
        this.closeInput();
      },
    });
  }

  connect(options?: ConnectOptions): Promise<Session> {
    return connect(this, options);
  }

  writeBytes(bytes: Uint8Array): void {
    this.#output?.enqueue(bytes);
  }

  writeText(text: string): void {
    this.writeBytes(new TextEncoder().encode(text));
  }

  write(message: unknown): void {
    this.writeText(`${textOf(message)}\n`);
  }

  stopReading(): void {
    this.#reading = new Promise((resolve) => {
      this.#readOn = resolve;
    });
  }

  readOn(): void {
    this.#readOn();
  }

  end(): void {
    this.#output?.close();
    this.#output = undefined;
  }

  /** Lets the engine's output fail in place of ending it. */
  fail(): void {
    this.#output?.error(new Error("the stream failed"));
  }
}

/** Objects over a real message channel. */
export class PortEngine extends ScriptedEngine {
  readonly #port: MessagePort;
  readonly #other: MessagePort;

  constructor() {
    super();
    const { port1, port2 } = new MessageChannel();
    this.#port = port1;
    this.#other = port2;
    port1.on("message", (message) => this.receive(message));
    port1.on("close", () => this.closeInput());
  }

  connect(options?: ConnectOptions): Promise<Session> {
    return connectWorker(this.#other, options);
  }

  write(message: unknown): void {
    this.#port.postMessage(message);
  }

  writeText(text: string): void {
    this.write(text);
  }

  end(): void {
    this.#port.close();
  }
}

/** Frames over a socket that only looks like one. */
export class SocketEngine extends ScriptedEngine {
  readonly socket: FakeSocket;

  constructor() {
    super();
    this.socket = new FakeSocket(
      (text) => this.receive(JSON.parse(text) as Message),
      () => this.closeInput(),
    );
  }

  connect(options?: ConnectOptions): Promise<Session> {
    this.socket.open();
    return connectWebSocket(this.socket, options);
  }

  write(message: unknown): void {
    this.writeText(textOf(message));
  }

  writeText(text: string): void {
    this.socket.deliver(text);
  }

  end(): void {
    this.socket.close();
  }
}

/** A `WebSocket` without a network. As with a real one, events come later than what brings them about. */
export class FakeSocket extends EventTarget implements WebSocketLike {
  readyState = 0;
  readonly #onSend: (text: string) => void;
  readonly #onClose: () => void;

  constructor(onSend: (text: string) => void, onClose: () => void) {
    super();
    this.#onSend = onSend;
    this.#onClose = onClose;
  }

  open(): void {
    this.readyState = 1;
    this.#later(new Event("open"));
  }

  send(text: string): void {
    if (this.readyState === 0) throw new Error("the socket is not open yet");
    if (this.readyState === 1) this.#onSend(text);
  }

  /** The other side sends a frame. */
  deliver(data: unknown): void {
    this.#later(new MessageEvent("message", { data }));
  }

  close(): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.#onClose();
    this.#later(Object.assign(new Event("close"), { code: 1000 }));
  }

  #later(event: Event): void {
    setImmediate(() => this.dispatchEvent(event));
  }
}
