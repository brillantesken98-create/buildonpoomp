import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL as FORM_COPY, CLAIM_BOX, EARLY, GRAD, HELD, HOLD, STALL } from "../lib/copy/form";
import { MORE_IDS, gradVestError, heldDeadlineAt, heldRows, moreBlocked, moreIsOn, moreOn, moreState } from "../lib/launch-extras";
import { fromLaunchQuery, toLaunchQuery } from "../lib/launch-link";
import { PRESET_IDS, PRESET_QUERY, presetOf, presetValues } from "../lib/presets";
import { Keypair } from "@solana/web3.js";
import { BUYBACK_LIMITS, DEFAULT_SPLIT, EMPTY_VALUES, FIELD_LABEL, FIELD_ORDER, devBuyUnlockLine, initialValues, lockSchedule, toInput, validate, validateValues, validatedFacts, type FormValues, type LaunchInput } from "../lib/launch";
import { EXTRAS, EXTRAS_TEXT, HELP, PAYOUT_WITH_TEAM, STEP } from "../components/panels/launch/copy";
import {
  EXTRAS_KEYS, EXTRA_LIMITS, FORM_LIMITS, NO_EXTRAS, OPTION_IDS, PAIR_DECIMALS, SAY,
  addressProblem, blocked, creatorPart, devHolderBps, extrasDefaults, extrasFacts, extrasOn, holderPart, isOn, mergeMilestones, parseExtras, parsePercentBps, parseWhole, reserveDeadlineAt, reserveShown, rowState, rulesDigest, splitOut, spotOf, teamError, toSdkParams, validateExtras, wholeAtLeast,
  type LaunchExtras, type LaunchFacts, type MapContext, type SdkParams,
} from "../lib/launch-extras";

// @bop/sdk is ESM only and this package's tests run as CommonJS, so it is loaded with import() (as lib/chain does).
let sdk: typeof import("@bop/sdk");
let FACTS: LaunchFacts;
before(async () => {
  sdk = await import("@bop/sdk");
  // What pump.fun gave a new coin on the local test bed: a SOL seed of 30 SOL, a USDC seed of 4,605.28 USDC.
  const pairFacts = (seed: bigint, decimals: number) => {
    const virtualToken = BigInt("1073000000000000");
    const gradCap = sdk.gradCapOf({ virtualToken, virtualQuote: seed, realToken: BigInt("793100000000000") });
    return { decimals, seed, launchCap: (seed * sdk.FIXED_SUPPLY) / virtualToken, gradCap, ...sdk.milestoneFloors(seed, gradCap) };
  };
  FACTS = { sol: pairFacts(BigInt("30000000000"), 9), usdc: pairFacts(BigInt("4605280000"), 6) };
});

const WALLET = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const W2 = "8ZzpBJ4DbVHLgcRt3fCJCmDhCQ5bJtvxKXBhfTiG2mzi";
const W3 = "Fh3Hc8NPyVKFUUQMuMCHxvkRdtSZ1gy5VX8q1aD6mXyG";
const LAUNCHER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const MINT = "So11111111111111111111111111111111111111112";
const CTX: MapContext = { buyback: BUYBACK_LIMITS, devBuySlippageBps: 500 };
const file = { type: "image/png", size: 10, name: "x" } as unknown as File;
const values = (over: Partial<FormValues> = {}): FormValues => ({ ...EMPTY_VALUES, name: "brick", symbol: "BRICK", image: file, payoutWallet: WALLET, ...over });
const input = (over: Partial<FormValues> = {}): LaunchInput => toInput(values(over));
const with_ = (extras: Partial<LaunchExtras>): LaunchExtras => ({ ...NO_EXTRAS, ...extras });
const check = (extras: Partial<LaunchExtras>, facts?: LaunchFacts | null) => validateExtras(with_(extras), { split: DEFAULT_SPLIT }, facts);
/** A mapped team as the SDK's own check takes it: a held row carries no wallet there. */
const sdkTeam = (team: NonNullable<SdkParams["team"]>) => team.map((t) => ("held" in t ? { held: true, bps: t.bps } : t));
test("the limits this file mirrors are the SDK's", () => {
  assert.deepEqual(
    [EXTRA_LIMITS.bps, EXTRA_LIMITS.maxTeam, EXTRA_LIMITS.maxMilestones, EXTRA_LIMITS.maxDevReleaseBps, EXTRA_LIMITS.minLookbackSecs, EXTRA_LIMITS.maxLookbackSecs, EXTRA_LIMITS.minEligibleFloor, EXTRA_LIMITS.minEligibleCeil],
    [Number(sdk.BPS_DENOMINATOR), sdk.MAX_TEAM, sdk.MAX_MILESTONES, sdk.MAX_DEV_RELEASE_BPS, sdk.MIN_LOYALTY_LOOKBACK_SECS, sdk.MAX_LOYALTY_LOOKBACK_SECS, sdk.MIN_ELIGIBLE_BALANCE_FLOOR.toString(), sdk.MIN_ELIGIBLE_BALANCE_CEIL.toString()],
  );
  assert.deepEqual(
    [EXTRA_LIMITS.minDeadlineSecs, EXTRA_LIMITS.maxDeadlineSecs, EXTRA_LIMITS.intervalSecs, EXTRA_LIMITS.minConfirmSecs, EXTRA_LIMITS.minConfirmSecsDev, EXTRA_LIMITS.maxConfirmSecs, EXTRA_LIMITS.seedMaxSpendDivisor],
    [sdk.MIN_RESERVE_DEADLINE_SECS, sdk.MAX_RESERVE_DEADLINE_SECS, sdk.MILESTONE_INTERVAL_SECS, sdk.MIN_CONFIRM_SECS, sdk.MIN_CONFIRM_SECS_DEV, sdk.MAX_CONFIRM_SECS, Number(sdk.SEED_MAX_SPEND_DIVISOR)],
  );
  assert.deepEqual([PAIR_DECIMALS.sol, PAIR_DECIMALS.usdc], [9, 6]);
  // every hour the form accepts is a whole number of the program's 5-minute intervals
  assert.equal((3600 % EXTRA_LIMITS.intervalSecs), 0);
});

test("with every extra off the launch is exactly the one the form always sent: the same keys, the same values", () => {
  // what lib/chain/launch.ts built before the extras existed, with its addresses as text
  const today = (dev: SdkParams["devBuy"]): SdkParams => ({
    launcher: LAUNCHER, mint: MINT, uri: "https://x/m/1.json", name: "brick", symbol: "BRICK", mayhemMode: false,
    quote: { kind: "sol" },
    rules: {
      bonding: { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500, burnReserveBps: 0 },
      graduated: { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500, burnReserveBps: 0 },
      locked: false,
    },
    creatorPayoutWallet: WALLET,
    buyback: { maxSpend: 250_000_000n, minIntervalSeconds: 60, maxSlippageBps: 300 },
    devBuy: dev,
  });
  assert.deepEqual(input().extras, NO_EXTRAS, "an untouched form parses to no extras at all");
  assert.deepEqual(toSdkParams(input(), LAUNCHER, MINT, "https://x/m/1.json", CTX), today(undefined));
  assert.deepEqual(
    toSdkParams(input({ devBuyOn: true, devSol: "0.4", cliffDays: "30", vestDays: "180" }), LAUNCHER, MINT, "https://x/m/1.json", CTX),
    today({ solAmount: 0.4, slippageBps: 500, cliffSeconds: 30 * 86400, vestSeconds: 150 * 86400 }),
  );
  // fields typed into an option that was then left off change nothing
  const dormant = input({ loyaltyBoostPct: "99", team: [{ wallet: W2, pct: "40" }], reservePct: "50", burnMilestones: [{ cap: "100", releasePct: "100" }], devMilestones: [{ cap: "1", releasePct: "99" }], confirmHours: "x", gradSplit: { buybackBurnBps: 0, holderRewardsBps: 0, creatorPayoutBps: 10000 } });
  assert.deepEqual(toSdkParams(dormant, LAUNCHER, MINT, "https://x/m/1.json", CTX), today(undefined));
  assert.deepEqual(validate(dormant, { forLaunch: true }), {}, "and nothing about them is checked");
  // the query string still prefills the split, and the second split starts as a copy of it
  const fromQuery = initialValues({ burn: "50", holders: "30", creator: "20" });
  assert.deepEqual([fromQuery.split, fromQuery.gradSplit, fromQuery.gradOn], [{ buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000 }, { buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000 }, false]);
  assert.deepEqual(extrasDefaults(DEFAULT_SPLIT).team, [{ wallet: "", pct: "100" }]);
  // every new field has a label and a place in the reading order
  for (const key of EXTRAS_KEYS) assert.ok(FIELD_LABEL[key] && FIELD_ORDER.includes(key), key);
  assert.ok(FIELD_ORDER.indexOf("vestDays") < FIELD_ORDER.indexOf(EXTRAS_KEYS[0]), "the extras come after the dev buy's fields");
});

test("text to numbers: whole numbers and two-decimal percents only", () => {
  assert.deepEqual([parseWhole("12"), parseWhole(" 7 "), parseWhole("0")], [12, 7, 0]);
  for (const bad of ["", "1.5", "-1", "1e3", "1,000", "abc"]) assert.ok(Number.isNaN(parseWhole(bad)), bad);
  assert.deepEqual([parsePercentBps("100"), parsePercentBps("33.33"), parsePercentBps("0.5"), parsePercentBps("12.3")], [10000, 3333, 50, 1230]);
  for (const bad of ["", "33.333", "-5", "1e1", "5%"]) assert.ok(Number.isNaN(parsePercentBps(bad)), bad);
});

test("a second split after graduation: both are sent, each must add up to 100%", () => {
  const grad = { buybackBurnBps: 2000, holderRewardsBps: 5000, creatorPayoutBps: 3000 };
  const p = toSdkParams(input({ gradOn: true, gradSplit: grad }), LAUNCHER, MINT, "u", CTX);
  assert.deepEqual(p.rules.bonding, { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500, burnReserveBps: 0 });
  assert.deepEqual(p.rules.graduated, { buybackBurnBps: 2000, holderRewardsBps: 5000, creatorPayoutBps: 3000, burnReserveBps: 0 });
  assert.equal(check({ gradSplit: grad }).gradSplit, undefined);
  assert.match(check({ gradSplit: { ...grad, creatorPayoutBps: 2500 } }).gradSplit ?? "", /must add up to 100%\. They add up to 95%/);
  assert.match(check({ gradSplit: { buybackBurnBps: -500, holderRewardsBps: 5500, creatorPayoutBps: 5000 } }).gradSplit ?? "", /between 0% and 100%/);
  // what the SDK's own check says about the pair of splits that is sent
  assert.deepEqual(sdk.validateRules({ splits: [toSplit(p.rules.bonding), toSplit(p.rules.graduated)], quoteKind: 0, buybackMaxSpend: p.buyback.maxSpend!, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300 }), []);
});
const toSplit = (s: SdkParams["rules"]["bonding"]) => ({ buybackBps: s.buybackBurnBps, holdersBps: s.holderRewardsBps, creatorBps: s.creatorPayoutBps, reserveBps: s.burnReserveBps });

test("loyalty weighting: every limit at its edge, and the mapping to seconds and base units", () => {
  const loyalty = (boostPct: number, lookbackDays: number, coins: number) => check({ loyalty: { boostBps: boostPct * 100, lookbackDays }, minEligibleCoins: coins });
  assert.deepEqual(loyalty(0, 1, 10_000), {});
  assert.deepEqual(loyalty(100, 30, 1_000_000), {});
  assert.match(loyalty(101, 7, 10_000).loyaltyBoost ?? "", /0 to 100/);
  assert.match(loyalty(50, 0, 10_000).loyaltyLookback ?? "", /1 to 30/);
  assert.match(loyalty(50, 31, 10_000).loyaltyLookback ?? "", /1 to 30/);
  assert.match(loyalty(50, 7, 9_999).minEligible ?? "", /10,000 to 1,000,000/);
  assert.match(loyalty(50, 7, 1_000_001).minEligible ?? "", /10,000 to 1,000,000/);
  assert.match(loyalty(NaN, NaN, NaN).loyaltyBoost ?? "", /whole percent/);
  for (const [boostPct, days, coins] of [[0, 1, 10_000], [100, 30, 1_000_000], [50, 7, 10_000]] as const) {
    const p = toSdkParams(input({ loyaltyOn: true, loyaltyBoostPct: String(boostPct), loyaltyLookbackDays: String(days), minEligibleCoins: String(coins) }), LAUNCHER, MINT, "u", CTX);
    assert.deepEqual([p.loyalty, p.minEligibleBalance], [{ boostBps: boostPct * 100, lookbackSeconds: days * 86400 }, BigInt(coins) * 1_000_000n]);
    assert.deepEqual(sdk.validateLoyalty({ loyaltyMode: 1, loyaltyBoostBps: p.loyalty!.boostBps, loyaltyLookbackSecs: p.loyalty!.lookbackSeconds, minEligibleBalance: p.minEligibleBalance!, devHasShares: false }), []);
  }
  assert.equal(toSdkParams(input({ loyaltyOn: true }), LAUNCHER, MINT, "u", CTX).minEligibleBalance, sdk.MIN_ELIGIBLE_BALANCE_FLOOR, "the site's starting minimum is the program's floor");
  // off: neither is sent, so the SDK sends mode 0 and no minimum
  const off = toSdkParams(input(), LAUNCHER, MINT, "u", CTX);
  assert.ok(!("loyalty" in off) && !("minEligibleBalance" in off));
});

test("a team: 1 to 8 distinct ordinary wallets whose shares add up to exactly 100%", () => {
  const team = (...rows: [string, number][]) => teamError(rows.map(([wallet, bps]) => ({ wallet, bps })));
  assert.equal(team([WALLET, 10000]), undefined);
  assert.equal(team([WALLET, 3334], [W2, 3333], [W3, 3333]), undefined);
  assert.match(team([WALLET, 5000], [W2, 4999]) ?? "", /add up to 99\.99%\. They must add up to 100%/);
  assert.match(team([WALLET, 5000], [WALLET, 5000]) ?? "", /Wallet 2 is in the list twice/);
  assert.match(team([WALLET, 5000], ["11111111111111111111111111111111", 5000]) ?? "", /Wallet 2: that address belongs to nobody/);
  assert.match(team([WALLET, 5000], ["not-an-address", 5000]) ?? "", /Wallet 2: that is not a Solana address/);
  assert.match(team([WALLET, 5000], ["", 5000]) ?? "", /Wallet 2: paste a Solana address/);
  assert.match(team([WALLET, NaN]) ?? "", /Wallet 1: type a share/);
  assert.match(team([WALLET, 10001]) ?? "", /Wallet 1: type a share/);
  assert.match(team() ?? "", /1 to 8 wallets/);
  const eight = Array.from({ length: 8 }, (): [string, number] => [Keypair.generate().publicKey.toBase58(), 1250]);
  assert.equal(team(...eight), undefined, "8 is allowed");
  assert.match(team(...eight, [LAUNCHER, 0]) ?? "", /1 to 8 wallets/);
  assert.equal(addressProblem(WALLET), null);
  // the mapping, and the SDK's own check of what is sent
  const p = toSdkParams(input({ teamOn: true, team: [{ wallet: ` ${WALLET} `, pct: "50" }, { wallet: W2, pct: "33.33" }, { wallet: W3, pct: "16.67" }] }), LAUNCHER, MINT, "u", CTX);
  assert.deepEqual(p.team, [{ wallet: WALLET, bps: 5000 }, { wallet: W2, bps: 3333 }, { wallet: W3, bps: 1667 }]);
  assert.deepEqual(sdk.validateTeam(sdkTeam(p.team!)), []);
  assert.equal(p.creatorPayoutWallet, WALLET, "the payout wallet is unchanged: it still receives the vested dev tokens");
  assert.ok(!("team" in toSdkParams(input(), LAUNCHER, MINT, "u", CTX)), "off: no team is sent, so the SDK sends the payout wallet alone");
});

test("burn milestones: the reserve comes out of buyback and burn in both splits, and never exceeds the smaller one", () => {
  const grad = { buybackBurnBps: 2000, holderRewardsBps: 5000, creatorPayoutBps: 3000 };
  assert.deepEqual(splitOut(DEFAULT_SPLIT, 1000), { buybackBurnBps: 5000, holderRewardsBps: 2500, creatorPayoutBps: 1500, burnReserveBps: 1000 });
  const on = { burnOn: true, reservePct: "20", reserveDeadlineDays: "90", burnMilestones: [{ cap: "100", releasePct: "40" }, { cap: "500", releasePct: "60" }], confirmHours: "1" };
  const p = toSdkParams(input({ ...on, gradOn: true, gradSplit: grad }), LAUNCHER, MINT, "u", { ...CTX, reserveDeadlineTs: 2_000_000_000 });
  assert.deepEqual(p.rules.bonding, { buybackBurnBps: 4000, holderRewardsBps: 2500, creatorPayoutBps: 1500, burnReserveBps: 2000 });
  assert.deepEqual(p.rules.graduated, { buybackBurnBps: 0, holderRewardsBps: 5000, creatorPayoutBps: 3000, burnReserveBps: 2000 });
  for (const s of [p.rules.bonding, p.rules.graduated]) assert.equal(s.buybackBurnBps + s.holderRewardsBps + s.creatorPayoutBps + s.burnReserveBps, 10000);
  assert.deepEqual(p.milestones, { confirmSeconds: 3600, items: [{ threshold: 100_000_000_000n, burnReserveReleaseBps: 4000, devReleaseBps: 0 }, { threshold: 500_000_000_000n, burnReserveReleaseBps: 6000, devReleaseBps: 0 }] });
  assert.equal(p.reserveDeadline, 2_000_000_000);
  // one percent more than the smaller buyback share is refused, and the message names where the smaller one is
  const burn = (reservePct: number, deadlineDays = 90, gradSplit: LaunchExtras["gradSplit"] = null) => validateExtras(with_({ gradSplit, burn: { reserveBps: reservePct * 100, deadlineDays, milestones: [{ cap: 100, releaseBps: 10000 }] }, confirmHours: 1 }), { split: DEFAULT_SPLIT });
  assert.deepEqual(burn(60), {});
  assert.match(burn(61).reservePct ?? "", /Only 60% goes to buyback and burn, so at most 60% can be set aside/);
  assert.deepEqual(burn(20, 90, grad), {});
  assert.match(burn(21, 90, grad).reservePct ?? "", /Only 20% goes to buyback and burn after graduation, so at most 20% can be set aside/);
  assert.match(burn(61, 90, { buybackBurnBps: 8000, holderRewardsBps: 1000, creatorPayoutBps: 1000 }).reservePct ?? "", /Only 60% goes to buyback and burn while on the bonding curve/);
  assert.match(burn(0).reservePct ?? "", /whole percent, 1 or more/);
  // the deadline: one day inside the program's 7 to 730 days
  assert.deepEqual([FORM_LIMITS.deadlineDays.min, FORM_LIMITS.deadlineDays.max], [8, 729]);
  assert.deepEqual([burn(10, 8), burn(10, 729)], [{}, {}]);
  assert.match(burn(10, 7).reserveDeadline ?? "", /8 to 729/);
  assert.match(burn(10, 730).reserveDeadline ?? "", /8 to 729/);
});

test("the burn deadline is fixed once, when the launch is priced, and every build of that launch carries it", () => {
  const x = input({ burnOn: true, burnMilestones: [{ cap: "100", releasePct: "100" }], reserveDeadlineDays: "8" }).extras;
  const now = 1_800_000_000_000;
  assert.equal(reserveDeadlineAt(x, now), 1_800_000_000 + 8 * 86400);
  assert.equal(reserveDeadlineAt(NO_EXTRAS, now), null);
  // at both ends of the form's range the SDK's own window (7 to 730 days, 300 seconds inside) still holds an hour later
  for (const days of [FORM_LIMITS.deadlineDays.min, FORM_LIMITS.deadlineDays.max]) {
    const ts = reserveDeadlineAt({ ...x, burn: { ...x.burn!, deadlineDays: days } }, now)!;
    const later = now / 1000 + 3600;
    assert.ok(ts >= later + sdk.MIN_RESERVE_DEADLINE_SECS + 300 && ts <= later + sdk.MAX_RESERVE_DEADLINE_SECS - 300, String(days));
  }
  const burning = input({ burnOn: true, burnMilestones: [{ cap: "100", releasePct: "100" }] });
  assert.throws(() => toSdkParams(burning, LAUNCHER, MINT, "u", CTX), /needs its deadline fixed/);
  const a = toSdkParams(burning, LAUNCHER, MINT, "u", { ...CTX, reserveDeadlineTs: 1_900_000_000 });
  const b = toSdkParams(burning, LAUNCHER, MINT, "another-uri", { ...CTX, reserveDeadlineTs: 1_900_000_000 });
  assert.deepEqual([a.reserveDeadline, b.reserveDeadline], [1_900_000_000, 1_900_000_000]);
  assert.ok(!("reserveDeadline" in toSdkParams(input(), LAUNCHER, MINT, "u", { ...CTX, reserveDeadlineTs: 1_900_000_000 })), "no reserve, no deadline: the SDK refuses one without the other");
  // the test-only limits never ride along unless they were handed in
  assert.ok(!("testLimits" in a.milestones!));
  assert.deepEqual(toSdkParams(burning, LAUNCHER, MINT, "u", { ...CTX, reserveDeadlineTs: 1, testLimits: { intervalSecs: 2, minConfirmSecs: 24, minConfirmSecsDev: 24, maxConfirmSecs: 4032 } }).milestones?.testLimits?.intervalSecs, 2);
});

test("milestone rows: readings, shares, how many, and the floors read from pump.fun", () => {
  const burn = (milestones: [number, number][], confirmHours = 1, facts?: LaunchFacts) => validateExtras(with_({ burn: { reserveBps: 1000, deadlineDays: 90, milestones: milestones.map(([cap, pct]) => ({ cap, releaseBps: pct * 100 })) }, confirmHours }), { split: DEFAULT_SPLIT }, facts);
  assert.match(burn([]).burnMilestones ?? "", /Add at least one milestone/);
  assert.deepEqual(burn([[100, 100]]), {});
  assert.deepEqual(burn([[500, 60], [100, 40]]), {}, "the order they are typed in does not matter: they are sorted");
  assert.match(burn([[100, 60], [500, 39]]).burnMilestones ?? "", /release 99% of what is set aside\. They must release exactly 100%/);
  assert.match(burn([[100, 60], [500, 41]]).burnMilestones ?? "", /release 101%/);
  assert.match(burn([[100, 50], [100, 50]]).burnMilestones ?? "", /Milestone 2 has the same reading/);
  assert.match(burn([[0, 100]]).burnMilestones ?? "", /Milestone 1: type the reading in whole SOL/);
  assert.match(burn([[NaN, 100]]).burnMilestones ?? "", /Milestone 1: type the reading/);
  assert.match(burn([[100, 0]]).burnMilestones ?? "", /whole percent from 1 to 100/);
  const eight: [number, number][] = [[100, 30], ...Array.from({ length: 7 }, (_, i): [number, number] => [200 + i, 10])];
  assert.deepEqual(burn(eight), {}, "8 is allowed");
  // confirmation time: whole hours, 1 to 168; with dev milestones at least 6
  assert.deepEqual([FORM_LIMITS.confirmHours.min, FORM_LIMITS.confirmHours.minDev, FORM_LIMITS.confirmHours.max], [1, 6, 168]);
  assert.deepEqual([burn([[100, 100]], 1), burn([[100, 100]], 168)], [{}, {}]);
  assert.match(burn([[100, 100]], 0).confirmHours ?? "", /1 to 168/);
  assert.match(burn([[100, 100]], 169).confirmHours ?? "", /1 to 168/);
  // the first-threshold floor is twice the seed, live from the chain: 60 SOL on the test bed
  assert.equal(wholeAtLeast(FACTS.sol.firstThresholdMin, 9), 60);
  assert.deepEqual(burn([[60, 100]], 1, FACTS), {});
  assert.match(burn([[59, 100]], 1, FACTS).burnMilestones ?? "", /Milestone 1: the lowest reading allowed is 60 SOL/);
  assert.deepEqual(burn([[59, 100]], 1), {}, "with no chain read the floor is not guessed");
  assert.equal(wholeAtLeast(1n, 9), 1);
  assert.equal(wholeAtLeast(60_000_000_001n, 9), 61, "a floor that is not a whole number rounds up");

  const dev = (milestones: [number, number][], confirmHours = 6, facts?: LaunchFacts, more: Partial<LaunchExtras> = {}) => validateExtras(with_({ devMilestones: milestones.map(([cap, pct]) => ({ cap, releaseBps: pct * 100 })), minEligibleCoins: 10_000, confirmHours, ...more }), { split: DEFAULT_SPLIT }, facts);
  assert.deepEqual(dev([[1000, 25]]), {});
  assert.match(dev([[1000, 26]]).devMilestones ?? "", /from 1 to 25\. One milestone can release at most 25%/);
  assert.match(dev([[1000, 0]]).devMilestones ?? "", /from 1 to 25/);
  assert.deepEqual(dev([[1000, 25], [2000, 25], [3000, 25], [4000, 25]]), {}, "the whole lock can go to holders, a quarter at a time");
  assert.match(dev([[1000, 25], [2000, 25], [3000, 25], [4000, 25], [5000, 1]]).devMilestones ?? "", /release 101% of the dev tokens\. That cannot be more than 100%/);
  assert.match(dev([]).devMilestones ?? "", /Add at least one milestone/);
  assert.match(dev([[1000, 25]], 5).confirmHours ?? "", /6 to 168\. A milestone that releases dev tokens needs at least 6/);
  assert.deepEqual(dev([[1000, 25]], 6), {});
  assert.match(dev([[1000, 25]], 6, undefined, { minEligibleCoins: NaN }).minEligible ?? "", /10,000 to 1,000,000/);
  // the dev floor is one and a half times the graduation reading, live
  const devMin = wholeAtLeast(FACTS.sol.devThresholdMin, 9);
  assert.ok(devMin > 60, String(devMin));
  assert.deepEqual(dev([[devMin, 25]], 6, FACTS), {});
  assert.match(dev([[devMin - 1, 25]], 6, FACTS).devMilestones ?? "", new RegExp(`lowest reading allowed is ${devMin.toLocaleString("en-US")} SOL, one and a half times the reading at graduation`));
  // 8 different readings across both lists at most
  const many = validateExtras(with_({ burn: { reserveBps: 1000, deadlineDays: 90, milestones: [[100, 50], [200, 50], [300, 0]].filter(([, p]) => p).map(([cap, p]) => ({ cap, releaseBps: p * 100 })) }, devMilestones: Array.from({ length: 7 }, (_, i) => ({ cap: 1000 + i, releaseBps: 100 })), minEligibleCoins: 10_000, confirmHours: 6 }), { split: DEFAULT_SPLIT });
  assert.match(many.burnMilestones ?? "", /at most 8 milestones, counting burn and dev-lock ones with different readings\. This has 9/);
});

test("burn and dev rows with the same reading become one milestone of the vault's one table, lowest first", () => {
  assert.deepEqual(
    mergeMilestones([{ cap: 500, releaseBps: 6000 }, { cap: 100, releaseBps: 4000 }], [{ cap: 500, releaseBps: 2500 }, { cap: 900, releaseBps: 1000 }], 9),
    [
      { threshold: 100_000_000_000n, burnReserveReleaseBps: 4000, devReleaseBps: 0 },
      { threshold: 500_000_000_000n, burnReserveReleaseBps: 6000, devReleaseBps: 2500 },
      { threshold: 900_000_000_000n, burnReserveReleaseBps: 0, devReleaseBps: 1000 },
    ],
  );
  assert.deepEqual(mergeMilestones([{ cap: 23000, releaseBps: 10000 }], [], 6), [{ threshold: 23_000_000_000n, burnReserveReleaseBps: 10000, devReleaseBps: 0 }], "USDC readings are in millionths");
  assert.deepEqual(mergeMilestones([], [], 9), []);
  // rows still being typed do not break the table the review draws
  assert.deepEqual(mergeMilestones([{ cap: NaN, releaseBps: 10000 }, { cap: 100, releaseBps: NaN }, { cap: 200, releaseBps: 5000 }], [{ cap: NaN, releaseBps: NaN }], 0), [{ threshold: BigInt(200), burnReserveReleaseBps: 5000, devReleaseBps: 0 }]);
});

test("dev-lock milestones need a dev buy and always send a minimum balance; turning the dev buy off turns them off", () => {
  const on = { devBuyOn: true, devSol: "0.5", devMsOn: true, devMilestones: [{ cap: "700", releasePct: "25" }], confirmHours: "6" };
  const p = toSdkParams(input(on), LAUNCHER, MINT, "u", CTX);
  assert.deepEqual(p.milestones, { confirmSeconds: 21600, items: [{ threshold: 700_000_000_000n, burnReserveReleaseBps: 0, devReleaseBps: 2500 }] });
  assert.equal(p.minEligibleBalance, 10_000_000_000n, "the minimum balance is sent though loyalty weighting is off");
  assert.ok(!("loyalty" in p) && p.devBuy);
  const off = input({ ...on, devBuyOn: false });
  assert.equal(off.extras.devMilestones, null);
  assert.deepEqual([off.extras.minEligibleCoins, off.extras.confirmHours], [null, null]);
  const q = toSdkParams(off, LAUNCHER, MINT, "u", CTX);
  assert.ok(!("milestones" in q) && !("minEligibleBalance" in q) && q.devBuy === undefined);
  assert.equal(blocked("devms", values({ ...on, devBuyOn: false })), "needs a dev buy");
  assert.equal(rowState("devms", values({ ...on, devBuyOn: false })), "needs a dev buy");
  assert.equal(rowState("devms", values(on)), "1 milestone, 25% released");
});

test("USDC: the pair is sent, the dev buy is in millionths of a USDC, and the buyback maximum is left to the SDK", () => {
  const p = toSdkParams(input({ pair: "usdc", devBuyOn: true, devSol: "50.5", cliffDays: "0", vestDays: "10", burnOn: true, burnMilestones: [{ cap: "23000", releasePct: "100" }], confirmHours: "1" }), LAUNCHER, MINT, "u", { ...CTX, reserveDeadlineTs: 1_900_000_000 });
  assert.deepEqual(p.quote, { kind: "usdc" });
  assert.deepEqual(p.devBuy, { amount: 50_500_000n, slippageBps: 500, cliffSeconds: 0, vestSeconds: 864000 });
  assert.ok(!("solAmount" in p.devBuy!), "never solAmount on a USDC coin: the SDK refuses it");
  assert.deepEqual(p.buyback, { minIntervalSeconds: 60, maxSlippageBps: 300 });
  assert.equal(p.milestones?.items[0].threshold, 23_000_000_000n);
  // the dev buy's decimals follow the pair
  const dev = (pair: "sol" | "usdc", devSol: string) => validateValues(values({ pair, devBuyOn: true, devSol }), { forLaunch: true }).devSol;
  assert.equal(dev("usdc", "50.123456"), undefined);
  assert.match(dev("usdc", "50.1234567") ?? "", /USDC has 6 decimal places/);
  assert.match(dev("usdc", "x") ?? "", /Type an amount in USDC, like 50\./);
  assert.match(dev("usdc", "0") ?? "", /more than 0 USDC/);
  assert.equal(dev("sol", "0.123456789"), undefined);
  assert.match(dev("sol", "x") ?? "", /Type an amount in SOL, like 0\.5\./);
  // USDC switched off on the platform (or not listed by pump.fun): refused once the chain has said so, never guessed before
  assert.equal(check({ pair: "usdc" }).pair, undefined);
  assert.equal(check({ pair: "usdc" }, FACTS).pair, undefined);
  assert.match(check({ pair: "usdc" }, { ...FACTS, usdc: null }).pair ?? "", /USDC is switched off here\. Choose SOL\./);
  assert.equal(check({ pair: "sol" }, { ...FACTS, usdc: null }).pair, undefined);
  // the floors are the pair's own
  const usdcFloor = wholeAtLeast(FACTS.usdc!.firstThresholdMin, 6);
  assert.match(check({ pair: "usdc", burn: { reserveBps: 1000, deadlineDays: 90, milestones: [{ cap: usdcFloor - 1, releaseBps: 10000 }] }, confirmHours: 1 }, FACTS).burnMilestones ?? "", new RegExp(`${usdcFloor.toLocaleString("en-US")} USDC`));
});

test("an option that cannot be used is not sent, and says why", () => {
  const noHolders = { buybackBurnBps: 8500, holderRewardsBps: 0, creatorPayoutBps: 1500 };
  const noCreator = { buybackBurnBps: 7500, holderRewardsBps: 2500, creatorPayoutBps: 0 };
  const noBurn = { buybackBurnBps: 0, holderRewardsBps: 5000, creatorPayoutBps: 5000 };
  assert.equal(blocked("loyalty", values({ split: noHolders, loyaltyOn: true })), "needs a holder share");
  assert.equal(blocked("loyalty", values({ split: noHolders, gradOn: true, gradSplit: DEFAULT_SPLIT })), null, "a holder share in either split is enough");
  assert.equal(blocked("team", values({ split: noCreator })), "creator share is 0%");
  assert.equal(blocked("burn", values({ split: noBurn })), "needs a buyback share");
  assert.equal(blocked("burn", values({ gradOn: true, gradSplit: noBurn })), "needs a buyback share", "the reserve comes out of both splits, so both need a buyback share");
  assert.equal(blocked("burn", values({ gradSplit: noBurn })), null, "a second split that is off does not count");
  const all = values({ split: { buybackBurnBps: 0, holderRewardsBps: 0, creatorPayoutBps: 10000 }, loyaltyOn: true, burnOn: true, devMsOn: true, teamOn: true, team: [{ wallet: WALLET, pct: "100" }] });
  assert.deepEqual(extrasOn(all), ["team"]);
  assert.deepEqual(parseExtras(all), with_({ team: [{ wallet: WALLET, bps: 10000 }] }));
  assert.deepEqual(OPTION_IDS.map((id) => rowState(id, values())), ["SOL", "same as before", "pro rata", "just you", "off", "needs a dev buy"]);
  assert.equal(isOn("pair", values({ pair: "usdc" })), true);
});

test("everything on at once passes the form and every check the SDK makes before it builds, on SOL and on USDC", () => {
  for (const pair of ["sol", "usdc"] as const) {
    const facts = FACTS[pair]!;
    const low = wholeAtLeast(facts.firstThresholdMin, facts.decimals);
    const high = wholeAtLeast(facts.devThresholdMin, facts.decimals);
    const everything = values({
      pair, locked: false, devBuyOn: true, devSol: pair === "sol" ? "0.5" : "50", cliffDays: "30", vestDays: "180",
      gradOn: true, gradSplit: { buybackBurnBps: 3000, holderRewardsBps: 4000, creatorPayoutBps: 3000 },
      loyaltyOn: true, loyaltyBoostPct: "50", loyaltyLookbackDays: "7", minEligibleCoins: "25000",
      teamOn: true, team: [{ wallet: WALLET, pct: "50" }, { wallet: W2, pct: "30" }, { wallet: W3, pct: "20" }],
      burnOn: true, reservePct: "10", reserveDeadlineDays: "90", burnMilestones: [{ cap: String(low), releasePct: "50" }, { cap: String(high), releasePct: "50" }],
      devMsOn: true, devMilestones: [{ cap: String(high), releasePct: "25" }, { cap: String(high * 2), releasePct: "15" }], confirmHours: "6",
    });
    assert.deepEqual(validateValues(everything, { forLaunch: true, facts: FACTS }), {}, pair);
    assert.deepEqual(extrasOn(everything), pair === "usdc" ? ["pair", "grad", "loyalty", "team", "burn", "devms"] : ["grad", "loyalty", "team", "burn", "devms"]);
    const parsed = toInput(everything);
    const now = Date.now();
    const p = toSdkParams(parsed, LAUNCHER, MINT, "u", { ...CTX, reserveDeadlineTs: reserveDeadlineAt(parsed.extras, now) });
    const splits = [toSplit(p.rules.bonding), toSplit(p.rules.graduated)] as [ReturnType<typeof toSplit>, ReturnType<typeof toSplit>];
    const items = p.milestones!.items.map((m) => ({ threshold: m.threshold, reserveReleaseBps: m.burnReserveReleaseBps, devReleaseBps: m.devReleaseBps }));
    assert.equal(items.length, 3, "two burn rows and two dev rows, one reading shared");
    assert.deepEqual([items[1].reserveReleaseBps, items[1].devReleaseBps], [5000, 2500]);
    const kind = pair === "sol" ? 0 : 1;
    assert.deepEqual(sdk.validateRules({ splits, quoteKind: kind, buybackMaxSpend: p.buyback.maxSpend ?? facts.seed / sdk.SEED_MAX_SPEND_DIVISOR, buybackMinIntervalSecs: p.buyback.minIntervalSeconds, buybackMaxSlippageBps: p.buyback.maxSlippageBps }), []);
    assert.deepEqual(sdk.validateTeam(sdkTeam(p.team!)), []);
    assert.deepEqual(sdk.validateLoyalty({ loyaltyMode: 1, loyaltyBoostBps: p.loyalty!.boostBps, loyaltyLookbackSecs: p.loyalty!.lookbackSeconds, minEligibleBalance: p.minEligibleBalance!, devHasShares: true }), []);
    assert.deepEqual(sdk.validateMilestones({ items, confirmSecs: p.milestones!.confirmSeconds, quoteKind: kind, hasDevBuy: Boolean(p.devBuy), splits }), []);
    assert.deepEqual(sdk.validateDevLock(p.devBuy!.cliffSeconds, p.devBuy!.vestSeconds), []);
    // the two floors the SDK checks once it has read pump.fun
    assert.ok(items[0].threshold >= facts.firstThresholdMin);
    for (const m of items) if (m.devReleaseBps > 0) assert.ok(m.threshold * 2n >= facts.gradCap * 3n);
    assert.ok(p.reserveDeadline! >= now / 1000 + sdk.MIN_RESERVE_DEADLINE_SECS + 300 && p.reserveDeadline! <= now / 1000 + sdk.MAX_RESERVE_DEADLINE_SECS - 300);
    assert.equal(extrasFacts(parsed).length, pair === "usdc" ? 6 : 5, "the preview lists one checked fact per option that is on");
    assert.ok(validatedFacts(parsed).some((f) => /Dev buy of (0\.5 SOL|50 USDC)/.test(f)));
  }
});

test("no combination the program refuses can leave the form: a launch that passes the form passes the SDK's checks, whatever is switched on", () => {
  const splits = [DEFAULT_SPLIT, { buybackBurnBps: 0, holderRewardsBps: 0, creatorPayoutBps: 10000 }, { buybackBurnBps: 10000, holderRewardsBps: 0, creatorPayoutBps: 0 }, { buybackBurnBps: 500, holderRewardsBps: 9500, creatorPayoutBps: 0 }];
  let passed = 0;
  let refused = 0;
  for (let mask = 0; mask < 64; mask++) for (const split of splits) for (const gradSplit of splits.slice(0, 2)) {
    const on = (bit: number) => (mask & (1 << bit)) !== 0;
    const v = values({
      split, gradOn: on(0), gradSplit, loyaltyOn: on(1), teamOn: on(2), team: [{ wallet: WALLET, pct: "60" }, { wallet: W2, pct: "40" }],
      burnOn: on(3), reservePct: "5", burnMilestones: [{ cap: "100", releasePct: "100" }],
      devMsOn: on(4), devMilestones: [{ cap: "700", releasePct: "25" }], confirmHours: "6", devBuyOn: on(5), devSol: "0.5",
    });
    if (Object.keys(validateValues(v, { forLaunch: true, facts: FACTS })).length) { refused++; continue; }
    passed++;
    const parsed = toInput(v);
    const p = toSdkParams(parsed, LAUNCHER, MINT, "u", { ...CTX, reserveDeadlineTs: reserveDeadlineAt(parsed.extras, Date.now()) });
    const pair = [toSplit(p.rules.bonding), toSplit(p.rules.graduated)] as [ReturnType<typeof toSplit>, ReturnType<typeof toSplit>];
    const items = (p.milestones?.items ?? []).map((m) => ({ threshold: m.threshold, reserveReleaseBps: m.burnReserveReleaseBps, devReleaseBps: m.devReleaseBps }));
    const devHasShares = items.some((m) => m.devReleaseBps > 0);
    const hasReserve = pair.some((s) => s.reserveBps > 0);
    const problems = [
      ...sdk.validateRules({ splits: pair, quoteKind: 0, buybackMaxSpend: p.buyback.maxSpend!, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300 }),
      ...sdk.validateTeam(sdkTeam(p.team ?? [{ wallet: p.creatorPayoutWallet, bps: 10000 }])),
      ...sdk.validateLoyalty({ loyaltyMode: p.loyalty ? 1 : 0, loyaltyBoostBps: p.loyalty?.boostBps ?? 0, loyaltyLookbackSecs: p.loyalty?.lookbackSeconds ?? 0, minEligibleBalance: p.minEligibleBalance ?? (p.loyalty || devHasShares ? sdk.MIN_ELIGIBLE_BALANCE_FLOOR : 0n), devHasShares }),
      ...sdk.validateMilestones({ items, confirmSecs: p.milestones?.confirmSeconds ?? 0, quoteKind: 0, hasDevBuy: Boolean(p.devBuy), splits: pair }),
      // the SDK's two deadline refusals: a reserve without a deadline, and a deadline without a reserve
      ...(hasReserve !== (p.reserveDeadline !== undefined) ? ["reserve and deadline do not go together"] : []),
      // DevBuyRequired, and a reserve share with no milestone
      ...(devHasShares && !p.devBuy ? ["dev shares without a dev buy"] : []),
    ];
    assert.deepEqual(problems, [], JSON.stringify({ mask, split, gradSplit }));
    for (const s of pair) assert.ok(s.buybackBps >= 0 && s.buybackBps + s.holdersBps + s.creatorBps + s.reserveBps === 10000);
  }
  assert.ok(passed > 300 && refused === 0, `${passed} passed, ${refused} refused`);
});

test("the digest of the vault's rules changes when anything the review showed changes", () => {
  const key = (s: string) => ({ toBase58: () => s });
  const plan = {
    quote: { kind: 0 },
    rules: {
      creatorWallet: key(WALLET), splits: [{ buybackBps: 5000, holdersBps: 2500, creatorBps: 1500, reserveBps: 1000 }, { buybackBps: 5000, holdersBps: 2500, creatorBps: 1500, reserveBps: 1000 }],
      team: [{ wallet: key(WALLET), bps: 10000 }], buybackMaxSpend: 250_000_000n, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300,
      loyaltyMode: 1, loyaltyBoostBps: 5000, loyaltyLookbackSecs: 604800, minEligibleBalance: 10_000_000_000n, reserveDeadlineTs: 1_900_000_000, lock: false,
    },
    milestoneTable: [{ threshold: 100_000_000_000n, reserveReleaseBps: 10000, devReleaseBps: 0 }],
    milestoneConfirmSeconds: 3600,
  };
  const base = rulesDigest(plan);
  assert.equal(rulesDigest(structuredCloneish(plan)), base, "the same rules give the same digest");
  const changed: (typeof plan)[] = [
    { ...plan, quote: { kind: 1 } },
    { ...plan, rules: { ...plan.rules, splits: [plan.rules.splits[0], { ...plan.rules.splits[1], buybackBps: 4000, holdersBps: 3500 }] } },
    { ...plan, rules: { ...plan.rules, team: [{ wallet: key(W2), bps: 10000 }] } },
    { ...plan, rules: { ...plan.rules, team: [{ wallet: key(WALLET), bps: 5000 }, { wallet: key(W2), bps: 5000 }] } },
    { ...plan, rules: { ...plan.rules, loyaltyMode: 0 } },
    { ...plan, rules: { ...plan.rules, loyaltyBoostBps: 5001 } },
    { ...plan, rules: { ...plan.rules, minEligibleBalance: 10_000_000_001n } },
    { ...plan, rules: { ...plan.rules, reserveDeadlineTs: 1_900_000_001 } },
    { ...plan, rules: { ...plan.rules, lock: true } },
    { ...plan, rules: { ...plan.rules, creatorWallet: key(W2) } },
    { ...plan, rules: { ...plan.rules, buybackMaxSpend: 1n } },
    { ...plan, milestoneTable: [{ threshold: 100_000_000_001n, reserveReleaseBps: 10000, devReleaseBps: 0 }] },
    { ...plan, milestoneTable: [{ threshold: 100_000_000_000n, reserveReleaseBps: 10000, devReleaseBps: 1 }] },
    { ...plan, milestoneConfirmSeconds: 7200 },
  ];
  for (const [i, other] of changed.entries()) assert.notEqual(rulesDigest(other), base, `change ${i}`);
});
function structuredCloneish<T extends { rules: { creatorWallet: unknown; team: unknown[] } }>(plan: T): T {
  return { ...plan, rules: { ...plan.rules, team: [...plan.rules.team] } };
}

test("the sentences: only what the program guarantees, with no dashes and none of the phrases the spec rules out", () => {
  const all: string[] = [
    SAY.pair("sol"), SAY.pair("usdc"), SAY.usdcAccount, SAY.mayhem, SAY.usdcOff, SAY.pairUnchecked, SAY.pairChanged("USDC", "0.5 SOL", true)!, SAY.pairChanged("USDC", "0.5 SOL", false)!, SAY.pairChanged("SOL", null, true)!,
    SAY.splitLocked, SAY.splitOpen, SAY.twoSplits, SAY.oneSplit, SAY.loyalty(5000, 7, 10_000), SAY.loyaltyTrust, SAY.teamOf(1500, 3000), SAY.teamOf(1500, 1500), SAY.teamLocked, SAY.teamOpen, SAY.teamUsdc, SAY.teamDevBuy()!, SAY.teamDevBuy(3500)!, SAY.teamProgram, SAY.payoutProgram, SAY.payoutNoFees, SAY.payoutInTeam, SAY.loyaltyLocked, SAY.loyaltyOpen, SAY.minOpen,
    SAY.reserve(1000), SAY.reserveDeadline("2027-02-27"), SAY.reserveOpen(1000, "2027-02-27"), SAY.milestoneRule(1), SAY.milestoneRule(6), SAY.milestoneAt(700, "USDC"), SAY.milestoneDoes(5000, 0), SAY.milestoneDoes(5000, 2500), SAY.milestoneDoes(0, 2500),
    SAY.multiples(100, FACTS.sol)!, SAY.readings, SAY.boost, SAY.floorUnread, SAY.devLock("0.5", "SOL", [{ cap: 1000, bps: 2500 }, { cap: 2000, bps: 1500 }], 180, 30), SAY.devLock("50", "USDC", [1, 2, 3, 4].map((n) => ({ cap: n * 1000, bps: 2500 })), 180, 30), SAY.devWho, SAY.devExcluded(10_000), SAY.devNever, SAY.devClaim, SAY.devNeedsBuy, SAY.detach,
    creatorPart(6500, 30, 180), creatorPart(6500, 0, 180), creatorPart(6500, 30, 30), holderPart(3500), holderPart(10_000),
    lockSchedule(30, 180), lockSchedule(30, 180, 3500), lockSchedule(30, 180, 10_000), devBuyUnlockLine(WALLET, WALLET), devBuyUnlockLine(WALLET, null, 3500), devBuyUnlockLine(WALLET, WALLET, 10_000),
    // the launch panel's own copy deck: every title, label, switch and help sentence a visitor can read
    ...Object.values(EXTRAS).flatMap((e) => [e.label, e.title, e.lede, ...("short" in e ? [e.short] : [])]), ...Object.values(EXTRAS_TEXT), ...Object.values(STEP).flatMap((e) => [e.label, e.title]), PAYOUT_WITH_TEAM.title, PAYOUT_WITH_TEAM.label,
    HELP.split("USDC"), HELP.splitParts, HELP.splitWho(true), HELP.lockOn, HELP.lockOff, HELP.devBuy("SOL"), HELP.devBuyTo, HELP.devBuyToPart, HELP.supply,
    ...extrasFacts(input({ pair: "usdc", gradOn: true, loyaltyOn: true, teamOn: true, team: [{ wallet: WALLET, pct: "100" }], burnOn: true, burnMilestones: [{ cap: "100", releasePct: "100" }], devBuyOn: true, devSol: "1", devMsOn: true, devMilestones: [{ cap: "700", releasePct: "25" }] })),
    ...OPTION_IDS.map((id) => rowState(id, values({ pair: "usdc", gradOn: true, loyaltyOn: true, teamOn: true, burnOn: true, burnMilestones: [{ cap: "100", releasePct: "100" }], devBuyOn: true, devMsOn: true, devMilestones: [{ cap: "700", releasePct: "25" }] }))),
  ];
  assert.equal(SAY.pairChanged("USDC", null, false), null);
  for (const line of all) {
    assert.ok(typeof line === "string" && line.length > 0);
    assert.doesNotMatch(line, /[\u2013\u2014]/, `a dash in: ${line}`);
    assert.doesNotMatch(line, /to all holders|\bto holders\b(?!\s+holding)/i, line);
    assert.doesNotMatch(line, /market cap|At each milestone a share is burned|\$|dollar|profit|guarantee/i, line);
    assert.doesNotMatch(line, /undefined|NaN/, line);
  }
  // the exact sentences of the spec (10.4, 5.7, 7.6, 8.1 to 8.3), with the numbers filled in
  // The rule is said once for a coin's whole table; each row then names its reading and what it releases.
  assert.equal(SAY.milestoneRule(6), "A milestone is confirmed when cranked readings of the price x 1 billion coins stay at or above its reading across 6 hours (at least 80% of 5-minute checks at or above, at most 10% below).");
  assert.match(SAY.milestoneRule(1), /across 1 hour \(/);
  assert.equal(`${SAY.milestoneAt(1234, "SOL")} ${SAY.milestoneDoes(5000, 0)}.`, "1,234 SOL releases 50% of the burn reserve.");
  assert.equal(SAY.milestoneDoes(5000, 2500), "releases 50% of the burn reserve, and releases 25% of the dev tokens to eligible holders");
  assert.equal(SAY.milestoneDoes(0, 2500), "releases 25% of the dev tokens to eligible holders");
  assert.equal(SAY.reserve(1000), "10% of fees are set aside. When a milestone is confirmed, its share of everything set aside so far, and of everything set aside later, is used to buy and burn the coin, in small steps.");
  assert.equal(SAY.reserveDeadline("2027-02-27"), "Anything not released by 2027-02-27 is used to buy and burn the coin anyway.");
  // Regression: this sentence printed the form's vesting days as time AFTER the cliff ("over 180 days after a cliff of
  // 30 days", which reads as day 210) and numbered the releases in the order they were typed. The vault vests the
  // creator's part from the end of the cliff to the form's last day, and keeps its table sorted by reading.
  assert.equal(
    SAY.devLock("0.5", "SOL", [{ cap: 1000, bps: 1000 }, { cap: 2000, bps: 2500 }], 180, 30),
    "The creator buys 0.5 SOL of the coin as the first trade. The tokens are locked. After the coin has graduated to PumpSwap, 10% of them are released to eligible holders when the milestone at 1,000 SOL is confirmed, 25% at 2,000 SOL. The creator's 65% stays locked for the first 30 days after the buy, then unlocks for the creator evenly from day 30 to day 180.",
  );
  assert.doesNotMatch(SAY.devLock("0.5", "SOL", [{ cap: 1000, bps: 2500 }], 180, 30), /over 180 days|milestone \d/);
  assert.match(SAY.devLock("0.5", "SOL", [{ cap: 1000, bps: 2500 }], 30, 30), /The creator's 75% stays locked for 30 days after the buy, then unlocks all at once\.$/);
  assert.match(SAY.devLock("0.5", "SOL", [{ cap: 1000, bps: 2500 }], 180, 0), /The creator's 75% unlocks for the creator evenly from the buy to day 180 after it\.$/);
  assert.match(SAY.devLock("1", "SOL", [1, 2, 3, 4].map((n) => ({ cap: n * 1000, bps: 2500 })), 180, 30), /Nothing is left to unlock for the creator\.$/);
  assert.equal(SAY.loyalty(5000, 7, 10_000), "Holder rewards are weighted by time held. A wallet's weight is its average balance over the period plus up to 50% extra for coins it has held without a break for 7 days. Wallets holding fewer than 10,000 coins, and wallets owned by programs (multisigs, liquidity positions, lending), receive nothing.");
  assert.match(SAY.multiples(120, FACTS.sol) ?? "", /^\d+(\.\d)? x the launch reading, \d+(\.\d)? x the graduation reading$/);
  assert.equal(SAY.teamOf(1500, 3000), "of the creator share (15% on the curve, 30% after graduation)");
});

test("no bigint is raised with ** in what the browser runs: a build for older browsers turns ** into Math.pow, which throws on a bigint", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of ["lib/launch-extras.ts", "lib/launch.ts", "components/panels/launch/Extras.tsx", "components/panels/launch/ReviewDialog.tsx", "components/panels/launch/LaunchFlow.tsx"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /BigInt\([^)]*\)\s*\*\*|\*\*\s*BigInt\(|\dn\s*\*\*/, file);
  }
  assert.equal(wholeAtLeast(BigInt("60000000000"), 9), 60);
});

// Regression (review of the extras): the review and the list of what the wallet signs said of the WHOLE dev buy that it
// unlocks by date to the creator payout wallet, also when dev-lock milestones had taken a share (or all) of it out.
test("with dev-lock milestones, every date and destination of the dev buy is said of the creator's part only", () => {
  const dev = input({ devBuyOn: true, devSol: "1", devMsOn: true, devMilestones: [{ cap: "2000", releasePct: "25" }, { cap: "1000", releasePct: "10" }] });
  assert.equal(devHolderBps(dev.extras), 3500);
  assert.equal(devHolderBps(input().extras), 0);
  assert.equal(devHolderBps(input({ devBuyOn: true, devMsOn: true, devMilestones: [{ cap: "1000", releasePct: "25" }, { cap: "2000", releasePct: "" }, { cap: "", releasePct: "25" }] }).extras), 2500, "a row still being typed is left out, as it is from the vault's table: never NaN");
  // without milestones nothing changes
  assert.equal(lockSchedule(30, 180, 0), lockSchedule(30, 180));
  assert.equal(devBuyUnlockLine(WALLET, WALLET, 0), devBuyUnlockLine(WALLET, WALLET));
  // with them
  assert.equal(lockSchedule(30, 180, 3500), "The creator's 65% stays locked for the first 30 days after the buy, then unlocks for the creator evenly from day 30 to day 180. The other 35% is released only at milestones, to eligible holders.");
  assert.equal(lockSchedule(30, 180, 10_000), "Nothing unlocks by date. All of the dev tokens are released only at milestones, to eligible holders.");
  assert.equal(devBuyUnlockLine(WALLET, WALLET, 3500), "When the lock opens, the creator's 65% of the tokens goes to the creator payout wallet, which is the wallet paying for them. The other 35% is released only at milestones, to eligible holders.");
  assert.match(devBuyUnlockLine(WALLET, null, 3500), /the creator's 65% of the tokens goes to the creator payout wallet .*, not to the wallet that pays for them\. The other 35%/);
  assert.match(devBuyUnlockLine(WALLET, WALLET, 10_000), /^None of the tokens unlock by date or go to the creator payout wallet\./);
  assert.equal(SAY.teamDevBuy(10_000), null, "nothing unlocks to the payout wallet, so the sentence is not printed");
  assert.match(SAY.teamDevBuy(3500) ?? "", /^The creator's part of a locked dev buy/);
});

test("a list's message names its row and its field, so the pop-up can put focus and the message there", () => {
  assert.equal(spotOf(undefined), null);
  assert.equal(spotOf("The shares add up to 40%. They must add up to 100%."), null);
  const other = "87CVbbdFMbyVfQXEHdAfrFz3pgJaSBcJ7oVhCkqfkDCC";
  assert.deepEqual(spotOf(teamError([{ wallet: WALLET, bps: 5000 }, { wallet: other, bps: 2500 }, { wallet: "not a wallet", bps: 2500 }])), { row: 2, part: "a" });
  assert.deepEqual(spotOf(teamError([{ wallet: WALLET, bps: 5000 }, { wallet: WALLET, bps: 5000 }])), { row: 1, part: "a" });
  assert.deepEqual(spotOf(teamError([{ wallet: WALLET, bps: 5000 }, { wallet: other, bps: NaN }])), { row: 1, part: "b" });
  const rows = (burnMilestones: { cap: string; releasePct: string }[]) => validateExtras(input({ burnOn: true, burnMilestones }).extras, { split: DEFAULT_SPLIT }, FACTS).burnMilestones;
  assert.deepEqual(spotOf(rows([{ cap: "100", releasePct: "50" }, { cap: "x", releasePct: "50" }])), { row: 1, part: "a" });
  assert.deepEqual(spotOf(rows([{ cap: "100", releasePct: "50" }, { cap: "100", releasePct: "50" }])), { row: 1, part: "a" });
  assert.deepEqual(spotOf(rows([{ cap: "100", releasePct: "50" }, { cap: "200", releasePct: "0" }])), { row: 1, part: "b" });
  assert.deepEqual(spotOf(rows([{ cap: "100", releasePct: "50" }, { cap: "1", releasePct: "50" }])), { row: 1, part: "a" }, "a reading under the floor");
  assert.equal(spotOf(rows([{ cap: "100", releasePct: "50" }])), null, "a sum is about the whole list");
  assert.match(rows([{ cap: "1", releasePct: "100" }]) ?? "", /about 2\.15 times the launch reading\.$/, "the floor is twice the seed, which is about 2.15 times the launch reading: never 'twice where pump.fun starts the coin'");
});

test("the split is drawn as the vault will hold it: a share set aside comes out of buyback and burn", () => {
  assert.equal(reserveShown(input().extras, DEFAULT_SPLIT), 0);
  const on = (reservePct: string, more: Partial<FormValues> = {}) => reserveShown(input({ burnOn: true, reservePct, burnMilestones: [{ cap: "100", releasePct: "100" }], ...more }).extras, DEFAULT_SPLIT);
  assert.equal(on("10"), 1000);
  assert.equal(on("x"), 0);
  assert.equal(on("70"), 0, "more than buyback and burn has: refused by the rules, and never drawn as a negative brick");
  assert.equal(on("40", { gradOn: true, gradSplit: { buybackBurnBps: 3000, holderRewardsBps: 5500, creatorPayoutBps: 1500 } }), 0, "more than the second split has");
  assert.equal(on("30", { gradOn: true, gradSplit: { buybackBurnBps: 3000, holderRewardsBps: 5500, creatorPayoutBps: 1500 } }), 3000);
});

// ---- version 3: the early window, the stall rule, the fee share hold, the lock clock, held team shares, presets ----
const DAY = 86_400;
const linkTeam = [{ to: "link" as const, wallet: "", pct: "40" }, { wallet: WALLET, pct: "60" }];
const HELD_CTX = (x: LaunchExtras, now: number, keys: string[]): MapContext => ({ ...CTX, reserveDeadlineTs: reserveDeadlineAt(x, now), held: heldRows(x).length ? { deadlineTs: heldDeadlineAt(x, now)!, claimKeys: keys } : null });

test("v3: the limits this file mirrors are the SDK's, and what the form sends sits inside them", () => {
  assert.deepEqual(
    [EXTRA_LIMITS.minTrialSecs, EXTRA_LIMITS.maxTrialSecs, EXTRA_LIMITS.trialCommitSecs, EXTRA_LIMITS.minGradVestSecs, EXTRA_LIMITS.minHeldSecs, EXTRA_LIMITS.maxHeldSecs, EXTRA_LIMITS.maxSniperSlots, EXTRA_LIMITS.minStallSecs, EXTRA_LIMITS.maxStallSecs],
    [sdk.MIN_TRIAL_SECS, sdk.MAX_TRIAL_SECS, sdk.TRIAL_COMMIT_WINDOW_SECS, sdk.MIN_GRAD_VEST_SECS, sdk.MIN_HELD_DEADLINE_SECS, sdk.MAX_HELD_DEADLINE_SECS, sdk.MAX_SNIPER_WINDOW_SLOTS, sdk.MIN_REWARDS_STALL_SECS, sdk.MAX_REWARDS_STALL_SECS],
  );
  assert.deepEqual([FORM_LIMITS.trialDays.min, FORM_LIMITS.trialDays.max, FORM_LIMITS.commitDays, FORM_LIMITS.gradVestDays.min], [3, 90, 14, 7]);
  // the claim deadline keeps a day of room inside the program's 30 to 730: it is fixed at pricing and lands later
  assert.deepEqual([FORM_LIMITS.claimDays.min, FORM_LIMITS.claimDays.max], [31, 729]);
  assert.deepEqual([...FORM_LIMITS.earlySlots], [1, 10, 50, 150]);
  for (const slots of FORM_LIMITS.earlySlots) assert.deepEqual(sdk.validateEarlyRule({ windowSlots: slots }), []);
  assert.equal(FORM_LIMITS.stallDays, 30);
  assert.deepEqual(sdk.validateRewardsStall(FORM_LIMITS.stallDays * DAY), []);
  assert.ok(FORM_LIMITS.maxHeld <= sdk.MAX_TEAM);
  // the sentence names the collect window in days: the same figure the program holds
  assert.ok(SAY.trial(14).includes(`within ${sdk.TRIAL_COMMIT_WINDOW_SECS / DAY} days after that`));
});

test("v3: every new rule is off by default, the stall rule included, and an untouched form sends none of their keys", () => {
  assert.deepEqual([EMPTY_VALUES.earlyOn, EMPTY_VALUES.stallOn, EMPTY_VALUES.trialOn, EMPTY_VALUES.vestFrom, EMPTY_VALUES.team.some((t) => t.to === "link")], [false, false, false, "buy", false]);
  assert.deepEqual(moreOn(values()), []);
  const p = toSdkParams(input({ devBuyOn: true, devSol: "0.4" }), LAUNCHER, MINT, "u", CTX);
  assert.deepEqual(Object.keys(p).filter((k) => ["earlyRule", "trial", "team"].includes(k)), []);
  assert.deepEqual(Object.keys(p.rules).sort(), ["bonding", "graduated", "locked"], "no stall period is sent");
  assert.ok(!("vestStart" in p.devBuy!), "the lock clock starts at the buy, as it always did");
  // figures typed into a rule that was then left off change nothing and are not checked
  const dormant = input({ trialDays: "999", earlySlots: "7", claimDays: "1", team: linkTeam });
  assert.deepEqual(dormant.extras, NO_EXTRAS);
  assert.deepEqual(validate(dormant, { forLaunch: true }), {});
});

test("v3: each rule maps onto the SDK's launch builder, in the SDK's units", () => {
  const p = (over: Partial<FormValues>) => toSdkParams(input(over), LAUNCHER, MINT, "u", CTX);
  assert.deepEqual(p({ earlyOn: true, earlySlots: "50" }).earlyRule, { windowSlots: 50 });
  assert.equal(p({ stallOn: true }).rules.rewardsStallSeconds, 30 * DAY);
  assert.deepEqual(p({ trialOn: true, trialDays: "14" }).trial, { seconds: 14 * DAY });
  const clock = p({ devBuyOn: true, devSol: "0.4", cliffDays: "30", vestDays: "180", vestFrom: "graduation" }).devBuy!;
  assert.deepEqual([clock.vestStart, clock.cliffSeconds, clock.vestSeconds], ["graduation", 30 * DAY, 150 * DAY]);
  // a held share: the row's place in the team is kept, it names no wallet, and it carries the key and deadline fixed at pricing
  const held = input({ teamOn: true, team: [{ wallet: WALLET, pct: "50" }, { to: "link", wallet: "ignored", pct: "30" }, { to: "link", wallet: "", pct: "20" }], claimDays: "90" });
  assert.deepEqual(held.extras.team, [{ wallet: WALLET, bps: 5000 }, { wallet: "", bps: 3000, held: true }, { wallet: "", bps: 2000, held: true }]);
  assert.deepEqual(heldRows(held.extras), [{ slot: 1, bps: 3000 }, { slot: 2, bps: 2000 }]);
  const now = 1_800_000_000_000;
  assert.equal(heldDeadlineAt(held.extras, now), 1_800_000_000 + 90 * DAY);
  const team = toSdkParams(held, LAUNCHER, MINT, "u", HELD_CTX(held.extras, now, [W2, W3])).team!;
  assert.deepEqual(team, [{ wallet: WALLET, bps: 5000 }, { held: { claimKey: W2, deadline: 1_800_000_000 + 90 * DAY }, bps: 3000 }, { held: { claimKey: W3, deadline: 1_800_000_000 + 90 * DAY }, bps: 2000 }]);
  // without its keys, with too few, or without a deadline it is never built
  assert.throws(() => toSdkParams(held, LAUNCHER, MINT, "u", CTX), /claim keys/);
  assert.throws(() => toSdkParams(held, LAUNCHER, MINT, "u", HELD_CTX(held.extras, now, [W2])), /claim keys/);
  assert.equal(heldDeadlineAt(NO_EXTRAS, now), null);
});

test("v3: a rule that cannot be used with the rest of the form is not sent, and says why", () => {
  const noCreator = { buybackBurnBps: 5000, holderRewardsBps: 5000, creatorPayoutBps: 0 };
  const noHolders = { buybackBurnBps: 8500, holderRewardsBps: 0, creatorPayoutBps: 1500 };
  const dev = { devBuyOn: true, devSol: "0.5", devMsOn: true, devMilestones: [{ cap: "700", releasePct: "25" }] };
  // the hold: needs a creator share, and is refused with dev-lock milestones (only the creator could bind such a vault)
  assert.equal(moreBlocked("hold", values({ split: noCreator })), HOLD.noShare);
  assert.equal(moreBlocked("hold", values(dev)), HOLD.noDevShares);
  assert.equal(input({ ...dev, trialOn: true }).extras.trial, null);
  assert.equal(toSdkParams(input({ ...dev, trialOn: true }), LAUNCHER, MINT, "u", CTX).trial, undefined);
  assert.equal(moreBlocked("hold", values({ split: noCreator, gradOn: true, gradSplit: DEFAULT_SPLIT })), null, "a creator share in either split is enough, as in the program");
  // the lock clock: needs a dev buy
  assert.equal(moreBlocked("clock", values({ vestFrom: "graduation" })), GRAD.needsBuy);
  assert.equal(input({ vestFrom: "graduation" }).extras.vestFromGraduation, false);
  // the early window and the stall rule: need a holder share
  assert.equal(moreBlocked("early", values({ split: noHolders })), EARLY.needsHolders);
  assert.equal(moreBlocked("early", values({ split: noHolders, ...dev })), null, "dev tokens released to holders are affected too");
  assert.equal(moreBlocked("stall", values({ split: noHolders })), EARLY.needsHolders);
  assert.equal(toSdkParams(input({ split: noHolders, stallOn: true, earlyOn: true }), LAUNCHER, MINT, "u", CTX).rules.rewardsStallSeconds, undefined);
  for (const id of MORE_IDS) assert.equal(moreIsOn(id, values()), false);
  assert.deepEqual(moreOn(values({ trialOn: true, earlyOn: true, stallOn: true, devBuyOn: true, devSol: "1", vestFrom: "graduation" })), ["hold", "clock", "early", "stall"]);
  assert.deepEqual([moreState("hold", values({ trialOn: true })), moreState("early", values({ earlyOn: true, earlySlots: "1" })), moreState("stall", values()), moreState("clock", values())], ["hold 14 days", "early: creation slot", null, GRAD.needsBuy]);
  assert.equal(rowState("loyalty", values({ stallOn: true })), "pro rata, stall rule");
  assert.equal(rowState("team", values({ teamOn: true, team: linkTeam })), "1 wallet, 1 claim link");
});

test("v3: every limit at its edge", () => {
  const one = (over: Partial<FormValues>) => validateValues(values(over), { forLaunch: true });
  for (const [days, ok] of [["2", false], ["3", true], ["90", true], ["91", false], ["x", false], ["14.5", false]] as const) assert.equal("trialDays" in one({ trialOn: true, trialDays: days }), !ok, `hold ${days}`);
  for (const [slots, ok] of [["1", true], ["10", true], ["50", true], ["150", true], ["7", false], ["0", false], ["151", false], ["", false]] as const) assert.equal("earlySlots" in one({ earlyOn: true, earlySlots: slots }), !ok, `window ${slots}`);
  for (const [days, ok] of [["30", false], ["31", true], ["729", true], ["730", false], ["", false]] as const) assert.equal("claimDays" in one({ teamOn: true, team: linkTeam, claimDays: days }), !ok, `claim ${days}`);
  assert.equal("claimDays" in one({ teamOn: true, team: [{ wallet: WALLET, pct: "100" }], claimDays: "1" }), false, "no held row, no deadline to check");
  // held rows: at most two, shares still add up to 100%, and no address is asked of them
  const links = (n: number) => [...Array.from({ length: n }, () => ({ to: "link" as const, wallet: "", pct: "10" })), { wallet: WALLET, pct: String(100 - 10 * n) }];
  assert.equal(one({ teamOn: true, team: links(2) }).team, undefined);
  assert.equal(one({ teamOn: true, team: links(3) }).team, HELD.tooMany(2));
  assert.equal(one({ teamOn: true, team: [{ to: "link", wallet: "", pct: "100" }] }).team, undefined, "a team that is one held share");
  assert.match(one({ teamOn: true, team: [{ to: "link", wallet: "", pct: "50" }, { to: "link", wallet: "", pct: "40" }] }).team ?? "", /add up to 90%/);
  // the lock clock from graduation: the vesting (the cliff is inside it) is 7 days or more
  const clock = (cliff: string, vest: string) => one({ devBuyOn: true, devSol: "0.5", cliffDays: cliff, vestDays: vest, vestFrom: "graduation" }).vestDays;
  assert.equal(clock("0", "6"), GRAD.tooShort(7));
  assert.equal(clock("6", "6"), GRAD.tooShort(7));
  assert.equal(clock("0", "7"), undefined);
  assert.equal(clock("7", "7"), undefined);
  assert.equal(one({ devBuyOn: true, devSol: "0.5", cliffDays: "0", vestDays: "1" }).vestDays, undefined, "from the buy there is no floor");
  assert.equal(gradVestError({ vestFromGraduation: false }, 1), undefined);
});

test("v3: no combination the program refuses can leave the form, whatever is switched on", () => {
  const splits = [DEFAULT_SPLIT, { buybackBurnBps: 0, holderRewardsBps: 0, creatorPayoutBps: 10000 }, { buybackBurnBps: 10000, holderRewardsBps: 0, creatorPayoutBps: 0 }, { buybackBurnBps: 500, holderRewardsBps: 9500, creatorPayoutBps: 0 }];
  let passed = 0;
  let sentHold = 0;
  let sentHeld = 0;
  const now = Date.now();
  for (let mask = 0; mask < 256; mask++) for (const split of splits) for (const days of [["3", "31", "7"], ["90", "729", "3650"]] as const) {
    const on = (bit: number) => (mask & (1 << bit)) !== 0;
    const v = values({
      split, trialOn: on(0), trialDays: days[0], vestFrom: on(1) ? "graduation" : "buy", earlyOn: on(2), earlySlots: on(7) ? "150" : "1", stallOn: on(3),
      teamOn: on(4), team: on(5) ? [{ to: "link", wallet: "", pct: "30" }, { wallet: WALLET, pct: "40" }, { to: "link", wallet: "", pct: "30" }] : [{ wallet: WALLET, pct: "60" }, { wallet: W2, pct: "40" }], claimDays: days[1],
      devBuyOn: on(6), devSol: "0.5", cliffDays: "0", vestDays: days[2], devMsOn: on(7), devMilestones: [{ cap: "700", releasePct: "25" }], confirmHours: "6",
    });
    assert.deepEqual(validateValues(v, { forLaunch: true, facts: FACTS }), {}, JSON.stringify({ mask, split }));
    passed++;
    const parsed = toInput(v);
    const keys = heldRows(parsed.extras).map(() => Keypair.generate().publicKey);
    const p = toSdkParams(parsed, LAUNCHER, MINT, "u", HELD_CTX(parsed.extras, now, keys.map((k) => k.toBase58())));
    const pair = [toSplit(p.rules.bonding), toSplit(p.rules.graduated)] as [ReturnType<typeof toSplit>, ReturnType<typeof toSplit>];
    const devHasShares = (p.milestones?.items ?? []).some((m) => m.devReleaseBps > 0);
    // the launch is signed some time after it was priced: an hour later the deadline must still be inside the program's range
    const heldProblems = (p.team ?? []).flatMap((t, slot) => ("held" in t ? [0, 3600].flatMap((later) => sdk.validateHeldShare({ slot, claimKey: keys[0], deadline: t.held.deadline }, Math.floor(now / 1000) + later)) : []));
    const problems = [
      ...sdk.validateRules({ splits: pair, quoteKind: 0, buybackMaxSpend: p.buyback.maxSpend!, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300, rewardsStallSecs: p.rules.rewardsStallSeconds ?? 0 }),
      ...sdk.validateTeam(sdkTeam(p.team ?? [{ wallet: p.creatorPayoutWallet, bps: 10000 }])),
      ...heldProblems,
      ...sdk.validateEarlyRule({ windowSlots: p.earlyRule?.windowSlots ?? 0 }),
      ...sdk.validateTrial({ seconds: p.trial?.seconds ?? 0, quoteKind: 0, splits: pair, devHasShares }),
      ...(p.devBuy ? sdk.validateDevLock(p.devBuy.cliffSeconds, p.devBuy.vestSeconds, { vestStart: p.devBuy.vestStart === "graduation" ? sdk.DEV_VEST_START.graduation : sdk.DEV_VEST_START.buy, hasDevBuy: true }) : []),
      // the clock from graduation is only ever sent with a dev buy
      ...(parsed.extras.vestFromGraduation && !p.devBuy ? ["a graduation clock without a dev buy"] : []),
    ];
    assert.deepEqual(problems, [], JSON.stringify({ mask, split, days }));
    if (p.trial) sentHold++;
    if ((p.team ?? []).some((t) => "held" in t)) sentHeld++;
  }
  assert.ok(passed === 256 * 4 * 2 && sentHold > 100 && sentHeld > 100, `${passed} passed, ${sentHold} with a hold, ${sentHeld} with a held share`);
});

test("v3: the digest covers the stall period, the early window, the lock clock, the hold and every held slot", () => {
  const key = (s: string) => ({ toBase58: () => s });
  type Plan = Parameters<typeof rulesDigest>[0];
  const rules: Plan["rules"] = {
    creatorWallet: key(WALLET), splits: [{ buybackBps: 6000, holdersBps: 2500, creatorBps: 1500, reserveBps: 0 }, { buybackBps: 6000, holdersBps: 2500, creatorBps: 1500, reserveBps: 0 }],
    team: [{ wallet: key(WALLET), bps: 6000 }, { held: { claimKey: key(W2), deadline: 1_900_000_000 }, bps: 4000 }],
    buybackMaxSpend: 250_000_000n, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300,
    loyaltyMode: 0, loyaltyBoostBps: 0, loyaltyLookbackSecs: 0, minEligibleBalance: 0n, reserveDeadlineTs: 0, rewardsStallSecs: 0, lock: false,
  };
  const extras: NonNullable<Plan["extras"]> = { sniperWindowSlots: 0, devVestStart: 0, trialSecs: 0, heldSlots: [{ slot: 1, claimKey: key(W2), deadline: 1_900_000_000 }] };
  const plan: Plan = { quote: { kind: 0 }, rules, milestoneTable: [], milestoneConfirmSeconds: 0, extras };
  const base = rulesDigest(plan);
  const changed: Plan[] = [
    { ...plan, rules: { ...rules, rewardsStallSecs: 30 * DAY } },
    { ...plan, extras: { ...extras, sniperWindowSlots: 10 } },
    { ...plan, extras: { ...extras, devVestStart: 1 } },
    { ...plan, extras: { ...extras, trialSecs: 14 * DAY } },
    { ...plan, extras: { ...extras, heldSlots: [{ slot: 0, claimKey: key(W2), deadline: 1_900_000_000 }] } },
    { ...plan, extras: { ...extras, heldSlots: [{ slot: 1, claimKey: key(W3), deadline: 1_900_000_000 }] } },
    { ...plan, extras: { ...extras, heldSlots: [{ slot: 1, claimKey: key(W2), deadline: 1_900_000_001 }] } },
    { ...plan, extras: { ...extras, heldSlots: [] } },
    { ...plan, rules: { ...rules, team: [{ wallet: key(WALLET), bps: 6000 }, { held: { claimKey: key(W3), deadline: 1_900_000_000 }, bps: 4000 }] } },
    { ...plan, rules: { ...rules, team: [{ wallet: key(WALLET), bps: 6000 }, { wallet: key(W2), bps: 4000 }] } },
  ];
  for (const [i, other] of changed.entries()) assert.notEqual(rulesDigest(other), base, `change ${i}`);
  // a plan that carries none of the version 3 fields reads as all of them off
  const off: Plan = { ...plan, rules: { ...rules, team: [{ wallet: key(WALLET), bps: 10000 }] }, extras: { ...extras, heldSlots: [] } };
  const olderRules = { ...off.rules };
  delete olderRules.rewardsStallSecs;
  assert.equal(rulesDigest({ quote: off.quote, rules: olderRules, milestoneTable: [], milestoneConfirmSeconds: 0 }), rulesDigest(off));
});

test("v3: presets parse as launch links, set the split and nothing else, and leave every extra off", () => {
  assert.deepEqual([...PRESET_IDS], ["usual", "burn", "holders"]);
  const want = { usual: [6000, 2500, 1500], burn: [8000, 1000, 1000], holders: [4000, 4500, 1500] };
  for (const id of PRESET_IDS) {
    const read = fromLaunchQuery(Object.fromEntries(new URLSearchParams(PRESET_QUERY[id])));
    assert.equal(read.problem, null);
    assert.deepEqual(read.touched, ["split"], id);
    assert.deepEqual(Object.keys(read.values), ["split"], `${id} sets nothing but the split`);
    const split = presetValues(id).split!;
    assert.deepEqual([split.buybackBurnBps, split.holderRewardsBps, split.creatorPayoutBps], want[id]);
    assert.equal(presetOf(split), id);
    // a form that starts from a preset has every extra and every version 3 rule off, and launches exactly the old launch
    const v = values(presetValues(id));
    assert.deepEqual([extrasOn(v), moreOn(v)], [[], []]);
    assert.deepEqual(toInput(v).extras, NO_EXTRAS);
    assert.deepEqual(validateValues(v, { forLaunch: true }), {});
    assert.ok(!/wallet|ref|team|trial|early|stall/.test(PRESET_QUERY[id]));
  }
  assert.deepEqual(presetValues("usual").split, DEFAULT_SPLIT, "the usual is the form's own default");
  assert.equal(presetOf({ buybackBurnBps: 5000, holderRewardsBps: 2500, creatorPayoutBps: 2500 }), null);
});

test("v3: claim keys are random, one per held row, and never reach storage, a link or the address bar", () => {
  // the SDK makes them: fresh random bytes each time, nothing derived from a wallet or the coin
  const keys = Array.from({ length: 8 }, () => sdk.newClaimKey());
  assert.equal(new Set(keys.map((k) => k.publicKey.toBase58())).size, 8);
  const link = sdk.claimLink("https://site.test/", MINT, 1, keys[0]);
  assert.ok(link.startsWith(`https://site.test/coins/${MINT}#claim-1-`), "the secret sits after the #, which no server is sent");
  assert.deepEqual(sdk.parseClaimFragment(link)?.slot, 1);
  // the launch code: one new key per held row, made by the SDK, with no wallet prompt
  const chain = readFileSync("lib/chain/launch.ts", "utf8");
  const make = chain.slice(chain.indexOf("export function makeHeld"), chain.indexOf("\n}", chain.indexOf("export function makeHeld")));
  assert.ok(make.length > 100 && make.length < 1500, "makeHeld was found");
  assert.match(make, /rows\.map\(\(\{ slot \}\) => \{ const key = newClaimKey\(\);/);
  assert.ok(!/signMessage|localStorage|sessionStorage|rememberHalfLaunch/.test(make));
  assert.equal(chain.match(/newClaimKey\(\)/g)?.length, 1, "keys are made in one place");
  assert.equal(chain.match(/makeHeld\(/g)?.length, 2, "and that place is called once, when the launch is priced");
  // nothing that holds or shows a link writes it anywhere
  const WRITES = /localStorage|sessionStorage|indexedDB|document\.cookie|history\.(push|replace)State|location\.(href|hash|assign|replace)|fetch\(|sendBeacon|console\./;
  for (const file of ["components/panels/launch/ClaimLinks.tsx", "lib/copy/form.ts", "lib/presets.ts"]) assert.ok(!WRITES.test(readFileSync(file, "utf8")), file);
  const flow = readFileSync("components/panels/launch/LaunchFlow.tsx", "utf8");
  assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(flow));
  // the note this browser keeps about a half-done launch has no room for one
  const memory = readFileSync("lib/launch-memory.ts", "utf8");
  assert.ok(!/claim|held|secret/i.test(memory.replace("No key and no secret.", "")), "lib/launch-memory.ts keeps no claim key");
  for (const line of chain.split("\n").filter((l) => /rememberHalfLaunch\(/.test(l))) assert.ok(!/held|link|claim/i.test(line), line);
  // a launch link carries the shares only: no key, and nothing says which rows are held
  const v = values({ teamOn: true, team: linkTeam, claimDays: "90", trialOn: true, earlyOn: true, stallOn: true });
  const query = toLaunchQuery(v, { withText: true });
  assert.equal(new URLSearchParams(query).get("team"), "40.60");
  assert.ok(!/claim|link|held|key/.test(query), query);
  const back = fromLaunchQuery(Object.fromEntries(new URLSearchParams(query)));
  assert.ok(back.values.team!.every((t) => t.to === undefined && t.wallet === ""), "every row arrives as a wallet row with a blank wallet");
  // the quote the review shows names slots, shares and deadlines only
  assert.match(chain, /held: \{ slot: number; bps: number; deadlineTs: number \}\[\];/);
});

test("v3: the sentences say what the plan says, in the house voice", () => {
  assert.equal(SAY.trial(14), "The creator's fee share is held until the creator collects it, 14 days at the earliest. If the creator walks away or does not collect within 14 days after that, it goes to buy and burn and the rules lock. Collecting is one signature and promises nothing after it. The hold does not stop any wallet, the creator's included, from getting holder rewards.");
  assert.equal(SAY.identityLinkLocked, "If nobody claims in time it goes to buyback and burn, not to a team wallet. The creator keeps this link too and could claim it with any wallet. Nobody checks who claims.");
  assert.equal(SAY.early(10), "Coins bought in the first 10 slots never count for holder rewards. Only coins a wallet bought itself after that count. Coins moved between wallets do not count on this coin. Sells come off counted coins first.");
  assert.equal(SAY.earlyOff, "No wallet is left out for buying early.");
  assert.equal(SAY.earlyTrust, "Our keeper works this out from the coin's trades and publishes the working. The program cannot check it.");
  assert.equal(SAY.gradNever, "If the coin never graduates, these tokens stay locked for good.");
  assert.equal(HELD.once, "You get one link per held share after launch. It is shown once. If you lose it, the share burns at the deadline.");
  assert.equal(CLAIM_BOX.save, "Save this now. It cannot be shown again.");
  assert.equal(HOLD.switch.toLowerCase(), "hold my fee share first");
  assert.deepEqual([EARLY.note, EARLY.hint, HELD.toWallet, HELD.toLink], ["first in line gets no snack", "A slot is well under a second.", "a wallet", "a claim link"]);
  assert.match(SAY.stall(30), /posts no real round for 30 days, anyone can send the waiting amount to buy and burn\. It covers a keeper that has stopped, not one that posts bad rounds\.$/);
  // what the review rules out: the dropped lines, a list, the guardian, a delay, a deadline for graduation, a second destination
  for (const line of [...FORM_COPY, SAY.trial(3), SAY.early(1), SAY.stall(30)]) {
    assert.ok(!/[‒-―−]|\s-\s|--/.test(line), line);
    assert.ok(!/sniper|brrr|0\.4 second|guardian|24 hour|other sites|trial|eligible holders earn|never goes back|commit\b|independent key/i.test(line), line);
    assert.ok(!/all holders/i.test(line), line);
  }
  // a hold or a held share never sits beside a bare "permanent" or "nobody can change it"
  assert.match(HOLD.lockedExcept, /^One thing can still move/);
  assert.match(HELD.lockedExcept, /set once, when it is claimed, or goes to buyback and burn after its deadline/);
  // the dev lock from graduation: no date, no deadline, no burn
  assert.equal(lockSchedule(30, 180, 0, true), "Nothing unlocks before the coin graduates to PumpSwap. Then nothing unlocks for the first 30 days after graduation. Then the tokens unlock evenly from day 30 to day 180 after graduation. If the coin never graduates, these tokens stay locked for good.");
  assert.ok(!/burn/i.test(lockSchedule(0, 7, 2500, true)));
  assert.match(creatorPart(7500, 30, 180, true), /^The creator's 75% stays locked until the coin graduates to PumpSwap/);
  assert.equal(lockSchedule(30, 180), "Nothing unlocks for the first 30 days after the buy. Then the tokens unlock evenly from day 30 to day 180.", "from the buy nothing changed");
  // one checked fact per rule that is on
  const facts = extrasFacts(input({ earlyOn: true, stallOn: true, trialOn: true, teamOn: true, team: linkTeam, devBuyOn: true, devSol: "1", vestFrom: "graduation" }));
  for (const want of [EARLY.fact(10), STALL.fact(30), HOLD.fact(14), HELD.fact(1, 90), GRAD.fact(180)]) assert.ok(facts.includes(want), want);
});
