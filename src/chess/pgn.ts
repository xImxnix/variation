// Game import: PGN, numbered move lists, and coordinate (UCI) moves.
//
// The importer never repairs a score. It replays every token with chess.js and
// stops at the first token it cannot play, reporting where and why.
import { Chess, validateFen, type Move, type Square } from "chess.js";

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export interface GameMove {
  san: string;
  uci: string;
  from: Square;
  to: Square;
  color: "w" | "b";
  piece: string;
  captured?: string;
  promotion?: string;
  flags: string;
  moveNumber: number;
  fenBefore: string;
  fenAfter: string;
}

export interface RawGame {
  index: number;
  headers: Record<string, string>;
  movetext: string;
  /** 1-based line of the first movetext line in the original input. */
  line: number;
}

export interface ImportedGame {
  headers: Record<string, string>;
  startFen: string;
  customStart: boolean;
  moves: GameMove[];
  /** Result as written in the input ("1-0", "0-1", "1/2-1/2", "*"), if any. */
  result: string | null;
  /** How the final position stands on the board. */
  ending: "checkmate" | "stalemate" | "insufficient" | "repetition" | "fifty-move" | "unfinished";
  /** Things the importer set aside rather than analyzing. */
  notes: string[];
}

export interface ImportError {
  kind: "empty" | "variant" | "fen" | "syntax" | "illegal" | "ambiguous" | "numbering" | "after-end";
  title: string;
  detail: string;
  fix: string;
  token?: string;
  moveNumber?: number;
  side?: "White" | "Black";
  /** Position before the failing token. */
  lastFen?: string;
  /** Moves that replayed correctly before the failure. */
  validMoves?: number;
  /** Last move that replayed correctly, e.g. "11...Nbd7". */
  lastGood?: string;
}

export type ImportResult = { ok: true; game: ImportedGame } | { ok: false; error: ImportError };

const HEADER_RE = /^\s*\[\s*([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\s*\]\s*$/;
const RESULT_RE = /^(1-0|0-1|1\/2-1\/2|½-½|\*)$/;
const UCI_RE = /^([a-h][1-8])([a-h][1-8])([qrbnQRBN])?$/;
const FIGURINES: Record<string, string> = {
  "♔": "K", "♕": "Q", "♖": "R", "♗": "B", "♘": "N", "♙": "",
  "♚": "K", "♛": "Q", "♜": "R", "♝": "B", "♞": "N", "♟": "",
};
const PIECE_NAME: Record<string, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

/** Split pasted or uploaded text into games. A header block after movetext starts a new game. */
export function splitGames(text: string): RawGame[] {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const games: RawGame[] = [];
  let headers: Record<string, string> = {};
  let body: string[] = [];
  let bodyLine = 0;
  let sawHeader = false;
  let inComment = false;

  const flush = () => {
    const movetext = body.join("\n").trim();
    if (movetext || sawHeader) games.push({ index: games.length, headers, movetext, line: bodyLine || 1 });
    headers = {};
    body = [];
    bodyLine = 0;
    sawHeader = false;
  };

  lines.forEach((line, i) => {
    const m = !inComment ? HEADER_RE.exec(line) : null;
    if (m) {
      if (body.some((l) => l.trim())) flush();
      headers[m[1]] = m[2].replace(/\\(["\\])/g, "$1");
      sawHeader = true;
      return;
    }
    if (!bodyLine && line.trim()) bodyLine = i + 1;
    body.push(line);
    // Track brace comments so a "[...]" line inside a comment is not read as a header.
    for (const ch of line) {
      if (ch === "{") inComment = true;
      else if (ch === "}") inComment = false;
    }
  });
  flush();
  return games.filter((g) => g.movetext || Object.keys(g.headers).length);
}

interface Token {
  type: "move" | "number" | "result";
  text: string;
  /** For number tokens: the number and whether it was written "N..." (Black to move). */
  n?: number;
  black?: boolean;
}

function tokenize(movetext: string): { tokens: Token[]; variations: number; comments: number } | ImportError {
  const tokens: Token[] = [];
  let variations = 0;
  let comments = 0;
  let depth = 0;
  let i = 0;
  const s = movetext;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "{") {
      const end = s.indexOf("}", i);
      if (end < 0)
        return {
          kind: "syntax",
          title: "A comment is never closed",
          detail: `A "{" comment starts near "${s.slice(i, i + 30).trim()}…" but has no closing "}".`,
          fix: 'Add the missing "}" or delete the comment.',
        };
      comments++;
      i = end + 1;
      continue;
    }
    if (ch === ";" || (ch === "%" && (i === 0 || s[i - 1] === "\n"))) {
      const end = s.indexOf("\n", i);
      comments++;
      i = end < 0 ? s.length : end + 1;
      continue;
    }
    if (ch === "(") { if (depth === 0) variations++; depth++; i++; continue; }
    if (ch === ")") {
      if (depth === 0)
        return {
          kind: "syntax",
          title: 'Unmatched ")"',
          detail: 'A ")" closes a variation that was never opened.',
          fix: 'Remove the stray ")" or add the matching "(".',
        };
      depth--; i++; continue;
    }
    let j = i;
    while (j < s.length && !/[\s{}();]/.test(s[j])) j++;
    let word = s.slice(i, j);
    i = j;
    if (depth > 0) continue; // side variations are set aside, not analyzed
    if (word.startsWith("$")) continue; // numeric annotation glyph
    if (RESULT_RE.test(word)) { tokens.push({ type: "result", text: word === "½-½" ? "1/2-1/2" : word }); continue; }
    // "12." / "12..." / "12…" possibly glued to the move: "12.Nf3"
    const num = /^(\d+)\s*(\.+|…)?/.exec(word);
    if (num && (num[2] || num[0].length === word.length)) {
      const dots = num[2] ?? "";
      tokens.push({ type: "number", text: num[0], n: Number(num[1]), black: dots.length >= 2 || dots === "…" });
      word = word.slice(num[0].length).replace(/^\.+/, "");
      if (!word) continue;
    } else if (/^\.+$/.test(word)) continue;
    if (/^(e\.?p\.?|ep)$/i.test(word)) continue;
    if (/^[!?]+$/.test(word) || /^(\+-|-\+|=|\+=|=\+|±|∓|∞|N)$/.test(word)) continue; // bare evaluation symbols
    tokens.push({ type: "move", text: word });
  }
  if (depth > 0)
    return {
      kind: "syntax",
      title: "A variation is never closed",
      detail: 'A "(" opens a side variation that has no closing ")".',
      fix: 'Add the missing ")" or remove the variation.',
    };
  return { tokens, variations, comments };
}

/** Normalise notation only: figurines, zero-castling, annotation suffixes. Never changes which move is meant. */
export function normalizeMoveToken(raw: string): string {
  let t = raw;
  for (const [f, l] of Object.entries(FIGURINES)) t = t.split(f).join(l);
  t = t.replace(/[!?]+$/g, "").replace(/(e\.p\.|ep)$/i, "");
  t = t.replace(/^0-0-0/, "O-O-O").replace(/^0-0/, "O-O").replace(/^o-o-o/i, "O-O-O").replace(/^o-o/i, "O-O");
  t = t.replace(/[!?]+/g, "");
  return t;
}

function toGameMove(m: Move, moveNumber: number): GameMove {
  return {
    san: m.san,
    uci: m.from + m.to + (m.promotion ?? ""),
    from: m.from,
    to: m.to,
    color: m.color,
    piece: m.piece,
    captured: m.captured,
    promotion: m.promotion,
    flags: m.flags,
    moveNumber,
    fenBefore: m.before,
    fenAfter: m.after,
  };
}

function tryMove(chess: Chess, token: string): Move | null {
  const uci = UCI_RE.exec(token);
  try {
    if (uci) return chess.move({ from: uci[1], to: uci[2], promotion: uci[3]?.toLowerCase() });
    return chess.move(token, { strict: false });
  } catch {
    return null;
  }
}

function listSans(sans: string[], max = 8): string {
  const shown = sans.slice(0, max).join(", ");
  return sans.length > max ? `${shown}, …` : shown;
}

/** Explain why a token cannot be played in this position. */
function diagnose(chess: Chess, raw: string, token: string): Pick<ImportError, "kind" | "detail" | "fix"> {
  const side = chess.turn() === "w" ? "White" : "Black";
  const other = side === "White" ? "Black" : "White";
  const legal = chess.moves({ verbose: true });
  const inCheck = chess.isCheck();
  const checkNote = inCheck
    ? ` ${side} is in check here, so the move must answer the check. Legal moves: ${listSans(legal.map((m) => m.san))}.`
    : "";

  if (/^O-O(-O)?[+#]?$/.test(token)) {
    const long = token.startsWith("O-O-O");
    const rights = chess.getCastlingRights(chess.turn());
    const has = long ? rights.q : rights.k;
    const reason = inCheck
      ? "the king is in check"
      : !has
        ? "the king or that rook has already moved (or the starting position does not allow it)"
        : "a square between the king and rook is occupied, or the king would cross an attacked square";
    return {
      kind: "illegal",
      detail: `${side} cannot castle ${long ? "queenside" : "kingside"} here: ${reason}.`,
      fix: "Check that no earlier move is missing or mistyped, then correct this move.",
    };
  }

  const m = /^([KQRBN])?([a-h])?([1-8])?(x)?([a-h][1-8])(?:=?([QRBN]))?[+#]?$/.exec(token);
  if (!m && !UCI_RE.test(token)) {
    return {
      kind: "syntax",
      detail: `"${raw}" is not a chess move in algebraic notation.`,
      fix: 'Use moves such as "Nf3", "exd5", "O-O" or "e8=Q". Put commentary inside { } braces.',
    };
  }

  if (m) {
    const piece = (m[1] ?? "P").toLowerCase();
    const dest = m[5];
    const name = PIECE_NAME[piece];
    const toDest = legal.filter((l) => l.to === dest);
    const samePiece = toDest.filter(
      (l) => l.piece === piece && (!m[2] || l.from[0] === m[2]) && (!m[3] || l.from[1] === m[3]),
    );
    // One pawn reaching the last rank shows up as four legal moves (one per promotion piece),
    // so check for a missing promotion before calling the move ambiguous.
    const origins = new Set(samePiece.map((l) => l.from));
    if (piece === "p" && origins.size === 1 && samePiece[0].promotion && !m[6]) {
      const queen = samePiece.find((l) => l.promotion === "q") ?? samePiece[0];
      return {
        kind: "illegal",
        detail: `"${raw}" moves a pawn to the last rank without naming the promotion piece.`,
        fix: `Write the promotion, for example ${queen.san.replace(/[+#]$/, "")}.`,
      };
    }
    if (origins.size > 1) {
      return {
        kind: "ambiguous",
        detail: `"${raw}" is ambiguous: ${origins.size} ${name}s can move to ${dest}.`,
        fix: `Say which one: ${samePiece.map((l) => l.san).join(" or ")}.`,
      };
    }
    // Would this be legal for the other side? That usually means a move is missing.
    try {
      const parts = chess.fen().split(" ");
      parts[1] = parts[1] === "w" ? "b" : "w";
      parts[3] = "-";
      const flipped = new Chess(parts.join(" "));
      {
        const alt = tryMove(flipped, token);
        if (alt)
          return {
            kind: "illegal",
            detail: `It is ${side}'s turn, but "${raw}" is only playable by ${other}.`,
            fix: `A ${side} move is probably missing just before it, or two moves are in the wrong order.`,
          };
      }
    } catch {
      /* flipped position not valid; fall through */
    }
    const has = chess.board().flat().some((sq) => sq && sq.color === chess.turn() && sq.type === piece);
    if (!has) {
      return {
        kind: "illegal",
        detail: `${side} has no ${name} left to play "${raw}".${checkNote}`,
        fix: "Check the piece letter, and that an earlier capture was recorded correctly.",
      };
    }
    const others = toDest.map((l) => l.san);
    return {
      kind: "illegal",
      detail:
        `No ${side.toLowerCase()} ${name} can legally move to ${dest} in this position.` +
        (checkNote || (others.length ? ` Legal moves to ${dest} here: ${listSans(others)}.` : "")),
      fix: "Compare this move and the ones just before it with your scoresheet; one of them is likely mistyped.",
    };
  }
  return {
    kind: "illegal",
    detail: `"${raw}" is not a legal move for ${side} in this position.${checkNote}`,
    fix: "Check the squares against your scoresheet.",
  };
}

function label(moveNumber: number, color: "w" | "b", san: string) {
  return `${moveNumber}${color === "w" ? "." : "..."}${san}`;
}

export function parseGame(raw: RawGame): ImportResult {
  const headers = raw.headers;
  const notes: string[] = [];

  const variant = headers.Variant?.trim();
  if (variant && !/^(standard|chess|from position|normal)$/i.test(variant)) {
    return {
      ok: false,
      error: {
        kind: "variant",
        title: `Unsupported variant: ${variant}`,
        detail: "Variation analyzes standard chess only, so it will not replay this game with standard rules.",
        fix: "Import a standard-chess game instead.",
      },
    };
  }

  let startFen = START_FEN;
  let customStart = false;
  if (headers.FEN && headers.FEN.trim()) {
    const fen = headers.FEN.trim();
    const v = validateFen(fen);
    if (!v.ok) {
      return {
        ok: false,
        error: {
          kind: "fen",
          title: "The starting position (FEN) is not valid",
          detail: `[FEN "${fen}"] was rejected: ${v.error ?? "invalid FEN"}.`,
          fix: "Correct the FEN header, or remove the FEN and SetUp headers if the game began from the normal starting position.",
        },
      };
    }
    startFen = fen;
    customStart = fen !== START_FEN;
  }

  const tk = tokenize(raw.movetext);
  if ("kind" in tk) return { ok: false, error: tk };

  let chess: Chess;
  try {
    chess = new Chess(startFen);
  } catch (e) {
    return {
      ok: false,
      error: {
        kind: "fen",
        title: "The starting position (FEN) is not valid",
        detail: String((e as Error).message ?? e),
        fix: "Correct the FEN header.",
      },
    };
  }

  const moves: GameMove[] = [];
  let result: string | null = null;
  const lastGood = () => (moves.length ? label(moves.at(-1)!.moveNumber, moves.at(-1)!.color, moves.at(-1)!.san) : undefined);
  const fail = (e: Omit<ImportError, "lastFen" | "validMoves" | "lastGood" | "moveNumber" | "side">): ImportResult => ({
    ok: false,
    error: {
      ...e,
      moveNumber: chess.moveNumber(),
      side: chess.turn() === "w" ? "White" : "Black",
      lastFen: chess.fen(),
      validMoves: moves.length,
      lastGood: lastGood(),
    },
  });

  for (const tok of tk.tokens) {
    if (tok.type === "result") { result = tok.text; break; }
    if (tok.type === "number") {
      const expected = chess.moveNumber();
      const turn = chess.turn();
      const mismatch = tok.n !== expected || (tok.black && turn === "w") || (!tok.black && turn === "b" && tok.n === expected);
      if (mismatch) {
        const want = `${expected}${turn === "w" ? "." : "..."}`;
        return fail({
          kind: "numbering",
          title: `Move number "${tok.text}" does not fit the game so far`,
          detail: `After ${lastGood() ?? "the starting position"} the next move should be ${want} (${turn === "w" ? "White" : "Black"} to play), but the text continues with "${tok.text}".`,
          fix: "A move is probably missing or duplicated just before this point. Add or remove it so the numbering lines up.",
          token: tok.text,
        });
      }
      continue;
    }
    const token = normalizeMoveToken(tok.text);
    if (!token) continue;
    if (chess.isGameOver() && chess.isCheckmate()) {
      return fail({
        kind: "after-end",
        title: `"${tok.text}" comes after checkmate`,
        detail: `${lastGood()} is checkmate, so no further move is possible.`,
        fix: "Remove the extra moves, or correct the earlier move if it was not really mate.",
        token: tok.text,
      });
    }
    const moveNumber = chess.moveNumber();
    const mv = tryMove(chess, token);
    if (!mv) {
      const d = diagnose(chess, tok.text, token);
      const side = chess.turn() === "w" ? "White" : "Black";
      return fail({
        ...d,
        title: `Move ${moveNumber}, ${side}: "${tok.text}" cannot be played`,
        token: tok.text,
      });
    }
    moves.push(toGameMove(mv, moveNumber));
  }

  if (moves.length === 0) {
    return {
      ok: false,
      error: {
        kind: "empty",
        title: "No moves found",
        detail: customStart
          ? "The input sets up a position but contains no moves to review."
          : "The input does not contain any chess moves.",
        fix: 'Paste a PGN or a move list such as "1. e4 e5 2. Nf3 Nc6".',
      },
    };
  }

  if (tk.variations) notes.push(`${tk.variations} side variation${tk.variations === 1 ? "" : "s"} in the PGN ${tk.variations === 1 ? "was" : "were"} set aside; only the main line is reviewed.`);
  if (customStart) notes.push("The game starts from a custom position given in the PGN.");
  const headerResult = headers.Result && RESULT_RE.test(headers.Result) ? headers.Result : null;
  if (headerResult && result && headerResult !== result)
    notes.push(`The Result header (${headerResult}) and the result after the moves (${result}) disagree.`);
  result = result ?? headerResult;

  const ending: ImportedGame["ending"] = chess.isCheckmate()
    ? "checkmate"
    : chess.isStalemate()
      ? "stalemate"
      : chess.isInsufficientMaterial()
        ? "insufficient"
        : chess.isThreefoldRepetition()
          ? "repetition"
          : chess.isDrawByFiftyMoves()
            ? "fifty-move"
            : "unfinished";

  return { ok: true, game: { headers, startFen, customStart, moves, result, ending, notes } };
}

/** Short human label for a game in a multi-game file. */
export function describeGame(raw: RawGame): { title: string; meta: string } {
  const h = raw.headers;
  const white = h.White && h.White !== "?" ? h.White : "White";
  const black = h.Black && h.Black !== "?" ? h.Black : "Black";
  const bits = [h.Event && h.Event !== "?" ? h.Event : null, h.Date && !h.Date.startsWith("?") ? h.Date.replace(/\.\?\?/g, "") : null, h.Result && h.Result !== "*" ? h.Result : null];
  const count = (raw.movetext.replace(/\{[^}]*\}/g, "").match(/\d+\s*\.(?!\.)/g) ?? []).length;
  if (count) bits.push(`about ${count} move${count === 1 ? "" : "s"}`);
  return { title: `${white} – ${black}`, meta: bits.filter(Boolean).join(" · ") };
}

export function gameTitle(headers: Record<string, string>): string {
  const white = headers.White && headers.White !== "?" ? headers.White : "White";
  const black = headers.Black && headers.Black !== "?" ? headers.Black : "Black";
  return `${white} – ${black}`;
}
