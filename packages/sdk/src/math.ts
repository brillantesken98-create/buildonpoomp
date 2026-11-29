// Pure arithmetic that mirrors the on-chain program (programs/vault/src).
// Everything is bigint quote units (lamports for SOL) / coin base units; nothing here touches the network.
import {
  BPS_DENOMINATOR,
  CURVE_MARKET_CAP_SUPPLY,
  IMPACT_CAP_FEE_DIVISOR,
  LAMPORTS_PER_SOL,
  MAX_AMM_BUYBACK_IMPACT_BPS,
  MAX_BUYBACK_IMPACT_BPS,
  MAX_BUYBACK_INTERVAL_SECS,
  MAX_BUYBACK_SLIPPAGE_BPS,
  MAX_DEV_LOCK_SECS,
  MIN_BUYBACK_FILL_BPS,
  MIN_BUYBACK_INTERVAL_SECS,
  MIN_BUYBACK_MAX_SPEND_LAMPORTS,
  MIN_BUYBACK_SLIPPAGE_BPS,
  MIN_BUYBACK_SPEND_LAMPORTS,
  FIXED_SUPPLY,
  MAX_CONFIRM_SECS,
  MAX_DEV_RELEASE_BPS,
  MAX_LOYALTY_LOOKBACK_SECS,
  MAX_MILESTONES,
  MAX_TEAM,
  MILESTONE_INTERVAL_SECS,
  MIN_CONFIRM_SECS,
  MIN_CONFIRM_SECS_DEV,
  MIN_ELIGIBLE_BALANCE_CEIL,
  MIN_ELIGIBLE_BALANCE_FLOOR,
  MIN_LOYALTY_LOOKBACK_SECS,
  PUMP_NAME_MAX_BYTES,
  PUMP_SYMBOL_MAX_BYTES,
  PUMP_URI_MAX_BYTES,
  SEED_MAX_SPEND_DIVISOR,
  SEED_MIN_SPEND_DIVISOR,
  // version 3
  DEV_VEST_START,
  MAX_REWARDS_STALL_SECS,
  MAX_SNIPER_WINDOW_SLOTS,
  MAX_TRIAL_SECS,
  MIN_GRAD_VEST_SECS,
  MIN_REWARDS_STALL_SECS,
  MIN_TRIAL_SECS,
  REWARDS_STALL_FLOOR_LAMPORTS,
  REWARDS_STALL_FLOOR_SEED_DIVISOR,
  STALL_RESET_DIVISOR,
  TRIAL_COMMIT_WINDOW_SECS,
  TRIAL_STATE,
} from "./constants.js";

export const minBig = (...v: bigint[]): bigint => v.reduce((a, b) => (b < a ? b : a));
export const maxBig = (...v: bigint[]): bigint => v.reduce((a, b) => (b > a ? b : a));

/** "0.5" or 0.5 SOL to lamports, without floating-point drift. Rejects negatives, exponents and more than 9 decimals. */
export function solToLamports(sol: number | string): bigint {
  const text = typeof sol === "number" ? (Number.isFinite(sol) ? sol.toFixed(9) : "x") : sol.trim();
  const m = /^(\d+)(?:\.(\d{0,9}))?$|^\.(\d{1,9})$/.exec(text);
  if (!m) throw new Error(`not a SOL amount: ${String(sol)}`);
  const whole = BigInt(m[1] ?? "0");
  const frac = (m[2] ?? m[3] ?? "").padEnd(9, "0");
  return whole * LAMPORTS_PER_SOL + BigInt(frac || "0");
}

/** Lamports as a decimal SOL string with no trailing zeros ("1.5", "0.000005"). */
export function lamportsToSol(lamports: bigint): string {
  const neg = lamports < 0n;
  const v = neg ? -lamports : lamports;
  const frac = (v % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${v / LAMPORTS_PER_SOL}${frac ? `.${frac}` : ""}`;
}

// ---- fee split -----------------------------------------------------------------
export interface Split {
  buybackBps: number;
  holdersBps: number;
  creatorBps: number;
  reserveBps: number;
}
export interface SplitRules {
  /** Taken first, from the whole amount. */
  platformFeeBps: number;
  /** The four shares of what is left after the platform fee (the split in force). They sum to 10000. */
  split: Split;
  /** Basis points of each team member, summing to 10000. Default: one member with everything. */
  teamBps?: readonly number[];
  /** Share of the reserve that goes straight to buybacks: the fired milestones' cumulative release (10000 after the deadline or on a detached vault). Default 0. */
  reserveCumBps?: number;
  /** F5: `vault.trialState` (`TRIAL_STATE`). Default off, which is what every version 2 vault reads. */
  trialState?: number;
  /** F7: `vault.heldExpired`, the bit set per team slot whose claim link expired. Default 0. */
  heldExpired?: number;
}
export interface FeeSplit {
  platform: bigint;
  /** The buyback share alone; `reserveToBuyback` and `creatorRedirected` are added to the buyback bucket on top. */
  buyback: bigint;
  holders: bigint;
  /** Sum of `team`: what the team members are credited. 0 while a hold runs or after it was forfeited. */
  creator: bigint;
  team: bigint[];
  /** What stays in the burn reserve. */
  reserve: bigint;
  /** The part of the reserve share released at once to the buyback bucket. */
  reserveToBuyback: bigint;
  /** F5: the creator share held by a running hold. */
  toTrialEscrow: bigint;
  /** F5 / F7: creator share sent to buy and burn instead, because the hold was forfeited or a slot's claim link expired. */
  creatorRedirected: bigint;
  /** Rounding remainder. It stays unbooked and is part of the next collection. */
  dust: bigint;
  /** Everything booked: platform + buyback + holders + creator + reserve + reserveToBuyback + toTrialEscrow + creatorRedirected. */
  booked: bigint;
}

/**
 * What the program's `allocate` books for `fresh` unbooked quote units. Each
 * share is rounded down. The creator share has one routing order, the same as
 * the program's: a forfeited hold sends all of it to buy and burn, a running
 * hold holds all of it, and otherwise it goes per team member, with a member
 * whose claim link expired booking to buy and burn instead.
 */
export function splitFees(fresh: bigint, r: SplitRules): FeeSplit {
  if (fresh < 0n) throw new Error("fresh must not be negative");
  const platform = (fresh * BigInt(r.platformFeeBps)) / BPS_DENOMINATOR;
  const rest = fresh - platform;
  const buyback = (rest * BigInt(r.split.buybackBps)) / BPS_DENOMINATOR;
  const holders = (rest * BigInt(r.split.holdersBps)) / BPS_DENOMINATOR;
  const creatorShare = (rest * BigInt(r.split.creatorBps)) / BPS_DENOMINATOR;
  const reserveShare = (rest * BigInt(r.split.reserveBps)) / BPS_DENOMINATOR;
  const state = r.trialState ?? TRIAL_STATE.off;
  const heldExpired = r.heldExpired ?? 0;
  const bps = r.teamBps ?? [10_000];
  let team = bps.map(() => 0n);
  let toTrialEscrow = 0n;
  let creatorRedirected = 0n;
  if (state === TRIAL_STATE.walked || state === TRIAL_STATE.lapsed) {
    creatorRedirected = creatorShare;
  } else if (state === TRIAL_STATE.running) {
    toTrialEscrow = creatorShare;
  } else {
    team = bps.map((b, i) => {
      const credit = (creatorShare * BigInt(b)) / BPS_DENOMINATOR;
      if ((heldExpired & (1 << i)) !== 0) {
        creatorRedirected += credit;
        return 0n;
      }
      return credit;
    });
  }
  const creator = team.reduce((x, y) => x + y, 0n);
  const cum = BigInt(Math.min(r.reserveCumBps ?? 0, 10_000));
  const reserveToBuyback = (reserveShare * cum) / BPS_DENOMINATOR;
  const booked = platform + buyback + holders + creator + reserveShare + toTrialEscrow + creatorRedirected;
  return { platform, buyback, holders, creator, team, reserve: reserveShare - reserveToBuyback, reserveToBuyback, toTrialEscrow, creatorRedirected, dust: fresh - booked, booked };
}

/**
 * Effective share of every collected unit, in basis points of the total
 * (platform fee included). With a hold running or forfeited the creator share
 * is shown where it actually goes, so a panel never promises the team money
 * the program is sending elsewhere.
 */
export function effectiveShares(r: Pick<SplitRules, "platformFeeBps" | "split" | "trialState">) {
  const after = 10_000 - r.platformFeeBps;
  const scale = (b: number) => (b * after) / 10_000;
  const state = r.trialState ?? TRIAL_STATE.off;
  const creator = scale(r.split.creatorBps);
  const forfeited = state === TRIAL_STATE.walked || state === TRIAL_STATE.lapsed;
  return {
    platformBps: r.platformFeeBps,
    buybackBps: scale(r.split.buybackBps) + (forfeited ? creator : 0),
    holdersBps: scale(r.split.holdersBps),
    creatorBps: state === TRIAL_STATE.running || forfeited ? 0 : creator,
    /** F5: the creator share a running hold is keeping. */
    heldBps: state === TRIAL_STATE.running ? creator : 0,
    reserveBps: scale(r.split.reserveBps),
  };
}

const isBps = (n: number) => Number.isInteger(n) && n >= 0 && n <= 10_000;

/** One split: four whole basis-point shares summing to 10000. */
export function validateSplit(s: Split, label = "the split"): string[] {
  const parts = [s.buybackBps, s.holdersBps, s.creatorBps, s.reserveBps];
  if (parts.some((p) => !isBps(p))) return [`${label}: each share must be a whole number of basis points between 0 and 10000`];
  const sum = parts.reduce((x, y) => x + y, 0);
  return sum === 10_000 ? [] : [`${label}: the shares must sum to 10000 basis points, got ${sum}`];
}

export interface RulesInput {
  splits: readonly [Split, Split];
  /** 0 SOL, 1 USDC, 2 quote-control token, 3 pump.fun coin. */
  quoteKind: number;
  /** In quote units. */
  buybackMaxSpend: bigint;
  buybackMinIntervalSecs: number;
  buybackMaxSlippageBps: number;
  /** F1: 0 (the default) for no stall fallback, else MIN to MAX_REWARDS_STALL_SECS. */
  rewardsStallSecs?: number;
}

/** The split, buyback and stall-rule checks of the program's `validate_rules`. Returns one message per problem; empty means valid. */
export function validateRules(r: RulesInput): string[] {
  const out = [...validateSplit(r.splits[0], "split while on the bonding curve"), ...validateSplit(r.splits[1], "split after graduation")];
  if (r.quoteKind === 0 && r.buybackMaxSpend < MIN_BUYBACK_MAX_SPEND_LAMPORTS) out.push(`buyback per-call maximum must be at least ${MIN_BUYBACK_MAX_SPEND_LAMPORTS} lamports`);
  if (r.quoteKind !== 0 && r.buybackMaxSpend <= 0n) out.push("buyback per-call maximum must be more than 0");
  if (!Number.isInteger(r.buybackMaxSlippageBps) || r.buybackMaxSlippageBps < MIN_BUYBACK_SLIPPAGE_BPS || r.buybackMaxSlippageBps > MAX_BUYBACK_SLIPPAGE_BPS)
    out.push(`buyback slippage must be ${MIN_BUYBACK_SLIPPAGE_BPS} to ${MAX_BUYBACK_SLIPPAGE_BPS} basis points`);
  if (!Number.isInteger(r.buybackMinIntervalSecs) || r.buybackMinIntervalSecs < MIN_BUYBACK_INTERVAL_SECS || r.buybackMinIntervalSecs > MAX_BUYBACK_INTERVAL_SECS)
    out.push(`buyback interval must be ${MIN_BUYBACK_INTERVAL_SECS} to ${MAX_BUYBACK_INTERVAL_SECS} seconds`);
  if ((r.quoteKind === 2 || r.quoteKind === 3) && r.splits.some((x) => x.reserveBps > 0)) out.push("a burn reserve is not available on a custom pair");
  out.push(...validateRewardsStall(r.rewardsStallSecs ?? 0));
  return out;
}

/** F1: the stall period is 0 (off) or MIN to MAX_REWARDS_STALL_SECS, in whole seconds. */
export function validateRewardsStall(secs: number): string[] {
  if (secs === 0) return [];
  if (!Number.isInteger(secs) || secs < MIN_REWARDS_STALL_SECS || secs > MAX_REWARDS_STALL_SECS)
    return [`the holder-reward fallback must be 0 (off) or ${MIN_REWARDS_STALL_SECS} to ${MAX_REWARDS_STALL_SECS} seconds`];
  return [];
}

// ---- pump.fun coin text (P0.2) --------------------------------------------------
export interface CoinTextProblem {
  field: "name" | "symbol" | "uri";
  /** UTF-8 bytes the value takes. */
  bytes: number;
  max: number;
}
const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
/**
 * pump.fun's limits on a coin's name, ticker and metadata URI, counted in
 * UTF-8 bytes (one emoji is several). One row per value that is too long; an
 * empty list means the three fit. Emptiness is checked by the launch builder,
 * not here.
 */
export function validateCoinText(p: { name: string; symbol: string; uri: string }): CoinTextProblem[] {
  const limits: [CoinTextProblem["field"], string, number][] = [
    ["name", p.name, PUMP_NAME_MAX_BYTES],
    ["symbol", p.symbol, PUMP_SYMBOL_MAX_BYTES],
    ["uri", p.uri, PUMP_URI_MAX_BYTES],
  ];
  return limits.filter(([, value, max]) => utf8Bytes(value) > max).map(([field, value, max]) => ({ field, bytes: utf8Bytes(value), max }));
}
/** "name is 41 bytes, pump.fun allows 32" per problem, for an error message or a form. */
export const coinTextProblemMessage = (p: CoinTextProblem): string => `${p.field} is ${p.bytes} bytes, pump.fun allows ${p.max}`;

// ---- dev buy size (P0.3) --------------------------------------------------------
/** The spend whose net amount (after `feeBps`) is at least `net`, rounded up. */
const grossUp = (net: bigint, feeBps: bigint): bigint => (net * (BPS_DENOMINATOR + feeBps) + BPS_DENOMINATOR - 1n) / BPS_DENOMINATOR;
/**
 * Largest dev buy, in quote units, that still leaves the bonding curve open:
 * one unit under the gross cost of everything a fresh curve has for sale.
 * `buy_exact_quote_in_v3` no longer fails on a buy larger than the curve, it
 * completes the curve inside the launch transaction (pump.fun's synthetic
 * migration), and the program refuses that (`DevBuyCompletesCurve`).
 *
 * `feeBps` is the whole trade fee of the fresh curve (lp + protocol + creator).
 * Measured against pump.fun's own quote code on the local mainnet snapshot:
 * at this amount the curve keeps a few thousand base units, and a spend about
 * ten units higher completes it, so the cap never allows completion.
 */
export function maxDevBuy(q: { initialVirtualToken: bigint; initialRealToken: bigint; seed: bigint }, feeBps: bigint): bigint {
  const cost = curveRemainingCost({ virtualToken: q.initialVirtualToken, virtualQuote: q.seed, realToken: q.initialRealToken });
  const max = grossUp(cost, feeBps) - 1n;
  return max > 0n ? max : 0n;
}

/**
 * The dev lock's schedule, as `init_vault` checks it. `vestStart` 1 (F6: the
 * clock starts at the graduation latch) needs a dev buy and a cliff plus
 * vesting of at least MIN_GRAD_VEST_SECS, so "it releases from graduation"
 * can never mean "all of it the moment the coin graduates".
 */
export function validateDevLock(cliffSecs: number, vestingSecs: number, o: { vestStart?: number; hasDevBuy?: boolean } = {}): string[] {
  const ok = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_DEV_LOCK_SECS;
  const out: string[] = [];
  if (!ok(cliffSecs) || !ok(vestingSecs)) out.push(`cliff and vesting must be whole seconds between 0 and ${MAX_DEV_LOCK_SECS}`);
  const vestStart = o.vestStart ?? DEV_VEST_START.buy;
  if (vestStart !== DEV_VEST_START.buy && vestStart !== DEV_VEST_START.graduation) out.push("the dev lock's clock starts at the dev buy (0) or at graduation (1)");
  else if (vestStart === DEV_VEST_START.graduation) {
    if (o.hasDevBuy === false) out.push("starting the dev lock's clock at graduation needs a dev buy");
    if (ok(cliffSecs) && ok(vestingSecs) && cliffSecs + vestingSecs < MIN_GRAD_VEST_SECS)
      out.push(`with the clock starting at graduation, cliff plus vesting must be at least ${MIN_GRAD_VEST_SECS} seconds`);
  }
  return out;
}

/**
 * F3: 1 to 8 distinct wallets (base58) whose basis points sum to 10000. A row
 * may be a held slot (F7: `{ held: true }`), which the launch builder turns
 * into that slot's HeldShare address; a held row carries no wallet here, so
 * the "twice in the team" and zero-address checks skip it and the program's
 * own `validate_rules` does the rest with the account in hand.
 */
export function validateTeam(team: readonly { wallet?: string; held?: boolean; bps: number }[]): string[] {
  const out: string[] = [];
  if (team.length < 1 || team.length > MAX_TEAM) return [`the team needs 1 to ${MAX_TEAM} wallets`];
  if (team.some((t) => !isBps(t.bps))) out.push("each team share must be a whole number of basis points between 0 and 10000");
  const sum = team.reduce((x, t) => x + t.bps, 0);
  if (sum !== 10_000) out.push(`the team shares must sum to 10000 basis points, got ${sum}`);
  if (team.some((t) => !t.held && !t.wallet)) out.push("a team row has neither a wallet nor a claim link");
  const wallets = team.filter((t) => !t.held && t.wallet).map((t) => t.wallet!);
  if (new Set(wallets).size !== wallets.length) out.push("a wallet appears twice in the team");
  if (wallets.some((w) => w === "11111111111111111111111111111111")) out.push("a team wallet is the zero address");
  return out;
}

export interface MilestoneInput {
  /** Price x 1,000,000,000 coins, in quote units. */
  threshold: bigint;
  reserveReleaseBps: number;
  devReleaseBps: number;
}
export interface MilestoneTableInput {
  items: readonly MilestoneInput[];
  confirmSecs: number;
  quoteKind: number;
  hasDevBuy: boolean;
  splits: readonly [Split, Split];
  /** Production limits unless the caller is on a test build. */
  limits?: { intervalSecs: number; minConfirmSecs: number; minConfirmSecsDev: number; maxConfirmSecs: number };
}
/** The milestone table checks `init_vault` makes (V2 spec 6.2). The two floors against the seed and the graduation market cap are checked at binding: see `milestoneFloors`. */
export function validateMilestones(t: MilestoneTableInput): string[] {
  const out: string[] = [];
  const lim = t.limits ?? { intervalSecs: MILESTONE_INTERVAL_SECS, minConfirmSecs: MIN_CONFIRM_SECS, minConfirmSecsDev: MIN_CONFIRM_SECS_DEV, maxConfirmSecs: MAX_CONFIRM_SECS };
  const hasReserve = t.splits.some((s) => s.reserveBps > 0);
  if (t.items.length === 0) {
    if (hasReserve) out.push("a burn reserve share needs at least one milestone");
    return out;
  }
  if (t.quoteKind !== 0 && t.quoteKind !== 1) return ["milestones are available on SOL and USDC coins only"];
  if (t.items.length > MAX_MILESTONES) out.push(`at most ${MAX_MILESTONES} milestones`);
  let prev = 0n;
  let dev = 0;
  let res = 0;
  for (const [i, m] of t.items.entries()) {
    if (m.threshold <= prev) out.push(`milestone ${i + 1}: thresholds must be above zero and strictly ascending`);
    prev = m.threshold;
    if (!isBps(m.reserveReleaseBps) || !isBps(m.devReleaseBps)) out.push(`milestone ${i + 1}: shares must be whole basis points`);
    if (m.devReleaseBps > MAX_DEV_RELEASE_BPS) out.push(`milestone ${i + 1}: at most ${MAX_DEV_RELEASE_BPS} bps (25%) of the dev tokens per milestone`);
    dev += m.devReleaseBps;
    res += m.reserveReleaseBps;
  }
  if (dev > 10_000) out.push("the dev-token shares of all milestones sum to more than 10000 bps");
  if (res > 10_000) out.push("the burn-reserve shares of all milestones sum to more than 10000 bps");
  if (dev > 0 && !t.hasDevBuy) out.push("dev-token milestones need a dev buy");
  const min = dev > 0 ? lim.minConfirmSecsDev : lim.minConfirmSecs;
  if (!Number.isInteger(t.confirmSecs) || t.confirmSecs % lim.intervalSecs !== 0 || t.confirmSecs < min || t.confirmSecs > lim.maxConfirmSecs)
    out.push(`the confirmation time must be a multiple of ${lim.intervalSecs} seconds between ${min} and ${lim.maxConfirmSecs}`);
  return out;
}
/** Graduation reading of a fresh curve: where the price x 1e9 coins stands when the curve completes. */
export function gradCapOf(c: { virtualToken: bigint; virtualQuote: bigint; realToken: bigint }): bigint {
  const vtEnd = c.virtualToken - c.realToken;
  if (vtEnd <= 0n) return 0n;
  const vqEnd = (c.virtualQuote * c.virtualToken) / vtEnd;
  return (vqEnd * FIXED_SUPPLY) / vtEnd;
}
/** The two binding floors: the first threshold must be at least 2 x seed, every dev-token threshold at least 1.5 x the graduation reading. */
export function milestoneFloors(seed: bigint, gradCap: bigint): { firstThresholdMin: bigint; devThresholdMin: bigint } {
  return { firstThresholdMin: 2n * seed, devThresholdMin: (gradCap * 3n + 1n) / 2n };
}

export interface LoyaltyInput {
  loyaltyMode: number;
  loyaltyBoostBps: number;
  loyaltyLookbackSecs: number;
  minEligibleBalance: bigint;
  devHasShares: boolean;
}
export function validateLoyalty(l: LoyaltyInput): string[] {
  const out: string[] = [];
  if (l.loyaltyMode !== 0 && l.loyaltyMode !== 1) out.push("loyalty mode must be 0 or 1");
  if (!isBps(l.loyaltyBoostBps)) out.push("the loyalty boost must be 0 to 10000 basis points");
  if (!(l.loyaltyMode === 0 && l.loyaltyBoostBps === 0 && l.loyaltyLookbackSecs === 0) && (!Number.isInteger(l.loyaltyLookbackSecs) || l.loyaltyLookbackSecs < MIN_LOYALTY_LOOKBACK_SECS || l.loyaltyLookbackSecs > MAX_LOYALTY_LOOKBACK_SECS))
    out.push(`the loyalty lookback must be ${MIN_LOYALTY_LOOKBACK_SECS} to ${MAX_LOYALTY_LOOKBACK_SECS} seconds (1 to 30 days)`);
  if (l.minEligibleBalance === 0n) {
    if (l.loyaltyMode !== 0 || l.devHasShares) out.push("a minimum eligible balance is required with loyalty weighting or dev-token milestones");
  } else if (l.minEligibleBalance < MIN_ELIGIBLE_BALANCE_FLOOR || l.minEligibleBalance > MIN_ELIGIBLE_BALANCE_CEIL) out.push("the minimum eligible balance must be 10,000 to 1,000,000 coins");
  return out;
}

// ---- buyback bounds --------------------------------------------------------------
export interface PumpFees {
  lpBps: bigint;
  protocolBps: bigint;
  creatorBps: bigint;
}
export const totalFeeBps = (f: PumpFees) => f.lpBps + f.protocolBps + f.creatorBps;
export const nonLpFeeBps = (f: PumpFees) => f.protocolBps + f.creatorBps;

/**
 * Lowest `min_tokens_out` the program accepts for spending `spend`: the
 * constant-product quote at the given reserves, less pump's trade fee, less the
 * slippage tolerance. Same integer arithmetic as the program's `min_out_floor`.
 */
export function minOutFloor(tokenReserves: bigint, quoteReserves: bigint, spend: bigint, feeBps: bigint, slippageBps: bigint): bigint {
  if (quoteReserves + spend <= 0n) throw new Error("empty reserves");
  const quote = (tokenReserves * spend) / (quoteReserves + spend);
  let keep = BPS_DENOMINATOR - feeBps - slippageBps;
  if (keep < 0n) keep = 0n;
  return (quote * keep) / BPS_DENOMINATOR;
}

/**
 * The creator share the program's impact cap assumes: an unlocked vault counts
 * as 100% (its rules can still change before a sandwich's fees are collected);
 * a locked one uses the graduated split after the latch and the larger of the
 * two splits before it.
 */
export function capCreatorShare(v: { locked: boolean; graduated: boolean; splits: readonly [Split, Split] | readonly Split[] }): bigint {
  if (!v.locked) return BPS_DENOMINATOR;
  if (v.graduated) return BigInt(v.splits[1]!.creatorBps);
  return BigInt(Math.max(v.splits[0]!.creatorBps, v.splits[1]!.creatorBps));
}

/**
 * Fee awareness (V2 spec 5.3). `fees` is pump.fun's schedule view, `coinRate`
 * the coin's own stored creator rate (0 = schedule). Returns the fee the
 * min-out floor assumes (bps) and the impact cap in hundredths of a basis point.
 */
export function feeAwareness(fees: PumpFees, coinRate: bigint, creatorShareBps: bigint, venue: "curve" | "pool"): { feeForFloorBps: bigint; capCentiBps: bigint } {
  const hi = maxBig(fees.creatorBps, coinRate);
  const lo = coinRate === 0n ? fees.creatorBps : minBig(fees.creatorBps, coinRate);
  const notReturned = maxBig(BPS_DENOMINATOR - creatorShareBps, 0n);
  const feeCenti = fees.protocolBps * 100n + (lo * notReturned) / 100n;
  const max = (venue === "curve" ? MAX_BUYBACK_IMPACT_BPS : MAX_AMM_BUYBACK_IMPACT_BPS) * 100n;
  return { feeForFloorBps: fees.lpBps + fees.protocolBps + hi, capCentiBps: minBig(feeCenti / IMPACT_CAP_FEE_DIVISOR, max) };
}

export interface CurveReserves {
  virtualToken: bigint;
  virtualQuote: bigint;
  realToken: bigint;
}
/** Market cap pump's fee tiers are keyed on, for a bonding curve. */
export const curveMarketCap = (c: Pick<CurveReserves, "virtualToken" | "virtualQuote">) => (c.virtualQuote * CURVE_MARKET_CAP_SUPPLY) / c.virtualToken;
/** Market cap pump's fee tiers are keyed on, for a pool (effective quote reserves, the mint's current supply). */
export const poolMarketCap = (baseReserves: bigint, quoteReserves: bigint, mintSupply: bigint) => (quoteReserves * mintSupply) / baseReserves;
/** Quote (before fees) that buys everything the curve still has for sale. */
export function curveRemainingCost(c: CurveReserves): bigint {
  const left = c.virtualToken - c.realToken;
  if (left <= 0n) throw new Error("invalid bonding curve");
  return (c.virtualQuote * c.realToken) / left;
}

export interface BuybackLimits {
  locked: boolean;
  graduated: boolean;
  splits: readonly [Split, Split];
  /** 0 = SOL. */
  quote: { kind: number };
  seed: bigint;
  buybackAmount: bigint;
  buybackMaxSpend: bigint;
  buybackMaxSlippageBps: number;
}
export interface BuybackPlan {
  venue: "curve" | "pool";
  fees: PumpFees;
  /** The impact cap in hundredths of a basis point of the quote reserves. */
  capCentiBps: bigint;
  impactCap: bigint;
  /** Fee (bps) the program's min-out floor assumes. */
  feeForFloorBps: bigint;
  /** Curve only: spend must stay below this. */
  toComplete: bigint | null;
  /** The most one call may spend right now, in quote units. */
  allowed: bigint;
  /** The least one call may spend (90% of `allowed`). */
  minSpend: bigint;
  /** The program's minimum spend: 0.001 SOL, or seed / 30000 for a token quote. */
  minCallSpend: bigint;
  /** False when the bucket or the venue allows less than `minCallSpend`. */
  available: boolean;
  /** The program's floor for `min_tokens_out` at a given spend (vault slippage). */
  floor: (spend: bigint) => bigint;
  /** `min_tokens_out` for a tighter slippage (clamped to the vault's own tolerance, which is the loosest the program accepts). */
  minTokensOut: (spend: bigint, slippageBps: number) => bigint;
}

/** The program's per-call minimum and maximum buyback spend for this vault. */
export function buybackSpendBounds(v: Pick<BuybackLimits, "quote" | "seed" | "buybackMaxSpend">): { min: bigint; max: bigint } {
  if (v.quote.kind === 0) return { min: MIN_BUYBACK_SPEND_LAMPORTS, max: v.buybackMaxSpend };
  return { min: maxBig(v.seed / SEED_MIN_SPEND_DIVISOR, 1n), max: maxBig(v.buybackMaxSpend, v.seed / SEED_MAX_SPEND_DIVISOR) };
}

function plan(venue: "curve" | "pool", tokenRes: bigint, quoteRes: bigint, toComplete: bigint | null, fees: PumpFees, coinRate: bigint, v: BuybackLimits): BuybackPlan {
  const { feeForFloorBps, capCentiBps } = feeAwareness(fees, coinRate, capCreatorShare(v), venue);
  const impactCap = (quoteRes * capCentiBps) / (BPS_DENOMINATOR * 100n);
  const bounds = buybackSpendBounds(v);
  let allowed = minBig(v.buybackAmount, bounds.max, impactCap);
  if (toComplete !== null) allowed = minBig(allowed, toComplete - 1n);
  if (allowed < 0n) allowed = 0n;
  const vaultSlip = BigInt(v.buybackMaxSlippageBps);
  return {
    venue,
    fees,
    capCentiBps,
    impactCap,
    feeForFloorBps,
    toComplete,
    allowed,
    minSpend: (allowed * MIN_BUYBACK_FILL_BPS) / BPS_DENOMINATOR,
    minCallSpend: bounds.min,
    available: v.buybackAmount >= bounds.min && allowed >= bounds.min,
    floor: (spend) => minOutFloor(tokenRes, quoteRes, spend, feeForFloorBps, vaultSlip),
    minTokensOut: (spend, slippageBps) => {
      const s = minBig(BigInt(Math.max(0, Math.trunc(slippageBps))), vaultSlip);
      const out = minOutFloor(tokenRes, quoteRes, spend, feeForFloorBps, s);
      return out > 0n ? out : 1n;
    },
  };
}

/** Everything the program derives for a bonding-curve buyback, from the same inputs. `fees` must be fetched with the coin's quote mint. */
export function curveBuybackPlan(curve: CurveReserves & { creatorFeeBps?: bigint }, fees: PumpFees, vault: BuybackLimits): BuybackPlan {
  return plan("curve", curve.virtualToken, curve.virtualQuote, curveRemainingCost(curve), fees, curve.creatorFeeBps ?? 0n, vault);
}
/** The same for the canonical PumpSwap pool. `quoteReserves` = pool quote token account + the pool's (signed) virtual quote reserves; `coinRate` = the pool's own creator fee rate. */
export function poolBuybackPlan(baseReserves: bigint, quoteReserves: bigint, fees: PumpFees, vault: BuybackLimits, coinRate: bigint = 0n): BuybackPlan {
  if (baseReserves <= 0n || quoteReserves <= 0n) throw new Error("invalid pool reserves");
  return plan("pool", baseReserves, quoteReserves, null, fees, coinRate, vault);
}

/**
 * Picks the spend of one buyback chunk. The program only accepts a spend
 * between 90% and 100% of what the limits allow, so the randomness lives in
 * that band (and in when the keeper cranks). `rand` returns a number in [0, 1).
 */
export function chooseBuybackSpend(p: Pick<BuybackPlan, "allowed" | "minSpend" | "available">, rand: () => number = Math.random): bigint | null {
  if (!p.available) return null;
  const span = p.allowed - p.minSpend;
  const r = Math.min(Math.max(rand(), 0), 0.999999999);
  const spend = p.minSpend + (span * BigInt(Math.floor(r * 1_000_000))) / 1_000_000n;
  return minBig(maxBig(spend, p.minSpend, 1n), p.allowed);
}

// ---- dev lock ---------------------------------------------------------------------
export interface DevLock {
  devBuyDone: boolean;
  devLockStartTs: bigint;
  devCliffSecs: bigint;
  devVestingSecs: bigint;
  devLockedTokens: bigint;
  /** Carved out for holders (F5); never vests to the creator. Default 0. */
  devHolderAllocTokens?: bigint;
  devReleasedTokens: bigint;
  /** F6: 0 (the default, and every version 2 vault) the dev buy, 1 the graduation latch. */
  devVestStart?: number;
  /** F6: needed in mode 1. Default false. */
  graduated?: boolean;
  /** F6: when the latch was set. Default 0. */
  graduatedAt?: bigint;
}
/**
 * F6: when the creator portion's clock starts, or null when it has not
 * started. Mode 0 (version 2's behaviour) is the dev buy; mode 1 is the
 * graduation latch, and never earlier than the dev buy.
 */
export function devClockStart(v: DevLock): bigint | null {
  if (!v.devBuyDone) return null;
  if ((v.devVestStart ?? 0) === DEV_VEST_START.graduation) {
    if (!v.graduated) return null;
    return maxBig(v.graduatedAt ?? 0n, v.devLockStartTs);
  }
  return v.devLockStartTs;
}
/** Dev tokens vested to the creator at `now` (unix seconds): nothing before the cliff ends, then linear over the vesting time, on the creator portion only. */
export function devVested(v: DevLock, now: bigint): bigint {
  const portion = v.devLockedTokens - (v.devHolderAllocTokens ?? 0n);
  const start = devClockStart(v);
  if (start === null || portion <= 0n) return 0n;
  const cliffEnd = start + v.devCliffSecs;
  if (now < cliffEnd) return 0n;
  const elapsed = now - cliffEnd;
  if (v.devVestingSecs === 0n || elapsed >= v.devVestingSecs) return portion;
  return (portion * elapsed) / v.devVestingSecs;
}
export const devReleasable = (v: DevLock, now: bigint) => maxBig(devVested(v, now) - v.devReleasedTokens, 0n);

/**
 * The dev lock in one reading, so the site, the keeper and the planner never
 * disagree. `waiting-graduation` is mode 1 before the latch: nothing vests,
 * however long the coin has existed, and there is no date to show yet.
 */
export interface DevLockStatus {
  phase: "none" | "waiting-graduation" | "cliff" | "unlocking" | "done";
  /** Null while the clock has not started. */
  clockStart: bigint | null;
  cliffEnd: bigint | null;
  vestEnd: bigint | null;
  vested: bigint;
  releasable: bigint;
  /** What the schedule applies to: the locked tokens less the holder allocation. */
  creatorPortion: bigint;
}
export function devLockStatus(v: DevLock, now: bigint): DevLockStatus {
  const creatorPortion = maxBig(v.devLockedTokens - (v.devHolderAllocTokens ?? 0n), 0n);
  const clockStart = devClockStart(v);
  const vested = devVested(v, now);
  const releasable = maxBig(vested - v.devReleasedTokens, 0n);
  const base = { clockStart, vested, releasable, creatorPortion };
  if (!v.devBuyDone || creatorPortion === 0n) return { ...base, phase: "none", cliffEnd: null, vestEnd: null };
  if (clockStart === null) return { ...base, phase: "waiting-graduation", cliffEnd: null, vestEnd: null };
  const cliffEnd = clockStart + v.devCliffSecs;
  const vestEnd = cliffEnd + v.devVestingSecs;
  const phase = now < cliffEnd ? "cliff" : vested >= creatorPortion ? "done" : "unlocking";
  return { ...base, phase, cliffEnd, vestEnd };
}
/** Tokens each milestone releases to holders once the dev buy locked `lockedTokens` (rounded down, like the program). */
export const devMilestoneAllocations = (lockedTokens: bigint, devReleaseBps: readonly number[]) => devReleaseBps.map((b) => (lockedTokens * BigInt(b)) / BPS_DENOMINATOR);

// ---- fee quotes ---------------------------------------------------------------------
/**
 * Creator fees a given trade volume produces and how the vault splits them, in
 * the coin's quote units. `creatorFeeBps` is the creator rate in force for the
 * coin (see `feesInForce`).
 */
export function quoteVolumeSplit(volume: bigint, creatorFeeBps: bigint, rules: SplitRules): FeeSplit & { creatorFees: bigint } {
  const creatorFees = (volume * creatorFeeBps) / BPS_DENOMINATOR;
  return { creatorFees, ...splitFees(creatorFees, rules) };
}

// ---- F1: the rewards stall fallback ------------------------------------------------
/**
 * How much the holder bucket must hold before the stall clock runs at all, so
 * crumbs can never open the fallback. Mirror of the program's
 * `rewards_stall_floor`: a fixed figure for a SOL coin, `seed / 600` (never
 * below 1) for a token quote.
 */
export function rewardsStallFloor(v: { quote: { kind: number }; seed: bigint }): bigint {
  if (v.quote.kind === 0) return REWARDS_STALL_FLOOR_LAMPORTS;
  return maxBig(v.seed / REWARDS_STALL_FLOOR_SEED_DIVISOR, 1n);
}
/**
 * Unix second from which anyone may move the holder bucket to the buyback, or
 * null when nobody can: the rule is off, or the bucket is not due. The clock
 * is `rewardsDueSince` alone, so a claim or a dust round never moves it.
 */
export function rewardsStallAt(v: { quote: { kind: number }; seed: bigint; rewardsStallSecs: number; rewardsDueSince: bigint; rewardsAmount: bigint }): bigint | null {
  if (v.rewardsStallSecs === 0 || v.rewardsDueSince === 0n) return null;
  if (v.rewardsAmount < rewardsStallFloor(v)) return null;
  return v.rewardsDueSince + BigInt(v.rewardsStallSecs);
}
/** Does a reward round of `amount` restart the stall clock? Only one that takes at least a tenth of the bucket does. */
export const stallResetByRound = (bucketBefore: bigint, amount: bigint) => amount >= bucketBefore / STALL_RESET_DIVISOR;
/**
 * F1: unix second from which anyone may burn a fired milestone's dev tranche,
 * or null when nobody can. The notice runs from the latest of the firing, the
 * last dev round posted and the notice anchor (set when the stall period
 * changed or a dev round was cancelled), so a returned tranche can never be
 * burned in the same breath.
 */
export function devStallAt(
  v: { rewardsStallSecs: number; lastDevEpochPostedAt: bigint; stallAnchorTs: bigint },
  tranche: { firedAt: bigint; pendingTokens: bigint },
): bigint | null {
  if (v.rewardsStallSecs === 0 || tranche.firedAt === 0n || tranche.pendingTokens <= 0n) return null;
  return maxBig(tranche.firedAt, v.lastDevEpochPostedAt, v.stallAnchorTs) + BigInt(v.rewardsStallSecs);
}

// ---- F3: the early-buy window ------------------------------------------------------
/**
 * The window a launch may bar from rewards: 0 (no rule) or 1 to
 * MAX_SNIPER_WINDOW_SLOTS slots. The program stores the number and nothing
 * else; the rule itself is applied by whoever posts the reward rounds, which
 * is why the site says so wherever it names the rule.
 */
export function validateEarlyRule(r: { windowSlots: number; minEligibleBalance?: bigint }): string[] {
  const out: string[] = [];
  if (!Number.isInteger(r.windowSlots) || r.windowSlots < 0 || r.windowSlots > MAX_SNIPER_WINDOW_SLOTS)
    out.push(`the early-buy window must be 0 (no rule) or 1 to ${MAX_SNIPER_WINDOW_SLOTS} slots`);
  return out;
}

// ---- F5: the creator holds its fee share first -------------------------------------
/**
 * A hold needs a creator share to hold, a period inside the limits, and a
 * vault anyone can bind: on a custom pair or a vault with dev shares only the
 * creator could start the clock, so "it lapses by itself" would not be true.
 * Mirror of `init_vault`'s three `InvalidTrial` checks.
 */
export function validateTrial(t: { seconds: number; quoteKind: number; splits: readonly [Split, Split]; devHasShares?: boolean }): string[] {
  if (t.seconds === 0) return [];
  const out: string[] = [];
  if (!Number.isInteger(t.seconds) || t.seconds < MIN_TRIAL_SECS || t.seconds > MAX_TRIAL_SECS)
    out.push(`a hold must be 0 (off) or ${MIN_TRIAL_SECS} to ${MAX_TRIAL_SECS} seconds`);
  if (!t.splits.some((s) => s.creatorBps > 0)) out.push("a hold needs a creator share in at least one split: there would be nothing to hold");
  if (t.quoteKind !== 0 && t.quoteKind !== 1) out.push("a hold is only available on a SOL or USDC coin");
  if (t.devHasShares) out.push("a hold is not available on a coin whose milestones release dev tokens");
  return out;
}

/** Where a hold stands. `lapsed-unsettled` is a hold whose collect window has passed but which no transaction has settled yet. */
export interface TrialStatus {
  phase: "off" | "not-started" | "running" | "commit-window" | "committed" | "walked" | "lapsed-unsettled" | "lapsed";
  /** Null until the vault is bound (the clock starts at binding, not at launch). */
  endTs: bigint | null;
  /** Last moment the creator can still collect; null until the vault is bound. */
  commitByTs: bigint | null;
  /** Quote units the hold is keeping. */
  held: bigint;
  /** v3 has one destination: a forfeited hold always buys the coin back and burns it. */
  destination: "buyback";
}
/**
 * `commitWindowSecs` is the collect window of the program build being read:
 * leave it out for the production build, pass the build's own figure on a test
 * build (its window is seconds, not days).
 */
export function trialStatus(v: { trialSecs: number; trialState: number; trialEndTs: bigint; trialEscrowAmount: bigint }, now: bigint, commitWindowSecs: number = TRIAL_COMMIT_WINDOW_SECS): TrialStatus {
  const base = { held: v.trialEscrowAmount, destination: "buyback" as const };
  if (v.trialSecs === 0) return { ...base, phase: "off", endTs: null, commitByTs: null };
  const endTs = v.trialEndTs === 0n ? null : v.trialEndTs;
  const commitByTs = endTs === null ? null : endTs + BigInt(commitWindowSecs);
  if (v.trialState === TRIAL_STATE.collected) return { ...base, phase: "committed", endTs, commitByTs };
  if (v.trialState === TRIAL_STATE.walked) return { ...base, phase: "walked", endTs, commitByTs };
  if (v.trialState === TRIAL_STATE.lapsed) return { ...base, phase: "lapsed", endTs, commitByTs };
  // state 0 with a period set: the vault was made but never bound, so the hold has not started
  if (v.trialState !== TRIAL_STATE.running || endTs === null || commitByTs === null) return { ...base, phase: "not-started", endTs, commitByTs };
  if (now >= commitByTs) return { ...base, phase: "lapsed-unsettled", endTs, commitByTs };
  if (now >= endTs) return { ...base, phase: "commit-window", endTs, commitByTs };
  return { ...base, phase: "running", endTs, commitByTs };
}
