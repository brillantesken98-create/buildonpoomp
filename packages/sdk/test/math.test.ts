import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PUMP_NAME_MAX_BYTES,
  PUMP_SYMBOL_MAX_BYTES,
  PUMP_URI_MAX_BYTES,
  coinTextProblemMessage,
  maxDevBuy,
  quoteDevBuy,
  validateCoinText,
  chooseBuybackSpend,
  curveBuybackPlan,
  curveRemainingCost,
  devReleasable,
  devVested,
  buybackSpendBounds,
  capCreatorShare,
  devMilestoneAllocations,
  effectiveShares,
  feeAwareness,
  gradCapOf,
  milestoneFloors,
  lamportsToSol,
  minOutFloor,
  poolBuybackPlan,
  quoteVolumeSplit,
  solToLamports,
  splitFees,
  validateDevLock,
  validateLoyalty,
  validateMilestones,
  validateRules,
  validateTeam,
  type PumpFees,
  // version 3
  DEV_VEST_START,
  MAX_REWARDS_STALL_SECS,
  MAX_SNIPER_WINDOW_SLOTS,
  MAX_TRIAL_SECS,
  MIN_GRAD_VEST_SECS,
  MIN_REWARDS_STALL_SECS,
  MIN_TRIAL_SECS,
  QUOTE_CONTROL,
  QUOTE_PUMP_COIN,
  QUOTE_SOL,
  QUOTE_USDC,
  REWARDS_STALL_FLOOR_LAMPORTS,
  TRIAL_COMMIT_WINDOW_SECS,
  TRIAL_STATE,
  devClockStart,
  devLockStatus,
  devStallAt,
  rewardsStallAt,
  rewardsStallFloor,
  stallResetByRound,
  trialStatus,
  validateEarlyRule,
  validateRewardsStall,
  validateTrial,
} from "../src/index.js";

const SPLIT = { buybackBps: 5000, holdersBps: 3000, creatorBps: 2000, reserveBps: 0 };
const RULES = { platformFeeBps: 100, split: SPLIT };
const NO_RESERVE = { team: [198_000_000n], reserve: 0n, reserveToBuyback: 0n, toTrialEscrow: 0n, creatorRedirected: 0n };

test("splitFees: platform fee first, then the three shares, each rounded down", () => {
  const s = splitFees(1_000_000_000n, RULES);
  assert.deepEqual(s, { platform: 10_000_000n, buyback: 495_000_000n, holders: 297_000_000n, creator: 198_000_000n, ...NO_RESERVE, dust: 0n, booked: 1_000_000_000n });
});

test("splitFees: rounding remainder is reported as dust and nothing is created or lost", () => {
  // 1_000_003 * 1% = 10_000.03 -> 10_000; rest 990_003; 50% = 495_001.5 -> 495_001; 30% = 297_000.9 -> 297_000; 20% = 198_000.6 -> 198_000
  const s = splitFees(1_000_003n, RULES);
  assert.deepEqual(s, { platform: 10_000n, buyback: 495_001n, holders: 297_000n, creator: 198_000n, team: [198_000n], reserve: 0n, reserveToBuyback: 0n, toTrialEscrow: 0n, creatorRedirected: 0n, dust: 2n, booked: 1_000_001n });
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 2000; i++) {
    const a = Math.floor(rnd() * 10_001);
    const b = Math.floor(rnd() * (10_001 - a));
    const c = Math.floor(rnd() * (10_001 - a - b));
    // version 2: a fourth (reserve) share, a team of 1 to 8, and a cumulative reserve release
    const n = 1 + Math.floor(rnd() * 8);
    const cuts = Array.from({ length: n - 1 }, () => Math.floor(rnd() * 10_001)).sort((x, y) => x - y);
    const teamBps = [...cuts, 10_000].map((v, j) => v - (j === 0 ? 0 : cuts[j - 1]!));
    const r = { platformFeeBps: Math.floor(rnd() * 1001), split: { buybackBps: a, holdersBps: b, creatorBps: c, reserveBps: 10_000 - a - b - c }, teamBps, reserveCumBps: Math.floor(rnd() * 10_001) };
    const fresh = BigInt(Math.floor(rnd() * 1e15));
    const x = splitFees(fresh, r);
    assert.equal(x.platform + x.buyback + x.holders + x.creator + x.reserve + x.reserveToBuyback + x.dust, fresh);
    assert.equal(x.booked + x.dust, fresh);
    assert.equal(x.team.reduce((p, q) => p + q, 0n), x.creator);
    // one unit per rounded share at most: platform, three shares, the reserve share and each team credit
    assert.ok(x.dust >= 0n && x.dust < BigInt(5 + n), `dust ${x.dust}`);
    for (const v of [x.platform, x.buyback, x.holders, x.creator, x.reserve, x.reserveToBuyback, ...x.team]) assert.ok(v >= 0n);
  }
});

test("splitFees: edge cases", () => {
  assert.deepEqual(splitFees(0n, RULES), { platform: 0n, buyback: 0n, holders: 0n, creator: 0n, team: [0n], reserve: 0n, reserveToBuyback: 0n, toTrialEscrow: 0n, creatorRedirected: 0n, dust: 0n, booked: 0n });
  assert.equal(splitFees(1n, RULES).dust, 1n);
  const all = splitFees(999n, { platformFeeBps: 0, split: { buybackBps: 10_000, holdersBps: 0, creatorBps: 0, reserveBps: 0 } });
  assert.equal(all.buyback, 999n);
  assert.equal(splitFees(10_000n, { platformFeeBps: 1000, split: { buybackBps: 0, holdersBps: 0, creatorBps: 10_000, reserveBps: 0 } }).creator, 9_000n);
  assert.throws(() => splitFees(-1n, RULES));
});

test("splitFees v2: the team shares the creator share; fired milestones send their part of the reserve share straight to buybacks", () => {
  const split = { buybackBps: 3000, holdersBps: 3000, creatorBps: 2000, reserveBps: 2000 };
  const x = splitFees(1_000_000_000n, { platformFeeBps: 100, split, teamBps: [5000, 3000, 2000], reserveCumBps: 0 });
  // 1% platform; of the 990,000,000 left: 30 / 30 / 20 / 20
  assert.deepEqual([x.platform, x.buyback, x.holders, x.creator, x.reserve, x.reserveToBuyback, x.dust], [10_000_000n, 297_000_000n, 297_000_000n, 198_000_000n, 198_000_000n, 0n, 0n]);
  assert.deepEqual(x.team, [99_000_000n, 59_400_000n, 39_600_000n]);
  // milestones with a cumulative 40% have fired: 40% of the reserve share goes to buybacks at once
  const y = splitFees(1_000_000_000n, { platformFeeBps: 100, split, teamBps: [5000, 3000, 2000], reserveCumBps: 4000 });
  assert.deepEqual([y.reserve, y.reserveToBuyback, y.booked], [118_800_000n, 79_200_000n, 1_000_000_000n]);
  // after the deadline or on a detached vault everything is released
  assert.deepEqual([splitFees(1_000n, { platformFeeBps: 0, split, reserveCumBps: 10_000 }).reserve, splitFees(1_000n, { platformFeeBps: 0, split, reserveCumBps: 10_000 }).reserveToBuyback], [0n, 200n]);
  // team credits are each rounded down: the remainder is dust, never someone else's
  const z = splitFees(1_000n, { platformFeeBps: 0, split: { buybackBps: 0, holdersBps: 0, creatorBps: 10_000, reserveBps: 0 }, teamBps: [3333, 3333, 3334] });
  assert.deepEqual([z.team, z.creator, z.dust], [[333n, 333n, 333n], 999n, 1n]);
});

test("effectiveShares and quoteVolumeSplit", () => {
  // `heldBps` is 0 on every version 2 vault: nothing is holding the creator share.
  assert.deepEqual(effectiveShares(RULES), { platformBps: 100, buybackBps: 4950, holdersBps: 2970, creatorBps: 1980, heldBps: 0, reserveBps: 0 });
  const q = quoteVolumeSplit(100_000_000_000n, 95n, RULES); // 100 SOL of volume at a 0.95% creator fee
  assert.equal(q.creatorFees, 950_000_000n);
  assert.equal(q.platform, 9_500_000n);
  assert.equal(q.buyback, 470_250_000n);
  assert.equal(q.holders, 282_150_000n);
  assert.equal(q.creator, 188_100_000n);
});

test("validateRules mirrors the program's limits", () => {
  const ok = { splits: [SPLIT, SPLIT] as [typeof SPLIT, typeof SPLIT], quoteKind: 0, buybackMaxSpend: 10_000_000n, buybackMinIntervalSecs: 10, buybackMaxSlippageBps: 50 };
  const bad = (s: Partial<typeof SPLIT>) => ({ ...ok, splits: [{ ...SPLIT, ...s }, SPLIT] as [typeof SPLIT, typeof SPLIT] });
  assert.deepEqual(validateRules(ok), []);
  assert.deepEqual(validateRules({ ...ok, buybackMinIntervalSecs: 86_400, buybackMaxSlippageBps: 1000 }), []);
  assert.equal(validateRules(bad({ creatorBps: 2001 })).length, 1);
  assert.equal(validateRules(bad({ buybackBps: -1, creatorBps: 7001 })).length, 1);
  assert.equal(validateRules(bad({ buybackBps: 5000.5, holdersBps: 2999.5 })).length, 1);
  assert.equal(validateRules({ ...ok, splits: [SPLIT, { ...SPLIT, holdersBps: 2999 }] }).length, 1, "the graduated split is checked too");
  assert.equal(validateRules({ ...ok, buybackMaxSpend: 9_999_999n }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMaxSlippageBps: 49 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMaxSlippageBps: 1001 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMinIntervalSecs: 9 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMinIntervalSecs: 86_401 }).length, 1);
  // token quotes: any positive per-call maximum (the program floors it at seed / 3000 once the seed is known)
  assert.deepEqual(validateRules({ ...ok, quoteKind: 1, buybackMaxSpend: 1n }), []);
  assert.equal(validateRules({ ...ok, quoteKind: 1, buybackMaxSpend: 0n }).length, 1);
  // no burn reserve on a custom pair
  assert.equal(validateRules({ ...ok, quoteKind: 2, buybackMaxSpend: 1n, splits: [{ buybackBps: 5000, holdersBps: 3000, creatorBps: 1000, reserveBps: 1000 }, SPLIT] }).length, 1);
  assert.deepEqual(validateDevLock(0, 0), []);
  assert.equal(validateDevLock(-1, 0).length, 1);
  assert.equal(validateDevLock(0, 10 * 365 * 86_400 + 1).length, 1);
});

test("validateTeam, validateLoyalty, validateMilestones mirror init_vault", () => {
  const w = (i: number) => `wallet${i}`;
  assert.deepEqual(validateTeam([{ wallet: w(1), bps: 10_000 }]), []);
  assert.deepEqual(validateTeam(Array.from({ length: 8 }, (_, i) => ({ wallet: w(i), bps: 1250 }))), []);
  assert.equal(validateTeam([]).length, 1);
  assert.equal(validateTeam(Array.from({ length: 9 }, (_, i) => ({ wallet: w(i), bps: 1000 }))).length, 1);
  assert.equal(validateTeam([{ wallet: w(1), bps: 6000 }, { wallet: w(2), bps: 3999 }]).length, 1);
  assert.equal(validateTeam([{ wallet: w(1), bps: 6000 }, { wallet: w(1), bps: 4000 }]).length, 1);
  assert.equal(validateTeam([{ wallet: "11111111111111111111111111111111", bps: 10_000 }]).length, 1);

  const loyal = { loyaltyMode: 1, loyaltyBoostBps: 5000, loyaltyLookbackSecs: 86_400, minEligibleBalance: 10_000_000_000n, devHasShares: false };
  assert.deepEqual(validateLoyalty(loyal), []);
  assert.deepEqual(validateLoyalty({ loyaltyMode: 0, loyaltyBoostBps: 0, loyaltyLookbackSecs: 0, minEligibleBalance: 0n, devHasShares: false }), [], "version 1 style rewards");
  assert.equal(validateLoyalty({ ...loyal, loyaltyBoostBps: 10_001 }).length, 1);
  assert.equal(validateLoyalty({ ...loyal, loyaltyLookbackSecs: 86_399 }).length, 1);
  assert.equal(validateLoyalty({ ...loyal, loyaltyLookbackSecs: 2_592_001 }).length, 1);
  assert.equal(validateLoyalty({ ...loyal, minEligibleBalance: 0n }).length, 1, "loyalty weighting needs a minimum balance");
  assert.equal(validateLoyalty({ loyaltyMode: 0, loyaltyBoostBps: 0, loyaltyLookbackSecs: 0, minEligibleBalance: 0n, devHasShares: true }).length, 1, "so do dev-token milestones");
  assert.equal(validateLoyalty({ ...loyal, minEligibleBalance: 9_999_999_999n }).length, 1);
  assert.equal(validateLoyalty({ ...loyal, minEligibleBalance: 1_000_000_000_001n }).length, 1);

  const reserve = { buybackBps: 5000, holdersBps: 3000, creatorBps: 1000, reserveBps: 1000 };
  const t = { items: [{ threshold: 100n, reserveReleaseBps: 5000, devReleaseBps: 0 }, { threshold: 200n, reserveReleaseBps: 5000, devReleaseBps: 2500 }], confirmSecs: 21_600, quoteKind: 0, hasDevBuy: true, splits: [reserve, reserve] as [typeof reserve, typeof reserve] };
  assert.deepEqual(validateMilestones(t), []);
  assert.deepEqual(validateMilestones({ ...t, items: [], splits: [SPLIT, SPLIT] }), []);
  assert.equal(validateMilestones({ ...t, items: [] }).length, 1, "a reserve share needs a milestone");
  assert.equal(validateMilestones({ ...t, quoteKind: 2 }).length, 1, "no milestones on a custom pair");
  assert.equal(validateMilestones({ ...t, items: [t.items[1]!, t.items[0]!] }).length, 1, "ascending thresholds");
  assert.equal(validateMilestones({ ...t, items: [{ ...t.items[0]!, devReleaseBps: 2501 }] }).length, 1, "at most 25% of the dev tokens per milestone");
  assert.equal(validateMilestones({ ...t, items: [t.items[0]!, { ...t.items[1]!, reserveReleaseBps: 5001 }] }).length, 1, "reserve shares sum to at most 100%");
  assert.equal(validateMilestones({ ...t, hasDevBuy: false }).length, 1, "dev-token milestones need a dev buy");
  assert.equal(validateMilestones({ ...t, confirmSecs: 3_600 }).length, 1, "six hours at least with dev tokens");
  assert.deepEqual(validateMilestones({ ...t, items: [t.items[0]!], confirmSecs: 3_600 }), [], "one hour is enough for a burn milestone");
  assert.equal(validateMilestones({ ...t, confirmSecs: 21_700 }).length, 1, "a multiple of 300 seconds");
  assert.equal(validateMilestones({ ...t, confirmSecs: 604_800 + 300 }).length, 1);
  assert.equal(validateMilestones({ ...t, items: Array.from({ length: 9 }, (_, i) => ({ threshold: BigInt(i + 1), reserveReleaseBps: 0, devReleaseBps: 0 })) }).length, 1);
  // the two binding floors, from a fresh SOL curve
  const fresh = { virtualToken: 1_073_000_000_000_000n, virtualQuote: 30_000_000_000n, realToken: 793_100_000_000_000n };
  const grad = gradCapOf(fresh);
  assert.equal(grad, 410_880_168_117n, "410.88 SOL, as the program measured it");
  assert.deepEqual(milestoneFloors(30_000_000_000n, grad), { firstThresholdMin: 60_000_000_000n, devThresholdMin: 616_320_252_176n });
  assert.deepEqual(devMilestoneAllocations(1_000_003n, [2500, 2500, 0]), [250_000n, 250_000n, 0n]);
});

const FEES: PumpFees = { lpBps: 0n, protocolBps: 95n, creatorBps: 30n }; // 125 bps total on the curve
// a fresh pump.fun curve
const CURVE = { virtualToken: 1_073_000_000_000_000n, virtualQuote: 30_000_000_000n, realToken: 793_100_000_000_000n };

test("minOutFloor: the program's integer arithmetic", () => {
  // quote = 1_073e12 * 1e8 / (30e9 + 1e8) = 3_564_784_053_156 (floored); keep = 10000 - 125 - 50 = 9825
  const quote = (1_073_000_000_000_000n * 100_000_000n) / 30_100_000_000n;
  assert.equal(quote, 3_564_784_053_156n);
  assert.equal(minOutFloor(CURVE.virtualToken, CURVE.virtualQuote, 100_000_000n, 125n, 50n), (quote * 9825n) / 10_000n);
  assert.equal(minOutFloor(CURVE.virtualToken, CURVE.virtualQuote, 100_000_000n, 0n, 0n), quote);
  // fee + slippage above 100% saturates at zero instead of going negative
  assert.equal(minOutFloor(CURVE.virtualToken, CURVE.virtualQuote, 100_000_000n, 9_500n, 1_000n), 0n);
  // a looser tolerance never raises the floor, a larger spend never lowers the tokens per call
  assert.ok(minOutFloor(1000n, 1000n, 100n, 125n, 500n) <= minOutFloor(1000n, 1000n, 100n, 125n, 50n));
  assert.ok(minOutFloor(CURVE.virtualToken, CURVE.virtualQuote, 2n, 125n, 50n) >= minOutFloor(CURVE.virtualToken, CURVE.virtualQuote, 1n, 125n, 50n));
});

test("minOutFloor is always reachable by the fee-adjusted constant-product trade when slippage covers rounding", () => {
  // The buyer pays the fee out of the spend; what reaches the curve is at least spend * (1 - fee).
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 2000; i++) {
    const vt = BigInt(1e12 + Math.floor(rnd() * 1e15));
    const vq = BigInt(1e9 + Math.floor(rnd() * 1e12));
    const spend = BigInt(1_000_000 + Math.floor(rnd() * 5e9));
    const fee = BigInt(Math.floor(rnd() * 200));
    const net = (spend * (10_000n - fee)) / 10_000n;
    const actual = (vt * net) / (vq + net);
    assert.ok(minOutFloor(vt, vq, spend, fee, 50n) <= actual, `floor above what the trade returns (vt ${vt} vq ${vq} spend ${spend} fee ${fee})`);
  }
});

const LOCKED = { locked: true, graduated: false, splits: [{ ...SPLIT, creatorBps: 0, buybackBps: 7000 }, { ...SPLIT, creatorBps: 0, buybackBps: 7000 }] as [typeof SPLIT, typeof SPLIT], quote: { kind: 0 }, seed: 30_000_000_000n };

test("feeAwareness: the impact cap counts only the creator fee the vault's own team cannot get back", () => {
  // a 0% creator share reproduces version 1: min(venue constant, half of the non-LP fee), now kept in hundredths of a bp
  assert.equal(feeAwareness(FEES, 0n, 0n, "curve").capCentiBps, 5000n); // 125 / 2 = 62.5 -> capped at 50
  assert.equal(feeAwareness(FEES, 0n, 0n, "pool").capCentiBps, 2500n);
  assert.equal(feeAwareness({ lpBps: 20n, protocolBps: 5n, creatorBps: 30n }, 0n, 0n, "pool").capCentiBps, 1750n); // 17.5 bps; version 1 rounded this down to 17
  assert.equal(feeAwareness({ lpBps: 20n, protocolBps: 5n, creatorBps: 5n }, 0n, 0n, "curve").capCentiBps, 500n);
  assert.equal(feeAwareness({ lpBps: 100n, protocolBps: 0n, creatorBps: 0n }, 0n, 0n, "curve").capCentiBps, 0n);
  // the table of V2 spec 5.3
  const pool = { lpBps: 20n, protocolBps: 5n, creatorBps: 95n };
  assert.deepEqual([0n, 5000n, 10_000n].map((c) => feeAwareness(FEES, 0n, c, "curve").capCentiBps), [5000n, 5000n, 4750n]);
  assert.deepEqual([0n, 5000n, 10_000n].map((c) => feeAwareness(pool, 0n, c, "pool").capCentiBps), [2500n, 2500n, 250n]);
  // a custom pair: the floor assumes the higher creator rate (always reachable), the cap the lower (holds when pump.fun switches per-coin rates off)
  const flat = { lpBps: 20n, protocolBps: 5n, creatorBps: 5n };
  assert.deepEqual(feeAwareness(flat, 100n, 0n, "pool"), { feeForFloorBps: 125n, capCentiBps: 500n });
  assert.deepEqual(feeAwareness(FEES, 100n, 0n, "curve"), { feeForFloorBps: 195n, capCentiBps: 5000n });
  // which creator share the cap assumes
  const splits = [{ ...SPLIT, creatorBps: 2000 }, { ...SPLIT, creatorBps: 6000, buybackBps: 1000 }] as [typeof SPLIT, typeof SPLIT];
  assert.equal(capCreatorShare({ locked: false, graduated: false, splits }), 10_000n, "unlocked rules can still change: treated as 100%");
  assert.equal(capCreatorShare({ locked: true, graduated: false, splits }), 6000n, "locked, before the latch: the larger of the two");
  assert.equal(capCreatorShare({ locked: true, graduated: true, splits }), 6000n);
  assert.equal(capCreatorShare({ locked: true, graduated: true, splits: [splits[1], splits[0]] }), 2000n, "locked and graduated: the graduated split");
});

test("curveBuybackPlan: allowed = min(bucket, per-call max, impact cap, what the curve has left - 1)", () => {
  const vault = { ...LOCKED, buybackAmount: 5_000_000_000n, buybackMaxSpend: 1_000_000_000n, buybackMaxSlippageBps: 500 };
  const p = curveBuybackPlan(CURVE, FEES, vault);
  assert.equal(p.impactCap, 150_000_000n); // 0.5% of 30 SOL
  assert.equal(p.allowed, 150_000_000n);
  assert.equal(p.minSpend, 135_000_000n);
  assert.equal(p.available, true);
  assert.equal(p.toComplete, curveRemainingCost(CURVE));
  assert.equal(p.floor(150_000_000n), minOutFloor(CURVE.virtualToken, CURVE.virtualQuote, 150_000_000n, 125n, 500n));
  // per-call max binds
  assert.equal(curveBuybackPlan(CURVE, FEES, { ...vault, buybackMaxSpend: 20_000_000n }).allowed, 20_000_000n);
  // bucket binds; below 0.001 SOL nothing is available
  assert.equal(curveBuybackPlan(CURVE, FEES, { ...vault, buybackAmount: 40_000_000n }).allowed, 40_000_000n);
  assert.equal(curveBuybackPlan(CURVE, FEES, { ...vault, buybackAmount: 999_999n }).available, false);
  // a curve one step from completion: the vault never makes the completing buy
  const nearEnd = { virtualToken: 280_000_000_000_000n, virtualQuote: 114_900_000_000n, realToken: 100_000_000_000n };
  const pe = curveBuybackPlan(nearEnd, FEES, vault);
  assert.equal(pe.toComplete, (nearEnd.virtualQuote * nearEnd.realToken) / (nearEnd.virtualToken - nearEnd.realToken));
  assert.equal(pe.allowed, pe.toComplete! - 1n);
  // zero non-LP fee: cap is zero, buybacks stop
  assert.equal(curveBuybackPlan(CURVE, { lpBps: 0n, protocolBps: 0n, creatorBps: 0n }, vault).available, false);
  // version 2: an unlocked vault is capped at 47.5 bps of the reserves instead of 50
  const open = curveBuybackPlan(CURVE, FEES, { ...vault, locked: false });
  assert.deepEqual([open.capCentiBps, open.impactCap], [4750n, 142_500_000n]);
  // a token quote: the per-call maximum is never below seed / 3000, the minimum spend is seed / 30000
  const usdc = { ...vault, quote: { kind: 1 }, seed: 4_292_000_000n, buybackMaxSpend: 1n, buybackAmount: 10_000_000n };
  assert.deepEqual(buybackSpendBounds(usdc), { min: 143_066n, max: 1_430_666n });
  assert.deepEqual(buybackSpendBounds(vault), { min: 1_000_000n, max: 1_000_000_000n });
  const pu = curveBuybackPlan({ virtualToken: 1_073_000_000_000_000n, virtualQuote: 4_292_000_000n, realToken: 793_100_000_000_000n }, FEES, usdc);
  assert.deepEqual([pu.allowed, pu.minCallSpend, pu.available], [1_430_666n, 143_066n, true]);
  assert.equal(curveBuybackPlan({ virtualToken: 1_073_000_000_000_000n, virtualQuote: 4_292_000_000n, realToken: 793_100_000_000_000n }, FEES, { ...usdc, buybackAmount: 143_065n }).available, false);
});

test("poolBuybackPlan: 25 bps venue cap, no completion bound", () => {
  const vault = { ...LOCKED, graduated: true, buybackAmount: 5_000_000_000n, buybackMaxSpend: 1_000_000_000n, buybackMaxSlippageBps: 300 };
  const fees = { lpBps: 20n, protocolBps: 5n, creatorBps: 95n };
  const p = poolBuybackPlan(200_000_000_000_000n, 400_000_000_000n, fees, vault);
  assert.equal(p.capCentiBps, 2500n);
  assert.equal(p.impactCap, 1_000_000_000n);
  assert.equal(p.toComplete, null);
  assert.equal(p.floor(1_000_000_000n), minOutFloor(200_000_000_000_000n, 400_000_000_000n, 1_000_000_000n, 120n, 300n));
  assert.throws(() => poolBuybackPlan(0n, 1n, fees, vault));
  // a graduated split that pays everything to the team: 2.5 bps of the reserves per call
  const allTeam = { ...vault, splits: [SPLIT, { buybackBps: 0, holdersBps: 0, creatorBps: 10_000, reserveBps: 0 }] as [typeof SPLIT, typeof SPLIT] };
  assert.deepEqual([poolBuybackPlan(200_000_000_000_000n, 400_000_000_000n, fees, allTeam).capCentiBps, poolBuybackPlan(200_000_000_000_000n, 400_000_000_000n, fees, allTeam).impactCap], [250n, 100_000_000n]);
  // the pool's own creator rate (custom pair) raises the floor's fee, not the cap
  const custom = poolBuybackPlan(200_000_000_000_000n, 400_000_000_000n, { lpBps: 20n, protocolBps: 5n, creatorBps: 5n }, vault, 100n);
  assert.deepEqual([custom.feeForFloorBps, custom.capCentiBps], [125n, 500n]);
});

test("slippage bound: the keeper's min_tokens_out is never below the program's floor and never looser than the vault allows", () => {
  const vault = { ...LOCKED, buybackAmount: 5_000_000_000n, buybackMaxSpend: 1_000_000_000n, buybackMaxSlippageBps: 300 };
  const p = curveBuybackPlan(CURVE, FEES, vault);
  const spend = p.allowed;
  const floor = p.floor(spend);
  for (const s of [0, 1, 50, 100, 299, 300]) assert.ok(p.minTokensOut(spend, s) >= floor, `slippage ${s}`);
  // asking for more tolerance than the vault allows is clamped to the vault's
  assert.equal(p.minTokensOut(spend, 301), floor);
  assert.equal(p.minTokensOut(spend, 10_000), floor);
  assert.equal(p.minTokensOut(spend, -5), p.minTokensOut(spend, 0));
  // tighter tolerance means a higher minimum
  assert.ok(p.minTokensOut(spend, 50) > p.minTokensOut(spend, 300));
  // never zero (the program rejects min_tokens_out == 0)
  assert.equal(curveBuybackPlan({ ...CURVE, virtualToken: 10n, realToken: 5n }, FEES, vault).minTokensOut(1n, 300), 1n);
});

test("chooseBuybackSpend: always inside the band the program accepts", () => {
  const p = curveBuybackPlan(CURVE, FEES, { ...LOCKED, buybackAmount: 5_000_000_000n, buybackMaxSpend: 1_000_000_000n, buybackMaxSlippageBps: 300 });
  assert.equal(chooseBuybackSpend(p, () => 0), p.minSpend);
  assert.ok(chooseBuybackSpend(p, () => 0.9999999999)! <= p.allowed);
  assert.equal(chooseBuybackSpend(p, () => 5), chooseBuybackSpend(p, () => 0.999999999));
  const seen = new Set<bigint>();
  for (let i = 0; i < 500; i++) {
    const s = chooseBuybackSpend(p)!;
    assert.ok(s >= p.minSpend && s <= p.allowed);
    seen.add(s);
  }
  assert.ok(seen.size > 100, "chunks are actually randomised");
  assert.equal(chooseBuybackSpend({ allowed: 5n, minSpend: 4n, available: false }), null);
  assert.equal(chooseBuybackSpend({ allowed: 1_000_000n, minSpend: 1_000_000n, available: true }, () => 0.5), 1_000_000n);
});

test("devVested: nothing before the cliff ends, linear after it", () => {
  const v = { devBuyDone: true, devLockStartTs: 1000n, devCliffSecs: 100n, devVestingSecs: 1000n, devLockedTokens: 1_000_000n, devReleasedTokens: 0n };
  assert.equal(devVested(v, 1099n), 0n);
  assert.equal(devVested(v, 1100n), 0n);
  assert.equal(devVested(v, 1350n), 250_000n);
  assert.equal(devVested(v, 2100n), 1_000_000n);
  assert.equal(devVested(v, 99_999n), 1_000_000n);
  assert.equal(devVested({ ...v, devVestingSecs: 0n }, 1100n), 1_000_000n);
  assert.equal(devVested({ ...v, devBuyDone: false }, 5000n), 0n);
  assert.equal(devReleasable({ ...v, devReleasedTokens: 200_000n }, 1350n), 50_000n);
  assert.equal(devReleasable({ ...v, devReleasedTokens: 300_000n }, 1350n), 0n);
  // F5: the holder allocation is carved out and never vests to the creator
  const h = { ...v, devHolderAllocTokens: 400_000n };
  assert.deepEqual([devVested(h, 1350n), devVested(h, 99_999n), devVested({ ...h, devHolderAllocTokens: 1_000_000n }, 99_999n)], [150_000n, 600_000n, 0n]);
});

test("solToLamports / lamportsToSol", () => {
  assert.equal(solToLamports("0.5"), 500_000_000n);
  assert.equal(solToLamports(0.1), 100_000_000n);
  assert.equal(solToLamports("12"), 12_000_000_000n);
  assert.equal(solToLamports(".000000001"), 1n);
  assert.equal(solToLamports(0.3), 300_000_000n);
  for (const bad of ["", "-1", "1e3", "1.0000000001", "abc", "1,5"]) assert.throws(() => solToLamports(bad), `${bad}`);
  assert.throws(() => solToLamports(Number.NaN));
  assert.throws(() => solToLamports(-0.5));
  assert.equal(lamportsToSol(1_500_000_000n), "1.5");
  assert.equal(lamportsToSol(5_000n), "0.000005");
  assert.equal(lamportsToSol(0n), "0");
  assert.equal(lamportsToSol(-1n), "-0.000000001");
});

// ---- U7 (P0.2, P0.3): what pump.fun accepts as text, and as a dev buy -------
test("validateCoinText counts UTF-8 bytes, which is what pump.fun's limits are in", () => {
  const ok = { name: "poomp brick", symbol: "BRICK", uri: "x".repeat(200) };
  assert.deepEqual(validateCoinText(ok), []);
  assert.deepEqual(validateCoinText({ ...ok, name: "a".repeat(32) }), []);
  assert.deepEqual(validateCoinText({ ...ok, name: "a".repeat(33) }), [{ field: "name", bytes: 33, max: 32 }]);
  assert.deepEqual(validateCoinText({ ...ok, symbol: "a".repeat(13) }), []);
  assert.deepEqual(validateCoinText({ ...ok, symbol: "a".repeat(14) }), [{ field: "symbol", bytes: 14, max: 13 }]);
  assert.deepEqual(validateCoinText({ ...ok, uri: "x".repeat(201) }), [{ field: "uri", bytes: 201, max: 200 }]);
  // multi-byte: 16 two-byte characters fit, 17 do not, although 17 characters look shorter than 32
  assert.equal(new TextEncoder().encode("é".repeat(16)).length, 32);
  assert.deepEqual(validateCoinText({ ...ok, name: "é".repeat(16) }), []);
  assert.deepEqual(validateCoinText({ ...ok, name: "é".repeat(17) }), [{ field: "name", bytes: 34, max: 32 }]);
  // one emoji takes four bytes, so eight of them fill a ticker and nine do not
  assert.equal(new TextEncoder().encode("\u{1F9F1}").length, 4);
  assert.deepEqual(validateCoinText({ ...ok, symbol: "\u{1F9F1}".repeat(3) }), []);
  assert.deepEqual(validateCoinText({ ...ok, symbol: "\u{1F9F1}".repeat(4) }), [{ field: "symbol", bytes: 16, max: 13 }]);
  // every field that is too long is reported, with a sentence a form can show
  const all = validateCoinText({ name: "a".repeat(41), symbol: "b".repeat(20), uri: "c".repeat(300) });
  assert.deepEqual(all.map((p) => p.field), ["name", "symbol", "uri"]);
  assert.equal(coinTextProblemMessage(all[0]!), "name is 41 bytes, pump.fun allows 32");
  assert.deepEqual([PUMP_NAME_MAX_BYTES, PUMP_SYMBOL_MAX_BYTES, PUMP_URI_MAX_BYTES], [32, 13, 200]);
});

test("maxDevBuy leaves the bonding curve open, and one notch more completes it", async (t) => {
  const fresh = { initialVirtualToken: 1_073_000_000_000_000n, initialRealToken: 793_100_000_000_000n, seed: 30_000_000_000n };
  const feeBps = 125n;
  const max = maxDevBuy(fresh, feeBps);
  const toComplete = curveRemainingCost({ virtualToken: fresh.initialVirtualToken, virtualQuote: fresh.seed, realToken: fresh.initialRealToken });
  // the cap is the gross cost of the whole curve, less one unit
  assert.equal(max, (toComplete * (10_000n + feeBps) + 9_999n) / 10_000n - 1n);
  assert.ok(max > toComplete, "the cap is a spend, so it is above the net cost");
  // the net amount of a spend at the cap stays under what completes the curve
  for (const bps of [0n, 30n, 95n, 125n, 625n, 1_000n]) {
    const cap = maxDevBuy(fresh, bps);
    assert.ok((cap * 10_000n) / (10_000n + bps) < toComplete, `net at the cap is still under completion (${bps} bps)`);
  }
  assert.equal(maxDevBuy({ ...fresh, seed: 0n }, feeBps), 0n, "a curve with no seed takes nothing");

  // measured against pump.fun's own quote code on the local mainnet snapshot
  const sdkPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = ["4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf", "8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt"].map((k) =>
    path.resolve(sdkPath, `../../scripts/spike/fixtures/mainnet/accounts/${k}.json`),
  );
  if (!files.every((f) => fs.existsSync(f))) return t.skip("mainnet snapshot not present");
  const { PUMP_SDK, newBondingCurve, getBuyV3TokenAmountFromQuoteAmount } = await import("@pump-fun/pump-sdk");
  const { PublicKey } = await import("@solana/web3.js");
  const BN = (await import("bn.js")).default;
  const info = (f: string) => {
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    return { data: Buffer.from(j.account.data[0], "base64"), owner: new PublicKey(j.account.owner), lamports: j.account.lamports, executable: false, rentEpoch: 0 };
  };
  const global = PUMP_SDK.decodeGlobal(info(files[0]!));
  const feeConfig = PUMP_SDK.decodeFeeConfig(info(files[1]!));
  const curve = { ...newBondingCurve(global, PublicKey.default, null, undefined, false), creator: new PublicKey("NsckqkMshq7aoEHnUPA6vDnsquoSiLbVX8LmnZfeieU") };
  const supply = new BN("1000000000000000");
  const tokensFor = (amount: bigint) =>
    BigInt(getBuyV3TokenAmountFromQuoteAmount({ global, feeConfig, mintSupply: supply, bondingCurve: curve, amount: new BN(amount.toString()), curveBaseTokenBalance: supply }).toString());
  const remaining = BigInt(curve.realTokenReserves.toString());
  // the schedule on the snapshot is 95 + 30 bps
  assert.ok(tokensFor(max) < remaining, "at the cap the curve still has coins for sale");
  assert.equal(tokensFor(max), 793_099_999_990_736n);
  assert.equal(tokensFor(max + 10n), remaining, "ten units more buys the whole curve, which completes it");
});

test("quoteDevBuy refuses an amount that would complete the curve in the launch", async () => {
  const { PublicKey } = await import("@solana/web3.js");
  // the fee view is a simulated (never sent) call; this stands in for the node
  const fees = (lp: bigint, protocol: bigint, creator: bigint) => {
    const b = Buffer.alloc(24);
    b.writeBigUInt64LE(lp, 0);
    b.writeBigUInt64LE(protocol, 8);
    b.writeBigUInt64LE(creator, 16);
    return b.toString("base64");
  };
  let simulated = 0;
  const conn = {
    simulateTransaction: async () => {
      simulated++;
      return { value: { err: null, logs: [], returnData: { data: [fees(0n, 95n, 30n)], programId: "x" }, unitsConsumed: 1 } };
    },
  } as unknown as Parameters<typeof quoteDevBuy>[0];
  const { SOL_QUOTE } = await import("../src/index.js");
  const quote = { quote: SOL_QUOTE, decimals: 9, seed: 30_000_000_000n, initialVirtualToken: 1_073_000_000_000_000n, initialRealToken: 793_100_000_000_000n, pumpQuoteAccounts: null, quoteCoinGraduated: null };
  const payer = new PublicKey("NsckqkMshq7aoEHnUPA6vDnsquoSiLbVX8LmnZfeieU");
  const max = maxDevBuy(quote, 125n);
  const at = await quoteDevBuy(conn, { amount: max, slippageBps: 300, payer, quote });
  assert.equal(at.maxAmount, max);
  assert.ok(at.minTokensOut > 0n && at.expectedTokensBeforeFees > at.minTokensOut);
  await assert.rejects(quoteDevBuy(conn, { amount: max + 1n, slippageBps: 300, payer, quote }), /would complete the bonding curve/);
  await assert.rejects(quoteDevBuy(conn, { amount: max * 2n, slippageBps: 300, payer, quote }), /the most this coin's curve takes is/);
  assert.ok(simulated >= 3, "every call reads the fee schedule live");
});

// ---------------------------------------------------------------------------
// version 3. Every vector below is the one the program's own Rust unit tests
// use (programs/vault/src/{state,util}.rs), so the two implementations are
// held to each other and not just to themselves.
// ---------------------------------------------------------------------------

/** The version 2 shape the Rust tests use: a plain SOL coin, 1 percent platform fee, one team member. */
const v2Rules = (creatorBps: number) => ({
  platformFeeBps: 100,
  split: { buybackBps: 5_000, holdersBps: 3_000, creatorBps, reserveBps: 10_000 - 8_000 - creatorBps },
  teamBps: [10_000],
});

test("R-COEX: splitFees with every version 3 field off is what version 2 booked (Rust: allocate_with_zero_v3_bytes_equals_v2)", () => {
  for (const creatorBps of [0, 1, 2_000, 1_999, 10_000 - 8_000]) {
    for (const fresh of [0n, 1n, 2n, 7n, 999n, 1_000n, 123_456n, 10_000_001n, 4_294_967_295n]) {
      const r = v2Rules(creatorBps);
      const s = splitFees(fresh, r);
      // version 2's formula, written out again here
      const toPlatform = (fresh * 100n) / 10_000n;
      const rest = fresh - toPlatform;
      const toBuyback = (rest * 5_000n) / 10_000n;
      const toHolders = (rest * 3_000n) / 10_000n;
      const creatorShare = (rest * BigInt(creatorBps)) / 10_000n;
      const reserveShare = (rest * BigInt(10_000 - 8_000 - creatorBps)) / 10_000n;
      const label = `fresh ${fresh} creator ${creatorBps}`;
      assert.equal(s.platform, toPlatform, label);
      assert.equal(s.buyback, toBuyback, label);
      assert.equal(s.holders, toHolders, label);
      assert.equal(s.creator, creatorShare, label);
      assert.deepEqual(s.team, [creatorShare], label);
      assert.equal(s.reserve, reserveShare, label);
      assert.equal(s.reserveToBuyback, 0n, label);
      assert.equal(s.booked, toPlatform + toBuyback + toHolders + creatorShare + reserveShare, label);
      // version 3's own parts stay at zero
      assert.deepEqual([s.toTrialEscrow, s.creatorRedirected], [0n, 0n], label);
      assert.ok(s.dust < 8n, `dust must stay tiny: ${label}`);
      assert.equal(s.booked + s.dust, fresh, label);
    }
  }
});

test("F5: splitFees routes the creator share by the hold's state (Rust: trial_routing_and_conservation)", () => {
  const fresh = 1_000_000n;
  const toPlatform = (fresh * 100n) / 10_000n;
  const rest = fresh - toPlatform;
  const creatorShare = (rest * 2_000n) / 10_000n;
  const toBuyback = (rest * 5_000n) / 10_000n;
  const r = v2Rules(2_000);

  // running: the whole creator share is held, nothing is credited to the team
  const running = splitFees(fresh, { ...r, trialState: TRIAL_STATE.running });
  assert.equal(running.toTrialEscrow, creatorShare);
  assert.equal(running.creator, 0n);
  assert.deepEqual(running.team, [0n]);
  assert.equal(running.buyback, toBuyback);
  assert.equal(running.creatorRedirected, 0n);
  assert.equal(running.booked + running.dust, fresh);

  // walked away or lapsed: the whole creator share goes to buy and burn
  for (const state of [TRIAL_STATE.walked, TRIAL_STATE.lapsed]) {
    const gone = splitFees(fresh, { ...r, trialState: state });
    assert.equal(gone.creator, 0n, `state ${state}`);
    assert.equal(gone.toTrialEscrow, 0n, `state ${state}`);
    assert.equal(gone.creatorRedirected, creatorShare, `state ${state}`);
    assert.equal(gone.buyback + gone.creatorRedirected, toBuyback + creatorShare, `state ${state}`);
    assert.equal(gone.booked + gone.dust, fresh, `state ${state}`);
  }

  // collected: back to the ordinary per-member route
  const collected = splitFees(fresh, { ...r, trialState: TRIAL_STATE.collected });
  assert.deepEqual(collected.team, [creatorShare]);
  assert.equal(collected.toTrialEscrow, 0n);
  assert.equal(collected.creatorRedirected, 0n);
  // state off reads the same as a version 2 vault
  assert.deepEqual(splitFees(fresh, { ...r, trialState: TRIAL_STATE.off }), splitFees(fresh, r));
});

test("F7: a slot whose claim link expired books to buy and burn, and only that slot (Rust: held_expired_routing)", () => {
  const fresh = 1_000_000n;
  const rest = fresh - (fresh * 100n) / 10_000n;
  const creatorShare = (rest * 2_000n) / 10_000n;
  const two = { ...v2Rules(2_000), teamBps: [6_000, 4_000] };
  const slot0 = (creatorShare * 6_000n) / 10_000n;
  const slot1 = (creatorShare * 4_000n) / 10_000n;

  const s = splitFees(fresh, { ...two, heldExpired: 1 << 1 });
  assert.deepEqual(s.team, [slot0, 0n]);
  assert.equal(s.creator, slot0);
  assert.equal(s.creatorRedirected, slot1);
  assert.equal(s.booked + s.dust, fresh);
  // a bit set for a slot the team does not have changes nothing
  assert.deepEqual(splitFees(fresh, { ...v2Rules(2_000), heldExpired: 1 << 7 }).team, [creatorShare]);
  // a forfeited hold wins over the per-slot route: nothing is credited at all
  const both = splitFees(fresh, { ...two, heldExpired: 0b11, trialState: TRIAL_STATE.lapsed });
  assert.equal(both.creatorRedirected, creatorShare);
  assert.deepEqual(both.team, [0n, 0n]);
});

test("F5: effectiveShares shows the creator share where it actually goes", () => {
  const r = { platformFeeBps: 100, split: { buybackBps: 5_000, holdersBps: 3_000, creatorBps: 2_000, reserveBps: 0 } };
  const off = effectiveShares(r);
  assert.deepEqual([off.creatorBps, off.heldBps, off.buybackBps], [1_980, 0, 4_950]);
  const running = effectiveShares({ ...r, trialState: TRIAL_STATE.running });
  assert.deepEqual([running.creatorBps, running.heldBps, running.buybackBps], [0, 1_980, 4_950]);
  for (const state of [TRIAL_STATE.walked, TRIAL_STATE.lapsed]) {
    const gone = effectiveShares({ ...r, trialState: state });
    assert.deepEqual([gone.creatorBps, gone.heldBps, gone.buybackBps], [0, 0, 6_930], `state ${state}`);
  }
  // every reading still adds up to the whole fee
  for (const s of [off, running, effectiveShares({ ...r, trialState: TRIAL_STATE.walked })]) {
    assert.equal(s.platformBps + s.buybackBps + s.holdersBps + s.creatorBps + s.heldBps + s.reserveBps, 10_000);
  }
});

test("F1: rewardsStallFloor per quote (Rust: stall_floor_for_each_quote)", () => {
  assert.equal(rewardsStallFloor({ quote: { kind: QUOTE_SOL }, seed: 0n }), REWARDS_STALL_FLOOR_LAMPORTS);
  assert.equal(rewardsStallFloor({ quote: { kind: QUOTE_SOL }, seed: 999n }), REWARDS_STALL_FLOOR_LAMPORTS);
  const usdc = (seed: bigint) => rewardsStallFloor({ quote: { kind: QUOTE_USDC }, seed });
  assert.equal(usdc(600_000n), 1_000n);
  assert.equal(usdc(600n), 1n);
  assert.equal(usdc(599n), 1n);
  assert.equal(usdc(0n), 1n);
});

test("F1: rewardsStallAt is the clock the program keeps, and nothing else", () => {
  const base = { quote: { kind: QUOTE_SOL }, seed: 0n, rewardsStallSecs: MIN_REWARDS_STALL_SECS, rewardsDueSince: 1_000n, rewardsAmount: REWARDS_STALL_FLOOR_LAMPORTS };
  assert.equal(rewardsStallAt(base), 1_000n + BigInt(MIN_REWARDS_STALL_SECS));
  assert.equal(rewardsStallAt({ ...base, rewardsStallSecs: 0 }), null, "rule off: nobody can");
  assert.equal(rewardsStallAt({ ...base, rewardsDueSince: 0n }), null, "not due: no clock");
  assert.equal(rewardsStallAt({ ...base, rewardsAmount: REWARDS_STALL_FLOOR_LAMPORTS - 1n }), null, "under the floor: no clock");
  // the clock is `rewardsDueSince` alone: more income does not move it
  assert.equal(rewardsStallAt({ ...base, rewardsAmount: REWARDS_STALL_FLOOR_LAMPORTS * 10n }), 1_000n + BigInt(MIN_REWARDS_STALL_SECS));
});

test("F1: only a tenth of the bucket resets the clock (Rust: only_a_tenth_of_the_bucket_resets_the_clock)", () => {
  assert.equal(stallResetByRound(1_000n, 100n), true);
  assert.equal(stallResetByRound(1_000n, 101n), true);
  assert.equal(stallResetByRound(1_000n, 99n), false);
  assert.equal(stallResetByRound(1_000n, 1n), false);
  assert.equal(stallResetByRound(1_000n, 0n), false);
  // the division rounds down, so a round at the boundary counts
  assert.equal(stallResetByRound(109n, 10n), true);
  assert.equal(stallResetByRound(110n, 10n), false);
  // an empty bucket: any round counts, nothing is being held back
  assert.equal(stallResetByRound(0n, 0n), true);
});

test("F1: devStallAt runs from the latest of the firing, the last round and the notice anchor", () => {
  const v = { rewardsStallSecs: 100, lastDevEpochPostedAt: 0n, stallAnchorTs: 0n };
  const t = { firedAt: 1_000n, pendingTokens: 5n };
  assert.equal(devStallAt(v, t), 1_100n);
  assert.equal(devStallAt({ ...v, lastDevEpochPostedAt: 2_000n }, t), 2_100n, "a round posted later restarts the notice");
  assert.equal(devStallAt({ ...v, stallAnchorTs: 3_000n }, t), 3_100n, "so does a cancelled round or a changed period");
  assert.equal(devStallAt({ ...v, lastDevEpochPostedAt: 500n, stallAnchorTs: 400n }, t), 1_100n, "earlier dates never shorten it");
  assert.equal(devStallAt({ ...v, rewardsStallSecs: 0 }, t), null, "rule off");
  assert.equal(devStallAt(v, { ...t, firedAt: 0n }), null, "not fired");
  assert.equal(devStallAt(v, { ...t, pendingTokens: 0n }), null, "nothing left in the tranche");
});

test("F6: devClockStart and devVested in both modes (Rust: dev_vested_in_both_modes)", () => {
  const base = { devLockedTokens: 1_000n, devHolderAllocTokens: 0n, devCliffSecs: 100n, devVestingSecs: 400n, devLockStartTs: 1_000n, devReleasedTokens: 0n, devBuyDone: false };
  // nothing locked yet: no clock in either mode
  assert.equal(devClockStart(base), null);
  assert.equal(devVested(base, 9_999_999n), 0n);

  // mode 0: the clock is the dev buy
  const mode0 = { ...base, devBuyDone: true };
  assert.equal(devClockStart(mode0), 1_000n);
  assert.equal(devVested(mode0, 1_099n), 0n);
  assert.equal(devVested(mode0, 1_100n), 0n);
  assert.equal(devVested(mode0, 1_200n), 250n);
  assert.equal(devVested(mode0, 1_500n), 1_000n);
  assert.equal(devVested(mode0, 9_999n), 1_000n);

  // mode 1: nothing at all until the latch, however long we wait
  const mode1 = { ...mode0, devVestStart: DEV_VEST_START.graduation };
  assert.equal(devClockStart(mode1), null);
  assert.equal(devVested(mode1, 9_999_999n), 0n);
  const latched = { ...mode1, graduated: true, graduatedAt: 5_000n };
  assert.equal(devClockStart(latched), 5_000n);
  assert.equal(devVested(latched, 5_099n), 0n);
  assert.equal(devVested(latched, 5_200n), 250n);
  assert.equal(devVested(latched, 5_500n), 1_000n);
  // a latch earlier than the dev buy never moves the clock backwards
  assert.equal(devClockStart({ ...latched, graduatedAt: 10n }), 1_000n);
  // the holder allocation never vests to the creator, in either mode
  assert.equal(devVested({ ...mode0, devHolderAllocTokens: 400n }, 9_999n), 600n);
  // zero cliff and zero vesting release everything at once in mode 0 (Rust: dev_vested_with_no_schedule)
  const flat = { ...base, devBuyDone: true, devLockedTokens: 7n, devCliffSecs: 0n, devVestingSecs: 0n, devLockStartTs: 50n };
  assert.equal(devVested(flat, 50n), 7n);
  assert.equal(devVested(flat, 49n), 0n);
  assert.equal(devReleasable({ ...mode0, devReleasedTokens: 100n }, 1_200n), 150n);
});

test("F6: devLockStatus names the phase the site and the keeper both show", () => {
  const base = { devLockedTokens: 1_000n, devHolderAllocTokens: 0n, devCliffSecs: 100n, devVestingSecs: 400n, devLockStartTs: 1_000n, devReleasedTokens: 0n, devBuyDone: true };
  assert.equal(devLockStatus({ ...base, devBuyDone: false }, 9_999n).phase, "none");
  assert.equal(devLockStatus({ ...base, devLockedTokens: 400n, devHolderAllocTokens: 400n }, 9_999n).phase, "none", "nothing vests to the creator");
  const waiting = devLockStatus({ ...base, devVestStart: DEV_VEST_START.graduation }, 9_999_999n);
  assert.deepEqual([waiting.phase, waiting.clockStart, waiting.cliffEnd, waiting.vested], ["waiting-graduation", null, null, 0n]);
  const cliff = devLockStatus(base, 1_050n);
  assert.deepEqual([cliff.phase, cliff.clockStart, cliff.cliffEnd, cliff.vestEnd, cliff.vested], ["cliff", 1_000n, 1_100n, 1_500n, 0n]);
  assert.equal(devLockStatus(base, 1_200n).phase, "unlocking");
  assert.deepEqual([devLockStatus(base, 1_200n).vested, devLockStatus(base, 1_200n).releasable], [250n, 250n]);
  assert.equal(devLockStatus(base, 1_500n).phase, "done");
  assert.equal(devLockStatus({ ...base, devReleasedTokens: 1_000n }, 1_500n).releasable, 0n);
  assert.equal(devLockStatus(base, 1_200n).creatorPortion, 1_000n);
});

test("F6: validateDevLock keeps mode 1 from meaning nothing", () => {
  assert.deepEqual(validateDevLock(0, 0), [], "mode 0 with no schedule is version 2's behaviour");
  assert.deepEqual(validateDevLock(MIN_GRAD_VEST_SECS, 0, { vestStart: DEV_VEST_START.graduation, hasDevBuy: true }), []);
  assert.deepEqual(validateDevLock(0, MIN_GRAD_VEST_SECS, { vestStart: DEV_VEST_START.graduation, hasDevBuy: true }), []);
  const floor = validateDevLock(0, 0, { vestStart: DEV_VEST_START.graduation, hasDevBuy: true });
  assert.match(floor[0]!, /cliff plus vesting must be at least/);
  assert.match(validateDevLock(MIN_GRAD_VEST_SECS - 1, 0, { vestStart: DEV_VEST_START.graduation, hasDevBuy: true })[0]!, /at least/);
  assert.match(validateDevLock(0, 0, { vestStart: DEV_VEST_START.graduation, hasDevBuy: false }).join(" "), /needs a dev buy/);
  assert.match(validateDevLock(0, 0, { vestStart: 2 })[0]!, /dev buy \(0\) or at graduation \(1\)/);
  assert.match(validateDevLock(-1, 0)[0]!, /whole seconds/);
  // the floor is the figure the site prints: 7 days
  assert.equal(MIN_GRAD_VEST_SECS / 86_400, 7);
});

test("F5: validateTrial mirrors init_vault's three refusals", () => {
  const splits = [
    { buybackBps: 5_000, holdersBps: 3_000, creatorBps: 2_000, reserveBps: 0 },
    { buybackBps: 5_000, holdersBps: 3_000, creatorBps: 2_000, reserveBps: 0 },
  ] as const;
  assert.deepEqual(validateTrial({ seconds: 0, quoteKind: QUOTE_SOL, splits }), [], "off is always fine");
  assert.deepEqual(validateTrial({ seconds: MIN_TRIAL_SECS, quoteKind: QUOTE_SOL, splits }), []);
  assert.deepEqual(validateTrial({ seconds: MAX_TRIAL_SECS, quoteKind: QUOTE_USDC, splits }), []);
  assert.match(validateTrial({ seconds: MIN_TRIAL_SECS - 1, quoteKind: QUOTE_SOL, splits })[0]!, /must be 0 \(off\) or/);
  assert.match(validateTrial({ seconds: MAX_TRIAL_SECS + 1, quoteKind: QUOTE_SOL, splits })[0]!, /must be 0 \(off\) or/);
  const noCreator = [
    { buybackBps: 7_000, holdersBps: 3_000, creatorBps: 0, reserveBps: 0 },
    { buybackBps: 7_000, holdersBps: 3_000, creatorBps: 0, reserveBps: 0 },
  ] as const;
  assert.match(validateTrial({ seconds: MIN_TRIAL_SECS, quoteKind: QUOTE_SOL, splits: noCreator })[0]!, /nothing to hold/);
  // one split with a creator share is enough, as on chain
  assert.deepEqual(validateTrial({ seconds: MIN_TRIAL_SECS, quoteKind: QUOTE_SOL, splits: [noCreator[0], splits[1]] }), []);
  assert.match(validateTrial({ seconds: MIN_TRIAL_SECS, quoteKind: QUOTE_CONTROL, splits })[0]!, /SOL or USDC coin/);
  assert.match(validateTrial({ seconds: MIN_TRIAL_SECS, quoteKind: QUOTE_PUMP_COIN, splits })[0]!, /SOL or USDC coin/);
  assert.match(validateTrial({ seconds: MIN_TRIAL_SECS, quoteKind: QUOTE_SOL, splits, devHasShares: true })[0]!, /release dev tokens/);
  // the limits are the figures the site prints: 3 to 90 days, then 14 days to collect
  assert.deepEqual([MIN_TRIAL_SECS / 86_400, MAX_TRIAL_SECS / 86_400, TRIAL_COMMIT_WINDOW_SECS / 86_400], [3, 90, 14]);
});

test("F5: trialStatus walks the whole life of a hold", () => {
  const off = { trialSecs: 0, trialState: TRIAL_STATE.off, trialEndTs: 0n, trialEscrowAmount: 0n };
  assert.deepEqual(trialStatus(off, 1n), { phase: "off", endTs: null, commitByTs: null, held: 0n, destination: "buyback" });
  // a vault made with a hold but never bound: the clock has not started
  const made = { ...off, trialSecs: MIN_TRIAL_SECS };
  assert.equal(trialStatus(made, 1n).phase, "not-started");
  assert.equal(trialStatus(made, 1n).endTs, null);

  const running = { trialSecs: MIN_TRIAL_SECS, trialState: TRIAL_STATE.running, trialEndTs: 1_000n, trialEscrowAmount: 500n };
  const commitBy = 1_000n + BigInt(TRIAL_COMMIT_WINDOW_SECS);
  assert.deepEqual(trialStatus(running, 999n), { phase: "running", endTs: 1_000n, commitByTs: commitBy, held: 500n, destination: "buyback" });
  assert.equal(trialStatus(running, 1_000n).phase, "commit-window", "the hold is over, the creator may collect");
  assert.equal(trialStatus(running, commitBy - 1n).phase, "commit-window");
  assert.equal(trialStatus(running, commitBy).phase, "lapsed-unsettled", "the window closed and no transaction has settled it yet");
  assert.equal(trialStatus({ ...running, trialState: TRIAL_STATE.collected }, commitBy).phase, "committed");
  assert.equal(trialStatus({ ...running, trialState: TRIAL_STATE.walked }, 1n).phase, "walked");
  assert.equal(trialStatus({ ...running, trialState: TRIAL_STATE.lapsed }, 1n).phase, "lapsed");
  // v3 has one destination, whatever the state
  for (const state of Object.values(TRIAL_STATE)) assert.equal(trialStatus({ ...running, trialState: state }, 1n).destination, "buyback");
});

test("F3: validateEarlyRule takes 0 or a window inside the program's limit", () => {
  assert.deepEqual(validateEarlyRule({ windowSlots: 0 }), []);
  assert.deepEqual(validateEarlyRule({ windowSlots: 1 }), []);
  assert.deepEqual(validateEarlyRule({ windowSlots: MAX_SNIPER_WINDOW_SLOTS }), []);
  assert.match(validateEarlyRule({ windowSlots: MAX_SNIPER_WINDOW_SLOTS + 1 })[0]!, /0 \(no rule\) or 1 to 150 slots/);
  assert.match(validateEarlyRule({ windowSlots: -1 })[0]!, /0 \(no rule\)/);
  assert.match(validateEarlyRule({ windowSlots: 1.5 })[0]!, /0 \(no rule\)/);
});

test("F1: validateRules covers the stall rule, and off stays the default", () => {
  const splits = [
    { buybackBps: 5_000, holdersBps: 3_000, creatorBps: 2_000, reserveBps: 0 },
    { buybackBps: 5_000, holdersBps: 3_000, creatorBps: 2_000, reserveBps: 0 },
  ] as const;
  const base = { splits, quoteKind: QUOTE_SOL, buybackMaxSpend: 250_000_000n, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300 };
  assert.deepEqual(validateRules(base), [], "no stall field at all is the rule off");
  assert.deepEqual(validateRules({ ...base, rewardsStallSecs: 0 }), []);
  assert.deepEqual(validateRules({ ...base, rewardsStallSecs: MIN_REWARDS_STALL_SECS }), []);
  assert.deepEqual(validateRules({ ...base, rewardsStallSecs: MAX_REWARDS_STALL_SECS }), []);
  assert.match(validateRules({ ...base, rewardsStallSecs: MIN_REWARDS_STALL_SECS - 1 })[0]!, /0 \(off\) or/);
  assert.match(validateRules({ ...base, rewardsStallSecs: MAX_REWARDS_STALL_SECS + 1 })[0]!, /0 \(off\) or/);
  assert.deepEqual(validateRewardsStall(0), []);
  assert.match(validateRewardsStall(1.5)[0]!, /0 \(off\) or/);
  // the limits are the figures the site prints: 14 to 365 days
  assert.deepEqual([MIN_REWARDS_STALL_SECS / 86_400, MAX_REWARDS_STALL_SECS / 86_400], [14, 365]);
});

test("F7: validateTeam accepts a held row and still catches everything else", () => {
  const w = (n: number) => `${n}`.padStart(32, "1");
  assert.deepEqual(validateTeam([{ wallet: w(2), bps: 6_000 }, { held: true, bps: 4_000 }]), []);
  assert.deepEqual(validateTeam([{ held: true, bps: 10_000 }]), [], "a whole team of one held slot is allowed on chain");
  assert.match(validateTeam([{ bps: 10_000 }])[0]!, /neither a wallet nor a claim link/);
  assert.match(validateTeam([{ wallet: w(2), bps: 5_000 }, { wallet: w(2), bps: 5_000 }])[0]!, /appears twice/);
  // two held rows are two different addresses, so they are never "the same wallet twice"
  assert.deepEqual(validateTeam([{ held: true, bps: 5_000 }, { held: true, bps: 5_000 }]), []);
  assert.match(validateTeam([{ wallet: "11111111111111111111111111111111", bps: 10_000 }])[0]!, /zero address/);
  assert.match(validateTeam([{ held: true, bps: 9_999 }])[0]!, /sum to 10000/);
});
