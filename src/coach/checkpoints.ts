// Checkpoint selection. A checkpoint exists only where the engine evidence
// supports one; nothing is added to reach a target count.
import type { GameMove } from "../chess/pgn";
import { ONLY_MOVE_GAP, THRESHOLDS, type MoveReport } from "../engine/classify";
import { whiteWinPct, type PosAnalysis } from "../engine/evals";
import { isEndgame, type Facts } from "./facts";

export type CheckpointKind = "blunder" | "mistake" | "missed-tactic" | "defense" | "opportunity" | "mate-found" | "endgame";

export interface Checkpoint {
  /** Index of the move in the game (0-based). The board shows the position after it. */
  index: number;
  kind: CheckpointKind;
  title: string;
  /** The move after which the loser never got back into the game. */
  decisive: boolean;
  positive: boolean;
  /** Short glyph used on the graph and move list in addition to color. */
  mark: string;
}

export type ReviewSide = "w" | "b" | "both";

const MAX_ERRORS = 8;
const MAX_POSITIVE = 3;

export function findCheckpoints(
  moves: GameMove[],
  reports: (MoveReport | null)[],
  facts: (Facts | null)[],
  analyses: (PosAnalysis | null)[],
  review: ReviewSide,
): Checkpoint[] {
  const reviewed = (i: number) => review === "both" || moves[i].color === review;
  const out = new Map<number, Checkpoint>();

  // --- The decisive turning point, if the game has one --------------------------------------
  let decisiveIndex = -1;
  const last = analyses[moves.length];
  if (last?.lines.length) {
    const finalWhite = whiteWinPct(last.lines[0].eval);
    const loser = finalWhite >= 80 ? "b" : finalWhite <= 20 ? "w" : null;
    if (loser) {
      for (let i = moves.length - 1; i >= 0; i--) {
        const r = reports[i];
        if (!r) break;
        if (moves[i].color !== loser) continue;
        if (r.winAfter >= 40) break; // the loser was still in the game after this move
        if (r.loss >= THRESHOLDS.mistake && r.winBefore >= 40) {
          decisiveIndex = i;
          break;
        }
      }
    }
  }

  // --- Consequential mistakes ---------------------------------------------------------------
  const errors: number[] = [];
  reports.forEach((r, i) => {
    if (!r || r.loss < THRESHOLDS.mistake) return;
    if (!reviewed(i) && i !== decisiveIndex) return;
    if (r.winAfter >= 85 && i !== decisiveIndex) return; // still winning easily: not consequential
    errors.push(i);
  });
  errors.sort((a, b) => reports[b]!.loss - reports[a]!.loss);
  for (const i of errors.slice(0, MAX_ERRORS).concat(decisiveIndex >= 0 ? [decisiveIndex] : [])) {
    const r = reports[i]!;
    const f = facts[i];
    const missed = !!f?.causes.some((c) => c.kind === "missed-mate" || c.kind === "missed-material");
    const kind: CheckpointKind = missed ? "missed-tactic" : r.loss >= THRESHOLDS.blunder ? "blunder" : "mistake";
    const decisive = i === decisiveIndex;
    const base = kind === "missed-tactic" ? "Missed tactic" : kind === "blunder" ? "Blunder" : "Mistake";
    out.set(i, {
      index: i,
      kind,
      title: decisive ? `Turning point · ${base.toLowerCase()}` : base,
      decisive,
      positive: false,
      mark: kind === "blunder" ? "??" : "?",
    });
  }

  // --- Moves the player had to find ---------------------------------------------------------
  const positives: { i: number; gap: number; kind: CheckpointKind }[] = [];
  reports.forEach((r, i) => {
    if (!r || !reviewed(i) || out.has(i)) return;
    if (!r.playedIsBest || r.secondGap === null) return;
    const prev = i > 0 ? reports[i - 1] : null;
    const mover = moves[i].color;
    const mateBefore = r.evalBefore.mate !== undefined && (mover === "w" ? r.evalBefore.mate > 0 : r.evalBefore.mate < 0);
    const mateEarlier = prev && prev.evalBefore.mate !== undefined && (mover === "w" ? prev.evalBefore.mate > 0 : prev.evalBefore.mate < 0);
    // The first move of a forced mate the player went on to deliver.
    if (mateBefore && !mateEarlier && Math.abs(r.evalBefore.mate!) >= 2) {
      const delivered = moves.slice(i).filter((m) => m.color === mover).every((_m, k) => reports[i + 2 * k]?.playedIsBest) && moves.at(-1)!.san.includes("#");
      if (delivered) positives.push({ i, gap: 100, kind: "mate-found" });
      return;
    }
    if (r.onlyMove && r.secondGap >= ONLY_MOVE_GAP && r.winBefore <= 65 && r.winBefore >= 20) positives.push({ i, gap: r.secondGap, kind: "defense" });
    // Punishing an error: the best move, clearly ahead of the alternatives, right after the opponent slipped.
    else if (r.secondGap >= THRESHOLDS.mistake && r.winBefore > 60 && prev && prev.loss >= THRESHOLDS.mistake) positives.push({ i, gap: r.secondGap, kind: "opportunity" });
  });
  positives.sort((a, b) => b.gap - a.gap);
  for (const p of positives.slice(0, MAX_POSITIVE)) {
    out.set(p.i, {
      index: p.i,
      kind: p.kind,
      title: p.kind === "defense" ? "Only move found" : p.kind === "mate-found" ? "Forced mate found" : "Opportunity taken",
      decisive: false,
      positive: true,
      mark: "!",
    });
  }

  // --- Transition into an endgame -----------------------------------------------------------
  for (let i = 0; i < moves.length; i++) {
    if (!isEndgame(moves[i].fenAfter) || isEndgame(moves[i].fenBefore)) continue;
    const stays = moves.slice(i).every((m) => isEndgame(m.fenAfter));
    if (stays && moves.length - i >= 6 && !out.has(i) && reports[i]) {
      out.set(i, {
        index: i,
        kind: "endgame",
        title: moves[i].captured ? "Trade into an endgame" : "Into the endgame",
        decisive: false,
        positive: false,
        mark: "◇",
      });
    }
    if (stays) break;
  }

  return [...out.values()].sort((a, b) => a.index - b.index);
}
