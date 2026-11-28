"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./CopyButton.module.css";

type State = "idle" | "copied" | "failed";
const WORDS: Record<State, string> = { idle: "Copy", copied: "Copied", failed: "Copy failed" };
const ICONS: Record<State, string> = {
  idle: "M6 6V3.5h6.5V10H10M3.5 6H10v6.5H3.5z",
  copied: "M3 8.5l3.2 3.2L13 4.8",
  failed: "M4 4l8 8M12 4l-8 8",
};
const STATES: State[] = ["idle", "copied", "failed"];

/** Copies a value (the mint address) and says so, to the eye and to a screen reader. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<State>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  // All three icons and words stay in the DOM, stacked in one cell each; the state picks which pair shows.
  return (
    <>
      <button type="button" className={styles.copy} onClick={copy} aria-label={label} data-state={state}>
        <span className={styles.icons} aria-hidden="true">
          {STATES.map((k) => (
            <svg key={k} className={styles.icon} data-on={k === state ? "" : undefined} viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square"><path d={ICONS[k]} /></svg>
          ))}
        </span>
        <span className={styles.words} aria-hidden="true">
          {STATES.map((k) => <span key={k} className={styles.word} data-on={k === state ? "" : undefined}>{WORDS[k]}</span>)}
        </span>
      </button>
      <span className="sr-only" role="status">{state === "copied" ? "Copied to the clipboard." : state === "failed" ? "Could not copy. Select the address and copy it by hand." : ""}</span>
    </>
  );
}
