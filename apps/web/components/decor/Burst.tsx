"use client";
import { useEffect, useState, type CSSProperties } from "react";
import s from "./decor.module.css";
import { cssMs } from "@/components/ui/css-time";

const TONES = ["var(--green)", "var(--butter)", "var(--peach)", "var(--blush)", "var(--cream)"];

/**
 * A small burst of confetti bricks, once, each time `fire` changes to a new number above zero (a step completed).
 * Place it inside a positioned element; it bursts from its own spot. Nothing at all under reduced motion.
 */
export function Burst({ fire, count = 12, className }: { fire: number; count?: number; className?: string }) {
  const [live, setLive] = useState(0);
  useEffect(() => {
    if (!fire) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = window.setTimeout(() => setLive(fire), 0);
    const ms = cssMs("--t-burst", 480);
    const stop = window.setTimeout(() => setLive(0), ms + 80);
    return () => { window.clearTimeout(start); window.clearTimeout(stop); };
  }, [fire]);
  if (!live) return null;
  return (
    <span key={live} className={className ? `${s.burst} ${className}` : s.burst} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => {
        const turn = (i / count) * Math.PI * 2 + (i % 2 ? 0.3 : -0.2);
        const reach = 3.2 + (i % 3) * 1.3;
        const style = { "--dx": `${(Math.cos(turn) * reach).toFixed(2)}rem`, "--dy": `${(Math.sin(turn) * reach - 1.5).toFixed(2)}rem`, "--spin": `${(i % 2 ? 1 : -1) * (120 + i * 22)}deg`, background: TONES[i % TONES.length] } as CSSProperties;
        return <span key={i} className={s.burstBit} data-kind={i % 3 === 0 ? "dot" : "brick"} style={style} />;
      })}
    </span>
  );
}
