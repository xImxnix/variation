// Coach explanation for the position on the board, plus the shared pieces that
// render engine lines and move references as clickable notation.
import { Fragment, useMemo, type ReactNode } from "react";
import { getReview, useStore } from "../state/store";
import { useCurrentAnalysis } from "./Stage";
import { buildNote, moveLabel, QUESTIONS, type NoteLine } from "../coach/notes";
import { QUALITY_LABEL, QUALITY_SYMBOL, type Quality } from "../engine/classify";
import { describeEval, formatEval, pvToSan } from "../engine/evals";
import { gameTitle } from "../chess/pgn";

/** Move number and color of each move of a line. */
function numbering(baseFen: string, count: number): { n: number; white: boolean }[] {
  const parts = baseFen.split(" ");
  let n = Number(parts[5] ?? 1);
  let white = parts[1] === "w";
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ n, white });
    if (!white) n++;
    white = !white;
  }
  return out;
}

export function MoveLine({ line }: { line: NoteLine }) {
  const playLine = useStore((s) => s.playLine);
  const nums = numbering(line.baseFen, line.sans.length);
  return (
    <div className="moveline">
      <span className="moveline-label">{line.label}</span>
      {line.evalText && <span className="moveline-eval num">{line.evalText}</span>}
      <span className="moveline-moves">
        {line.sans.map((san, i) => (
          <Fragment key={i}>
            {(nums[i].white || i === 0) && <span className="mv-no num">{nums[i].n}{nums[i].white ? "." : "…"}</span>}
            <button type="button" className="mv" onClick={() => playLine(line, i)} title="Show this position on the board">
              {san}
            </button>{" "}
          </Fragment>
        ))}
      </span>
    </div>
  );
}

const SAN_RE = /(\d+)(\.\.\.|…|\.)\s?((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8]|[a-h][1-8])(?:=[QRBN])?[+#]?|O-O(?:-O)?[+#]?)|((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8])(?:=[QRBN])?[+#]?|O-O(?:-O)?[+#]?)/g;

/**
 * Prose with clickable moves. A move becomes a link only when it is found in one
 * of the verified lines (and its move number matches, when one is written), so
 * text can never link to a position that the engine lines do not contain.
 */
export function LinkedText({ text, lines }: { text: string; lines: NoteLine[] }) {
  const playLine = useStore((s) => s.playLine);
  const index = useMemo(() => lines.map((l) => ({ line: l, nums: numbering(l.baseFen, l.sans.length) })), [lines]);
  const out: ReactNode[] = [];
  let lastEnd = 0;
  for (const m of text.matchAll(SAN_RE)) {
    const san = m[3] ?? m[4];
    const n = m[1] ? Number(m[1]) : null;
    const white = m[2] ? m[2] === "." : null;
    let hit: { line: NoteLine; i: number } | null = null;
    for (const { line, nums } of index) {
      const i = line.sans.findIndex((s2, k) => s2 === san && (n === null || (nums[k].n === n && nums[k].white === white)));
      if (i >= 0 && (!hit || i < hit.i)) hit = { line, i };
    }
    if (!hit) continue;
    out.push(text.slice(lastEnd, m.index));
    const h = hit;
    out.push(
      <button key={m.index} type="button" className="mv mv-inline" onClick={() => playLine(h.line, h.i)} title="Show this position on the board">
        {m[0]}
      </button>,
    );
    lastEnd = m.index! + m[0].length;
  }
  out.push(text.slice(lastEnd));
  return <>{out}</>;
}

export function QualityTag({ quality, text }: { quality: Quality; text?: string }) {
  const sym = QUALITY_SYMBOL[quality];
  return (
    <span className={`tag tag-${quality}`}>
      {sym && <span className="tag-sym" aria-hidden="true">{sym}</span>}
      {text ?? QUALITY_LABEL[quality]}
    </span>
  );
}

export function CoachPanel() {
  const s = useStore();
  const review = getReview(s);
  const { node, analysis } = useCurrentAnalysis();
  if (!s.game || !node) return null;

  // ----- an explored variation -----
  if (node.main === null) {
    let branch = node;
    const path: string[] = [];
    while (branch.main === null && branch.parent !== null) {
      path.unshift(branch.move!.san);
      branch = s.nodes[branch.parent];
    }
    const first = s.nodes[node.id];
    let root = first;
    while (s.nodes[root.parent!].main === null) root = s.nodes[root.parent!];
    const gameNext = branch.main !== null && branch.main < s.game.moves.length ? s.game.moves[branch.main] : null;
    const gameEval = gameNext ? s.analyses[branch.main! + 1]?.lines[0]?.eval : undefined;
    const e = analysis?.lines[0]?.eval;
    const best = analysis && !analysis.terminal ? pvToSan(node.fen, analysis.lines[0].pv, 8).san : [];
    return (
      <div className="coach">
        <div className="coach-head">
          <span className="tag tag-var">Variation</span>
          <h2 className="coach-move">{moveLabel(root.move!, root.move!.san)}{path.length > 1 ? " …" : ""}</h2>
        </div>
        <p className="takeaway">
          You are looking at a line that was not played{gameNext ? <>. The game continued <b>{moveLabel(gameNext, gameNext.san)}</b></> : ""}.
        </p>
        <dl className="facts">
          <div><dt>This line</dt><dd className="num">{e ? <>{formatEval(e)} <span className="muted">· {describeEval(e)}</span></> : s.liveError ? "engine unavailable" : "evaluating…"}</dd></div>
          {gameEval && gameNext && <div><dt>Game move</dt><dd className="num">{formatEval(gameEval)} <span className="muted">after {moveLabel(gameNext, gameNext.san)}</span></dd></div>}
          {analysis && !analysis.terminal && <div><dt>Search</dt><dd className="num">depth {analysis.depth}{s.liveBusy ? " · still searching" : ""}</dd></div>}
        </dl>
        <MoveLine line={{ label: "Your line", baseFen: branch.fen, sans: path }} />
        {best.length > 0 && <MoveLine line={{ label: "Engine continues", baseFen: node.fen, sans: best }} />}
        {s.liveError && <p className="notice notice-warn" role="alert">The engine could not evaluate this position: {s.liveError}</p>}
        <div className="coach-actions">
          <button className="btn btn-accent" onClick={s.returnToGame}>Return to game</button>
        </div>
        <p className="fineprint">Evaluations are from White's point of view. Explored lines are kept in the move list; the game score is not changed.</p>
      </div>
    );
  }

  // ----- the starting position -----
  if (node.main === 0) {
    const h = s.game.headers;
    const cps = review.checkpoints;
    return (
      <div className="coach">
        <div className="coach-head">
          <h2 className="coach-move">{gameTitle(h)}</h2>
        </div>
        <p className="muted coach-meta">
          {[h.Event && h.Event !== "?" ? h.Event : null, h.Date && !h.Date.startsWith("?") ? h.Date.replace(/\.\?\?/g, "") : null, s.game.result ? `Result ${s.game.result}` : null, `${Math.ceil(s.game.moves.length / 2)} move${s.game.moves.length <= 2 ? "" : "s"}`]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {s.game.notes.map((n) => <p key={n} className="notice">{n}</p>)}
        <p className="takeaway">
          {s.status === "running"
            ? "The engine is working through the game. You can already step through the moves; checkpoints appear when the first pass is done."
            : cps.length
              ? `The engine found ${cps.length} checkpoint${cps.length === 1 ? "" : "s"} in this game. Step through with the arrow keys, or go straight to the first one.`
              : s.status === "done"
                ? "The engine found no large swings for the side under review. Step through the moves to see its move-by-move verdicts."
                : "Step through the moves with the arrow keys."}
        </p>
        {cps.length > 0 && (
          <div className="coach-actions">
            <button className="btn btn-accent" onClick={() => s.gotoMain(cps[0].index + 1)}>Go to first checkpoint</button>
          </div>
        )}
      </div>
    );
  }

  // ----- a move of the game -----
  const idx = node.main - 1;
  const move = s.game.moves[idx];
  const f = review.facts[idx];
  const cp = review.checkpoints.find((c) => c.index === idx) ?? null;
  if (!f) {
    return (
      <div className="coach">
        <div className="coach-head"><h2 className="coach-move">{moveLabel(move, move.san)}</h2></div>
        <p className="takeaway muted">
          {s.status === "running" ? "This move has not been analyzed yet. The engine is still working through the game." : s.status === "error" ? "This move was not analyzed because the engine stopped." : "This move has not been analyzed. Resume the analysis to get a verdict."}
        </p>
      </div>
    );
  }
  const note = buildNote(f, cp, s.reviewSide, s.engineName);
  const refining = s.status === "running";
  const answerKeys = ["explain", ...QUESTIONS.map((q) => q.id)].map((id) => `${s.runId}:${idx}:${id}`);
  const answers = answerKeys.map((k) => s.answers[k]).filter(Boolean);
  const questions = QUESTIONS.filter((q) => q.when(f));
  const model = s.coach?.available;

  return (
    <div className="coach" key={idx}>
      <div className="coach-head">
        {cp ? <span className={`tag tag-cp tag-${cp.positive ? "best" : cp.kind === "endgame" ? "info" : f.quality}`}><span className="tag-sym" aria-hidden="true">{cp.mark}</span>{cp.title}</span> : <QualityTag quality={f.quality} />}
        <h2 className="coach-move">{moveLabel(move, move.san)}</h2>
        <span className="coach-eval num" title="Evaluation before → after this move, White's point of view">
          {formatEval(f.evalBefore)} <span aria-hidden="true">→</span><span className="sr-only">to</span> {formatEval(f.evalAfter)}
        </span>
      </div>

      <p className="takeaway"><LinkedText text={note.takeaway} lines={note.lines} /></p>
      {note.caution && <p className="notice">{note.caution}</p>}
      {refining && <p className="notice">Still refining: this verdict may change as the deeper pass reaches this move.</p>}

      {note.sections.length > 0 && (
        <dl className="sections">
          {note.sections.map((sec) => (
            <div key={sec.q}>
              <dt>{sec.q}</dt>
              <dd><LinkedText text={sec.text} lines={note.lines} /></dd>
            </div>
          ))}
        </dl>
      )}

      <div className="lines">{note.lines.map((l) => <MoveLine key={l.label} line={l} />)}</div>

      <div className="ask">
        <span className="eyebrow">Ask about this move</span>
        <div className="ask-chips">
          {model && cp && <button className="chip" onClick={() => void s.ask(idx, "explain")}>Explain this in the coach's words</button>}
          {questions.map((q) => (
            <button key={q.id} className="chip" onClick={() => void s.ask(idx, q.id)}>{q.label}</button>
          ))}
        </div>
        {answers.map((a) => (
          <div key={a.question} className="answer" aria-live="polite">
            <p className="answer-q">{a.question}</p>
            {a.state === "loading" ? (
              <p className="muted">{a.source === "model" ? "The coach is reading the engine's analysis…" : "Checking with the engine…"}</p>
            ) : (
              <>
                {a.notice && <p className="notice notice-warn">{a.notice}</p>}
                <p className="answer-text"><LinkedText text={a.text} lines={[...a.lines, ...note.lines]} /></p>
                {a.lines.filter((l) => !note.lines.some((n) => n.label === l.label)).map((l) => <MoveLine key={l.label} line={l} />)}
                <p className="fineprint">
                  {a.source === "model"
                    ? `Written by ${a.model ?? "the coaching model"} from the engine analysis shown here. Only moves found in the engine's lines are clickable.`
                    : "Built-in answer assembled from engine analysis, not written by a language model."}
                </p>
              </>
            )}
          </div>
        ))}
      </div>

      <details className="deeper">
        <summary>Deeper explanation</summary>
        <ul>
          {note.deeper.map((d) => <li key={d}><LinkedText text={d} lines={note.lines} /></li>)}
        </ul>
        {f.bestLine.sans.length > 8 && <MoveLine line={{ label: "Full engine line", baseFen: f.fenBefore, sans: f.bestLine.sans }} />}
      </details>

      <p className="fineprint source">
        {s.coach === null
          ? "Checking for a coaching model…"
          : model
            ? `These notes are assembled from engine analysis. Questions are answered by ${s.coach.model}, which explains the same analysis.`
            : `These notes are assembled from engine analysis by built-in rules. No language model is connected: ${s.coach.reason ?? "coaching is unavailable."}`}
      </p>
    </div>
  );
}
