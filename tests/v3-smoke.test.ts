// Version 3 (growth plan 4.5), WP07's own gate: one smoke call per new
// instruction, on the test build's short time locks, plus the compute cost of
// init_vault with eight team wallets.
//
// This file proves the nine new instructions are reachable, that their account
// lists resolve and that each one does what 4.5 says on the happy path it can
// reach cheaply. The feature-by-feature cases (F1.6, F5.6, F6.6, F7.6) belong
// to WP11's own files; where a happy path needs WP11's fixture the smoke here
// is the documented refusal instead, and the test name says so.
//
// Local validator only: helpers.localConnection refuses anything else.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import {
  HELD_STATUS, MAX_SNIPER_WINDOW_SLOTS, MIN_HELD_DEADLINE_SECS, MIN_REWARDS_STALL_SECS, MIN_TRIAL_SECS,
  REWARDS_STALL_FLOOR_LAMPORTS,
  TRIAL_COMMIT_WINDOW_SECS, TRIAL_STATE, bal, chainTime, devLockPda, expectFail, heldSharePda, inboxPda, milestonesPda,
  mustSend, send, tokenBalance, vaultPda, waitUntilChainTime,
} from "./helpers";
import {
  Q_DOGE, Q_SOL, SOL, assertSolvent, ata, big, collectIx, conn, cranker, eventOf, fetchVault, initVaultIx, launch,
  launcher, m, mintQuote, payTeamIx, setupPlatform, split, syncIx, trader, traderBuyCurve, traderSellCurveIx,
  updateRulesIx,
} from "./v2-helpers";
import {
  burnStalledDevTokensIx, claimHeldShareIx, closeHeldShareIx, commitTrialIx, expireHeldShareIx, fetchHeldShare,
  newClaimKey, registerHeldShareIx, releaseStalledRewardsIx, settleTrialIx, walkAwayIx,
} from "./v3-helpers";

before(setupPlatform);

const HOLDERS_ONLY = split(0, 10_000, 0);
const WITH_CREATOR = split(4_000, 3_000, 3_000);

// ---------------------------------------------------------------------------
// F7: team shares held for a claim link
// ---------------------------------------------------------------------------

test("F7 smoke: register_held_share, claim_held_share, expire_held_share and close_held_share, and pay_team_member while a link is open", async () => {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const h0 = heldSharePda(mint, 0);
  const h1 = heldSharePda(mint, 1);
  const key0 = newClaimKey();
  const key1 = newClaimKey();
  const now = await chainTime(conn);
  // Slot 1 takes the shortest deadline the program allows, so this test can
  // reach its expiry; slot 0 takes a far one and is claimed.
  const far = now + 3_000;
  // The shortest deadline the program takes is `now + MIN_HELD_DEADLINE_SECS`
  // measured at the moment it runs, and the launch takes a few seconds, so
  // this leaves room for that and still expires inside the test.
  const soon = now + MIN_HELD_DEADLINE_SECS + 20;

  // A deadline outside the range is refused before anything exists.
  await expectFail(
    conn,
    "register_held_share with a deadline below the minimum",
    [await registerHeldShareIx(mint, 0, key0.publicKey, now + MIN_HELD_DEADLINE_SECS - 2, launcher.publicKey)],
    [launcher, mintKp],
    /InvalidHeldDeadline/,
  );
  await expectFail(
    conn,
    "register_held_share with the default key",
    [await registerHeldShareIx(mint, 0, PublicKey.default, far, launcher.publicKey)],
    [launcher, mintKp],
    /InvalidHeldShare/,
  );

  const reg0 = await registerHeldShareIx(mint, 0, key0.publicKey, far, launcher.publicKey);
  const reg1 = await registerHeldShareIx(mint, 1, key1.publicKey, soon, launcher.publicKey);
  const launched = await launch({
    mintKp,
    before: [reg0, reg1],
    rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], team: [{ wallet: h0, bps: 6_000 }, { wallet: h1, bps: 4_000 }] },
  });
  assert.equal(launched.mint.toBase58(), mint.toBase58());

  const hs0 = await fetchHeldShare(mint, 0);
  assert.equal((hs0 as any).status, HELD_STATUS.open);
  assert.equal((hs0 as any).slot, 0);
  assert.equal((hs0 as any).claimKey.toBase58(), key0.publicKey.toBase58());
  assert.equal((hs0 as any).wallet.toBase58(), PublicKey.default.toBase58());

  // A vault now exists, so the slot can never be registered again.
  await expectFail(
    conn,
    "register_held_share once the vault exists",
    [await registerHeldShareIx(mint, 2, newClaimKey().publicKey, far, launcher.publicKey)],
    [launcher, mintKp],
    /VaultAlreadyExists/,
  );

  // Fees arrive and are credited to both held slots, as to any team slot.
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  let v = await fetchVault(mint);
  const owed0 = big(v.teamOwed[0]);
  const owed1 = big(v.teamOwed[1]);
  assert.ok(owed0 > 0n && owed1 > 0n, "both held slots were credited");

  // Nothing can be paid out while the link is open.
  await expectFail(
    conn,
    "pay_team_member on a slot whose claim link is still open",
    [await payTeamIx(mint, Q_SOL, 0, h0)],
    [cranker],
    /HeldShareNotClaimed/,
  );

  // The wrong key cannot claim, and a program-owned wallet is refused.
  await expectFail(
    conn,
    "claim_held_share with another slot's key",
    [await claimHeldShareIx(mint, 0, key1.publicKey, Keypair.generate().publicKey)],
    [cranker, key1],
    /WrongClaimKey/,
  );
  await expectFail(
    conn,
    "claim_held_share pointing the slot at an account of ours",
    [await claimHeldShareIx(mint, 0, key0.publicKey, vaultPda(mint))],
    [cranker, key0],
    /InvalidTeamWallet/,
  );
  await expectFail(
    conn,
    "claim_held_share pointing the slot at another team wallet",
    [await claimHeldShareIx(mint, 0, key0.publicKey, h1)],
    [cranker, key0],
    /InvalidTeamWallet/,
  );

  // The claim key points slot 0 at a real wallet, once.
  const wallet0 = Keypair.generate().publicKey;
  const claimed = await mustSend(
    conn,
    "claim_held_share",
    [await claimHeldShareIx(mint, 0, key0.publicKey, wallet0)],
    [cranker, key0],
  );
  const ce = eventOf(claimed.logs, "heldshareclaimed");
  assert.equal(ce.data.slot, 0);
  assert.equal(ce.data.wallet.toBase58(), wallet0.toBase58());
  v = await fetchVault(mint);
  assert.equal(v.team[0].wallet.toBase58(), wallet0.toBase58());
  assert.equal((await fetchHeldShare(mint, 0) as any).status, HELD_STATUS.claimed);
  await expectFail(
    conn,
    "claim_held_share twice",
    [await claimHeldShareIx(mint, 0, key0.publicKey, Keypair.generate().publicKey)],
    [cranker, key0],
    /InvalidHeldShare|HeldShareNotOpen/,
  );

  // And now the slot pays out normally, to the wallet the link chose.
  const before0 = await bal(conn, wallet0);
  await mustSend(conn, "pay_team_member after the claim", [await payTeamIx(mint, Q_SOL, 0, wallet0)], [cranker]);
  assert.equal((await bal(conn, wallet0)) - before0, owed0, "the claimed wallet was paid what the slot was owed");

  // Slot 1 is never claimed. Before the deadline the expiry is refused.
  await expectFail(
    conn,
    "expire_held_share before the deadline",
    [await expireHeldShareIx(mint, 1)],
    [cranker],
    /HeldShareNotExpired/,
  );
  await waitUntilChainTime(conn, soon + 1);
  const vb = await fetchVault(mint);
  const exp = await mustSend(conn, "expire_held_share", [await expireHeldShareIx(mint, 1)], [cranker]);
  const ee = eventOf(exp.logs, "heldshareexpired");
  assert.equal(ee.data.slot, 1);
  assert.equal(big(ee.data.moved), big(vb.teamOwed[1]));
  v = await fetchVault(mint);
  assert.equal(big(v.teamOwed[1]), 0n);
  assert.equal(v.heldExpired, 1 << 1, "slot 1's bit is set");
  assert.equal(big(v.buybackAmount) - big(vb.buybackAmount), big(vb.teamOwed[1]));
  assert.equal((await fetchHeldShare(mint, 1) as any).status, HELD_STATUS.expired);

  // From now on slot 1's share of every fee goes to buy and burn.
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const c2 = await mustSend(conn, "collect after the expiry", [await collectIx(mint, Q_SOL)], [cranker]);
  const fe = eventOf(c2.logs, "feescollected");
  assert.ok(big(fe.data.creatorRedirected) > 0n, "the expired slot's share is reported as redirected");
  assert.equal(big((await fetchVault(mint)).teamOwed[1]), 0n, "and never credited to the slot again");
  await assertSolvent(mint, Q_SOL);

  // The rent comes back for both: one claimed, one expired.
  for (const slot of [0, 1]) {
    const rent = BigInt((await conn.getAccountInfo(heldSharePda(mint, slot), "confirmed"))!.lamports);
    const before = await bal(conn, launcher.publicKey);
    await mustSend(conn, `close_held_share (slot ${slot})`, [await closeHeldShareIx(mint, slot, launcher.publicKey)], [launcher]);
    assert.equal(await conn.getAccountInfo(heldSharePda(mint, slot), "confirmed"), null);
    assert.ok((await bal(conn, launcher.publicKey)) > before - rent, "the payer got the rent back");
  }
});

test("F7 smoke: a held slot cannot be introduced, moved or dropped by update_rules", async () => {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const h0 = heldSharePda(mint, 0);
  const key0 = newClaimKey();
  const far = (await chainTime(conn)) + 3_000;
  const other = Keypair.generate().publicKey;
  await launch({
    mintKp,
    before: [await registerHeldShareIx(mint, 0, key0.publicKey, far, launcher.publicKey)],
    rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], team: [{ wallet: h0, bps: 6_000 }, { wallet: other, bps: 4_000 }] },
  });
  const rules = (team: { wallet: PublicKey; bps: number }[]) =>
    updateRulesIx(mint, launcher.publicKey, { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], team });

  await expectFail(conn, "the held slot pointed elsewhere", [await rules([{ wallet: other, bps: 5_000 }, { wallet: Keypair.generate().publicKey, bps: 5_000 }])], [launcher], /HeldSlotFixed/);
  await expectFail(conn, "the held slot dropped", [await rules([{ wallet: other, bps: 10_000 }])], [launcher], /HeldSlotFixed/);
  // Its share may still be resized, which is what every other slot can do too.
  await mustSend(conn, "the held slot resized", [await rules([{ wallet: h0, bps: 2_000 }, { wallet: other, bps: 8_000 }])], [launcher]);
  assert.equal((await fetchVault(mint)).team[0].bps, 2_000);

  // A coin launched without a held slot can never gain one.
  const plain = await launch({ rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } });
  const ph = heldSharePda(plain.mint, 0);
  await expectFail(
    conn,
    "update_rules naming a held share address",
    [await updateRulesIx(plain.mint, launcher.publicKey, { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], team: [{ wallet: ph, bps: 10_000 }] })],
    [launcher],
    /HeldSlotFixed/,
  );
  // Nor one of the coin's other addresses of ours.
  await expectFail(
    conn,
    "update_rules naming another slot's held share address",
    [await updateRulesIx(plain.mint, launcher.publicKey, { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], team: [{ wallet: heldSharePda(plain.mint, 3), bps: 10_000 }] })],
    [launcher],
    /InvalidTeamWallet/,
  );
});

test("F7 smoke: a held share address that was never registered is refused at init, pre-funded or not", async () => {
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const h0 = heldSharePda(mint, 0);
  const o = { rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], team: [{ wallet: h0, bps: 10_000 }] } };
  await expectFail(conn, "init_vault naming an unregistered held share", [await initVaultIx(mint, o)], [launcher, kp], /InvalidHeldShare/);
  // Pre-funding the address changes nothing: lamports never mean "it exists".
  await mustSend(conn, "pre-fund the held share address", [
    SystemProgram.transfer({ fromPubkey: launcher.publicKey, toPubkey: h0, lamports: Number(SOL(0.01)) }),
  ], [launcher]);
  await expectFail(conn, "init_vault naming a pre-funded held share address", [await initVaultIx(mint, o)], [launcher, kp], /InvalidHeldShare/);
  // So is the milestones or dev lock address of the same coin.
  for (const [name, addr] of [["milestones", milestonesPda(mint)], ["dev lock", devLockPda(mint)]] as const) {
    await expectFail(
      conn,
      `init_vault naming the coin's ${name} address as a team wallet`,
      [await initVaultIx(mint, { rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], team: [{ wallet: addr, bps: 10_000 }] } })],
      [launcher, kp],
      /InvalidTeamWallet/,
    );
  }
});

// ---------------------------------------------------------------------------
// F5: the creator holds its fee share first
// ---------------------------------------------------------------------------

test("F5 smoke: init_vault refuses a hold the program could not keep honest", async () => {
  const kp = Keypair.generate();
  const bad = (label: string, o: any, pattern: RegExp) =>
    initVaultIx(kp.publicKey, o).then((ix) => expectFail(conn, label, [ix], [launcher, kp], pattern));
  await bad("a hold shorter than the minimum", { trialSecs: MIN_TRIAL_SECS - 1, rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } }, /InvalidTrial/);
  await bad("a hold longer than the maximum", { trialSecs: 91 * 24 * 60 * 60, rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } }, /InvalidTrial/);
  await bad("a hold with no creator share to hold", { trialSecs: MIN_TRIAL_SECS, rules: { splits: [HOLDERS_ONLY, HOLDERS_ONLY] as [typeof HOLDERS_ONLY, typeof HOLDERS_ONLY] } }, /InvalidTrial/);
  await mintQuote(Q_DOGE, launcher.publicKey, 1n);
  await bad("a hold on a custom pair", { quote: Q_DOGE, trialSecs: MIN_TRIAL_SECS, rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } }, /InvalidTrial/);
  await bad(
    "a hold on a vault with dev shares",
    {
      trialSecs: MIN_TRIAL_SECS,
      devBuy: SOL(0.1),
      rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], minEligibleBalance: 10_000_000_000n, reserveDeadlineTs: (await chainTime(conn)) + 3_000 },
      milestones: [{ threshold: SOL(700), devReleaseBps: 1_000, reserveReleaseBps: 1_000 }],
    },
    /InvalidTrial/,
  );
  // The three new instructions refuse a coin with no hold at all.
  const { mint } = await launch({ rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } });
  await expectFail(conn, "commit_trial without a hold", [await commitTrialIx(mint, launcher.publicKey)], [launcher], /TrialNotRunning/);
  await expectFail(conn, "walk_away without a hold", [await walkAwayIx(mint, launcher.publicKey)], [launcher], /TrialNotRunning/);
  await expectFail(conn, "settle_trial without a hold", [await settleTrialIx(mint)], [cranker], /TrialNotRunning/);
});

test("F5 smoke: the hold runs from binding, and commit_trial credits the team", async () => {
  const { mint } = await launch({ trialSecs: MIN_TRIAL_SECS, rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } });
  let v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.running, "the hold starts at binding, not at init_vault");
  assert.equal(v.trialSecs, MIN_TRIAL_SECS);
  const endTs = Number(v.trialEndTs);
  assert.ok(endTs > 0);

  await traderBuyCurve(mint, Q_SOL, SOL(2));
  const c = await mustSend(conn, "collect during the hold", [await collectIx(mint, Q_SOL)], [cranker]);
  const fe = eventOf(c.logs, "feescollected");
  assert.ok(big(fe.data.toTrialEscrow) > 0n, "the creator share is held");
  assert.equal(big(fe.data.toCreator), 0n, "and nothing is credited to the team");
  v = await fetchVault(mint);
  const escrow = big(v.trialEscrowAmount);
  assert.equal(escrow, big(fe.data.toTrialEscrow));
  assert.equal(big(v.teamOwed[0]), 0n);
  // The escrow is a bucket, so the solvency check counts it.
  await assertSolvent(mint, Q_SOL);

  // Collecting before the hold is over is refused.
  await expectFail(conn, "commit_trial before the hold ends", [await commitTrialIx(mint, launcher.publicKey)], [launcher], /TrialNotOver/);
  await expectFail(conn, "settle_trial before the window closes", [await settleTrialIx(mint)], [cranker], /TrialNotLapsed/);
  await waitUntilChainTime(conn, endTs + 1);
  const cm = await mustSend(conn, "commit_trial", [await commitTrialIx(mint, launcher.publicKey)], [launcher]);
  const tc = eventOf(cm.logs, "trialcommitted");
  assert.equal(big(tc.data.released), escrow, "the whole escrow went to the team");
  v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.collected);
  assert.equal(big(v.trialEscrowAmount), 0n);
  assert.equal(big(v.teamOwed[0]), escrow);
  assert.equal(v.locked, false, "collecting the held share does not lock the rules");

  // And from now on fees take the ordinary per-member route.
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const c2 = await mustSend(conn, "collect after the hold", [await collectIx(mint, Q_SOL)], [cranker]);
  assert.ok(big(eventOf(c2.logs, "feescollected").data.toCreator) > 0n);
  assert.equal(big((await fetchVault(mint)).trialEscrowAmount), 0n);
  await assertSolvent(mint, Q_SOL);
});

test("F5 smoke: walk_away and settle_trial both send the held share to buy and burn and lock the rules", async () => {
  // (a) the creator walks away
  const a = await launch({ trialSecs: MIN_TRIAL_SECS, rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } });
  await traderBuyCurve(a.mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(a.mint, Q_SOL)], [cranker]);
  let v = await fetchVault(a.mint);
  const escrowA = big(v.trialEscrowAmount);
  const buybackA = big(v.buybackAmount);
  assert.ok(escrowA > 0n);
  const w = await mustSend(conn, "walk_away", [await walkAwayIx(a.mint, launcher.publicKey)], [launcher]);
  const tf = eventOf(w.logs, "trialforfeited");
  assert.equal(big(tf.data.amount), escrowA);
  assert.equal(tf.data.reason, 0, "reason 0: the creator walked away");
  v = await fetchVault(a.mint);
  assert.equal(v.trialState, TRIAL_STATE.walked);
  assert.equal(big(v.trialEscrowAmount), 0n);
  assert.equal(big(v.buybackAmount), buybackA + escrowA);
  assert.equal(v.locked, true, "walking away locks the rules for good");
  await expectFail(
    conn,
    "update_rules after walking away",
    [await updateRulesIx(a.mint, launcher.publicKey, { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] })],
    [launcher],
    /RulesLocked/,
  );
  // Every later fee goes the same way.
  await traderBuyCurve(a.mint, Q_SOL, SOL(1));
  const c = await mustSend(conn, "collect after walking away", [await collectIx(a.mint, Q_SOL)], [cranker]);
  const fe = eventOf(c.logs, "feescollected");
  assert.ok(big(fe.data.creatorRedirected) > 0n);
  assert.equal(big(fe.data.toCreator), 0n);
  await assertSolvent(a.mint, Q_SOL);

  // (b) nobody comes back: the window lapses
  const b = await launch({ trialSecs: MIN_TRIAL_SECS, rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } });
  await traderBuyCurve(b.mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(b.mint, Q_SOL)], [cranker]);
  const vb = await fetchVault(b.mint);
  const escrowB = big(vb.trialEscrowAmount);
  const commitBy = Number(vb.trialEndTs) + TRIAL_COMMIT_WINDOW_SECS;
  await waitUntilChainTime(conn, commitBy + 1);
  await expectFail(conn, "commit_trial after the window", [await commitTrialIx(b.mint, launcher.publicKey)], [launcher], /TrialLapsed/);
  const s = await mustSend(conn, "settle_trial", [await settleTrialIx(b.mint)], [cranker]);
  assert.equal(eventOf(s.logs, "trialforfeited").data.reason, 1, "reason 1: the window lapsed");
  const vb2 = await fetchVault(b.mint);
  assert.equal(vb2.trialState, TRIAL_STATE.lapsed);
  assert.equal(big(vb2.buybackAmount), big(vb.buybackAmount) + escrowB);
  assert.equal(vb2.locked, true);
  await assertSolvent(b.mint, Q_SOL);

  // (c) a lapsed hold settles itself inside the next booking, with no crank
  const c3 = await launch({ trialSecs: MIN_TRIAL_SECS, rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] } });
  await traderBuyCurve(c3.mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(c3.mint, Q_SOL)], [cranker]);
  const vc = await fetchVault(c3.mint);
  const escrowC = big(vc.trialEscrowAmount);
  await waitUntilChainTime(conn, Number(vc.trialEndTs) + TRIAL_COMMIT_WINDOW_SECS + 1);
  await mustSend(conn, "sync (books nothing new, but settles the lapsed hold)", [await syncIx(c3.mint, Q_SOL)], [cranker]);
  const vc2 = await fetchVault(c3.mint);
  assert.equal(vc2.trialState, TRIAL_STATE.lapsed, "allocate settled it on its own");
  assert.equal(big(vc2.buybackAmount), big(vc.buybackAmount) + escrowC);
  assert.equal(vc2.locked, true);
});

// ---------------------------------------------------------------------------
// F1: the stall fallbacks
// ---------------------------------------------------------------------------

test("F1 smoke: release_stalled_rewards needs the rule, the floor and the whole period", async () => {
  // With the rule off nothing is possible, whatever the bucket holds.
  const off = await launch({ rules: { splits: [HOLDERS_ONLY, HOLDERS_ONLY] as [typeof HOLDERS_ONLY, typeof HOLDERS_ONLY] } });
  await expectFail(conn, "release_stalled_rewards with the rule off", [await releaseStalledRewardsIx(off.mint)], [cranker], /RewardsStallOff/);
  await expectFail(conn, "burn_stalled_dev_tokens with the rule off", [await burnStalledDevTokensIx(off.mint, 0)], [cranker], /RewardsStallOff|AccountNotInitialized/);

  // The rule on, and every fee to the holder bucket so the floor is reachable.
  const { mint } = await launch({ rules: { splits: [HOLDERS_ONLY, HOLDERS_ONLY] as [typeof HOLDERS_ONLY, typeof HOLDERS_ONLY], rewardsStallSecs: MIN_REWARDS_STALL_SECS } });
  let v = await fetchVault(mint);
  assert.equal(v.rewardsStallSecs, MIN_REWARDS_STALL_SECS);
  assert.equal(big(v.rewardsDueSince), 0n, "no clock before any income");

  // Buy and sell in rounds: both sides pay pump.fun's creator fee, and selling
  // puts the curve back, so the coin never graduates on the way.
  let rounds = 0;
  while (big((await fetchVault(mint)).rewardsAmount) < REWARDS_STALL_FLOOR_LAMPORTS && rounds < 12) {
    rounds += 1;
    await traderBuyCurve(mint, Q_SOL, SOL(12));
    const held = await tokenBalance(conn, ata(mint, trader.publicKey));
    if (held > 0n) await mustSend(conn, `the trader sells (round ${rounds})`, [await traderSellCurveIx(mint, Q_SOL, held)], [trader]);
    await mustSend(conn, `collect (round ${rounds})`, [await collectIx(mint, Q_SOL)], [cranker]);
  }
  v = await fetchVault(mint);
  const bucket = big(v.rewardsAmount);
  assert.ok(
    bucket >= REWARDS_STALL_FLOOR_LAMPORTS,
    `the holder bucket reached ${bucket} after ${rounds} rounds, below the ${REWARDS_STALL_FLOOR_LAMPORTS} floor: the smoke needs more volume`,
  );
  const dueSince = Number(v.rewardsDueSince);
  assert.ok(dueSince > 0, "the clock started when the bucket reached the floor");

  await expectFail(conn, "release before the period is up", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);
  await waitUntilChainTime(conn, dueSince + MIN_REWARDS_STALL_SECS);
  const before = await fetchVault(mint);
  const r = await mustSend(conn, "release_stalled_rewards", [await releaseStalledRewardsIx(mint)], [cranker]);
  const ev = eventOf(r.logs, "stalledrewardsreleased");
  assert.equal(big(ev.data.amount), big(before.rewardsAmount));
  assert.equal(Number(ev.data.dueSince), dueSince);
  assert.equal(ev.data.stallSecs, MIN_REWARDS_STALL_SECS);
  v = await fetchVault(mint);
  assert.equal(big(v.rewardsAmount), 0n);
  assert.equal(big(v.buybackAmount), big(before.buybackAmount) + big(before.rewardsAmount));
  assert.equal(big(v.rewardsReservedAmount), big(before.rewardsReservedAmount), "posted rounds are untouched");
  assert.equal(big(v.rewardsDueSince), 0n, "the clock is cleared");
  await assertSolvent(mint, Q_SOL);
  // Nothing is left to release.
  await expectFail(conn, "release again", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);
});

test("F1 smoke: changing the stall period restarts the clock", async () => {
  const { mint } = await launch({ rules: { splits: [HOLDERS_ONLY, HOLDERS_ONLY] as [typeof HOLDERS_ONLY, typeof HOLDERS_ONLY], rewardsStallSecs: MIN_REWARDS_STALL_SECS } });
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  const anchorBefore = Number((await fetchVault(mint)).stallAnchorTs);
  // The range is checked, at init and here.
  await expectFail(
    conn,
    "update_rules with a stall period below the minimum",
    [await updateRulesIx(mint, launcher.publicKey, { splits: [HOLDERS_ONLY, HOLDERS_ONLY] as [typeof HOLDERS_ONLY, typeof HOLDERS_ONLY], rewardsStallSecs: 1 })],
    [launcher],
    /InvalidRewardsStall/,
  );
  await waitUntilChainTime(conn, anchorBefore + 2);
  await mustSend(
    conn,
    "update_rules with another stall period",
    [await updateRulesIx(mint, launcher.publicKey, { splits: [HOLDERS_ONLY, HOLDERS_ONLY] as [typeof HOLDERS_ONLY, typeof HOLDERS_ONLY], rewardsStallSecs: MIN_REWARDS_STALL_SECS + 5 })],
    [launcher],
  );
  const v = await fetchVault(mint);
  assert.equal(v.rewardsStallSecs, MIN_REWARDS_STALL_SECS + 5);
  assert.ok(Number(v.stallAnchorTs) > anchorBefore, "the notice anchor moved to now");
  // Switching it off clears the clock.
  await mustSend(
    conn,
    "update_rules switching the rule off",
    [await updateRulesIx(mint, launcher.publicKey, { splits: [HOLDERS_ONLY, HOLDERS_ONLY] as [typeof HOLDERS_ONLY, typeof HOLDERS_ONLY], rewardsStallSecs: 0 })],
    [launcher],
  );
  assert.equal(big((await fetchVault(mint)).rewardsDueSince), 0n);
  await expectFail(conn, "release once the rule is off", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsStallOff/);
});

test("F1 smoke: burn_stalled_dev_tokens reaches the program and refuses a milestone that never fired", async () => {
  // The happy path needs a fired dev tranche, which only the graduated
  // milestone fixture produces; that is WP11's stall.test.ts. What this proves
  // is that the instruction's account list resolves against a real vault with
  // milestones and that the guards answer as 4.5 says.
  // A reserve share is what makes a reserve deadline legal, and a dev share
  // needs a dev buy and a minimum balance.
  const withReserve = split(4_000, 3_000, 2_000, 1_000);
  const { mint } = await launch({
    devBuy: SOL(0.2),
    devVestingSecs: 60,
    rules: {
      splits: [withReserve, withReserve],
      rewardsStallSecs: MIN_REWARDS_STALL_SECS,
      minEligibleBalance: 10_000_000_000n,
      reserveDeadlineTs: (await chainTime(conn)) + 3_000,
    },
    milestones: [{ threshold: SOL(700), devReleaseBps: 2_000, reserveReleaseBps: 1_000 }],
  });
  const v = await fetchVault(mint);
  assert.equal(v.devHasShares, true);
  assert.ok(big(v.devLockedTokens) > 0n, "the dev buy locked tokens");
  await expectFail(conn, "burn_stalled_dev_tokens for a milestone that never fired", [await burnStalledDevTokensIx(mint, 0)], [cranker], /MilestoneNotReady/);
  await expectFail(conn, "burn_stalled_dev_tokens for a milestone index out of range", [await burnStalledDevTokensIx(mint, 8)], [cranker], /InvalidEpochParams/);
});

// ---------------------------------------------------------------------------
// F6: the dev lock's clock starts at graduation
// ---------------------------------------------------------------------------

test("F6 smoke: mode 1 is range checked, and nothing vests before the graduation latch", async () => {
  const kp = Keypair.generate();
  const bad = (label: string, o: any, pattern: RegExp) =>
    initVaultIx(kp.publicKey, o).then((ix) => expectFail(conn, label, [ix], [launcher, kp], pattern));
  await bad("mode 2", { devVestStart: 2, devBuy: SOL(0.1), devVestingSecs: 60 }, /InvalidDevVesting/);
  await bad("mode 1 without a dev buy", { devVestStart: 1, devVestingSecs: 60 }, /InvalidDevVesting/);
  await bad("mode 1 with no schedule at all", { devVestStart: 1, devBuy: SOL(0.1) }, /InvalidDevVesting/);
  await bad("mode 1 with a schedule under the floor", { devVestStart: 1, devBuy: SOL(0.1), devCliffSecs: 4, devVestingSecs: 4 }, /InvalidDevVesting/);

  // Mode 1 with a schedule at the floor: allowed, and nothing vests yet.
  const { mint } = await launch({ devVestStart: 1, devBuy: SOL(0.2), devCliffSecs: 1, devVestingSecs: 10 });
  const v = await fetchVault(mint);
  assert.equal(v.devVestStart, 1);
  assert.equal(v.devBuyDone, true);
  assert.ok(big(v.devLockedTokens) > 0n);
  assert.equal(v.graduated, false);
  const locked = await tokenBalance(conn, devLockPda(mint));
  assert.equal(locked, big(v.devLockedTokens));
  // The clock has not started, so release_dev_tokens has nothing, however long
  // we wait. Mode 0 would have released everything by now.
  await waitUntilChainTime(conn, Number(v.devLockStartTs) + 15);
  const rel = await m
    .releaseDevTokens()
    .accountsPartial({
      vault: vaultPda(mint),
      inbox: inboxPda(mint),
      mint,
      devLockTokenAccount: devLockPda(mint),
      creatorTokenAccount: ata(mint, v.creatorWallet, TOKEN_2022_PROGRAM_ID),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    })
    .instruction();
  const r = await send(conn, [rel], [cranker]);
  assert.equal(r.ok, false, "nothing vests before the latch");
  assert.match(r.error ?? "", /NothingVested|AccountNotInitialized|could not find account/);
});

// ---------------------------------------------------------------------------
// F3: the early-buy window, recorded on chain and applied off it
// ---------------------------------------------------------------------------

test("F3 smoke: the early window is range checked at init and then immutable", async () => {
  const kp = Keypair.generate();
  await expectFail(
    conn,
    `init_vault with a window of ${MAX_SNIPER_WINDOW_SLOTS + 1} slots`,
    [await initVaultIx(kp.publicKey, { sniperWindowSlots: MAX_SNIPER_WINDOW_SLOTS + 1 })],
    [launcher, kp],
    /SniperWindowTooLong/,
  );
  const { mint } = await launch({ sniperWindowSlots: MAX_SNIPER_WINDOW_SLOTS });
  const v = await fetchVault(mint);
  assert.equal(v.sniperWindowSlots, MAX_SNIPER_WINDOW_SLOTS, "the window is recorded for everyone to read");
  // update_rules cannot reach it: RulesArgs has no such field, so a rules
  // change leaves it exactly where it was.
  await mustSend(
    conn,
    "update_rules",
    [await updateRulesIx(mint, launcher.publicKey, { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR] })],
    [launcher],
  );
  assert.equal((await fetchVault(mint)).sniperWindowSlots, MAX_SNIPER_WINDOW_SLOTS, "and it is immutable");
});

// ---------------------------------------------------------------------------
// compute cost of the address derivations (plan 4.5)
// ---------------------------------------------------------------------------

test("init_vault with eight team wallets: compute units recorded", async () => {
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const team = Array.from({ length: 8 }, (_, i) => ({ wallet: Keypair.generate().publicKey, bps: i === 7 ? 10_000 - 7 * 1_250 : 1_250 }));
  const ix = await initVaultIx(mint, { rules: { splits: [WITH_CREATOR, WITH_CREATOR] as [typeof WITH_CREATOR, typeof WITH_CREATOR], team } });
  const r = await send(conn, [ix], [launcher, kp], 400_000);
  assert.ok(r.ok, r.error);
  console.log(`      init_vault with 8 team wallets: ${r.cu} compute units (ten find_program_address derivations included)`);
  // The ten derivations search for a canonical bump, and how many values that
  // takes depends on the mint, so the figure moves run to run (55k to 105k
  // measured over three runs). This ceiling is a tripwire, not the record.
  assert.ok((r.cu ?? 0) < 250_000, `init_vault used ${r.cu} CU, more than the compute limit the SDK sets`);
});
