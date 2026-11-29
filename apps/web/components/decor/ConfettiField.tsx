"use client";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import s from "./decor.module.css";

export type ConfettiTone = "green" | "butter" | "peach" | "blush" | "cream" | "mint" | "leaf";
const FILL: Record<ConfettiTone, string> = { green: "var(--green)", butter: "var(--butter)", peach: "var(--peach)", blush: "var(--blush)", cream: "var(--cream)", mint: "var(--mint-soft)", leaf: "var(--leaf)" };
const COUNT = { none: 0, low: 8, mid: 16, high: 28 } as const;

type ConfettiFieldProps = {
  /** How much: none, low (behind a form's edges), mid, high (home). Or an exact number of pieces. */
  density?: keyof typeof COUNT | number;
  /** Changes the arrangement. Same seed, same field, on the server and in the browser. */
  seed?: number;
  /** Which colours to use. Pick ones that show on the panel's field. */
  tones?: readonly ConfettiTone[];
  /** Keep the middle clear: pieces only near the edges (use behind a form or a block of text). */
  edgesOnly?: boolean;
  className?: string;
};

// A tiny seeded generator, so the server and the browser lay out the same field.
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shape(kind: number, fill: string): ReactNode {
  if (kind === 0) return <rect x="2" y="8" width="20" height="9" rx="4.5" fill={fill} />;
  if (kind === 1) return <circle cx="12" cy="12" r="5" fill={fill} />;
  if (kind === 2) return <path d="M2 13c2.500-5 5-5 7.500 0s5 5 7.500 0 4-4 5-2" fill="none" stroke={fill} strokeWidth="3.500" strokeLinecap="round" />;
  return <path d="M12 2.500c.900 4.600 2.900 6.600 7.500 7.500-4.600.900-6.600 2.900-7.500 7.500-.900-4.600-2.900-6.600-7.500-7.500 4.600-.900 6.600-2.900 7.500-7.500z" fill={fill} stroke={fill} strokeWidth="2" strokeLinejoin="round" />;
}

/**
 * A scatter of soft confetti (rounded bricks, dots, squiggles, little stars) drifting slowly. Fills its parent:
 * put it in a panel's `decor`. Paused while off screen or hidden, still under reduced motion, never interactive.
 */
export function ConfettiField({ density = "mid", seed = 1, tones = ["butter", "peach", "blush", "cream"], edgesOnly = false, className }: ConfettiFieldProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(([entry]) => el.toggleAttribute("data-live", entry.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const count = typeof density === "number" ? density : COUNT[density];
  const rnd = mulberry(seed * 7919 + 13);
  const pieces = Array.from({ length: count }, (_, i) => {
    // Spread over a loose grid so pieces never clump, then nudge each one.
    const cols = Math.ceil(Math.sqrt(count * 1.6));
    const rows = Math.ceil(count / cols);
    let x = ((i % cols) + 0.15 + rnd() * 0.7) / cols * 100;
    let y = (Math.floor(i / cols) + 0.15 + rnd() * 0.7) / rows * 100;
    if (edgesOnly) {
      // Push each piece out to the nearest edge band.
      const side = Math.floor(rnd() * 4);
      const band = 2 + rnd() * 11;
      if (side === 0) y = band; else if (side === 1) y = 100 - band; else if (side === 2) x = band * 0.8; else x = 100 - band * 0.8;
    }
    const kind = Math.floor(rnd() * 4);
    const size = 1.1 + rnd() * 1.5;
    const style = {
      "--x": `${x.toFixed(1)}%`, "--y": `${y.toFixed(1)}%`, "--s": `${size.toFixed(2)}rem`, "--r": `${Math.round(rnd() * 360)}deg`,
      "--dx": `${((rnd() - 0.5) * 3).toFixed(2)}rem`, "--dy": `${((rnd() - 0.5) * 3).toFixed(2)}rem`, "--turn": `${Math.round((rnd() - 0.5) * 80)}deg`,
      "--k": (0.7 + rnd() * 0.8).toFixed(2), "--delay": `${(-rnd() * 20).toFixed(1)}s`,
    } as CSSProperties;
    return <span key={i} className={s.piece} style={style}><svg viewBox="0 0 24 24" focusable="false">{shape(kind, FILL[tones[Math.floor(rnd() * tones.length)]])}</svg></span>;
  });
  return <div ref={ref} className={className ? `${s.confetti} ${className}` : s.confetti} aria-hidden="true">{pieces}</div>;
}
