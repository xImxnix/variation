// Position cache and the two-pass game analysis (quick scan, then deeper refinement).
import { Chess } from "chess.js";
import { Engine, EngineFailure, type RawResult } from "./uci";
import { positionKey, terminalEval, toWhiteEval, whiteWinPct, type PosAnalysis } from "./evals";

export interface Preset {
  id: "quick" | "standard" | "deep";
  label: string;
  hint: string;
  quickDepth: number;
  deepDepth: number;
  /** Time cap per position in the refinement pass (ms). */
  deepMs: number;
}

export const PRESETS: Record<Preset["id"], Preset> = {
  quick: { id: "quick", label: "Quick", hint: "depth 12", quickDepth: 8, deepDepth: 12, deepMs: 1500 },
  standard: { id: "standard", label: "Standard", hint: "depth 16", quickDepth: 10, deepDepth: 16, deepMs: 4000 },
  deep: { id: "deep", label: "Deep", hint: "depth 20", quickDepth: 10, deepDepth: 20, deepMs: 12000 },
};

interface Entry {
  analysis: PosAnalysis;
  /** Depth that was asked for; a time-capped search still satisfies requests up to this depth. */
  requested: number;
}

export class AnalysisCache {
  private map = new Map<string, Entry>();

  get(fen: string, depth: number, multipv: number): PosAnalysis | null {
    const key = positionKey(fen);
    for (let m = multipv; m <= 4; m++) {
      const e = this.map.get(`${key}|${m}`);
      if (e && (e.analysis.terminal || e.requested >= depth)) return e.analysis;
    }
    return null;
  }

  /** Best available analysis for a position, whatever its depth. */
  peek(fen: string): PosAnalysis | null {
    const key = positionKey(fen);
    let best: PosAnalysis | null = null;
    for (let m = 1; m <= 4; m++) {
      const e = this.map.get(`${key}|${m}`);
      if (e && (!best || e.analysis.depth > best.depth)) best = e.analysis;
    }
    return best;
  }

  put(a: PosAnalysis, requested: number) {
    const k = `${positionKey(a.fen)}|${a.multipv}`;
    const old = this.map.get(k);
    if (!old || requested >= old.requested) this.map.set(k, { analysis: a, requested });
  }

  get size() {
    return this.map.size;
  }
}

export function fromRaw(fen: string, raw: RawResult, multipv: number): PosAnalysis {
  const turn = fen.split(" ")[1] as "w" | "b";
  return {
    fen,
    depth: raw.depth,
    multipv,
    lines: raw.lines.map((l) => ({ eval: toWhiteEval(turn, l), pv: l.pv })),
    terminal: false,
    nodes: raw.nodes,
  };
}

export interface PositionRequest {
  depth: number;
  multipv?: number;
  movetime?: number;
  signal?: AbortSignal;
  onInfo?: (partial: PosAnalysis) => void;
}

export async function analyzePosition(
  engine: Engine,
  cache: AnalysisCache,
  fen: string,
  req: PositionRequest,
): Promise<PosAnalysis> {
  const multipv = req.multipv ?? 1;
  const over = terminalEval(fen);
  if (over) return { fen, depth: 0, multipv, lines: [{ eval: over, pv: [] }], terminal: true };
  const hit = cache.get(fen, req.depth, multipv);
  if (hit) return hit;
  const raw = await engine.analyze(fen, {
    depth: req.depth,
    multipv,
    movetime: req.movetime,
    signal: req.signal,
    onInfo: req.onInfo ? (p) => p.lines.length && req.onInfo!(fromRaw(fen, p, multipv)) : undefined,
  });
  if (!raw.lines.length) throw new EngineFailure("The engine returned no evaluation for a position.");
  // Guard against a result that does not belong to this position: the first PV move must be legal here.
  const first = raw.lines[0].pv[0];
  if (first) {
    try {
      new Chess(fen).move({ from: first.slice(0, 2), to: first.slice(2, 4), promotion: first[4] });
    } catch {
      throw new EngineFailure("The engine returned a move that is not legal in the analyzed position.");
    }
  }
  const a = fromRaw(fen, raw, multipv);
  cache.put(a, req.depth);
  return a;
}

export interface GameProgress {
  phase: "quick" | "deep";
  done: number;
  total: number;
}

export interface GameCallbacks {
  onResult(index: number, analysis: PosAnalysis, phase: "quick" | "deep"): void;
  onProgress(p: GameProgress): void;
}

/**
 * Analyze every position of a game (index 0 = starting position).
 * Pass 1 scans all positions at a shallow depth so the graph and a first set of
 * checkpoints appear quickly. Pass 2 re-searches every position deeper with two
 * lines, starting with the positions around the largest swings found in pass 1.
 */
export async function analyzeGame(
  engine: Engine,
  cache: AnalysisCache,
  fens: string[],
  preset: Preset,
  signal: AbortSignal,
  cb: GameCallbacks,
): Promise<void> {
  const total = fens.length;
  const quick: (PosAnalysis | null)[] = new Array(total).fill(null);
  engine.newGame();

  for (let i = 0; i < total; i++) {
    const a = await analyzePosition(engine, cache, fens[i], { depth: preset.quickDepth, movetime: 1500, signal });
    quick[i] = a;
    cb.onResult(i, a, "quick");
    cb.onProgress({ phase: "quick", done: i + 1, total });
  }

  // Order the deep pass: positions on either side of the biggest swings first.
  const swing = new Array(total).fill(0);
  for (let i = 0; i + 1 < total; i++) {
    const a = quick[i]!, b = quick[i + 1]!;
    const d = Math.abs(whiteWinPct(a.lines[0].eval) - whiteWinPct(b.lines[0].eval));
    swing[i] = Math.max(swing[i], d);
    swing[i + 1] = Math.max(swing[i + 1], d);
  }
  const order = fens.map((_, i) => i).sort((x, y) => swing[y] - swing[x] || x - y);

  let done = 0;
  cb.onProgress({ phase: "deep", done, total });
  for (const i of order) {
    const a = await analyzePosition(engine, cache, fens[i], {
      depth: preset.deepDepth,
      multipv: 2,
      movetime: preset.deepMs,
      signal,
    });
    cb.onResult(i, a, "deep");
    cb.onProgress({ phase: "deep", done: ++done, total });
  }
}
