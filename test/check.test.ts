// The checks of src/check.ts are written by hand. Here they judge many damaged messages, and have to agree
// with spec/ugi.schema.json about every one.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InitializeResult } from "ugi-client";
import * as check from "../dist/check.js";
import { readSpec, schemaOf, schemaOfParams } from "./schema.js";

interface Vector {
  readonly type: string;
  readonly value: unknown;
}

const vectors = JSON.parse(readSpec("client/vectors.json")) as {
  readonly results: readonly Vector[];
  readonly params: readonly Vector[];
};
const cases = JSON.parse(readSpec("conformance/cases.json")) as {
  readonly cases: readonly { readonly position: unknown }[];
};

const client = { versions: ["0.1"], client: { name: "Test", version: "1" } };
const rules = { format: "advanced", ruleset: "ligungi-0.26" };

/**
 * The schema does not say two things that the text of the protocol does: the version has to be one that was
 * offered, and the limits of integers go for the default of an option too.
 */
function fitsInitializeResult(value: unknown): boolean {
  if (!schemaOfInitializeResult(value)) return false;
  const { version, options } = value as InitializeResult;
  if (version !== "0.1") return false;
  return options.every((option) => option.type !== "integer" || Number.isSafeInteger(option.default));
}
const schemaOfInitializeResult = schemaOf("InitializeResult");

const subjects = [
  subject("InitializeResult", check.results.initialize, fitsInitializeResult),
  subject("LegalMovesResult", check.results.legalMoves, schemaOf("LegalMovesResult")),
  subject("SearchResult", check.results.search, schemaOf("SearchResult")),
  subject("StopResult", check.results.stop, schemaOf("StopResult")),
  subject("PingResult", check.results.ping, schemaOf("PingResult")),
  subject("Error", check.error, schemaOf("Error")),
  subject("Progress", check.progress, schemaOfParams("ProgressNotification"), { search: 1 }),
  subject("InitializeParams", check.params.initialize, schemaOfParams("InitializeRequest"), client),
  subject("SetOptionsParams", check.params.setOptions, schemaOfParams("SetOptionsRequest")),
  subject("LegalMovesParams", check.params.legalMoves, schemaOfParams("LegalMovesRequest")),
  subject("SearchParams", check.params.search, schemaOfParams("SearchRequest")),
  subject("StopParams", check.params.stop, schemaOfParams("StopRequest")),
  subject("PonderHitParams", check.params.ponderHit, schemaOfParams("PonderHitRequest")),
];

function subject(type: string, own: check.Check, schema: (value: unknown) => unknown, more?: object) {
  const values = [...vectors.results, ...vectors.params]
    .filter((vector) => vector.type === type)
    .map(({ value }) => (more && typeof value === "object" ? { ...more, ...value } : value));
  if (type === "LegalMovesParams")
    values.push(...cases.cases.map(({ position }) => ({ rules, position })));
  if (type === "InitializeParams") values.push(client);
  return { type, own, schema, values };
}

/** What a field may be replaced by. */
const REPLACEMENTS = [
  undefined,
  null,
  true,
  false,
  0,
  1,
  -1,
  0.5,
  2,
  3,
  100,
  2 ** 53,
  -(2 ** 53),
  1e300,
  "",
  "1",
  "x",
  "done",
  "P*e3",
  "e3e4^1",
  "white",
  "mate",
  "later",
  "integer",
  "choice",
  "timeMs",
  "only",
  "busy",
  "gameOver",
  "invalidParams",
  "constructor",
  "9/9/9/9/9/9/9/9/9",
  "9/9/9/9/9/9/9/9/P",
  "99/9/9/9/9/9/9/9/9",
  [],
  {},
  ["done"],
  ["timeMs", "timeMs"],
  [0.5, 0.25, 0.25],
  [{}],
  { over: true },
  { P: 1 },
  { P: 0 },
  { p: 1 },
];
/** Names of fields that may be added. */
const NAMES = [
  "later",
  "x-later",
  "over",
  "winner",
  "reason",
  "turn",
  "index",
  "infinite",
  "timeMs",
  "cp",
  "clock",
  "choices",
  "version",
  "ruleset",
  "plyLimit",
  "P",
  "Q",
  "search",
  "toString",
];

/** Numbers that look random and are the same each time (Park and Miller). */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % (2 ** 31 - 1);
    return state % below;
  };
}

type Tree = Record<string, unknown> | unknown[];

function isTree(value: unknown): value is Tree {
  return typeof value === "object" && value !== null;
}

/** Changes one thing somewhere in a value: replaces or removes a field, or adds one. */
function damage(value: Tree, random: (below: number) => number): void {
  const places: Tree[] = [value];
  for (const place of places) places.push(...Object.values(place).filter(isTree));
  const place = places[random(places.length)] as Record<string, unknown>;
  const names = Object.keys(place);
  const name = random(3) === 0 ? NAMES[random(NAMES.length)] : names[random(names.length)];
  if (name === undefined || (Array.isArray(place) && Number.isNaN(Number(name)))) return;
  const replacement = REPLACEMENTS[random(REPLACEMENTS.length)];
  if (replacement === undefined && !Array.isArray(place)) delete place[name];
  else place[name] = structuredClone(replacement ?? null);
}

for (const { type, own, schema, values } of subjects) {
  test(`${type}: the checks agree with the schema`, () => {
    const random = numbers(1);
    const verdicts = { fits: 0, doesNotFit: 0 };
    assert.ok(values.length > 0);
    for (let round = 0; round < 20_000; round++) {
      const value = structuredClone(values[round % values.length]);
      if (round >= values.length && isTree(value)) {
        for (let times = random(3); times >= 0; times--) damage(value, random);
      }
      const problem = own(value);
      const fits = Boolean(schema(value));
      assert.equal(problem === undefined, fits, `${JSON.stringify(value)}: ${problem}`);
      verdicts[fits ? "fits" : "doesNotFit"]++;
    }
    assert.ok(verdicts.fits > 100 && verdicts.doesNotFit > 100, JSON.stringify(verdicts));
  });
}
