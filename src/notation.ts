const FILES = ["a", "b", "c", "d", "e", "f", "g", "h", "i"] as const;
const RANKS = [9, 8, 7, 6, 5, 4, 3, 2, 1] as const;

export type Square = `${(typeof FILES)[number]}${(typeof RANKS)[number]}`;

export type Piece = "M" | "G" | "L" | "J" | "S" | "N" | "R" | "Y" | "F" | "P" | "C" | "A" | "K" | "T";

/** The tiers of the pieces that a Tactician betrays, lowest first, or `[]`. */
export type Betrayal = readonly [] | readonly [1] | readonly [2] | readonly [1, 2];

/** A move of section 6.4 of the protocol, taken apart. */
export type ParsedMove =
  | { readonly kind: "done" }
  | {
      readonly kind: "drop";
      readonly piece: Piece;
      readonly to: Square;
      readonly betray: Betrayal;
      /** Is the player done with the draft after this one (`!`)? */
      readonly done: boolean;
    }
  | {
      readonly kind: "board";
      readonly from: Square;
      readonly to: Square;
      readonly action: "move" | "stack" | "capture";
      readonly betray: Betrayal;
    };

/** The towers of a board, each from bottom to top: `{ e4: "nT" }`. Empty squares are left out. */
export type Squares = { readonly [S in Square]?: string | undefined };

const PIECES = "MGLJSNRYFPCAKT";
const ENDINGS = { move: "", stack: "=", capture: "x" } as const;

const SQUARE = /^[a-i][1-9]$/;
const DROP = new RegExp(`^([${PIECES}])\\*([a-i][1-9])(?:\\^(1|2|12))?(!?)$`);
const ON_BOARD = /^([a-i][1-9])([a-i][1-9])(x|=(?:\^(1|2|12))?)?$/;

const LETTER = `[${PIECES}${PIECES.toLowerCase()}]`;
const TOWER = new RegExp(`^${LETTER}{1,3}$`);
const RANK = `(?=[^/])[1-9]?(?:(?:${LETTER}|\\(${LETTER}{2,3}\\))[1-9]?)*`;
const BOARD = new RegExp(`^${RANK}(?:/${RANK}){8}$`);
const TOKENS = /(\d)|(\w)|\((\w+)\)/g;
const GAPS = / +/g;

/** Takes a move apart. Gives `null` for text that is no move. */
export function parseMove(text: string): ParsedMove | null {
  if (text === "done") return { kind: "done" };
  const drop = DROP.exec(text);
  if (drop) {
    const [, piece, to, betray, done] = drop;
    return {
      kind: "drop",
      piece: piece as Piece,
      to: to as Square,
      betray: betrayal(betray),
      done: done === "!",
    };
  }
  const onBoard = ON_BOARD.exec(text);
  if (onBoard) {
    const [, from, to, ending, betray] = onBoard;
    return {
      kind: "board",
      from: from as Square,
      to: to as Square,
      action: actionOf(ending),
      betray: betrayal(betray),
    };
  }
  return null;
}

function actionOf(ending: string | undefined): "move" | "stack" | "capture" {
  if (ending === undefined) return "move";
  return ending === "x" ? "capture" : "stack";
}

function betrayal(tiers: string | undefined): Betrayal {
  if (tiers === "1") return [1];
  if (tiers === "2") return [2];
  return tiers === "12" ? [1, 2] : [];
}

/** Writes a move. Throws a `RangeError` for one that has no spelling, such as a capture with a betrayal. */
export function formatMove(move: ParsedMove): string {
  const text = spell(move);
  if (parseMove(text) === null) throw new RangeError(`not a move: ${JSON.stringify(move)}`);
  return text;
}

function spell(move: ParsedMove): string {
  if (move.kind === "done") return "done";
  const betray = move.betray.length > 0 ? `^${move.betray.join("")}` : "";
  return move.kind === "drop"
    ? `${move.piece}*${move.to}${betray}${move.done ? "!" : ""}`
    : `${move.from}${move.to}${ENDINGS[move.action]}${betray}`;
}

/** Is it a board as far as the grammar goes? The ranks may still have more or fewer than nine squares. */
export function looksLikeBoard(text: string): boolean {
  return BOARD.test(text);
}

/** Reads a board of section 6.2 of the protocol. Gives `null` for text that is no board. */
export function parseBoard(text: string): Squares | null {
  if (!looksLikeBoard(text)) return null;
  const rows = text.split("/");
  const squares: { [S in Square]?: string | undefined } = {};
  for (const [index, rank] of RANKS.entries()) {
    let column = 0;
    for (const [, gap, piece, tower = piece] of (rows[index] ?? "").matchAll(TOKENS)) {
      if (gap) {
        column += Number(gap);
      } else {
        const file = FILES[column++];
        if (file === undefined) return null;
        squares[`${file}${rank}`] = tower;
      }
    }
    if (column !== FILES.length) return null;
  }
  return squares;
}

/** Writes a board. Throws a `RangeError` for squares or towers that do not exist. */
export function formatBoard(squares: Squares): string {
  for (const [square, tower] of Object.entries(squares)) {
    if (!(SQUARE.test(square) && TOWER.test(tower ?? "M"))) {
      throw new RangeError(`not a tower: ${JSON.stringify({ [square]: tower })}`);
    }
  }
  return RANKS.map((rank) =>
    FILES.map((file) => {
      const tower = squares[`${file}${rank}`] ?? " ";
      return tower.length > 1 ? `(${tower})` : tower;
    })
      .join("")
      .replace(GAPS, (gap) => String(gap.length)),
  ).join("/");
}
