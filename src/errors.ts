import type { ErrorData, Error as ErrorObject } from "./generated/types.js";

export type ErrorKind = ErrorData["kind"];

/** The engine answered a request with an error. The session goes on. */
export class EngineError extends Error {
  override readonly name = "EngineError";
  readonly kind: ErrorKind;
  readonly code: number;
  /** What the engine says about it, as section 9 of the protocol lists it for each kind. */
  readonly data: ErrorData;

  /** @internal */
  constructor(error: ErrorObject) {
    super(error.message);
    this.kind = error.data.kind;
    this.code = error.code;
    this.data = error.data;
  }
}

/**
 * Why a call failed without an answer. The first three are the end of the session:
 * - `broken`: the engine sent something that the protocol does not allow,
 * - `ended`: the engine ended by itself,
 * - `closed`: the program closed the session.
 *
 * The others are failures of one call, and the session goes on:
 * - `timeout`: its time limit has passed,
 * - `tooLong`: the request would be longer than 1 MiB, and was not sent.
 */
export type SessionErrorReason = "broken" | "ended" | "closed" | "timeout" | "tooLong";

/** A call failed without an answer from the engine. */
export class SessionError extends Error {
  override readonly name = "SessionError";
  readonly reason: SessionErrorReason;
  /** With the reason `ended`: the exit code of the engine, if it is a program and was not killed. */
  readonly exitCode: number | null;

  /** @internal */
  constructor(reason: SessionErrorReason, message: string, exitCode: number | null = null) {
    super(message);
    this.reason = reason;
    this.exitCode = exitCode;
  }
}
