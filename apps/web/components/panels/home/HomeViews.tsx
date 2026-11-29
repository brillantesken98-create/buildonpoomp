"use client";
import { useEffect, useState, type ReactNode } from "react";
import { VIEWS } from "./copy";
import s from "./home.module.css";

type View = keyof typeof VIEWS;

type HomeViewsProps = {
  /** The page's h1. Always on screen. */
  head: ReactNode;
  /** Poomp's pitch. */
  pitch: ReactNode;
  /** The coin grid. */
  coins: ReactNode;
  /** The small closer content. */
  foot: ReactNode;
};

/**
 * The home panel's layout. Wide screens show the pitch beside the coin grid; tablets stack them; on phones they are
 * two sub-views of the same panel and a small round toggle switches between them, so home never scrolls.
 * A link to #coins, or an open coin (/coins/<mint>), shows the coins. Without scripts both parts simply stack.
 */
export function HomeViews({ head, pitch, coins, foot }: HomeViewsProps) {
  const [chosen, setChosen] = useState<View | null>(null);
  const view: View = chosen ?? "pitch";

  useEffect(() => {
    const read = () => {
      // The address is read here, not with usePathname(): that hook would make the whole one-page layout wait on
      // the route (and fail to prerender) at /coins/<a mint nobody has seen>.
      if (window.location.hash === "#coins" || window.location.pathname.startsWith("/coins/")) setChosen("coins");
    };
    const frame = window.requestAnimationFrame(read);
    window.addEventListener("hashchange", read);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", read);
    };
  }, []);

  return (
    <div className={s.home} data-view={view}>
      <div className={s.head}>{head}</div>
      <div className={s.toggle} role="group" aria-label="Show">
        {(Object.keys(VIEWS) as View[]).map((id) => (
          <button key={id} type="button" className={s.toggleOption} aria-pressed={view === id} onClick={() => setChosen(id)}>
            {VIEWS[id]}
          </button>
        ))}
      </div>
      <div className={s.pitchArea} data-part="pitch">{pitch}</div>
      <div className={s.coinsArea} data-part="coins">{coins}</div>
      <div className={s.foot}>{foot}</div>
    </div>
  );
}
