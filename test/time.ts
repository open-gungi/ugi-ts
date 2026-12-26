import { setTimeout as sleep } from "node:timers/promises";

/** Waits for a promise, but fails if it takes longer than `ms`. */
export async function within<T>(ms: number, what: string, promise: Promise<T>): Promise<T> {
  const enough = new AbortController();
  const late = sleep(ms, undefined, { signal: enough.signal }).then(() => {
    throw new Error(`${what}: not within ${ms} ms`);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    enough.abort();
    late.catch(() => undefined);
  }
}

/** Waits until something is so, but fails if it takes longer than `ms`. */
export async function until(ms: number, what: string, isSo: () => boolean): Promise<void> {
  const deadline = performance.now() + ms;
  while (!isSo()) {
    if (performance.now() > deadline) throw new Error(`${what}: not within ${ms} ms`);
    await sleep(5);
  }
}
