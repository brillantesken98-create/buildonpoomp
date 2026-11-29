"use client";
import { useEffect, useRef, useState } from "react";
import { CheckIcon, CloseIcon, CopyIcon } from "@/components/ui/icons";
import s from "./dialog.module.css";

type State = "idle" | "copied" | "failed";
const WORDS: Record<State, string> = { idle: "Copy", copied: "Copied", failed: "Copy failed" };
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

  // Every state's icon and word stays in the DOM, stacked in one cell (as wide as the widest word, so the row
  // never shifts); the state picks which pair shows.
  return (
    <>
      <button type="button" className={s.copy} onClick={copy} aria-label={label} data-state={state}>
        <span className={s.copyIcons} aria-hidden="true">
          <CopyIcon className={s.copyIcon} data-on={state === "idle" ? "" : undefined} />
          <CheckIcon className={s.copyIcon} data-on={state === "copied" ? "" : undefined} />
          <CloseIcon className={s.copyIcon} data-on={state === "failed" ? "" : undefined} />
        </span>
        <span className={s.copyWords} aria-hidden="true">
          {STATES.map((k) => <span key={k} className={s.copyWord} data-on={k === state ? "" : undefined}>{WORDS[k]}</span>)}
        </span>
      </button>
      <span className="sr-only" role="status">{state === "copied" ? "Copied to the clipboard." : state === "failed" ? "Could not copy. Select the address and copy it by hand." : ""}</span>
    </>
  );
}
