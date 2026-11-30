// F3, the early window.
//
// Two things live here, and `keeper.ts` calls both:
//
//  1. `early`, the task (every EARLY_INTERVAL_SECS, 30 s by default). Once a
//     coin's window has settled (the last slot of the window is finalized) it
//     reads the window's buys from the chain ONCE, writes `early_buyers` and
//     the published window file (`early_files`, served at
//     /early/<mint>.json), and stamps `coins.early_collected_at`. For every
//     coin: the holders figures show the first slots of any coin, and on a
//     coin with the rule the file is the public record of which buys do not
//     count. It sends nothing and signs nothing.
//
//  2. `earlyRound`, asked by the rewards task before every round of a coin
//     with the rule. It answers "not ready" (the round waits) until
//       - the slot the coin was created in is known,
//       - the window file is published,
//       - the trade history has caught up with the round's newest sample
//         (`tradesGate` in ./counted.ts),
//     and then hands back the weights `computeEarlyWeights` of @bop/sdk gives
//     for the counted buys. The rule's arithmetic is not here: it is the
//     SDK's, the same function the public verifier runs.
//
// The rule is applied by this keeper, not by the program: the program stores
// the window's length and nothing else.
//
// Limits (validated at start in config.ts as `cfg.earlyLimits`; `earlyLimits()`
// reads the same two names for a caller with no config; all optional):
//   EARLY_MAX_COINS_PER_TICK   windows read per tick                (5)
//   EARLY_MAX_SIGNATURES       most transactions of a curve or pool a
//                              window read may page through         (20000)
// A window that cannot be read (the node no longer serves the coin's first
// transactions, or the coin is older than the paging limit) is tried again
// later, with a growing pause, and never guessed. Until then the coin has no
// window file, no holders figures, and (with the rule) no reward round.
import { PublicKey } from "@solana/web3.js";
import {
  SNIPER_DISPLAY_SLOTS,
  buildEarlyFile,
  computeEarlyWeights,
  earlyExemptOwners,
  earlyWindowLastSlot,
  fetchEarlyBuyers,
  toHex,
  type EarlyConnection,
  type EpochFileEarly,
} from "@bop/sdk";
import type { TaskDeps } from "../keeper.js";
import { errorMessage } from "../log.js";
import { holdersRepoOf, type EarlyCandidate } from "../repo-holders.js";
import { countedBuysForRound, tradesGate } from "./counted.js";

type Env = Record<string, string | undefined>;
function intEnv(env: Env, name: string, fallback: number, min: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be a whole number of at least ${min}`);
  return n;
}
export interface EarlyLimits {
  maxCoinsPerTick: number;
  maxSignatures: number;
}
export function earlyLimits(env: Env = process.env): EarlyLimits {
  return { maxCoinsPerTick: intEnv(env, "EARLY_MAX_COINS_PER_TICK", 5, 1), maxSignatures: intEnv(env, "EARLY_MAX_SIGNATURES", 20_000, 1000) };
}

/** Slots a window read covers: the coin's own window, and never less than the fixed window the holders figures show for every coin. */
export function earlyReadSlots(sniperWindowSlots: number): number {
  return Math.max(SNIPER_DISPLAY_SLOTS, sniperWindowSlots);
}

export type EarlyCoinState =
  /** The window's last slot is not finalized yet: nothing is read. */
  | "window_open"
  /** The window can be read now. */
  | "ready";
/** Pure: where a coin with no window file stands, from its creation slot and the newest finalized slot. */
export function earlyCoinState(createdSlot: bigint, readSlots: number, finalizedSlot: bigint): EarlyCoinState {
  return finalizedSlot >= earlyWindowLastSlot(createdSlot, readSlots) ? "ready" : "window_open";
}

/** A failed read is tried again after this long, doubling up to the cap. */
const RETRY_BASE_MS = 5 * 60_000;
const RETRY_MAX_MS = 6 * 3_600_000;
/** Per repo (so per keeper): coins whose window read failed, and when to try again. */
const retries = new WeakMap<object, Map<string, { failures: number; notBefore: number }>>();
/** How many candidates one tick looks at before it picks the ones it reads. */
const CANDIDATE_PAGE = 500;

export interface EarlyTaskOptions {
  limits?: EarlyLimits;
  /** Milliseconds; a test passes its own clock. */
  nowMs?: () => number;
}

/** The `early` task. Capped per tick, sends nothing. */
export async function early(deps: TaskDeps, opts: EarlyTaskOptions = {}): Promise<void> {
  const db = holdersRepoOf(deps.repo);
  // no database, or DRY_RUN: there is nowhere to write a window, so nothing is read either
  if (!db || !db.writable) return;
  const limits = opts.limits ?? deps.cfg.earlyLimits ?? earlyLimits();
  const nowMs = opts.nowMs ?? Date.now;
  const waiting = await db.earlyCandidates(CANDIDATE_PAGE);
  if (waiting.length === 0) return;
  let failed = retries.get(deps.repo);
  if (!failed) retries.set(deps.repo, (failed = new Map()));
  const coins = new Map(deps.coins().map((c) => [c.mint.toBase58(), c]));
  const conn = deps.chain.connection;
  const finalized = BigInt(await conn.getSlot("finalized"));
  let read = 0;
  for (const cand of waiting) {
    if (read >= limits.maxCoinsPerTick || deps.stopping()) break;
    // a coin `discover` has not handed over (or no longer finds) is left for a later tick: its rule length is the vault's to say
    const coin = coins.get(cand.mint);
    if (!coin) continue;
    const pause = failed.get(cand.mint);
    if (pause && nowMs() < pause.notBefore) continue;
    const ruleSlots = coin.vault.sniperWindowSlots;
    const readSlots = earlyReadSlots(ruleSlots);
    if (earlyCoinState(cand.createdSlot, readSlots, finalized) !== "ready") continue;
    read += 1;
    try {
      const wrote = await readWindow(deps, cand, { ruleSlots, readSlots, quoteMint: coin.vault.quote.mint, maxSignatures: limits.maxSignatures });
      failed.delete(cand.mint);
      if (wrote) deps.log.info("early window read", { mint: cand.mint, ...wrote });
    } catch (e) {
      const failures = (pause?.failures ?? 0) + 1;
      const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
      failed.set(cand.mint, { failures, notBefore: nowMs() + wait });
      deps.log.warn("could not read this coin's early window; it has no window file yet and will be tried again", { mint: cand.mint, error: errorMessage(e), failures, retryInSecs: Math.round(wait / 1000) });
      await deps.repo.recordRun({ task: "early", mint: cand.mint, status: "error", error: errorMessage(e), startedAt: new Date(nowMs()) }).catch(() => {});
    }
  }
}

/** One coin: read the window at `finalized`, build the file, store both. Null when another keeper wrote it first. */
async function readWindow(deps: TaskDeps, cand: EarlyCandidate, o: { ruleSlots: number; readSlots: number; quoteMint: PublicKey; maxSignatures: number }): Promise<{ buyers: number; windowSlots: number; ruleSlots: number; commitment: string } | null> {
  const db = holdersRepoOf(deps.repo)!;
  const mint = new PublicKey(cand.mint);
  const programId = deps.cfg.programId;
  const exempt = earlyExemptOwners(programId, mint, o.quoteMint);
  const buyers = await fetchEarlyBuyers(deps.chain.connection as EarlyConnection, {
    programId,
    mint,
    createdSlot: cand.createdSlot,
    windowSlots: o.readSlots,
    quoteMint: o.quoteMint,
    exclude: new Set(exempt),
    commitment: "finalized",
    maxSignatures: o.maxSignatures,
  });
  const built = buildEarlyFile({ programId, mint, createdSlot: cand.createdSlot, createdSlotSource: cand.createdSlotSource, windowSlots: o.readSlots, ruleSlots: o.ruleSlots, exempt, buyers });
  const commitment = toHex(built.commitment);
  const wrote = await db.saveEarlyWindow(cand.mint, buyers, { commitment, body: built.body });
  return wrote ? { buyers: buyers.length, windowSlots: o.readSlots, ruleSlots: o.ruleSlots, commitment } : null;
}

/** One balance sample a round is about to weigh, as the keeper stored it (raw: the rule is applied when weighing, never on disk). */
export interface EarlyRoundSample {
  id: string;
  /** Slot the balances were read at. */
  slot: bigint;
  /** Wallet to balance, exclusions and the minimum balance already applied. */
  balances: ReadonlyMap<string, bigint>;
}
export interface EarlyRoundInput {
  mint: string;
  /** The coin's `sniper_window_slots`, 1 to 150. */
  windowSlots: number;
  /** The samples the average is taken over, oldest first. */
  window: readonly EarlyRoundSample[];
  /** The samples the floor is taken over; always contains the window. */
  lookback: readonly EarlyRoundSample[];
  /** The loyalty boost in force for this round (0 for a one-snapshot round). */
  boostBps: number;
}
/** One wallet's line of a version 2 round, as `computeEarlyWeights` of @bop/sdk gives it. */
export interface EarlyRoundWeight {
  /** Average balance over the window as sampled, before the rule. */
  avg: bigint;
  /** The part of it that counts: what the weight is taken from. */
  countable: bigint;
  floor: bigint;
  weight: bigint;
}
export type EarlyRoundResult =
  /** The round waits: the trades cursor is behind the newest sample, or the window has not been read yet. */
  | { ready: false; reason: string }
  /**
   * `weights` has a line for every wallet with coins that count: of each
   * balance, at most what the wallet bought itself after the window, less
   * what it sold after the window. A wallet with no line counts for nothing.
   * `early` goes into the round's published file as it is.
   */
  | { ready: true; early: EpochFileEarly; weights: ReadonlyMap<string, EarlyRoundWeight> };

/** The reasons a round waits. Fixed sentences with no numbers in them, so the keeper logs each once and not every pass. */
export const EARLY_WAIT = {
  noDatabase: "this keeper has no database to read the coin's trades from, so the coin's rounds wait",
  noSamples: "the round has no balance sample to weigh yet",
  unknownCoin: "the database does not know this coin yet",
  noCreatedSlot: "the slot this coin was created in has not been read yet",
  windowNotRead: "the coin's early window has not been read and published yet",
  badWindow: "the vault's early window is not 1 to 150 slots",
} as const;

/**
 * Asked by the rewards task before every round of a coin with the rule, for
 * fee rounds and dev-token rounds alike. The rule's arithmetic stays in one
 * place (`computeEarlyWeights` in @bop/sdk, which the public verifier uses
 * too): this function gathers the counted buys and calls it.
 */
export async function earlyRound(deps: TaskDeps, input: EarlyRoundInput): Promise<EarlyRoundResult> {
  const db = holdersRepoOf(deps?.repo);
  if (!db) return { ready: false, reason: EARLY_WAIT.noDatabase };
  if (!Number.isInteger(input.windowSlots) || input.windowSlots < 1 || input.windowSlots > 150) return { ready: false, reason: EARLY_WAIT.badWindow };
  if (input.window.length === 0) return { ready: false, reason: EARLY_WAIT.noSamples };
  const state = await db.earlyState(input.mint);
  if (!state) return { ready: false, reason: EARLY_WAIT.unknownCoin };
  if (state.createdSlot === null || state.createdSlot <= 0n || !state.createdSlotSource) return { ready: false, reason: EARLY_WAIT.noCreatedSlot };
  if (!state.collected) return { ready: false, reason: EARLY_WAIT.windowNotRead };

  // the last slot the balances of this round reflect
  let lastSlot = 0n;
  const wallets = new Set<string>();
  for (const s of [...input.window, ...input.lookback]) {
    if (s.slot > lastSlot) lastSlot = s.slot;
    for (const w of s.balances.keys()) wallets.add(w);
  }
  const mint = new PublicKey(input.mint);
  // the quote says which pool is the coin's own; it is the vault's to say, so a coin `discover` has not handed over waits
  const coin = deps.coins().find((c) => c.mint.equals(mint));
  if (!coin) return { ready: false, reason: EARLY_WAIT.unknownCoin };
  const gate = await tradesGate(deps.chain.connection, { mint, quoteMint: coin.vault.quote.mint, cursors: await db.tradeCursors(input.mint), sampleSlot: lastSlot });
  if (!gate.caughtUp) return { ready: false, reason: gate.reason };

  const counted = await countedBuysForRound(db, { mint: input.mint, createdSlot: state.createdSlot, windowSlots: input.windowSlots, lastSlot, wallets: [...wallets] });
  const weights = computeEarlyWeights(input.window.map((s) => s.balances), input.lookback.map((s) => s.balances), input.boostBps, counted);
  return {
    ready: true,
    early: { windowSlots: input.windowSlots, createdSlot: state.createdSlot.toString(), createdSlotSource: state.createdSlotSource, lastSlot: lastSlot.toString(), tradesThroughSlot: gate.throughSlot.toString() },
    weights,
  };
}
