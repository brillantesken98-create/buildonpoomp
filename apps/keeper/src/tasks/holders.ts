// F3, the holders figures (every HOLDERS_INTERVAL_SECS, 120 s by default).
//
// Per coin: one read of the coin's token accounts (the same call sampling
// uses), `holderBreakdown` of @bop/sdk, one overwritten `holder_stats` row.
// Every figure is a sum of rows that were read; nothing is estimated. It
// sends nothing and signs nothing.
//
// The read is the heaviest one the keeper makes, so it runs behind a gate
// (design-f3.md 4.6):
//   - only coins whose early window has been read (the figures name the
//     wallets of the first slots, and a figure that was not read is not
//     written as 0),
//   - only when the coin has an indexed trade newer than its stored figures,
//     or the figures are older than HOLDERS_MAX_AGE_SECS (transfers do not
//     show up in `trades`),
//   - coins with no figures first, then the oldest figures first,
//   - at most HOLDERS_MAX_COINS_PER_TICK coins per tick.
// A balance sample of the same coin is never reused: samples are stored after
// the reward exclusions and the minimum balance, and these figures are not.
//
// Limits (validated at start in config.ts as `cfg.holdersLimits`;
// `holdersLimits()` reads the same two names for a caller with no config;
// both optional):
//   HOLDERS_MAX_COINS_PER_TICK   (20)
//   HOLDERS_MAX_AGE_SECS         (3600)
import { PublicKey } from "@solana/web3.js";
import { devLockPda, earlyBuyersFromFile, holderBreakdown, type EarlyFile } from "@bop/sdk";
import type { TaskDeps } from "../keeper.js";
import { errorMessage } from "../log.js";
import { holdersRepoOf, type HolderStatsState } from "../repo-holders.js";
import { exclusionsFor, fetchTokenAccounts } from "../snapshot.js";

type Env = Record<string, string | undefined>;
function intEnv(env: Env, name: string, fallback: number, min: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be a whole number of at least ${min}`);
  return n;
}
export interface HoldersLimits {
  maxCoinsPerTick: number;
  maxAgeSecs: number;
}
export function holdersLimits(env: Env = process.env): HoldersLimits {
  return { maxCoinsPerTick: intEnv(env, "HOLDERS_MAX_COINS_PER_TICK", 20, 1), maxAgeSecs: intEnv(env, "HOLDERS_MAX_AGE_SECS", 3600, 1) };
}

export type HoldersDue =
  /** The coin has no figures yet. */
  | "never_measured"
  /** A trade was indexed after the stored figures were read. */
  | "traded"
  /** The stored figures are older than the age limit. */
  | "old"
  /** No trade since and a fresh row: no read. */
  | null;
/** Pure: the gate for one coin. `now` in unix seconds. */
export function holdersDue(s: Pick<HolderStatsState, "statsSlot" | "takenAt" | "newestTradeSlot">, now: number, maxAgeSecs: number): HoldersDue {
  if (s.statsSlot === null || s.takenAt === null) return "never_measured";
  if (s.newestTradeSlot !== null && s.newestTradeSlot > s.statsSlot) return "traded";
  if (now - s.takenAt >= maxAgeSecs) return "old";
  return null;
}
/** Pure: the coins one tick reads, in order: never measured first (by address), then the oldest figures first. */
export function pickHolders(states: readonly HolderStatsState[], now: number, limits: HoldersLimits): { mint: string; why: Exclude<HoldersDue, null> }[] {
  const due: { mint: string; why: Exclude<HoldersDue, null>; takenAt: number }[] = [];
  for (const s of states) {
    const why = holdersDue(s, now, limits.maxAgeSecs);
    if (why) due.push({ mint: s.mint, why, takenAt: s.takenAt ?? -1 });
  }
  due.sort((a, b) => a.takenAt - b.takenAt || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
  return due.slice(0, limits.maxCoinsPerTick).map(({ mint, why }) => ({ mint, why }));
}

/** A coin whose read failed is left alone for this long. */
const FAILED_PAUSE_SECS = 600;
/** Per repo (so per keeper): coins whose read failed, and the unix second they may be tried again. */
const pauses = new WeakMap<object, Map<string, number>>();

export interface HoldersTaskOptions {
  limits?: HoldersLimits;
  /** Unix seconds; a test passes its own clock. */
  now?: () => number;
}

/** The `holders` task. Capped per tick, sends nothing. */
export async function holders(deps: TaskDeps, opts: HoldersTaskOptions = {}): Promise<void> {
  const db = holdersRepoOf(deps.repo);
  // no database, or DRY_RUN: there is nowhere to write the figures, so the heavy read is not made either
  if (!db || !db.writable) return;
  const limits = opts.limits ?? deps.cfg.holdersLimits ?? holdersLimits();
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  let paused = pauses.get(deps.repo);
  if (!paused) pauses.set(deps.repo, (paused = new Map()));
  const at = now();
  const picked = pickHolders((await db.holderStates()).filter((s) => (paused.get(s.mint) ?? 0) <= at), at, limits);
  if (picked.length === 0) return;
  const all = deps.coins();
  const coins = new Map(all.map((c) => [c.mint.toBase58(), c]));
  // every inbox of this program is system-owned and can hold a coin that is another coin's quote (as in sampling)
  const inboxes = all.map((c) => c.vault.inbox.toBase58());
  const conn = deps.chain.connection;
  for (const { mint: key, why } of picked) {
    if (deps.stopping()) break;
    const coin = coins.get(key);
    if (!coin) continue;
    try {
      const stored = await deps.repo.getEarlyFile(key);
      if (!stored) continue; // the gate lists only coins with a window; a file that vanished is not replaced by a guess
      const file = JSON.parse(stored.body) as EarlyFile;
      const early = earlyBuyersFromFile(file);
      const programId = deps.cfg.programId;
      const mint = new PublicKey(key);
      const snap = await fetchTokenAccounts(conn, mint);
      const supply = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
      const exclude = exclusionsFor(programId, mint, { pool: coin.market?.pool ?? null, quoteMint: coin.market?.quoteMint ?? coin.vault.quote.mint }, [...deps.cfg.extraExcludedOwners, ...inboxes]);
      const v = coin.vault;
      // the launching wallet, the wallet the dev lock vests to, and the team wallets
      const insiders = new Set<string>([v.authority.toBase58(), v.creatorWallet.toBase58(), ...v.team.map((t) => t.wallet.toBase58())]);
      const figures = holderBreakdown(snap.rows, { supply, slot: snap.slot, exclude, devLock: devLockPda(programId, mint).toBase58(), insiders, early, ruleWindowSlots: v.sniperWindowSlots });
      await db.saveHolderStats(key, figures, now());
      deps.log.debug("holders figures written", { mint: key, why, slot: snap.slot, holders: figures.holders, tokenAccounts: snap.rows.length });
    } catch (e) {
      // a coin whose read keeps failing must not hold the front of the queue every tick
      paused.set(key, now() + FAILED_PAUSE_SECS);
      deps.log.error("holders figures failed for coin", { mint: key, error: errorMessage(e), retryInSecs: FAILED_PAUSE_SECS });
      await deps.repo.recordRun({ task: "holders", mint: key, status: "error", error: errorMessage(e), startedAt: new Date() }).catch(() => {});
    }
  }
}
