import type { Source } from "./connection.js";
import type { ProgressParams } from "./generated/types.js";

/** What an engine says while it searches. */
export type Progress = Omit<ProgressParams, "search">;

/** So much waits for a program that does not take it, in messages and in bytes. Then the oldest go. */
const MOST_MESSAGES = 256;
const MOST_BYTES = 16 * 1024 * 1024;

/**
 * Progress that nobody has taken yet. Of a message that came as text only the text waits, because what JSON
 * makes of it can take many times its room.
 */
type Waiting = Source | { readonly params: unknown; readonly bytes: 0 };

function progressIn(waiting: Waiting): Progress {
  const params = "text" in waiting ? JSON.parse(waiting.text).params : waiting.params;
  const { search, ...progress } = params as ProgressParams;
  return progress;
}

/** The progress of one search, which the program takes at its own pace. */
export class ProgressQueue implements AsyncIterable<Progress> {
  readonly #waiting: Waiting[] = [];
  #bytes = 0;
  #ended = false;
  #sleepers: (() => void)[] = [];

  get ended(): boolean {
    return this.#ended;
  }

  push(progress: Waiting): void {
    if (this.#ended) return;
    this.#waiting.push(progress);
    this.#bytes += progress.bytes;
    while (this.#waiting.length > MOST_MESSAGES || this.#bytes > MOST_BYTES) this.#shift();
    this.#wake();
  }

  /** Nothing is added any more. What waits can still be taken. */
  end(): void {
    this.#ended = true;
    this.#wake();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Progress, void, undefined> {
    for (;;) {
      const next = this.#shift();
      if (next !== undefined) yield progressIn(next);
      else if (this.#ended) return;
      else await new Promise<void>((resolve) => this.#sleepers.push(resolve));
    }
  }

  #shift(): Waiting | undefined {
    const oldest = this.#waiting.shift();
    this.#bytes -= oldest?.bytes ?? 0;
    return oldest;
  }

  #wake(): void {
    const sleepers = this.#sleepers;
    this.#sleepers = [];
    for (const wake of sleepers) wake();
  }
}
