// WP11, F6 (growth plan 4.5, design-f5-f6.md F6.6): the dev lock's clock
// starts at the graduation latch.
//
// Mode 0 (and every version 2 vault) starts the clock at the dev buy, as
// before. Mode 1 starts it at the latch and nothing vests until then, with a
// floor of MIN_GRAD_VEST_SECS on cliff + vesting so "vesting from graduation"
// can never mean "everything the same second". The graduation deadline and
// `burn_ungraduated_dev_lock` were cut (plan section 2), so F6.6 cases 4 and 5
// are not here; the copy says instead that tokens of a coin that never
// graduates stay locked for good, which is what case 1 measures.
//
// Test build: MIN_GRAD_VEST_SECS = 10 s, LATCH_FALLBACK_SECS = 4 s.
// Local validator only: helpers.localConnection refuses anything else.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";
import {
  MIN_GRAD_VEST_SECS, bondingCurveOf, buildTree, devEpochPda, devLockPda, expectFail, inboxPda,
  milestonesPda, mustSend, platformPda, tokenBalance, vaultPda, waitUntilChainTime,
} from "./helpers";
import {
  Q_SOL, Q_USDC, SOL, USD, assertSolvent, ata, big, bn, collectIx, completeCurve, conn, cranker, createAta, eventOf,
  fetchMs, fetchVault, initVaultIx, latchIx, launch, launcher, m, noteIx, rewardsAuthority, setupPlatform, split,
} from "./v2-helpers";

before(setupPlatform);

const S = split(4_000, 3_000, 3_000);
const PAIR = [S, S] as [typeof S, typeof S];

const releaseDevTokensIx = (mint: PublicKey, creatorWallet: PublicKey) =>
  m
    .releaseDevTokens()
    .accountsPartial({
      vault: vaultPda(mint),
      inbox: inboxPda(mint),
      mint,
      devLockTokenAccount: devLockPda(mint),
      creatorTokenAccount: ata(mint, creatorWallet, TOKEN_2022_PROGRAM_ID),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    })
    .instruction();

/** BondingCurve.creator_fee (offset 125): what the v3 trades parked on the curve. */
async function curveFeeWaiting(mint: PublicKey): Promise<bigint> {
  const d = (await conn.getAccountInfo(bondingCurveOf(mint), "confirmed"))!.data;
  return d.length >= 133 ? d.readBigUInt64LE(125) : 0n;
}

test("F6.6 case 7: init_vault range checks mode 1, and refuses a schedule that means nothing", async () => {
  const kp = Keypair.generate();
  const bad = (label: string, o: any, pattern: RegExp) =>
    initVaultIx(kp.publicKey, o).then((ix) => expectFail(conn, label, [ix], [launcher, kp], pattern));
  await bad("mode 2", { devVestStart: 2, devBuy: SOL(0.1), devVestingSecs: 60, rules: { splits: PAIR } }, /InvalidDevVesting/);
  await bad("mode 1 without a dev buy", { devVestStart: 1, devVestingSecs: 60, rules: { splits: PAIR } }, /InvalidDevVesting/);
  // Section 11: cliff 0 and vesting 0 is "everything the second it graduates".
  await bad("mode 1 with cliff and vesting both zero", { devVestStart: 1, devBuy: SOL(0.1), rules: { splits: PAIR } }, /InvalidDevVesting/);
  await bad(
    "mode 1 one second under the floor",
    { devVestStart: 1, devBuy: SOL(0.1), devCliffSecs: 4, devVestingSecs: MIN_GRAD_VEST_SECS - 5, rules: { splits: PAIR } },
    /InvalidDevVesting/,
  );
  // Mode 0 is unchanged: no floor, and a schedule of zero still means "at the buy".
  const m0 = await launch({ devBuy: SOL(0.1), rules: { splits: PAIR } });
  const v0 = await fetchVault(m0.mint);
  assert.equal(v0.devVestStart, 0);
  assert.equal(big(v0.devCliffSecs), 0n);
  // Exactly at the floor, mode 1 is allowed.
  const m1 = await launch({ devVestStart: 1, devBuy: SOL(0.1), devCliffSecs: 4, devVestingSecs: MIN_GRAD_VEST_SECS - 4, rules: { splits: PAIR } });
  assert.equal((await fetchVault(m1.mint)).devVestStart, 1);
});

test("F6.6 cases 1 and 2: nothing vests before the latch; after it the schedule runs from the latch", async () => {
  const creator = Keypair.generate();
  const CLIFF = 6;
  const VEST = 10;
  const { mint } = await launch({
    devVestStart: 1,
    devBuy: SOL(0.3),
    devCliffSecs: CLIFF,
    devVestingSecs: VEST,
    rules: { splits: PAIR, creatorWallet: creator.publicKey, team: [{ wallet: creator.publicKey, bps: 10_000 }] },
  });
  await mustSend(conn, "the creator's coin account", [createAta(cranker.publicKey, mint, creator.publicKey)], [cranker]);
  let v = await fetchVault(mint);
  assert.equal(v.devVestStart, 1);
  assert.equal(v.devBuyDone, true);
  assert.equal(v.graduated, false);
  const portion = big(v.devLockedTokens) - big(v.devHolderAllocTokens);
  assert.equal(big(v.devHolderAllocTokens), 0n, "no dev milestones, so the whole lock is the creator's portion");
  assert.ok(portion > 0n);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), big(v.devLockedTokens));

  // ---- case 1: the clock has not started, however long we wait ------------
  const buyAt = Number(v.devLockStartTs);
  await waitUntilChainTime(conn, buyAt + CLIFF + VEST + 1);
  await expectFail(conn, "release_dev_tokens before the latch, past cliff + vesting from the buy", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker], /NothingVested/);
  assert.equal(big((await fetchVault(mint)).devReleasedTokens), 0n);

  // ---- case 2: the latch starts it ----------------------------------------
  await completeCurve(mint, Q_SOL, SOL(40));
  const lat = await mustSend(conn, "the latching collect", [await collectIx(mint, Q_SOL)], [cranker], 800_000);
  assert.equal(eventOf(lat.logs, "graduated").data.via, 0, "latched by the ordinary route");
  const dvs = eventOf(lat.logs, "devvestingstarted");
  assert.ok(dvs, "DevVestingStarted is emitted at the latch");
  v = await fetchVault(mint);
  const start = Number(v.graduatedAt);
  assert.equal(Number(dvs.data.startTs), start);
  assert.equal(Number(dvs.data.cliffEndTs), start + CLIFF);
  assert.equal(Number(dvs.data.vestEndTs), start + CLIFF + VEST);

  // during the cliff: still nothing
  await expectFail(conn, "release during the cliff", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker], /NothingVested/);
  // part of the way through
  await waitUntilChainTime(conn, start + CLIFF + 4);
  const r1 = await mustSend(conn, "release part of the way through", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker]);
  const e1 = eventOf(r1.logs, "devtokensreleased");
  const part = big(e1.data.amount);
  assert.ok(part > 0n && part < portion, `a part of the lock vested: ${part} of ${portion}`);
  assert.equal(await tokenBalance(conn, ata(mint, creator.publicKey, TOKEN_2022_PROGRAM_ID)), part);
  // and the rest after the end
  await waitUntilChainTime(conn, start + CLIFF + VEST + 1);
  const r2 = await mustSend(conn, "release the rest", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker]);
  assert.equal(big(eventOf(r2.logs, "devtokensreleased").data.amount), portion - part);
  v = await fetchVault(mint);
  assert.equal(big(v.devReleasedTokens), portion);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), big(v.devHolderAllocTokens), "the lock ends at exactly the holder allocation");
  await expectFail(conn, "release once everything has vested", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker], /NothingVested/);
  await assertSolvent(mint, Q_SOL);
});

test("F6.6 case 3: the same through the fallback latch", async () => {
  const creator = Keypair.generate();
  const CLIFF = 9;
  const VEST = 1;
  const { mint } = await launch({
    devVestStart: 1,
    devBuy: SOL(0.3),
    devCliffSecs: CLIFF,
    devVestingSecs: VEST,
    rules: { splits: PAIR, creatorWallet: creator.publicKey, team: [{ wallet: creator.publicKey, bps: 10_000 }] },
  });
  await mustSend(conn, "the creator's coin account", [createAta(cranker.publicKey, mint, creator.publicKey)], [cranker]);
  const inbox = inboxPda(mint);
  const portion = big((await fetchVault(mint)).devLockedTokens);
  await completeCurve(mint, Q_SOL, SOL(40));

  // The fallback route: note the completion, wait, and clear whatever the
  // completing trades parked on the curve (version 3's CurveFeesNotSwept).
  const n = await mustSend(conn, "note_completion", [await noteIx(mint)], [cranker]);
  const at = Number(eventOf(n.logs, "completionnoted").data.at);
  await expectFail(conn, "latch before the waiting period", [await latchIx(mint, Q_SOL)], [cranker], /LatchTooEarly/);
  await waitUntilChainTime(conn, at + 5);
  if ((await curveFeeWaiting(mint)) > 0n) {
    await expectFail(conn, "latch while a creator fee is parked on the curve", [await latchIx(mint, Q_SOL)], [cranker], /CurveFeesNotSwept/);
    await mustSend(
      conn,
      "pump.fun's own sweep and collect, by a stranger",
      [
        await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint, creator: inbox, quoteMint: Q_SOL.mint } as any),
        ...(await new OnlinePumpSdk(conn).collectCoinCreatorFeeInstructions(inbox, cranker.publicKey)),
      ],
      [cranker],
      800_000,
    );
    assert.equal(await curveFeeWaiting(mint), 0n);
  }
  const l = await mustSend(conn, "latch_graduation (fallback)", [await latchIx(mint, Q_SOL)], [cranker], 800_000);
  assert.equal(eventOf(l.logs, "graduated").data.via, 1, "latched by the fallback");
  const dvs = eventOf(l.logs, "devvestingstarted");
  assert.ok(dvs, "the fallback latch starts the dev clock too");
  const start = Number((await fetchVault(mint)).graduatedAt);
  assert.equal(Number(dvs.data.startTs), start);
  await expectFail(conn, "release during the cliff", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker], /NothingVested/);
  await waitUntilChainTime(conn, start + CLIFF + VEST + 1);
  const r = await mustSend(conn, "release after the schedule", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker]);
  assert.equal(big(eventOf(r.logs, "devtokensreleased").data.amount), portion);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), 0n);
  await assertSolvent(mint, Q_SOL);
});

test("F6.6 case 6: mode 1 with a dev-lock milestone table (USDC): only the creator portion vests", async () => {
  const Q = Q_USDC;
  const creator = Keypair.generate();
  const CLIFF = 6;
  const VEST = 10;
  // A dev-token milestone must sit above 1.5 x the graduation reading, which
  // is why tests/usdc.test.ts uses 90,000 USDC; a minimum eligible balance is
  // mandatory as soon as a milestone shares dev tokens out.
  const { mint } = await launch({
    quote: Q,
    devVestStart: 1,
    devBuy: USD(200),
    devCliffSecs: CLIFF,
    devVestingSecs: VEST,
    rules: { splits: PAIR, creatorWallet: creator.publicKey, team: [{ wallet: creator.publicKey, bps: 10_000 }], minEligibleBalance: 10_000_000_000n },
    milestones: [{ threshold: USD(90_000), devReleaseBps: 2_500 }],
  });
  await mustSend(conn, "the creator's coin account", [createAta(cranker.publicKey, mint, creator.publicKey)], [cranker]);
  let v = await fetchVault(mint);
  assert.equal(v.devHasShares, true);
  assert.equal(v.devVestStart, 1);
  const locked = big(v.devLockedTokens);
  const alloc = big(v.devHolderAllocTokens);
  const portion = locked - alloc;
  assert.equal(alloc, (locked * 2_500n) / 10_000n, "25 percent is carved out for holders at the dev buy");
  assert.ok(portion > 0n);

  await completeCurve(mint, Q, USD(20_000));
  const lat = await mustSend(conn, "the latching collect (USDC)", [await collectIx(mint, Q)], [cranker], 800_000);
  assert.ok(eventOf(lat.logs, "graduated"));
  const dvs = eventOf(lat.logs, "devvestingstarted");
  assert.ok(dvs, "DevVestingStarted");
  const start = Number((await fetchVault(mint)).graduatedAt);

  await expectFail(conn, "release during the cliff", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker], /NothingVested/);
  await waitUntilChainTime(conn, start + CLIFF + VEST + 1);
  const r = await mustSend(conn, "release the whole creator portion", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker]);
  assert.equal(big(eventOf(r.logs, "devtokensreleased").data.amount), portion, "exactly the creator portion, never the holders' share");
  v = await fetchVault(mint);
  assert.equal(big(v.devReleasedTokens), portion);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), alloc, "the holder allocation is still in the lock");
  await expectFail(conn, "release again", [await releaseDevTokensIx(mint, creator.publicKey)], [cranker], /NothingVested/);

  // The holder allocation can only leave through a dev epoch, and an epoch
  // needs a fired milestone first. (The fired tranche itself is driven by
  // tests/stall.test.ts, which builds the graduated milestone fixture.)
  const vault = vaultPda(mint);
  const tree = buildTree(devEpochPda(vault, 0), [{ index: 0, holder: cranker.publicKey, amount: alloc }]);
  await expectFail(
    conn,
    "post_dev_epoch for a milestone that has not fired",
    [
      await m
        .postDevEpoch(tree.root, bn(alloc), 1, bn(alloc / 10_000n + 1n), bn(8), [...Buffer.alloc(32, 6)], 0)
        .accountsPartial({
          rewardsAuthority: rewardsAuthority.publicKey,
          platform: platformPda(),
          vault,
          milestones: milestonesPda(mint),
          epoch: devEpochPda(vault, 0),
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    ],
    [rewardsAuthority],
    /InvalidEpochParams|DevEpochAboveTranche/,
  );
  assert.deepEqual(((await fetchMs(mint)).devPending as any[]).map(big), [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], "no tranche is distributable yet");
  assert.equal(await tokenBalance(conn, devLockPda(mint)), alloc);
  await assertSolvent(mint, Q);
});
