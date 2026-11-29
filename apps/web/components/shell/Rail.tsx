"use client";
import type { KeyboardEvent, ReactNode } from "react";
import { BrickMark } from "@/components/Logo";
import { HomeTabIcon, HowTabIcon, LaunchTabIcon, QuestionsTabIcon } from "@/components/ui/icons";
import { usePanel } from "./PanelSwitcher";
import { PANELS, type PanelId } from "./panels";
import s from "./shell.module.css";

const ICONS: Record<PanelId, ReactNode> = { top: <HomeTabIcon />, launch: <LaunchTabIcon />, how: <HowTabIcon />, questions: <QuestionsTabIcon /> };

/**
 * The site's only navigation: a rail on the left from 1024px, a bottom tab bar below that. One tab per panel
 * (icon and a short label), the current one marked with aria-current. Arrow keys, Home and End move between tabs.
 * `foot` shows under the tabs on the rail only.
 */
export function Rail({ foot }: { foot?: ReactNode }) {
  const { current } = usePanel();
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>("a"));
    const at = tabs.indexOf(document.activeElement as HTMLAnchorElement);
    if (at < 0) return;
    let to = -1;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") to = (at + 1) % tabs.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") to = (at - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = tabs.length - 1;
    if (to < 0) return;
    event.preventDefault();
    tabs[to].focus();
  };
  return (
    <nav className={s.rail} aria-label="Sections">
      <div className={s.railMark} aria-hidden="true"><BrickMark size={56} /></div>
      <ul className={s.tabs} onKeyDown={onKeyDown}>
        {PANELS.map((p) => (
          <li key={p.id}>
            <a className={s.tab} href={p.href} data-tab={p.id} aria-current={current === p.id ? "page" : undefined} aria-label={p.name}>
              <span className={s.tabIcon}>{ICONS[p.id]}</span>
              <span className={s.tabLabel} aria-hidden="true">{p.label}</span>
            </a>
          </li>
        ))}
      </ul>
      {foot ? <div className={s.railFoot}>{foot}</div> : null}
    </nav>
  );
}
