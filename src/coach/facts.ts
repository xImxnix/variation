// Verified facts about one move of the game.
//
// Everything in here is computed from the rules library (chess.js) and the
// engine's output. The coach text — whether written by the built-in templates or
// by a language model — is only allowed to restate these facts.
import { Chess, type Color, type Move, type PieceSymbol, type Square } from "chess.js";
import type { GameMove } from "../chess/pgn";
import type { MoveReport, Quality } from "../engine/classify";
import { pvToSan, type Eval, type PosAnalysis } from "../engine/evals";

export const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const NAME: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

export interface LineRef {
  baseFen: string;
  sans: string[];
  ucis: string[];
}

export type Cause =
  | { kind: "allows-mate"; n: number; first: string }
  | { kind: "hangs"; piece: PieceSymbol; square: Square; how: "moved-into" | "removed-defender" | "left-attacked" | "exposed"; by: string; byCheck: boolean; net: number; defender?: PieceSymbol; defenderFrom?: Square }
  | { kind: "allows-fork"; by: string; targets: { piece: PieceSymbol; square: Square }[]; net: number }
  | { kind: "loses-material"; net: number; first: string; firstIsCheck: boolean }
  | { kind: "missed-mate"; n: number }
  | { kind: "missed-material"; net: number }
  | { kind: "no-recapture"; square: Square; piece: PieceSymbol }
  | { kind: "king-exposed"; checks: number; first: string }
  | { kind: "gave-up-advantage" }
  | { kind: "positional" };

export type Merit =
  | { kind: "mate"; n: number }
  | { kind: "captures"; piece: PieceSymbol; square: Square; defended: boolean; net: number }
  | { kind: "fork"; targets: { piece: PieceSymbol; square: Square }[]; check: boolean }
  | { kind: "wins-material"; net: number }
  | { kind: "check" }
  | { kind: "saves-piece"; piece: PieceSymbol; square: Square }
  | { kind: "recaptures"; square: Square }
  | { kind: "castles"; side: "kingside" | "queenside" }
  | { kind: "develops"; piece: PieceSymbol; square: Square }
  | { kind: "pawn-break"; target: Square }
  | { kind: "passed-pawn"; square: Square }
  | { kind: "queen-trade"; ahead: number }
  | { kind: "king-activity"; square: Square }
  | { kind: "open-file"; file: string };

export interface Facts {
  index: number;
  moveNumber: number;
  color: Color;
  side: "White" | "Black";
  opponent: "White" | "Black";
  fenBefore: string;
  fenAfter: string;
  played: { san: string; uci: string; piece: PieceSymbol; from: Square; to: Square; captured?: PieceSymbol };
  best: { san: string; uci: string; piece: PieceSymbol; from: Square; to: Square; captured?: PieceSymbol } | null;
  playedIsBest: boolean;
  quality: Quality;
  loss: number;
  evalBefore: Eval;
  evalAfter: Eval;
  winBefore: number;
  winAfter: number;
  depth: number;
  shallow: boolean;
  close: boolean;
  onlyMove: boolean;
  secondGap: number | null;
  second: { san: string; eval: Eval } | null;
  /** Engine's preferred line from the position before the move. */
  bestLine: LineRef;
  /** Engine's best continuation after the move that was played. */
  refutation: LineRef;
  phase: "opening" | "middlegame" | "endgame";
  /** Material in pawn units, kings excluded. */
  material: { white: number; black: number };
  causes: Cause[];
  merits: Merit[];
  themes: string[];
}

export function material(fen: string): { w: number; b: number; wNonPawn: number; bNonPawn: number; queens: number } {
  let w = 0, b = 0, wNonPawn = 0, bNonPawn = 0, queens = 0;
  for (const ch of fen.split(" ")[0]) {
    const lower = ch.toLowerCase() as PieceSymbol;
    if (!(lower in VALUE)) continue;
    const v = VALUE[lower];
    if (lower === "q") queens++;
    if (ch === lower) { b += v; if (lower !== "p") bNonPawn += v; }
    else { w += v; if (lower !== "p") wNonPawn += v; }
  }
  return { w, b, wNonPawn, bNonPawn, queens };
}

/** Endgame: each side has at most 13 points of pieces (kings and pawns excluded). */
export function isEndgame(fen: string): boolean {
  const m = material(fen);
  return m.wNonPawn <= 13 && m.bNonPawn <= 13;
}

export function phaseOf(fen: string, ply: number): Facts["phase"] {
  if (isEndgame(fen)) return "endgame";
  return ply < 20 ? "opening" : "middlegame";
}

function play(fen: string, ucis: string[], max = 99): Move[] {
  const chess = new Chess(fen);
  const out: Move[] = [];
  for (const u of ucis.slice(0, max)) {
    try {
      out.push(chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }));
    } catch {
      break;
    }
  }
  return out;
}

/**
 * Net material change for `color` along an engine line. Reads up to `plies`
 * moves, then keeps going while captures continue so an exchange is not cut in half.
 */
export function lineMaterial(fen: string, ucis: string[], color: Color, plies = 8): number {
  const moves = play(fen, ucis);
  if (!moves.length) return 0;
  let end = Math.min(plies, moves.length);
  while (end < moves.length && (moves[end].captured || moves[end - 1]?.captured)) end++;
  const start = material(fen);
  const fin = material(moves[end - 1].after);
  const d = fin.w - fin.b - (start.w - start.b);
  return color === "w" ? d : -d;
}

function attackedBy(chess: Chess, from: Square, color: Color): { piece: PieceSymbol; square: Square }[] {
  const enemy: Color = color === "w" ? "b" : "w";
  const mover = chess.get(from);
  const out: { piece: PieceSymbol; square: Square }[] = [];
  if (!mover) return out;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq || sq.color !== enemy) continue;
      if (!chess.attackers(sq.square, color).includes(from)) continue;
      const defenders = chess.attackers(sq.square, enemy).length;
      const outnumbered = chess.attackers(sq.square, color).length > defenders;
      if (sq.type === "k" || VALUE[sq.type] > VALUE[mover.type] || defenders === 0 || outnumbered) out.push({ piece: sq.type, square: sq.square });
    }
  }
  return out;
}

function isPassed(chess: Chess, square: Square, color: Color): boolean {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]);
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq || sq.type !== "p" || sq.color === color) continue;
      const f = sq.square.charCodeAt(0) - 97;
      const r = Number(sq.square[1]);
      if (Math.abs(f - file) > 1) continue;
      if (color === "w" ? r > rank : r < rank) return false;
    }
  }
  return true;
}

function fileHasPawns(chess: Chess, file: string): boolean {
  return chess.board().some((row) => row.some((sq) => sq && sq.type === "p" && sq.square[0] === file));
}

function describeMove(m: Move) {
  return { san: m.san, uci: m.from + m.to + (m.promotion ?? ""), piece: m.piece, from: m.from, to: m.to, captured: m.captured };
}

export function buildFacts(
  index: number,
  move: GameMove,
  prev: GameMove | undefined,
  report: MoveReport,
  before: PosAnalysis,
  after: PosAnalysis,
): Facts {
  const color = move.color;
  const enemy: Color = color === "w" ? "b" : "w";
  const side = color === "w" ? "White" : "Black";
  const opponent = color === "w" ? "Black" : "White";

  const bestUcis = before.lines[0]?.pv ?? [];
  const refUcis = after.lines[0]?.pv ?? [];
  const bestMoves = play(move.fenBefore, bestUcis, 12);
  const refMoves = play(move.fenAfter, refUcis, 12);
  const bestLine: LineRef = { baseFen: move.fenBefore, sans: bestMoves.map((m) => m.san), ucis: bestMoves.map((m) => m.from + m.to + (m.promotion ?? "")) };
  const refutation: LineRef = { baseFen: move.fenAfter, sans: refMoves.map((m) => m.san), ucis: refMoves.map((m) => m.from + m.to + (m.promotion ?? "")) };
  const best = bestMoves[0] ? describeMove(bestMoves[0]) : null;

  const cBefore = new Chess(move.fenBefore);
  const cAfter = new Chess(move.fenAfter);
  const causes: Cause[] = [];
  const merits: Merit[] = [];
  const themes: string[] = [];
  const mat = material(move.fenBefore);

  const mateFor = (e: Eval, c: Color): number | null =>
    e.mate !== undefined && (c === "w" ? e.mate > 0 : e.mate < 0) ? Math.abs(e.mate) : null;

  // ---- What went wrong with the move that was played -------------------------------------
  if (!report.playedIsBest && report.loss >= 2) {
    const oppMate = mateFor(report.evalAfter, enemy);
    const hadOppMateBefore = mateFor(report.evalBefore, enemy);
    if (oppMate && !hadOppMateBefore && refMoves[0]) {
      causes.push({ kind: "allows-mate", n: oppMate, first: refMoves[0].san });
      themes.push("king safety");
    }
    const ownMateBefore = mateFor(report.evalBefore, color);
    if (ownMateBefore && !mateFor(report.evalAfter, color)) {
      causes.push({ kind: "missed-mate", n: ownMateBefore });
      themes.push("missed mate");
    }

    const refNet = lineMaterial(move.fenAfter, refUcis, enemy);
    const first = refMoves[0];
    if (!oppMate && first) {
      const firstIsCheck = /[+#]/.test(first.san);
      // A recapture on the square where the game move just captured is an exchange, not a piece left hanging.
      const isRecapture = !!move.captured && first.to === move.to;
      if (first.captured && refNet >= 1 && !isRecapture) {
        const sq = first.to;
        const victim = first.captured;
        // An en passant capture removes a pawn that is not on the destination square; treat it as a plain capture.
        const defendersAfter = cAfter.attackers(sq, color);
        let how: "moved-into" | "removed-defender" | "left-attacked" | "exposed" = "exposed";
        let defender: PieceSymbol | undefined;
        let defenderFrom: Square | undefined;
        if (sq === move.to) how = "moved-into";
        else {
          const defendedByMover = cBefore.attackers(sq, color).includes(move.from);
          const stillDefends = defendersAfter.includes(move.to);
          const wasCapturable = cBefore.attackers(sq, enemy).length > 0;
          if (defendedByMover && !stillDefends) {
            how = "removed-defender";
            defender = move.piece as PieceSymbol;
            defenderFrom = move.from;
          } else if (wasCapturable) how = "left-attacked";
        }
        if (VALUE[victim] >= 3 || refNet >= 2 || victim === "p") {
          causes.push({ kind: "hangs", piece: victim, square: sq, how, by: first.san, byCheck: firstIsCheck, net: refNet, defender, defenderFrom });
          themes.push(how === "removed-defender" ? "removing the defender" : "loose piece");
        }
      } else {
        const targets = attackedBy(new Chess(first.after), first.to, enemy);
        if (targets.length >= 2 && refNet >= 1) {
          causes.push({ kind: "allows-fork", by: first.san, targets, net: refNet });
          themes.push("double attack");
        } else if (refNet >= 2) causes.push({ kind: "loses-material", net: refNet, first: first.san, firstIsCheck });
        if (firstIsCheck && refNet >= 2) themes.push("check with tempo");
      }
      // A king hunt: the reply is a check and most of the opponent's next moves are checks too.
      const oppMoves = refMoves.filter((_m, i) => i % 2 === 0).slice(0, 4);
      const checks = oppMoves.filter((m) => /[+#]/.test(m.san)).length;
      if (!causes.length && firstIsCheck && checks >= 3) {
        causes.push({ kind: "king-exposed", checks, first: first.san });
        themes.push("king safety");
      }
    }

    // Did the player decline a recapture?
    if (prev?.captured && best?.captured && best.to === prev.to && move.to !== prev.to) {
      causes.push({ kind: "no-recapture", square: prev.to, piece: best.captured });
    }

    const bestNet = lineMaterial(move.fenBefore, bestUcis, color);
    if (!ownMateBefore && bestNet >= 2 && bestNet - Math.max(0, -refNet) >= 2 && !causes.some((c) => c.kind === "hangs" || c.kind === "allows-mate")) {
      causes.push({ kind: "missed-material", net: bestNet });
      themes.push("missed tactic");
    }
    if (!causes.length) {
      if (report.winBefore >= 70 && report.winAfter < 60) causes.push({ kind: "gave-up-advantage" });
      else causes.push({ kind: "positional" });
    }
  }

  // ---- What the engine's move achieves ---------------------------------------------------
  const bm = bestMoves[0];
  if (bm) {
    const afterBest = new Chess(bm.after);
    const bestNet = lineMaterial(move.fenBefore, bestUcis, color);
    const m = mateFor(report.evalBefore, color);
    if (m) merits.push({ kind: "mate", n: m });
    const isCheck = /[+#]/.test(bm.san);
    const targets = attackedBy(afterBest, bm.to, color);
    if (bm.captured) {
      const defended = cBefore.attackers(bm.to, enemy).length > 0;
      if (prev?.captured && prev.to === bm.to) merits.push({ kind: "recaptures", square: bm.to });
      else merits.push({ kind: "captures", piece: bm.captured, square: bm.to, defended, net: bestNet });
    }
    if (targets.length >= 2) merits.push({ kind: "fork", targets, check: isCheck });
    else if (isCheck && !m) merits.push({ kind: "check" });
    if (bestNet >= 2 && !merits.some((x) => x.kind === "captures" && x.net >= 2)) merits.push({ kind: "wins-material", net: bestNet });

    // Does it rescue the piece that the game move left to be captured?
    const hang = causes.find((c): c is Extract<Cause, { kind: "hangs" }> => c.kind === "hangs" && c.how !== "moved-into");
    if (hang) {
      const stillThere = afterBest.get(hang.square);
      const moved = bm.from === hang.square;
      const nowDefended = afterBest.attackers(hang.square, color).length > cAfter.attackers(hang.square, color).length;
      if (moved || (stillThere && nowDefended)) merits.push({ kind: "saves-piece", piece: hang.piece, square: hang.square });
    }
    if (bm.flags.includes("k") || bm.flags.includes("q")) merits.push({ kind: "castles", side: bm.flags.includes("k") ? "kingside" : "queenside" });
    const homeRank = color === "w" ? "1" : "8";
    if ((bm.piece === "n" || bm.piece === "b") && bm.from[1] === homeRank && !bm.captured && index < 30)
      merits.push({ kind: "develops", piece: bm.piece, square: bm.to });
    if (bm.piece === "p" && !bm.captured) {
      const f = bm.to.charCodeAt(0);
      const r = Number(bm.to[1]) + (color === "w" ? 1 : -1);
      for (const df of [-1, 1]) {
        const sq = (String.fromCharCode(f + df) + r) as Square;
        if (f + df < 97 || f + df > 104 || r < 1 || r > 8) continue;
        const p = afterBest.get(sq);
        if (p && p.type === "p" && p.color === enemy) {
          merits.push({ kind: "pawn-break", target: sq });
          themes.push("pawn break");
          break;
        }
      }
      if (isPassed(afterBest, bm.to, color) && (color === "w" ? Number(bm.to[1]) >= 5 : Number(bm.to[1]) <= 4))
        merits.push({ kind: "passed-pawn", square: bm.to });
    }
    const reply = bestMoves[1];
    if (bm.piece === "q" && bm.captured === "q" ) {
      const ahead = color === "w" ? mat.w - mat.b : mat.b - mat.w;
      merits.push({ kind: "queen-trade", ahead });
      themes.push("trade");
    } else if (reply && bm.piece === "q" && reply.captured === "q" && bestMoves[2]?.captured) {
      const ahead = color === "w" ? mat.w - mat.b : mat.b - mat.w;
      merits.push({ kind: "queen-trade", ahead });
      themes.push("trade");
    }
    if (bm.piece === "k" && isEndgame(move.fenBefore) && !bm.captured) merits.push({ kind: "king-activity", square: bm.to });
    if (bm.piece === "r" && !bm.captured && !fileHasPawns(afterBest, bm.to[0]) && fileHasPawns(cBefore, bm.from[0]) )
      merits.push({ kind: "open-file", file: bm.to[0] });
  }

  if (move.captured && refMoves[0]?.captured && refMoves[0].to === move.to) themes.push("trade");
  if (isEndgame(move.fenBefore)) themes.push("endgame");

  let second: Facts["second"] = null;
  if (before.lines[1]?.pv.length) {
    const s = pvToSan(move.fenBefore, before.lines[1].pv, 1).san[0];
    if (s) second = { san: s, eval: before.lines[1].eval };
  }

  return {
    index,
    moveNumber: move.moveNumber,
    color,
    side,
    opponent,
    fenBefore: move.fenBefore,
    fenAfter: move.fenAfter,
    played: { san: move.san, uci: move.uci, piece: move.piece as PieceSymbol, from: move.from, to: move.to, captured: move.captured as PieceSymbol | undefined },
    best,
    playedIsBest: report.playedIsBest,
    quality: report.quality,
    loss: report.loss,
    evalBefore: report.evalBefore,
    evalAfter: report.evalAfter,
    winBefore: report.winBefore,
    winAfter: report.winAfter,
    depth: report.depth,
    shallow: report.shallow,
    close: report.close,
    onlyMove: report.onlyMove,
    secondGap: report.secondGap,
    second,
    bestLine,
    refutation,
    phase: phaseOf(move.fenBefore, index),
    material: { white: mat.w, black: mat.b },
    causes,
    merits,
    themes: [...new Set(themes)],
  };
}
