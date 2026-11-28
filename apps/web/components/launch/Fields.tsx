import type { ReactNode } from "react";
import s from "./launch.module.css";

const ids = (id: string, hint: boolean, error: boolean) => [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;

/** The error line under a field. It is only in the page while there is an error, and the field points at it. */
export function FieldError({ id, children }: { id: string; children?: string }) {
  return children ? <p className={s.error} id={`${id}-error`}>{children}</p> : null;
}

type TextFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  hint?: ReactNode;
  error?: string;
  /** Shows "12 of 32" beside the label. */
  limit?: number;
  count?: number;
  unit?: string;
  optional?: boolean;
  multiline?: boolean;
  inputMode?: "text" | "decimal" | "numeric";
  className?: string;
};

/** A labelled text field: label above, hint and error below, both tied to the control. */
export function TextField({ id, label, value, onChange, onBlur, hint, error, limit, count = 0, unit, optional, multiline, inputMode = "text", className }: TextFieldProps) {
  const shared = {
    id,
    name: id,
    value,
    onBlur,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": ids(id, Boolean(hint), Boolean(error)),
    autoComplete: "off",
    spellCheck: multiline ? true : false,
  } as const;
  return (
    <div className={`${s.field} ${className ?? ""}`}>
      <div className={s.labelRow}>
        <label className={s.label} htmlFor={id}>{label}{optional ? <span className={s.optional}> (optional)</span> : null}</label>
        {limit ? <span className={s.counter} data-over={count > limit ? "" : undefined} aria-hidden="true">{count} of {limit}</span> : null}
      </div>
      {multiline ? (
        <textarea {...shared} className={`${s.input} ${s.textarea}`} rows={3} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <div className={s.control}>
          <input {...shared} className={s.input} type="text" inputMode={inputMode} autoCapitalize="off" autoCorrect="off" onChange={(e) => onChange(e.target.value)} />
          {unit ? <span className={s.unit} aria-hidden="true">{unit}</span> : null}
        </div>
      )}
      {hint ? <p className={s.hint} id={`${id}-hint`}>{hint}</p> : null}
      <FieldError id={id}>{error}</FieldError>
    </div>
  );
}

/** A real checkbox with the switch role: the label and its explanation on the left, the brick that slides on the right. */
export function Switch({ id, label, checked, onChange, on, off, children }: { id: string; label: string; checked: boolean; onChange: (checked: boolean) => void; on: string; off: string; children: ReactNode }) {
  return (
    <div className={s.switchRow}>
      <div className={s.switchText}>
        <label className={s.label} htmlFor={id}>{label}</label>
        <div className={s.hint} id={`${id}-hint`}>{children}</div>
      </div>
      <div className={s.switchSide}>
        <input className={s.switch} type="checkbox" role="switch" id={id} name={id} checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={`${id}-hint`} />
        <span className={s.switchState} aria-hidden="true">{checked ? on : off}</span>
      </div>
    </div>
  );
}
