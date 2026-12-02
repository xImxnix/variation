// The board side of the workspace: evaluation bar, board, controls and the game graph.
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Square } from "chess.js";
import { Board, type Arrow } from "./Board";
import { getReview, useStore, type TNode } from "../state/store";
import { describeEval, formatEval, positionKey, pvToSan, whiteWinPct, type PosAnalysis } from "../engine/evals";
import { QUALITY_SYMBOL } from "../engine/classify";
import { moveLabel } from "../coach/notes";
import { START_FEN } from "../chess/pgn";

/** Analysis for the position on the board, from the game run or the live engine. */
export function useCurrentAnalysis(): { node: TNode | null; analysis: PosAnalysis | null } {
  return useStore((s) => {
    const node = s.nodes[s.currentId] ?? null;
    if (!node || !s.game) return NO_ANALYSIS;
    const a = (node.main !== null ? s.analyses[node.main] : null) ?? s.live[positionKey(node.fen)] ?? null;
    return cached(node, a);
  });
}
const NO_ANALYSIS = { node: null, analysis: null };
let last: { node: TNode | null; analysis: PosAnalysis | null } = NO_ANALYSIS;
function cached(node: TNode, analysis: PosAnalysis | null) {
  if (last.node !== node || last.analysis !== analysis) last = { node, analysis };
  return last;
}

function Icon({ d, flip }: { d: string; flip?: boolean }) {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" style={flip ? { transform: "scaleX(-1)" } : undefined}>
      <path d={d} fill="currentColor" />
    </svg>
  );
}
const I = {
  first: "M4 4h2v12H4zM16 4v12L7 10z",
  prev: "M14 4v12L5 10z",
  play: "M6 4l10 6-10 6z",
  pause: "M5 4h4v12H5zM11 4h4v12h-4z",
  flip: "M10 3a7 7 0 0 1 6.3 4H14v1.6h5V3.5h-1.6v2.2A8.6 8.6 0 0 0 1.5 9h1.6A7 7 0 0 1 10 3zm6.9 8A7 7 0 0 1 3.7 13H6v-1.6H1v5.1h1.6v-2.2A8.6 8.6 0 0 0 18.5 11z",
};

export function EvalBar({ analysis, flipped, hidden }: { analysis: PosAnalysis | null; flipped: boolean; hidden?: boolean }) {
  const e = analysis?.lines[0]?.eval;
  const white = hidden || !e ? 50 : Math.max(3, Math.min(97, whiteWinPct(e)));
  const text = hidden ? "" : formatEval(e);
  const short = e && e.cp !== undefined && !e.over ? (Math.abs(e.cp) >= 995 ? String(Math.round(Math.abs(e.cp) / 100)) : (Math.abs(e.cp) / 100).toFixed(1)) : text.replace(/^[+−]/, "");
  const whiteAhead = white >= 50;
  return (
    <div
      className={`evalbar${flipped ? " evalbar-flipped" : ""}${hidden ? " evalbar-hidden" : ""}`}
      role="img"
      aria-label={hidden ? "Evaluation hidden during practice" : e ? `Evaluation ${text} from White's point of view: ${describeEval(e)}` : "Evaluation not available yet"}
    >
      <div className="evalbar-white" style={{ height: `${white}%` }} />
      {!hidden && e && <span className={`evalbar-num num ${whiteAhead ? "on-white" : "on-black"}`}>{short}</span>}
    </div>
  );
}

export function Stage() {
  const s = useStore();
  const review = getReview(s);
  const { node, analysis } = useCurrentAnalysis();
  const practice = s.practice;
  const pf = practice ? review.facts[practice.queue[practice.pos]] : null;

  // ----- what the board shows -----
  let fen = node?.fen ?? START_FEN;
  let lastMove: { from: string; to: string } | null = node?.move ? { from: node.move.from, to: node.move.to } : null;
  let flipped = s.flipped;
  let interactive = !!s.game;
  let onMove: (f: Square, t: Square, p?: string) => void = s.playMove;
  const arrows: Arrow[] = [];
  let hintSquares: string[] = [];
  let badge: { square: string; text: string; tone: "bad" | "warn" | "note" | "good" } | null = null;
  const captions: ReactNode[] = [];

  if (!s.game && s.importError?.lastFen) fen = s.importError.lastFen;

  if (practice && pf) {
    fen = practice.attempt ? practice.attempt.fenAfter : pf.fenBefore;
    lastMove = practice.attempt ? { from: practice.attempt.from, to: practice.attempt.to } : null;
    flipped = pf.color === "b";
    interactive = practice.stage === "ask";
    onMove = (f, t, p) => void s.practiceMove(f, t, p);
    if (practice.hints >= 1 && practice.stage === "ask" && pf.best) hintSquares = [pf.best.from];
    if ((practice.stage === "revealed" || practice.stage === "exact") && pf.best && !practice.attempt)
      arrows.push({ from: pf.best.from, to: pf.best.to, kind: "best" });
  } else if (node && s.game) {
    const idx = node.main !== null ? node.main - 1 : -1;
    const rep = idx >= 0 ? review.reports[idx] : null;
    const f = idx >= 0 ? review.facts[idx] : null;
    const cp = review.checkpoints.find((c) => c.index === idx);
    if (rep && node.move) {
      const sym = cp?.positive ? "!" : QUALITY_SYMBOL[rep.quality];
      if (sym) badge = { square: node.move.to, text: sym, tone: cp?.positive ? "good" : rep.quality === "blunder" ? "bad" : rep.quality === "mistake" ? "warn" : "note" };
    }
    if (s.showBest) {
      if (f && f.best && !f.playedIsBest && f.loss >= 2) {
        arrows.push({ from: f.best.from, to: f.best.to, kind: "best" });
        captions.push(<span key="b"><i className="key key-best" /> better was <b>{moveLabel(f, f.best.san)}</b></span>);
      } else if (analysis?.lines[0]?.pv[0] && !analysis.terminal) {
        const u = analysis.lines[0].pv[0];
        arrows.push({ from: u.slice(0, 2), to: u.slice(2, 4), kind: "best" });
        const san = pvToSan(fen, [u], 1).san[0];
        captions.push(<span key="b"><i className="key key-best" /> engine's choice <b>{san}</b></span>);
      }
    }
    if (s.showThreat) {
      const t = s.threats[positionKey(fen)];
      if (t) {
        arrows.push({ from: t.slice(0, 2), to: t.slice(2, 4), kind: "threat" });
        captions.push(<span key="t"><i className="key key-threat" /> threat if you pass</span>);
      } else if (t === null) captions.push(<span key="t" className="muted">no immediate threat found</span>);
      else captions.push(<span key="t" className="muted">looking for threats…</span>);
    }
  }

  const turn = fen.split(" ")[1] === "w" ? "White" : "Black";
  const onVariation = !!node && node.main === null && !practice;
  const atEnd = !node?.children.length;
  const over = analysis?.terminal ? analysis.lines[0].eval.over : undefined;

  return (
    <section className="stage" aria-label="Board">
      <div className="boardrow">
        <EvalBar analysis={analysis} flipped={flipped} hidden={!!practice || !s.game} />
        <div className="boardwrap">
          <Board fen={fen} flipped={flipped} lastMove={lastMove} arrows={arrows} interactive={interactive} onMove={onMove} hintSquares={hintSquares} badge={badge} />
        </div>
      </div>

      {s.game ? (
        <div className="underboard">
          <div className="controls" role="toolbar" aria-label="Game navigation">
            <div className="btn-group">
              <button className="icon-btn" onClick={s.first} disabled={!!practice || node?.parent == null} aria-label="First move" title="First move (Home)"><Icon d={I.first} /></button>
              <button className="icon-btn" onClick={() => s.step(-1)} disabled={!!practice || node?.parent == null} aria-label="Previous move" title="Previous move (←)"><Icon d={I.prev} /></button>
              <button className="icon-btn icon-btn-primary" onClick={s.togglePlay} disabled={!!practice} aria-label={s.playing ? "Pause replay" : "Play replay"} title="Play / pause (Space)">
                <Icon d={s.playing ? I.pause : I.play} />
              </button>
              <button className="icon-btn" onClick={() => s.step(1)} disabled={!!practice || atEnd} aria-label="Next move" title="Next move (→)"><Icon d={I.prev} flip /></button>
              <button className="icon-btn" onClick={s.last} disabled={!!practice || atEnd} aria-label="Last move" title="Last move (End)"><Icon d={I.first} flip /></button>
            </div>
            <label className="speed">
              <span className="sr-only">Replay speed</span>
              <select value={s.speed} onChange={(e) => s.set("speed", Number(e.target.value))} disabled={!!practice}>
                <option value={0.5}>0.5×</option>
                <option value={1}>1×</option>
                <option value={2}>2×</option>
                <option value={4}>4×</option>
              </select>
            </label>
            <span className="turn turn-desktop" aria-live="polite">
              <i className={`turn-chip turn-${turn === "White" ? "w" : "b"}`} aria-hidden="true" />
              {over ? (over === "draw" ? "Drawn" : `Checkmate · ${over === "w" ? "White" : "Black"} wins`) : `${turn} to move`}
            </span>
            <span className="spacer" />
            <button className="chip-btn" aria-pressed={s.showBest} onClick={() => s.set("showBest", !s.showBest)} disabled={!!practice} title="Show the recommended move as an arrow">
              <i className="key key-best" aria-hidden="true" /> Best move
            </button>
            <button className="chip-btn" aria-pressed={s.showThreat} onClick={() => s.set("showThreat", !s.showThreat)} disabled={!!practice} title="Show what the side that just moved is threatening">
              <i className="key key-threat" aria-hidden="true" /> Threats
            </button>
            <button className="icon-btn" onClick={() => s.set("flipped", !s.flipped)} disabled={!!practice} aria-label="Flip board" title="Flip board (F)"><Icon d={I.flip} /></button>
          </div>

          <div className="caption-row">
            <span className="turn turn-mobile" aria-hidden="true">
              <i className={`turn-chip turn-${turn === "White" ? "w" : "b"}`} />
              {over ? (over === "draw" ? "Drawn" : "Checkmate") : `${turn} to move`}
            </span>
            {onVariation ? (
              <>
                <span className="var-flag">Exploring a variation</span>
                <button className="btn btn-accent btn-sm" onClick={s.returnToGame}>Return to game</button>
              </>
            ) : practice ? (
              <span className="muted">Practice mode: the evaluation and arrows are hidden until you answer.</span>
            ) : captions.length ? (
              <span className="captions">{captions}</span>
            ) : (
              <span className="muted">Drag or click a piece to try another move. The game itself is never changed.</span>
            )}
          </div>

          <EvalGraph />
        </div>
      ) : (
        <p className="stage-note">
          {s.importError?.lastFen
            ? `Position after ${s.importError.lastGood ?? "the start"}: the last point the score could be followed.`
            : "Paste a game on the right to begin. The board follows your review, move by move."}
        </p>
      )}
    </section>
  );
}

export function EvalGraph() {
  const s = useStore();
  const review = getReview(s);
  const { node } = useCurrentAnalysis();
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const n = s.game?.moves.length ?? 0;
  const pts = useMemo(() => s.analyses.map((a) => (a?.lines[0] ? whiteWinPct(a.lines[0].eval) : null)), [s.analyses]);
  if (!s.game || n === 0) return null;

  const X = (i: number) => (i / n) * 100;
  let path = "";
  let area = "";
  let started = false;
  let lastI = 0;
  pts.forEach((p, i) => {
    if (p === null) return;
    const y = 100 - p;
    path += `${started ? "L" : "M"}${X(i).toFixed(2)} ${y.toFixed(2)} `;
    if (!started) area = `M${X(i).toFixed(2)} 100 `;
    area += `L${X(i).toFixed(2)} ${y.toFixed(2)} `;
    started = true;
    lastI = i;
  });
  if (started) area += `L${X(lastI).toFixed(2)} 100 Z`;

  // The cursor follows the board: on a variation it stays at the branch point.
  let cursor = node?.main ?? null;
  if (cursor === null && node) {
    let id: number | null = node.id;
    while (id !== null && s.nodes[id].main === null) id = s.nodes[id].parent;
    cursor = id !== null ? s.nodes[id].main : null;
  }
  const indexAt = (clientX: number) => {
    const b = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(n, Math.round(((clientX - b.left) / b.width) * n)));
  };
  const hoverMove = hover !== null && hover > 0 ? s.game.moves[hover - 1] : null;
  const hoverEval = hover !== null ? s.analyses[hover]?.lines[0]?.eval : undefined;
  const cps = review.checkpoints;
  const curCp = cps.findIndex((c) => c.index + 1 === node?.main);
  const prevCp = [...cps].reverse().find((c) => c.index + 1 < (cursor ?? 0));
  const nextCp = cps.find((c) => c.index + 1 > (cursor ?? 0));

  return (
    <div className="graph-block">
      <div className="graph-head">
        <span className="eyebrow">Game evaluation</span>
        <span className="graph-readout num" aria-live="off">
          {hover !== null
            ? `${hoverMove ? moveLabel(hoverMove, hoverMove.san) : "Start"} · ${formatEval(hoverEval)}`
            : s.status === "running" && s.progress?.phase === "quick"
              ? "building…"
              : "White's winning chances, move by move"}
        </span>
        <span className="spacer" />
        <div className="cp-nav">
          <button className="btn btn-sm" aria-label="Previous checkpoint" disabled={!prevCp || !!s.practice} onClick={() => prevCp && s.gotoMain(prevCp.index + 1)}>
            <span aria-hidden="true">‹</span> Previous<span className="wide"> checkpoint</span>
          </button>
          <span className="num muted cp-count">{cps.length ? `${curCp >= 0 ? curCp + 1 : "–"} / ${cps.length}` : "0"}</span>
          <button className="btn btn-sm" aria-label="Next checkpoint" disabled={!nextCp || !!s.practice} onClick={() => nextCp && s.gotoMain(nextCp.index + 1)}>
            Next<span className="wide"> checkpoint</span> <span aria-hidden="true">›</span>
          </button>
        </div>
      </div>
      <div
        className="graph"
        ref={ref}
        onPointerMove={(e) => setHover(indexAt(e.clientX))}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => !s.practice && s.gotoMain(indexAt(e.clientX))}
        role="img"
        aria-label={`Evaluation graph for ${n} moves with ${cps.length} checkpoint${cps.length === 1 ? "" : "s"}. Use the checkpoint buttons or the move list to navigate.`}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {area && <path d={area} className="graph-area" />}
          <line x1="0" x2="100" y1="50" y2="50" className="graph-mid" vectorEffect="non-scaling-stroke" />
          {path && <path d={path} className="graph-line" vectorEffect="non-scaling-stroke" />}
          {hover !== null && <line x1={X(hover)} x2={X(hover)} y1="0" y2="100" className="graph-hover" vectorEffect="non-scaling-stroke" />}
          {cursor !== null && <line x1={X(cursor)} x2={X(cursor)} y1="0" y2="100" className="graph-cursor" vectorEffect="non-scaling-stroke" />}
        </svg>
        {cps.map((c) => {
          const p = pts[c.index + 1];
          if (p === null || p === undefined) return null;
          const m = s.game!.moves[c.index];
          return (
            <button
              key={c.index}
              className={`graph-mark mark-${c.positive ? "good" : c.kind === "endgame" ? "info" : c.kind === "mistake" ? "warn" : "bad"}${c.index + 1 === node?.main ? " is-current" : ""}`}
              style={{ left: `${X(c.index + 1)}%`, top: `${Math.max(14, Math.min(86, 100 - p))}%` }}
              onClick={(e) => { e.stopPropagation(); if (!s.practice) s.gotoMain(c.index + 1); }}
              aria-label={`${c.title}: ${moveLabel(m, m.san)}`}
              title={`${c.title}: ${moveLabel(m, m.san)}`}
            >
              {c.mark}
            </button>
          );
        })}
      </div>
    </div>
  );
}
