import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pause, Play, RotateCcw, Undo2, Volume2, VolumeX } from "lucide-react";
import type { GameHandle, HudSnapshot } from "./engine";

const EMPTY: HudSnapshot = {
  phase: "title",
  ready: false,
  time: "0:00.000",
  best: "–:––.–––",
  last: "–:––.–––",
  speed: 0,
  lap: 1,
  cpActive: 0,
  cpTotal: 4,
  wrongWay: false,
  drift: 0,
  boost: false,
  banner: "",
  muted: false,
};

export function Home() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const apiRef = useRef<GameHandle | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(EMPTY);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let handle: GameHandle | null = null;
    let cancel = false;
    void import("./engine").then((mod) => {
      if (cancel || !canvasRef.current) return;
      handle = mod.mount(canvasRef.current, { onHud: setHud });
      apiRef.current = handle;
    });
    return () => {
      cancel = true;
      handle?.destroy();
      apiRef.current = null;
    };
  }, []);

  function hold(code: string, down: boolean) {
    apiRef.current?.hold(code, down);
  }

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-bg text-ink select-none">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full touch-none" />
      <div className="pointer-events-none absolute inset-0 flex flex-col">
        {hud.phase !== "title" ? <RaceHud hud={hud} /> : null}
        {hud.phase === "title" ? (
          <Title ready={hud.ready} best={hud.best} onStart={() => apiRef.current?.start()} />
        ) : null}
        {hud.phase === "paused" ? (
          <div className="pointer-events-auto absolute inset-0 flex items-center justify-center bg-ink/35">
            <div className="flex flex-col items-start gap-4 bg-paper px-8 py-6">
              <p className="font-mono text-xs tracking-widest text-muted">PAUSED</p>
              <button
                type="button"
                className="inline-flex items-center gap-2 bg-ink px-5 py-3 text-paper"
                onClick={() => apiRef.current?.togglePause()}
              >
                <Play className="size-4" />
                Resume
              </button>
            </div>
          </div>
        ) : null}
        {hud.phase === "race" ? (
          <div className="pointer-events-auto mt-auto flex items-end justify-between gap-3 p-4 md:hidden">
            <div className="flex gap-2">
              <Hold label="L" onHold={(d) => hold("KeyA", d)} />
              <Hold label="R" onHold={(d) => hold("KeyD", d)} />
            </div>
            <div className="flex gap-2">
              <Hold label="BRK" onHold={(d) => hold("KeyS", d)} />
              <Hold label="GAS" accent onHold={(d) => hold("KeyW", d)} />
            </div>
          </div>
        ) : null}
      </div>
      {hud.phase !== "title" ? (
        <div className="pointer-events-auto absolute top-4 right-4 flex gap-2">
          <IconButton label={hud.muted ? "Unmute" : "Mute"} onClick={() => apiRef.current?.toggleMute()}>
            {hud.muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
          </IconButton>
          <IconButton label="Respawn" onClick={() => apiRef.current?.respawn()}>
            <Undo2 className="size-4" />
          </IconButton>
          <IconButton label="Restart lap" onClick={() => apiRef.current?.resetRun()}>
            <RotateCcw className="size-4" />
          </IconButton>
          <IconButton label="Pause" onClick={() => apiRef.current?.togglePause()}>
            <Pause className="size-4" />
          </IconButton>
        </div>
      ) : null}
    </main>
  );
}

function Title({ ready, best, onStart }: { ready: boolean; best: string; onStart: () => void }) {
  return (
    <div className="pointer-events-auto m-auto w-[min(92vw,26rem)] bg-paper px-6 py-7 shadow-none">
      <p className="font-mono text-xs tracking-widest text-car">LOW-POLY TIME TRIAL</p>
      <h1 className="mt-2 text-6xl leading-none font-bold tracking-tight">Facet</h1>
      <p className="mt-3 max-w-sm text-base leading-snug text-muted">
        A short elevated circuit. Keep the nose pointed, drift the tight bends, and beat your ghost.
      </p>
      <button
        type="button"
        disabled={!ready}
        onClick={onStart}
        className="mt-6 inline-flex min-h-11 items-center bg-car px-6 py-3 font-medium text-paper disabled:opacity-60"
      >
        {ready ? "Start" : "Loading"}
      </button>
      <dl className="mt-6 grid grid-cols-2 gap-3 font-mono text-xs text-muted">
        <div>
          <dt>Best</dt>
          <dd className="text-sm text-ink">{best}</dd>
        </div>
        <div>
          <dt>Drive</dt>
          <dd className="text-sm text-ink">W A S D</dd>
        </div>
        <div>
          <dt>Drift</dt>
          <dd className="text-sm text-ink">Space</dd>
        </div>
        <div>
          <dt>Respawn</dt>
          <dd className="text-sm text-ink">R</dd>
        </div>
      </dl>
    </div>
  );
}

function RaceHud({ hud }: { hud: HudSnapshot }) {
  return (
    <div className="flex flex-col items-center px-4 pt-5">
      <p className="font-mono text-4xl font-medium tracking-tight text-ink md:text-5xl">{hud.time}</p>
      <div className="mt-2 flex gap-1">
        {Array.from({ length: hud.cpTotal }, (_, i) => (
          <span
            key={i}
            className={
              "h-1.5 w-6 " +
              (i < hud.cpActive ? "bg-ink" : i === hud.cpActive ? "bg-car" : "bg-paper")
            }
          />
        ))}
      </div>
      <p className="mt-2 font-mono text-xs tracking-widest text-ink">LAP {hud.lap}</p>
      {hud.banner ? (
        <p className="mt-3 bg-ink px-3 py-1 font-mono text-sm tracking-widest text-paper">{hud.banner}</p>
      ) : null}
      {hud.wrongWay ? (
        <p className="mt-3 bg-car px-3 py-1 font-mono text-sm tracking-widest text-paper">WRONG WAY</p>
      ) : null}
      <div className="mt-3 flex items-center gap-2">
        <div className="h-1.5 w-24 bg-paper">
          <div className="h-full bg-car" style={{ width: `${Math.round(hud.drift * 100)}%` }} />
        </div>
        <span className="font-mono text-xs text-ink">{hud.boost ? "BOOST" : "DRIFT"}</span>
      </div>
      <div className="pointer-events-none absolute bottom-4 left-4 hidden flex-col md:flex">
        <p className="font-mono text-3xl text-ink">{hud.speed}</p>
        <p className="font-mono text-xs tracking-widest text-ink">KM/H</p>
      </div>
      <div className="pointer-events-none absolute right-4 bottom-4 hidden text-right md:block">
        <p className="font-mono text-xs text-ink">BEST {hud.best}</p>
        <p className="font-mono text-xs text-muted">LAST {hud.last}</p>
      </div>
      <div className="mt-2 flex gap-4 font-mono text-xs text-ink md:hidden">
        <span>{hud.speed} KM/H</span>
        <span>BEST {hud.best}</span>
      </div>
    </div>
  );
}

function Hold({
  label,
  accent,
  onHold,
}: {
  label: string;
  accent?: boolean;
  onHold: (down: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={
        "min-h-14 min-w-14 px-3 font-mono text-sm " +
        (accent ? "bg-car text-paper" : "bg-paper text-ink")
      }
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        onHold(true);
      }}
      onPointerUp={() => onHold(false)}
      onPointerCancel={() => onHold(false)}
    >
      {label}
    </button>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="inline-flex min-h-11 min-w-11 items-center justify-center bg-paper text-ink"
    >
      {children}
    </button>
  );
}
