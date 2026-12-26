import type { ProgressParams } from "./generated/types.js";

/** What an engine says while it searches. */
export type Progress = Omit<ProgressParams, "search">;

/** So much progress waits for a program that does not take it; then the oldest is left out. */
const MOST_WAITING = 256;

/** The progress of one search, which the program takes at its own pace. */
export class ProgressQueue implements AsyncIterable<Progress> {
  readonly #waiting: Progress[] = [];
  #ended = false;
  #sleepers: (() => void)[] = [];

  push(progress: Progress): void {
    if (this.#ended) return;
    this.#waiting.push(progress);
    if (this.#waiting.length > MOST_WAITING) this.#waiting.shift();
    this.#wake();
  }

  /** Nothing is added any more. What waits can still be taken. */
  end(): void {
    this.#ended = true;
    this.#wake();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Progress, void, undefined> {
    for (;;) {
      const next = this.#waiting.shift();
      if (next !== undefined) yield next;
      else if (this.#ended) return;
      else await new Promise<void>((resolve) => this.#sleepers.push(resolve));
    }
  }

  #wake(): void {
    const sleepers = this.#sleepers;
    this.#sleepers = [];
    for (const wake of sleepers) wake();
  }
}
