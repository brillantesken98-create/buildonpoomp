import type { ReactNode } from "react";
import { PlusIcon } from "./icons";
import s from "./ui.module.css";

type DisclosureProps = {
  summary: ReactNode;
  children: ReactNode;
  /** Disclosures that share a name close each other (the browser does it). */
  name?: string;
  defaultOpen?: boolean;
  className?: string;
};

/** <details> with its content easing open. No script: it works, and is readable, with scripts off. */
export function Disclosure({ summary, children, name, defaultOpen, className }: DisclosureProps) {
  return (
    <details className={className ? `${s.disclosure} ${className}` : s.disclosure} name={name} open={defaultOpen}>
      <summary className={s.summary}>
        <span>{summary}</span>
        <span className={s.chevron} aria-hidden="true"><PlusIcon /></span>
      </summary>
      <div className={s.disclosureBody}>{children}</div>
    </details>
  );
}
