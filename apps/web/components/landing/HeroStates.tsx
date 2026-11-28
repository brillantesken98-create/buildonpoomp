"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import s from "./Hero.module.css";

export type HeroState = { id: string; label: string; node: ReactNode };

/**
 * The signature move: three states of one coin, crossfading slowly. The first state is in the server's HTML, fully
 * visible. The loop only runs with motion allowed, while the fragment is on screen and the tab is in front, and it
 * stops for good once the visitor picks a state or presses pause. Under reduced motion only the first state shows.
 */
export function HeroStates({ states }: { states: HeroState[] }) {
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  // "auto" uses the slow crossfade; "hand" is a visitor's own pick and uses the short fade.
  const [by, setBy] = useState<"auto" | "hand">("auto");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el || paused) return;
    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    // Hold and fade are tokens (--t-hold, --t-crossfade); a built stylesheet may print them in seconds or milliseconds.
    const ms = (name: string, fallback: number) => {
      const raw = getComputedStyle(el).getPropertyValue(name).trim();
      const n = parseFloat(raw);
      return Number.isFinite(n) ? n * (raw.endsWith("ms") ? 1 : 1000) : fallback;
    };
    const every = Math.max(4000, ms("--t-hold", 5600) + ms("--t-crossfade", 1600));
    let onScreen = false;
    let timer: number | undefined;
    const stop = () => { window.clearInterval(timer); timer = undefined; };
    const sync = () => {
      const run = motion.matches && onScreen && !document.hidden;
      if (run && timer === undefined) timer = window.setInterval(() => { setBy("auto"); setAt((n) => (n + 1) % states.length); }, every);
      if (!run) stop();
    };
    const io = new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; sync(); }, { threshold: 0.4 });
    io.observe(el);
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    return () => { stop(); io.disconnect(); document.removeEventListener("visibilitychange", sync); motion.removeEventListener("change", sync); };
  }, [paused, states.length]);

  const pick = (n: number) => { setBy("hand"); setPaused(true); setAt(n); };

  return (
    <div ref={root} className={s.show} data-hero-states>
      <div className={s.states} data-by={by}>
        {states.map((state, n) => (
          <div key={state.id} className={s.state} data-state={state.id} data-active={n === at ? "true" : "false"} aria-hidden={n === at ? undefined : true} inert={n !== at}>
            {state.node}
          </div>
        ))}
      </div>
      <div className={s.controls} role="group" aria-label="States of the example coin">
        {states.map((state, n) => (
          <button key={state.id} type="button" className={s.dot} aria-pressed={n === at} onClick={() => pick(n)}>{state.label}</button>
        ))}
        <button type="button" className={s.toggle} aria-pressed={paused} onClick={() => setPaused((p) => !p)}>
          {paused ? "play" : "pause"}<span className="sr-only"> the changing example</span>
        </button>
      </div>
    </div>
  );
}
