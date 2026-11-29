// The wallet actions of the coin pop-up, as rules with no chain library behind them: which button a wallet is shown
// for a hold (F5), a dev lock (F6) and a claim link (F7), and what becomes of a claim link's secret.
// Pure, so every branch has a test (test/vault-actions.test.ts). The numbers here mirror @bop/sdk and the test holds
// them to it; the SDK itself is loaded only by lib/chain/vault-actions.ts, with import(), when someone presses.
// A button shown here is an offer, never a promise: the press reads the vault again and the program has the last word.
import { base58Decode } from "@/lib/base58";

const DAY = 86_400;
/** After a hold ends the creator has this long to collect it. Mirror of the SDK's TRIAL_COMMIT_WINDOW_SECS. */
export const HOLD_COLLECT_WINDOW_SECS = 14 * DAY;
export const HOLD_COLLECT_WINDOW_DAYS = HOLD_COLLECT_WINDOW_SECS / DAY;
/** `Vault.trial_state`. Mirror of the SDK's TRIAL_STATE. */
export const HOLD_STATE = { off: 0, running: 1, collected: 2, walked: 3, lapsed: 4 } as const;
/** Team slots a vault has. Mirror of the SDK's MAX_TEAM. */
export const TEAM_SLOTS = 8;

// ---- F5: the held fee share -----------------------------------------------------------------------------------------
/** What the site knows about a coin's hold: the vault's own fields, as the indexer stored them. */
export type HoldFacts = {
  /** Length of the hold in seconds; 0 means the coin has none. */
  secs: number;
  /** `Vault.trial_state` (HOLD_STATE). */
  state: number;
  /** When the hold ends (ISO). Null until the vault is bound: the clock starts at binding, not at launch. */
  endsAt: string | null;
  /** Quote units the hold is keeping, when known. */
  heldUnits?: number;
};
/** The same names as the SDK's `trialStatus`, so the two can be held side by side in a test. */
export type HoldPhase = "off" | "not-started" | "running" | "commit-window" | "committed" | "walked" | "lapsed-unsettled" | "lapsed";
export type HoldButton = "collect" | "walk" | "settle";
export type HoldView = {
  phase: HoldPhase;
  /** Unix milliseconds; null until the vault is bound. */
  endsAt: number | null;
  collectBy: number | null;
  /** In the order they are drawn. Empty for a wallet that has nothing to press. */
  buttons: HoldButton[];
};

/** Where a hold stands at `nowMs`. Mirrors the SDK's `trialStatus`; `windowSecs` is only ever passed by a test. */
export function holdPhase(hold: HoldFacts | null | undefined, nowMs: number, windowSecs = HOLD_COLLECT_WINDOW_SECS): Pick<HoldView, "phase" | "endsAt" | "collectBy"> {
  if (!hold || !(hold.secs > 0)) return { phase: "off", endsAt: null, collectBy: null };
  const parsed = hold.endsAt ? Date.parse(hold.endsAt) : NaN;
  const endsAt = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  const collectBy = endsAt === null ? null : endsAt + windowSecs * 1000;
  const at = { endsAt, collectBy };
  if (hold.state === HOLD_STATE.collected) return { phase: "committed", ...at };
  if (hold.state === HOLD_STATE.walked) return { phase: "walked", ...at };
  if (hold.state === HOLD_STATE.lapsed) return { phase: "lapsed", ...at };
  if (hold.state !== HOLD_STATE.running || endsAt === null || collectBy === null) return { phase: "not-started", ...at };
  if (nowMs >= collectBy) return { phase: "lapsed-unsettled", ...at };
  if (nowMs >= endsAt) return { phase: "commit-window", ...at };
  return { phase: "running", ...at };
}

/**
 * The buttons one wallet is shown for one hold, by the program's own rules:
 *   collect   the vault authority, from the hold's end until the collect window closes
 *   walk      the vault authority, at any time before the collect window closes
 *   settle    any wallet, once the window has closed and nothing has settled the hold yet
 * No wallet, or a build with no chain, gets no button. Nothing here is shown once a hold is settled either way.
 */
export function holdView(p: { hold: HoldFacts | null | undefined; authority: string; wallet: string | null; nowMs: number; live?: boolean; windowSecs?: number }): HoldView {
  const at = holdPhase(p.hold, p.nowMs, p.windowSecs);
  if (p.live === false || !p.wallet) return { ...at, buttons: [] };
  const mine = p.wallet === p.authority;
  const buttons: HoldButton[] =
    at.phase === "lapsed-unsettled" ? ["settle"]
    : !mine ? []
    : at.phase === "commit-window" ? ["collect", "walk"]
    : at.phase === "running" ? ["walk"]
    : [];
  return { ...at, buttons };
}

// ---- F6: the dev lock -----------------------------------------------------------------------------------------------
/** A coin's dev lock as the site reads it. A superset of platform-shared's DevLock, so that value can be passed as is. */
export type DevLockFacts = {
  /** Whole tokens locked at the dev buy. */
  tokens: number;
  /** The part set aside for eligible holders at milestones; it never unlocks to the creator by time. */
  holderTokens?: number;
  cliffSeconds: number;
  /** Cliff plus vesting: seconds from the clock's start until everything has unlocked. */
  vestSeconds: number;
  /** When the tokens were locked (ISO). */
  startedAt: string;
  /** Where the clock starts. Absent means the dev buy, as on every version 2 vault. */
  vestFrom?: "buy" | "graduation";
  /** When the coin graduated (ISO), or null. Only read when the clock starts at graduation. */
  graduatedAt?: string | null;
  /** Whole tokens already sent to the creator's wallet, when known. */
  releasedTokens?: number;
};
/** The same names as the SDK's `devLockStatus`. */
export type DevLockPhase = "none" | "waiting-graduation" | "cliff" | "unlocking" | "done";
export type DevReleaseView = {
  phase: DevLockPhase;
  /** Unix milliseconds; null while the clock has not started. */
  clockStart: number | null;
  cliffEnd: number | null;
  vestEnd: number | null;
  /** True when a connected wallet may be offered the release button. */
  show: boolean;
};

/**
 * Whether to offer "release unlocked tokens". Anyone may send it, so any connected wallet is offered it, but only once
 * the cliff is behind the lock and only while the creator's part is not known to be fully released. How much is
 * releasable is worked out from the vault when the button is pressed, not here.
 */
export function devReleaseView(p: { lock: DevLockFacts | null | undefined; wallet: string | null; nowMs: number; live?: boolean }): DevReleaseView {
  const none: DevReleaseView = { phase: "none", clockStart: null, cliffEnd: null, vestEnd: null, show: false };
  const lock = p.lock;
  if (!lock) return none;
  const portion = lock.tokens - (lock.holderTokens ?? 0);
  const bought = Date.parse(lock.startedAt);
  if (!(portion > 0) || !Number.isFinite(bought)) return none;
  let clockStart: number | null = bought;
  if (lock.vestFrom === "graduation") {
    const graduated = lock.graduatedAt ? Date.parse(lock.graduatedAt) : NaN;
    clockStart = Number.isFinite(graduated) ? Math.max(graduated, bought) : null;
  }
  if (clockStart === null) return { ...none, phase: "waiting-graduation" };
  const cliffEnd = clockStart + lock.cliffSeconds * 1000;
  const vestEnd = clockStart + Math.max(lock.vestSeconds, lock.cliffSeconds) * 1000;
  const phase: DevLockPhase = p.nowMs < cliffEnd ? "cliff" : p.nowMs < vestEnd ? "unlocking" : "done";
  const allOut = lock.releasedTokens !== undefined && lock.releasedTokens >= portion;
  const show = p.live !== false && Boolean(p.wallet) && phase !== "cliff" && !allOut;
  return { phase, clockStart, cliffEnd, vestEnd, show };
}

// ---- F7: the claim link ---------------------------------------------------------------------------------------------
export const CLAIM_FRAGMENT_PREFIX = "claim-";
export type ClaimFragment = { slot: number; secret: string };

/**
 * Reads `#claim-<slot>-<secret>` out of a URL fragment, with or without the leading "#". Null for anything else,
 * including a secret that is not a 32-byte base58 seed, so a mistyped link never looks like a real one.
 * The same reading as the SDK's `parseClaimFragment` (held to it by a test), without loading a chain library.
 */
export function parseClaimFragment(hash: string): ClaimFragment | null {
  const raw = hash.includes("#") ? hash.slice(hash.indexOf("#") + 1) : hash;
  const m = /^claim-(\d{1,2})-([1-9A-HJ-NP-Za-km-z]{32,64})$/.exec(raw.trim());
  if (!m) return null;
  const slot = Number(m[1]);
  if (!Number.isInteger(slot) || slot < 0 || slot >= TEAM_SLOTS) return null;
  if (base58Decode(m[2])?.length !== 32) return null;
  return { slot, secret: m[2] };
}

/** True for a fragment that starts like a claim link, whether or not the rest of it is whole. */
const looksLikeClaim = (hash: string) => hash.replace(/^#/, "").startsWith(CLAIM_FRAGMENT_PREFIX);

type Place = { hash: string; pathname: string; search: string };
type Past = { state: unknown; replaceState(data: unknown, unused: string, url?: string | URL | null): void };
export type TakenFragment = { kind: "link"; slot: number; secret: string } | { kind: "broken" } | null;

/**
 * Reads a claim fragment from the address bar and takes it out of the address bar in the same step, so the secret is
 * not left where a screenshot, a shared screen or the next copy of the URL would carry it. `replaceState` adds no
 * history entry and fires no hashchange, so the page does not move. A fragment that starts like a claim link but is
 * not whole is removed too (it may hold most of a secret) and reported as broken. Any other fragment is left alone.
 */
export function takeClaimFragment(place: Place, past: Past): TakenFragment {
  if (!looksLikeClaim(place.hash)) return null;
  const found = parseClaimFragment(place.hash);
  past.replaceState(past.state, "", `${place.pathname}${place.search}`);
  return found ? { kind: "link", ...found } : { kind: "broken" };
}

/** A claim link this tab is holding: in memory only, for one coin. Never written to storage, a cookie or a URL. */
export type HeldLink = { mint: string; kind: "link"; slot: number; secret: string } | { mint: string; kind: "broken" };

let link: HeldLink | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

/** A store for useSyncExternalStore: the one claim link this tab holds, or null. */
export const claimLinkStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  getSnapshot: (): HeldLink | null => link,
  getServerSnapshot: (): HeldLink | null => null,
};

/**
 * Called once a coin's pop-up is on screen: if the address bar holds a claim fragment and the page is that coin's
 * (`/coins/<mint>`), the fragment is taken into memory and removed from the address bar. A link for another coin is
 * left alone. Safe to call again: with the fragment gone it does nothing and what is in memory stays.
 */
export function captureClaimLink(mint: string, place: Place, past: Past): void {
  if (!looksLikeClaim(place.hash) || !place.pathname.split("/").includes(mint)) return;
  const taken = takeClaimFragment(place, past);
  if (!taken) return;
  link = taken.kind === "link" ? { mint, kind: "link", slot: taken.slot, secret: taken.secret } : { mint, kind: "broken" };
  tell();
}

/** Drops the link from memory: after a claim is confirmed, or when the visitor asks. There is no way to show it again. */
export function forgetClaimLink(): void {
  if (!link) return;
  link = null;
  tell();
}

/**
 * The link one mounted claim box should show. `slot` given: only a link for that team slot (a box next to its row).
 * `slot` left out: whatever slot the link names (one box for the whole coin). A broken link shows in either.
 */
export function claimLinkFor(held: HeldLink | null, mint: string, slot?: number): HeldLink | null {
  if (!held || held.mint !== mint) return null;
  if (held.kind === "broken") return held;
  return slot === undefined || slot === held.slot ? held : null;
}

/** What the indexer knows about a held share, when the caller has it. The press reads the chain again either way. */
export type HeldShareFacts = { status?: "open" | "claimed" | "expired"; deadline?: string | null };
export type ClaimState = "open" | "used" | "expired";
/** Whether a claim link is still offered its button, from what the site already knows. */
export function claimState(share: HeldShareFacts | null | undefined, nowMs: number): ClaimState {
  if (share?.status === "claimed") return "used";
  if (share?.status === "expired") return "expired";
  const deadline = share?.deadline ? Date.parse(share.deadline) : NaN;
  return Number.isFinite(deadline) && nowMs >= deadline ? "expired" : "open";
}

// ---- a clock the components share -----------------------------------------------------------------------------------
// The buttons depend on the time, and a server render has no business guessing the visitor's: the clock is null until
// the page is in a browser, then ticks every half minute. One timer for the page, stopped when nobody listens.
const TICK_MS = 30_000;
let clock: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
const watchers = new Set<() => void>();
export const clockStore = {
  subscribe(listener: () => void) {
    watchers.add(listener);
    if (timer === null) {
      clock = Date.now();
      timer = setInterval(() => { clock = Date.now(); watchers.forEach((w) => w()); }, TICK_MS);
    }
    return () => {
      watchers.delete(listener);
      if (watchers.size === 0 && timer !== null) { clearInterval(timer); timer = null; }
    };
  },
  getSnapshot: (): number | null => clock ?? (clock = Date.now()),
  getServerSnapshot: (): number | null => null,
};
