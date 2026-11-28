import type { ReactNode } from "react";
import s from "./Scribble.module.css";

/**
 * A hand-scrawled note with an arrow, pointing at a real part of the interface.
 * The owner asked for the crude look; there are five or fewer of these on the page.
 * `point` says which way the arrow goes from the note.
 */
export function Scribble({ children, point = "down-left", tone = "accent", className = "" }: { children: ReactNode; point?: "down-left" | "down-right" | "up-left" | "up-right"; tone?: "accent" | "ink" | "paper"; className?: string }) {
  return (
    <p className={`${s.scribble} ${className}`} data-point={point} data-tone={tone}>
      <span className={s.note}>{children}</span>
      <svg className={s.arrow} viewBox="0 0 64 52" aria-hidden="true" focusable="false">
        <path d="M58 5C40 4 20 14 10 42" />
        <path d="M5 26l5 17 15-9" />
      </svg>
    </p>
  );
}
