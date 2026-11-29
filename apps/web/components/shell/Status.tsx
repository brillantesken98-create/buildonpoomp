import s from "./shell.module.css";

// Poomp's X handle, with its "@". There is no account yet, so it is null and nothing is printed: an unfilled
// placeholder on every panel read as unfinished. Set it here when the account exists and it shows under the wordmark.
export const X_HANDLE: string | null = null;

/** The always-visible status line. These two facts are never hidden behind a click and never handwritten. */
export function StatusLine() {
  return (
    <p className={s.status}>
      <span className={s.statusDot} aria-hidden="true" />
      <span>devnet preview</span>
      <span className={s.statusSep} aria-hidden="true" />
      <span>not affiliated with pump.fun</span>
    </p>
  );
}

/**
 * The closer's content, small: the wordmark and, once there is one, the X handle. The not-affiliated line is in the status line,
 * which is on screen in every panel, so it is not said twice here.
 * It lives in the rail's foot (wide screens) and the home builder places one in the home panel.
 * `compact` is the rail's stacked version.
 */
export function SiteCredit({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <div className={className ? `${s.credit} ${className}` : s.credit} data-compact={compact ? "" : undefined}>
      <span className={s.creditName}>build on poomp</span>
      {X_HANDLE ? <span className={s.creditLine}>{X_HANDLE} on X</span> : null}
    </div>
  );
}
