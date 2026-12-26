import { MAX_BYTES, type Receiver, receiveText } from "./connection.js";

const LF = 0x0a;
const CR = 0x0d;

/** Cuts a byte stream into lines, and hands the message in each to the receiver. */
export class LineReader {
  readonly #receiver: Receiver;
  readonly #decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  /** The line as far as it has come, with room for a `\r` at its end. */
  readonly #buffer = new Uint8Array(MAX_BYTES + 1);
  #length = 0;
  #broken = false;

  constructor(receiver: Receiver) {
    this.#receiver = receiver;
  }

  push(bytes: Uint8Array): void {
    let rest = bytes;
    while (!this.#broken) {
      const end = rest.indexOf(LF);
      this.#add(end === -1 ? rest : rest.subarray(0, end));
      if (end === -1) return;
      this.#finishLine();
      rest = rest.subarray(end + 1);
    }
  }

  #add(bytes: Uint8Array): void {
    const part = bytes.subarray(0, this.#buffer.length - this.#length);
    this.#buffer.set(part, this.#length);
    this.#length += part.length;
    if (part.length < bytes.length || this.#line().length > MAX_BYTES) {
      this.#fail(`a line of more than ${MAX_BYTES} bytes`);
    }
  }

  #finishLine(): void {
    const line = this.#line();
    if (this.#broken || line.length === 0) {
      this.#length = 0;
      return;
    }
    let text: string;
    try {
      text = this.#decoder.decode(line);
    } catch {
      this.#fail("no UTF-8");
      return;
    }
    this.#length = 0;
    receiveText({ text, bytes: line.length }, this.#receiver);
  }

  /** What has come of the line, without a `\r` at its end. */
  #line(): Uint8Array {
    const end = this.#length - (this.#buffer[this.#length - 1] === CR ? 1 : 0);
    return this.#buffer.subarray(0, end);
  }

  #fail(problem: string): void {
    this.#broken = true;
    this.#receiver.broken(problem, new TextDecoder().decode(this.#line().subarray(0, 1000)));
  }
}
