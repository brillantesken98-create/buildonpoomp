import type { ReactNode } from "react";
import ui from "./ui.module.css";

/** A card on the screen: darker than the ground, a heading, an optional grey note on the right. */
export function Panel({ title, note, id, className, children }: { title: string; note?: ReactNode; id: string; className?: string; children: ReactNode }) {
  return (
    <section className={`${ui.panel} ${className ?? ""}`} aria-labelledby={id}>
      <div className={ui.panelHead}>
        <h2 className={ui.panelTitle} id={id}>{title}</h2>
        {note ? <p className={ui.panelNote}>{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function Pill({ tone, children }: { tone?: "positive" | "warning"; children: ReactNode }) {
  return <span className={ui.pill} data-tone={tone}>{children}</span>;
}

/** One status mark for the rules: locked forever, or still changeable by the creator. */
export function LockPill({ locked }: { locked: boolean }) {
  return locked ? <Pill tone="positive">Locked forever</Pill> : <Pill>Creator can change</Pill>;
}
