# Design decisions

Direction comes from the brief: a professional chess study room, not a game site or an AI
dashboard.

- **Colour.** Page `#eceff3`, white surfaces, ink `#17212e`, one accent `#3f6594`. Board
  `#8094ab` and `#eeeadd`. Amber and red appear only on move labels, and always with a symbol
  (`?!`, `?`, `??`) so status never depends on colour.
- **Type.** Newsreader for the wordmark and headings, Inter for everything else, tabular numerals
  for evaluations and move numbers.
- **Layout.** Desktop: the board is the largest object, with a slim evaluation bar on its left,
  controls and graph under it, and one side panel holding the coach note above the move list.
  Under 900 px: board first, one row of controls, a short graph, then Coach / Moves / Overview
  tabs.
- **Pieces.** cburnett set: familiar, legible at small sizes, properly licensed.
- **Motion.** Pieces slide between squares and the evaluation bar eases. Nothing else animates.
  Both are off under `prefers-reduced-motion`.
- **Copy.** Plain statements. The source of every explanation is named (engine, built-in rules, or
  the model), and uncertainty is stated where the engine's choices are close or the search was
  shallow.
- **Left out on purpose.** Gradients, glow, glass panels, mascots, hero sections, accuracy scores,
  "brilliant" badges.

No options were shown to the owner during the build; these are the builder's choices against the
brief and have not yet been accepted or rejected.
