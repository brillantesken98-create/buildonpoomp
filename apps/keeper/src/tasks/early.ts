// F3, the early window. A STUB ON PURPOSE (WP16): the task is registered in
// the keeper's task list and the rewards task already asks `earlyRound` before
// it cuts a round for a coin with the rule, so the package that builds the
// real thing (WP21) only fills in the two functions below. It may add files
// beside this one (`counted.ts`, `../repo-holders.ts`) but needs no edit in
// `keeper.ts`.
//
// What the finished task does (PLAN section 8): once a coin's window has
// settled it reads the window's buys once, writes `early_buyers` and the
// window file. It sends nothing and signs nothing.
//
// Until then: `early` does nothing, and `earlyRound` answers "not ready", so a
// coin whose launch set a window gets NO reward round from this keeper. That
// is the honest state: a round cut without the rule would pay coins the
// coin's own rules say do not count.
import type { EpochFileEarly } from "@bop/sdk";
import type { TaskDeps } from "../keeper.js";

/** The `early` task. Capped per tick, sends nothing. */
export async function early(_deps: TaskDeps): Promise<void> {
  // WP21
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

/**
 * Asked by the rewards task before every round of a coin with the rule, for
 * fee rounds and dev-token rounds alike. The rule's arithmetic stays in one
 * place (`computeEarlyWeights` in @bop/sdk, which the public verifier uses
 * too): this function gathers the counted buys and calls it.
 */
export async function earlyRound(_deps: TaskDeps, _input: EarlyRoundInput): Promise<EarlyRoundResult> {
  return { ready: false, reason: "the early-window reader is not part of this build yet, so this coin's rounds wait" };
}
