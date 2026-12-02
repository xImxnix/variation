// Evaluations are always stored and shown from White's point of view.
// Mate scores are kept apart from centipawn scores and never mixed into them.
import { Chess } from "chess.js";

export interface Eval {
  /** Centipawns, White's perspective. */
  cp?: number;
  /** Moves to mate; positive = White mates, negative = Black mates. Never 0. */
  mate?: number;
  /** The game is over on the board in this position. */
  over?: "w" | "b" | "draw";
}

export interface PvLine {
  eval: Eval;
  /** Principal variation in UCI (e2e4) notation. */
  pv: string[];
}

export interface PosAnalysis {
  fen: string;
  depth: number;
  multipv: number;
  lines: PvLine[];
  terminal: boolean;
  nodes?: number;
}

/**
 * Win probability (0–100) for White from an evaluation.
 * Logistic curve fitted to real game outcomes, as published by Lichess:
 *   win% = 50 + 50 * (2 / (1 + exp(-0.00368208 * centipawns)) - 1)
 * A forced mate counts as 100 / 0.
 */
export function whiteWinPct(e: Eval): number {
  if (e.over) return e.over === "w" ? 100 : e.over === "b" ? 0 : 50;
  if (e.mate !== undefined) return e.mate > 0 ? 100 : 0;
  const cp = Math.max(-2000, Math.min(2000, e.cp ?? 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function winPctFor(e: Eval, color: "w" | "b"): number {
  const w = whiteWinPct(e);
  return color === "w" ? w : 100 - w;
}

/** "+0.42", "−1.30", "#5", "#−3", "1-0", "½". Always White's perspective. */
export function formatEval(e: Eval | undefined): string {
  if (!e) return "–";
  if (e.over) return e.over === "w" ? "1-0" : e.over === "b" ? "0-1" : "½-½";
  if (e.mate !== undefined) return e.mate > 0 ? `#${e.mate}` : `#−${Math.abs(e.mate)}`;
  const v = (e.cp ?? 0) / 100;
  if (Math.abs(v) < 0.005) return "0.00";
  return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`;
}

/** A sentence-level description of an evaluation, from White's perspective. */
export function describeEval(e: Eval): string {
  if (e.over) return e.over === "draw" ? "the game is drawn" : `${e.over === "w" ? "White" : "Black"} has won`;
  if (e.mate !== undefined) return `${e.mate > 0 ? "White" : "Black"} has a forced mate in ${Math.abs(e.mate)}`;
  const cp = e.cp ?? 0;
  const side = cp > 0 ? "White" : "Black";
  const a = Math.abs(cp);
  if (a < 30) return "the position is level";
  if (a < 80) return `${side} is slightly better`;
  if (a < 180) return `${side} is clearly better`;
  if (a < 400) return `${side} has a winning advantage`;
  return `${side} is completely winning`;
}

/** Key that identifies a position for caching (ignores the move counters). */
export function positionKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

/** If the game is over on the board, the evaluation is known without the engine. */
export function terminalEval(fen: string): Eval | null {
  const c = new Chess(fen);
  if (c.isCheckmate()) return { over: c.turn() === "w" ? "b" : "w" };
  if (c.isStalemate() || c.isInsufficientMaterial()) return { over: "draw" };
  return null;
}

/** Convert an engine score (side to move) to White's perspective. */
export function toWhiteEval(turn: "w" | "b", raw: { cp?: number; mate?: number }): Eval {
  const sign = turn === "w" ? 1 : -1;
  if (raw.mate !== undefined) {
    // "mate 0" only appears for a mated side to move; terminal positions are handled before the engine runs.
    if (raw.mate === 0) return { over: turn === "w" ? "b" : "w" };
    return { mate: raw.mate * sign };
  }
  return { cp: (raw.cp ?? 0) * sign };
}

/** Convert a UCI principal variation into SAN, stopping at the first move that is not legal. */
export function pvToSan(fen: string, pv: string[], max = 12): { san: string[]; fens: string[] } {
  const chess = new Chess(fen);
  const san: string[] = [];
  const fens: string[] = [];
  for (const u of pv.slice(0, max)) {
    try {
      const m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      san.push(m.san);
      fens.push(m.after);
    } catch {
      break;
    }
  }
  return { san, fens };
}

/** Render SAN moves with move numbers, e.g. "14.Nxe5 dxe5 15.Qh5" or "14...Qd7 15.Rd1". */
export function numberLine(fen: string, sans: string[]): string {
  const parts = fen.split(" ");
  let n = Number(parts[5] ?? 1);
  let white = parts[1] === "w";
  const out: string[] = [];
  sans.forEach((s, i) => {
    if (white) out.push(`${n}.${s}`);
    else {
      out.push(i === 0 ? `${n}...${s}` : s);
      n++;
    }
    white = !white;
  });
  return out.join(" ");
}
