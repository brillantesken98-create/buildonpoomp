// WP11, F1's two stall fallbacks (growth plan 4.5, design-f1-f2.md F1.6):
// the creator's own opt-in rule that stops a coin depending on one operator
// staying alive. Both are permissionless and neither moves money out of the
// vault: the holder bucket goes to buy and burn, a fired dev tranche burns.
//
// The clock is `rewards_due_since` alone (plan section 2): claims never move
// it, a round under a tenth of the bucket never moves it, and switching the
// rule on, changing its period or cancelling a dev round all set
// `stall_anchor_ts` and so cost a full period of notice. F1.6's "a claim moves
// the clock again" is therefore not here.
//
// Test build: MIN_REWARDS_STALL_SECS = 20 s, REWARDS_CLAIM_DELAY_SECS = 6 s,
// MIN_CONFIRM_SECS_DEV = 24 s. Floor: 50,000,000 lamports on SOL, seed / 600
// on a token quote.
// Local validator only: helpers.localConnection refuses anything else.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  MIN_REWARDS_STALL_SECS, PUMP_AMM_PROGRAM_ID, REWARDS_STALL_FLOOR_LAMPORTS, REWARDS_STALL_FLOOR_SEED_DIVISOR,
  STALL_RESET_DIVISOR,
  airdrop, bal, buildTree, devEpochPda, devLockPda, epochPda, expectFail, fetchPumpFees, inboxPda, milestonesPda,
  minOutFloor, mustSend,
  platformPda, simulate, sleep, tokenBalance, vaultPda, waitUntilChainTime, type RewardLeaf,
} from "./helpers";
import {
  CONFIRM_SECS, Q_SOL, Q_USDC, SOL, USD, accounted, ammBuybackIx, assertSolvent, ata, big, bn, buybackIx,
  collectAmmIx, collectIx, completeCurve, conn, cranker, createAta, curveOf, curvePlan, eventOf, fetchMs, fetchVault,
  fireIx,
  guardian, launch, launcher, m, migrate, mintQuote, observe, observeFor, poolBuyIxs, poolPlan, poolSellIx,
  poolState,
  revealOnePeriod, rewardsAuthority, setupPlatform, split, trader, traderBuyCurve, traderBuyPool, traderSellCurveIx,
  updateRulesIx, type Quote,
} from "./v2-helpers";
import { burnStalledDevTokensIx, releaseStalledRewardsIx } from "./v3-helpers";

before(setupPlatform);

const HOLDERS = split(0, 10_000, 0);
const HOLDER_PAIR = [HOLDERS, HOLDERS] as [typeof HOLDERS, typeof HOLDERS];
const DEV_SPLIT = split(4_000, 3_000, 3_000);
const DEV_PAIR = [DEV_SPLIT, DEV_SPLIT] as [typeof DEV_SPLIT, typeof DEV_SPLIT];
const COMMIT = [...Buffer.alloc(32, 5)];

/** The floor the program applies to this coin's holder bucket. */
const floorOf = (v: any, q: Quote) =>
  q.kind === 0 ? REWARDS_STALL_FLOOR_LAMPORTS : (big(v.seed) / REWARDS_STALL_FLOOR_SEED_DIVISOR) || 1n;

/**
 * Buys and sells in rounds (both sides pay pump.fun's creator fee, and selling
 * puts the curve back, so the coin never graduates on the way) and collects,
 * until the holder bucket is at `target` or above.
 */
async function fillHolders(mint: PublicKey, q: Quote, target: bigint, step: bigint, maxRounds = 16) {
  let rounds = 0;
  while (big((await fetchVault(mint)).rewardsAmount) < target && rounds < maxRounds) {
    rounds += 1;
    await traderBuyCurve(mint, q, step);
    // The step must never be big enough to complete the curve: these tests
    // need the coin to keep trading on it.
    assert.equal((await curveOf(mint)).complete, false, `a step of ${step} completed the curve: use a smaller one`);
    const held = await tokenBalance(conn, ata(mint, trader.publicKey));
    if (held > 0n) await mustSend(conn, `the trader sells (round ${rounds})`, [await traderSellCurveIx(mint, q, held)], [trader]);
    await mustSend(conn, `collect (round ${rounds})`, [await collectIx(mint, q)], [cranker], 800_000);
  }
  const v = await fetchVault(mint);
  assert.ok(
    big(v.rewardsAmount) >= target,
    `the holder bucket reached ${v.rewardsAmount} after ${rounds} rounds, under the ${target} this test needs`,
  );
  return { rounds, bucket: big(v.rewardsAmount), dueSince: Number(v.rewardsDueSince) };
}

const postRewardsIx = (mint: PublicKey, id: number, root: number[], total: bigint, leaves: number, windowSecs: number) =>
  m
    .postRewardsEpoch(root, bn(total), leaves, bn(windowSecs), COMMIT, bn(0))
    .accountsPartial({
      rewardsAuthority: rewardsAuthority.publicKey,
      platform: platformPda(),
      vault: vaultPda(mint),
      epoch: epochPda(vaultPda(mint), id),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
const claimSolIx = (mint: PublicKey, id: number, l: RewardLeaf, proof: number[][]) =>
  m
    .claimReward(l.index, bn(l.amount), proof)
    .accountsPartial({ vault: vaultPda(mint), inbox: inboxPda(mint), epoch: epochPda(vaultPda(mint), id), holder: l.holder, systemProgram: SystemProgram.programId })
    .instruction();
const expireEpochIx = (mint: PublicKey, id: number) =>
  m.expireRewardsEpoch().accountsPartial({ vault: vaultPda(mint), epoch: epochPda(vaultPda(mint), id), payer: rewardsAuthority.publicKey }).instruction();
const cancelEpochIx = (mint: PublicKey, id: number) =>
  m
    .cancelRewardsEpoch()
    .accountsPartial({ guardian: guardian.publicKey, platform: platformPda(), vault: vaultPda(mint), epoch: epochPda(vaultPda(mint), id), payer: rewardsAuthority.publicKey })
    .instruction();

test("F1.6 case 1: with the rule off there is no clock and no fallback", async () => {
  const { mint } = await launch({ rules: { splits: HOLDER_PAIR } });
  const v0 = await fetchVault(mint);
  assert.equal(v0.rewardsStallSecs, 0, "off is the default: a launch that asks for nothing new is version 2's launch");
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  const v = await fetchVault(mint);
  assert.ok(big(v.rewardsAmount) > 0n, "the holder bucket is filling");
  assert.equal(big(v.rewardsDueSince), 0n, "but no clock runs");
  await expectFail(conn, "release_stalled_rewards with the rule off", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsStallOff/);
});

test("F1.6 cases 2 and 3: under the floor nothing starts; over it, a stranger releases the bucket after the whole period and a buyback spends it", async () => {
  const { mint } = await launch({ rules: { splits: HOLDER_PAIR, rewardsStallSecs: MIN_REWARDS_STALL_SECS, buybackMaxSpend: SOL(5) } });
  // ---- case 2: a bucket under the floor ----------------------------------
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  let v = await fetchVault(mint);
  assert.ok(big(v.rewardsAmount) > 0n && big(v.rewardsAmount) < REWARDS_STALL_FLOOR_LAMPORTS, `a small bucket: ${v.rewardsAmount}`);
  assert.equal(big(v.rewardsDueSince), 0n, "no clock under the floor");
  await expectFail(conn, "release under the floor", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);
  assert.equal(big((await fetchVault(mint)).rewardsDueSince), 0n, "and the failed call started nothing");

  // ---- case 3: the bucket crosses the floor ------------------------------
  const filled = await fillHolders(mint, Q_SOL, REWARDS_STALL_FLOOR_LAMPORTS, SOL(20));
  assert.ok(filled.dueSince > 0, "the clock started when the bucket reached the floor");
  console.log(`      holder bucket ${filled.bucket} lamports after ${filled.rounds} buy/sell round(s); floor ${REWARDS_STALL_FLOOR_LAMPORTS}`);
  await expectFail(conn, "release before the period is up", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);

  await waitUntilChainTime(conn, filled.dueSince + MIN_REWARDS_STALL_SECS);
  // Permissionless: a key with no role and no history sends it.
  const stranger = Keypair.generate();
  await airdrop(conn, stranger.publicKey, 1);
  const before = await fetchVault(mint);
  const r = await mustSend(conn, "release_stalled_rewards by a stranger", [await releaseStalledRewardsIx(mint)], [stranger]);
  const ev = eventOf(r.logs, "stalledrewardsreleased");
  assert.equal(big(ev.data.amount), big(before.rewardsAmount));
  assert.equal(Number(ev.data.dueSince), filled.dueSince);
  assert.equal(ev.data.stallSecs, MIN_REWARDS_STALL_SECS);
  assert.equal(ev.data.mint.toBase58(), mint.toBase58());
  v = await fetchVault(mint);
  assert.equal(big(v.rewardsAmount), 0n);
  assert.equal(big(v.buybackAmount), big(before.buybackAmount) + big(before.rewardsAmount), "the whole bucket went to buy and burn");
  assert.equal(big(v.rewardsReservedAmount), big(before.rewardsReservedAmount), "posted rounds are untouched");
  assert.equal(big(v.rewardsDueSince), 0n, "the clock is cleared");
  assert.equal(accounted(v), accounted(before), "a move between two buckets: nothing was created or lost");
  await assertSolvent(mint, Q_SOL);
  await expectFail(conn, "release again", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);

  // ---- and the ordinary buyback crank spends it --------------------------
  const plan = await curvePlan(mint, Q_SOL);
  assert.ok(plan.allowed > 0n);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const bb = await mustSend(conn, "buyback_and_burn of the released bucket", [await buybackIx(mint, Q_SOL, plan.allowed, plan.floor(plan.allowed))], [cranker], 800_000);
  assert.ok(big(eventOf(bb.logs, "buybackburned").data.tokensBurned) > 0n);
  assert.ok(BigInt((await conn.getTokenSupply(mint)).value.amount) < supply0, "the released bucket really burned supply");
  await assertSolvent(mint, Q_SOL);
});

test("F1.6 cases 4, 15 and 5: a real round restarts the clock, survives a release, and its expiry starts a new one", async () => {
  const holderA = Keypair.generate();
  const holderB = Keypair.generate();
  const { mint } = await launch({ rules: { splits: HOLDER_PAIR, rewardsStallSecs: MIN_REWARDS_STALL_SECS } });
  // A round may take at most half the bucket, and the clock only restarts if
  // what is left is still at or above the floor, so the test needs 2 x floor.
  const target = REWARDS_STALL_FLOOR_LAMPORTS * 2n + 10_000_000n;
  const filled = await fillHolders(mint, Q_SOL, target, SOL(20));
  const vault = vaultPda(mint);

  // ---- cases 4 and 15: a round of a tenth or more moves the clock --------
  const bucket = filled.bucket;
  const total = bucket / 2n;
  assert.ok(total >= bucket / STALL_RESET_DIVISOR, "half the bucket is more than a tenth of it");
  const small = 1_000_000n; // one leaf, claimed; above the rent-exempt minimum
  const leaves: RewardLeaf[] = [
    { index: 0, holder: holderA.publicKey, amount: small },
    { index: 1, holder: holderB.publicKey, amount: total - small },
  ];
  const tree = buildTree(epochPda(vault, 0), leaves);
  // A couple of seconds, so a clock that restarts at the post is visibly
  // later than the one the fill started and not the same unix second.
  await sleep(2_500);
  const p = await mustSend(conn, "post_rewards_epoch (a real round, 60 s window)", [await postRewardsIx(mint, 0, tree.root, total, 2, 60)], [rewardsAuthority]);
  const pe = eventOf(p.logs, "rewardsepochposted");
  let v = await fetchVault(mint);
  const postedAt = Number(v.lastEpochPostedAt);
  assert.equal(big(v.rewardsReservedAmount), total);
  assert.equal(big(v.rewardsAmount), bucket - total);
  assert.ok(big(v.rewardsAmount) >= REWARDS_STALL_FLOOR_LAMPORTS, "what is left is still at or above the floor");
  const due2 = Number(v.rewardsDueSince);
  assert.equal(due2, postedAt, `the clock restarted at the post (${filled.dueSince} -> ${due2})`);
  assert.ok(due2 > filled.dueSince, "which is later than the one the fill started");

  // ---- case 4: nothing can be released until a whole period after it -----
  await expectFail(conn, "release inside the period after the post", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);
  await waitUntilChainTime(conn, due2 + MIN_REWARDS_STALL_SECS);
  const before = await fetchVault(mint);
  await mustSend(conn, "release a period after the post", [await releaseStalledRewardsIx(mint)], [cranker]);
  v = await fetchVault(mint);
  assert.equal(big(v.rewardsAmount), 0n);
  assert.equal(big(v.rewardsReservedAmount), total, "case 5: the posted round is untouched by the release");
  assert.equal(big(v.buybackAmount), big(before.buybackAmount) + big(before.rewardsAmount));
  await assertSolvent(mint, Q_SOL);

  // ---- case 5: the round is still claimable, and its expiry returns the
  //      rest to the bucket and starts a new clock ------------------------
  await airdrop(conn, holderA.publicKey, 1);
  const hb = await bal(conn, holderA.publicKey);
  await mustSend(conn, "claim_reward after the release", [await claimSolIx(mint, 0, leaves[0], tree.proof(0))], [cranker]);
  assert.equal((await bal(conn, holderA.publicKey)) - hb, small, "a holder of the posted round is paid as if nothing had happened");
  assert.equal(big((await fetchVault(mint)).rewardsDueSince), 0n, "a claim does not start the clock");
  const expiresAt = Number(pe.data.expiresAt);
  await expectFail(conn, "expire before the window ends", [await expireEpochIx(mint, 0)], [cranker], /EpochNotExpired/);
  await waitUntilChainTime(conn, expiresAt + 1);
  const ex = await mustSend(conn, "expire_rewards_epoch", [await expireEpochIx(mint, 0)], [cranker]);
  const xe = eventOf(ex.logs, "rewardsepochexpired");
  assert.equal(big(xe.data.returnedAmount), total - small);
  v = await fetchVault(mint);
  assert.equal(big(v.rewardsAmount), total - small);
  assert.equal(big(v.rewardsReservedAmount), 0n);
  assert.ok(big(v.rewardsAmount) >= REWARDS_STALL_FLOOR_LAMPORTS, "what came back is at or above the floor");
  const due3 = Number(v.rewardsDueSince);
  assert.ok(due3 > due2, "money coming back starts a new due clock");
  await expectFail(conn, "release right after the expiry", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);
  await assertSolvent(mint, Q_SOL);
});

test("F1.6 case 14 and section 11: rounds under a tenth of the bucket never hold the release off", async () => {
  const holder = Keypair.generate();
  const { mint } = await launch({ rules: { splits: HOLDER_PAIR, rewardsStallSecs: MIN_REWARDS_STALL_SECS } });
  const filled = await fillHolders(mint, Q_SOL, REWARDS_STALL_FLOOR_LAMPORTS + 10_000_000n, SOL(20));
  const vault = vaultPda(mint);
  const dust = big((await fetchVault(mint)).rewardsAmount) / (STALL_RESET_DIVISOR * 2n); // a twentieth: half of what would reset
  const D = filled.dueSince;

  // Two rounds, one every period minus one second, each under a tenth.
  for (const id of [0, 1]) {
    if (id > 0) await sleep(7_000); // REWARDS_CLAIM_DELAY_SECS is the spacing between two rounds
    const t = buildTree(epochPda(vault, id), [{ index: 0, holder: holder.publicKey, amount: dust }]);
    const before = await fetchVault(mint);
    await mustSend(conn, `post a dust round (${id})`, [await postRewardsIx(mint, id, t.root, dust, 1, 10)], [rewardsAuthority]);
    const v = await fetchVault(mint);
    assert.ok(dust < big(before.rewardsAmount) / STALL_RESET_DIVISOR, "the round really is under a tenth of the bucket");
    assert.equal(Number(v.rewardsDueSince), D, `dust round ${id} left the clock where it was`);
  }
  // The release still fires one period after the clock started, not after the
  // last round.
  await waitUntilChainTime(conn, D + MIN_REWARDS_STALL_SECS);
  const before = await fetchVault(mint);
  const r = await mustSend(conn, "release_stalled_rewards", [await releaseStalledRewardsIx(mint)], [cranker]);
  assert.equal(big(eventOf(r.logs, "stalledrewardsreleased").data.amount), big(before.rewardsAmount));
  assert.equal(Number(eventOf(r.logs, "stalledrewardsreleased").data.dueSince), D);
  const v = await fetchVault(mint);
  assert.equal(big(v.rewardsAmount), 0n);
  assert.equal(big(v.rewardsReservedAmount), dust * 2n, "both dust rounds are still reserved and claimable");
  await assertSolvent(mint, Q_SOL);
});

test("F1.6 case 6: the guardian cancels the round and the fallback still fires a period after the post", async () => {
  const holder = Keypair.generate();
  const { mint } = await launch({ rules: { splits: HOLDER_PAIR, rewardsStallSecs: MIN_REWARDS_STALL_SECS } });
  const filled = await fillHolders(mint, Q_SOL, REWARDS_STALL_FLOOR_LAMPORTS * 2n + 10_000_000n, SOL(20));
  const vault = vaultPda(mint);
  const total = filled.bucket / 2n;
  const t = buildTree(epochPda(vault, 0), [{ index: 0, holder: holder.publicKey, amount: total }]);
  await sleep(2_500); // so the restarted clock is a different second from the fill's
  await mustSend(conn, "post_rewards_epoch", [await postRewardsIx(mint, 0, t.root, total, 1, 60)], [rewardsAuthority]);
  const due = Number((await fetchVault(mint)).rewardsDueSince);
  assert.ok(due > filled.dueSince, "the round restarted the clock");

  const c = await mustSend(conn, "cancel_rewards_epoch (guardian)", [await cancelEpochIx(mint, 0)], [guardian]);
  assert.equal(big(eventOf(c.logs, "rewardsepochcancelled").data.returnedAmount), total);
  const v = await fetchVault(mint);
  assert.equal(big(v.rewardsAmount), filled.bucket, "every lamport is back in the bucket");
  assert.equal(big(v.rewardsReservedAmount), 0n);
  assert.equal(Number(v.rewardsDueSince), due, "a cancel never buys the operator another period");
  await expectFail(conn, "release inside the period", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);
  await waitUntilChainTime(conn, due + MIN_REWARDS_STALL_SECS);
  const r = await mustSend(conn, "release a period after the cancelled round was posted", [await releaseStalledRewardsIx(mint)], [cranker]);
  assert.equal(big(eventOf(r.logs, "stalledrewardsreleased").data.amount), filled.bucket);
  assert.equal(big((await fetchVault(mint)).rewardsAmount), 0n);
  await assertSolvent(mint, Q_SOL);
});

test("F1.6 case 7 and section 11: shortening the period restarts both clocks, switching the rule off clears them, a locked vault refuses", async () => {
  const PERIOD = MIN_REWARDS_STALL_SECS + 40;
  const { mint } = await launch({ rules: { splits: HOLDER_PAIR, rewardsStallSecs: PERIOD } });
  const anchor0 = Number((await fetchVault(mint)).stallAnchorTs);
  const filled = await fillHolders(mint, Q_SOL, REWARDS_STALL_FLOOR_LAMPORTS, SOL(20));
  assert.ok(filled.dueSince > 0);
  const rules = (secs: number) => updateRulesIx(mint, launcher.publicKey, { splits: HOLDER_PAIR, rewardsStallSecs: secs });
  await expectFail(conn, "a period under the minimum", [await rules(1)], [launcher], /InvalidRewardsStall/);
  await expectFail(conn, "a period over the maximum", [await rules(366 * 24 * 60 * 60)], [launcher], /InvalidRewardsStall/);

  // Shortening it is a notice: both clocks restart from now, so the creator
  // always pays a full period before anything can be released.
  await sleep(2_000);
  await mustSend(conn, `update_rules: ${PERIOD} s -> ${MIN_REWARDS_STALL_SECS} s`, [await rules(MIN_REWARDS_STALL_SECS)], [launcher]);
  const v1 = await fetchVault(mint);
  const changedAt = Number(v1.stallAnchorTs);
  assert.equal(v1.rewardsStallSecs, MIN_REWARDS_STALL_SECS);
  assert.ok(changedAt > anchor0, "the notice anchor moved to now");
  assert.ok(Number(v1.rewardsDueSince) >= changedAt - 1, `the due clock restarted too (${filled.dueSince} -> ${v1.rewardsDueSince})`);
  await expectFail(conn, "release inside the new period", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);
  await waitUntilChainTime(conn, Number(v1.rewardsDueSince) + MIN_REWARDS_STALL_SECS);
  await mustSend(conn, "release a full period after the change", [await releaseStalledRewardsIx(mint)], [cranker]);
  assert.equal(big((await fetchVault(mint)).rewardsAmount), 0n);

  // ---- case 7: switching it off clears the clock ------------------------
  await fillHolders(mint, Q_SOL, REWARDS_STALL_FLOOR_LAMPORTS, SOL(20));
  assert.ok(Number((await fetchVault(mint)).rewardsDueSince) > 0);
  await mustSend(conn, "update_rules: the rule off", [await rules(0)], [launcher]);
  const v2 = await fetchVault(mint);
  assert.equal(v2.rewardsStallSecs, 0);
  assert.equal(big(v2.rewardsDueSince), 0n, "the clock is cleared");
  await expectFail(conn, "release once the rule is off", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsStallOff/);
  await assertSolvent(mint, Q_SOL);

  // ---- a locked vault: no key can reach the rule at all -----------------
  const locked = await launch({ rules: { splits: HOLDER_PAIR, rewardsStallSecs: MIN_REWARDS_STALL_SECS, lock: true } });
  assert.equal((await fetchVault(locked.mint)).locked, true);
  await expectFail(
    conn,
    "update_rules on a locked vault",
    [await updateRulesIx(locked.mint, launcher.publicKey, { splits: HOLDER_PAIR, rewardsStallSecs: 0 })],
    [launcher],
    /RulesLocked/,
  );
  assert.equal((await fetchVault(locked.mint)).rewardsStallSecs, MIN_REWARDS_STALL_SECS, "the period a buyer read stays");
});

test("F1.6 case 8: the same on a token quote (USDC), where the floor comes from the seed", async () => {
  const Q = Q_USDC;
  const { mint } = await launch({ quote: Q, rules: { splits: HOLDER_PAIR, rewardsStallSecs: MIN_REWARDS_STALL_SECS } });
  const v0 = await fetchVault(mint);
  const floor = floorOf(v0, Q);
  assert.ok(floor > 0n, "the floor of a token quote is seed / 600 and never 0");
  console.log(`      USDC coin: seed ${v0.seed}, stall floor ${floor} base units`);
  const filled = await fillHolders(mint, Q, floor, USD(2_500));
  assert.ok(filled.dueSince > 0);
  await expectFail(conn, "release before the period", [await releaseStalledRewardsIx(mint)], [cranker], /RewardsNotStalled/);
  await waitUntilChainTime(conn, filled.dueSince + MIN_REWARDS_STALL_SECS);
  const before = await fetchVault(mint);
  const stranger = Keypair.generate();
  await airdrop(conn, stranger.publicKey, 1);
  const r = await mustSend(conn, "release_stalled_rewards (USDC) by a stranger", [await releaseStalledRewardsIx(mint)], [stranger]);
  assert.equal(big(eventOf(r.logs, "stalledrewardsreleased").data.amount), big(before.rewardsAmount));
  const v = await fetchVault(mint);
  assert.equal(big(v.rewardsAmount), 0n);
  assert.equal(big(v.buybackAmount), big(before.buybackAmount) + big(before.rewardsAmount));
  assert.equal(accounted(v), accounted(before));
  await assertSolvent(mint, Q);
  // And a USDC buyback spends it.
  const plan = await curvePlan(mint, Q);
  if (plan.allowed > 0n) {
    const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
    const bb = await mustSend(conn, "buyback_and_burn (USDC)", [await buybackIx(mint, Q, plan.allowed, plan.floor(plan.allowed))], [cranker], 800_000);
    assert.ok(big(eventOf(bb.logs, "buybackburned").data.tokensBurned) > 0n);
    assert.ok(BigInt((await conn.getTokenSupply(mint)).value.amount) < supply0);
  }
  await assertSolvent(mint, Q);
});

test("F1.6 case 9 and section 11: a fired dev tranche burns, but only a full period after the fire, the switch-on, or a cancelled round", async () => {
  // The graduated dev-milestone fixture: a USDC coin with a dev buy and a dev
  // milestone table, graduated and migrated, the pool lifted above the first
  // dev threshold (which must sit above 1.5 x the graduation reading), one
  // revealed sampling period, and a confirmed window. The rule starts OFF, so
  // the switch-on can be measured against an already old tranche.
  const Q = Q_USDC;
  const insider = Keypair.generate(); // the only team wallet AND the sandwicher
  await airdrop(conn, insider.publicKey, 200);
  const T_DEV1 = USD(90_000);
  const T_DEV2 = USD(95_000);
  const { mint } = await launch({
    quote: Q,
    devBuy: USD(200),
    devVestingSecs: 600,
    rules: {
      splits: DEV_PAIR,
      creatorWallet: insider.publicKey,
      team: [{ wallet: insider.publicKey, bps: 10_000 }],
      minEligibleBalance: 10_000_000_000n,
      buybackMaxSpend: USD(50),
    },
    milestones: [{ threshold: T_DEV1, devReleaseBps: 1_500 }, { threshold: T_DEV2, devReleaseBps: 1_000 }],
  });
  const vault = vaultPda(mint);
  let v = await fetchVault(mint);
  assert.equal(v.devHasShares, true);
  assert.equal(v.rewardsStallSecs, 0, "the rule starts off");
  const locked = big(v.devLockedTokens);
  const alloc0 = (locked * 1_500n) / 10_000n;
  assert.ok(alloc0 > 0n);

  // ---- graduate, migrate, and lift the pool above the first threshold ----
  await completeCurve(mint, Q, USD(20_000));
  await mustSend(conn, "the latching collect", [await collectIx(mint, Q)], [cranker], 800_000);
  await migrate(mint, Q);
  await mustSend(conn, "collect_amm", [await collectAmmIx(mint, Q)], [cranker], 800_000);
  for (let i = 0; i < 10 && (await poolState(mint, Q)).reading < T_DEV1 + USD(2_000); i++) await traderBuyPool(mint, Q, USD(3_000));
  const reading = (await poolState(mint, Q)).reading;
  assert.ok(reading > T_DEV1, `the pool reads ${reading}, above the first dev threshold ${T_DEV1}`);

  // ---- F1.6 case 10, pool side: the insider sandwiches the crank in ONE
  //      transaction (buy, buyback_and_burn_amm, sell) and still loses, even
  //      counting the creator fee of all three trades coming back through the
  //      vault to the only team wallet. The curve side of this case lives in
  //      tests/impact-cap.test.ts, which WP11 does not own.
  {
    await mustSend(conn, "collect_amm before the sandwich", [await collectAmmIx(mint, Q)], [cranker], 800_000);
    const quoteAcc = ata(Q.mint, insider.publicKey, Q.program);
    const coinAcc = ata(mint, insider.publicKey);
    // PumpSwap pays this pool's creator fee into the inbox's creator vault,
    // which collect_amm later sweeps into the vault.
    const creatorVaultAuth = PublicKey.findProgramAddressSync([Buffer.from("creator_vault"), inboxPda(mint).toBuffer()], PUMP_AMM_PROGRAM_ID)[0];
    const creatorVaultAcc = ata(Q.mint, creatorVaultAuth, Q.program);
    await mustSend(conn, "the insider's accounts", [createAta(insider.publicKey, mint, insider.publicKey), createAta(insider.publicKey, Q.mint, insider.publicKey, Q.program)], [insider]);
    // The sandwich is small against the pool, so the spend the limits allow
    // does not move enough for the crank's own minimum-fill rule to refuse it.
    const size = USD(1_000);
    await mintQuote(Q, insider.publicKey, size);
    const buy = (await poolBuyIxs(mint, Q, size, insider)).slice(-1); // every account it needs now exists
    const coin0 = await tokenBalance(conn, coinAcc);
    const pp = await poolPlan(mint, Q);
    const spend = pp.allowed;
    assert.ok(spend > 0n, "the vault has a buyback bucket to sandwich");
    assert.ok(pp.s.quote > size * 9n, "the pool is deep enough that the buy barely moves the impact cap");
    // The sandwicher reads the pool as it will be AFTER their own buy, so the
    // crank's slippage floor is the one that really applies in flight.
    const s1 = await simulate(conn, buy, insider.publicKey, [coinAcc, pp.s.p.poolBaseTokenAccount, pp.s.p.poolQuoteTokenAccount]);
    assert.equal(s1.err, null, `the buy alone simulates: ${s1.logs.slice(-4).join(" | ")}`);
    const got = s1.accounts[0]!.data.readBigUInt64LE(64) - coin0;
    assert.ok(got > 0n);
    const shifted = {
      virtualToken: s1.accounts[1]!.data.readBigUInt64LE(64),
      virtualQuote: s1.accounts[2]!.data.readBigUInt64LE(64) + BigInt(pp.s.p.virtualQuoteReserves.toString()),
    };
    // pump.fun's fee tiers follow the market cap, which the buy also moves, so
    // the floor the crank must clear is read at the shifted cap.
    const supply = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
    const vb = await fetchVault(mint);
    const fees2 = await fetchPumpFees(conn, cranker.publicKey, PUMP_AMM_PROGRAM_ID, (shifted.virtualQuote * supply) / shifted.virtualToken, Q.mint);
    const hi = pp.s.creatorFeeBps > fees2.creator ? pp.s.creatorFeeBps : fees2.creator;
    const floor = minOutFloor(shifted, spend, fees2.lp + fees2.protocol + hi, BigInt(vb.buybackMaxSlippageBps));
    const q0 = await tokenBalance(conn, quoteAcc);
    // The pool's own creator-fee accumulator (offset 279 of the vendored
    // PumpSwap layout), plus the creator vault token account when it exists:
    // between them they hold everything the vault can still collect from
    // these trades.
    const poolFeeOf = (d: Buffer) => d.readBigUInt64LE(279);
    const f0 = poolFeeOf((await conn.getAccountInfo(pp.s.key, "confirmed"))!.data) + (await conn.getAccountInfo(creatorVaultAcc, "confirmed") ? await tokenBalance(conn, creatorVaultAcc) : 0n);
    // The sandwicher is squeezed between two bounds read in flight: the
    // vault's own slippage floor (min_tokens_out may not be too loose) and
    // PumpSwap's (it may not be too tight once the buy has moved the pool).
    // Try the whole band, so the measurement is of the economics and not of
    // this test's arithmetic.
    const sell = await poolSellIx(mint, Q, got, insider);
    const watch = [quoteAcc, pp.s.key, creatorVaultAcc];
    let s = await simulate(conn, [...buy, await ammBuybackIx(mint, Q, spend, floor), sell], insider.publicKey, watch);
    for (let k = 1; k <= 12 && s.err !== null; k++) {
      const tried = (floor * (1_000n + BigInt(k) * 5n)) / 1_000n;
      s = await simulate(conn, [...buy, await ammBuybackIx(mint, Q, spend, tried), sell], insider.publicKey, watch);
    }
    if (s.err === null) {
      const pnl = s.accounts[0]!.data.readBigUInt64LE(64) - q0;
      const f1 = poolFeeOf(s.accounts[1]!.data) + (s.accounts[2] ? s.accounts[2].data.readBigUInt64LE(64) : 0n);
      const creatorFees = f1 - f0;
      const back = (creatorFees * BigInt(10_000 - vb.platformFeeBps)) / 10_000n;
      console.log(`      insider sandwich on the pool, size ${Number(size) / 1e6} USDC: trade P&L ${pnl}, creator fee returned through the vault ${back}, net ${pnl + back}`);
      assert.ok(pnl + back < 0n, "not profitable even with the whole creator fee returned");
    } else {
      // The other possible outcome: the crank the sandwich wraps cannot even be
      // assembled, because the vault's own bounds are read in flight, after the
      // buy has moved the pool. Recorded, not swallowed.
      const text = s.logs.join("\n");
      console.log(`      insider sandwich on the pool: the vault refused the crank in flight (${s.logs.slice(-4).join(" | ")})`);
      assert.match(text, /SlippageTooLoose|SpendBelowMinimum|SpendAboveImpactCap|ExceededSlippage|BuybackTooSoon/, "refused by one of the vault's own buyback bounds, not by an accident");
    }
  }

  // ---- one revealed sampling period, one confirmed window, fire ----------
  await revealOnePeriod(mint);
  for (let i = 0; i < 4 && !(await fetchMs(mint)).windowOpen; i++) await observe(mint, Q);
  assert.equal((await fetchMs(mint)).windowOpen, true, "the window armed");
  await observeFor(mint, Q, (CONFIRM_SECS + 3) * 1000);
  for (let i = 0; i < 6 && !(await fetchMs(mint)).ready; i++) await observe(mint, Q);
  assert.equal((await fetchMs(mint)).ready, true, "the window was watched for its whole length");
  const f = await mustSend(conn, "fire_milestone 0 (dev tokens)", [await fireIx(mint)], [cranker]);
  const fe = eventOf(f.logs, "milestonefired");
  assert.equal(big(fe.data.devTokensReleased), alloc0, "exactly this milestone's share of the dev lock");
  const firedAt = Number(fe.data.firedAt);
  assert.equal(big((await fetchMs(mint)).devPending[0]), alloc0);

  // ---- the rule is still off -------------------------------------------
  await expectFail(conn, "burn_stalled_dev_tokens with the rule off", [await burnStalledDevTokensIx(mint, 0)], [cranker], /RewardsStallOff/);

  // ---- section 11: switching the rule on buys a full period of notice,
  //      however old the tranche is ---------------------------------------
  await waitUntilChainTime(conn, firedAt + MIN_REWARDS_STALL_SECS + 1);
  const on = () =>
    updateRulesIx(mint, launcher.publicKey, {
      splits: DEV_PAIR,
      creatorWallet: insider.publicKey,
      team: [{ wallet: insider.publicKey, bps: 10_000 }],
      minEligibleBalance: 10_000_000_000n,
      buybackMaxSpend: USD(50),
      rewardsStallSecs: MIN_REWARDS_STALL_SECS,
    });
  await mustSend(conn, "update_rules: the stall rule on", [await on()], [launcher]);
  v = await fetchVault(mint);
  const switchedAt = Number(v.stallAnchorTs);
  assert.equal(v.rewardsStallSecs, MIN_REWARDS_STALL_SECS);
  assert.ok(switchedAt > firedAt + MIN_REWARDS_STALL_SECS, "the tranche was already older than a whole period");
  await expectFail(conn, "burn the old tranche the moment the rule is switched on", [await burnStalledDevTokensIx(mint, 0)], [cranker], /DevNotStalled/);
  // The guards of 4.5 answer as they should either way.
  await expectFail(conn, "burn a milestone that never fired", [await burnStalledDevTokensIx(mint, 1)], [cranker], /MilestoneNotReady/);
  await expectFail(conn, "burn an index out of range", [await burnStalledDevTokensIx(mint, 8)], [cranker], /InvalidEpochParams/);

  // ---- a tranche an open dev round has reserved is not burned ------------
  const tree = buildTree(devEpochPda(vault, 0), [{ index: 0, holder: insider.publicKey, amount: alloc0 }]);
  await mustSend(
    conn,
    "post_dev_epoch for the whole tranche",
    [
      await m
        .postDevEpoch(tree.root, bn(alloc0), 1, bn(alloc0 / 10_000n + 1n), bn(120), [...Buffer.alloc(32, 6)], 0)
        .accountsPartial({ rewardsAuthority: rewardsAuthority.publicKey, platform: platformPda(), vault, milestones: milestonesPda(mint), epoch: devEpochPda(vault, 0), systemProgram: SystemProgram.programId })
        .instruction(),
    ],
    [rewardsAuthority],
  );
  assert.equal(big((await fetchMs(mint)).devPending[0]), 0n, "the tranche is reserved by the round");
  await waitUntilChainTime(conn, switchedAt + MIN_REWARDS_STALL_SECS + 1);
  await expectFail(conn, "burn a tranche an open round has reserved, period or no period", [await burnStalledDevTokensIx(mint, 0)], [cranker], /DevNotStalled/);

  // ---- section 11: the guardian cancels the round late; the returned
  //      tranche cannot burn in the same breath --------------------------
  const cancel = await mustSend(
    conn,
    "cancel_dev_epoch (guardian)",
    [
      await m
        .cancelDevEpoch()
        .accountsPartial({ guardian: guardian.publicKey, platform: platformPda(), vault, milestones: milestonesPda(mint), epoch: devEpochPda(vault, 0), payer: rewardsAuthority.publicKey })
        .instruction(),
    ],
    [guardian],
  );
  assert.equal(big(eventOf(cancel.logs, "devepochcancelled").data.returnedToPending), alloc0);
  v = await fetchVault(mint);
  const cancelledAt = Number(v.stallAnchorTs);
  assert.ok(cancelledAt > switchedAt, "the cancel moved the notice anchor to now");
  assert.equal(big((await fetchMs(mint)).devPending[0]), alloc0, "and the tranche is back");
  await expectFail(conn, "burn the moment the round was cancelled", [await burnStalledDevTokensIx(mint, 0)], [cranker], /DevNotStalled/);

  // ---- case 9: a full period later it burns, and exactly the tranche ----
  await waitUntilChainTime(conn, cancelledAt + MIN_REWARDS_STALL_SECS);
  const before = await fetchVault(mint);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const lock0 = await tokenBalance(conn, devLockPda(mint));
  const b = await mustSend(conn, "burn_stalled_dev_tokens (permissionless)", [await burnStalledDevTokensIx(mint, 0)], [cranker]);
  const be = eventOf(b.logs, "stalleddevtokensburned");
  assert.equal(big(be.data.tokens), alloc0, "exactly dev_pending[0]");
  assert.equal(be.data.milestoneIndex, 0);
  assert.equal(be.data.mint.toBase58(), mint.toBase58());
  v = await fetchVault(mint);
  assert.equal(big((await fetchMs(mint)).devPending[0]), 0n);
  assert.equal(big(v.devDistPendingTokens), big(before.devDistPendingTokens) - alloc0);
  assert.equal(big(v.devDistBurnedTokens), big(before.devDistBurnedTokens) + alloc0);
  assert.equal(big(v.totalTokensBurned), big(before.totalTokensBurned) + alloc0);
  assert.equal(supply0 - BigInt((await conn.getTokenSupply(mint)).value.amount), alloc0, "the supply really dropped");
  assert.equal(lock0 - (await tokenBalance(conn, devLockPda(mint))), alloc0, "the tokens came out of the dev lock");
  assert.ok((await tokenBalance(conn, devLockPda(mint))) >= big(v.devLockedTokens) - big(v.devHolderAllocTokens) - big(v.devReleasedTokens), "the lock still covers what it owes");
  await expectFail(conn, "burn the same tranche twice", [await burnStalledDevTokensIx(mint, 0)], [cranker], /DevNotStalled/);
  await assertSolvent(mint, Q);
});
