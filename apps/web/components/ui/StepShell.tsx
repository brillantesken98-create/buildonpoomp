"use client";
import { Children, isValidElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Burst } from "@/components/decor/Burst";
import { PencilIcon } from "./icons";
import s from "./ui.module.css";

type StepProps = {
  /** Stable name for the step ("name", "ticker", "split", "lock", "devbuy", "review"). */
  id: string;
  /** The chip's label once the step is finished ("name", "ticker"). */
  label: string;
  /** The step's question, as its heading. */
  title: ReactNode;
  /** One line that says what was entered, shown on the chip ("Brick Coin", "60 / 25 / 15"). Give it once the step is valid. */
  summary?: ReactNode;
  /** Buttons under the fields: usually a Back and a Continue. */
  actions?: ReactNode;
  children: ReactNode;
};

/** One step of a StepShell. It renders nothing by itself: StepShell reads its props. */
export function Step(props: StepProps): ReactNode {
  void props;
  return null;
}

type StepShellProps = {
  /** The id of the step that is open. The form owns it: move it on when the open step is valid. */
  current: string;
  /** A finished step's chip was pressed: open that step again. */
  onEdit: (id: string) => void;
  /** Names the group for screen readers ("Launch a coin, step by step"). */
  label: string;
  /** The id of the furthest step opened so far. While an earlier step is open again, the chips of the steps after it
   *  stay on screen (dimmed), so it is plain that their answers are kept. Default: the open step. */
  reach?: string;
  /** Where focus goes when a step opens after a change: its first field (default) or its title. */
  focus?: "field" | "title";
  className?: string;
  /** <Step> elements, in order. */
  children: ReactNode;
};

/**
 * The progressive form's frame: one step on screen at a time, so the launch panel never grows.
 * Steps before the open one that have a `summary` collapse into a row of small round chips (label, summary, a pencil);
 * pressing a chip opens that step again. Steps after the open one are not shown yet.
 * Every step's fields stay mounted (hidden), so nothing typed is ever lost and one <form> can hold them all.
 * A small burst of bricks marks each step completed (never under reduced motion).
 */
export function StepShell({ current, onEdit, label, reach, focus = "field", className, children }: StepShellProps) {
  const steps = Children.toArray(children).filter((c): c is ReactElement<StepProps> => isValidElement(c) && c.type === Step).map((c) => c.props);
  const at = Math.max(0, steps.findIndex((st) => st.id === current));
  const far = Math.max(at, steps.findIndex((st) => st.id === reach));
  const editing = at < far;
  const base = useId();
  const root = useRef<HTMLDivElement>(null);
  const chips = useRef<HTMLUListElement>(null);
  const before = useRef<number | null>(null);
  const [burst, setBurst] = useState(0);

  // After the open step changes (never on first render): move focus into it, and celebrate a step forward.
  useEffect(() => {
    const was = before.current;
    before.current = at;
    if (was === null || was === at) return;
    const card = root.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(steps[at]?.id ?? "")}"]`);
    if (card) {
      card.setAttribute("data-arrive", "");
      // The first field that is drawn: fields inside a closed pop-up (the extras step's) are not, and cannot take focus.
      const field = focus === "field" ? Array.from(card.querySelectorAll<HTMLElement>("input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled), [role=slider], [data-autofocus]")).find((el) => el.getClientRects().length > 0) : null;
      (field ?? card.querySelector<HTMLElement>("[data-step-title]"))?.focus({ preventScroll: true });
    }
    // While an earlier step is open again, a form may keep the chips to one row that scrolls sideways (the launch
    // panel does on a phone or a short screen): the open step's own chip is brought to the middle of that row.
    const row = chips.current;
    const now = row?.querySelector<HTMLElement>("[data-now]");
    if (row && now && row.scrollWidth > row.clientWidth) {
      const r = row.getBoundingClientRect();
      const c = now.getBoundingClientRect();
      row.scrollLeft += c.left + c.width / 2 - (r.left + r.width / 2);
    }
    if (at > was) {
      const t = window.setTimeout(() => setBurst((n) => n + 1), 0);
      return () => window.clearTimeout(t);
    }
    // `steps` is rebuilt every render; only the index matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, focus]);

  const has = (st: StepProps) => st.summary !== undefined && st.summary !== null && st.summary !== "";
  // Every answered step up to the furthest one reached keeps its chip, in order. The open step's own chip stays in
  // its place while it is being edited (marked, not a button), so the row never reshuffles and nothing looks lost.
  const done = steps.map((st, i) => ({ st, i })).filter(({ st, i }) => i <= far && has(st) && (i !== at || editing));
  return (
    <div ref={root} className={className ? `${s.steps} ${className}` : s.steps} role="group" aria-label={label}>
      <ul ref={chips} className={s.chips} aria-label="Finished steps" data-empty={done.length ? undefined : ""}>
        {done.map(({ st, i }) => (
          <li key={st.id}>
            {i === at ? (
              <span className={s.chip} data-now="">
                <span className={s.chipLabel}>{st.label}</span>
                <span className={s.chipValue}>editing</span>
              </span>
            ) : (
              <button type="button" className={s.chip} data-later={i > at ? "" : undefined} onClick={() => onEdit(st.id)}>
                <span className={s.chipLabel}>{st.label}</span>
                <span className={s.chipValue}>{st.summary}</span>
                <PencilIcon />
                <span className="sr-only">{i > at ? ", kept, edit" : ", edit"}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {steps.map((st, i) => (
        <section key={st.id} className={s.stepCard} data-step={st.id} hidden={i !== at} aria-labelledby={`${base}-${st.id}`}>
          {i === at ? <span className={s.stepBurst}><Burst fire={burst} /></span> : null}
          <div className={s.stepHead}>
            <h3 id={`${base}-${st.id}`} className={s.stepTitle} tabIndex={-1} data-step-title="">{st.title}</h3>
            {/* data-kept: a form may keep "the rest is kept" for screen readers only where the title needs the width. */}
            <p className={s.stepCount}>{i === at && editing ? <span data-kept="">the rest is kept · </span> : null}{i + 1} of {steps.length}</p>
          </div>
          {st.children}
          {st.actions ? <div className={s.stepFoot}>{st.actions}</div> : null}
        </section>
      ))}
    </div>
  );
}
