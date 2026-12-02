# Variation

A chess game review site. Paste a PGN or a move list, choose the side to review, and the app
analyzes the game with Stockfish in your browser, picks the moments that mattered, and explains
each one on a playable board.

## Setup

Requires Node.js 20 or newer.

```
npm install
npm run dev        # web on http://localhost:5173, API on http://localhost:8787
```

Production:

```
npm run build
npm start          # serves the built site and the API on http://localhost:8787
```

Checks:

```
npm run typecheck
npm test                              # 32 tests; the analysis tests run the real engine under Node
npx tsx tests/pipeline.ts [file.pgn] [w|b|both]    # print a full review of a game in the terminal
```

## Environment variables

All optional. Copy `.env.example` to `.env`. Keys are read only by the server and never reach the
browser.

| Variable | Purpose | Default |
|---|---|---|
| `COACH_PROVIDER` | `anthropic`, `openai-compatible` or `none` | `anthropic` |
| `ANTHROPIC_API_KEY` | Key for the Anthropic provider | none |
| `COACH_MODEL` | Model id | `claude-opus-5-5` (Anthropic) |
| `COACH_FALLBACKS` | Anthropic server-side fallback, `on` or `off` | `on` |
| `COACH_BASE_URL` | Base URL for `openai-compatible` (`POST {base}/chat/completions`) | none |
| `COACH_API_KEY` | Key for `openai-compatible` | none |
| `COACH_RATE_LIMIT` | Coaching requests per client per minute | `30` |
| `PORT` | API port, and the whole app under `npm start` | `8787` |

Without credentials the app still works in full. Engine analysis runs in the browser, and the
coach notes are assembled by fixed rules from the engine's lines and from facts checked on the
board. The header and every answer say "built-in" so this text is never presented as AI output.

## How it is put together

- `src/chess/pgn.ts`: import. Reads PGN, bare move lists and coordinate moves, validates every
  move with chess.js, and stops at the first move it cannot play with a specific error. It never
  repairs a score.
- `src/engine/`: Stockfish 19 (lite, single thread, WASM) in a Web Worker. Two passes: a quick one
  over every position, then a deeper one with two lines per position, ordered by the largest
  swings. Results are cached by position, can be cancelled, and are discarded if the game changed.
- `src/engine/classify.ts`, `src/coach/`: move labels, checkpoint selection, verified facts and
  the note text. See `docs/METHOD.md` for the exact rules and thresholds.
- `server/`: small Express server. `POST /api/coach` sends the verified facts for one move to the
  configured model with instructions to explain only those facts.
- `src/components/`, `src/state/store.ts`: the interface and its state.

## What works

Checked in this environment, in Edge at 1440×900 and at 390×844 and 360×740 viewports, with
screenshots kept in `artifacts/ui/`:

- Import of PGN with headers, comments, NAGs and side variations; bare and unnumbered move lists;
  coordinate moves; file upload; choosing a game from a multi-game file; custom start positions
  from a FEN header.
- Errors that name the move number, side and token, show the last position that could be reached,
  and leave the pasted text untouched.
- Castling, en passant, promotion (with a piece picker on the board), checkmate and stalemate.
- Analysis progress, cancel and resume; evaluation bar and graph; move labels; checkpoints with
  previous/next and jumps from the graph and move list.
- Coach notes with the six sections, clickable lines, follow-up questions, and a deeper
  explanation.
- Playing other moves on the board by click or drag; they are kept as variations in the move
  list, and "Return to game" goes back to the game position.
- Practice mode with engine-checked answers, two hints and a reveal.
- First/previous/next/last, arrow keys, Home/End, flip, replay with speed, best-move and threat
  arrows.

## Limits and what is not verified

- **Model-written coaching has not been run.** No API key was available here, so the Anthropic
  path was type-checked but never called, and the `openai-compatible` path is untested. The
  no-credentials path is the one that was exercised.
- Tested in one desktop browser (Edge) with resized viewports. Not tested on a physical phone, in
  Safari or Firefox, or with a screen reader.
- The engine is the lite single-threaded build so it runs without special server headers. It is
  weaker and slower than a native multi-threaded Stockfish. A 17-move game took about 20
  seconds at the Standard setting on this machine.
- The deeper pass has a per-position time cap. On a slower device a search can stop a ply or two
  short of the requested depth, which can move a borderline label. The depth actually reached is
  shown.
- The built-in notes name a concrete tactic only when one was verified (mate, a piece that can be
  taken, a double attack, a run of checks). For other mistakes they say the reason is positional
  and show the engine's line; they do not invent a plan.
- Side variations inside an imported PGN are skipped, and the app says how many. Chess variants
  are refused.
- Analysis is kept in memory for the session and is lost on reload.

## Licence

GPL-3.0-or-later, because the app distributes Stockfish. See `LICENSE` and `NOTICE.md`.
