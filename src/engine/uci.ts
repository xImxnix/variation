import { asset } from "../base";
// A small UCI client. One search at a time; searches are queued and each one
// resolves with the lines the engine reported for exactly the position it was
// given, so a result can never be attributed to a different position.

export interface Transport {
  post(cmd: string): void;
  onLine(cb: (line: string) => void): void;
  onError(cb: (message: string) => void): void;
  terminate(): void;
}

/** Score as the engine reports it: from the side to move. */
export interface RawLine {
  multipv: number;
  depth: number;
  cp?: number;
  mate?: number;
  pv: string[];
}

export interface RawResult {
  fen: string;
  depth: number;
  lines: RawLine[];
  nodes: number;
  ms: number;
}

export interface SearchOptions {
  depth: number;
  multipv?: number;
  /** Hard time cap in ms; the search stops at depth or time, whichever comes first. */
  movetime?: number;
  onInfo?: (partial: RawResult) => void;
  signal?: AbortSignal;
}

export class EngineCancelled extends Error {
  constructor() {
    super("Search cancelled");
    this.name = "EngineCancelled";
  }
}

export class EngineFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EngineFailure";
  }
}

interface Job {
  fen: string;
  opts: SearchOptions;
  resolve: (r: RawResult) => void;
  reject: (e: Error) => void;
}

export class Engine {
  name = "Stockfish";
  private transport: Transport | null = null;
  private ready: Promise<void> | null = null;
  private queue: Job[] = [];
  private current: Job | null = null;
  private lines = new Map<number, RawLine>();
  private nodes = 0;
  private started = 0;
  private cancelled = false;
  private multipv = 1;
  private waiters: { test: (l: string) => boolean; resolve: () => void }[] = [];
  private dead: string | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;

  constructor(private factory: () => Transport) {}

  init(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      let transport: Transport;
      try {
        transport = this.factory();
      } catch (e) {
        this.dead = `The engine could not be started: ${(e as Error).message}`;
        reject(new EngineFailure(this.dead));
        return;
      }
      this.transport = transport;
      const timer = setTimeout(() => {
        this.fail("The engine did not respond while starting up.");
        reject(new EngineFailure(this.dead!));
      }, 30_000);
      transport.onError((message) => {
        clearTimeout(timer);
        this.fail(`The engine stopped unexpectedly: ${message}`);
        reject(new EngineFailure(this.dead!));
      });
      transport.onLine((line) => this.handle(line));
      const uciok = this.waitFor((l) => l === "uciok");
      uciok
        .then(() => {
          // Register the waiter first: some builds answer "isready" synchronously.
          const ok = this.waitFor((l) => l === "readyok");
          transport.post("setoption name Hash value 64");
          transport.post("isready");
          return ok;
        })
        .then(() => {
          clearTimeout(timer);
          resolve();
        });
      transport.post("uci");
    });
    return this.ready;
  }

  get failure(): string | null {
    return this.dead;
  }

  /** Analyze one position. Rejects with EngineCancelled if aborted. */
  async analyze(fen: string, opts: SearchOptions): Promise<RawResult> {
    await this.init();
    if (this.dead) throw new EngineFailure(this.dead);
    return new Promise<RawResult>((resolve, reject) => {
      const job: Job = { fen, opts, resolve, reject };
      if (opts.signal) {
        if (opts.signal.aborted) return reject(new EngineCancelled());
        opts.signal.addEventListener("abort", () => this.abort(job), { once: true });
      }
      this.queue.push(job);
      this.pump();
    });
  }

  newGame() {
    if (this.transport && !this.dead) this.transport.post("ucinewgame");
  }

  terminate() {
    this.fail("Engine terminated.");
    this.transport?.terminate();
    this.transport = null;
  }

  private abort(job: Job) {
    const i = this.queue.indexOf(job);
    if (i >= 0) {
      this.queue.splice(i, 1);
      job.reject(new EngineCancelled());
      return;
    }
    if (this.current === job && !this.cancelled) {
      this.cancelled = true;
      this.transport?.post("stop"); // the pending "bestmove" finishes the job as cancelled
    }
  }

  private pump() {
    if (this.current || this.dead || !this.transport) return;
    const job = this.queue.shift();
    if (!job) return;
    this.current = job;
    this.cancelled = false;
    this.lines.clear();
    this.nodes = 0;
    this.started = Date.now();
    const t = this.transport;
    const multipv = job.opts.multipv ?? 1;
    if (multipv !== this.multipv) {
      t.post(`setoption name MultiPV value ${multipv}`);
      this.multipv = multipv;
    }
    // Arm the watchdog before posting: a short search can answer synchronously.
    const budget = (job.opts.movetime ?? 60_000) + 20_000;
    this.watchdog = setTimeout(() => this.fail("The engine stopped responding during a search."), budget);
    // Start every search from an empty hash table so a position gets the same verdict
    // whenever it is analyzed, whatever was searched before it.
    t.post("setoption name Clear Hash");
    t.post(`position fen ${job.fen}`);
    t.post(`go depth ${job.opts.depth}${job.opts.movetime ? ` movetime ${job.opts.movetime}` : ""}`);
  }

  private snapshot(job: Job): RawResult {
    const lines = [...this.lines.values()].sort((a, b) => a.multipv - b.multipv);
    return {
      fen: job.fen,
      depth: lines[0]?.depth ?? 0,
      lines,
      nodes: this.nodes,
      ms: Date.now() - this.started,
    };
  }

  private handle(raw: string) {
    const line = raw.trim();
    if (!line) return;
    for (let i = this.waiters.length - 1; i >= 0; i--) {
      if (this.waiters[i].test(line)) this.waiters.splice(i, 1)[0].resolve();
    }
    if (line.startsWith("id name ")) this.name = line.slice(8).trim();
    const job = this.current;
    if (!job) return;
    if (line.startsWith("info ") && line.includes(" pv ")) {
      const parsed = parseInfo(line);
      if (!parsed || parsed.bound) return;
      this.lines.set(parsed.line.multipv, parsed.line);
      if (parsed.nodes) this.nodes = parsed.nodes;
      if (!this.cancelled && job.opts.onInfo && parsed.line.multipv === 1) job.opts.onInfo(this.snapshot(job));
      return;
    }
    if (line.startsWith("bestmove")) {
      if (this.watchdog) clearTimeout(this.watchdog);
      this.current = null;
      if (this.cancelled) job.reject(new EngineCancelled());
      else job.resolve(this.snapshot(job));
      this.pump();
    }
  }

  private waitFor(test: (l: string) => boolean) {
    return new Promise<void>((resolve) => this.waiters.push({ test, resolve }));
  }

  private fail(message: string) {
    if (this.dead) return;
    this.dead = message;
    if (this.watchdog) clearTimeout(this.watchdog);
    const err = new EngineFailure(message);
    this.current?.reject(err);
    this.current = null;
    for (const j of this.queue.splice(0)) j.reject(err);
  }
}

function parseInfo(line: string): { line: RawLine; nodes?: number; bound: boolean } | null {
  const parts = line.split(/\s+/);
  const out: RawLine = { multipv: 1, depth: 0, pv: [] };
  let nodes: number | undefined;
  let bound = false;
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p === "depth") out.depth = Number(parts[++i]);
    else if (p === "multipv") out.multipv = Number(parts[++i]);
    else if (p === "nodes") nodes = Number(parts[++i]);
    else if (p === "score") {
      const kind = parts[++i];
      const value = Number(parts[++i]);
      if (kind === "cp") out.cp = value;
      else if (kind === "mate") out.mate = value;
    } else if (p === "lowerbound" || p === "upperbound") bound = true;
    else if (p === "pv") {
      out.pv = parts.slice(i + 1);
      break;
    }
  }
  if (out.cp === undefined && out.mate === undefined) return null;
  return { line: out, nodes, bound };
}

export const ENGINE_WORKER_URL = asset("engine/stockfish-19-lite-single.js");

/** Browser transport: Stockfish.js runs as its own Web Worker, off the UI thread. */
export function browserTransport(url = ENGINE_WORKER_URL): Transport {
  const worker = new Worker(url);
  return {
    post: (cmd) => worker.postMessage(cmd),
    onLine: (cb) => {
      worker.addEventListener("message", (ev) => {
        const data = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
        for (const l of data.split("\n")) cb(l);
      });
    },
    onError: (cb) => {
      worker.addEventListener("error", (ev) => cb(ev.message || "worker failed to load"));
    },
    terminate: () => worker.terminate(),
  };
}
