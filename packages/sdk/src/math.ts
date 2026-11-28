// Pure arithmetic that mirrors the on-chain program (programs/vault/src/lib.rs).
// Everything is bigint lamports / base units; nothing here touches the network.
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
export interface SplitRules {
  /** Taken first, from the whole amount. */
  platformFeeBps: number;
  /** The three shares of what is left after the platform fee. They sum to 10000. */
  buybackBps: number;
  holdersBps: number;
  creatorBps: number;
}
export interface FeeSplit {
  platform: bigint;
  buyback: bigint;
  holders: bigint;
  creator: bigint;
  /** Rounding remainder. It stays unbooked on the inbox and is part of the next collection. */
  dust: bigint;
  /** platform + buyback + holders + creator. */
  booked: bigint;
}

/** What the program's `allocate` books for `fresh` unbooked lamports. Each share is rounded down. */
export function splitFees(fresh: bigint, r: SplitRules): FeeSplit {
  if (fresh < 0n) throw new Error("fresh must not be negative");
  const platform = (fresh * BigInt(r.platformFeeBps)) / BPS_DENOMINATOR;
  const rest = fresh - platform;
  const buyback = (rest * BigInt(r.buybackBps)) / BPS_DENOMINATOR;
  const holders = (rest * BigInt(r.holdersBps)) / BPS_DENOMINATOR;
  const creator = (rest * BigInt(r.creatorBps)) / BPS_DENOMINATOR;
  const booked = platform + buyback + holders + creator;
  return { platform, buyback, holders, creator, dust: fresh - booked, booked };
}

/** Effective share of every collected lamport, in basis points of the total (platform fee included). */
export function effectiveShares(r: SplitRules) {
  const after = 10_000 - r.platformFeeBps;
  return {
    platformBps: r.platformFeeBps,
    buybackBps: (r.buybackBps * after) / 10_000,
    holdersBps: (r.holdersBps * after) / 10_000,
    creatorBps: (r.creatorBps * after) / 10_000,
  };
}

export interface RulesInput {
  buybackBps: number;
  holdersBps: number;
  creatorBps: number;
  buybackMaxSpendLamports: bigint;
  buybackMinIntervalSecs: number;
  buybackMaxSlippageBps: number;
}

/** The checks of the program's `validate_rules`. Returns one message per problem; empty means valid. */
export function validateRules(r: RulesInput): string[] {
  const out: string[] = [];
  const parts = [r.buybackBps, r.holdersBps, r.creatorBps];
  if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 10_000)) out.push("each share must be a whole number of basis points between 0 and 10000");
  else if (parts.reduce((a, b) => a + b, 0) !== 10_000) out.push(`the three shares must sum to 10000 basis points, got ${parts.reduce((a, b) => a + b, 0)}`);
  if (r.buybackMaxSpendLamports < MIN_BUYBACK_MAX_SPEND_LAMPORTS) out.push(`buyback per-call maximum must be at least ${MIN_BUYBACK_MAX_SPEND_LAMPORTS} lamports`);
  if (!Number.isInteger(r.buybackMaxSlippageBps) || r.buybackMaxSlippageBps < MIN_BUYBACK_SLIPPAGE_BPS || r.buybackMaxSlippageBps > MAX_BUYBACK_SLIPPAGE_BPS)
    out.push(`buyback slippage must be ${MIN_BUYBACK_SLIPPAGE_BPS} to ${MAX_BUYBACK_SLIPPAGE_BPS} basis points`);
  if (!Number.isInteger(r.buybackMinIntervalSecs) || r.buybackMinIntervalSecs < MIN_BUYBACK_INTERVAL_SECS || r.buybackMinIntervalSecs > MAX_BUYBACK_INTERVAL_SECS)
    out.push(`buyback interval must be ${MIN_BUYBACK_INTERVAL_SECS} to ${MAX_BUYBACK_INTERVAL_SECS} seconds`);
  return out;
}

export function validateDevLock(cliffSecs: number, vestingSecs: number): string[] {
  const ok = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_DEV_LOCK_SECS;
  return ok(cliffSecs) && ok(vestingSecs) ? [] : [`cliff and vesting must be whole seconds between 0 and ${MAX_DEV_LOCK_SECS}`];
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

/** Share of the quote reserves one buyback may spend: min(venue constant, half of pump's protocol + creator fee). */
export function impactCapBps(fees: PumpFees, venue: "curve" | "pool"): bigint {
  return minBig(nonLpFeeBps(fees) / IMPACT_CAP_FEE_DIVISOR, venue === "curve" ? MAX_BUYBACK_IMPACT_BPS : MAX_AMM_BUYBACK_IMPACT_BPS);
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
  buybackLamports: bigint;
  buybackMaxSpendLamports: bigint;
  buybackMaxSlippageBps: number;
}
export interface BuybackPlan {
  venue: "curve" | "pool";
  fees: PumpFees;
  capBps: bigint;
  impactCap: bigint;
  /** Curve only: spend must stay below this. */
  toComplete: bigint | null;
  /** The most one call may spend right now. */
  allowed: bigint;
  /** The least one call may spend (90% of `allowed`). */
  minSpend: bigint;
  /** False when the bucket or the venue allows less than the program's 0.001 SOL minimum. */
  available: boolean;
  /** The program's floor for `min_tokens_out` at a given spend (vault slippage). */
  floor: (spend: bigint) => bigint;
  /** `min_tokens_out` for a tighter slippage (clamped to the vault's own tolerance, which is the loosest the program accepts). */
  minTokensOut: (spend: bigint, slippageBps: number) => bigint;
}

function plan(venue: "curve" | "pool", tokenRes: bigint, quoteRes: bigint, toComplete: bigint | null, fees: PumpFees, v: BuybackLimits): BuybackPlan {
  const capBps = impactCapBps(fees, venue);
  const impactCap = (quoteRes * capBps) / BPS_DENOMINATOR;
  let allowed = minBig(v.buybackLamports, v.buybackMaxSpendLamports, impactCap);
  if (toComplete !== null) allowed = minBig(allowed, toComplete - 1n);
  if (allowed < 0n) allowed = 0n;
  const fee = totalFeeBps(fees);
  const vaultSlip = BigInt(v.buybackMaxSlippageBps);
  return {
    venue,
    fees,
    capBps,
    impactCap,
    toComplete,
    allowed,
    minSpend: (allowed * MIN_BUYBACK_FILL_BPS) / BPS_DENOMINATOR,
    available: v.buybackLamports >= MIN_BUYBACK_SPEND_LAMPORTS && allowed >= MIN_BUYBACK_SPEND_LAMPORTS,
    floor: (spend) => minOutFloor(tokenRes, quoteRes, spend, fee, vaultSlip),
    minTokensOut: (spend, slippageBps) => {
      const s = minBig(BigInt(Math.max(0, Math.trunc(slippageBps))), vaultSlip);
      const out = minOutFloor(tokenRes, quoteRes, spend, fee, s);
      return out > 0n ? out : 1n;
    },
  };
}

/** Everything the program derives for a bonding-curve buyback, from the same inputs. */
export function curveBuybackPlan(curve: CurveReserves, fees: PumpFees, vault: BuybackLimits): BuybackPlan {
  return plan("curve", curve.virtualToken, curve.virtualQuote, curveRemainingCost(curve), fees, vault);
}
/** The same for the canonical PumpSwap pool. `quoteReserves` = pool quote token account + the pool's virtual quote reserves. */
export function poolBuybackPlan(baseReserves: bigint, quoteReserves: bigint, fees: PumpFees, vault: BuybackLimits): BuybackPlan {
  if (baseReserves <= 0n || quoteReserves <= 0n) throw new Error("invalid pool reserves");
  return plan("pool", baseReserves, quoteReserves, null, fees, vault);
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
  devReleasedTokens: bigint;
}
/** Dev tokens vested at `now` (unix seconds): nothing before the cliff ends, then linear over the vesting time. */
export function devVested(v: DevLock, now: bigint): bigint {
  if (!v.devBuyDone || v.devLockedTokens === 0n) return 0n;
  const cliffEnd = v.devLockStartTs + v.devCliffSecs;
  if (now < cliffEnd) return 0n;
  const elapsed = now - cliffEnd;
  if (v.devVestingSecs === 0n || elapsed >= v.devVestingSecs) return v.devLockedTokens;
  return (v.devLockedTokens * elapsed) / v.devVestingSecs;
}
export const devReleasable = (v: DevLock, now: bigint) => maxBig(devVested(v, now) - v.devReleasedTokens, 0n);

// ---- fee quotes ---------------------------------------------------------------------
/**
 * Creator fees a given trade volume produces and how the vault splits them.
 * `creatorFeeBps` is pump's creator fee for the coin's current tier (see fetchPumpFees).
 */
export function quoteVolumeSplit(volumeLamports: bigint, creatorFeeBps: bigint, rules: SplitRules): FeeSplit & { creatorFees: bigint } {
  const creatorFees = (volumeLamports * creatorFeeBps) / BPS_DENOMINATOR;
  return { creatorFees, ...splitFees(creatorFees, rules) };
}
