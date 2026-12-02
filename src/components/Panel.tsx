import { asset } from "../base";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { getReview, useStore, type TNode } from "../state/store";
import { describeGame } from "../chess/pgn";
import { PRESETS } from "../engine/analysis";
import { QUALITY_LABEL, QUALITY_SYMBOL, THRESHOLDS, type Quality } from "../engine/classify";
import { formatEval } from "../engine/evals";
import { buildOverview } from "../coach/review";
import { buildNote, moveLabel } from "../coach/notes";
import { NAME } from "../coach/facts";
import type { ReviewSide } from "../coach/checkpoints";
import { CoachPanel, LinkedText, MoveLine } from "./Coach";

// ---------------------------------------------------------------------------------------------
export function ImportPanel() {
  const s = useStore();
  const file = useRef<HTMLInputElement>(null);
  const err = s.importError;

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 5_000_000) {
      useStore.setState({ importError: { kind: "syntax", title: "That file is too large", detail: `${f.name} is ${(f.size / 1e6).toFixed(1)} MB.`, fix: "Upload a PGN file under 5 MB, or paste a single game." } });
      return;
    }
    const text = await f.text();
    s.setInput(text, f.name);
    s.importText(text);
  };

  return (
    <div className="import">
      <h1 className="import-title">Review a game</h1>
      <p className="import-lede">Paste a PGN or a numbered move list. The engine finds the moments that decided the game, and the coach explains each one on the board.</p>

      <label className="field-label" htmlFor="pgn">Game moves</label>
      <textarea
        id="pgn"
        className={`pgn-input${err ? " has-error" : ""}`}
        value={s.inputText}
        onChange={(e) => s.setInput(e.target.value, null)}
        placeholder={'[White "You"]\n[Black "Opponent"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 …'}
        spellCheck={false}
        aria-describedby={err ? "import-error" : undefined}
        aria-invalid={!!err}
      />
      <div className="import-row">
        <input ref={file} type="file" accept=".pgn,.txt,text/plain,application/x-chess-pgn" className="sr-only" tabIndex={-1} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
        <button className="btn" onClick={() => file.current?.click()}>Upload PGN file</button>
        <button className="btn btn-quiet" onClick={s.loadExample}>Try an example game</button>
        {s.fileName && <span className="muted file-name">{s.fileName}</span>}
      </div>

      {err && (
        <div className="error-box" id="import-error" role="alert">
          <p className="error-title"><span aria-hidden="true">!</span> {err.title}</p>
          <p>{err.detail}</p>
          <p><b>How to fix it:</b> {err.fix}</p>
          {err.validMoves !== undefined && (
            <p className="muted">
              {err.validMoves > 0
                ? `The first ${err.validMoves} move${err.validMoves === 1 ? "" : "s"} replayed correctly, up to ${err.lastGood}. The board shows that position. Nothing was changed in your text.`
                : "No moves could be replayed. Nothing was changed in your text."}
            </p>
          )}
        </div>
      )}

      {s.choices && (
        <div className="choices" role="group" aria-label="Choose a game">
          <p className="field-label">This input contains {s.choices.length} games. Choose one to review:</p>
          <ul>
            {s.choices.map((g) => {
              const d = describeGame(g);
              return (
                <li key={g.index}>
                  <button className="choice" onClick={() => s.chooseGame(g.index)}>
                    <span className="num choice-no">{g.index + 1}</span>
                    <span><b>{d.title}</b><span className="muted"> {d.meta}</span></span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <fieldset className="seg-field">
        <legend className="field-label">Review as</legend>
        <div className="seg">
          {([["w", "White"], ["b", "Black"], ["both", "Both sides"]] as [ReviewSide, string][]).map(([v, label]) => (
            <label key={v} className={s.reviewSide === v ? "is-on" : ""}>
              <input type="radio" name="side" value={v} checked={s.reviewSide === v} onChange={() => s.setReviewSide(v)} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="seg-field">
        <legend className="field-label">Analysis depth</legend>
        <div className="seg">
          {Object.values(PRESETS).map((p) => (
            <label key={p.id} className={s.presetId === p.id ? "is-on" : ""}>
              <input type="radio" name="depth" value={p.id} checked={s.presetId === p.id} onChange={() => s.setPreset(p.id)} />
              {p.label} <span className="muted num">{p.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <button className="btn btn-accent btn-lg" onClick={() => s.importText()}>Analyze game</button>
      <p className="fineprint">Analysis runs in your browser with Stockfish 19. Your game is not uploaded for analysis.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
export function StatusStrip() {
  const s = useStore();
  if (!s.game) return null;
  const preset = PRESETS[s.presetId];
  const total = s.analyses.length;
  const refined = s.analyses.filter((a) => a && (a.terminal || a.multipv >= 2)).length;
  const p = s.progress;
  let body: ReactNode;
  if (s.status === "running" && p) {
    const pct = Math.round((p.done / Math.max(1, p.total)) * 100);
    body = (
      <>
        <div className="status-text">
          <span className="status-dot is-busy" aria-hidden="true" />
          <span>{p.phase === "quick" ? "Quick pass" : `Refining to depth ${preset.deepDepth}`}</span>
          <span className="num muted">{p.done} / {p.total} positions</span>
        </div>
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={p.phase === "quick" ? "Quick analysis pass" : "Refinement pass"}>
          <div style={{ width: `${pct}%` }} />
        </div>
        <button className="btn btn-sm" onClick={s.cancelAnalysis}>Cancel</button>
      </>
    );
  } else if (s.status === "done") {
    const depths = s.analyses.filter((a) => a && !a.terminal).map((a) => a!.depth);
    const min = depths.length ? Math.min(...depths) : 0;
    body = (
      <div className="status-text">
        <span className="status-dot is-ok" aria-hidden="true" />
        <span>Analysis complete</span>
        <span className="num muted">{s.engineName} · depth {min === preset.deepDepth ? min : `${min}–${preset.deepDepth}`} · {total} positions</span>
      </div>
    );
  } else if (s.status === "cancelled") {
    body = (
      <>
        <div className="status-text">
          <span className="status-dot is-warn" aria-hidden="true" />
          <span>Analysis stopped</span>
          <span className="num muted">{refined} of {total} positions refined. Verdicts on the rest are provisional.</span>
        </div>
        <button className="btn btn-sm" onClick={() => void s.startAnalysis()}>Resume</button>
      </>
    );
  } else if (s.status === "error") {
    body = (
      <>
        <div className="status-text" role="alert">
          <span className="status-dot is-bad" aria-hidden="true" />
          <span>Engine problem</span>
          <span className="muted">{s.engineError} You can still step through the game; results so far are kept.</span>
        </div>
        <button className="btn btn-sm" onClick={() => void s.startAnalysis()}>Retry</button>
      </>
    );
  } else return null;
  return <div className={`status status-${s.status}`}>{body}</div>;
}

// ---------------------------------------------------------------------------------------------
function tone(q: Quality | undefined): string {
  return q === "blunder" ? "bad" : q === "mistake" ? "warn" : q === "inaccuracy" ? "note" : "";
}

export function MoveList() {
  const s = useStore();
  const review = getReview(s);
  const current = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = current.current, parent = box.current;
    if (!el || !parent) return;
    const a = el.getBoundingClientRect(), b = parent.getBoundingClientRect();
    if (a.top < b.top + 44 || a.bottom > b.bottom - 8) parent.scrollTop += a.top - b.top - b.height / 2 + a.height / 2;
  }, [s.currentId]);

  const game = s.game;
  const cpByIndex = useMemo(() => new Map(review.checkpoints.map((c) => [c.index, c])), [review.checkpoints]);
  if (!game) return null;

  const renderVar = (id: number, first: boolean): ReactNode[] => {
    const out: ReactNode[] = [];
    let node: TNode | undefined = s.nodes[id];
    let lead = first;
    while (node) {
      const m = node.move!;
      const n: TNode = node;
      out.push(
        <span key={n.id} className="var-item">
          {(m.color === "w" || lead) && <span className="mv-no num">{m.moveNumber}{m.color === "w" ? "." : "…"}</span>}
          <button ref={n.id === s.currentId ? current : undefined} className={`mv${n.id === s.currentId ? " is-current" : ""}`} aria-current={n.id === s.currentId ? "step" : undefined} onClick={() => s.goto(n.id)}>
            {m.san}
          </button>{" "}
        </span>,
      );
      lead = false;
      const parent: TNode = s.nodes[n.parent!];
      const alts = parent.main === null ? parent.children.filter((c) => c !== n.id && parent.children[0] === n.id) : [];
      for (const alt of alts) {
        out.push(<span key={`v${alt}`} className="var-nested">({renderVar(alt, true)})</span>);
        lead = true;
      }
      node = n.children.length ? s.nodes[n.children[0]] : undefined;
    }
    return out;
  };

  const rows: ReactNode[] = [];
  const cell = (index: number) => {
    const id = s.mainline[index + 1];
    const m = game.moves[index];
    const rep = review.reports[index];
    const cp = cpByIndex.get(index);
    const sym = cp?.positive ? "!" : rep ? QUALITY_SYMBOL[rep.quality] : "";
    const isCur = id === s.currentId;
    return (
      <button
        ref={isCur ? current : undefined}
        className={`ml-move${isCur ? " is-current" : ""}${cp ? " is-cp" : ""} t-${cp?.positive ? "good" : tone(rep?.quality)}`}
        aria-current={isCur ? "step" : undefined}
        aria-label={`${moveLabel(m, m.san)}${rep ? `, ${QUALITY_LABEL[rep.quality]}` : ""}${cp ? `, checkpoint: ${cp.title}` : ""}`}
        onClick={() => s.gotoMain(index + 1)}
      >
        <span className="ml-san">{m.san}</span>
        {sym && <span className="ml-sym" aria-hidden="true">{sym}</span>}
        {cp && <span className="ml-cp" aria-hidden="true" title={cp.title} />}
      </button>
    );
  };
  const variationsAt = (index: number) => {
    // Alternatives to game move `index` hang off the node before it.
    const parent = s.nodes[s.mainline[index]];
    return parent.children.filter((c) => s.nodes[c].main === null);
  };

  for (let i = 0; i < game.moves.length; ) {
    const m = game.moves[i];
    const whiteIdx = m.color === "w" ? i : -1;
    const blackIdx = m.color === "w" ? (game.moves[i + 1] ? i + 1 : -1) : i;
    rows.push(
      <div className="ml-row" key={`r${i}`}>
        <span className="ml-no num">{m.moveNumber}.</span>
        {whiteIdx >= 0 ? cell(whiteIdx) : <span className="ml-move ml-empty">…</span>}
        {blackIdx >= 0 ? cell(blackIdx) : <span className="ml-move ml-empty" />}
      </div>,
    );
    for (const idx of [whiteIdx, blackIdx]) {
      if (idx < 0) continue;
      const vars = variationsAt(idx);
      if (vars.length)
        rows.push(
          <div className="ml-vars" key={`v${idx}`}>
            {vars.map((v) => <div key={v} className="ml-var">{renderVar(v, true)}</div>)}
          </div>,
        );
    }
    i = Math.max(whiteIdx, blackIdx) + 1;
  }
  // Variations played after the final move of the game.
  const tail = s.nodes[s.mainline.at(-1)!].children;
  if (tail.length) rows.push(<div className="ml-vars" key="tail">{tail.map((v) => <div key={v} className="ml-var">{renderVar(v, true)}</div>)}</div>);

  return (
    <div className="movelist" ref={box}>
      <div className="ml-head">
        <span className="eyebrow">Moves</span>
        <span className="muted ml-result">{game.result && game.result !== "*" ? game.result : ""}</span>
      </div>
      <div className="ml-body" role="list" aria-label="Game moves">{rows}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function MoveChips({ indices }: { indices: number[] }) {
  const s = useStore();
  if (!s.game) return null;
  return (
    <span className="chips-inline">
      {indices.map((i) => (
        <button key={i} className="mv mv-inline" onClick={() => { s.gotoMain(i + 1); s.set("panelTab", "review"); s.set("mobileTab", "coach"); }}>
          {moveLabel(s.game!.moves[i], s.game!.moves[i].san)}
        </button>
      ))}
    </span>
  );
}

export function practiceQueue(review: ReturnType<typeof getReview>): number[] {
  return review.checkpoints.filter((c) => c.kind !== "endgame" && review.facts[c.index]?.best).map((c) => c.index);
}

export function OverviewPanel() {
  const s = useStore();
  const review = getReview(s);
  const game = s.game;
  const ov = useMemo(() => (game ? buildOverview(game.moves, review, s.reviewSide) : null), [game, review, s.reviewSide]);
  if (!game || !ov) return null;
  const ready = s.analyses.length > 0 && s.analyses.every(Boolean);
  if (!ready)
    return (
      <div className="overview">
        <h2 className="panel-title">Overview</h2>
        <p className="muted">
          {s.status === "running" ? "The overview appears when the first analysis pass has covered every move." : "The game has not been fully analyzed, so there is no overview yet. Resume the analysis to build one."}
        </p>
      </div>
    );
  const cps = review.checkpoints;
  const queue = practiceQueue(review);
  const sides: ("w" | "b")[] = s.reviewSide === "both" ? ["w", "b"] : [s.reviewSide];
  const order: Quality[] = ["best", "good", "inaccuracy", "mistake", "blunder"];
  const open = (i: number) => { s.gotoMain(i + 1); s.set("panelTab", "review"); s.set("mobileTab", "coach"); };
  const ending = { checkmate: "Checkmate on the board", stalemate: "Stalemate on the board", insufficient: "Drawn by insufficient material", repetition: "Threefold repetition on the board", "fifty-move": "Fifty-move rule reached", unfinished: "" }[game.ending];

  return (
    <div className="overview">
      <h2 className="panel-title">Overview</h2>
      <p className="muted ov-meta">
        {[game.result && game.result !== "*" ? `Result ${game.result}` : "No result recorded", ending || null, `${Math.ceil(game.moves.length / 2)} move${game.moves.length <= 2 ? "" : "s"}`].filter(Boolean).join(" · ")}
        {s.status === "running" && " · refining, figures may still change"}
      </p>

      <div className="ov-actions">
        <button className="btn btn-accent" disabled={!cps.length} onClick={() => cps.length && open(cps[0].index)}>Review key moments</button>
        <button className="btn" disabled={!queue.length} onClick={() => { s.startPractice(queue); s.set("panelTab", "review"); s.set("mobileTab", "coach"); }}>Practice these positions</button>
      </div>

      <section>
        <h3 className="ov-h">Turning points</h3>
        {ov.turningPoints.length ? (
          <ol className="tp-list">
            {ov.turningPoints.map((c) => {
              const f = review.facts[c.index]!;
              const note = buildNote(f, c, s.reviewSide, s.engineName);
              return (
                <li key={c.index}>
                  <button className="tp" onClick={() => open(c.index)}>
                    <span className={`tag tag-${f.quality}`}><span className="tag-sym" aria-hidden="true">{c.mark}</span>{c.title}</span>
                    <span className="tp-move">{moveLabel(f, f.played.san)}</span>
                    <span className="tp-eval num">{formatEval(f.evalBefore)} → {formatEval(f.evalAfter)}</span>
                    <span className="tp-text">{note.takeaway}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="muted">
            {s.reviewSide === "both"
              ? `No move in this game cost ${THRESHOLDS.mistake} or more points of winning chances while the game was still in the balance.`
              : `The engine found no move by ${s.reviewSide === "w" ? "White" : "Black"} that cost ${THRESHOLDS.mistake} or more points of winning chances while the game was still in the balance.`}
          </p>
        )}
        {!cps.some((c) => c.decisive) && ov.turningPoints.length > 0 && (
          <p className="fineprint">No single move decided this game by the engine's numbers; the advantage built up over several moves.</p>
        )}
      </section>

      <section>
        <h3 className="ov-h">Move quality <button className="linklike" onClick={() => s.set("methodOpen", true)}>How is this calculated?</button></h3>
        <table className="counts">
          <thead>
            <tr><th scope="col"><span className="sr-only">Side</span></th>{order.map((q) => <th key={q} scope="col">{QUALITY_LABEL[q]}{QUALITY_SYMBOL[q] && <span className="muted"> {QUALITY_SYMBOL[q]}</span>}</th>)}</tr>
          </thead>
          <tbody>
            {sides.map((c) => (
              <tr key={c}>
                <th scope="row">{c === "w" ? "White" : "Black"}</th>
                {order.map((q) => <td key={q} className={`num${ov.counts[c][q] && tone(q) ? ` t-${tone(q)}` : ""}`}>{ov.counts[c][q]}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h3 className="ov-h">What went well</h3>
        {ov.strengths.length ? (
          <ul className="ov-list">{ov.strengths.map((it) => <li key={it.text}><LinkedText text={it.text} lines={[]} /> <MoveChips indices={it.moves} /></li>)}</ul>
        ) : (
          <p className="muted">Nothing stood out by the measures used here (only-moves found, errors punished, long accurate runs).</p>
        )}
      </section>

      <section>
        <h3 className="ov-h">Improvement priorities</h3>
        {ov.priorities.length ? (
          <ol className="ov-list">{ov.priorities.map((it) => <li key={it.text}>{it.text} <MoveChips indices={it.moves} /></li>)}</ol>
        ) : (
          <p className="muted">No mistakes or blunders to build priorities from. The inaccuracies, if any, are marked ?! in the move list.</p>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
export function PracticePanel() {
  const s = useStore();
  const review = getReview(s);
  const p = s.practice;
  if (!p || !s.game) return null;
  const idx = p.queue[p.pos];
  const f = review.facts[idx];
  const cp = review.checkpoints.find((c) => c.index === idx) ?? null;
  if (!f || !f.best) return null;
  const note = buildNote(f, cp, s.reviewSide, s.engineName);
  const bestLabel = moveLabel(f, f.best.san);
  const lines = [{ label: "Engine's line", baseFen: f.fenBefore, sans: f.bestLine.sans.slice(0, 8), evalText: formatEval(f.evalBefore) }];
  const wasPlayed = f.playedIsBest;
  const hint2 = f.best.san.includes("#") ? "It is checkmate." : f.best.san.includes("+") ? "The move gives check." : f.best.captured ? "The move is a capture." : /^O-O/.test(f.best.san) ? "The move is castling." : "It is a quiet move: no capture, no check.";
  const attempt = p.attempt;
  const done = p.stage === "exact" || p.stage === "comparable" || p.stage === "revealed";
  const why = f.merits.length ? note.sections.find((x) => x.q.startsWith("Why"))?.text : null;

  return (
    <div className="practice">
      <div className="practice-head">
        <span className="eyebrow">Practice</span>
        <span className="num muted">Position {p.pos + 1} of {p.queue.length}</span>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={s.endPractice}>Exit practice</button>
      </div>
      <h2 className="coach-move">{f.side} to move <span className="muted">· move {f.moveNumber}</span></h2>
      <p className="takeaway">
        {wasPlayed
          ? "A strong move was played here in the game. Find it."
          : `In the game, ${moveLabel(f, f.played.san)} was played here and it cost about ${Math.round(f.loss)} points of winning chances. Find something stronger.`}
      </p>

      {p.stage === "ask" && (
        <>
          <p className="muted">Make your move on the board.</p>
          {p.hints >= 1 && <p className="notice">Hint: look at the {NAME[f.best.piece]} on {f.best.from} (marked on the board).</p>}
          {p.hints >= 2 && <p className="notice">Hint: {hint2}</p>}
        </>
      )}
      {p.stage === "checking" && attempt && <p className="muted" aria-live="polite">Checking {attempt.san} with the engine…</p>}

      <div aria-live="polite">
        {p.stage === "exact" && attempt && (
          <div className="result result-good">
            <p className="result-title"><span aria-hidden="true">✓</span> Correct: {bestLabel} is the engine's first choice.</p>
            {why && <p><LinkedText text={why} lines={lines} /></p>}
          </div>
        )}
        {p.stage === "comparable" && attempt && (
          <div className="result result-good">
            <p className="result-title"><span aria-hidden="true">✓</span> {attempt.san} is just as good.</p>
            <p>The engine rates it {attempt.evalText}, within {Math.max(1, Math.round(attempt.loss))} point{Math.round(attempt.loss) > 1 ? "s" : ""} of winning chances of its own first choice, {bestLabel} ({formatEval(f.evalBefore)}). Several moves work here.</p>
          </div>
        )}
        {p.stage === "playable" && attempt && (
          <div className="result result-note">
            <p className="result-title">{attempt.san} is reasonable, but there is something stronger.</p>
            <p>The engine rates it {attempt.evalText}, about {Math.round(attempt.loss)} points of winning chances below its first choice.</p>
          </div>
        )}
        {p.stage === "worse" && attempt && (
          <div className="result result-bad">
            <p className="result-title"><span aria-hidden="true">✕</span> {attempt.san} is not it.</p>
            <p>
              {attempt.san === f.played.san ? "That is the move from the game. " : ""}
              {attempt.evalText.startsWith("#") ? `It allows a forced mate (${attempt.evalText}).` : `The engine rates it ${attempt.evalText}, about ${Math.round(attempt.loss)} points of winning chances below the best move.`}
            </p>
          </div>
        )}
        {p.stage === "revealed" && (
          <div className="result result-note">
            <p className="result-title">The engine's move is {bestLabel}.</p>
            {why ? <p><LinkedText text={why} lines={lines} /></p> : <p>Its reasons are positional; follow the line below.</p>}
          </div>
        )}
      </div>

      {done && <MoveLine line={lines[0]} />}
      {done && f.close && f.second && <p className="fineprint">The engine's second choice, {f.second.san} ({formatEval(f.second.eval)}), was nearly as good.</p>}

      <div className="coach-actions">
        {p.stage === "ask" && <button className="btn" onClick={s.practiceHint} disabled={p.hints >= 2}>{p.hints === 0 ? "Give me a hint" : "Another hint"}</button>}
        {(p.stage === "playable" || p.stage === "worse") && <button className="btn btn-accent" onClick={s.practiceRetry}>Try again</button>}
        {!done && p.stage !== "checking" && <button className="btn" onClick={s.practiceReveal}>Show the solution</button>}
        {done && <button className="btn btn-accent" onClick={s.practiceNext}>{p.pos + 1 < p.queue.length ? "Next position" : "Finish practice"}</button>}
        {done && <button className="btn" onClick={() => { s.endPractice(); s.gotoMain(idx + 1); }}>See it in the game</button>}
      </div>
      <p className="fineprint">Your move is checked by the engine at depth {PRESETS[s.presetId].deepDepth}. Any move within 3 points of winning chances of the best one counts as correct.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
export function MethodDialog() {
  const open = useStore((s) => s.methodOpen);
  const set = useStore((s) => s.set);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="method" onClose={() => set("methodOpen", false)} onClick={(e) => { if (e.target === ref.current) set("methodOpen", false); }} aria-labelledby="method-title">
      <div className="method-body">
        <h2 id="method-title">Method and notices</h2>
        <h3>Evaluations</h3>
        <p>Positions are evaluated by Stockfish 19 (lite network, single thread) running in your browser. Numbers are always from White's point of view: +1.00 is roughly a pawn in White's favor. Forced mates are shown as #N and are never mixed into pawn scores.</p>
        <h3>Winning chances</h3>
        <p>To compare moves fairly at any stage of the game, each evaluation is converted to a winning chance with a fixed curve fitted to real game outcomes (published by Lichess):</p>
        <p className="formula num">win% = 50 + 50 × (2 ÷ (1 + e<sup>−0.00368208 × centipawns</sup>) − 1)</p>
        <p>A forced mate counts as 100% or 0%. This is a model of practical chances, not a prediction for your game.</p>
        <h3>Move labels</h3>
        <p>For each move, the app compares the mover's winning chance if the engine's best move is played with the winning chance after the move actually played. The difference is the loss.</p>
        <table className="counts method-table">
          <thead><tr><th scope="col">Label</th><th scope="col">Rule</th></tr></thead>
          <tbody>
            <tr><th scope="row">Best</th><td>The engine's first choice</td></tr>
            <tr><th scope="row">Good</th><td>Loss under {THRESHOLDS.inaccuracy} points</td></tr>
            <tr><th scope="row">Inaccuracy ?!</th><td>Loss of {THRESHOLDS.inaccuracy} to under {THRESHOLDS.mistake} points</td></tr>
            <tr><th scope="row">Mistake ?</th><td>Loss of {THRESHOLDS.mistake} to under {THRESHOLDS.blunder} points</td></tr>
            <tr><th scope="row">Blunder ??</th><td>Loss of {THRESHOLDS.blunder} points or more</td></tr>
            <tr><th scope="row">Forced</th><td>Only one legal move; not counted</td></tr>
          </tbody>
        </table>
        <p>There is no "brilliant" label and no accuracy percentage: neither can be defended from engine output alone. A "!" marks a move only where the engine's second choice was far worse (20 points or more), or where a forced mate was found and delivered.</p>
        <h3>Checkpoints</h3>
        <p>A checkpoint is a mistake or blunder made while the game was still in the balance, a move that was the only good one, the start of a delivered forced mate, or the move that brings the game into an endgame (each side down to 13 points of pieces or fewer). If the engine finds none, none are shown.</p>
        <h3>Limits</h3>
        <p>Engine searches are finite. Verdicts based on searches shallower than depth 12 are marked, and when the engine's top moves are within 3 points of each other the app says so instead of insisting on one move.</p>
        <h3>Coach text</h3>
        <p>Notes shown by default are assembled by fixed rules from the engine's lines and from facts checked on the board. If a language model is configured on the server, it is asked only to explain those same facts, and its answers are labelled.</p>
        <h3>Licenses</h3>
        <p>Stockfish and Stockfish.js are free software under the GNU GPL v3; the engine build and its license text are served with this app at <a href={asset("engine/COPYING.txt")}>/engine/COPYING.txt</a>, and the source is at github.com/nmrugg/stockfish.js and github.com/official-stockfish/Stockfish. Chess pieces are the "cburnett" set by Colin M.L. Burnett, used under GPL v2 or later. Rules by chess.js (BSD-2-Clause). Typefaces Newsreader and Inter (SIL Open Font License). See NOTICE.md in the source for full details.</p>
        <div className="method-actions"><button className="btn btn-accent" onClick={() => set("methodOpen", false)}>Close</button></div>
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------------------------------------
export function SidePanel() {
  const s = useStore();
  if (!s.game) return <aside className="panel panel-import" aria-label="Import a game"><ImportPanel /></aside>;
  if (s.practice)
    return (
      <aside className="panel" aria-label="Practice">
        <div className="panel-scroll"><PracticePanel /></div>
      </aside>
    );
  return (
    <aside className="panel" aria-label="Review">
      <div className="tabs tabs-desktop" role="tablist" aria-label="Panel">
        {(["review", "overview"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={s.panelTab === t} className={s.panelTab === t ? "is-on" : ""} onClick={() => s.set("panelTab", t)}>
            {t === "review" ? "Review" : "Overview"}
          </button>
        ))}
      </div>
      <div className="tabs tabs-mobile" role="tablist" aria-label="Panel">
        {(["coach", "moves", "overview"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={s.mobileTab === t} className={s.mobileTab === t ? "is-on" : ""} onClick={() => s.set("mobileTab", t)}>
            {t === "coach" ? "Coach" : t === "moves" ? "Moves" : "Overview"}
          </button>
        ))}
      </div>
      <StatusStrip />
      <div className={`panel-body tab-${s.panelTab} mtab-${s.mobileTab}`}>
        <div className="pane pane-coach"><CoachPanel /></div>
        <div className="pane pane-moves"><MoveList /></div>
        <div className="pane pane-overview"><OverviewPanel /></div>
      </div>
    </aside>
  );
}
