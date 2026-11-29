// Milestone trigger (V2 spec 6) and the burn reserve (F4, spec 8.2) on a SOL
// coin's bonding curve. The test build uses 2-second intervals and a 24-second
// window (12 intervals; at least 10 good, at most 1 bad). Local validator only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram } from "@solana/web3.js";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import { airdrop, bal, chainTime, expectFail, inboxPda, milestonesPda, mustSend, send, sleep, tokenBalance, vaultPda, waitUntilChainTime } from "./helpers";
import {
  CONFIRM_SECS, Q_DOGE, Q_SOL, SOL, activateIx, assertSolvent, ata, big, bn, buybackIx, collectIx, conn, cranker, createAta, curveOf, curvePlan, eventOf, eventsOf, fetchMs, fetchVault,
  fireIx, initVaultIx, launch, launcher, m, observe, observeFor, observeIx, releaseReserveIx, setupPlatform, split, traderBuyCurve, traderSellCurveIx, updateRulesIx, createV2Ix, mintQuote, trader,
} from "./v2-helpers";

before(setupPlatform);
const R = (cut = 2000): any => [split(4000, 2000, 4000 - cut, cut), split(4000, 2000, 4000 - cut, cut)];
const farDeadline = async () => (await chainTime(conn)) + 3000;
const readingOf = (c: { virtualQuote: bigint; virtualToken: bigint }) => (c.virtualQuote * 1_000_000_000_000_000n) / c.virtualToken;

test("milestone table rules: ascending thresholds, caps, confirm time, reserve needs milestones and a deadline, none on a custom pair", async () => {
  const kp = Keypair.generate();
  const d = await farDeadline();
  const bad = (label: string, o: any, pattern: RegExp) => initVaultIx(kp.publicKey, o).then((ix) => expectFail(conn, label, [ix], [launcher, kp], pattern));
  const ms = [{ threshold: SOL(60), reserveReleaseBps: 4000 }, { threshold: SOL(80), reserveReleaseBps: 3000 }];
  await bad("thresholds not ascending", { rules: { splits: R(), reserveDeadlineTs: d }, milestones: [ms[1], ms[0]] }, /InvalidMilestones/);
  await bad("zero threshold", { rules: { splits: R(), reserveDeadlineTs: d }, milestones: [{ threshold: 0n }] }, /InvalidMilestones/);
  await bad("nine milestones", { rules: { splits: R(), reserveDeadlineTs: d }, milestones: Array.from({ length: 9 }, (_, i) => ({ threshold: SOL(60 + i) })) }, /InvalidMilestones/);
  await bad("reserve releases above 100%", { rules: { splits: R(), reserveDeadlineTs: d }, milestones: [{ threshold: SOL(60), reserveReleaseBps: 6000 }, { threshold: SOL(70), reserveReleaseBps: 4001 }] }, /InvalidMilestones/);
  await bad("dev share above 25% per milestone", { rules: { splits: R(), reserveDeadlineTs: d, minEligibleBalance: 10_000_000_000n }, devBuy: SOL(0.1), milestones: [{ threshold: SOL(700), devReleaseBps: 2501 }] }, /InvalidMilestones/);
  await bad("dev shares without a dev buy", { rules: { splits: R(), reserveDeadlineTs: d, minEligibleBalance: 10_000_000_000n }, milestones: [{ threshold: SOL(700), devReleaseBps: 1000 }] }, /InvalidMilestones/);
  await bad("dev shares with a zero minimum balance", { rules: { splits: R(), reserveDeadlineTs: d }, devBuy: SOL(0.1), milestones: [{ threshold: SOL(700), devReleaseBps: 1000 }] }, /InvalidMinEligibleBalance/);
  await bad("confirm time not a multiple of the interval", { rules: { splits: R(), reserveDeadlineTs: d }, milestones: ms, confirmSecs: 25 }, /InvalidMilestones/);
  await bad("confirm time below the floor", { rules: { splits: R(), reserveDeadlineTs: d }, milestones: ms, confirmSecs: 22 }, /InvalidMilestones/);
  await bad("reserve share without milestones", { rules: { splits: R(), reserveDeadlineTs: d } }, /InvalidMilestones/);
  await bad("reserve share without a deadline", { rules: { splits: R() }, milestones: ms }, /InvalidReserveDeadline/);
  await bad("deadline less than the minimum ahead", { rules: { splits: R(), reserveDeadlineTs: (await chainTime(conn)) + 5 }, milestones: ms }, /InvalidReserveDeadline/);
  await bad("deadline more than 730 days ahead", { rules: { splits: R(), reserveDeadlineTs: (await chainTime(conn)) + 731 * 86400 }, milestones: ms }, /InvalidReserveDeadline/);
  await bad("a deadline without a reserve share", { rules: { reserveDeadlineTs: d } }, /InvalidReserveDeadline/);
  await mintQuote(Q_DOGE, launcher.publicKey, 1n);
  await bad("milestones on a custom pair", { quote: Q_DOGE, milestones: [{ threshold: SOL(60) }] }, /MilestonesNotAllowedForQuote/);
  await bad("a reserve share on a custom pair", { quote: Q_DOGE, rules: { splits: R(), reserveDeadlineTs: d } }, /MilestonesNotAllowedForQuote/);
});

test("first threshold under twice the seed: the vault cannot bind and can be closed", async () => {
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const o = { rules: { splits: R(), reserveDeadlineTs: await farDeadline() }, milestones: [{ threshold: SOL(60) - 1n, reserveReleaseBps: 5000 }] };
  await mustSend(conn, "init_vault", [await initVaultIx(mint, o)], [launcher, kp]);
  await mustSend(conn, "create_v2", [await createV2Ix(mint, launcher.publicKey)], [launcher, kp], 800_000);
  const seed = (await curveOf(mint)).seed;
  assert.equal(seed, SOL(30));
  await expectFail(conn, "activate with a first milestone at 2 x seed - 1", [await activateIx(mint, Q_SOL, seed, seed)], [cranker], /MilestoneBelowFloor/);
  const before = await bal(conn, launcher.publicKey);
  const close = await m
    .closeUnboundVault()
    .accountsPartial({
      authority: launcher.publicKey, vault: vaultPda(mint), inbox: inboxPda(mint), mint, bondingCurve: (await import("./helpers")).bondingCurveOf(mint), quoteMint: Q_SOL.mint, quoteBondingCurve: null,
      milestones: milestonesPda(mint), inboxQuoteAccount: null, authorityQuoteAccount: null, quoteTokenProgram: null, systemProgram: SystemProgram.programId,
    })
    .instruction();
  await mustSend(conn, "close_unbound_vault", [close], [launcher]);
  assert.ok((await bal(conn, launcher.publicKey)) > before, "rents returned");
  assert.equal(await conn.getAccountInfo(milestonesPda(mint)), null, "milestones account closed");
  assert.equal(await conn.getAccountInfo(vaultPda(mint)), null);
});

test("F4 end to end on the curve: arming, a multi-block spike that fails, an unwatched window, confirmation, one milestone per window, cumulative release, buyback burns the release", async () => {
  const attacker = Keypair.generate();
  await airdrop(conn, attacker.publicKey, 200);
  const T0 = SOL(60); // 2 x seed
  const T1 = SOL(61);
  const { mint } = await launch({
    rules: { splits: R(), reserveDeadlineTs: await farDeadline(), buybackMaxSpend: SOL(1) },
    milestones: [{ threshold: T0, reserveReleaseBps: 4000 }, { threshold: T1, reserveReleaseBps: 1000 }],
  });
  let ms = await fetchMs(mint);
  assert.equal(ms.count, 2);
  assert.equal(ms.intervals, CONFIRM_SECS / 2);
  const v0 = await fetchVault(mint);
  assert.equal(big(v0.gradCap) > 13n * big(v0.seed) && big(v0.gradCap) < 14n * big(v0.seed), true, `grad_cap ${v0.gradCap} is about 13.7 x seed`);
  console.log(`      seed ${v0.seed}, grad_cap ${v0.gradCap} lamports (${Number(big(v0.gradCap)) / 1e9} SOL)`);

  // some fees: the reserve bucket fills
  await traderBuyCurve(mint, Q_SOL, SOL(3));
  const c1 = await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  const e1 = eventOf(c1.logs, "feescollected");
  let v = await fetchVault(mint);
  assert.ok(big(e1.data.toReserve) > 0n);
  assert.equal(big(e1.data.reserveToBuyback), 0n);
  assert.equal(big(v.reserveAmount), big(e1.data.toReserve));
  assert.equal(big(v.totalReserveBooked), big(v.reserveAmount));
  await expectFail(conn, "release_reserve before the deadline on an attached vault", [await releaseReserveIx(mint)], [cranker], /ReserveNotReleasable/);
  await expectFail(conn, "fire_milestone with no confirmed window", [await fireIx(mint)], [cranker], /MilestoneNotReady/);

  // a reading below the threshold records the price and arms nothing
  const o1 = await observe(mint, Q_SOL);
  assert.ok(o1.ok, o1.error);
  console.log(`      observe_market compute units: ${o1.cu}`);
  const mo = eventOf(o1.logs, "marketobserved");
  assert.equal(big(mo.data.marketCap), readingOf(await curveOf(mint)), "reading = price x fixed 1e15 supply");
  assert.equal(mo.data.onPool, false);
  assert.equal((await fetchMs(mint)).windowOpen, false);

  // ---- ATTACK 1: buy, observe, sell in ONE transaction -------------------------
  const spike = SOL(16);
  const buyIx = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: attacker.publicKey, mint, spendableQuoteIn: bn(spike), minTokensOut: new BN(1) });
  await mustSend(conn, "attacker token account", [createAta(attacker.publicKey, mint, attacker.publicKey)], [attacker]);
  // size the sell from a simulation-free estimate: sell whatever the attacker holds after the buy (done in the multi-block attack below)
  await expectFail(conn, "single-transaction spike: buy + observe_market", [buyIx, await observeIx(mint, Q_SOL)], [attacker], /ObserveNotAlone/);
  await expectFail(conn, "observe_market + any other instruction after it", [await observeIx(mint, Q_SOL), SystemProgram.transfer({ fromPubkey: attacker.publicKey, toPubkey: cranker.publicKey, lamports: 1 })], [attacker], /ObserveNotAlone/);
  await expectFail(conn, "two readings in one transaction", [await observeIx(mint, Q_SOL), await observeIx(mint, Q_SOL)], [attacker], /ObserveNotAlone/);
  assert.equal((await fetchMs(mint)).windowOpen, false);

  // ---- ATTACK 2: a short multi-block spike --------------------------------------
  // The attacker lifts the price above both thresholds, lands a reading (the window arms), sells, and repeats.
  // An honest reading at the true price lands in each of those intervals.
  const a0 = await bal(conn, attacker.publicKey);
  let disarmed: any = null;
  let armed = 0;
  for (let round = 0; round < 4 && !disarmed; round++) {
    await mustSend(conn, "attacker buys", [buyIx], [attacker]);
    const up = await observe(mint, Q_SOL, attacker);
    assert.ok(up.ok, up.error);
    if (eventOf(up.logs, "milestonearmed")) armed++;
    assert.ok(big(eventOf(up.logs, "marketobserved").data.marketCap) >= T1, "the faked reading is above both thresholds");
    const held = await tokenBalance(conn, ata(mint, attacker.publicKey));
    await mustSend(conn, "attacker sells", [await traderSellCurveIx(mint, Q_SOL, held, attacker)], [attacker]);
    const honest = await observe(mint, Q_SOL); // the keeper's reading at the true price
    assert.ok(honest.ok, honest.error);
    disarmed = eventOf(honest.logs, "milestonedisarmed") ?? eventOf(up.logs, "milestonedisarmed");
    await sleep(2100); // next interval
  }
  const cost = a0 - (await bal(conn, attacker.publicKey));
  assert.ok(armed >= 1, "the spike did arm a window");
  assert.ok(disarmed, "honest readings below the threshold in more than 10% of the intervals disarm the window");
  assert.equal(disarmed.data.reason, 0, "reason: readings below");
  ms = await fetchMs(mint);
  assert.equal(ms.windowOpen, false);
  assert.equal(ms.ready, false);
  assert.equal(ms.next, 0, "nothing fired");
  assert.equal((await fetchVault(mint)).reserveCumBps, 0);
  console.log(`      multi-block spike: ${armed} arming(s), disarmed with good ${disarmed.data.good} bad ${disarmed.data.bad}; it cost the attacker ${cost} lamports (${Number(cost) / 1e9} SOL) and released nothing`);

  // ---- the price really goes above both thresholds and stays ----------------------
  await traderBuyCurve(mint, Q_SOL, SOL(17));
  assert.ok(readingOf(await curveOf(mint)) > T1);
  await sleep(2500); // re-arm cooldown (2 s in the test build)
  const arm = await observe(mint, Q_SOL);
  assert.ok(eventOf(arm.logs, "milestonearmed"), "armed");
  // nobody watches: after 3 empty intervals fewer than 80% can still be good -> disarmed as unwatched, no cooldown
  await sleep(7000);
  const late = await observe(mint, Q_SOL);
  const un = eventOf(late.logs, "milestonedisarmed");
  assert.ok(un, "an unwatched window is disarmed");
  assert.equal(un.data.reason, 1);
  const rearm = await observe(mint, Q_SOL);
  assert.ok(eventOf(rearm.logs, "milestonearmed"), "re-arms at once after an unwatched window");

  // watched for the whole window: confirmed
  await observeFor(mint, Q_SOL, (CONFIRM_SECS + 3) * 1000);
  let fin = await observe(mint, Q_SOL);
  for (let i = 0; i < 5 && !(await fetchMs(mint)).ready; i++) fin = await observe(mint, Q_SOL);
  ms = await fetchMs(mint);
  console.log(`      window: good ${ms.good} bad ${ms.bad} of ${ms.intervals} intervals, ready ${ms.ready}`);
  assert.equal(ms.ready, true, "confirmed after a full window with at least 80% good intervals");
  assert.ok(ms.good >= 10 && ms.bad <= 1);
  // a confirmed window ignores further readings until it is fired
  await observe(mint, Q_SOL);
  const vb = await fetchVault(mint);
  const fire = await mustSend(conn, "fire_milestone", [await fireIx(mint)], [attacker]);
  const fe = eventOf(fire.logs, "milestonefired");
  assert.equal(fe.data.index, 0);
  v = await fetchVault(mint);
  ms = await fetchMs(mint);
  assert.equal(ms.next, 1);
  assert.ok(big(ms.items[0].firedAt) > 0n);
  assert.equal(v.reserveCumBps, 4000);
  const target = (big(vb.totalReserveBooked) * 6000n) / 10_000n;
  assert.equal(big(v.reserveAmount), target, "60% of everything booked stays in the reserve");
  assert.equal(big(fe.data.reserveReleased), big(vb.reserveAmount) - target);
  assert.equal(big(v.buybackAmount) - big(vb.buybackAmount), big(fe.data.reserveReleased), "the release went to the buyback bucket");
  assert.equal(accountedSum(v), accountedSum(vb), "nothing created or lost");
  // ONE milestone per window: the price is above the second threshold too, but it needs its own window
  await expectFail(conn, "fire again without a new window", [await fireIx(mint)], [cranker], /MilestoneNotReady/);
  assert.equal(ms.windowOpen, false);

  // cumulative: 40% of every LATER reserve fee goes straight to the buyback bucket
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  const c2 = await mustSend(conn, "collect after the first milestone", [await collectIx(mint, Q_SOL)], [cranker]);
  const e2 = eventOf(c2.logs, "feescollected");
  const share = big(e2.data.toReserve) + big(e2.data.reserveToBuyback);
  assert.ok(share > 0n);
  assert.equal(big(e2.data.reserveToBuyback), (share * 4000n) / 10_000n);

  // the released money is burned by the ordinary buyback crank, in steps (impact cap)
  const plan = await curvePlan(mint, Q_SOL);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const bb = await mustSend(conn, "buyback_and_burn", [await buybackIx(mint, Q_SOL, plan.allowed, plan.floor(plan.allowed))], [cranker], 800_000);
  assert.ok(big(eventOf(bb.logs, "buybackburned").data.tokensBurned) > 0n);
  assert.ok(BigInt((await conn.getTokenSupply(mint)).value.amount) < supply0);
  // burns do not move the reading: it is price x a fixed supply
  const after = await observe(mint, Q_SOL);
  assert.equal(big(eventOf(after.logs, "marketobserved").data.marketCap), readingOf(await curveOf(mint)));

  // second (last) milestone: its own window, then everything left is released
  for (let i = 0; i < 3 && !(await fetchMs(mint)).windowOpen; i++) await observe(mint, Q_SOL);
  assert.equal((await fetchMs(mint)).windowOpen, true);
  await observeFor(mint, Q_SOL, (CONFIRM_SECS + 3) * 1000);
  for (let i = 0; i < 5 && !(await fetchMs(mint)).ready; i++) await observe(mint, Q_SOL);
  assert.equal((await fetchMs(mint)).ready, true);
  await mustSend(conn, "fire_milestone (last)", [await fireIx(mint)], [cranker]);
  v = await fetchVault(mint);
  assert.equal(v.reserveCumBps, 10_000, "the last milestone releases whatever is left");
  assert.equal(big(v.reserveAmount), 0n);
  assert.equal(big(v.totalReserveReleased), big(v.totalReserveBooked));
  await observe(mint, Q_SOL); // still records readings after every milestone has fired
  await assertSolvent(mint, Q_SOL);
  void waitUntilChainTime;
  void send;
});
test("a window is confirmed only by a reading that is itself above the threshold and arrives within one interval of the window's end", async () => {
  const T0 = SOL(60);
  const { mint } = await launch({ rules: { splits: R(), reserveDeadlineTs: await farDeadline() }, milestones: [{ threshold: T0, reserveReleaseBps: 5000 }] });
  await traderBuyCurve(mint, Q_SOL, SOL(21));
  assert.ok(readingOf(await curveOf(mint)) > T0);
  const arm = async () => {
    for (let i = 0; i < 4 && !(await fetchMs(mint)).windowOpen; i++) await observe(mint, Q_SOL);
    const ms = await fetchMs(mint);
    assert.equal(ms.windowOpen, true, "armed");
    return Number(ms.windowStartTs);
  };

  // (1) watched for 10 of 12 intervals, then nobody sends a reading until well after the window's end
  await arm();
  await observeFor(mint, Q_SOL, (CONFIRM_SECS - 3) * 1000);
  await sleep(5500); // past the end of the window plus one interval (2 s in the test build)
  const lateReading = await observe(mint, Q_SOL);
  assert.ok(lateReading.ok, lateReading.error);
  assert.ok(big(eventOf(lateReading.logs, "marketobserved").data.marketCap) > T0, "the late reading is above the threshold");
  const lapsed = eventOf(lateReading.logs, "milestonedisarmed");
  assert.ok(lapsed, "the window lapsed");
  assert.equal(lapsed.data.reason, 2, "reason: no reading within one interval of the window's end");
  assert.ok(lapsed.data.good >= 10, `it had ${lapsed.data.good} good intervals: before the fix this reading confirmed the milestone`);
  assert.ok(!eventOf(lateReading.logs, "milestoneconfirmed"));
  assert.equal((await fetchMs(mint)).ready, false);
  await expectFail(conn, "fire after a lapsed window", [await fireIx(mint)], [cranker], /MilestoneNotReady/);

  // (2) held for most of the window, then the price is dumped just before the end: the reading that would
  //     confirm is below the threshold
  const t0 = await arm(); // a lapsed window has no cooldown
  await observeFor(mint, Q_SOL, (CONFIRM_SECS - 3.5) * 1000);
  const held = await tokenBalance(conn, ata(mint, trader.publicKey));
  await mustSend(conn, "the holder sells everything", [await traderSellCurveIx(mint, Q_SOL, held)], [trader]);
  assert.ok(readingOf(await curveOf(mint)) < T0);
  await waitUntilChainTime(conn, t0 + CONFIRM_SECS);
  const endReading = await observe(mint, Q_SOL);
  assert.ok(endReading.ok, endReading.error);
  assert.ok(!eventOf(endReading.logs, "milestoneconfirmed"), "a reading below the threshold cannot confirm");
  const ms = await fetchMs(mint);
  assert.equal(ms.ready, false);
  assert.ok(ms.good >= 10, `good intervals ${ms.good}: before the fix this reading confirmed the milestone`);
  assert.ok(ms.bad >= 1, "the reading after the window's end was judged, and counted as bad");
  await expectFail(conn, "fire after the dump", [await fireIx(mint)], [cranker], /MilestoneNotReady/);
  assert.equal((await fetchVault(mint)).reserveCumBps, 0, "nothing was released");
});

function accountedSum(v: any): bigint {
  return big(v.buybackAmount) + big(v.rewardsAmount) + big(v.rewardsReservedAmount) + big(v.platformAmount) + big(v.reserveAmount) + (v.teamOwed as any[]).reduce((a, x) => a + big(x), 0n);
}

test("reserve deadline: only forward with notice while unlocked; release_reserve after it; later fees skip the reserve", async () => {
  const now = await chainTime(conn);
  const { mint } = await launch({ rules: { splits: R(), reserveDeadlineTs: now + 40 }, milestones: [{ threshold: SOL(600), reserveReleaseBps: 5000 }] });
  const rules = (d: number, cut = 2000) => updateRulesIx(mint, launcher.publicKey, { splits: R(cut), reserveDeadlineTs: d });
  await expectFail(conn, "deadline moved later", [await rules(now + 41)], [launcher], /InvalidReserveDeadline/);
  await expectFail(conn, "deadline removed", [await rules(0)], [launcher], /InvalidReserveDeadline/);
  await expectFail(conn, "deadline removed together with the reserve share", [await rules(0, 0)], [launcher], /InvalidReserveDeadline/);
  await expectFail(conn, "deadline set in the past", [await rules(now - 10)], [launcher], /InvalidReserveDeadline/);
  await expectFail(conn, "deadline brought forward with less than the minimum notice", [await rules(now + 10)], [launcher], /InvalidReserveDeadline/);
  const t = await chainTime(conn);
  await mustSend(conn, "deadline brought forward, with notice", [await rules(t + 24)], [launcher]);
  const deadline = Number((await fetchVault(mint)).reserveDeadlineTs);
  assert.equal(deadline, t + 24);
  await mustSend(conn, "same deadline, other change", [await rules(deadline, 3000)], [launcher]);

  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  let v = await fetchVault(mint);
  assert.ok(big(v.reserveAmount) > 0n);
  await expectFail(conn, "release before the deadline", [await releaseReserveIx(mint)], [cranker], /ReserveNotReleasable/);
  await waitUntilChainTime(conn, deadline + 1);
  const vb = await fetchVault(mint);
  const rr = await mustSend(conn, "release_reserve (permissionless, after the deadline)", [await releaseReserveIx(mint)], [cranker]);
  const ev = eventOf(rr.logs, "reservereleased");
  assert.equal(ev.data.reason, 254);
  v = await fetchVault(mint);
  assert.equal(big(v.reserveAmount), 0n);
  assert.equal(v.reserveCumBps, 10_000);
  assert.equal(big(v.buybackAmount) - big(vb.buybackAmount), big(vb.reserveAmount));
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const c = await mustSend(conn, "collect after the deadline", [await collectIx(mint, Q_SOL)], [cranker]);
  const e = eventOf(c.logs, "feescollected");
  assert.equal(big(e.data.toReserve), 0n, "after the deadline the reserve share goes straight to the buyback bucket");
  assert.ok(big(e.data.reserveToBuyback) > 0n);
  await assertSolvent(mint, Q_SOL);
  void eventsOf;
});
