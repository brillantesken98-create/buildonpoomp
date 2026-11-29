"use client";
import { useEffect, type RefObject } from "react";

/** Points a <Poomp pose="looking"> at a screen coordinate by setting --look-x and --look-y (each -1 to 1) on it. */
export function pointPoompAt(el: HTMLElement | SVGElement, clientX: number, clientY: number) {
  const box = el.getBoundingClientRect();
  const dx = clientX - (box.left + box.width / 2);
  const dy = clientY - (box.top + box.height / 2);
  const far = Math.max(box.width, 1) * 1.5; // a target this far away turns the eyes all the way
  const len = Math.hypot(dx, dy) || 1;
  const pull = Math.min(len / far, 1);
  el.style.setProperty("--look-x", ((dx / len) * pull).toFixed(3));
  el.style.setProperty("--look-y", ((dy / len) * pull).toFixed(3));
}

/** Points poomp at the middle of another element (the field being typed in, a card being hovered). */
export function pointPoompAtElement(el: HTMLElement | SVGElement, target: Element) {
  const box = target.getBoundingClientRect();
  pointPoompAt(el, box.left + box.width / 2, box.top + box.height / 2);
}

/** Looks straight ahead again. */
export function restPoomp(el: HTMLElement | SVGElement) {
  el.style.removeProperty("--look-x");
  el.style.removeProperty("--look-y");
}

/**
 * Poomp's eyes follow the pointer. Fine pointers only, never under reduced motion, one read per frame,
 * and nothing runs while poomp is not displayed (a hidden panel).
 */
export function usePoompFollow(ref: RefObject<HTMLElement | SVGElement | null>, enabled = true) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    const move = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (el.getClientRects().length) pointPoompAt(el, x, y);
      });
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => {
      window.removeEventListener("pointermove", move);
      if (frame) cancelAnimationFrame(frame);
      restPoomp(el);
    };
  }, [ref, enabled]);
}
