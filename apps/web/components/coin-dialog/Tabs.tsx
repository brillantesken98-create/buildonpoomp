"use client";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import s from "./dialog.module.css";

export type TabItem = { id: string; label: string; content: ReactNode };

/**
 * The tabs inside the coin dialog: one view at a time, so the dialog does not grow into a long page.
 * Left, right, Home and End move between tabs and show the tab they land on; Tab goes into the view.
 * Every view is in the HTML (the hidden ones too), so nothing depends on a click to exist, and with scripts off
 * they are all shown, one under the other.
 */
export function Tabs({ tabs, label }: { tabs: TabItem[]; label: string }) {
  const uid = useId();
  const [on, setOn] = useState(tabs[0]?.id);
  // A tab chosen from the keyboard shows at once; one chosen by pointer settles in.
  const [quiet, setQuiet] = useState(false);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((t) => t.id === on);
    let to = -1;
    if (event.key === "ArrowRight") to = (at + 1) % tabs.length;
    else if (event.key === "ArrowLeft") to = (at - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = tabs.length - 1;
    if (to < 0) return;
    event.preventDefault();
    setQuiet(true);
    setOn(tabs[to].id);
    const tab = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[to];
    tab?.focus();
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  return (
    <div className={s.tabs}>
      <div className={s.tablist} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" id={`${uid}-${t.id}-tab`} className={s.tab} aria-selected={t.id === on} aria-controls={`${uid}-${t.id}`} tabIndex={t.id === on ? 0 : -1} onClick={(event) => { setQuiet(event.detail === 0); setOn(t.id); event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" }); }}>
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} role="tabpanel" id={`${uid}-${t.id}`} className={s.tabPanel} data-quiet={quiet ? "" : undefined} aria-labelledby={`${uid}-${t.id}-tab`} hidden={t.id !== on}>
          <h3 className={`title ${s.plainHead}`}>{t.label}</h3>
          {t.content}
        </div>
      ))}
    </div>
  );
}
