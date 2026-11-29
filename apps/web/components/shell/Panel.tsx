"use client";
import type { ElementType, ReactNode } from "react";
import { usePanel } from "./PanelSwitcher";
import { titleId, type PanelId } from "./panels";
import s from "./shell.module.css";

type PanelProps = {
  id: PanelId;
  /** Drawn decoration behind the content (a <ConfettiField>, a <PanelEdge>, a <Scene>). It never scrolls and never takes a click. */
  decor?: ReactNode;
  className?: string;
  children: ReactNode;
};

/**
 * One panel of the one page: a full rounded soft card in its own colour field (data-field = its id).
 * Exactly one is on screen; the rest are hidden and inert. It is labelled by its <PanelTitle>.
 * Content must fit the card at the six sizes in the brief; when it cannot (a tiny screen, enlarged text) the card
 * scrolls inside itself and is marked data-overflow, so nothing is ever clipped.
 */
export function Panel({ id, decor, className, children }: PanelProps) {
  const { current, ready } = usePanel();
  const on = current === id;
  return (
    <section id={id} className={s.panel} data-field={id} data-panel-id={id} data-current={ready && on ? "" : undefined} aria-labelledby={titleId(id)} inert={ready && !on}>
      {decor ? <div className={s.panelDecor} aria-hidden="true">{decor}</div> : null}
      <div className={s.panelScroll} data-panel-scroll="">
        <div className={className ? `${s.panelBody} ${className}` : s.panelBody}>{children}</div>
      </div>
    </section>
  );
}

type PanelTitleProps = {
  panel: PanelId;
  /** "h1" on home (the page's one h1), "h2" everywhere else (the default). */
  as?: "h1" | "h2";
  className?: string;
  children: ReactNode;
};

/** A panel's heading. It carries the id the panel is labelled by, and focus lands on it when the panel is chosen. */
export function PanelTitle({ panel, as = "h2", className, children }: PanelTitleProps) {
  const Tag = as as ElementType;
  return <Tag id={titleId(panel)} tabIndex={-1} className={className ? `head ${s.panelTitle} ${className}` : `head ${s.panelTitle}`}>{children}</Tag>;
}
