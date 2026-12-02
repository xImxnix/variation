// Move-quality classification. The method is documented in docs/METHOD.md and
// shown in the app; keep the two in sync when changing thresholds.
import { Chess } from "chess.js";
import type { GameMove } from "../chess/pgn";
import { winPctFor, type Eval, type PosAnalysis } from "./evals";

export type Quality = "best" | "good" | "inaccuracy" | "mistake" | "blunder" | "forced";

/** Loss of win probability (percentage points, mover's perspective) at which each label starts. */
export const THRESHOLDS = { inaccuracy: 5, mistake: 10, blunder: 20 } as const;
/** The best move counts as an "only move" when the second-best line is at least this much worse. */
export const ONLY_MOVE_GAP = 20;
/** Lines closer than this are reported as comparably good. */
export const CLOSE_GAP = 3;
/** Below this depth the app says the analysis is shallow. */
export const SHALLOW_DEPTH = 12;

export const QUALITY_LABEL: Record<Quality, string> = {
  best: "Best",
  good: "Good",
  inaccuracy: "Inaccuracy",
  mistake: "Mistake",
  blunder: "Blunder",
  forced: "Forced",
};
/** Conventional annotation symbols, so labels never rely on color alone. */
export const QUALITY_SYMBOL: Record<Quality, string> = {
  best: "",
  good: "",
  inaccuracy: "?!",
  mistake: "?",
  blunder: "??",
  forced: "",
};

export interface MoveReport {
  index: number;
  quality: Quality;
  /** Win-probability points lost by the mover (0–100). */
  loss: number;
  winBefore: number;
  winAfter: number;
  evalBefore: Eval;
  evalAfter: Eval;
  bestUci: string | null;
  playedIsBest: boolean;
  /** Shallower of the two searches this judgement rests on. */
  depth: number;
  shallow: boolean;
  /** The engine's top two moves were within CLOSE_GAP points. */
  close: boolean;
  /** Win-probability gap between the engine's first and second choice, if two lines were searched. */
  secondGap: number | null;
  /** The engine's first choice was the only move that kept the evaluation. */
  onlyMove: boolean;
  /** Both positions were searched in the refinement pass. */
  refined: boolean;
}

export function reportMove(
  index: number,
  move: GameMove,
  before: PosAnalysis | undefined,
  after: PosAnalysis | undefined,
  refinedDepth: number,
): MoveReport | null {
  if (!before || !after || !before.lines.length || !after.lines.length) return null;
  const color = move.color;
  const bestLine = before.lines[0];
  const evalBefore = bestLine.eval;
  const evalAfter = after.lines[0].eval;
  const winBefore = winPctFor(evalBefore, color);
  const winAfterRaw = winPctFor(evalAfter, color);
  const bestUci = bestLine.pv[0] ?? null;
  const playedIsBest = bestUci === move.uci;
  const legalCount = new Chess(move.fenBefore).moves().length;

  let loss = Math.max(0, winBefore - winAfterRaw);
  if (playedIsBest) loss = 0;

  let secondGap: number | null = null;
  if (before.lines[1]) secondGap = Math.max(0, winBefore - winPctFor(before.lines[1].eval, color));
  // When the played move is the engine's second line, the two were compared in the same search:
  // use that gap if it is smaller, so search noise between two separate searches is not counted as a loss.
  if (!playedIsBest && before.lines[1]?.pv[0] === move.uci && secondGap !== null) loss = Math.min(loss, secondGap);

  let quality: Quality;
  if (legalCount === 1) quality = "forced";
  else if (playedIsBest) quality = "best";
  else if (loss >= THRESHOLDS.blunder) quality = "blunder";
  else if (loss >= THRESHOLDS.mistake) quality = "mistake";
  else if (loss >= THRESHOLDS.inaccuracy) quality = "inaccuracy";
  else quality = "good";

  const afterDepth = after.terminal ? before.depth : after.depth;
  const depth = Math.min(before.depth, afterDepth);
  return {
    index,
    quality,
    loss,
    winBefore,
    winAfter: playedIsBest ? Math.max(winAfterRaw, Math.min(winBefore, winAfterRaw)) : winAfterRaw,
    evalBefore,
    evalAfter,
    bestUci,
    playedIsBest,
    depth,
    shallow: depth < SHALLOW_DEPTH,
    close: secondGap !== null && secondGap < CLOSE_GAP,
    secondGap,
    onlyMove: secondGap !== null && secondGap >= ONLY_MOVE_GAP && legalCount > 1,
    refined: before.multipv >= 2 && (after.terminal || after.multipv >= 2) && depth >= Math.min(refinedDepth, SHALLOW_DEPTH),
  };
}

export function countQualities(reports: (MoveReport | null)[], moves: GameMove[], color: "w" | "b") {
  const counts: Record<Quality, number> = { best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, forced: 0 };
  reports.forEach((r, i) => {
    if (r && moves[i].color === color) counts[r.quality]++;
  });
  return counts;
}
