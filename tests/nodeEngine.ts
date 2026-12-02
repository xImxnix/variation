// Runs the same Stockfish.js build under Node so the analysis pipeline can be tested headlessly.
import { createRequire } from "node:module";
import type { Transport } from "../src/engine/uci";

const require = createRequire(import.meta.url);

export function nodeTransport(): Transport {
  let listener: (line: string) => void = () => {};
  const sf = require("stockfish")("lite-single", (line: string) => listener(String(line)));
  return {
    post: (cmd) => sf.processCommand(cmd),
    onLine: (cb) => { listener = cb; },
    onError: () => {},
    terminate: () => sf.terminate(),
  };
}
