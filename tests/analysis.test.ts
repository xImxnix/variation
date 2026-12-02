// Runs the real engine (same Stockfish.js build the browser uses) under Node.
import { afterAll, describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { Engine, EngineCancelled } from "../src/engine/uci";
import { AnalysisCache, analyzeGame, analyzePosition, PRESETS } from "../src/engine/analysis";
import { formatEval, toWhiteEval, whiteWinPct, type PosAnalysis } from "../src/engine/evals";
import { reportMove } from "../src/engine/classify";
import { parseGame, splitGames } from "../src/chess/pgn";
import { EXAMPLE_PGN } from "../src/chess/examples";
import { assembleReview } from "../src/coach/review";
import { buildNote } from "../src/coach/notes";
import { nodeTransport } from "./nodeEngine";

const engine = new Engine(nodeTransport);
const cache = new AnalysisCache();
afterAll(() => engine.terminate());

describe("evaluation conventions", () => {
  it("reports scores from White's point of view and keeps mates separate", () => {
    expect(toWhiteEval("b", { cp: 120 })).toEqual({ cp: -120 });
    expect(toWhiteEval("b", { mate: 3 })).toEqual({ mate: -3 });
    expect(formatEval({ cp: -130 })).toBe("−1.30");
    expect(formatEval({ mate: -3 })).toBe("#−3");
    expect(formatEval({ mate: 2 })).toBe("#2");
    expect(whiteWinPct({ cp: 0 })).toBe(50);
    expect(whiteWinPct({ mate: -1 })).toBe(0);
    expect(whiteWinPct({ cp: 100 })).toBeGreaterThan(58);
    expect(whiteWinPct({ cp: 100 })).toBeLessThan(60);
  });
});

describe("engine", () => {
  it("finds the mate in two from the example game, as a mate score for White", async () => {
    const fen = "4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16";
    const a = await analyzePosition(engine, cache, fen, { depth: 12 });
    expect(a.lines[0].eval).toEqual({ mate: 2 });
    expect(a.lines[0].pv[0]).toBe("b3b8");
  });

  it("gives a mate score against White when Black is the one mating", async () => {
    const fen = "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2";
    const a = await analyzePosition(engine, cache, fen, { depth: 10 });
    expect(a.lines[0].eval).toEqual({ mate: -1 });
    expect(a.lines[0].pv[0]).toBe("d8h4");
  });

  it("answers terminal positions without searching", async () => {
    const mated = await analyzePosition(engine, cache, "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3", { depth: 10 });
    expect(mated).toMatchObject({ terminal: true, lines: [{ eval: { over: "b" } }] });
    const stale = await analyzePosition(engine, cache, "7k/8/6Q1/8/8/8/8/1K6 b - - 0 1", { depth: 10 });
    expect(stale.lines[0].eval).toEqual({ over: "draw" });
  });

  it("serves a repeated position from the cache", async () => {
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    const first = await analyzePosition(engine, cache, fen, { depth: 10, multipv: 2 });
    const again = await analyzePosition(engine, cache, fen, { depth: 10, multipv: 2 });
    const shallower = await analyzePosition(engine, cache, fen, { depth: 8, multipv: 1 });
    expect(again).toBe(first);
    expect(shallower).toBe(first);
    expect(first.lines).toHaveLength(2);
  });

  it("cancels a running search and stays usable", async () => {
    const ctl = new AbortController();
    const p = analyzePosition(engine, new AnalysisCache(), "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", { depth: 40, signal: ctl.signal });
    setTimeout(() => ctl.abort(), 150);
    await expect(p).rejects.toBeInstanceOf(EngineCancelled);
    const next = await analyzePosition(engine, new AnalysisCache(), "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", { depth: 8 });
    expect(next.fen).toContain("4k3/8/8/8/8/8/4P3/4K3");
    // the result belongs to the position that was asked for: its first move is legal there
    const u = next.lines[0].pv[0];
    expect(() => new Chess(next.fen).move({ from: u.slice(0, 2), to: u.slice(2, 4) })).not.toThrow();
  });
});

describe("game review", () => {
  it("classifies a hung queen as a blunder and explains it from the board", async () => {
    const r = parseGame(splitGames("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#")[0]);
    if (!r.ok) throw new Error("bad test game");
    const moves = r.game.moves;
    const fens = [r.game.startFen, ...moves.map((m) => m.fenAfter)];
    const analyses: (PosAnalysis | null)[] = fens.map(() => null);
    await analyzeGame(engine, cache, fens, PRESETS.quick, new AbortController().signal, { onResult: (i, a) => { analyses[i] = a; }, onProgress: () => {} });
    const rv = assembleReview(moves, analyses, "both", PRESETS.quick.deepDepth);
    const nf6 = rv.reports[5]!; // 3...Nf6 allows mate in one
    expect(nf6.quality).toBe("blunder");
    expect(nf6.evalAfter).toEqual({ mate: 1 });
    const cp = rv.checkpoints.find((c) => c.index === 5)!;
    expect(cp).toBeTruthy();
    expect(cp.decisive).toBe(true);
    const f = rv.facts[5]!;
    expect(f.causes[0]).toMatchObject({ kind: "allows-mate", n: 1, first: "Qxf7#" });
    const note = buildNote(f, cp, "both", "Stockfish");
    expect(note.takeaway).toContain("3...Nf6 allows a forced mate in 1, starting with 4.Qxf7#");
    // every move the note offers as a clickable line is legal from its base position
    for (const l of note.lines) {
      const c = new Chess(l.baseFen);
      for (const san of l.sans) expect(() => c.move(san)).not.toThrow();
    }
    // the mating move itself is the engine's choice, and the mover's perspective is respected
    expect(rv.reports[6]!.quality).toBe("best");
    expect(reportMove(6, moves[6], analyses[6]!, analyses[7]!, 12)!.loss).toBe(0);
  });

  it("produces identical verdicts when the same game is analyzed again", async () => {
    const r = parseGame(splitGames(EXAMPLE_PGN)[0]);
    if (!r.ok) throw new Error("bad example");
    const fens = [r.game.startFen, ...r.game.moves.map((m) => m.fenAfter)].slice(10, 22);
    const run = async () => {
      const out: string[] = [];
      await analyzeGame(engine, new AnalysisCache(), fens, PRESETS.quick, new AbortController().signal, {
        onResult: (i, a, phase) => { if (phase === "deep") out[i] = a.lines.map((l) => formatEval(l.eval) + l.pv[0]).join("/"); },
        onProgress: () => {},
      });
      return out;
    };
    expect(await run()).toEqual(await run());
  });
});
