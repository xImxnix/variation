// Copies the Stockfish.js build the app uses from node_modules into public/engine,
// together with its license text, so the engine is served as a static worker.
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "stockfish");
const out = join(root, "public", "engine");
const files = [
  ["bin/stockfish-19-lite-single.js", "stockfish-19-lite-single.js"],
  ["bin/stockfish-19-lite-single.wasm", "stockfish-19-lite-single.wasm"],
  ["Copying.txt", "COPYING.txt"],
];

mkdirSync(out, { recursive: true });
for (const [from, to] of files) {
  const a = join(src, from);
  const b = join(out, to);
  if (!existsSync(a)) {
    console.error(`[engine] missing ${a} — run "npm install" first.`);
    process.exit(1);
  }
  if (!existsSync(b) || statSync(a).size !== statSync(b).size) copyFileSync(a, b);
}
console.log("[engine] Stockfish 19 (lite, single-threaded) ready in public/engine");
