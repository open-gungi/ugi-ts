// Made by `npm run generate` (or `nix run .#generate`) from spec/ugi.types.schema.json. Do not edit.

export type Format = "intro" | "beginner" | "intermediate" | "advanced";
export type Color = "white" | "black";
/**
 * Section 6.4.
 */
export type Move = string;
export type Id = string | number;

/**
 * Made by tools/make_types.py from ugi.schema.json, for code generators only. On the wire each entry is what stands in params, result or error of a message.
 */
export interface Ugi {
  initialize: {
    params: InitializeParams;
    result: InitializeResult;
  };
  ping: {
    params: PingParams;
    result: PingResult;
  };
  setOptions: {
    params: SetOptionsParams;
    result: SetOptionsResult;
  };
  legalMoves: {
    params: LegalMovesParams;
    result: LegalMovesResult;
  };
  search: {
    params: SearchParams;
    result: SearchResult;
  };
  stop: {
    params: StopParams;
    result: StopResult;
  };
  ponderHit: {
    params: PonderHitParams;
    result: PonderHitResult;
  };
  progress: ProgressParams;
  error: Error;
}
export interface InitializeParams {
  /**
   * @minItems 1
   */
  versions: [string, ...string[]];
  client: ClientInfo;
}
export interface ClientInfo {
  name: string;
  version?: string;
}
export interface InitializeResult {
  version: string;
  engine: EngineInfo;
  /**
   * @minItems 1
   */
  rules: [SupportedRules, ...SupportedRules[]];
  customRules?: boolean;
  /**
   * timeMs, nodes, depth, clock
   */
  limits: string[];
  /**
   * ponder, lines, only, seed
   */
  features: string[];
  options: Option[];
}
export interface EngineInfo {
  name: string;
  version?: string;
  author?: string;
  url?: string;
}
export interface SupportedRules {
  format: string;
  ruleset: string;
}
/**
 * Section 8.
 */
export interface Option {
  name: string;
  description?: string;
  /**
   * boolean, integer, number, string, choice
   */
  type: string;
  default: boolean | number | string;
  min?: number;
  max?: number;
  /**
   * @minItems 1
   */
  choices?: [string, ...string[]];
}
export interface PingParams {
  [k: string]: never;
}
export interface PingResult {
  [k: string]: never;
}
export interface SetOptionsParams {
  options: {
    [k: string]: boolean | number | string;
  };
}
export interface SetOptionsResult {
  [k: string]: never;
}
export interface LegalMovesParams {
  rules: Rules;
  position: Position;
}
/**
 * Section 5.
 */
export interface Rules {
  format: Format;
  ruleset: string | RulesetSettings;
}
/**
 * Section 5.2. A missing setting has its value of ligungi-0.26.
 */
export interface RulesetSettings {
  draftDone?: "own-turn" | "with-placement";
  draftEnd?: "second-player-done" | "both-done" | "all-placed";
  firstMove?: "first-player" | "second-player" | "first-done" | "last-done";
  betrayal?: "all" | "any" | "any-if-all";
  exposeMarshal?: boolean;
  plyLimit?: number | null;
}
/**
 * Section 6.
 */
export interface Position {
  start?: Start;
  /**
   * Moves of section 6.4. Text that is none is no error of the message: the engine answers illegalMove.
   */
  moves: string[];
}
/**
 * Section 6.2.
 */
export interface Start {
  board: string;
  hands: Hands;
  turn: Color;
  drafting?: Drafting;
  firstPlayer?: Color;
  ply?: number;
}
export interface Hands {
  white: Hand;
  black: Hand;
}
export interface Hand {
  [k: string]: number;
}
export interface Drafting {
  white: boolean;
  black: boolean;
}
export interface LegalMovesResult {
  moves: Move[];
  turn?: Color;
  status: Status;
}
/**
 * Section 5.4. `winner` and `reason` are there if `over` is true; `winner` is null for a draw.
 */
export interface Status {
  over: boolean;
  winner?: Color | null;
  reason?: "marshal-captured" | "ply-limit" | "mate" | "stalemate" | "repetition" | "insufficient-material";
}
export interface SearchParams {
  rules: Rules;
  position: Position;
  limits: Limits;
  game?: string;
  progress?: boolean;
  lines?: number;
  /**
   * @minItems 1
   */
  only?: [string, ...string[]];
  seed?: number;
  ponder?: boolean;
}
/**
 * Section 4.5.
 */
export interface Limits {
  timeMs?: number;
  nodes?: number;
  depth?: number;
  clock?: Clock;
  infinite?: boolean;
}
export interface Clock {
  white: PlayerClock;
  black: PlayerClock;
}
export interface PlayerClock {
  remainingMs: number;
  incrementMs?: number;
  byoyomiMs?: number;
}
export interface SearchResult {
  move: Move;
  lines?: Line[];
  stats?: Stats;
}
export interface Line {
  /**
   * @minItems 1
   */
  moves: [Move, ...Move[]];
  score?: Score;
}
/**
 * Section 7.
 */
export interface Score {
  /**
   * @minItems 3
   * @maxItems 3
   */
  wdl?: [number, number, number];
  cp?: number;
  mate?: number;
}
export interface Stats {
  nodes?: number;
  depth?: number;
  timeMs?: number;
}
export interface StopParams {
  search: Id;
  discard?: boolean;
}
export interface StopResult {
  stopped: boolean;
}
export interface PonderHitParams {
  search: Id;
  clock?: Clock;
}
export interface PonderHitResult {
  [k: string]: never;
}
export interface ProgressParams {
  search: Id;
  lines?: Line[];
  stats?: Stats;
}
/**
 * Section 9.
 */
export interface Error {
  code: number;
  message: string;
  data: ErrorData;
}
export interface ErrorData {
  kind:
    | "parseError"
    | "invalidRequest"
    | "unknownMethod"
    | "invalidParams"
    | "engineFailure"
    | "notInitialized"
    | "unsupportedVersion"
    | "unsupportedRules"
    | "invalidPosition"
    | "illegalMove"
    | "gameOver"
    | "busy"
    | "cancelled"
    | "unsupportedFeature"
    | "invalidOption";
  field?: string;
  setting?: string;
  index?: number;
  move?: string;
  in?: string;
  status?: Status;
  feature?: string;
  option?: string;
}
