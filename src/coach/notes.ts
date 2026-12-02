// Engine-derived coach notes. These are assembled from verified facts
// (facts.ts); they are not written by a language model and the UI says so.
import { Chess, type Square } from "chess.js";
import { CLOSE_GAP, QUALITY_LABEL, type Quality } from "../engine/classify";
import { describeEval, formatEval, numberLine, type Eval, type PosAnalysis } from "../engine/evals";
import type { Checkpoint, ReviewSide } from "./checkpoints";
import { NAME, material, type Cause, type Facts, type LineRef, type Merit } from "./facts";

export interface NoteLine {
  label: string;
  baseFen: string;
  sans: string[];
  evalText?: string;
}

export interface CoachNote {
  heading: string;
  quality: Quality;
  takeaway: string;
  /** The six checkpoint questions, answered. Empty for ordinary moves. */
  sections: { q: string; text: string }[];
  lines: NoteLine[];
  deeper: string[];
  lesson: string | null;
  caution: string | null;
}

export type QuestionId = "why-mistake" | "threat" | "why-better" | "other-replies" | "simpler";

export const QUESTIONS: { id: QuestionId; label: string; when: (f: Facts) => boolean }[] = [
  { id: "why-mistake", label: "Why is this move a mistake?", when: (f) => !f.playedIsBest && f.loss >= 5 },
  { id: "threat", label: "What threat did I miss?", when: (f) => !f.playedIsBest && f.loss >= 5 && f.refutation.sans.length > 0 },
  { id: "why-better", label: "Why is the recommended move better?", when: (f) => !f.playedIsBest && !!f.best },
  { id: "other-replies", label: "What if my opponent responds differently?", when: (f) => !!f.best },
  { id: "simpler", label: "Explain this more simply", when: () => true },
];

/** Engine lines for the opponent's alternatives after the recommended move. */
export interface ReplyOption {
  reply: string;
  eval: Eval;
  followUp: string | null;
  line: NoteLine;
}

interface Voice {
  S: string; // subject, sentence-initial
  s: string; // subject, mid-sentence
  poss: string;
  O: string; // opponent, sentence-initial
  o: string;
  oposs: string;
}

function voice(f: Facts, review: ReviewSide): Voice {
  if (review !== "both" && review === f.color)
    return { S: "You", s: "you", poss: "your", O: f.opponent, o: f.opponent, oposs: `${f.opponent}'s` };
  if (review !== "both")
    return { S: f.side, s: f.side, poss: `${f.side}'s`, O: "You", o: "you", oposs: "your" };
  return { S: f.side, s: f.side, poss: `${f.side}'s`, O: f.opponent, o: f.opponent, oposs: `${f.opponent}'s` };
}

export function moveLabel(f: { moveNumber: number; color: "w" | "b" }, san: string): string {
  return `${f.moveNumber}${f.color === "w" ? "." : "..."}${san}`;
}

const pts = (n: number) => `${n} point${n === 1 ? "" : "s"}`;
const pct = (n: number) => `${Math.round(n)}%`;
const list = (items: string[]) =>
  items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** The opponent's reply, numbered correctly (it follows the played move). */
function replyLabel(f: Facts, san: string): string {
  return f.color === "w" ? `${f.moveNumber}...${san}` : `${f.moveNumber + 1}.${san}`;
}

function causeSentence(c: Cause, f: Facts, v: Voice): string {
  const played = moveLabel(f, f.played.san);
  switch (c.kind) {
    case "allows-mate":
      return `${played} allows a forced mate in ${c.n}, starting with ${replyLabel(f, c.first)}.`;
    case "hangs": {
      const by = replyLabel(f, c.by);
      const tail = c.byCheck ? " with check" : "";
      const cost = c.net >= 2 ? ` In the engine's line ${v.o} ${v.o === "you" ? "come" : "comes"} out about ${pts(c.net)} ahead.` : "";
      if (c.how === "moved-into") return `${played} puts the ${NAME[c.piece]} on ${c.square}, where ${by} takes it${tail}.${cost}`;
      if (c.how === "removed-defender")
        return `Moving the ${NAME[c.defender!]} from ${c.defenderFrom} removes the defender of the ${NAME[c.piece]} on ${c.square}, so ${by} takes it${tail}.${cost}`;
      if (c.how === "left-attacked")
        return `The ${NAME[c.piece]} on ${c.square} was already attacked, and ${played} leaves it there: ${by} takes it${tail}.${cost}`;
      return `After ${played}, ${by} takes the ${NAME[c.piece]} on ${c.square}${tail}.${cost}`;
    }
    case "allows-fork":
      return `${played} allows ${replyLabel(f, c.by)}, which attacks ${list(c.targets.map((t) => `the ${NAME[t.piece]} on ${t.square}`))} at once. In the engine's line that costs about ${pts(c.net)}.`;
    case "loses-material":
      return `${played} loses material: after ${replyLabel(f, c.first)}${c.firstIsCheck ? " (check)" : ""} the engine's line leaves ${v.o} about ${pts(c.net)} ahead.`;
    case "missed-mate":
      return `There was a forced mate in ${c.n} beginning with ${moveLabel(f, f.best!.san)}; ${played} does not keep it.`;
    case "missed-material":
      return `${moveLabel(f, f.best!.san)} wins about ${pts(c.net)} of material in the engine's line, and ${played} passes that up.`;
    case "no-recapture":
      return `${played} does not take back on ${c.square}; ${moveLabel(f, f.best!.san)} recaptures the ${NAME[c.piece]}.`;
    case "king-exposed":
      return `${played} lets ${v.o} start checking: ${replyLabel(f, c.first)} is the first of ${c.checks} checks in the engine's line.`;
    case "gave-up-advantage":
      return `${played} lets go of most of a winning advantage; ${f.best ? moveLabel(f, f.best.san) : "the engine's move"} would have kept it.`;
    case "positional":
      return `${played} is not refuted by one tactic. The engine simply rates ${f.best ? moveLabel(f, f.best.san) : "another move"} higher, by about ${Math.round(f.loss)} points of winning chances.`;
  }
}

function meritPhrase(m: Merit, f: Facts, v: Voice): string {
  switch (m.kind) {
    case "mate":
      return `it forces mate in ${m.n}`;
    case "captures":
      if (!m.defended) return `it takes the undefended ${NAME[m.piece]} on ${m.square}`;
      if (m.net >= 1) return `it takes the ${NAME[m.piece]} on ${m.square} and comes out about ${pts(m.net)} ahead once the exchanges in the engine's line are over`;
      return `it takes the ${NAME[m.piece]} on ${m.square}`;
    case "fork":
      return `it attacks ${list(m.targets.map((t) => `the ${NAME[t.piece]} on ${t.square}`))} at the same time${m.check ? ", with check" : ""}`;
    case "wins-material":
      return `the engine's line wins about ${pts(m.net)} of material`;
    case "check":
      return `it gives check, so ${v.oposs} reply is forced`;
    case "saves-piece":
      return `it keeps the ${NAME[m.piece]} on ${m.square} from being lost`;
    case "recaptures":
      return `it takes back on ${m.square}`;
    case "castles":
      return `it castles ${m.side} and takes the king off the centre files`;
    case "develops":
      return `it brings the ${NAME[m.piece]} into play on ${m.square}`;
    case "pawn-break":
      return `it challenges the pawn on ${m.target}`;
    case "passed-pawn":
      return `it advances a passed pawn to ${m.square}`;
    case "queen-trade":
      return m.ahead >= 2
        ? `it trades queens while ${f.side} is ${pts(m.ahead)} up, which makes the extra material easier to use`
        : `it offers a trade of queens`;
    case "king-activity":
      return `it brings the king to ${m.square}, closer to the play, which matters in an endgame`;
    case "open-file":
      return `it puts a rook on the open ${m.file}-file`;
  }
}

function meritsSentence(f: Facts, v: Voice): string {
  if (!f.best) return "";
  const label = moveLabel(f, f.best.san);
  const phrases = f.merits.slice(0, 3).map((m) => meritPhrase(m, f, v));
  if (!phrases.length)
    return `${label} is the engine's choice for positional reasons that do not come down to one tactic; follow its line below to see where the pieces go.`;
  return `${label} works because ${list(phrases)}.`;
}

function lessonFor(f: Facts, cp: Checkpoint | null): string | null {
  if (cp?.kind === "defense") return "Under pressure, look for the one move that meets the threat head-on before considering anything else. You found it here.";
  if (cp?.kind === "mate-found") return "When the enemy king has no escape squares, calculate the checks to the end, including the ones that give up material.";
  if (cp?.kind === "opportunity") return "After an opponent's error, checking the forcing moves first is what finds the punishment. That habit worked here.";
  const c = f.causes[0];
  if (!c) return null;
  switch (c.kind) {
    case "hangs":
      if (c.how === "moved-into") return "Before letting go of a piece, look at what attacks the square it lands on and count attackers against defenders.";
      if (c.how === "removed-defender") return `Before moving a piece, ask what it is holding together. Here the ${NAME[c.defender!]} was the defender of ${c.square}.`;
      if (c.how === "left-attacked") return `Begin each move by listing what is attacked right now. The ${NAME[c.piece]} on ${c.square} needed an answer first.`;
      return `Once you have chosen a move, look again at the opponent's checks and captures in the new position. ${c.by} was one of them.`;
    case "allows-fork":
    case "loses-material":
      return "Once you have chosen a move, look again at the opponent's checks and captures in the new position before playing it.";
    case "allows-mate":
    case "king-exposed":
      return "When your king is short of defenders, go through every enemy check before playing on another part of the board.";
    case "missed-mate":
    case "missed-material":
      return `Look at your own checks and captures before quiet moves. ${f.best?.san} was a forcing move.`;
    case "no-recapture":
      return "When something is captured, the recapture is the first move to examine. Play something else only if you can name what it gains.";
    case "gave-up-advantage":
      return "When clearly ahead, prefer the move that keeps control. Compare the two lines to see exactly what the game move gave back.";
    case "positional":
      return null;
  }
}

function literalMove(f: Facts): string {
  const p = f.played;
  if (/^O-O-O/.test(p.san)) return "castling queenside";
  if (/^O-O/.test(p.san)) return "castling kingside";
  const check = p.san.includes("#") ? ", giving mate" : p.san.includes("+") ? ", with check" : "";
  if (p.captured) return `taking the ${NAME[p.captured]} on ${p.to} with the ${NAME[p.piece]}${check}`;
  return `moving the ${NAME[p.piece]} from ${p.from} to ${p.to}${check}`;
}

function materialSentence(f: Facts): string {
  const d = f.material.white - f.material.black;
  if (d === 0) return "Material is level.";
  return `${d > 0 ? "White" : "Black"} is ${pts(Math.abs(d))} of material up.`;
}

function evalShift(f: Facts): string {
  return `The evaluation moves from ${formatEval(f.evalBefore)} to ${formatEval(f.evalAfter)} (White's point of view), which is about ${pct(f.winBefore)} → ${pct(f.winAfter)} in winning chances for ${f.side}.`;
}

function passedPawns(fen: string): { w: Square[]; b: Square[] } {
  const chess = new Chess(fen);
  const pawns: { sq: Square; color: "w" | "b" }[] = [];
  for (const row of chess.board()) for (const s of row) if (s?.type === "p") pawns.push({ sq: s.square, color: s.color });
  const out = { w: [] as Square[], b: [] as Square[] };
  for (const p of pawns) {
    const file = p.sq.charCodeAt(0);
    const rank = Number(p.sq[1]);
    const blocked = pawns.some(
      (q) => q.color !== p.color && Math.abs(q.sq.charCodeAt(0) - file) <= 1 && (p.color === "w" ? Number(q.sq[1]) > rank : Number(q.sq[1]) < rank),
    );
    if (!blocked) out[p.color].push(p.sq);
  }
  return out;
}

function lineRef(label: string, l: LineRef, evalText?: string, max = 8): NoteLine {
  return { label, baseFen: l.baseFen, sans: l.sans.slice(0, max), evalText };
}

export function buildNote(f: Facts, cp: Checkpoint | null, review: ReviewSide, engineName: string): CoachNote {
  const v = voice(f, review);
  const played = moveLabel(f, f.played.san);
  const bestLabel = f.best ? moveLabel(f, f.best.san) : null;
  const lines: NoteLine[] = [];
  const deeper: string[] = [];
  let takeaway: string;
  const sections: CoachNote["sections"] = [];

  if (!f.playedIsBest && f.best && f.bestLine.sans.length)
    lines.push(lineRef("Recommended", f.bestLine, formatEval(f.evalBefore)));
  if (f.refutation.sans.length)
    lines.push({
      label: f.playedIsBest ? "Engine's continuation" : "After the game move",
      baseFen: f.fenBefore,
      sans: [f.played.san, ...f.refutation.sans.slice(0, 7)],
      evalText: formatEval(f.evalAfter),
    });

  if (cp?.kind === "endgame") {
    const m = material(f.fenAfter);
    const pp = passedPawns(f.fenAfter);
    const ppText = [
      pp.w.length ? `White has ${pp.w.length === 1 ? "a passed pawn" : "passed pawns"} on ${list(pp.w)}` : null,
      pp.b.length ? `Black has ${pp.b.length === 1 ? "a passed pawn" : "passed pawns"} on ${list(pp.b)}` : null,
    ].filter(Boolean) as string[];
    takeaway = `With ${played} the game becomes an endgame; ${describeEval(f.evalAfter)}.`;
    sections.push(
      { q: "The situation before", text: `${cap(describeEval(f.evalBefore))} (${formatEval(f.evalBefore)}). ${materialSentence(f)}` },
      { q: "What was played", text: `${v.S} played ${played}, ${literalMove(f)}.` },
      { q: "What changed", text: `Each side now has ${m.wNonPawn <= 13 && m.bNonPawn <= 13 ? "13 points of pieces or fewer" : "few pieces"} besides king and pawns (White ${m.wNonPawn}, Black ${m.bNonPawn}), so this counts as an endgame. ${ppText.length ? list(ppText) + "." : "Neither side has a passed pawn yet."}` },
    );
    if (!f.playedIsBest && bestLabel && f.loss >= 5)
      sections.push({ q: "The stronger alternative", text: `The engine preferred ${bestLabel}; ${played} cost about ${Math.round(f.loss)} points of winning chances.` }, { q: "Why it works", text: meritsSentence(f, v) });
    sections.push({ q: "What to reuse", text: "With most pieces gone, king activity and passed pawns start to decide the game. From here, compare each plan by which king gets to the pawns first." });
  } else if (f.quality === "forced") {
    takeaway = `${played} was the only legal move.`;
  } else if (f.playedIsBest) {
    if (f.played.san.includes("#")) takeaway = `${played} is checkmate.`;
    else if (cp?.kind === "defense" && f.second)
      takeaway = `${played} was the only move that held the position. The next-best try, ${f.second.san}, was about ${Math.round(f.secondGap ?? 0)} points of winning chances worse.`;
    else if (cp?.kind === "mate-found" && f.evalBefore.mate !== undefined)
      takeaway = `${played} starts a forced mate in ${Math.abs(f.evalBefore.mate)}, and the game followed the engine's line to the end.`;
    else if (cp?.kind === "opportunity" && f.second)
      takeaway = `${played} was the way to punish the previous move, and nothing else came close: the second choice, ${f.second.san}, was about ${Math.round(f.secondGap ?? 0)} points worse.`;
    else if (f.onlyMove && f.second)
      takeaway = `${played} is the engine's first choice, and clearly so: ${f.second.san} was about ${Math.round(f.secondGap ?? 0)} points of winning chances worse.`;
    else takeaway = `${played} is the engine's first choice here.`;
    if (cp) {
      const why = f.merits.length ? cap(list(f.merits.slice(0, 3).map((m) => meritPhrase(m, f, v)))) + "." : "The engine's line is shown below.";
      sections.push(
        { q: "The situation before", text: `${cap(describeEval(f.evalBefore))} (${formatEval(f.evalBefore)}) with ${f.side} to move. ${materialSentence(f)}` },
        { q: "What was played", text: `${v.S} played ${played}, ${literalMove(f)}.` },
        { q: "What changed", text: `Nothing was given away: the evaluation stays at ${formatEval(f.evalAfter)}.` },
        { q: "The alternative", text: f.second ? `The second-best move was ${moveLabel(f, f.second.san)} (${formatEval(f.second.eval)}).` : "No second line was searched here." },
        { q: "Why the game move works", text: why },
      );
    }
  } else if (f.loss < 5) {
    takeaway =
      f.close || f.loss < CLOSE_GAP
        ? `${played} is fine. The engine's first choice is ${bestLabel}, but the two are close enough that either is reasonable.`
        : `${played} is a good move. The engine slightly prefers ${bestLabel} (about ${Math.round(f.loss)} points of winning chances).`;
  } else {
    takeaway = causeSentence(f.causes[0] ?? { kind: "positional" }, f, v);
    const extra = f.causes.slice(1, 3).map((c) => causeSentence(c, f, v));
    if (cp) {
      sections.push(
        { q: "The situation before", text: `${cap(describeEval(f.evalBefore))} (${formatEval(f.evalBefore)}) with ${f.side} to move. ${materialSentence(f)}` },
        { q: "What was played", text: `${v.S} played ${played}, ${literalMove(f)}.` },
        { q: "What changed", text: [evalShift(f), cap(describeEval(f.evalAfter)) + ".", ...extra].join(" ") },
        { q: "The stronger alternative", text: bestLabel ? `${bestLabel}${f.second && f.close ? `, or the nearly equal ${moveLabel(f, f.second.san)}` : ""}.` : "The engine did not return a line here." },
        { q: "Why it works", text: meritsSentence(f, v) },
      );
    } else if (extra.length) deeper.push(...extra);
  }

  const lesson = cp?.kind === "endgame" ? null : lessonFor(f, cp);
  if (cp && lesson && cp.kind !== "endgame") sections.push({ q: "What to reuse", text: lesson });

  deeper.push(`${engineName}, depth ${f.depth}. Evaluations are from White's point of view; winning chances come from the evaluation by a fixed formula (see Method).`);
  if (!f.playedIsBest) deeper.push(evalShift(f));
  if (f.second && f.best)
    deeper.push(
      `Engine's top two moves before ${played}: ${moveLabel(f, f.best.san)} (${formatEval(f.evalBefore)}) and ${moveLabel(f, f.second.san)} (${formatEval(f.second.eval)}).` +
        (f.close ? " They are close; treat the first choice as a preference, not the only good move." : ""),
    );
  if (f.themes.length) deeper.push(`Ideas detected in the lines: ${list(f.themes)}.`);

  let caution: string | null = null;
  if (f.shallow) caution = `This rests on a shallow search (depth ${f.depth}); the verdict may change with deeper analysis.`;
  else if (f.close && !f.playedIsBest && f.loss < 10) caution = "The engine's candidate moves are close here, so the label is a fine judgement.";

  return {
    heading: cp ? cp.title : QUALITY_LABEL[f.quality],
    quality: f.quality,
    takeaway,
    sections,
    lines,
    deeper,
    lesson,
    caution,
  };
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Built-in answers to the contextual questions, from the same verified facts. */
export function answerQuestion(id: QuestionId, f: Facts, review: ReviewSide, replies: ReplyOption[] | null): { text: string; lines: NoteLine[] } {
  const v = voice(f, review);
  const played = moveLabel(f, f.played.san);
  const best = f.best ? moveLabel(f, f.best.san) : null;
  const bestLine = f.best && f.bestLine.sans.length ? [lineRef("Recommended", f.bestLine, formatEval(f.evalBefore))] : [];
  const afterLine: NoteLine[] = f.refutation.sans.length
    ? [{ label: "After the game move", baseFen: f.fenBefore, sans: [f.played.san, ...f.refutation.sans.slice(0, 7)], evalText: formatEval(f.evalAfter) }]
    : [];

  switch (id) {
    case "why-mistake": {
      const parts = f.causes.slice(0, 3).map((c) => causeSentence(c, f, v));
      if (!parts.length) parts.push(`${played} is not a clear mistake by the engine's numbers.`);
      parts.push(evalShift(f));
      return { text: parts.join(" "), lines: afterLine };
    }
    case "threat": {
      const first = f.refutation.sans[0];
      if (!first) return { text: "The engine did not return a continuation after the game move.", lines: [] };
      const chess = new Chess(f.fenAfter);
      const mv = chess.move(first);
      const what = mv.san.includes("#")
        ? "which is checkmate"
        : mv.captured
          ? `which takes the ${NAME[mv.captured]} on ${mv.to}${mv.san.includes("+") ? " with check" : ""}`
          : mv.san.includes("+")
            ? "which gives check"
            : `a quiet move with the ${NAME[mv.piece]}`;
      const mate = f.evalAfter.mate !== undefined ? ` The engine sees a forced mate in ${Math.abs(f.evalAfter.mate)} from there.` : "";
      const follow = f.refutation.sans.length > 2 ? ` The line continues ${numberLine(f.fenAfter, f.refutation.sans.slice(0, 5))}.` : "";
      return {
        text: `After ${played}, ${v.oposs} strongest reply is ${replyLabel(f, first)}, ${what}.${mate}${follow} That reply is what the game move had to reckon with.`,
        lines: afterLine,
      };
    }
    case "why-better": {
      if (!best) return { text: "The engine did not return a recommendation here.", lines: [] };
      const cmp = `With ${best} the evaluation would be ${formatEval(f.evalBefore)}; after ${played} it is ${formatEval(f.evalAfter)}.`;
      return { text: `${meritsSentence(f, v)} ${cmp}`, lines: bestLine };
    }
    case "other-replies": {
      if (!best) return { text: "The engine did not return a recommendation here.", lines: [] };
      if (!replies) return { text: "Asking the engine for the opponent's alternatives…", lines: [] };
      if (!replies.length) return { text: `After ${best} the game is over, so there are no replies to compare.`, lines: [] };
      const items = replies.map((r, i) => {
        const fu = r.followUp ? `, and the engine continues ${r.followUp}` : "";
        return `${i === 0 ? "The main reply is" : "If instead"} ${r.reply} (${formatEval(r.eval)})${fu}`;
      });
      const worst = replies.length > 1 ? " Evaluations are from White's point of view, so you can compare the replies directly." : "";
      return { text: `After ${best}: ${items.join(". ")}.${worst}`, lines: replies.map((r) => r.line) };
    }
    case "simpler": {
      if (f.playedIsBest) return { text: `${played} was the best move available. Nothing better was missed.`, lines: [] };
      if (f.loss < 5) return { text: `${played} was fine. ${best} was a touch better, but not by enough to matter.`, lines: bestLine };
      const c = f.causes[0];
      let plain: string;
      switch (c?.kind) {
        case "hangs":
          plain = `${played} lets the ${NAME[c.piece]} on ${c.square} be taken.`;
          break;
        case "allows-mate":
          plain = `${played} lets the other side checkmate by force.`;
          break;
        case "allows-fork":
          plain = `${played} lets one enemy piece attack two things at once.`;
          break;
        case "loses-material":
          plain = `${played} ends up losing material a few moves later.`;
          break;
        case "missed-mate":
          plain = `There was a checkmate available and ${played} did not play it.`;
          break;
        case "missed-material":
          plain = `There was a way to win material and ${played} did not take it.`;
          break;
        case "no-recapture":
          plain = `Something was captured and ${played} did not take back.`;
          break;
        case "king-exposed":
          plain = `${played} lets the king be chased with checks.`;
          break;
        case "gave-up-advantage":
          plain = `${f.side} was winning, and ${played} gives most of that back.`;
          break;
        default:
          plain = `${played} is not a blunder, just less good than the best move.`;
      }
      const fix = best ? ` ${best} was better${f.merits[0] ? ": " + meritPhrase(f.merits[0], f, v) : ""}.` : "";
      return { text: plain + fix, lines: bestLine };
    }
  }
}

/** Turn a multi-line engine search of the position after the recommended move into reply options. */
export function buildReplies(f: Facts, afterBest: PosAnalysis): ReplyOption[] {
  if (!f.best) return [];
  const chess = new Chess(f.fenBefore);
  chess.move(f.best.san);
  const base = chess.fen();
  const out: ReplyOption[] = [];
  for (const l of afterBest.lines.slice(0, 3)) {
    const c = new Chess(base);
    const sans: string[] = [];
    for (const u of l.pv.slice(0, 6)) {
      try {
        sans.push(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san);
      } catch {
        break;
      }
    }
    if (!sans.length) continue;
    const replyColor = f.color === "w" ? "b" : "w";
    const replyNo = f.color === "w" ? f.moveNumber : f.moveNumber + 1;
    const reply = `${replyNo}${replyColor === "w" ? "." : "..."}${sans[0]}`;
    const fuNo = replyColor === "w" ? replyNo : replyNo + 1;
    const followUp = sans[1] ? `${fuNo}${f.color === "w" ? "." : "..."}${sans[1]}` : null;
    out.push({
      reply,
      eval: l.eval,
      followUp,
      line: { label: `If ${sans[0]}`, baseFen: f.fenBefore, sans: [f.best.san, ...sans], evalText: formatEval(l.eval) },
    });
  }
  return out;
}
