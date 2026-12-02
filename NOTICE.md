# Notices

Variation is distributed under the GNU General Public License, version 3 or later (`LICENSE`).

## Stockfish and Stockfish.js

The chess engine is Stockfish 19, compiled to WebAssembly by the Stockfish.js project (npm package
`stockfish` 19.0.1, "lite single-threaded" build). Both are free software under the GNU General
Public License version 3.

- Stockfish: https://github.com/official-stockfish/Stockfish, copyright the Stockfish developers
- Stockfish.js: https://github.com/nmrugg/stockfish.js, copyright Chess.com, LLC and contributors

The engine files are copied unmodified from the npm package to `public/engine/` by
`scripts/copy-engine.mjs`, together with the licence text, which the running app serves at
`/engine/COPYING.txt`. The corresponding source is available at the two repositories above. If
you redistribute this app you must keep these notices and offer the source under the same terms.

## Chess pieces

The piece images in `public/pieces/` are the "cburnett" set by Colin M.L. Burnett, taken from
https://github.com/lichess-org/lila (`public/piece/cburnett`). They are licensed under the GNU
General Public License version 2 or later, and are used here under version 3.

## Libraries

- chess.js (move generation and validation), BSD 2-Clause, Jeff Hlywa
- React and React DOM, MIT, Meta Platforms, Inc.
- Zustand, MIT
- Express, MIT
- @anthropic-ai/sdk, MIT, Anthropic PBC
- dotenv, BSD 2-Clause
- Vite, Vitest, TypeScript, tsx, concurrently (build and test tools), MIT or Apache-2.0

## Typefaces

- Newsreader, SIL Open Font License 1.1, Production Type
- Inter, SIL Open Font License 1.1, The Inter Project Authors

Both are bundled through the Fontsource packages.

## Method

The conversion from engine score to winning chances uses the logistic curve published by Lichess
(https://lichess.org/page/accuracy). The example game is Morphy against the Duke of Brunswick and
Count Isouard, Paris 1858, which is in the public domain.
