import type { InputHTMLAttributes, ReactNode } from "react";
import s from "./ui.module.css";

type SwitchProps = {
  label: ReactNode;
  /** One short line under the label. */
  hint?: ReactNode;
  className?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className" | "role">;

/** An on/off switch: a real checkbox (so it works in a form and without scripts) with role="switch". */
export function Switch({ label, hint, className, disabled, ...rest }: SwitchProps) {
  return (
    <label className={className ? `${s.switch} ${className}` : s.switch} data-disabled={disabled ? "" : undefined}>
      <input type="checkbox" role="switch" className={s.switchInput} disabled={disabled} {...rest} />
      <span className={s.switchText}>
        <span className={s.switchLabel}>{label}</span>
        {hint ? <span className={s.switchHint}>{hint}</span> : null}
      </span>
    </label>
  );
}
