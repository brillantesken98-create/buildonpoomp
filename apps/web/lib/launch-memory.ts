// A note this browser keeps about a two-transaction launch while it is between its two transactions: the address the
// coin would have, the wallet that launched, and the signature of the vault's transaction. No key and no secret.
// It is written just before the vault's transaction is sent and removed when the launch completes, when the vault is
// closed, or when the vault's transaction certainly never landed. If the tab is reloaded or closed in between, the
// launch form reads it back and asks the chain (never our database) whether that vault is still waiting, so the
// launcher is shown the way to close it without having to dig the address out of a wallet's history.
// No React and no chain library here. Storage that is missing or refuses (private mode, a server) is simply no memory.

export type HalfLaunch = { mint: string; launcher: string; vaultSignature: string | null; at: number };

const KEY = "bop:half-launches";
/** Old notes are dropped by count, never by guess: the newest few are kept. */
const KEEP = 8;
/** A note whose vault the chain does not show is kept this long, in case its transaction is still on its way. */
export const HALF_LAUNCH_GRACE_MS = 10 * 60_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function store(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
/** Only well-formed notes are ever read back: this is text another script on the origin could have written. */
function clean(value: unknown): HalfLaunch | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.mint !== "string" || !ADDRESS.test(v.mint) || typeof v.launcher !== "string" || !ADDRESS.test(v.launcher)) return null;
  const vaultSignature = typeof v.vaultSignature === "string" && SIGNATURE.test(v.vaultSignature) ? v.vaultSignature : null;
  return { mint: v.mint, launcher: v.launcher, vaultSignature, at: typeof v.at === "number" && Number.isFinite(v.at) ? v.at : 0 };
}

export function readHalfLaunches(from: Store | null = store()): HalfLaunch[] {
  try {
    const parsed: unknown = JSON.parse(from?.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.map(clean).filter((n): n is HalfLaunch => n !== null) : [];
  } catch {
    return [];
  }
}

function write(notes: HalfLaunch[], to: Store | null) {
  try {
    if (notes.length) to?.setItem(KEY, JSON.stringify(notes.slice(-KEEP)));
    else to?.removeItem(KEY);
  } catch {
    // storage is full or switched off: there is no memory, and the page says what it always said
  }
}

/** Keeps (or updates) the note for one launch. Called before the vault's transaction leaves the page. */
export function rememberHalfLaunch(note: Omit<HalfLaunch, "at">, to: Store | null = store(), now = Date.now()) {
  const kept = clean({ ...note, at: now });
  if (!kept) return;
  write([...readHalfLaunches(to).filter((n) => n.mint !== kept.mint), kept], to);
}

/** Removes the note for one launch: it completed, its vault was closed, or its vault was never made. */
export function forgetHalfLaunch(mint: string, to: Store | null = store()) {
  const notes = readHalfLaunches(to);
  if (notes.some((n) => n.mint === mint)) write(notes.filter((n) => n.mint !== mint), to);
}
