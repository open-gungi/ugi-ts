// Whether a value fits spec/ugi.schema.json. The tables below follow the schema, one line for each field.
import type {
  ClientInfo,
  Clock,
  EngineInfo,
  ErrorData,
  Error as ErrorObject,
  Hands,
  InitializeParams,
  InitializeResult,
  LegalMovesParams,
  LegalMovesResult,
  Limits,
  Line,
  Option,
  PlayerClock,
  PonderHitParams,
  Position,
  ProgressParams,
  Rules,
  RulesetSettings,
  Score,
  SearchParams,
  SearchResult,
  SetOptionsParams,
  Start,
  Stats,
  Status,
  StopParams,
  StopResult,
  SupportedRules,
  Ugi,
} from "./generated/types.js";
import { looksLikeBoard, parseMove } from "./notation.js";

export type Method = Exclude<keyof Ugi, "progress" | "error">;

/** The versions of the protocol that this library speaks. */
export const VERSIONS: InitializeParams["versions"] = ["0.1"];

/**
 * Gives `undefined` for a value that fits. For another it says what is wrong, in words that follow the name
 * of the value: `.stats.nodes is missing`.
 */
export type Check = (value: unknown) => string | undefined;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MOST_LEVELS = 100;

/**
 * What section 2 of the protocol asks of a whole message, also in fields that nobody knows: no half of a
 * surrogate pair, and no more than 100 levels. Gives what is wrong with it, or `undefined`.
 */
export function flawOf(value: unknown, levels = MOST_LEVELS): string | undefined {
  if (typeof value === "string") return value.isWellFormed() ? undefined : "half of a surrogate pair";
  if (typeof value !== "object" || value === null) return;
  if (levels === 0) return `more than ${MOST_LEVELS} levels`;
  const parts = Array.isArray(value) ? value : [...Object.keys(value), ...Object.values(value)];
  for (const part of parts) {
    const flaw = flawOf(part, levels - 1);
    if (flaw !== undefined) return flaw;
  }
  return;
}

function is(what: string, test: (value: unknown) => boolean): Check {
  return (value) => (test(value) ? undefined : ` is not ${what}`);
}

/** `3.0` passes, although the protocol does not allow it: after `JSON.parse` it is the same as `3`. */
function integer(min = Number.MIN_SAFE_INTEGER): Check {
  return is(
    `an integer from ${min} to ${Number.MAX_SAFE_INTEGER}`,
    (value) => Number.isSafeInteger(value) && (value as number) >= min,
  );
}

function oneOf(...values: readonly unknown[]): Check {
  return is(`one of ${values.join(", ")}`, (value) => values.includes(value));
}

function optional(check: Check): Check {
  return (value) => (value === undefined ? undefined : check(value));
}

function all(...checks: readonly Check[]): Check {
  return (value) => {
    for (const check of checks) {
      const problem = check(value);
      if (problem !== undefined) return problem;
    }
    return;
  };
}

function list(item: Check, min = 0, max = Number.POSITIVE_INFINITY): Check {
  return (value) => {
    if (!Array.isArray(value)) return " is not an array";
    if (value.length < min || value.length > max) return ` has ${value.length} entries`;
    for (const [index, entry] of value.entries()) {
      const problem = item(entry);
      if (problem !== undefined) return `[${index}]${problem}`;
    }
    return;
  };
}

type Fields<T> = Readonly<Record<keyof T, Check>>;

/** What the engine sends: it may have fields that are not in the table. */
function object<T>(fields: Fields<T>): Check {
  return (value) => {
    if (!isObject(value)) return " is not an object";
    for (const [name, check] of Object.entries<Check>(fields)) {
      const problem = check(value[name]);
      if (problem !== undefined) return `.${name}${value[name] === undefined ? " is missing" : problem}`;
    }
    return;
  };
}

/** What the program sends: only private extensions (`x-`) may stand beside the fields of the table. */
function exactly<T>(fields: Fields<T>): Check {
  return all(object(fields), (value) => {
    const unknown = Object.entries(value as object).find(
      ([name, field]) => field !== undefined && !Object.hasOwn(fields, name) && !name.startsWith("x-"),
    );
    return unknown && `.${unknown[0]} is not a field of the protocol`;
  });
}

/** An object with fields of any name that fits the pattern. */
function record(names: RegExp, field: Check): Check {
  return (value) => {
    if (!isObject(value)) return " is not an object";
    for (const [name, entry] of Object.entries(value)) {
      const problem = names.test(name) ? optional(field)(entry) : " has no place here";
      if (problem !== undefined) return `.${name}${problem}`;
    }
    return;
  };
}

const boolean = is("a boolean", (value) => typeof value === "boolean");
const number = is("a number", Number.isFinite);
const text = is("a string", (value) => typeof value === "string");
const name = is("a string that is not empty", (value) => typeof value === "string" && value !== "");
const move = is("a move", (value) => typeof value === "string" && parseMove(value) !== null);
const id = is("an id", (value) => typeof value === "string" || Number.isSafeInteger(value));
const count = integer(0);
const color = oneOf("white", "black");
/** A result in which nothing is expected. */
const nothing = object<object>({});
const unique = is("free of repetitions", (value) => {
  const entries = value as readonly unknown[];
  return new Set(entries).size === entries.length;
});

const finished = object<Omit<Status, "over">>({
  winner: oneOf("white", "black", null),
  reason: oneOf(
    "marshal-captured",
    "ply-limit",
    "mate",
    "stalemate",
    "repetition",
    "insufficient-material",
  ),
});
const status = all(object<Pick<Status, "over">>({ over: boolean }), (value) =>
  (value as Status).over ? finished(value) : undefined,
);
const score = all(
  object<Score>({
    wdl: optional(list(is("a number from 0 to 1", isChance), 3, 3)),
    cp: optional(integer()),
    mate: optional(
      all(
        integer(),
        is("a number of moves", (value) => value !== 0),
      ),
    ),
  }),
  (value) => {
    const { wdl, cp, mate } = value as Score;
    return (wdl ?? cp ?? mate) === undefined ? " is empty" : undefined;
  },
);

function isChance(value: unknown): boolean {
  return typeof value === "number" && value >= 0 && value <= 1;
}

const lines = list(object<Line>({ moves: list(move, 1), score: optional(score) }));
const stats = object<Stats>({
  nodes: optional(count),
  depth: optional(count),
  timeMs: optional(count),
});

function withType<K extends keyof Option>(fields: Fields<Pick<Option, K>>): Check {
  return object<Pick<Option, K>>(fields);
}

/** What an option has to have for its type, besides what every option has. Later types may be added. */
const optionTypes = new Map([
  ["boolean", withType({ default: boolean })],
  ["integer", withType({ default: integer(), min: optional(integer()), max: optional(integer()) })],
  ["number", withType({ default: number })],
  ["string", withType({ default: text })],
  ["choice", withType({ default: text, choices: list(text, 1) })],
]);
const optionValue = is(
  "a boolean, a number or a string",
  (value) => ["boolean", "string"].includes(typeof value) || Number.isFinite(value),
);
const option = all(
  object<Option>({
    name,
    type: text,
    default: optionValue,
    description: optional(text),
    min: optional(number),
    max: optional(number),
    choices: optional(list(text, 1)),
  }),
  (value) => optionTypes.get((value as Option).type)?.(value),
);

/** The results, by the method of their request. */
export const results: Readonly<Record<Method, Check>> = {
  initialize: object<InitializeResult>({
    version: oneOf(...VERSIONS),
    engine: object<EngineInfo>({
      name: text,
      version: optional(text),
      author: optional(text),
      url: optional(text),
    }),
    rules: list(object<SupportedRules>({ format: text, ruleset: text }), 1),
    customRules: optional(boolean),
    limits: all(list(text), unique, (value) =>
      (value as readonly string[]).includes("timeMs") ? undefined : " is without timeMs",
    ),
    features: all(list(text), unique),
    options: list(option),
  }),
  ping: nothing,
  setOptions: nothing,
  legalMoves: all(
    object<LegalMovesResult>({
      moves: all(list(move), unique),
      turn: optional(color),
      status,
    }),
    (value) => {
      const { moves, turn, status } = value as LegalMovesResult;
      if (!status.over) return turn === undefined ? ".turn is missing" : undefined;
      return moves.length > 0 || turn !== undefined ? " goes on after the end" : undefined;
    },
  ),
  search: object<SearchResult>({ move, lines: optional(lines), stats: optional(stats) }),
  stop: object<StopResult>({ stopped: boolean }),
  ponderHit: nothing,
};

/** The params of `progress`. */
export const progress: Check = object<ProgressParams>({
  search: id,
  lines: optional(lines),
  stats: optional(stats),
});

function data<K extends keyof ErrorData>(fields: Fields<Pick<ErrorData, K>>): Check {
  return object<Pick<ErrorData, K>>(fields);
}

const errors: Readonly<Record<ErrorData["kind"], readonly [code: number, data: Check]>> = {
  parseError: [-32_700, nothing],
  invalidRequest: [-32_600, nothing],
  unknownMethod: [-32_601, nothing],
  invalidParams: [-32_602, data({ field: text })],
  engineFailure: [-32_603, nothing],
  notInitialized: [1, nothing],
  unsupportedVersion: [2, nothing],
  unsupportedRules: [3, data({ setting: optional(text) })],
  invalidPosition: [4, nothing],
  illegalMove: [5, data({ index: count, move: text, in: optional(oneOf("only")) })],
  gameOver: [6, data({ status })],
  busy: [7, nothing],
  cancelled: [8, nothing],
  unsupportedFeature: [9, data({ feature: text })],
  invalidOption: [10, data({ option: text })],
};

export const error: Check = all(
  object<ErrorObject>({
    code: integer(),
    message: text,
    data: object<Pick<ErrorData, "kind">>({ kind: oneOf(...Object.keys(errors)) }),
  }),
  (value) => {
    const { code, data } = value as ErrorObject;
    const [expected, check] = errors[data.kind];
    if (code !== expected) return `.code is not that of ${data.kind}`;
    const problem = check(data);
    return problem && `.data${problem}`;
  },
);

const ruleset = exactly<RulesetSettings>({
  draftDone: optional(oneOf("own-turn", "with-placement")),
  draftEnd: optional(oneOf("second-player-done", "both-done", "all-placed")),
  firstMove: optional(oneOf("first-player", "second-player", "first-done", "last-done")),
  betrayal: optional(oneOf("all", "any", "any-if-all")),
  exposeMarshal: optional(boolean),
  plyLimit: optional((value) => (value === null ? undefined : integer(1)(value))),
});
const rules = exactly<Rules>({
  format: oneOf("intro", "beginner", "intermediate", "advanced"),
  ruleset: (value) => (isObject(value) ? ruleset(value) : name(value)),
});

const hand = record(/^[MGLJSNRYFPCAKT]$/, integer(1));
const position = exactly<Position>({
  start: optional(
    exactly<Start>({
      board: is("a board", (value) => typeof value === "string" && looksLikeBoard(value)),
      hands: exactly<Hands>({ white: hand, black: hand }),
      turn: color,
      drafting: optional(exactly({ white: boolean, black: boolean })),
      firstPlayer: optional(color),
      ply: optional(count),
    }),
  ),
  moves: list(text),
});

const playerClock = exactly<PlayerClock>({
  remainingMs: count,
  incrementMs: optional(count),
  byoyomiMs: optional(count),
});
const clock = exactly<Clock>({ white: playerClock, black: playerClock });
const limits = all(
  exactly<Limits>({
    timeMs: optional(integer(1)),
    nodes: optional(integer(1)),
    depth: optional(integer(1)),
    clock: optional(clock),
    infinite: optional(oneOf(true)),
  }),
  (value) => {
    const { infinite, timeMs, nodes, depth, clock } = value as Limits;
    const finite = timeMs ?? nodes ?? depth ?? clock;
    if (infinite && finite) return ".infinite stands beside other limits";
    return infinite || finite ? undefined : " is empty";
  },
);

/** The params of the requests. */
export const params: Readonly<Record<Method, Check>> = {
  initialize: object<InitializeParams>({
    versions: list(text, 1),
    client: object<ClientInfo>({ name: text, version: optional(text) }),
  }),
  ping: exactly<object>({}),
  setOptions: exactly<SetOptionsParams>({
    options: record(/^/, optionValue),
  }),
  legalMoves: exactly<LegalMovesParams>({ rules, position }),
  search: exactly<SearchParams>({
    rules,
    position,
    limits,
    game: optional(text),
    progress: optional(boolean),
    lines: optional(integer(1)),
    only: optional(list(text, 1)),
    seed: optional(integer()),
    ponder: optional(boolean),
  }),
  stop: exactly<StopParams>({ search: id, discard: optional(boolean) }),
  ponderHit: exactly<PonderHitParams>({ search: id, clock: optional(clock) }),
};
