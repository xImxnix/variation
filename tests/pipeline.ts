// Manual end-to-end run of the analysis pipeline under Node:  npx tsx tests/pipeline.ts [file.pgn] [w|b|both]
import { readFileSync } from "node:fs";
import { Engine } from "../src/engine/uci";
import { AnalysisCache, analyzeGame, PRESETS } from "../src/engine/analysis";
import { formatEval, type PosAnalysis } from "../src/engine/evals";
import { splitGames, parseGame } from "../src/chess/pgn";
import { EXAMPLE_PGN } from "../src/chess/examples";
import { assembleReview, buildOverview } from "../src/coach/review";
import { buildNote, answerQuestion, moveLabel } from "../src/coach/notes";
import type { ReviewSide } from "../src/coach/checkpoints";
import { nodeTransport } from "./nodeEngine";

const text = process.argv[2] ? readFileSync(process.argv[2], "utf8") : EXAMPLE_PGN;
const side = (process.argv[3] ?? "both") as ReviewSide;
const r = parseGame(splitGames(text)[0]);
if (!r.ok) { console.log(r.error); process.exit(1); }
const moves = r.game.moves;
const fens = [r.game.startFen, ...moves.map((m) => m.fenAfter)];
const engine = new Engine(nodeTransport);
const cache = new AnalysisCache();
const analyses: (PosAnalysis | null)[] = new Array(fens.length).fill(null);
const t = Date.now();
await analyzeGame(engine, cache, fens, PRESETS.standard, new AbortController().signal, {
  onResult: (i, a) => { analyses[i] = a; },
  onProgress: () => {},
});
console.log(`analyzed ${fens.length} positions in ${((Date.now() - t) / 1000).toFixed(1)}s`);
const rv = assembleReview(moves, analyses, side, PRESETS.standard.deepDepth);
moves.forEach((m, i) => {
  const rep = rv.reports[i]!;
  console.log(`${moveLabel(m, m.san).padEnd(12)} ${rep.quality.padEnd(10)} loss ${rep.loss.toFixed(1).padStart(5)}  ${formatEval(rep.evalBefore).padStart(7)} → ${formatEval(rep.evalAfter).padStart(7)}  d${rep.depth} gap ${rep.secondGap?.toFixed(0)} ${rep.onlyMove ? "only" : ""}${rep.close ? "close" : ""}`);
});
console.log("\nCHECKPOINTS");
for (const cp of rv.checkpoints) {
  const f = rv.facts[cp.index]!;
  const note = buildNote(f, cp, side, engine.name);
  console.log(`\n## ${cp.title} — ${moveLabel(f, f.played.san)}  [${cp.mark}]${cp.decisive ? " DECISIVE" : ""}`);
  console.log("  " + note.takeaway);
  for (const s of note.sections) console.log(`  · ${s.q}: ${s.text}`);
  for (const l of note.lines) console.log(`  > ${l.label} (${l.evalText}): ${l.sans.join(" ")}`);
  for (const d of note.deeper) console.log(`  + ${d}`);
  if (note.caution) console.log(`  ! ${note.caution}`);
  for (const q of ["why-mistake", "threat", "why-better", "simpler"] as const) console.log(`  ? ${q}: ${answerQuestion(q, f, side, null).text}`);
}
console.log("\nOVERVIEW", JSON.stringify(buildOverview(moves, rv, side), null, 1));
engine.terminate();
