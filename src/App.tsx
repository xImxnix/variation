import { useEffect } from "react";
import { useStore } from "./state/store";
import { Stage } from "./components/Stage";
import { MethodDialog, SidePanel } from "./components/Panel";
import { gameTitle } from "./chess/pgn";

export function App() {
  const game = useStore((s) => s.game);
  const playing = useStore((s) => s.playing);
  const speed = useStore((s) => s.speed);
  const currentId = useStore((s) => s.currentId);
  const coach = useStore((s) => s.coach);
  const engineName = useStore((s) => s.engineName);
  const practising = useStore((s) => !!s.practice);

  useEffect(() => {
    void useStore.getState().fetchCoachStatus();
  }, []);

  // Replay: advance one move at a time while playing.
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => useStore.getState().step(1), 1400 / speed);
    return () => clearTimeout(t);
  }, [playing, speed, currentId]);

  // Keyboard navigation. Ignored while typing, in dialogs, and while the board's own keyboard cursor is active.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if (!s.game || s.practice || s.methodOpen || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, dialog") || t.isContentEditable)) return;
      if (e.key === "ArrowLeft") s.step(-1);
      else if (e.key === "ArrowRight") s.step(1);
      else if (e.key === "Home" || e.key === "ArrowUp") s.first();
      else if (e.key === "End" || e.key === "ArrowDown") s.last();
      else if (e.key === "f" || e.key === "F") s.set("flipped", !s.flipped);
      else if (e.key === " " && (!t || t === document.body || t.classList.contains("board"))) s.togglePlay();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className={`app${game ? " has-game" : " no-game"}${practising ? " practising" : ""}`}>
      <a className="skip" href="#main">Skip to the board</a>
      <header className="topbar">
        <span className="wordmark">Variation</span>
        {game ? (
          <span className="topbar-game">
            <span className="topbar-title">{gameTitle(game.headers)}</span>
            {game.result && game.result !== "*" && <span className="num muted">{game.result}</span>}
          </span>
        ) : (
          <span className="topbar-tag">Game review with engine and coach</span>
        )}
        <span className="spacer" />
        <span className="engine-chip" title={coach?.available ? `Coach: ${coach.model}` : (coach?.reason ?? "")}>
          <span className="engine-name">{engineName}</span>
          <span className="muted"> · {coach === null ? "checking coach" : coach.available ? "coach connected" : "built-in notes"}</span>
        </span>
        <button className="btn btn-quiet btn-sm method-btn" onClick={() => useStore.getState().set("methodOpen", true)}>Method</button>
        {game && <button className="btn btn-sm" onClick={() => useStore.getState().newGame()}>New game</button>}
      </header>
      <main id="main" className="workspace">
        <Stage />
        <SidePanel />
      </main>
      <MethodDialog />
    </div>
  );
}
