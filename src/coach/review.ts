// Assembles reports, facts and checkpoints from whatever analysis exists so far.
import type { GameMove } from "../chess/pgn";
import { countQualities, reportMove, THRESHOLDS, type MoveReport, type Quality } from "../engine/classify";
import type { PosAnalysis } from "../engine/evals";
import { findCheckpoints, type Checkpoint, type ReviewSide } from "./checkpoints";
import { buildFacts, type Facts } from "./facts";

export interface Review {
  reports: (MoveReport | null)[];
  facts: (Facts | null)[];
  checkpoints: Checkpoint[];
}

const factsMemo = new WeakMap<PosAnalysis, WeakMap<PosAnalysis, Facts>>();

export function assembleReview(
  moves: GameMove[],
  analyses: (PosAnalysis | null)[],
  review: ReviewSide,
  deepDepth: number,
): Review {
  const reports = moves.map((m, i) => reportMove(i, m, analyses[i] ?? undefined, analyses[i + 1] ?? undefined, deepDepth));
  const facts = moves.map((m, i) => {
    const r = reports[i];
    const a = analyses[i], b = analyses[i + 1];
    if (!r || !a || !b) return null;
    let inner = factsMemo.get(a);
    if (!inner) factsMemo.set(a, (inner = new WeakMap()));
    let f = inner.get(b);
    if (!f) inner.set(b, (f = buildFacts(i, m, moves[i - 1], r, a, b)));
    return f;
  });
  const complete = analyses.length === moves.length + 1 && analyses.every(Boolean);
  const checkpoints = complete ? findCheckpoints(moves, reports, facts, analyses, review) : [];
  return { reports, facts, checkpoints };
}

export interface OverviewItem {
  text: string;
  /** Moves this statement is based on (indices into the game). */
  moves: number[];
}

export interface Overview {
  counts: { w: Record<Quality, number>; b: Record<Quality, number> };
  turningPoints: Checkpoint[];
  strengths: OverviewItem[];
  priorities: OverviewItem[];
}

const sideName = (c: "w" | "b") => (c === "w" ? "White" : "Black");

/** Summary statements. Each one lists the moves it was derived from. */
export function buildOverview(moves: GameMove[], rv: Review, review: ReviewSide): Overview {
  const counts = { w: countQualities(rv.reports, moves, "w"), b: countQualities(rv.reports, moves, "b") };
  const sides: ("w" | "b")[] = review === "both" ? ["w", "b"] : [review];
  const strengths: OverviewItem[] = [];
  const priorities: OverviewItem[] = [];
  const who = (c: "w" | "b") => (review === "both" ? sideName(c) : "You");

  for (const c of sides) {
    const mine = rv.reports.map((r, i) => (r && moves[i].color === c ? i : -1)).filter((i) => i >= 0);
    if (!mine.length) continue;
    const W = who(c);

    // --- strengths ---
    const found = rv.checkpoints.filter((k) => k.positive && moves[k.index].color === c);
    if (found.length)
      strengths.push({
        text: `${W} found ${found.length === 1 ? "a move" : `${found.length} moves`} where the engine saw only one good option.`,
        moves: found.map((k) => k.index),
      });
    const punished = mine.filter((i) => i > 0 && (rv.reports[i - 1]?.loss ?? 0) >= THRESHOLDS.mistake && (rv.reports[i]!.loss < THRESHOLDS.inaccuracy));
    if (punished.length)
      strengths.push({
        text: `${W} answered ${punished.length === 1 ? "the opponent's error" : `${punished.length} of the opponent's errors`} accurately.`,
        moves: punished.slice(0, 4),
      });
    // longest run of moves without an inaccuracy or worse
    let bestRun: number[] = [], run: number[] = [];
    for (const i of mine) {
      if (rv.reports[i]!.loss < THRESHOLDS.inaccuracy) run.push(i);
      else run = [];
      if (run.length > bestRun.length) bestRun = [...run];
    }
    if (bestRun.length >= 8)
      strengths.push({
        text: `${W} played ${bestRun.length} moves in a row without an inaccuracy. First and last of the run:`,
        moves: [bestRun[0], bestRun.at(-1)!],
      });
    const mates = mine.filter((i) => moves[i].san.includes("#"));
    if (mates.length) strengths.push({ text: `${W} finished with checkmate.`, moves: mates });

    // --- priorities: group the consequential errors by cause ---
    const errs = mine.filter((i) => rv.reports[i]!.loss >= THRESHOLDS.mistake);
    const groups = new Map<string, number[]>();
    for (const i of errs) {
      const cause = rv.facts[i]?.causes[0]?.kind ?? "positional";
      const key =
        cause === "hangs" || cause === "loses-material" || cause === "allows-fork" ? "loose"
        : cause === "allows-mate" || cause === "king-exposed" ? "king"
        : cause === "missed-mate" || cause === "missed-material" ? "missed"
        : cause === "no-recapture" ? "recapture"
        : cause === "gave-up-advantage" ? "convert"
        : "positional";
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    const text: Record<string, (n: number[]) => string> = {
      loose: (n) => `${W === "You" ? "Check" : `${W}: check`} the opponent's captures and checks before releasing a move. Material was lost this way ${n.length} time${n.length === 1 ? "" : "s"}.`,
      king: (_n) => `${W === "You" ? "Look" : `${W}: look`} at every enemy check when the king is short of defenders.`,
      missed: (n) => `${W === "You" ? "Scan" : `${W}: scan`} your own forcing moves first. A win of material or a mate was available ${n.length} time${n.length === 1 ? "" : "s"}.`,
      recapture: (_n) => `${W === "You" ? "Examine" : `${W}: examine`} the recapture before anything else.`,
      convert: (n) => `${W === "You" ? "Keep" : `${W}: keep`} control when ahead: a winning advantage slipped ${n.length} time${n.length === 1 ? "" : "s"}.`,
      positional: (_n) => `${W === "You" ? "Compare" : `${W}: compare`} your move with the engine's line where the difference was positional, not a single tactic.`,
    };
    const ordered = [...groups.entries()].sort((a, b) => sum(b[1], rv) - sum(a[1], rv));
    for (const [key, idx] of ordered.slice(0, 3)) priorities.push({ text: text[key](idx.slice(0, 4)), moves: idx.slice(0, 4) });
  }

  const turningPoints = [...rv.checkpoints]
    .filter((k) => !k.positive && k.kind !== "endgame")
    .sort((a, b) => Number(b.decisive) - Number(a.decisive) || (rv.reports[b.index]?.loss ?? 0) - (rv.reports[a.index]?.loss ?? 0))
    .slice(0, 4)
    .sort((a, b) => a.index - b.index);

  return { counts, turningPoints, strengths: strengths.slice(0, 4), priorities: priorities.slice(0, 3) };
}

function sum(idx: number[], rv: Review): number {
  return idx.reduce((s, i) => s + (rv.reports[i]?.loss ?? 0), 0);
}
