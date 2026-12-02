import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { parseGame, splitGames, type ImportResult } from "../src/chess/pgn";
import { EXAMPLE_PGN } from "../src/chess/examples";

const one = (text: string): ImportResult => parseGame(splitGames(text)[0] ?? { index: 0, headers: {}, movetext: "", line: 1 });
const ok = (text: string) => {
  const r = one(text);
  if (!r.ok) throw new Error(`expected a valid game: ${r.error.title} — ${r.error.detail}`);
  return r.game;
};
const bad = (text: string) => {
  const r = one(text);
  if (r.ok) throw new Error("expected an import error");
  return r.error;
};

describe("valid input", () => {
  it("imports the example PGN and ends in checkmate", () => {
    const g = ok(EXAMPLE_PGN);
    expect(g.moves).toHaveLength(33);
    expect(g.moves.at(-1)!.san).toBe("Rd8#");
    expect(g.ending).toBe("checkmate");
    expect(g.result).toBe("1-0");
    expect(g.headers.White).toBe("Paul Morphy");
    // every stored position chains: the position after move i is the position before move i+1
    g.moves.slice(1).forEach((m, i) => expect(m.fenBefore).toBe(g.moves[i].fenAfter));
  });

  it("imports a bare numbered move list", () => {
    const g = ok("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6");
    expect(g.moves.map((m) => m.san)).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"]);
    expect(g.ending).toBe("unfinished");
    expect(g.result).toBeNull();
  });

  it("accepts moves without numbers, glued numbers and coordinate (UCI) moves", () => {
    expect(ok("e4 e5 Nf3 Nc6").moves).toHaveLength(4);
    expect(ok("1.e4 e5 2.Nf3 Nc6").moves).toHaveLength(4);
    expect(ok("e2e4 e7e5 g1f3").moves.map((m) => m.san)).toEqual(["e4", "e5", "Nf3"]);
  });

  it("keeps comments, NAGs, annotations and clock tags out of the move sequence", () => {
    const g = ok(`[Event "x"]\n\n1. e4! {best by test [%clk 0:05:00]} e5?! $6 2. Nf3 ; a line comment\n2... Nc6 3. Bb5 a6 *`);
    expect(g.moves.map((m) => m.san)).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"]);
    expect(g.result).toBe("*");
  });

  it("sets side variations aside and says so", () => {
    const g = ok("1. e4 e5 (1... c5 2. Nf3 (2. c3)) 2. Nf3 Nc6");
    expect(g.moves.map((m) => m.san)).toEqual(["e4", "e5", "Nf3", "Nc6"]);
    expect(g.notes.join(" ")).toMatch(/1 side variation/);
  });

  it("normalises zero-castling and figurine notation without changing the moves", () => {
    const g = ok("1. e4 e5 2. ♘f3 ♞c6 3. ♗c4 ♝c5 4. 0-0 ♞f6");
    expect(g.moves[6].san).toBe("O-O");
    expect(g.moves[2].san).toBe("Nf3");
  });
});

describe("special moves", () => {
  it("castles on both wings", () => {
    const g = ok("1. d4 d5 2. Nc3 Nc6 3. Bf4 Bf5 4. Qd2 Qd7 5. O-O-O e6 6. e3 Nf6 7. Nf3 Be7 8. Be2 O-O");
    const long = g.moves[8], short = g.moves[15];
    expect(long.san).toBe("O-O-O");
    expect(new Chess(long.fenAfter).get("c1")).toMatchObject({ type: "k", color: "w" });
    expect(new Chess(long.fenAfter).get("d1")).toMatchObject({ type: "r", color: "w" });
    expect(short.san).toBe("O-O");
    expect(new Chess(short.fenAfter).get("g8")).toMatchObject({ type: "k", color: "b" });
  });

  it("captures en passant and removes the captured pawn", () => {
    const g = ok("1. e4 a6 2. e5 d5 3. exd6 e.p.");
    const ep = g.moves[4];
    expect(ep.san).toBe("exd6");
    expect(ep.flags).toContain("e");
    const after = new Chess(ep.fenAfter);
    expect(after.get("d5")).toBeFalsy();
    expect(after.get("d6")).toMatchObject({ type: "p", color: "w" });
  });

  it("rejects en passant one move too late", () => {
    const e = bad("1. e4 a6 2. e5 d5 3. h3 h6 4. exd6");
    expect(e.moveNumber).toBe(4);
    expect(e.side).toBe("White");
    expect(e.token).toBe("exd6");
  });

  it("promotes, including under-promotion with capture", () => {
    const g = ok(`[SetUp "1"]\n[FEN "1n5k/P7/8/8/8/8/7p/K7 w - - 0 1"]\n\n1. axb8=N h1=Q+`);
    expect(g.moves[0].promotion).toBe("n");
    expect(new Chess(g.moves[0].fenAfter).get("b8")).toMatchObject({ type: "n", color: "w" });
    expect(g.moves[1].san).toBe("h1=Q+");
  });

  it("asks for the promotion piece when it is missing", () => {
    const e = bad(`[FEN "7k/P7/8/8/8/8/8/K7 w - - 0 1"]\n\n1. a8`);
    expect(e.detail).toMatch(/promotion/);
    expect(e.fix).toMatch(/a8=Q/);
  });

  it("recognises stalemate on the board", () => {
    const g = ok(`[FEN "7k/5Q2/8/8/8/8/8/K7 w - - 0 1"]\n\n1. Qf8+ Kh7 2. Qf6 Kg8 3. Kb1 Kh7 4. Qf7+ Kh8 5. Qg6`);
    expect(g.ending).toBe("stalemate");
  });
});

describe("custom starting positions", () => {
  it("starts from the FEN header and numbers moves from it", () => {
    const g = ok(`[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 b - - 0 23"]\n\n23... Kd7 24. e4 Kd6`);
    expect(g.customStart).toBe(true);
    expect(g.moves[0]).toMatchObject({ san: "Kd7", color: "b", moveNumber: 23 });
    expect(g.moves[1]).toMatchObject({ san: "e4", color: "w", moveNumber: 24 });
  });

  it("rejects an invalid FEN with an explanation", () => {
    const e = bad(`[FEN "4k3/8/8/8/8/8/4P3/9 w - - 0 1"]\n\n1. e4`);
    expect(e.kind).toBe("fen");
    expect(e.fix).toMatch(/FEN/);
  });

  it("refuses variants instead of applying standard rules", () => {
    expect(bad(`[Variant "Crazyhouse"]\n\n1. e4 e5`).kind).toBe("variant");
  });
});

describe("invalid input is reported, never repaired", () => {
  it("points at the first illegal move with move number, side and last good move", () => {
    const e = bad("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxc7 Nf6");
    expect(e).toMatchObject({ kind: "illegal", moveNumber: 4, side: "White", token: "Bxc7", validMoves: 6, lastGood: "3...a6" });
    expect(e.title).toMatch(/Move 4, White/);
    expect(e.lastFen).toBe(ok("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6").moves.at(-1)!.fenAfter);
  });

  it("explains an ambiguous move and offers the two spellings", () => {
    const e = bad("1. Nf3 d5 2. d3 e6 3. Nd2");
    expect(e.kind).toBe("ambiguous");
    expect(e.fix).toMatch(/Nbd2/);
    expect(e.fix).toMatch(/Nfd2/);
  });

  it("detects a skipped move from the numbering", () => {
    const e = bad("1. e4 e5 2. Nf3 3. Bb5");
    expect(e.kind).toBe("numbering");
    expect(e.detail).toMatch(/2\.\.\./);
  });

  it("notices a move that only the other side could play", () => {
    const e = bad("1. e4 Nf3");
    expect(e.detail).toMatch(/only playable by White/);
  });

  it("explains illegal castling", () => {
    const e = bad("1. e4 e5 2. O-O");
    expect(e.detail).toMatch(/cannot castle kingside/);
  });

  it("lists the legal replies when the side to move is in check", () => {
    const e = bad("1. e4 e5 2. Qh5 Nc6 3. Qxf7+ a6");
    expect(e.detail).toMatch(/in check/);
    expect(e.detail).toMatch(/Kxf7/);
  });

  it("rejects moves after checkmate", () => {
    const e = bad("1. f3 e5 2. g4 Qh4# 3. a3");
    expect(e.kind).toBe("after-end");
  });

  it("rejects text that is not chess notation, unclosed comments and empty input", () => {
    expect(bad("1. e4 hello").kind).toBe("syntax");
    expect(bad("1. e4 {oops e5 2. Nf3").kind).toBe("syntax");
    expect(bad("").kind).toBe("empty");
    expect(bad(`[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]`).kind).toBe("empty");
  });
});

describe("files with several games", () => {
  it("splits games on header blocks and parses each independently", () => {
    const text = `[Event "A"]\n[White "Ann"]\n[Black "Bo"]\n\n1. e4 e5 1-0\n\n[Event "B"]\n[White "Cy"]\n[Black "Di"]\n\n1. d4 d5 2. c4 0-1\n\n[Event "C"]\n\n1. Nf3 *`;
    const games = splitGames(text);
    expect(games).toHaveLength(3);
    expect(games[1].headers.White).toBe("Cy");
    const second = parseGame(games[1]);
    expect(second.ok && second.game.moves.map((m) => m.san)).toEqual(["d4", "d5", "c4"]);
  });
});
