"use client";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { PANELS, panelFromHash, titleId, type PanelId } from "./panels";
import { cssMs } from "@/components/ui/css-time";

type PanelState = {
  /** The panel on screen. */
  current: PanelId;
  /** False on the server and during hydration, true after. Hide or make inert only when this is true. */
  ready: boolean;
  /** Switch panel. Updates the URL hash (so back, reload and links work) and moves focus to the panel's title. */
  go: (id: PanelId) => void;
};

const PanelContext = createContext<PanelState>({ current: "top", ready: false, go: () => {} });

/** Which panel is on screen, and a way to switch. Use it to start or stop work when your panel shows or hides. */
export function usePanel(): PanelState {
  return useContext(PanelContext);
}

// ---- The store: the URL hash is the truth; `last` remembers the panel when the hash names something else. ----
let last: PanelId = "top";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
function read(): PanelId {
  const named = panelFromHash(window.location.hash);
  if (named) last = named;
  return last;
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  window.addEventListener("hashchange", fn);
  window.addEventListener("popstate", fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("hashchange", fn);
    window.removeEventListener("popstate", fn);
  };
}
const noop = () => () => {};

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Owns the current panel. Wrap the rail and the panels in it (app/(site)/layout.tsx does).
 * - The URL hash carries the panel: #launch, #how, #questions; no hash, #top and #coins are home.
 * - Any link on the page whose href is one of those hashes switches panel (a plain <a href="#launch"> is enough).
 * - After a switch, focus moves to the new panel's title; the old panel fades under the new one, which rises in.
 *   Under reduced motion the swap is a short fade.
 * - It also runs the fit guard: a panel whose content is taller than its card gets data-overflow (and scrolls).
 */
export function PanelSwitcher({ children }: { children: ReactNode }) {
  const current = useSyncExternalStore(subscribe, read, () => "top" as PanelId);
  const ready = useSyncExternalStore(noop, () => true, () => false);
  const shown = useRef<PanelId | null>(null);

  const go = useCallback((id: PanelId) => {
    if (id === read()) {
      document.getElementById(titleId(id))?.focus({ preventScroll: true });
      return;
    }
    const { pathname, search } = window.location;
    window.history.pushState(null, "", `${pathname}${search}${id === "top" ? "" : `#${id}`}`);
    last = id;
    emit();
  }, []);

  // Tell the page the app is running (see HEAD_SCRIPT), and catch every in-page link to a panel.
  useEffect(() => {
    document.documentElement.setAttribute("data-app", "");
    document.documentElement.classList.add("js");
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!link) return;
      const href = link.getAttribute("href") ?? "";
      const hash = href.startsWith("/#") ? href.slice(1) : href;
      if (!hash.startsWith("#")) return;
      // The skip link: focus moves to the main content and the URL keeps naming the panel (#main names none, so a
      // reload would land on home).
      if (hash === "#main") {
        const main = document.getElementById("main");
        if (!main) return;
        event.preventDefault();
        main.focus();
        return;
      }
      const id = panelFromHash(hash);
      if (!id) return;
      event.preventDefault();
      go(id);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [go]);

  // Show the new panel before the browser paints; let the old one fade under it; move focus.
  // The first pass after hydration only records where we are: a reload of /#how is not a switch, so nothing
  // animates over the first paint and focus stays where the browser put it.
  useIsoLayoutEffect(() => {
    if (!ready) return;
    const root = document.documentElement;
    const before = shown.current;
    shown.current = current;
    root.setAttribute("data-panel", current);
    if (before === null || before === current) return;
    // A pop-up still open in a panel that is now hidden (back or forward while it is up) would stay modal where no
    // one can see it: the page behind a modal takes no click, tap or Tab, and a phone has no Escape. Close it first;
    // its own close event tells its owner, and focus then goes to the new panel's title below. The one box that
    // refuses to close (the unsaved claim links, ClaimLinks.tsx) brings its own panel back instead. A "?" bubble
    // left open is put away too: it blocks nothing, but it would come back over its panel on the way forward. A
    // browser without popovers has no such bubble, and the selector would throw there, so it is asked first.
    const popovers = "hidePopover" in HTMLElement.prototype;
    for (const p of PANELS) {
      if (p.id === current) continue;
      const hidden = document.getElementById(p.id);
      hidden?.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((dialog) => dialog.close());
      if (popovers) hidden?.querySelectorAll<HTMLElement>(":popover-open").forEach((pop) => pop.hidePopover());
    }
    root.setAttribute("data-switched", "");
    const old = document.getElementById(before);
    let timer = 0;
    if (old && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      old.setAttribute("data-leaving", "");
      const ms = cssMs("--t-panel-out", 200, root);
      timer = window.setTimeout(() => old.removeAttribute("data-leaving"), ms);
    }
    const panel = document.getElementById(current);
    // Every switch after the first paint is the visitor's doing (a tab, a link, back or forward): follow it with focus.
    const focusIt = () => {
      const title = document.getElementById(titleId(current));
      if (title) { if (document.activeElement !== title) title.focus({ preventScroll: true }); return; }
      if (!panel || document.activeElement === panel) return;
      // A panel without a <PanelTitle>: focus the panel itself.
      panel.setAttribute("tabindex", "-1");
      panel.focus({ preventScroll: true });
    };
    focusIt();
    // Back and forward: the browser moves focus to the page after this runs, so ask once more on the next frame.
    const frame = window.requestAnimationFrame(focusIt);
    panel?.querySelector("[data-panel-scroll]")?.scrollTo(0, 0);
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      old?.removeAttribute("data-leaving");
    };
  }, [current, ready]);

  // Fit guard: mark a panel whose content does not fit its card. It then scrolls inside itself; nothing is clipped.
  useEffect(() => {
    const boxes = PANELS.map((p) => document.getElementById(p.id)?.querySelector<HTMLElement>("[data-panel-scroll]")).filter((el): el is HTMLElement => !!el);
    if (!boxes.length || !("ResizeObserver" in window)) return;
    const check = () => {
      for (const box of boxes) {
        if (!box.clientHeight) continue;
        const over = box.scrollHeight > box.clientHeight + 1;
        const panel = box.closest("section");
        if (!panel) continue;
        if (over === panel.hasAttribute("data-overflow")) continue;
        panel.toggleAttribute("data-overflow", over);
        if (over && process.env.NODE_ENV !== "production") console.warn(`[fit guard] #${panel.id} is ${box.scrollHeight - box.clientHeight}px taller than its card at ${window.innerWidth}x${window.innerHeight}; it scrolls inside itself.`);
      }
    };
    const ro = new ResizeObserver(check);
    for (const box of boxes) {
      ro.observe(box);
      if (box.firstElementChild) ro.observe(box.firstElementChild);
    }
    check();
    return () => ro.disconnect();
  }, [current]);

  const value = useMemo(() => ({ current, ready, go }), [current, ready, go]);
  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
}
