import { asset } from "../base";
import { Chess, type Square } from "chess.js";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export interface Arrow {
  from: string;
  to: string;
  kind: "best" | "threat" | "played";
}

interface Props {
  fen: string;
  flipped: boolean;
  lastMove?: { from: string; to: string } | null;
  arrows?: Arrow[];
  interactive: boolean;
  onMove?: (from: Square, to: Square, promotion?: string) => void;
  hintSquares?: string[];
  /** Mark shown on the destination square of the last move, e.g. "??". */
  badge?: { square: string; text: string; tone: "bad" | "warn" | "note" | "good" } | null;
}

interface Placed {
  key: number;
  code: string; // "wK"
  sq: string;
}

const FILES = "abcdefgh";
const PIECE_NAMES: Record<string, string> = { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" };

function piecesFromFen(fen: string): { code: string; sq: string }[] {
  const out: { code: string; sq: string }[] = [];
  const rows = fen.split(" ")[0].split("/");
  rows.forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += Number(ch);
      else {
        out.push({ code: (ch === ch.toUpperCase() ? "w" : "b") + ch.toUpperCase(), sq: FILES[f] + (8 - r) });
        f++;
      }
    }
  });
  return out;
}

const dist = (a: string, b: string) => Math.abs(a.charCodeAt(0) - b.charCodeAt(0)) + Math.abs(Number(a[1]) - Number(b[1]));

/** Keep piece identities stable between positions so a move animates as a slide. */
function reconcile(prev: Placed[], next: { code: string; sq: string }[], counter: { n: number }): Placed[] {
  const free = new Set(prev);
  const out: (Placed | null)[] = next.map((p) => {
    const same = prev.find((q) => free.has(q) && q.sq === p.sq && q.code === p.code);
    if (same) {
      free.delete(same);
      return same;
    }
    return null;
  });
  next.forEach((p, i) => {
    if (out[i]) return;
    let best: Placed | null = null;
    for (const q of free) if (q.code === p.code && (!best || dist(q.sq, p.sq) < dist(best.sq, p.sq))) best = q;
    if (best) {
      free.delete(best);
      out[i] = { key: best.key, code: p.code, sq: p.sq };
    } else out[i] = { key: counter.n++, code: p.code, sq: p.sq };
  });
  return out as Placed[];
}

export function Board({ fen, flipped, lastMove, arrows = [], interactive, onMove, hintSquares = [], badge }: Props) {
  const chess = useMemo(() => new Chess(fen), [fen]);
  const counter = useRef({ n: 1 });
  const prev = useRef<Placed[]>([]);
  const placed = useMemo(() => {
    const next = reconcile(prev.current, piecesFromFen(fen), counter.current);
    prev.current = next;
    return next;
  }, [fen]);

  const [selected, setSelected] = useState<Square | null>(null);
  const [drag, setDrag] = useState<{ sq: Square; x: number; y: number; moved: boolean } | null>(null);
  const [promo, setPromo] = useState<{ from: Square; to: Square } | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelected(null);
    setDrag(null);
    setPromo(null);
  }, [fen, interactive]);

  const turn = chess.turn();
  const targets = useMemo(
    () => (selected && interactive ? chess.moves({ square: selected, verbose: true }) : []),
    [chess, selected, interactive],
  );
  const checkSquare = useMemo(() => (chess.isCheck() ? chess.findPiece({ type: "k", color: turn })[0] : null), [chess, turn]);

  const xy = (sq: string) => {
    const f = sq.charCodeAt(0) - 97;
    const r = Number(sq[1]) - 1;
    return { x: flipped ? 7 - f : f, y: flipped ? r : 7 - r };
  };
  const squareAt = (clientX: number, clientY: number): Square | null => {
    const el = ref.current;
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cx = Math.floor(((clientX - b.left) / b.width) * 8);
    const cy = Math.floor(((clientY - b.top) / b.height) * 8);
    if (cx < 0 || cx > 7 || cy < 0 || cy > 7) return null;
    const f = flipped ? 7 - cx : cx;
    const r = flipped ? cy : 7 - cy;
    return (FILES[f] + (r + 1)) as Square;
  };

  const tryMove = (from: Square, to: Square): boolean => {
    const options = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (!options.length) return false;
    if (options.some((m) => m.promotion)) setPromo({ from, to });
    else onMove?.(from, to);
    setSelected(null);
    return true;
  };

  const act = (sq: Square) => {
    if (selected && sq !== selected && tryMove(selected, sq)) return;
    const p = chess.get(sq);
    if (p && p.color === turn) setSelected(sq === selected ? null : sq);
    else setSelected(null);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!interactive || promo || e.button > 0) return;
    const sq = squareAt(e.clientX, e.clientY);
    if (!sq) return;
    if (selected && sq !== selected && tryMove(selected, sq)) return;
    const p = chess.get(sq);
    if (p && p.color === turn) {
      setSelected(sq);
      setDrag({ sq, x: e.clientX, y: e.clientY, moved: false });
      (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
      // Keep the previous selection semantics: a second click on the same piece deselects on pointer up.
      wasSelected.current = selected === sq;
    } else setSelected(null);
  };
  const wasSelected = useRef(false);
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const moved = drag.moved || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 5;
    setDrag({ ...drag, x: e.clientX, y: e.clientY, moved });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const sq = squareAt(e.clientX, e.clientY);
    if (drag.moved && sq && sq !== drag.sq) tryMove(drag.sq, sq);
    else if (!drag.moved && wasSelected.current) setSelected(null);
    setDrag(null);
  };

  // Keyboard: Enter on the focused board starts a square cursor; arrows move it, Enter picks up / drops.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return;
    if (cursor === null) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setCursor(lastMove?.to ?? (flipped ? "e7" : "e2"));
      }
      return;
    }
    const f = cursor.charCodeAt(0) - 97;
    const r = Number(cursor[1]);
    const d = flipped ? -1 : 1;
    const move = (df: number, dr: number) => {
      const nf = Math.max(0, Math.min(7, f + df * d));
      const nr = Math.max(1, Math.min(8, r + dr * d));
      setCursor(FILES[nf] + nr);
    };
    if (e.key === "ArrowLeft") move(-1, 0);
    else if (e.key === "ArrowRight") move(1, 0);
    else if (e.key === "ArrowUp") move(0, 1);
    else if (e.key === "ArrowDown") move(0, -1);
    else if (e.key === "Enter" || e.key === " ") act(cursor as Square);
    else if (e.key === "Escape") {
      setCursor(null);
      setSelected(null);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const dragOffset = (() => {
    if (!drag?.moved || !ref.current) return null;
    const b = ref.current.getBoundingClientRect();
    return { x: ((drag.x - b.left) / b.width) * 8 - 0.5, y: ((drag.y - b.top) / b.height) * 8 - 0.5 };
  })();

  const squares = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const f = flipped ? 7 - x : x;
      const r = flipped ? y + 1 : 8 - y;
      const sq = FILES[f] + r;
      const dark = (f + r) % 2 === 1;
      const target = targets.find((t) => t.to === sq);
      const cls = [
        "sq",
        dark ? "sq-dark" : "sq-light",
        lastMove && (lastMove.from === sq || lastMove.to === sq) ? "sq-last" : "",
        selected === sq ? "sq-selected" : "",
        checkSquare === sq ? "sq-check" : "",
        hintSquares.includes(sq) ? "sq-hint" : "",
        cursor === sq ? "sq-cursor" : "",
      ].join(" ");
      squares.push(
        <div key={sq} className={cls} data-square={sq}>
          {x === 0 && <span className="coord coord-rank">{r}</span>}
          {y === 7 && <span className="coord coord-file">{FILES[f]}</span>}
          {target && <span className={target.captured ? "dot dot-capture" : "dot"} />}
        </div>,
      );
    }
  }

  const center = (sq: string) => {
    const p = xy(sq);
    return { x: p.x + 0.5, y: p.y + 0.5 };
  };
  const describe = () => {
    const side = turn === "w" ? "White" : "Black";
    const status = chess.isCheckmate() ? "Checkmate." : chess.isCheck() ? `${side} is in check.` : `${side} to move.`;
    return `Chessboard. ${status}${interactive ? " Press Enter to move pieces with the keyboard." : ""}`;
  };
  const cursorPiece = cursor ? chess.get(cursor as Square) : null;

  return (
    <div
      ref={ref}
      className={`board${interactive ? " board-live" : ""}${drag?.moved ? " board-dragging" : ""}`}
      role="application"
      aria-label={describe()}
      tabIndex={interactive ? 0 : -1}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
      onKeyDown={onKeyDown}
      onBlur={() => setCursor(null)}
    >
      <div className="squares">{squares}</div>

      <div className="pieces" aria-hidden="true">
        {placed.map((p) => {
          const dragging = drag?.moved && drag.sq === p.sq && dragOffset;
          const pos = dragging ? dragOffset! : xy(p.sq);
          return (
            <img
              key={p.key}
              className={`piece${dragging ? " piece-drag" : ""}`}
              src={asset("pieces/") + `${p.code}.svg`}
              alt=""
              draggable={false}
              style={{ transform: `translate(${pos.x * 100}%, ${pos.y * 100}%)` }}
            />
          );
        })}
      </div>

      <svg className="arrows" viewBox="0 0 8 8" aria-hidden="true">
        <defs>
          {(["best", "threat", "played"] as const).map((k) => (
            <marker key={k} id={`head-${k}`} viewBox="0 0 10 10" refX="6.5" refY="5" markerWidth="2.6" markerHeight="2.6" orient="auto-start-reverse">
              <path d="M0 1 L9 5 L0 9 z" className={`arrowhead arrowhead-${k}`} />
            </marker>
          ))}
        </defs>
        {arrows.map((a) => {
          const s = center(a.from), t = center(a.to);
          const len = Math.hypot(t.x - s.x, t.y - s.y) || 1;
          const ux = (t.x - s.x) / len, uy = (t.y - s.y) / len;
          return (
            <line
              key={`${a.kind}-${a.from}${a.to}`}
              className={`arrow arrow-${a.kind}`}
              x1={s.x + ux * 0.28} y1={s.y + uy * 0.28}
              x2={t.x - ux * 0.3} y2={t.y - uy * 0.3}
              markerEnd={`url(#head-${a.kind})`}
            />
          );
        })}
      </svg>

      {badge && (
        <span
          className={`sq-badge tone-${badge.tone}`}
          style={{ left: `${(xy(badge.square).x + 1) * 12.5}%`, top: `${xy(badge.square).y * 12.5}%` }}
          aria-hidden="true"
        >
          {badge.text}
        </span>
      )}

      {promo && (
        <div className="promo-scrim" onPointerDown={(e) => { e.stopPropagation(); setPromo(null); }}>
          <div
            className="promo"
            role="dialog"
            aria-label="Choose promotion piece"
            style={{ left: `${xy(promo.to).x * 12.5}%`, [xy(promo.to).y === 0 ? "top" : "bottom"]: 0 }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {["q", "r", "b", "n"].map((p) => (
              <button
                key={p}
                type="button"
                autoFocus={p === "q"}
                aria-label={`Promote to ${PIECE_NAMES[p.toUpperCase()]}`}
                onClick={() => { onMove?.(promo.from, promo.to, p); setPromo(null); }}
              >
                <img src={asset("pieces/") + `${turn}${p.toUpperCase()}.svg`} alt="" draggable={false} />
              </button>
            ))}
          </div>
        </div>
      )}

      <span className="sr-only" aria-live="polite">
        {cursor ? `${cursor}${cursorPiece ? `, ${cursorPiece.color === "w" ? "white" : "black"} ${PIECE_NAMES[cursorPiece.type.toUpperCase()]}` : ", empty"}${selected ? `. ${selected} selected` : ""}` : ""}
      </span>
    </div>
  );
}
