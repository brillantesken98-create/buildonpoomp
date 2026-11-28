import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chooseBuybackSpend,
  curveBuybackPlan,
  curveRemainingCost,
  devReleasable,
  devVested,
  effectiveShares,
  impactCapBps,
  lamportsToSol,
  minOutFloor,
  poolBuybackPlan,
  quoteVolumeSplit,
  solToLamports,
  splitFees,
  validateDevLock,
  validateRules,
  type PumpFees,
} from "../src/index.js";

const RULES = { platformFeeBps: 100, buybackBps: 5000, holdersBps: 3000, creatorBps: 2000 };

test("splitFees: platform fee first, then the three shares, each rounded down", () => {
  const s = splitFees(1_000_000_000n, RULES);
  assert.deepEqual(s, { platform: 10_000_000n, buyback: 495_000_000n, holders: 297_000_000n, creator: 198_000_000n, dust: 0n, booked: 1_000_000_000n });
});

test("splitFees: rounding remainder is reported as dust and nothing is created or lost", () => {
  // 1_000_003 * 1% = 10_000.03 -> 10_000; rest 990_003; 50% = 495_001.5 -> 495_001; 30% = 297_000.9 -> 297_000; 20% = 198_000.6 -> 198_000
  const s = splitFees(1_000_003n, RULES);
  assert.deepEqual(s, { platform: 10_000n, buyback: 495_001n, holders: 297_000n, creator: 198_000n, dust: 2n, booked: 1_000_001n });
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 2000; i++) {
    const a = Math.floor(rnd() * 10_001);
    const b = Math.floor(rnd() * (10_001 - a));
    const r = { platformFeeBps: Math.floor(rnd() * 1001), buybackBps: a, holdersBps: b, creatorBps: 10_000 - a - b };
    const fresh = BigInt(Math.floor(rnd() * 1e15));
    const x = splitFees(fresh, r);
    assert.equal(x.platform + x.buyback + x.holders + x.creator + x.dust, fresh);
    assert.equal(x.booked + x.dust, fresh);
    assert.ok(x.dust >= 0n && x.dust < 4n, `dust ${x.dust}`);
    for (const v of [x.platform, x.buyback, x.holders, x.creator]) assert.ok(v >= 0n);
  }
});

test("splitFees: edge cases", () => {
  assert.deepEqual(splitFees(0n, RULES), { platform: 0n, buyback: 0n, holders: 0n, creator: 0n, dust: 0n, booked: 0n });
  assert.equal(splitFees(1n, RULES).dust, 1n);
  const all = splitFees(999n, { platformFeeBps: 0, buybackBps: 10_000, holdersBps: 0, creatorBps: 0 });
  assert.equal(all.buyback, 999n);
  assert.equal(splitFees(10_000n, { platformFeeBps: 1000, buybackBps: 0, holdersBps: 0, creatorBps: 10_000 }).creator, 9_000n);
  assert.throws(() => splitFees(-1n, RULES));
});

test("effectiveShares and quoteVolumeSplit", () => {
  assert.deepEqual(effectiveShares(RULES), { platformBps: 100, buybackBps: 4950, holdersBps: 2970, creatorBps: 1980 });
  const q = quoteVolumeSplit(100_000_000_000n, 95n, RULES); // 100 SOL of volume at a 0.95% creator fee
  assert.equal(q.creatorFees, 950_000_000n);
  assert.equal(q.platform, 9_500_000n);
  assert.equal(q.buyback, 470_250_000n);
  assert.equal(q.holders, 282_150_000n);
  assert.equal(q.creator, 188_100_000n);
});

test("validateRules mirrors the program's limits", () => {
  const ok = { buybackBps: 5000, holdersBps: 3000, creatorBps: 2000, buybackMaxSpendLamports: 10_000_000n, buybackMinIntervalSecs: 10, buybackMaxSlippageBps: 50 };
  assert.deepEqual(validateRules(ok), []);
  assert.deepEqual(validateRules({ ...ok, buybackMinIntervalSecs: 86_400, buybackMaxSlippageBps: 1000 }), []);
  assert.equal(validateRules({ ...ok, creatorBps: 2001 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackBps: -1, creatorBps: 7001 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackBps: 5000.5, holdersBps: 2999.5 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMaxSpendLamports: 9_999_999n }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMaxSlippageBps: 49 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMaxSlippageBps: 1001 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMinIntervalSecs: 9 }).length, 1);
  assert.equal(validateRules({ ...ok, buybackMinIntervalSecs: 86_401 }).length, 1);
  assert.deepEqual(validateDevLock(0, 0), []);
  assert.equal(validateDevLock(-1, 0).length, 1);
  assert.equal(validateDevLock(0, 10 * 365 * 86_400 + 1).length, 1);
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

test("impactCapBps: min(venue constant, half of the non-LP fee)", () => {
  assert.equal(impactCapBps(FEES, "curve"), 50n); // 125 / 2 = 62 -> capped at 50
  assert.equal(impactCapBps(FEES, "pool"), 25n);
  assert.equal(impactCapBps({ lpBps: 20n, protocolBps: 5n, creatorBps: 30n }, "pool"), 17n); // LP fee is left out
  assert.equal(impactCapBps({ lpBps: 20n, protocolBps: 5n, creatorBps: 5n }, "curve"), 5n);
  assert.equal(impactCapBps({ lpBps: 100n, protocolBps: 0n, creatorBps: 0n }, "curve"), 0n);
});

test("curveBuybackPlan: allowed = min(bucket, per-call max, impact cap, what the curve has left - 1)", () => {
  const vault = { buybackLamports: 5_000_000_000n, buybackMaxSpendLamports: 1_000_000_000n, buybackMaxSlippageBps: 500 };
  const p = curveBuybackPlan(CURVE, FEES, vault);
  assert.equal(p.impactCap, 150_000_000n); // 0.5% of 30 SOL
  assert.equal(p.allowed, 150_000_000n);
  assert.equal(p.minSpend, 135_000_000n);
  assert.equal(p.available, true);
  assert.equal(p.toComplete, curveRemainingCost(CURVE));
  assert.equal(p.floor(150_000_000n), minOutFloor(CURVE.virtualToken, CURVE.virtualQuote, 150_000_000n, 125n, 500n));
  // per-call max binds
  assert.equal(curveBuybackPlan(CURVE, FEES, { ...vault, buybackMaxSpendLamports: 20_000_000n }).allowed, 20_000_000n);
  // bucket binds; below 0.001 SOL nothing is available
  assert.equal(curveBuybackPlan(CURVE, FEES, { ...vault, buybackLamports: 40_000_000n }).allowed, 40_000_000n);
  assert.equal(curveBuybackPlan(CURVE, FEES, { ...vault, buybackLamports: 999_999n }).available, false);
  // a curve one step from completion: the vault never makes the completing buy
  const nearEnd = { virtualToken: 280_000_000_000_000n, virtualQuote: 114_900_000_000n, realToken: 100_000_000_000n };
  const pe = curveBuybackPlan(nearEnd, FEES, vault);
  assert.equal(pe.toComplete, (nearEnd.virtualQuote * nearEnd.realToken) / (nearEnd.virtualToken - nearEnd.realToken));
  assert.equal(pe.allowed, pe.toComplete! - 1n);
  // zero non-LP fee: cap is zero, buybacks stop
  assert.equal(curveBuybackPlan(CURVE, { lpBps: 0n, protocolBps: 0n, creatorBps: 0n }, vault).available, false);
});

test("poolBuybackPlan: 25 bps venue cap, no completion bound", () => {
  const vault = { buybackLamports: 5_000_000_000n, buybackMaxSpendLamports: 1_000_000_000n, buybackMaxSlippageBps: 300 };
  const fees = { lpBps: 20n, protocolBps: 5n, creatorBps: 95n };
  const p = poolBuybackPlan(200_000_000_000_000n, 400_000_000_000n, fees, vault);
  assert.equal(p.capBps, 25n);
  assert.equal(p.impactCap, 1_000_000_000n);
  assert.equal(p.toComplete, null);
  assert.equal(p.floor(1_000_000_000n), minOutFloor(200_000_000_000_000n, 400_000_000_000n, 1_000_000_000n, 120n, 300n));
  assert.throws(() => poolBuybackPlan(0n, 1n, fees, vault));
});

test("slippage bound: the keeper's min_tokens_out is never below the program's floor and never looser than the vault allows", () => {
  const vault = { buybackLamports: 5_000_000_000n, buybackMaxSpendLamports: 1_000_000_000n, buybackMaxSlippageBps: 300 };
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
  const p = curveBuybackPlan(CURVE, FEES, { buybackLamports: 5_000_000_000n, buybackMaxSpendLamports: 1_000_000_000n, buybackMaxSlippageBps: 300 });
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
