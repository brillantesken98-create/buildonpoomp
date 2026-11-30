"use client";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { claimLinkStore, type HeldShareFacts } from "@/lib/vault-actions";
import { HeldShareClaim } from "./HeldShareClaim";
import s from "./dialog.module.css";

/**
 * Shows another tab of the coin pop-up from inside one of its views. The tabs keep their own state (Tabs.tsx), so
 * this presses the tab's own button: the tab row, its keyboard order and its focus stay the one source of truth, and
 * focus lands on the tab that was opened. `from` is any element inside a view of the same tab set.
 */
function showTab(from: Element | null, id: string): HTMLElement | null {
  const tab = from?.closest('[role="tabpanel"]')?.parentElement?.querySelector<HTMLButtonElement>(`[role="tab"][id$="-${id}-tab"]`) ?? null;
  if (!tab) return null;
  tab.click();
  tab.focus();
  return tab;
}

/**
 * A text button inside one view that opens another ("what is enforced and what is not" opens the fine print).
 * With scripts off every view is on the page, one under the other, and there is no tab to open: the button is not
 * drawn then (dialog.module.css).
 */
export function TabLink({ to, children }: { to: string; children: ReactNode }) {
  return <button type="button" className={`${s.textLink} ${s.tabJump}`} onClick={(event) => showTab(event.currentTarget, to)}>{children}</button>;
}

export type HeldPlace = HeldShareFacts & { slot: number; share: string };

/**
 * The one claim box of a coin (F7), on the rules tab under the team list. A visitor who opens a claim link lands on
 * the coin tab, so once the link is in this tab's memory (HeldShareClaim takes it out of the address bar on mount)
 * the rules tab is opened, once, and the box is brought into view. `places` are the coin's held team shares as the
 * indexer has them: the one the link names only adds its deadline and its size to the box. A link that names a place
 * the indexer does not list still gets the box; the press checks the chain and answers in a sentence.
 * Draws nothing in a browser that did not open a claim link.
 */
export function ClaimLinkBox({ mint, places }: { mint: string; places: HeldPlace[] }) {
  const spot = useRef<HTMLDivElement>(null);
  const held = useSyncExternalStore(claimLinkStore.subscribe, claimLinkStore.getSnapshot, claimLinkStore.getServerSnapshot);
  const here = held && held.mint === mint ? held : null;
  // The place is remembered after the link is spent or forgotten, so the box keeps its facts while it says so.
  const [slot, setSlot] = useState<number | null>(null);
  if (here?.kind === "link" && here.slot !== slot) setSlot(here.slot);
  const arrived = here !== null;
  useEffect(() => {
    if (!arrived || !spot.current) return;
    showTab(spot.current, "rules");
    // the view is shown by the tab's own state: the box is scrolled to once that has been drawn
    const frame = requestAnimationFrame(() => spot.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [arrived]);
  const place = slot === null ? null : places.find((p) => p.slot === slot) ?? null;
  return (
    <div ref={spot} className={s.claimSpot}>
      <HeldShareClaim mint={mint} share={place} shareOfPayout={place?.share} />
    </div>
  );
}
