"use client";
import { useEffect, useRef, useState } from "react";
import { UNKNOWN, parseFirstBlockFee, type FirstBlockFee, type FirstBlockView } from "@/lib/block0";

const TYPING_MS = 350;
const GIVE_UP_MS = 6_000;
/** pump.fun can change the rate at any time, so a reading on screen is asked for again this often. */
export const REFRESH_MS = 20_000;

/**
 * pump.fun's first-block fee rate, asked of this site's own route (never of an RPC) while `active` is true:
 *   when the dev buy step opens, and again whenever `moment` changes (the review step opens, the review dialog opens);
 *   a moment after the typing stops, when the dev buy amount (`lamports`, or null) changes;
 *   every REFRESH_MS while the page is in view, and when the visitor comes back to the window.
 * The last answer stays on screen while a newer one is on its way, and is dropped when the step is left, so an old
 * rate is never shown as the current one. A failed or odd answer is "unknown", never a remembered or guessed rate.
 */
export function useFirstBlockFee(active: boolean, lamports: string | null, moment: string): FirstBlockView {
  const [fee, setFee] = useState<FirstBlockFee | null>(null);
  const [tick, setTick] = useState(0);
  const amount = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!active) return;
    const again = () => { if (!document.hidden) setTick((n) => n + 1); };
    const timer = window.setInterval(again, REFRESH_MS);
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
      amount.current = undefined;
      setFee(null);
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    // Only typing waits: a new step, the review opening and a refresh ask at once.
    const typed = amount.current !== undefined && amount.current !== lamports;
    amount.current = lamports;
    const stop = new AbortController();
    let done = false;
    const answer = (next: FirstBlockFee) => {
      if (done) return;
      done = true;
      setFee(next);
    };
    const giveUp = window.setTimeout(() => { answer(UNKNOWN); stop.abort(); }, GIVE_UP_MS);
    const start = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/first-block-fee${lamports ? `?lamports=${lamports}` : ""}`, { signal: stop.signal, cache: "no-store" });
        answer(response.ok ? parseFirstBlockFee(await response.json()) : UNKNOWN);
      } catch {
        if (!stop.signal.aborted) answer(UNKNOWN);
      }
    }, typed ? TYPING_MS : 0);
    return () => {
      done = true;
      window.clearTimeout(start);
      window.clearTimeout(giveUp);
      stop.abort();
    };
  }, [active, lamports, moment, tick]);

  return fee ?? (active ? { state: "loading" } : { state: "idle" });
}
