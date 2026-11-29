"use client";
import { useId, useState, type InputHTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from "react";
import { AlertIcon } from "./icons";
import s from "./ui.module.css";

type Shared = {
  label: string;
  /** What the field accepts. Shown while the field has focus, always read by screen readers. */
  hint?: ReactNode;
  /** Keep the hint on screen even without focus (a limit people must not miss). */
  hintAlways?: boolean;
  /** The current problem with the value, or null. It is shown once the field has been left (or `showError` is set). */
  error?: string | null;
  /** Show the error now, whether or not the field was left: set it when a step or the form is submitted. */
  showError?: boolean;
  /** Marks the input as wrong when its message is printed somewhere else (a list's own message, tied in with aria-describedby). */
  invalid?: boolean;
  /** Adds "optional" after the label. */
  optional?: boolean;
  /** Something small after the label, usually a <HelpDot>. */
  help?: ReactNode;
  /** A short unit or counter inside the input's right end ("SOL", "12/32"). Not interactive. */
  trailing?: ReactNode;
  className?: string;
};
type InputField = Shared & { multiline?: false; ref?: Ref<HTMLInputElement> } & Omit<InputHTMLAttributes<HTMLInputElement>, "className">;
type AreaField = Shared & { multiline: true; ref?: Ref<HTMLTextAreaElement> } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className">;
export type FieldProps = InputField | AreaField;

/**
 * One labelled input. The hint appears on focus, the error on blur; both are tied to the input with
 * aria-describedby and the input carries aria-invalid, so a form can move focus to its first invalid field.
 * Typing is never delayed or animated. Pass value/onChange (or defaultValue) like a plain input.
 */
export function Field(props: FieldProps) {
  const { label, hint, hintAlways, error, showError, invalid, optional, help, trailing, className, multiline, id: givenId, onBlur, ...rest } = props;
  const auto = useId();
  const id = givenId ?? auto;
  const [left, setLeft] = useState(false);
  // Going to this field's own "?" is not leaving the field: no error appears just because help was asked for.
  const leave = (to: EventTarget | null) => { if (!(to instanceof Element && to.closest("[data-help]"))) setLeft(true); };
  const shown = error && (left || showError) ? error : null;
  const described = [hint ? `${id}-hint` : null, shown ? `${id}-error` : null, rest["aria-describedby"] ?? null].filter(Boolean).join(" ") || undefined;
  const common = { id, className: s.input, "aria-invalid": shown || invalid ? true : undefined, "aria-describedby": described } as const;
  return (
    <div className={className ? `${s.field} ${className}` : s.field} data-help-scope="">
      <div className={s.labelRow}>
        <label className={s.label} htmlFor={id}>{label}</label>
        {optional ? <span className={s.optional}>optional</span> : null}
        {help}
      </div>
      <div className={s.control} data-trailing={trailing ? "" : undefined}>
        {multiline ? (
          <textarea {...(rest as TextareaHTMLAttributes<HTMLTextAreaElement>)} {...common} onBlur={(e) => { leave(e.relatedTarget); (onBlur as TextareaHTMLAttributes<HTMLTextAreaElement>["onBlur"])?.(e); }} />
        ) : (
          <input {...(rest as InputHTMLAttributes<HTMLInputElement>)} {...common} onBlur={(e) => { leave(e.relatedTarget); (onBlur as InputHTMLAttributes<HTMLInputElement>["onBlur"])?.(e); }} />
        )}
        {trailing ? <span className={s.trailing} aria-hidden="true">{trailing}</span> : null}
      </div>
      <div className={s.notes}>
        {shown ? <p className={s.error} id={`${id}-error`}><AlertIcon /><span>{shown}</span></p> : null}
        {hint ? <p className={s.hint} id={`${id}-hint`} data-show={hintAlways ? "always" : undefined}><span>{hint}</span></p> : null}
      </div>
    </div>
  );
}
