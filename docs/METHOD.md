# Method

Every number and claim in the app comes from the rules below. The constants live in
`src/engine/classify.ts`, `src/engine/analysis.ts` and `src/coach/checkpoints.ts`.

## Evaluations

- Engine: Stockfish 19, lite network, one thread, in a Web Worker.
- Scores are always from White's point of view. `+1.00` is roughly a pawn for White.
- Forced mates are shown as `#N` (`#−N` when Black mates) and are never converted to pawns.
- The hash table is cleared before each search, so a position gets the same result whatever was
  searched before it.

| Setting | Quick pass | Deeper pass | Time cap per position |
|---|---|---|---|
| Quick | depth 8 | depth 12 | 1.5 s |
| Standard | depth 10 | depth 16 | 4 s |
| Deep | depth 10 | depth 20 | 12 s |

The deeper pass asks for the two best moves in each position and visits the largest swings first.
The depth reached is shown in the status line and beside each note.

## Winning chances

A score in centipawns is converted with the Lichess curve:

```
white win % = 50 + 50 × (2 / (1 + e^(−0.00368208 × cp)) − 1)
```

A mate score counts as 100 or 0. These are a way to compare evaluations, not predictions of a
result.

## Move labels

The loss for a move is the mover's winning chances before the move minus after it, never below
zero.

| Label | Rule |
|---|---|
| Best | The engine's first choice, or equal to it |
| Good | Loss under 5 points |
| Inaccuracy `?!` | Loss of 5 to under 10 |
| Mistake `?` | Loss of 10 to under 20 |
| Blunder `??` | Loss of 20 or more |
| Forced | Only one legal move; not counted |

A `!` appears only where the engine's second choice was at least 20 points worse than the move
played, or where a forced mate was found and delivered. There is no "brilliant" label and no
accuracy percentage, because neither can be defended from engine output alone.

When the top two moves are within 3 points the app says they are close. Verdicts from searches
shallower than depth 12 are marked provisional.

## Checkpoints

A move becomes a checkpoint only if one of these holds for the side being reviewed:

- A mistake or blunder made while the mover still had under 85% winning chances (at most eight,
  largest first).
- The decisive turning point: the loser's last mistake from a position with at least 40% winning
  chances, after which they never got back to 40%.
- A defence: the move played was the only one that held, by the 20-point rule above.
- An opportunity taken: the best move, clearly the only good one, right after an opponent's error.
- The start of a forced mate that was carried through.
- The move that brought the game into an endgame (each side down to 13 points of pieces or
  fewer) with at least six half-moves still to play.

If nothing qualifies, no checkpoints are shown and the overview says so.

## What the notes may claim

`src/coach/facts.ts` builds a list of facts for each move by replaying the engine's lines with
chess.js: the material balance at the end of each line, whether the reply is a capture or a
check, pieces attacked by one move, forced mates and their length, and how many of the next moves
are checks. Note text is assembled from templates that only use those facts. Where no concrete
tactic is found the note says the engine's preference is positional and shows the line.

Moves in a note are links only when they appear in a verified line, so every link leads to a
legal position.

## Language model

If a provider is configured, the follow-up questions are answered by the model. The server sends
only the facts above for that one move, with instructions to explain them and not to add
evaluations, lines, mates or tactics. Answers are labelled with the model's name. Without a
provider the same questions are answered from the templates and labelled as built-in.
