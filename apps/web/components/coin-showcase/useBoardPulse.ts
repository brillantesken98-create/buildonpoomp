"use client";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";
import { usePanel } from "@/components/shell/PanelSwitcher";
import { freshenBoard } from "./actions";

const SETTLE_MS = 1500;   // after the page has started, ask once
const QUIET_MS = 8000;    // never ask twice within this
const EVERY_MS = 20_000;  // while home is on screen

/**
 * Keeps the coin grid true without a reload. The board is a cached read, so on its own it can be the board from
 * before the newest launch. This asks the server again: once after the page starts, each time the visitor comes
 * back to home (from the launch panel, from another tab) and every 20 seconds while home is on screen.
 * Each ask first drops the server's cached board (the server throttles that to once in 5 seconds for everyone
 * together); when it was throttled, the page is re-read and the ask repeated once the server allows.
 * Nothing runs while a dialog is open or the tab is hidden. With `repeat` false (the page was built with no
 * database) it asks only once per showing of home, in case a database has been connected since.
 */
export function useBoardPulse(enabled: boolean, repeat = true) {
  const router = useRouter();
  const { current } = usePanel();
  const lastAt = useRef(0);
  const home = current === "top";

  useEffect(() => {
    if (!enabled || !home) return;
    let live = true;
    let again = 0;
    const ask = (retry = false) => {
      if (!live || document.hidden || document.querySelector("dialog[open]")) return;
      const now = performance.now();
      if (!retry && lastAt.current && now - lastAt.current < QUIET_MS) return;
      lastAt.current = now;
      startTransition(async () => {
        // A dropped cache makes the router re-read the page by itself. When the server had dropped it a moment
        // ago for someone else, what it holds may still be from before: re-read now, and ask once more when it allows.
        const wait = await freshenBoard().catch(() => -1);
        if (!live || wait === 0) return;
        router.refresh();
        if (wait > 0 && !retry) again = window.setTimeout(() => ask(true), wait + 250);
      });
    };
    // Runs on the first paint and again each time home is shown.
    const first = window.setTimeout(() => ask(), SETTLE_MS);
    const every = repeat ? window.setInterval(() => ask(), EVERY_MS) : 0;
    const onShow = () => { if (repeat && !document.hidden) ask(); };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      live = false;
      window.clearTimeout(first);
      window.clearTimeout(again);
      window.clearInterval(every);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [enabled, repeat, home, router]);
}
