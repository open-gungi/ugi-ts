import { SessionError } from "./errors.js";

/** No message is longer than this, in bytes, where messages travel as text. */
export const MAX_BYTES = 1024 * 1024;

/** How long an engine may take to end before it is ended. */
export const GRACE_MS = 2000;

/** Carries whole messages between a session and an engine. */
export interface Connection {
  /** Begins to deliver what the engine sends. Called once, before anything else. */
  open(receiver: Receiver): void;
  /** Sends a message or puts it in line. Throws if the message cannot be sent. */
  send(message: object): void;
  /**
   * Closes the engine's input, waits a little for the engine to end, and then ends it.
   * Resolves when that is done, with the exit code if there is one. May be called again.
   */
  close(): Promise<number | null>;
}

/** The session's side of a connection. */
export interface Receiver {
  message(message: unknown): void;
  /** The engine sent something that is no message. */
  broken(problem: string, read?: unknown): void;
  /** The engine ended, and all that it sent before has been delivered. */
  ended(how: string, exitCode?: number | null): void;
}

const encoder = new TextEncoder();

export function isTooLong(text: string): boolean {
  return encoder.encode(text).length > MAX_BYTES;
}

/** The text of a message. Throws if it is longer than a message may be. */
export function encode(message: object): string {
  const text = JSON.stringify(message);
  if (isTooLong(text)) {
    throw new SessionError("tooLong", `the request would have more than ${MAX_BYTES} bytes`);
  }
  return text;
}

/** Hands the message in a text to the receiver. */
export function receiveText(text: string, receiver: Receiver): void {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    receiver.broken("no JSON", text);
    return;
  }
  receiver.message(message);
}

/** Waits for the end of an engine, but not for long. */
export async function waitForEnd(end: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const enough = new Promise((resolve) => {
    timer = setTimeout(resolve, GRACE_MS);
  });
  await Promise.race([end, enough]);
  clearTimeout(timer);
}
