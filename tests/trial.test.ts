// WP11, F5 (growth plan 4.5, design-f5-f6.md F5.6): "hold my fee share first".
//
// While the hold runs every creator share is booked into `trial_escrow_amount`
// instead of the team's balances. When it ends the creator has one window to
// collect it; if the creator walks away or the window passes, the whole escrow
// goes to buy and burn and the rules lock for good. Buy and burn is the only
// destination version 3 has (plan section 2), so F5.6's "destination holders"
// case is not here.
//
// Test build: MIN_TRIAL_SECS = 4 s, TRIAL_COMMIT_WINDOW_SECS = 8 s.
// Local validator only: helpers.localConnection refuses anything else.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import {
  MIN_HELD_DEADLINE_SECS, MIN_TRIAL_SECS, TRIAL_COMMIT_WINDOW_SECS, TRIAL_STATE, airdrop, bal, chainTime, expectFail,
  heldSharePda, mustSend, parseEvents, sleep, tokenBalance, waitUntilChainTime,
} from "./helpers";
import {
  Q_DOGE, Q_SOL, Q_USDC, SOL, USD, accounted, activateIx, assertSolvent, ata, big, collectAmmIx, collectIx,
  completeCurve, conn, cranker, createV2Ix, curveOf, eventOf, fetchVault, initVaultIx, launch, launcher,
  migrate, mintQuote, payTeamIx, program, setupPlatform, split, syncIx, traderBuyCurve, traderBuyPool, updateRulesIx,
} from "./v2-helpers";
import {
  commitTrialIx, expireHeldShareIx, newClaimKey, registerHeldShareIx, settleTrialIx, walkAwayIx,
} from "./v3-helpers";

before(setupPlatform);

const WITH_CREATOR = split(4_000, 3_000, 3_000);
const HOLDERS_ONLY = split(5_000, 5_000, 0);
const GRADUATED = split(2_000, 2_000, 6_000);
const PAIR = [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR];
/** Totals that a hostile ordering of cranks must not change (F5.6 case 11). */
const totals = (v: any) => ({
  buyback: big(v.buybackAmount),
  rewards: big(v.rewardsAmount),
  platform: big(v.platformAmount),
  team: (v.teamOwed as any[]).reduce((a, x) => a + big(x), 0n),
  escrow: big(v.trialEscrowAmount),
  collected: big(v.totalCollected),
  state: v.trialState,
});

test("F5.6 case 13: init_vault refuses a hold the program could not keep honest", async () => {
  const kp = Keypair.generate();
  const bad = (label: string, o: any, pattern: RegExp) =>
    initVaultIx(kp.publicKey, o).then((ix) => expectFail(conn, label, [ix], [launcher, kp], pattern));
  await bad("a hold of one second", { trialSecs: 1, rules: { splits: PAIR } }, /InvalidTrial/);
  await bad("a hold one second under the minimum", { trialSecs: MIN_TRIAL_SECS - 1, rules: { splits: PAIR } }, /InvalidTrial/);
  await bad("a hold of 91 days", { trialSecs: 91 * 24 * 60 * 60, rules: { splits: PAIR } }, /InvalidTrial/);
  await bad(
    "a hold with no creator share in either split",
    { trialSecs: MIN_TRIAL_SECS, rules: { splits: [HOLDERS_ONLY, HOLDERS_ONLY] as [typeof HOLDERS_ONLY, typeof HOLDERS_ONLY] } },
    /InvalidTrial/,
  );
  // Section 11: a hold is only allowed where anyone can bind the vault, so
  // "it lapses by itself" is true. Custom pairs and dev shares are refused.
  await mintQuote(Q_DOGE, launcher.publicKey, 1n);
  await bad("a hold on a custom pair", { quote: Q_DOGE, trialSecs: MIN_TRIAL_SECS, rules: { splits: PAIR } }, /InvalidTrial/);
  await bad(
    "a hold on a vault with dev shares",
    {
      trialSecs: MIN_TRIAL_SECS,
      devBuy: SOL(0.1),
      rules: { splits: PAIR, minEligibleBalance: 10_000_000_000n, reserveDeadlineTs: (await chainTime(conn)) + 3_000 },
      milestones: [{ threshold: SOL(700), devReleaseBps: 1_000, reserveReleaseBps: 1_000 }],
    },
    /InvalidTrial/,
  );
  // One split with a creator share is enough: the graduated split alone counts.
  const ok = await launch({ trialSecs: MIN_TRIAL_SECS, rules: { splits: [HOLDERS_ONLY, GRADUATED] as [typeof HOLDERS_ONLY, typeof GRADUATED] } });
  assert.equal((await fetchVault(ok.mint)).trialSecs, MIN_TRIAL_SECS);
});

test("F5.6 case 10: the hold is measured from binding, not from init_vault", async () => {
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const secs = 12;
  const t0 = await chainTime(conn);
  await mustSend(conn, "init_vault", [await initVaultIx(mint, { trialSecs: secs, rules: { splits: PAIR } })], [launcher, kp], 800_000);
  let v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.off, "nothing runs before the coin is bound");
  assert.equal(big(v.trialEndTs), 0n);
  await sleep(6_000);
  await mustSend(conn, "create_v2", [await createV2Ix(mint, launcher.publicKey, Q_SOL)], [launcher, kp], 800_000);
  const seed = (await curveOf(mint)).seed;
  const bindAt = await chainTime(conn);
  const act = await mustSend(conn, "activate", [await activateIx(mint, Q_SOL, seed, seed, null)], [cranker]);
  const ts = eventOf(act.logs, "trialstarted");
  assert.ok(ts, "TrialStarted is emitted at binding");
  v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.running);
  const end = Number(v.trialEndTs);
  assert.ok(end >= bindAt + secs - 1, `the hold ends ${end}, about ${secs} s after binding at ${bindAt}`);
  assert.ok(end > t0 + secs, "and not that long after init_vault, which ran six seconds earlier");
  assert.equal(Number(ts.data.endTs), end);
  assert.equal(Number(ts.data.commitByTs), end + TRIAL_COMMIT_WINDOW_SECS);
});

test("F5.6 cases 1 and 2: the creator share is held, then collected, and later fees go straight to the team", async () => {
  const a = Keypair.generate().publicKey;
  const b = Keypair.generate().publicKey;
  await airdrop(conn, a, 1);
  await airdrop(conn, b, 1);
  const { mint } = await launch({ trialSecs: 12, rules: { splits: PAIR, team: [{ wallet: a, bps: 7_000 }, { wallet: b, bps: 3_000 }] } });
  let v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.running);
  const end = Number(v.trialEndTs);

  // ---- case 1: the hold takes the whole creator share --------------------
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  const c = await mustSend(conn, "collect during the hold", [await collectIx(mint, Q_SOL)], [cranker]);
  const fe = eventOf(c.logs, "feescollected");
  assert.equal(big(fe.data.toCreator), 0n, "nothing is credited to the team");
  assert.ok(big(fe.data.toTrialEscrow) > 0n, "the creator share is held");
  assert.equal(big(fe.data.creatorRedirected), 0n);
  // The identity of the event still adds up with the two new fields.
  const sum =
    big(fe.data.toPlatform) + big(fe.data.toBuyback) + big(fe.data.toHolders) + big(fe.data.toCreator) +
    big(fe.data.toReserve) + big(fe.data.reserveToBuyback) + big(fe.data.toTrialEscrow) + big(fe.data.creatorRedirected);
  assert.equal(sum, big(fe.data.amount), "FeesCollected still adds up");
  v = await fetchVault(mint);
  const escrow = big(v.trialEscrowAmount);
  assert.equal(escrow, big(fe.data.toTrialEscrow));
  assert.equal(big(v.teamOwed[0]), 0n);
  assert.equal(big(v.teamOwed[1]), 0n);
  // The escrow is a bucket, so accounted() counts it and the vault stays solvent.
  assert.ok(accounted(v) >= escrow);
  await assertSolvent(mint, Q_SOL);
  await expectFail(conn, "pay_team_member during the hold", [await payTeamIx(mint, Q_SOL, 0, a)], [cranker], /NothingToPay/);

  // ---- case 2: who may collect it, and when ------------------------------
  await expectFail(conn, "commit_trial before the hold ends", [await commitTrialIx(mint, launcher.publicKey)], [launcher], /TrialNotOver/);
  await expectFail(conn, "commit_trial by a stranger", [await commitTrialIx(mint, cranker.publicKey)], [cranker], /NotVaultAuthority/);
  await expectFail(conn, "settle_trial before the window closes", [await settleTrialIx(mint)], [cranker], /TrialNotLapsed/);
  await waitUntilChainTime(conn, end + 1);
  const cm = await mustSend(conn, "commit_trial inside the window", [await commitTrialIx(mint, launcher.publicKey)], [launcher]);
  const tc = eventOf(cm.logs, "trialcommitted");
  assert.equal(tc.data.teamLen, 2);
  v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.collected);
  assert.equal(big(v.trialEscrowAmount), 0n);
  assert.equal(big(v.teamOwed[0]), (escrow * 7_000n) / 10_000n, "each member gets its own share of the escrow");
  assert.equal(big(v.teamOwed[1]), (escrow * 3_000n) / 10_000n);
  assert.equal(big(tc.data.released), big(v.teamOwed[0]) + big(v.teamOwed[1]));
  assert.ok(escrow - big(tc.data.released) < 2n, "at most rounding dust is left behind");
  assert.equal(v.locked, false, "collecting the held share does not lock the rules");

  // Each member is paid.
  for (const [i, w] of [[0, a], [1, b]] as const) {
    const owed = big((await fetchVault(mint)).teamOwed[i]);
    const before = await bal(conn, w);
    await mustSend(conn, `pay_team_member(${i}) after the commit`, [await payTeamIx(mint, Q_SOL, i, w)], [cranker]);
    assert.equal((await bal(conn, w)) - before, owed);
  }
  await assertSolvent(mint, Q_SOL);

  // ---- and from now on the ordinary route ---------------------------------
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const c2 = await mustSend(conn, "collect after the commit", [await collectIx(mint, Q_SOL)], [cranker]);
  const fe2 = eventOf(c2.logs, "feescollected");
  assert.ok(big(fe2.data.toCreator) > 0n, "the team is credited directly");
  assert.equal(big(fe2.data.toTrialEscrow), 0n);
  assert.equal(big((await fetchVault(mint)).trialEscrowAmount), 0n);
  await expectFail(conn, "commit_trial twice", [await commitTrialIx(mint, launcher.publicKey)], [launcher], /TrialNotRunning/);
  await expectFail(conn, "walk_away after the commit", [await walkAwayIx(mint, launcher.publicKey)], [launcher], /TrialNotRunning/);
  await assertSolvent(mint, Q_SOL);
});

test("F5.6 case 3: walking away gives the held share to buy and burn and locks the rules", async () => {
  const { mint } = await launch({ trialSecs: 30, rules: { splits: PAIR } });
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect during the hold", [await collectIx(mint, Q_SOL)], [cranker]);
  const vb = await fetchVault(mint);
  const escrow = big(vb.trialEscrowAmount);
  assert.ok(escrow > 0n);
  await expectFail(conn, "walk_away by a stranger", [await walkAwayIx(mint, cranker.publicKey)], [cranker], /NotVaultAuthority/);
  const w = await mustSend(conn, "walk_away", [await walkAwayIx(mint, launcher.publicKey)], [launcher]);
  const tf = eventOf(w.logs, "trialforfeited");
  assert.equal(big(tf.data.amount), escrow);
  assert.equal(tf.data.reason, 0, "reason 0: the creator walked away");
  assert.ok(eventOf(w.logs, "rulesupdated"), "the locked rule set is emitted, so an indexer never has to guess");
  let v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.walked);
  assert.equal(big(v.trialEscrowAmount), 0n);
  assert.equal(big(v.buybackAmount), big(vb.buybackAmount) + escrow);
  assert.equal(v.locked, true);
  await expectFail(conn, "update_rules after walking away", [await updateRulesIx(mint, launcher.publicKey, { splits: PAIR })], [launcher], /RulesLocked/);
  await expectFail(conn, "commit_trial after walking away", [await commitTrialIx(mint, launcher.publicKey)], [launcher], /TrialNotRunning/);
  await expectFail(conn, "settle_trial after walking away", [await settleTrialIx(mint)], [cranker], /TrialNotRunning/);

  // Every later creator share goes the same way, and is reported as redirected.
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const c = await mustSend(conn, "collect after walking away", [await collectIx(mint, Q_SOL)], [cranker]);
  const fe = eventOf(c.logs, "feescollected");
  assert.ok(big(fe.data.creatorRedirected) > 0n);
  assert.equal(big(fe.data.toCreator), 0n);
  assert.equal(big(fe.data.toTrialEscrow), 0n);
  v = await fetchVault(mint);
  assert.equal(big(v.teamOwed[0]), 0n, "the team is never credited again");
  await assertSolvent(mint, Q_SOL);
});

test("F5.6 cases 4 and 5: the window lapses, inside a booking and on a coin that never traded", async () => {
  // (a) through collect: the forfeit happens before the booking it routes.
  const a = await launch({ trialSecs: MIN_TRIAL_SECS, rules: { splits: PAIR } });
  await traderBuyCurve(a.mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect during the hold", [await collectIx(a.mint, Q_SOL)], [cranker]);
  const va = await fetchVault(a.mint);
  const escrowA = big(va.trialEscrowAmount);
  assert.ok(escrowA > 0n);
  const commitBy = Number(va.trialEndTs) + TRIAL_COMMIT_WINDOW_SECS;
  await waitUntilChainTime(conn, commitBy + 1);
  await expectFail(conn, "commit_trial after the window", [await commitTrialIx(a.mint, launcher.publicKey)], [launcher], /TrialLapsed/);
  await expectFail(conn, "walk_away after the window", [await walkAwayIx(a.mint, launcher.publicKey)], [launcher], /TrialLapsed/);
  await traderBuyCurve(a.mint, Q_SOL, SOL(1));
  const c = await mustSend(conn, "collect after the window closed", [await collectIx(a.mint, Q_SOL)], [cranker]);
  const names = parseEvents(program, c.logs ?? []).map((e) => e.name.toLowerCase());
  const iF = names.indexOf("trialforfeited");
  const iC = names.indexOf("feescollected");
  assert.ok(iF >= 0 && iC >= 0 && iF < iC, `TrialForfeited comes before FeesCollected (${names.join(", ")})`);
  const tf = eventOf(c.logs, "trialforfeited");
  assert.equal(tf.data.reason, 1, "reason 1: the window lapsed");
  assert.equal(big(tf.data.amount), escrowA);
  const fe = eventOf(c.logs, "feescollected");
  assert.ok(big(fe.data.creatorRedirected) > 0n, "this booking is already routed by the settled state");
  const v = await fetchVault(a.mint);
  assert.equal(v.trialState, TRIAL_STATE.lapsed);
  assert.equal(big(v.trialEscrowAmount), 0n);
  assert.equal(v.locked, true);
  assert.equal(big(v.buybackAmount), big(va.buybackAmount) + escrowA + big(fe.data.toBuyback) + big(fe.data.creatorRedirected));
  await assertSolvent(a.mint, Q_SOL);

  // (b) a coin with no fee flow at all never books, so settle_trial exists.
  const b = await launch({ trialSecs: MIN_TRIAL_SECS, rules: { splits: PAIR } });
  const vb = await fetchVault(b.mint);
  assert.equal(big(vb.trialEscrowAmount), 0n, "nothing was ever collected");
  await expectFail(conn, "settle_trial before the window closes", [await settleTrialIx(b.mint)], [cranker], /TrialNotLapsed/);
  await waitUntilChainTime(conn, Number(vb.trialEndTs) + TRIAL_COMMIT_WINDOW_SECS + 1);
  const s = await mustSend(conn, "settle_trial (permissionless)", [await settleTrialIx(b.mint)], [cranker]);
  const sf = eventOf(s.logs, "trialforfeited");
  assert.equal(sf.data.reason, 1);
  assert.equal(big(sf.data.amount), 0n);
  const vb2 = await fetchVault(b.mint);
  assert.equal(vb2.trialState, TRIAL_STATE.lapsed);
  assert.equal(vb2.locked, true);
  await expectFail(conn, "settle_trial twice", [await settleTrialIx(b.mint)], [cranker], /TrialNotRunning/);
});

test("F5.6 case 9: the team may change while the hold runs, and the commit pays the new team", async () => {
  const old = Keypair.generate().publicKey;
  const n1 = Keypair.generate().publicKey;
  const n2 = Keypair.generate().publicKey;
  await airdrop(conn, n1, 1);
  await airdrop(conn, n2, 1);
  const { mint } = await launch({ trialSecs: 20, rules: { splits: PAIR, team: [{ wallet: old, bps: 10_000 }] } });
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect during the hold", [await collectIx(mint, Q_SOL)], [cranker]);
  const v0 = await fetchVault(mint);
  const escrow = big(v0.trialEscrowAmount);
  assert.ok(escrow > 0n);
  // Nothing is credited to a slot while the hold runs, which is exactly why
  // the team can still change: no money is being redirected.
  assert.equal(big(v0.teamOwed[0]), 0n);
  await mustSend(
    conn,
    "update_rules with a new team during the hold",
    [await updateRulesIx(mint, launcher.publicKey, { splits: PAIR, team: [{ wallet: n1, bps: 6_000 }, { wallet: n2, bps: 4_000 }] })],
    [launcher],
  );
  const v1 = await fetchVault(mint);
  assert.equal(v1.teamLen, 2);
  assert.equal(big(v1.trialEscrowAmount), escrow, "the escrow is untouched by a team change");
  await waitUntilChainTime(conn, Number(v1.trialEndTs) + 1);
  await mustSend(conn, "commit_trial", [await commitTrialIx(mint, launcher.publicKey)], [launcher]);
  const v2 = await fetchVault(mint);
  assert.equal(big(v2.teamOwed[0]), (escrow * 6_000n) / 10_000n, "the new team is paid by the new shares");
  assert.equal(big(v2.teamOwed[1]), (escrow * 4_000n) / 10_000n);
  for (const [i, w] of [[0, n1], [1, n2]] as const) {
    const owed = big((await fetchVault(mint)).teamOwed[i]);
    const before = await bal(conn, w);
    await mustSend(conn, `pay_team_member(${i})`, [await payTeamIx(mint, Q_SOL, i, w)], [cranker]);
    assert.equal((await bal(conn, w)) - before, owed);
  }
  await assertSolvent(mint, Q_SOL);
});

test("F5.6 case 11: a hostile ordering of cranks reaches the same totals", async () => {
  // Two coins, same rules, same single trade. One is collected during the hold
  // and settled afterwards; the other is settled first and collected after.
  // The escrow route and the redirect route must end in the same place.
  const mk = () => launch({ trialSecs: MIN_TRIAL_SECS, rules: { splits: PAIR } });
  const a = await mk();
  const b = await mk();
  await traderBuyCurve(a.mint, Q_SOL, SOL(2));
  await traderBuyCurve(b.mint, Q_SOL, SOL(2));
  // A: collect inside the hold, then sync, then settle after the window.
  await mustSend(conn, "A collect (hold running)", [await collectIx(a.mint, Q_SOL)], [cranker]);
  await mustSend(conn, "A sync", [await syncIx(a.mint, Q_SOL)], [cranker]);
  const va = await fetchVault(a.mint);
  assert.ok(big(va.trialEscrowAmount) > 0n, "A took the escrow route");
  // B: nothing until the window has closed.
  const vb0 = await fetchVault(b.mint);
  const bBy = Number(vb0.trialEndTs) + TRIAL_COMMIT_WINDOW_SECS;
  await waitUntilChainTime(conn, Math.max(bBy, Number(va.trialEndTs) + TRIAL_COMMIT_WINDOW_SECS) + 1);
  await mustSend(conn, "A settle_trial", [await settleTrialIx(a.mint)], [cranker]);
  await mustSend(conn, "B settle_trial", [await settleTrialIx(b.mint)], [cranker]);
  await mustSend(conn, "B sync", [await syncIx(b.mint, Q_SOL)], [cranker]);
  await mustSend(conn, "B collect (already settled)", [await collectIx(b.mint, Q_SOL)], [cranker]);
  const ta = totals(await fetchVault(a.mint));
  const tb = totals(await fetchVault(b.mint));
  assert.deepEqual(tb, ta, "the order the cranks ran in changed nothing");
  assert.equal(ta.escrow, 0n);
  assert.equal(ta.team, 0n, "no creator share reached the team on either coin");
  assert.equal(ta.state, TRIAL_STATE.lapsed);
  await assertSolvent(a.mint, Q_SOL);
  await assertSolvent(b.mint, Q_SOL);
});

test("F5.6 cases 7 and 8: a USDC coin, a team of three, graduation inside the hold, token payouts", async () => {
  const Q = Q_USDC;
  const team = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const bps = [5_000, 3_000, 2_000];
  const { mint } = await launch({
    quote: Q,
    trialSecs: 70,
    rules: {
      splits: [WITH_CREATOR, GRADUATED] as [typeof WITH_CREATOR, typeof GRADUATED],
      team: team.map((k, i) => ({ wallet: k.publicKey, bps: bps[i] })),
    },
  });
  let v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.running);
  const end = Number(v.trialEndTs);

  // ---- the hold under the bonding split ----------------------------------
  await traderBuyCurve(mint, Q, USD(2_000));
  const c0 = await mustSend(conn, "collect (USDC, hold running)", [await collectIx(mint, Q)], [cranker]);
  const f0 = eventOf(c0.logs, "feescollected");
  assert.equal(f0.data.phase, 0);
  assert.ok(big(f0.data.toTrialEscrow) > 0n);
  assert.equal(big(f0.data.toCreator), 0n);
  await expectFail(conn, "pay_team_member during the hold (USDC)", [await payTeamIx(mint, Q, 0, team[0].publicKey, true)], [cranker], /NothingToPay/);

  // ---- graduation inside the hold: the escrow keeps filling, now under
  //      the graduated split, which has a larger creator share -------------
  await completeCurve(mint, Q, USD(20_000));
  const lat = await mustSend(conn, "the latching collect", [await collectIx(mint, Q)], [cranker], 800_000);
  assert.ok(eventOf(lat.logs, "graduated"), "the curve completed and the latch is set");
  assert.equal(eventOf(lat.logs, "feescollected").data.phase, 0, "what the curve parked falls under the bonding split");
  await migrate(mint, Q);
  await traderBuyPool(mint, Q, USD(3_000));
  const ca = await mustSend(conn, "collect_amm (USDC)", [await collectAmmIx(mint, Q)], [cranker], 800_000);
  const fa = eventOf(ca.logs, "feescollected");
  assert.equal(fa.data.phase, 1, "pool fees fall under the graduated split");
  assert.ok(big(fa.data.toTrialEscrow) > 0n, "and the hold keeps taking the creator share");
  assert.equal(big(fa.data.toCreator), 0n);
  v = await fetchVault(mint);
  const escrow = big(v.trialEscrowAmount);
  assert.ok(escrow > big(f0.data.toTrialEscrow), "the escrow grew across graduation");
  assert.ok((v.teamOwed as any[]).every((x) => big(x) === 0n), "no slot has been credited yet");
  await assertSolvent(mint, Q);

  // ---- the commit pays the three members by their shares, in USDC --------
  await waitUntilChainTime(conn, end + 1);
  const cm = await mustSend(conn, "commit_trial (USDC coin)", [await commitTrialIx(mint, launcher.publicKey)], [launcher]);
  assert.equal(eventOf(cm.logs, "trialcommitted").data.teamLen, 3);
  v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.collected);
  for (let i = 0; i < 3; i++) assert.equal(big(v.teamOwed[i]), (escrow * BigInt(bps[i])) / 10_000n, `slot ${i} by its share`);
  for (let i = 0; i < 3; i++) {
    const owed = big((await fetchVault(mint)).teamOwed[i]);
    await mustSend(conn, `pay_team_member(${i}) in USDC`, [await payTeamIx(mint, Q, i, team[i].publicKey, true)], [cranker]);
    assert.equal(await tokenBalance(conn, ata(Q.mint, team[i].publicKey, Q.program)), owed);
  }
  await assertSolvent(mint, Q);
});

test("section 11: a hold and a claim link on one coin, with the link expiring before the commit", async () => {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const h1 = heldSharePda(mint, 1);
  const w0 = Keypair.generate().publicKey;
  await airdrop(conn, w0, 1);
  const now = await chainTime(conn);
  const deadline = now + MIN_HELD_DEADLINE_SECS + 15;
  await launch({
    mintKp,
    trialSecs: 55,
    before: [await registerHeldShareIx(mint, 1, newClaimKey().publicKey, deadline, launcher.publicKey)],
    rules: { splits: PAIR, team: [{ wallet: w0, bps: 6_000 }, { wallet: h1, bps: 4_000 }] },
  });
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect (hold running, link open)", [await collectIx(mint, Q_SOL)], [cranker]);
  const v0 = await fetchVault(mint);
  const escrow = big(v0.trialEscrowAmount);
  assert.ok(escrow > 0n);
  assert.equal(big(v0.teamOwed[1]), 0n, "the hold comes first: the held slot is not credited either");

  // The link dies while the hold still runs.
  await waitUntilChainTime(conn, deadline + 1);
  const ex = await mustSend(conn, "expire_held_share during the hold", [await expireHeldShareIx(mint, 1)], [cranker]);
  assert.equal(big(eventOf(ex.logs, "heldshareexpired").data.moved), 0n, "nothing had been credited to the slot");
  const v1 = await fetchVault(mint);
  assert.equal(v1.heldExpired, 1 << 1);
  assert.equal(big(v1.trialEscrowAmount), escrow);

  // The commit then routes the expired slot's part to buy and burn, and only
  // the live slot is credited.
  await waitUntilChainTime(conn, Number(v1.trialEndTs) + 1);
  const cm = await mustSend(conn, "commit_trial with one expired held slot", [await commitTrialIx(mint, launcher.publicKey)], [launcher]);
  const tc = eventOf(cm.logs, "trialcommitted");
  const live = (escrow * 6_000n) / 10_000n;
  const dead = (escrow * 4_000n) / 10_000n;
  assert.equal(big(tc.data.released), live, "only the live slot's share is released to the team");
  const v2 = await fetchVault(mint);
  assert.equal(big(v2.teamOwed[0]), live);
  assert.equal(big(v2.teamOwed[1]), 0n, "the expired slot gets nothing, ever");
  assert.equal(big(v2.buybackAmount), big(v1.buybackAmount) + dead, "its part went to buy and burn");
  assert.equal(big(v2.trialEscrowAmount), 0n);
  await assertSolvent(mint, Q_SOL);
  // And every later fee splits the same way.
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const c = await mustSend(conn, "collect after the commit", [await collectIx(mint, Q_SOL)], [cranker]);
  const fe = eventOf(c.logs, "feescollected");
  assert.ok(big(fe.data.toCreator) > 0n && big(fe.data.creatorRedirected) > 0n);
  await assertSolvent(mint, Q_SOL);
});
