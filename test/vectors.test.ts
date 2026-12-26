// The values of spec/client/vectors.json, and the moves of spec/conformance/cases.json.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EngineError,
  formatBoard,
  formatMove,
  type ParsedMove,
  type Progress,
  parseBoard,
  parseMove,
  type SearchParams,
  SessionError,
  type SetOptionsParams,
  type Squares,
} from "ugi-client";
import type { LegalMovesParams, PonderHitParams, StopParams } from "../dist/generated/types.js";
import { StreamEngine } from "./engines.js";
import { readSpec } from "./schema.js";
import { within } from "./time.js";

interface Vectors {
  readonly results: readonly { readonly type: string; readonly value: unknown; readonly ok: boolean }[];
  readonly params: readonly { readonly type: string; readonly value: unknown }[];
  readonly moves: readonly { readonly text: string; readonly move: ParsedMove | null }[];
  readonly boards: readonly { readonly text: string; readonly squares: Squares | null }[];
}

interface Moves {
  readonly moves: readonly string[];
}

const vectors = JSON.parse(readSpec("client/vectors.json")) as Vectors;
const rules = { format: "advanced", ruleset: "ligungi-0.26" } as const;
const position = { moves: [] };
const params = { rules, position, limits: { timeMs: 1 } };

/** Lets an engine send a value as something of this type. Gives what then reaches the program. */
async function receive(engine: StreamEngine, type: string, value: unknown): Promise<unknown> {
  if (type === "InitializeResult") {
    const session = engine.connect();
    await answer(engine, { result: value });
    return (await session).info;
  }
  const session = await engine.ready();
  switch (type) {
    case "SearchResult": {
      const { result } = session.search(params);
      await answer(engine, { result: value });
      return result;
    }
    case "LegalMovesResult": {
      const legal = session.legalMoves(rules, position);
      await answer(engine, { result: value });
      return legal;
    }
    case "StopResult": {
      const search = session.search(params);
      await engine.read();
      const stopped = search.stop();
      await answer(engine, { result: value });
      return stopped;
    }
    case "PingResult": {
      const pong = session.ping();
      await answer(engine, { result: value });
      await pong;
      return value;
    }
    case "Error": {
      const pong = session.ping();
      await answer(engine, { error: value });
      const error: unknown = await pong.catch((error) => error);
      if (!(error instanceof EngineError)) throw error;
      assert.equal(error.kind, error.data.kind);
      return { code: error.code, message: error.message, data: error.data };
    }
    case "Progress": {
      const search = session.search(params);
      const { id } = await engine.read();
      const progress = { search: id, ...(value as Progress) };
      engine.write({ jsonrpc: "2.0", method: "progress", params: progress });
      engine.write({ jsonrpc: "2.0", id, result: { move: "done" } });
      await search.result;
      return (await search.progress[Symbol.asyncIterator]().next()).value;
    }
    default:
      return assert.fail(type);
  }
}

async function answer(engine: StreamEngine, resultOrError: object): Promise<void> {
  const { id } = await engine.read();
  engine.write({ jsonrpc: "2.0", id, ...resultOrError });
}

for (const { type, value, ok } of vectors.results) {
  test(`${type} ${ok ? "fits" : "does not fit"}: ${JSON.stringify(value)}`, async () => {
    const engine = new StreamEngine();
    const received = within(5000, type, receive(engine, type, value));
    if (ok) {
      assert.deepEqual(await received, value);
    } else {
      await assert.rejects(
        received,
        (error) => error instanceof SessionError && error.reason === "broken",
      );
    }
    engine.end();
  });
}

for (const { type, value } of vectors.params) {
  test(`${type} is sent as it is: ${JSON.stringify(value)}`, async () => {
    const engine = new StreamEngine();
    const session = await engine.ready();
    const failed = (promise: Promise<unknown>): Promise<void> => assert.rejects(promise, SessionError);
    let expected = value;
    let call: Promise<void>;
    switch (type) {
      case "SearchParams":
        call = failed(session.search(value as SearchParams).result);
        break;
      case "LegalMovesParams": {
        const legal = value as LegalMovesParams;
        call = failed(session.legalMoves(legal.rules, legal.position));
        break;
      }
      case "SetOptionsParams":
        call = failed(session.setOptions((value as SetOptionsParams).options));
        break;
      default: {
        // The id of the search is not the program's to choose.
        const search = session.search(params);
        const { id } = await engine.read();
        const { clock, discard } = value as PonderHitParams & StopParams;
        call = failed(type === "StopParams" ? search.stop({ discard }) : search.ponderHit(clock));
        expected = { ...(value as object), search: id };
      }
    }
    await engine.read();
    const line = engine.lines.at(-1) ?? "";
    assert.ok(line.endsWith(`,"params":${JSON.stringify(expected)}}`), line);
    session.close();
    engine.end();
    await call;
  });
}

test("moves are read and written", () => {
  for (const { text, move } of vectors.moves) {
    assert.deepEqual(parseMove(text), move, text);
    if (move) assert.equal(formatMove(move), text);
  }
});

test("boards are read and written", () => {
  for (const { text, squares } of vectors.boards) {
    assert.deepEqual(parseBoard(text), squares, text);
    if (squares) assert.equal(formatBoard(squares), text);
  }
});

test("what is no move and no board is not written", () => {
  const board = { kind: "board", from: "e3", to: "e4", betray: [1] } as const;
  assert.throws(() => formatMove({ ...board, action: "capture" }), RangeError);
  assert.throws(() => formatMove({ ...board, action: "move" }), RangeError);
  assert.throws(() => formatBoard({ e4: "" }), RangeError);
  assert.throws(() => formatBoard({ e4: "PPPP" }), RangeError);
  assert.throws(() => formatBoard({ j1: "P" } as Squares), RangeError);
  assert.equal(formatBoard({ e4: undefined }), "9/9/9/9/9/9/9/9/9");
});

test("every move of the conformance cases is read and written", () => {
  const { cases } = JSON.parse(readSpec("conformance/cases.json")) as {
    readonly cases: readonly { readonly position: Moves; readonly result: Moves }[];
  };
  const moves = cases.flatMap(({ position, result }) => [...position.moves, ...result.moves]);
  assert.ok(moves.length > 0);
  for (const text of moves) {
    const move = parseMove(text);
    assert.ok(move, text);
    assert.equal(formatMove(move), text);
  }
});
