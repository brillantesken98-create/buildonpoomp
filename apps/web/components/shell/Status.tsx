// Server components only: the third chip reads the keeper's record of pump.fun's programs, and lib/platform is
// server-only. Everything that uses these two (the site layout, the home panel, the kit page) is a server component;
// a client component that wants the wordmark must take it as a prop, not import this file.
import { UPSTREAM } from "@/lib/copy/p0";
import { readUpstream } from "@/lib/platform";
import { upstreamFlagged } from "@/lib/platform-shared";
import s from "./shell.module.css";

// Poomp's X handle, with its "@". There is no account yet, so it is null and nothing is printed: an unfilled
// placeholder on every panel read as unfinished. Set it here when the account exists and it shows under the wordmark.
export const X_HANDLE: string | null = null;

/**
 * The always-visible status line. These two facts are never hidden behind a click and never handwritten, and nothing
 * below may push them off: the line wraps, and the third chip is added after them.
 */
export function StatusLine() {
  return (
    <p className={s.status}>
      <span className={s.statusDot} aria-hidden="true" />
      <span>devnet preview</span>
      <span className={s.statusSep} aria-hidden="true" />
      <span>not affiliated with pump.fun</span>
      <UpstreamChip />
    </p>
  );
}

/**
 * The third chip (P0): shown only while the keeper reports that pump.fun deployed a program again, or changed one of
 * the settings this build depends on, since an operator last confirmed this build against it. It says a recheck is
 * running and nothing else; it never claims anything is broken, and it switches nothing off. Read through the same
 * cached read as the board (tag "coins"), so it costs no extra query on a warm page.
 */
async function UpstreamChip() {
  const flags = await readUpstream();
  if (!upstreamFlagged(flags)) return null;
  return (
    <>
      <span className={s.statusSep} aria-hidden="true" />
      <span data-upstream="">{UPSTREAM.chip}</span>
    </>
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
