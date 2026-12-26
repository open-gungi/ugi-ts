import { type Connection, encode, type Receiver, waitForEnd } from "./connection.js";
import { LineReader } from "./lines.js";
import { type ConnectOptions, openSession, type Session } from "./session.js";

/** Both directions of a byte stream to an engine. */
export interface ByteStreams {
  /** What the engine writes. */
  readonly readable: ReadableStream<Uint8Array>;
  /** What the engine reads. */
  readonly writable: WritableStream<Uint8Array>;
}

/** For what fails when a stream does: that the engine has ended is seen where its output is read. */
function ignore(): undefined {
  return;
}

class StreamConnection implements Connection {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #encoder = new TextEncoder();
  #end: Promise<void> = Promise.resolve();

  constructor(streams: ByteStreams) {
    this.#reader = streams.readable.getReader();
    this.#writer = streams.writable.getWriter();
  }

  open(receiver: Receiver): void {
    this.#end = this.#read(receiver);
    // An engine that reads nothing any more may still have something to say, but not for long.
    this.#writer.closed.catch(() => this.close());
  }

  async #read(receiver: Receiver): Promise<void> {
    const lines = new LineReader(receiver);
    try {
      for (;;) {
        const { done, value } = await this.#reader.read();
        if (done) break;
        lines.push(value);
      }
    } catch {
      // A stream that fails has ended too.
    }
    receiver.ended("the engine closed its output");
  }

  send(message: object): void {
    this.#writer.write(this.#encoder.encode(`${encode(message)}\n`)).catch(ignore);
  }

  async close(): Promise<null> {
    this.#writer.close().catch(ignore);
    await waitForEnd(this.#end);
    this.#writer.abort().catch(ignore);
    this.#reader.cancel().catch(ignore);
    return null;
  }
}

/** Opens a session with an engine that reads and writes lines over a pair of byte streams. */
export async function connect(streams: ByteStreams, options?: ConnectOptions): Promise<Session> {
  return await openSession(new StreamConnection(streams), options);
}
