import { asset } from "../base";
import { Chess, type Square } from "chess.js";
import { create } from "zustand";
import { describeGame, parseGame, splitGames, type GameMove, type ImportedGame, type ImportError, type RawGame } from "../chess/pgn";
import { EXAMPLE_PGN } from "../chess/examples";
import { AnalysisCache, analyzeGame, analyzePosition, PRESETS, type GameProgress, type Preset } from "../engine/analysis";
import { THRESHOLDS } from "../engine/classify";
import { formatEval, positionKey, winPctFor, type PosAnalysis } from "../engine/evals";
import { browserTransport, Engine, EngineCancelled } from "../engine/uci";
import type { ReviewSide } from "../coach/checkpoints";
import { assembleReview, type Review } from "../coach/review";
import { answerQuestion, buildReplies, QUESTIONS, type NoteLine, type QuestionId, type ReplyOption } from "../coach/notes";
import type { Facts } from "../coach/facts";

export interface TNode {
  id: number;
  parent: number | null;
  children: number[];
  fen: string;
  move: GameMove | null;
  /** Index on the main line (0 = starting position), or null for an explored variation. */
  main: number | null;
}

export interface CoachStatus {
  available: boolean;
  provider?: string;
  model?: string;
  reason?: string;
}

export interface Answer {
  question: string;
  state: "loading" | "done";
  text: string;
  lines: NoteLine[];
  /** "model" = written by the configured language model; "built-in" = assembled from engine analysis by templates. */
  source: "model" | "built-in";
  model?: string;
  /** Why the model was not used, when it was expected to be. */
  notice?: string;
}

export interface PracticeState {
  queue: number[]; // move indices
  pos: number;
  stage: "ask" | "checking" | "exact" | "comparable" | "playable" | "worse" | "revealed";
  hints: number;
  tries: number;
  attempt: { san: string; from: Square; to: Square; fenAfter: string; loss: number; evalText: string } | null;
  solved: number[];
}

interface State {
  // import
  inputText: string;
  fileName: string | null;
  reviewSide: ReviewSide;
  presetId: Preset["id"];
  importError: ImportError | null;
  choices: RawGame[] | null;
  // game
  game: ImportedGame | null;
  nodes: Record<number, TNode>;
  mainline: number[];
  currentId: number;
  nextId: number;
  // analysis
  runId: number;
  status: "idle" | "running" | "cancelled" | "done" | "error";
  progress: GameProgress | null;
  analyses: (PosAnalysis | null)[];
  engineError: string | null;
  engineName: string;
  live: Record<string, PosAnalysis>;
  liveBusy: boolean;
  liveError: string | null;
  threats: Record<string, string | null>;
  // ui
  flipped: boolean;
  showBest: boolean;
  showThreat: boolean;
  playing: boolean;
  speed: number;
  panelTab: "review" | "overview";
  mobileTab: "coach" | "moves" | "overview";
  methodOpen: boolean;
  practice: PracticeState | null;
  // coach
  coach: CoachStatus | null;
  answers: Record<string, Answer>;

  setInput(text: string, fileName?: string | null): void;
  setReviewSide(s: ReviewSide): void;
  setPreset(p: Preset["id"]): void;
  importText(text?: string): void;
  chooseGame(index: number): void;
  loadExample(): void;
  newGame(): void;
  startAnalysis(): Promise<void>;
  cancelAnalysis(): void;
  goto(id: number): void;
  gotoMain(index: number): void;
  step(delta: 1 | -1): void;
  first(): void;
  last(): void;
  playMove(from: Square, to: Square, promotion?: string): void;
  playLine(line: { baseFen: string; sans: string[] }, upTo: number): void;
  returnToGame(): void;
  set<K extends keyof State>(key: K, value: State[K]): void;
  togglePlay(): void;
  ask(index: number, id: QuestionId | "explain"): Promise<void>;
  startPractice(indices: number[]): void;
  practiceMove(from: Square, to: Square, promotion?: string): Promise<void>;
  practiceHint(): void;
  practiceReveal(): void;
  practiceRetry(): void;
  practiceNext(): void;
  endPractice(): void;
  fetchCoachStatus(): Promise<void>;
}

// ---- engines live outside the store -----------------------------------------------------
export const cache = new AnalysisCache();
let gameEngine: Engine | null = null;
let liveEngine: Engine | null = null;
const engineFor = (which: "game" | "live"): Engine => {
  if (which === "game") {
    if (!gameEngine || gameEngine.failure) gameEngine = new Engine(() => browserTransport());
    return gameEngine;
  }
  if (!liveEngine || liveEngine.failure) liveEngine = new Engine(() => browserTransport());
  return liveEngine;
};
let gameCtl: AbortController | null = null;
let liveCtl: AbortController | null = null;
let practiceCtl: AbortController | null = null;

const blank = {
  game: null as ImportedGame | null,
  nodes: {} as Record<number, TNode>,
  mainline: [] as number[],
  currentId: 0,
  nextId: 1,
  status: "idle" as State["status"],
  progress: null as GameProgress | null,
  analyses: [] as (PosAnalysis | null)[],
  engineError: null as string | null,
  live: {} as Record<string, PosAnalysis>,
  liveBusy: false,
  liveError: null as string | null,
  threats: {} as Record<string, string | null>,
  playing: false,
  practice: null as PracticeState | null,
  answers: {} as Record<string, Answer>,
  panelTab: "review" as State["panelTab"],
  mobileTab: "coach" as State["mobileTab"],
};

function buildTree(game: ImportedGame) {
  const nodes: Record<number, TNode> = { 0: { id: 0, parent: null, children: [], fen: game.startFen, move: null, main: 0 } };
  const mainline = [0];
  game.moves.forEach((m, i) => {
    const id = i + 1;
    nodes[id] = { id, parent: id - 1, children: [], fen: m.fenAfter, move: m, main: id };
    nodes[id - 1].children.push(id);
    mainline.push(id);
  });
  return { nodes, mainline, nextId: game.moves.length + 1 };
}

function toGameMove(chess: Chess, from: string, to: string, promotion?: string): GameMove | null {
  const moveNumber = chess.moveNumber();
  try {
    const m = chess.move({ from, to, promotion });
    return {
      san: m.san, uci: m.from + m.to + (m.promotion ?? ""), from: m.from, to: m.to, color: m.color, piece: m.piece,
      captured: m.captured, promotion: m.promotion, flags: m.flags, moveNumber, fenBefore: m.before, fenAfter: m.after,
    };
  } catch {
    return null;
  }
}

export const useStore = create<State>((set, get) => {
  /** Add (or reuse) a child of `parentId` for this move; returns new state pieces. */
  const addChild = (nodes: Record<number, TNode>, nextId: number, parentId: number, move: GameMove) => {
    const parent = nodes[parentId];
    const existing = parent.children.find((c) => nodes[c].move?.uci === move.uci);
    if (existing !== undefined) return { nodes, nextId, id: existing };
    const id = nextId;
    const next = { ...nodes, [id]: { id, parent: parentId, children: [], fen: move.fenAfter, move, main: null } as TNode };
    next[parentId] = { ...parent, children: [...parent.children, id] };
    return { nodes: next, nextId: nextId + 1, id };
  };

  /** Engine work for the position on the board: live evaluation of unexplored positions, and threats. */
  const ensureLive = () => {
    liveCtl?.abort();
    liveCtl = new AbortController();
    const signal = liveCtl.signal;
    const s = get();
    if (!s.game || s.practice) return;
    const node = s.nodes[s.currentId];
    if (!node) return;
    const fen = node.fen;
    const key = positionKey(fen);
    const preset = PRESETS[s.presetId];
    const covered = node.main !== null && (s.analyses[node.main] || s.status === "running");
    const jobs: Promise<unknown>[] = [];

    if (!covered) {
      const hit = cache.get(fen, preset.deepDepth, 1);
      if (hit) {
        if (s.live[key] !== hit) set({ live: { ...get().live, [key]: hit } });
      } else {
        let lastPaint = 0;
        set({ liveBusy: true, liveError: null });
        jobs.push(
          analyzePosition(engineFor("live"), cache, fen, {
            depth: preset.deepDepth,
            multipv: 1,
            movetime: Math.max(4000, preset.deepMs),
            signal,
            onInfo: (a) => {
              // A stale search may still report; only paint if this is still the position on the board.
              if (signal.aborted || Date.now() - lastPaint < 150) return;
              lastPaint = Date.now();
              set({ live: { ...get().live, [key]: a } });
            },
          }).then((a) => {
            set({ live: { ...get().live, [key]: a } });
          }),
        );
      }
    }

    if (s.showThreat && s.threats[key] === undefined) {
      const chess = new Chess(fen);
      if (chess.isCheck() || chess.isGameOver()) set({ threats: { ...get().threats, [key]: null } });
      else {
        const parts = fen.split(" ");
        parts[1] = parts[1] === "w" ? "b" : "w";
        parts[3] = "-";
        const flipped = parts.join(" ");
        const mover = parts[1] as "w" | "b"; // the side that just moved
        jobs.push(
          Promise.all([
            analyzePosition(engineFor("live"), cache, flipped, { depth: 12, movetime: 1500, signal }),
            analyzePosition(engineFor("live"), cache, fen, { depth: 12, movetime: 1500, signal }),
          ]).then(([passed, real]) => {
            // It is a threat only if being allowed a free move gains the mover real ground.
            const gain = winPctFor(passed.lines[0].eval, mover) - winPctFor(real.lines[0].eval, mover);
            const uci = gain >= THRESHOLDS.mistake ? (passed.lines[0].pv[0] ?? null) : null;
            set({ threats: { ...get().threats, [key]: uci } });
          }),
        );
      }
    }

    if (jobs.length) {
      Promise.all(jobs)
        .catch((e) => {
          if (!(e instanceof EngineCancelled) && !signal.aborted) set({ liveError: (e as Error).message });
        })
        .finally(() => {
          if (!signal.aborted) set({ liveBusy: false });
        });
    } else set({ liveBusy: false });
  };

  const navigate = (id: number, extra: Partial<State> = {}) => {
    if (!get().nodes[id]) return;
    set({ currentId: id, ...extra });
    ensureLive();
  };

  const loadGame = (game: ImportedGame) => {
    gameCtl?.abort();
    liveCtl?.abort();
    const tree = buildTree(game);
    set({ ...blank, ...tree, game, importError: null, choices: null, runId: get().runId + 1 });
    void get().startAnalysis();
  };

  const practiceFacts = (): Facts | null => {
    const s = get();
    if (!s.practice) return null;
    return getReview(s).facts[s.practice.queue[s.practice.pos]] ?? null;
  };

  return {
    inputText: "",
    fileName: null,
    reviewSide: "both",
    presetId: "standard",
    importError: null,
    choices: null,
    ...blank,
    runId: 0,
    engineName: "Stockfish 19 Lite",
    flipped: false,
    showBest: true,
    showThreat: false,
    speed: 1,
    methodOpen: false,
    coach: null,

    setInput: (text, fileName) => set({ inputText: text, fileName: fileName === undefined ? get().fileName : fileName, importError: null, choices: null }),
    setReviewSide: (reviewSide) => set({ reviewSide, flipped: reviewSide === "b" }),
    setPreset: (presetId) => set({ presetId }),

    importText: (text) => {
      const input = text ?? get().inputText;
      if (text !== undefined) set({ inputText: text });
      if (!input.trim()) {
        set({
          importError: { kind: "empty", title: "Nothing to analyze yet", detail: "The input is empty.", fix: 'Paste a PGN or a move list such as "1. e4 e5 2. Nf3 Nc6", upload a .pgn file, or try the example game.' },
        });
        return;
      }
      const games = splitGames(input);
      if (games.length > 1) {
        set({ choices: games, importError: null });
        return;
      }
      const res = parseGame(games[0] ?? { index: 0, headers: {}, movetext: "", line: 1 });
      if (res.ok) loadGame(res.game);
      else set({ importError: res.error, choices: null });
    },

    chooseGame: (index) => {
      const raw = get().choices?.[index];
      if (!raw) return;
      const res = parseGame(raw);
      if (res.ok) loadGame(res.game);
      else set({ importError: { ...res.error, title: `Game ${index + 1} (${describeGame(raw).title}): ${res.error.title}` } });
    },

    loadExample: () => {
      set({ inputText: EXAMPLE_PGN, fileName: null, reviewSide: "both", flipped: false });
      get().importText(EXAMPLE_PGN);
    },

    newGame: () => {
      gameCtl?.abort();
      liveCtl?.abort();
      practiceCtl?.abort();
      set({ ...blank, runId: get().runId + 1, importError: null, choices: null });
    },

    startAnalysis: async () => {
      const s = get();
      if (!s.game) return;
      gameCtl?.abort();
      const ctl = (gameCtl = new AbortController());
      const runId = s.runId + 1;
      const fens = s.mainline.map((id) => s.nodes[id].fen);
      const preset = PRESETS[s.presetId];
      const local: (PosAnalysis | null)[] = fens.map((_, i) => s.analyses[i] ?? null);
      set({ runId, status: "running", engineError: null, analyses: local.slice(), progress: { phase: "quick", done: 0, total: fens.length } });

      // Batch updates: results can arrive every few milliseconds during the quick pass.
      let dirty = false;
      let progress: GameProgress | null = null;
      const flush = () => {
        if (get().runId !== runId) return; // a newer game or run owns the state now
        if (dirty) set({ analyses: local.slice() });
        if (progress) set({ progress });
        dirty = false;
      };
      const timer = setInterval(flush, 120);
      try {
        const engine = engineFor("game");
        await engine.init();
        if (get().runId !== runId) return;
        set({ engineName: engine.name.replace(/ WASM$/, "") });
        await analyzeGame(engine, cache, fens, preset, ctl.signal, {
          onResult: (i, a) => {
            local[i] = a;
            dirty = true;
          },
          onProgress: (p) => {
            progress = p;
          },
        });
        flush();
        if (get().runId !== runId) return;
        set({ status: "done", progress: null, panelTab: get().currentId === 0 ? "overview" : get().panelTab });
      } catch (e) {
        flush();
        if (get().runId !== runId) return;
        if (e instanceof EngineCancelled) set({ status: "cancelled" });
        else set({ status: "error", engineError: (e as Error).message || "The engine failed." });
      } finally {
        clearInterval(timer);
        if (get().runId === runId) ensureLive();
      }
    },

    cancelAnalysis: () => {
      gameCtl?.abort();
    },

    goto: (id) => navigate(id, { playing: false }),
    gotoMain: (index) => {
      const id = get().mainline[index];
      if (id !== undefined) navigate(id, { playing: false });
    },
    step: (delta) => {
      const s = get();
      const node = s.nodes[s.currentId];
      if (!node) return;
      if (delta === 1) {
        if (node.children.length) navigate(node.children[0]);
        else set({ playing: false });
      } else if (node.parent !== null) navigate(node.parent, { playing: false });
    },
    first: () => navigate(0, { playing: false }),
    last: () => {
      const s = get();
      let id = s.currentId;
      while (s.nodes[id].children.length) id = s.nodes[id].children[0];
      navigate(id, { playing: false });
    },

    playMove: (from, to, promotion) => {
      const s = get();
      const node = s.nodes[s.currentId];
      if (!node) return;
      const move = toGameMove(new Chess(node.fen), from, to, promotion);
      if (!move) return;
      const r = addChild(s.nodes, s.nextId, node.id, move);
      set({ nodes: r.nodes, nextId: r.nextId, playing: false });
      navigate(r.id);
    },

    playLine: (line, upTo) => {
      const s = get();
      const key = positionKey(line.baseFen);
      // Prefer the main line, then the current branch, then anywhere in the tree.
      let base: number | undefined = s.mainline.find((id) => positionKey(s.nodes[id].fen) === key);
      if (base === undefined) {
        let id: number | null = s.currentId;
        while (id !== null && positionKey(s.nodes[id].fen) !== key) id = s.nodes[id].parent;
        base = id ?? Object.values(s.nodes).find((n) => positionKey(n.fen) === key)?.id;
      }
      if (base === undefined) return;
      let nodes = s.nodes;
      let nextId = s.nextId;
      let cur = base;
      const chess = new Chess(nodes[base].fen);
      for (const san of line.sans.slice(0, upTo + 1)) {
        const moveNumber = chess.moveNumber();
        let m;
        try {
          m = chess.move(san);
        } catch {
          break; // never follow a move that is not legal on the board
        }
        const gm: GameMove = {
          san: m.san, uci: m.from + m.to + (m.promotion ?? ""), from: m.from, to: m.to, color: m.color, piece: m.piece,
          captured: m.captured, promotion: m.promotion, flags: m.flags, moveNumber, fenBefore: m.before, fenAfter: m.after,
        };
        const r = addChild(nodes, nextId, cur, gm);
        nodes = r.nodes;
        nextId = r.nextId;
        cur = r.id;
      }
      set({ nodes, nextId, playing: false, practice: null });
      navigate(cur);
    },

    returnToGame: () => {
      const s = get();
      let id = s.currentId;
      while (s.nodes[id].main === null && s.nodes[id].parent !== null) id = s.nodes[id].parent!;
      navigate(id, { playing: false });
    },

    set: (key, value) => {
      set({ [key]: value } as Partial<State>);
      if (key === "showThreat" || key === "presetId") ensureLive();
    },

    togglePlay: () => {
      const s = get();
      if (!s.playing && !s.nodes[s.currentId]?.children.length) navigate(0, { playing: true });
      else set({ playing: !s.playing });
    },

    ask: async (index, id) => {
      const s = get();
      const f = getReview(s).facts[index];
      if (!f) return;
      const key = `${s.runId}:${index}:${id}`;
      const question = id === "explain" ? "Explain what happened at this move and what I should take from it." : QUESTIONS.find((q) => q.id === id)!.label;
      if (s.answers[key]?.state === "done" && s.answers[key].source === "model") return;
      const put = (a: Answer) => set({ answers: { ...get().answers, [key]: a } });
      const useModel = !!s.coach?.available;
      put({ question, state: "loading", text: "", lines: [], source: useModel ? "model" : "built-in" });

      // Engine evidence for "what if the opponent plays something else": three lines after the recommended move.
      let replies: ReplyOption[] | null = null;
      if (id === "other-replies" && f.best) {
        try {
          const chess = new Chess(f.fenBefore);
          chess.move(f.best.san);
          const a = await analyzePosition(engineFor("live"), cache, chess.fen(), { depth: Math.min(16, PRESETS[s.presetId].deepDepth), multipv: 3, movetime: 5000 });
          replies = buildReplies(f, a);
        } catch {
          replies = [];
        }
      }
      const builtIn = id === "explain" ? null : answerQuestion(id, f, s.reviewSide, replies);
      const lines = builtIn?.lines ?? defaultLines(f);
      const fallback = (notice?: string) =>
        put({ question, state: "done", text: builtIn?.text ?? "", lines, source: "built-in", notice });

      if (!useModel) return fallback();
      try {
        const res = await fetch(asset("api/coach"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            question,
            audience: s.reviewSide !== "both" && s.reviewSide === f.color ? "you" : f.side,
            facts: factsForModel(f),
            replies: replies?.map((r) => ({ reply: r.reply, eval: r.eval, line: r.line.sans })),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { text?: string; model?: string; message?: string };
        if (!res.ok || !data.text) return fallback(`The coach could not answer (${data.message ?? `error ${res.status}`}). Showing the built-in answer from engine analysis instead.`);
        if (get().runId !== s.runId) return;
        put({ question, state: "done", text: data.text, lines, source: "model", model: data.model });
      } catch {
        fallback("The coaching server could not be reached. Showing the built-in answer from engine analysis instead.");
      }
    },

    startPractice: (indices) => {
      if (!indices.length) return;
      liveCtl?.abort();
      set({ practice: { queue: indices, pos: 0, stage: "ask", hints: 0, tries: 0, attempt: null, solved: [] }, playing: false });
    },

    practiceMove: async (from, to, promotion) => {
      const s = get();
      const p = s.practice;
      const f = practiceFacts();
      if (!p || !f || p.stage === "checking" || p.stage === "revealed") return;
      const mv = toGameMove(new Chess(f.fenBefore), from, to, promotion);
      if (!mv) return;
      practiceCtl?.abort();
      const ctl = (practiceCtl = new AbortController());
      const base = { san: mv.san, from: mv.from, to: mv.to, fenAfter: mv.fenAfter };
      set({ practice: { ...p, stage: "checking", tries: p.tries + 1, attempt: { ...base, loss: 0, evalText: "" } } });
      try {
        let loss: number;
        let evalText: string;
        if (mv.uci === f.best?.uci) {
          loss = 0;
          evalText = formatEval(f.evalBefore);
        } else {
          const preset = PRESETS[s.presetId];
          const a = await analyzePosition(engineFor("live"), cache, mv.fenAfter, { depth: preset.deepDepth, movetime: preset.deepMs, signal: ctl.signal });
          loss = Math.max(0, f.winBefore - winPctFor(a.lines[0].eval, f.color));
          evalText = formatEval(a.lines[0].eval);
        }
        const cur = get().practice;
        if (!cur || ctl.signal.aborted) return;
        const stage: PracticeState["stage"] =
          mv.uci === f.best?.uci ? "exact" : loss < 3 ? "comparable" : loss < THRESHOLDS.inaccuracy ? "playable" : "worse";
        const solved = stage === "exact" || stage === "comparable" ? [...new Set([...cur.solved, cur.queue[cur.pos]])] : cur.solved;
        set({ practice: { ...cur, stage, solved, attempt: { ...base, loss, evalText } } });
      } catch (e) {
        if (e instanceof EngineCancelled) return;
        const cur = get().practice;
        if (cur) set({ practice: { ...cur, stage: "ask", attempt: null }, liveError: (e as Error).message });
      }
    },

    practiceHint: () => {
      const p = get().practice;
      if (p) set({ practice: { ...p, hints: Math.min(2, p.hints + 1) } });
    },
    practiceReveal: () => {
      const p = get().practice;
      practiceCtl?.abort();
      if (p) set({ practice: { ...p, stage: "revealed", attempt: null } });
    },
    practiceRetry: () => {
      const p = get().practice;
      if (p) set({ practice: { ...p, stage: "ask", attempt: null } });
    },
    practiceNext: () => {
      const p = get().practice;
      if (!p) return;
      if (p.pos + 1 >= p.queue.length) return get().endPractice();
      set({ practice: { ...p, pos: p.pos + 1, stage: "ask", hints: 0, tries: 0, attempt: null } });
    },
    endPractice: () => {
      practiceCtl?.abort();
      set({ practice: null });
      ensureLive();
    },

    fetchCoachStatus: async () => {
      try {
        const res = await fetch(asset("api/coach/status"), { signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new Error();
        set({ coach: (await res.json()) as CoachStatus });
      } catch {
        set({ coach: { available: false, reason: "The coaching server is not running." } });
      }
    },
  };
});

function defaultLines(f: Facts): NoteLine[] {
  const out: NoteLine[] = [];
  if (!f.playedIsBest && f.best && f.bestLine.sans.length) out.push({ label: "Recommended", baseFen: f.fenBefore, sans: f.bestLine.sans.slice(0, 8) });
  if (f.refutation.sans.length) out.push({ label: "After the game move", baseFen: f.fenBefore, sans: [f.played.san, ...f.refutation.sans.slice(0, 7)] });
  return out;
}

/** The facts sent to the language model: everything it is allowed to talk about, nothing else. */
function factsForModel(f: Facts) {
  const ev = (e: Facts["evalBefore"]) => (e.over ? { gameOver: e.over } : e.mate !== undefined ? { mate: e.mate } : { pawns: Number(((e.cp ?? 0) / 100).toFixed(2)) });
  return {
    move: `${f.moveNumber}${f.color === "w" ? "." : "..."}${f.played.san}`,
    side: f.side,
    opponent: f.opponent,
    phase: f.phase,
    fenBefore: f.fenBefore,
    fenAfter: f.fenAfter,
    played: f.played,
    best: f.best,
    playedIsBest: f.playedIsBest,
    label: f.quality,
    evalBefore: ev(f.evalBefore),
    evalAfter: ev(f.evalAfter),
    winChanceBefore: Math.round(f.winBefore),
    winChanceAfter: Math.round(f.winAfter),
    winChanceLost: Math.round(f.loss),
    second: f.second ? { san: f.second.san, eval: ev(f.second.eval) } : null,
    bestLine: f.bestLine.sans.slice(0, 10),
    refutation: f.refutation.sans.slice(0, 10),
    material: f.material,
    causes: f.causes,
    merits: f.merits,
    themes: f.themes,
    depth: f.depth,
    shallow: f.shallow,
    close: f.close,
    onlyMove: f.onlyMove,
  };
}

// ---- derived review, memoized on the inputs that define it -------------------------------
let memo: { analyses: unknown; side: ReviewSide; game: unknown; review: Review } | null = null;
const EMPTY: Review = { reports: [], facts: [], checkpoints: [] };
export function getReview(s: Pick<State, "game" | "analyses" | "reviewSide" | "presetId">): Review {
  if (!s.game) return EMPTY;
  if (memo && memo.analyses === s.analyses && memo.side === s.reviewSide && memo.game === s.game) return memo.review;
  const review = assembleReview(s.game.moves, s.analyses, s.reviewSide, PRESETS[s.presetId].deepDepth);
  memo = { analyses: s.analyses, side: s.reviewSide, game: s.game, review };
  return review;
}

export const useReview = () => useStore((s) => getReview(s));
