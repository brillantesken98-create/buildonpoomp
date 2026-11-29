import type { CSSProperties, ReactNode } from "react";
import s from "./decor.module.css";

export type DoodleKind = "underline" | "squiggle" | "circle" | "arrow" | "strike" | "spark";

// Each mark is one path with pathLength 1, so one dash can draw it from start to end.
const MARKS: Record<DoodleKind, { box: string; d: string; w: number }> = {
  underline: { box: "0 0 200 16", d: "M4 9C40 4 78 12 118 7 150 3 176 10 196 6", w: 4 },
  squiggle: { box: "0 0 200 16", d: "M4 8c12-8 20 8 32 0s20 8 32 0 20 8 32 0 20 8 32 0 20 8 32 0 20 6 28 1", w: 3.5 },
  circle: { box: "0 0 200 80", d: "M112 8C56 3 10 18 8 42 6 66 58 76 108 74 160 72 194 60 192 38 190 14 136 2 76 12", w: 3.5 },
  arrow: { box: "0 0 120 64", d: "M6 10C44 4 84 16 104 48M82 46 105 50 106 27", w: 4 },
  strike: { box: "0 0 200 16", d: "M3 9C60 5 130 11 197 6M192 12C140 4 70 10 9 4", w: 3.5 },
  spark: { box: "0 0 40 40", d: "M8 30 14 22M20 26 20 14M32 30 26 22", w: 3.5 },
};

type DoodleProps = {
  kind: DoodleKind;
  /** Its place in a stagger of marks: each waits 100ms more. */
  i?: number;
  /** Stretch to the box you give it instead of keeping its proportions (an underline under words of any width). */
  stretch?: boolean;
  /** Mirror it (an arrow that points the other way). */
  flip?: boolean;
  className?: string;
  style?: CSSProperties;
};

/**
 * A hand-drawn mark in the darker green (var(--doodle), which follows the field). It draws itself each time its
 * panel or dialog is shown; it is simply there under reduced motion. Decorative. Size it with CSS width.
 */
export function Doodle({ kind, i = 0, stretch = false, flip = false, className, style }: DoodleProps) {
  const m = MARKS[kind];
  return (
    <svg className={className ? `${s.doodle} ${className}` : s.doodle} viewBox={m.box} preserveAspectRatio={stretch ? "none" : undefined} aria-hidden="true" focusable="false" style={{ "--i": i, ...(flip ? { transform: "scaleX(-1)" } : null), ...style } as CSSProperties}>
      <path d={m.d} pathLength={1} strokeWidth={m.w} />
    </svg>
  );
}

/** Words with a mark under them (underline, squiggle), around them (circle) or through them (strike). */
export function Doodled({ kind = "underline", i = 0, children, className }: { kind?: "underline" | "squiggle" | "circle" | "strike"; i?: number; children: ReactNode; className?: string }) {
  return (
    <span className={className ? `${s.doodled} ${className}` : s.doodled} data-kind={kind}>
      {children}
      <Doodle kind={kind} i={i} stretch />
    </span>
  );
}
