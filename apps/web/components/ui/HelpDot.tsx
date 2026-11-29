"use client";
import { useId, useRef, type ReactNode } from "react";
import s from "./ui.module.css";

/**
 * The small round "?" beside a term or a figure. It opens a native popover with a short explanation:
 * drawn as poomp's speech bubble. Escape and a click outside close it and focus returns to the "?", all by the browser. Works without scripts
 * (the explanation is then simply shown). `label` names what it explains: the button reads "About <label>".
 * It may sit inside a sentence or a label, so its content must be phrasing content: text, <strong>, <br />, never <p>.
 */
export function HelpDot({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);

  // The bubble never sits on the thing it explains. That thing is the nearest [data-help-scope] (a Field marks itself)
  // or, failing that, the block the "?" sits in (a sentence, a heading, a switch row). The bubble goes above it, or
  // below when there is no room above, kept inside the screen, with its tail pointing back at the "?".
  const place = (event: React.ToggleEvent<HTMLSpanElement>) => {
    const el = pop.current;
    const from = button.current;
    if (!el || !from || event.newState !== "open") return;
    const b = from.getBoundingClientRect();
    const scope = (from.closest("[data-help-scope]") ?? from.parentElement ?? from).getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 12;
    const edge = 12;
    const mid = b.left + b.width / 2;
    const left = Math.min(Math.max(mid - w / 2, edge), window.innerWidth - w - edge);
    const roomAbove = scope.top - gap - h >= edge;
    const roomBelow = scope.bottom + gap + h <= window.innerHeight - edge;
    // Last resort (a very short screen): hang it from the "?" itself, wherever more of it fits.
    const above = roomAbove || (!roomBelow && b.top > window.innerHeight - b.bottom);
    const top = roomAbove ? scope.top - gap - h : roomBelow ? scope.bottom + gap : above ? Math.max(edge, b.top - gap - h) : Math.min(b.bottom + gap, window.innerHeight - h - edge);
    el.style.setProperty("--pop-left", `${Math.round(left)}px`);
    el.style.setProperty("--pop-top", `${Math.round(top)}px`);
    el.style.setProperty("--pop-tail", `${Math.round(Math.min(Math.max(mid - left, 28), w - 28))}px`);
    el.style.setProperty("--pop-origin", `${Math.round(mid - left)}px ${above ? "100%" : "0%"}`);
    el.dataset.side = above ? "above" : "below";
  };

  return (
    <>
      {/* A press with the pointer does not take focus from the field being typed in; the keyboard reaches it as usual. */}
      <button ref={button} type="button" className={s.helpDot} data-help="" popoverTarget={id} aria-label={`About ${label}`} onMouseDown={(e) => e.preventDefault()}>
        <span aria-hidden="true">?</span>
      </button>
      <span ref={pop} id={id} popover="auto" className={s.pop} role="note" aria-label={`About ${label}`} onBeforeToggle={place} onToggle={place}>
        {children}
      </span>
    </>
  );
}
