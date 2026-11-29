// F6 (USDC pair) end to end through the vault, with F1 (two splits and the
// graduation latch), F3 (team paid in USDC) and F5 (dev-token milestones after
// graduation). One coin is taken through its whole life. Local validator only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import {
  INBOX_RESERVE, USDC, airdrop, bal, bondingCurveOf, buildTree, chainTime, devEpochPda, devLockPda, epochPda, expectFail, inboxPda, milestonesPda, mustSend, platformPda, simulate, sleep, tokenBalance,
  vaultPda, waitUntilChainTime, type RewardLeaf,
} from "./helpers";
import {
  CLAIM_DELAY, CONFIRM_SECS, Q_SOL, Q_USDC, USD, ZERO32, accounted, activateIx, ammBuybackIx, assertSolvent, ata, big, bn, buybackIx, collectAmmIx, collectIx, completeCurve, conn, cranker, createAta,
  createV2Ix, curveOf, curvePlan, devBuyIx, eventOf, fetchMs, fetchVault, fireIx, guardian, initVaultIx, latchIx, launch, launcher, m, migrate, mintQuote, noteIx, observe, observeFor, payPlatformIx,
  payTeamIx, poolPlan, poolState, revealOnePeriod, rewardsAuthority, setKindsIx, setupPlatform, split, syncIx, trader, traderBuyCurve, traderBuyPool, traderSellCurveIx, treasuryKp, vaultHeld, admin,
} from "./v2-helpers";

before(setupPlatform);
const Q = Q_USDC;
const teamA = Keypair.generate();
const teamB = Keypair.generate();
const creatorWallet = Keypair.generate();
const holders = [Keypair.generate(), Keypair.generate()];
const BONDING = split(3000, 3000, 2000, 2000);
const GRADUATED = split(1000, 2000, 6000, 1000);
const MIN_BAL = 10_000_000_000n; // 10,000 coins
const T_RESERVE = USD(9_000); // above 2 x seed (8,584 USDC)
const T_DEV1 = USD(90_000); // above 1.5 x the graduation market cap (about 88,175 USDC)
const T_DEV2 = USD(95_000);
const DEV_BUY = USD(200);
const DEV_VESTING = 60;
let mint: PublicKey;
let L = 0n; // dev tokens locked
let alloc = 0n; // per dev milestone

const opts = async (over: any = {}) => ({
  quote: Q,
  rules: {
    creatorWallet: creatorWallet.publicKey,
    splits: [BONDING, GRADUATED] as any,
    team: [{ wallet: teamA.publicKey, bps: 7000 }, { wallet: teamB.publicKey, bps: 3000 }],
    buybackMaxSpend: USD(50),
    minEligibleBalance: MIN_BAL,
    reserveDeadlineTs: (await chainTime(conn)) + 5000,
    lock: true,
  },
  devBuy: DEV_BUY,
  devVestingSecs: DEV_VESTING,
  milestones: [{ threshold: T_RESERVE, reserveReleaseBps: 5000 }, { threshold: T_DEV1, devReleaseBps: 2500, reserveReleaseBps: 2000 }, { threshold: T_DEV2, devReleaseBps: 2500 }],
  ...over,
});
const expected = (fresh: bigint, feeBps: number, s: typeof BONDING) => {
  const platform = (fresh * BigInt(feeBps)) / 10_000n;
  const rest = fresh - platform;
  const part = (b: number) => (rest * BigInt(b)) / 10_000n;
  const c = part(s.creatorBps);
  return { platform, buyback: part(s.buybackBps), holders: part(s.holdersBps), teamA: (c * 7000n) / 10_000n, teamB: (c * 3000n) / 10_000n, reserve: part(s.reserveBps) };
};

test("USDC launch: quote kind gate, binding only through the first-trade dev buy, dev floors, max_tokens_out", async () => {
  await mustSend(conn, "fund holders", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: holders[0].publicKey, lamports: 1e9 }), SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: holders[1].publicKey, lamports: 1e9 })], [trader]);
  await mintQuote(Q, launcher.publicKey, USD(2_000));
  // the platform can switch the kind off for NEW vaults
  const kp0 = Keypair.generate();
  await mustSend(conn, "USDC off", [await setKindsIx(0b0001)], [admin]);
  await expectFail(conn, "init_vault with USDC switched off", [await initVaultIx(kp0.publicKey, await opts())], [launcher, kp0], /QuoteKindDisabled/);
  await mustSend(conn, "all kinds on", [await setKindsIx(0b1111)], [admin]);
  await expectFail(conn, "kind 1 with a mint that is not USDC", [await initVaultIx(kp0.publicKey, await opts({ quote: { ...Q, mint: (await import("./v2-helpers")).DOGE } }))], [launcher, kp0], /UnsupportedQuoteMint/);

  // (a) a dev-token milestone under 1.5 x the graduation market cap cannot bind
  {
    const kp = Keypair.generate();
    const o = await opts({ milestones: [{ threshold: T_RESERVE, reserveReleaseBps: 5000 }, { threshold: USD(88_000), devReleaseBps: 2500 }] });
    await mustSend(conn, "init", [await initVaultIx(kp.publicKey, o)], [launcher, kp]);
    await mustSend(conn, "create_v2", [await createV2Ix(kp.publicKey, launcher.publicKey, Q)], [launcher, kp], 800_000);
    const seed = (await curveOf(kp.publicKey)).seed;
    await expectFail(conn, "dev milestone at 88,000 USDC", [await devBuyIx(kp.publicKey, Q, 1n, 0n, seed, seed, launcher.publicKey, true)], [launcher], /DevMilestoneBelowGraduation/);
  }
  // (b) somebody else buys first: the vault can never bind; closing returns the USDC deposit
  {
    const kp = Keypair.generate();
    const o = await opts();
    const u0 = await tokenBalance(conn, ata(USDC, launcher.publicKey, Q.program));
    await mustSend(conn, "init", [await initVaultIx(kp.publicKey, o)], [launcher, kp]);
    assert.equal(u0 - (await tokenBalance(conn, ata(USDC, launcher.publicKey, Q.program))), DEV_BUY, "deposit taken in USDC");
    assert.equal(await bal(conn, inboxPda(kp.publicKey)), INBOX_RESERVE, "inbox holds its rent reserve only: no rent prepayment on a USDC coin");
    await mustSend(conn, "create_v2", [await createV2Ix(kp.publicKey, launcher.publicKey, Q)], [launcher, kp], 800_000);
    const seed = (await curveOf(kp.publicKey)).seed;
    await expectFail(conn, "activate on a vault with dev shares", [await activateIx(kp.publicKey, Q, seed, seed)], [cranker], /DevBuyRequired/);
    await traderBuyCurve(kp.publicKey, Q, USD(10)); // a sniper is first
    await expectFail(conn, "dev_buy after another wallet bought", [await devBuyIx(kp.publicKey, Q, 1n, 0n, seed, seed, launcher.publicKey, true)], [launcher], /DevBuyNotFirst/);
    const close = await m
      .closeUnboundVault()
      .accountsPartial({
        authority: launcher.publicKey, vault: vaultPda(kp.publicKey), inbox: inboxPda(kp.publicKey), mint: kp.publicKey, bondingCurve: bondingCurveOf(kp.publicKey), quoteMint: USDC, quoteBondingCurve: null,
        milestones: milestonesPda(kp.publicKey), inboxQuoteAccount: ata(USDC, inboxPda(kp.publicKey), Q.program), authorityQuoteAccount: ata(USDC, launcher.publicKey, Q.program), quoteTokenProgram: Q.program,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    const cl = await mustSend(conn, "close_unbound_vault", [close], [launcher]);
    assert.equal(big(eventOf(cl.logs, "vaultclosed").data.refundedQuoteTokens), DEV_BUY);
    assert.equal(await tokenBalance(conn, ata(USDC, launcher.publicKey, Q.program)), u0, "the whole USDC deposit came back");
    assert.equal(await conn.getAccountInfo(ata(USDC, inboxPda(kp.publicKey), Q.program)), null, "inbox quote account closed");
  }

  // (c) the real coin
  const kp = Keypair.generate();
  mint = kp.publicKey;
  const inbox = inboxPda(mint);
  await mustSend(conn, "init_vault (USDC)", [await initVaultIx(mint, await opts())], [launcher, kp]);
  assert.equal(await tokenBalance(conn, ata(USDC, inbox, Q.program)), DEV_BUY);
  await mustSend(conn, "create_v2 (USDC)", [await createV2Ix(mint, launcher.publicKey, Q)], [launcher, kp], 800_000);
  const seed = (await curveOf(mint)).seed;
  assert.equal(seed, USD(4292));
  const cancel = await m
    .cancelDevBuy()
    .accountsPartial({ authority: launcher.publicKey, vault: vaultPda(mint), inbox, systemProgram: SystemProgram.programId, inboxQuoteAccount: ata(USDC, inbox, Q.program), authorityQuoteAccount: ata(USDC, launcher.publicKey, Q.program), quoteMint: USDC, quoteTokenProgram: Q.program })
    .instruction();
  await expectFail(conn, "cancel_dev_buy on a vault with dev shares", [cancel], [launcher], /DevBuyRequired/);
  await expectFail(conn, "seed outside the range the launcher signed", [await devBuyIx(mint, Q, 1n, 0n, seed + 1n, seed + 2n, launcher.publicKey, true)], [launcher], /SeedOutOfRange/);
  await expectFail(conn, "max_tokens_out of 1 token", [await devBuyIx(mint, Q, 1n, 1n, seed, seed, launcher.publicKey, true)], [launcher], /DevBuyAboveMax/);
  const lam0 = await bal(conn, inbox);
  const d = await mustSend(conn, "dev_buy (USDC, first trade, binds the vault)", [await devBuyIx(mint, Q, 1n, 0n, seed, seed, launcher.publicKey, true)], [launcher], 800_000);
  console.log(`      dev_buy (USDC) compute units: ${d.cu}`);
  const act = eventOf(d.logs, "vaultactivated");
  assert.equal(act.data.quoteKind, 1);
  assert.equal(act.data.quoteDecimals, 6);
  const dev = eventOf(d.logs, "devbuyexecuted");
  const v = await fetchVault(mint);
  L = big(v.devLockedTokens);
  alloc = (L * 2500n) / 10_000n;
  assert.equal(v.active, true);
  assert.equal(big(v.seed), seed);
  console.log(`      USDC seed ${seed}, grad_cap ${v.gradCap} (${Number(big(v.gradCap)) / 1e6} USDC); dev lock ${L} tokens (${Number((L * 10_000n) / 1_000_000_000_000_000n) / 100}% of supply)`);
  assert.ok(big(v.gradCap) > USD(58_000) && big(v.gradCap) < USD(59_500));
  assert.equal(big(v.devHolderAllocTokens), 2n * alloc, "holder allocation fixed at the dev buy");
  assert.equal(big(dev.data.creatorPortionTokens), L - 2n * alloc);
  assert.equal(big(dev.data.quoteSpent), DEV_BUY);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), L);
  assert.equal(await tokenBalance(conn, ata(USDC, inbox, Q.program)), 0n, "deposit spent, buckets empty");
  assert.equal(await bal(conn, inbox), lam0, "the inbox's lamports did not change: pump.fun's rent came out of the launcher's cushion");
  assert.equal(accounted(v), 0n);
});

test("USDC on the curve: fees collected, split with team and reserve, bought back and burned, paid out in USDC; curve sandwich loses", async () => {
  const inbox = inboxPda(mint);
  await traderBuyCurve(mint, Q, USD(3_000));
  const lam0 = await bal(conn, inbox);
  const r = await mustSend(conn, "collect (USDC)", [await collectIx(mint, Q)], [cranker], 800_000);
  console.log(`      collect (USDC, first time) compute units: ${r.cu}`);
  const fresh = await vaultHeld(mint, Q);
  assert.ok(fresh > USD(8), `creator fees arrived in USDC: ${fresh}`);
  assert.equal(await bal(conn, inbox), lam0, "no lamports moved on the inbox");
  let v = await fetchVault(mint);
  const exp = expected(fresh, v.platformFeeBps, BONDING);
  const ev = eventOf(r.logs, "feescollected");
  assert.equal(ev.data.phase, 0);
  assert.equal(ev.data.quoteMint.toBase58(), USDC.toBase58());
  assert.equal(big(v.platformAmount), exp.platform);
  assert.equal(big(v.buybackAmount), exp.buyback);
  assert.equal(big(v.rewardsAmount), exp.holders);
  assert.equal(big(v.teamOwed[0]), exp.teamA);
  assert.equal(big(v.teamOwed[1]), exp.teamB);
  assert.equal(big(v.reserveAmount), exp.reserve);
  assert.ok(fresh - accounted(v) < 8n, "only rounding dust is unbooked");
  await assertSolvent(mint, Q);

  // ---- buyback on the curve, spending USDC ----
  const plan = await curvePlan(mint, Q);
  console.log(`      USDC curve: fees lp ${plan.fees.lp} protocol ${plan.fees.protocol} creator ${plan.fees.creator} bps, impact cap ${Number(plan.capCenti) / 100} bps = ${plan.impactCap} units, allowed ${plan.allowed}`);
  assert.equal(plan.capCenti, 5000n, "creator share 20% on the curve: min(50, (95 + 30 x 0.8) / 2) = 50 bps");
  await expectFail(conn, "min_tokens_out below the fee-aware floor", [await buybackIx(mint, Q, plan.allowed, plan.floor(plan.allowed) - 1n)], [cranker], /SlippageTooLoose/);
  await expectFail(conn, "spend above the impact cap", [await buybackIx(mint, Q, plan.impactCap + 1n, plan.floor(plan.impactCap + 1n))], [cranker], /SpendAboveImpactCap|SpendAboveBucket|SpendAboveMax/);
  await expectFail(conn, "dust buyback", [await buybackIx(mint, Q, 1000n, plan.floor(1000n) || 1n)], [cranker], /SpendBelowMinimum/);

  // ADVERSARIAL: buy -> buyback -> sell in one transaction, in USDC
  const attacker = Keypair.generate();
  await airdrop(conn, attacker.publicKey, 10);
  await mintQuote(Q, attacker.publicKey, USD(5_000));
  await mustSend(conn, "attacker accounts", [createAta(attacker.publicKey, mint, attacker.publicKey)], [attacker]);
  for (const size of [USD(100), USD(1_000)]) {
    const buy = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: attacker.publicKey, mint, spendableQuoteIn: bn(size), minTokensOut: new BN(1), quoteMint: USDC, quoteTokenProgram: Q.program } as any);
    const sim = await simulate(conn, [buy], attacker.publicKey, [ata(mint, attacker.publicKey)]);
    assert.equal(sim.err, null);
    const got = sim.accounts[0]!.data.readBigUInt64LE(64) - (await tokenBalance(conn, ata(mint, attacker.publicKey)));
    // the vault's plan AFTER the attacker's buy moved the price: take it from a simulation of buy + nothing, i.e. recompute on the shifted curve
    const c = await curveOf(mint);
    const net = size - (size * (plan.fees.total)) / (10_000n + plan.fees.total);
    const shifted = { virtualToken: c.virtualToken - got, virtualQuote: c.virtualQuote + net };
    const vNow = await fetchVault(mint);
    const cap = (shifted.virtualQuote * plan.capCenti) / 1_000_000n;
    const spend = [big(vNow.buybackAmount), USD(50), cap].reduce((a, b) => (b < a ? b : a));
    const floor = ((shifted.virtualToken * spend) / (shifted.virtualQuote + spend)) * (10_000n - plan.feeForFloor - BigInt(vNow.buybackMaxSlippageBps)) / 10_000n;
    const u0 = await tokenBalance(conn, ata(USDC, attacker.publicKey, Q.program));
    const tx = [buy, await buybackIx(mint, Q, (spend * 95n) / 100n, (floor * 90n) / 100n > 0n ? floor : 1n, attacker.publicKey), await traderSellCurveIx(mint, Q, got, attacker)];
    const s = await simulate(conn, tx, attacker.publicKey, [ata(USDC, attacker.publicKey, Q.program)]);
    if (s.err) {
      // the vault's own bounds refused the crank inside the sandwich: nothing to profit from
      console.log(`      USDC curve sandwich, attacker size ${Number(size) / 1e6} USDC: the buyback was refused inside the sandwich (${(s.logs.find((l) => /Error Code/.test(l)) ?? "").replace(/.*Error Code: /, "").slice(0, 60)})`);
      continue;
    }
    const pnl = s.accounts[0]!.data.readBigUInt64LE(64) - u0;
    console.log(`      USDC curve sandwich, attacker size ${Number(size) / 1e6} USDC: attacker P&L ${Number(pnl) / 1e6} USDC`);
    assert.ok(pnl < 0n, "sandwiching the vault's buyback loses money");
  }

  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const held0 = await vaultHeld(mint, Q);
  const cr0 = await bal(conn, cranker.publicKey);
  const lamB = await bal(conn, inbox);
  const p2 = await curvePlan(mint, Q);
  const bb = await mustSend(conn, "buyback_and_burn (USDC)", [await buybackIx(mint, Q, p2.allowed, p2.floor(p2.allowed))], [cranker], 800_000);
  console.log(`      buyback_and_burn (USDC) compute units: ${bb.cu}`);
  const be = eventOf(bb.logs, "buybackburned");
  assert.equal(big(be.data.quoteSpent), p2.allowed);
  assert.equal(held0 - (await vaultHeld(mint, Q)), p2.allowed, "the inbox quote account fell by exactly the spend");
  assert.equal(supply0 - BigInt((await conn.getTokenSupply(mint)).value.amount), big(be.data.tokensBurned), "bought tokens burned");
  assert.equal(await bal(conn, inbox), lamB, "inbox lamports unchanged: rent came out of the cranker's cushion");
  assert.ok(cr0 - (await bal(conn, cranker.publicKey)) < 3_000_000n, "the cranker paid the fee and at most the volume accumulator rent");
  v = await fetchVault(mint);
  assert.equal(big(v.buybackAmount), exp.buyback - p2.allowed);
  await assertSolvent(mint, Q);

  // ---- team: paid in USDC into the member's own token account ----
  const owedA = big(v.teamOwed[0]);
  await expectFail(conn, "team payout without a token account, create_if_missing = false", [await payTeamIx(mint, Q, 0, teamA.publicKey, false)], [cranker], /RecipientAccountMissing/);
  assert.equal(big((await fetchVault(mint)).teamOwed[0]), owedA, "still owed");
  await expectFail(conn, "team payout to someone else's token account", [await payTeamIx(mint, Q, 0, teamB.publicKey, true)], [cranker], /WrongRecipient/);
  await airdrop(conn, teamA.publicKey, 1);
  await mustSend(conn, "the member creates their USDC account", [createAta(teamA.publicKey, USDC, teamA.publicKey, Q.program)], [teamA]);
  const k0 = await bal(conn, cranker.publicKey);
  await mustSend(conn, "pay_team_member(0), create_if_missing = false", [await payTeamIx(mint, Q, 0, teamA.publicKey, false)], [cranker]);
  assert.equal(await tokenBalance(conn, ata(USDC, teamA.publicKey, Q.program)), owedA);
  assert.ok(k0 - (await bal(conn, cranker.publicKey)) <= 10_000n, "the payer paid the network fee only, no rent");
  // create_if_missing = true: the payer chooses to pay the rent
  const k1 = await bal(conn, cranker.publicKey);
  await mustSend(conn, "pay_team_member(1), create_if_missing = true", [await payTeamIx(mint, Q, 1, teamB.publicKey, true)], [cranker]);
  assert.equal(await tokenBalance(conn, ata(USDC, teamB.publicKey, Q.program)), exp.teamB);
  assert.ok(k1 - (await bal(conn, cranker.publicKey)) > 2_000_000n, "rent paid by the payer who asked for it");

  // ---- platform fee in USDC: the treasury's account must exist ----
  await expectFail(conn, "pay_platform before the treasury has a USDC account", [await payPlatformIx(mint, Q)], [cranker], /RecipientAccountMissing/);
  await mustSend(conn, "treasury USDC account", [createAta(cranker.publicKey, USDC, treasuryKp.publicKey, Q.program)], [cranker]);
  const t0 = await tokenBalance(conn, ata(USDC, treasuryKp.publicKey, Q.program));
  await mustSend(conn, "pay_platform (USDC)", [await payPlatformIx(mint, Q)], [cranker]);
  assert.equal((await tokenBalance(conn, ata(USDC, treasuryKp.publicKey, Q.program))) - t0, exp.platform);

  // ---- holder rewards in USDC ----
  const vault = vaultPda(mint);
  v = await fetchVault(mint);
  const epoch = epochPda(vault, 0);
  const leaves: RewardLeaf[] = [{ index: 0, holder: holders[0].publicKey, amount: USD(0.8) }, { index: 1, holder: holders[1].publicKey, amount: USD(0.4) }];
  const tree = buildTree(epoch, leaves);
  const total = USD(1.2);
  const post = (minLeaf: bigint) =>
    m.postRewardsEpoch(tree.root, bn(total), 2, bn(8), [...Buffer.alloc(32, 5)], bn(minLeaf)).accountsPartial({ rewardsAuthority: rewardsAuthority.publicKey, platform: platformPda(), vault, epoch, systemProgram: SystemProgram.programId }).instruction();
  await expectFail(conn, "token epoch with a zero minimum leaf", [await post(0n)], [rewardsAuthority], /InvalidEpochParams/);
  const pr = await mustSend(conn, "post_rewards_epoch (USDC)", [await post(1000n)], [rewardsAuthority]);
  const pe = eventOf(pr.logs, "rewardsepochposted");
  assert.equal(pe.data.asset, 0);
  assert.deepEqual([...pe.data.commitment], [...Buffer.alloc(32, 5)], "the epoch file hash is stored and emitted");
  const claimTok = (l: RewardLeaf, create: boolean, payer = cranker.publicKey) =>
    m
      .claimRewardToken(l.index, bn(l.amount), tree.proof(l.index), create)
      .accountsPartial({ payer, vault, inbox, inboxQuoteAccount: ata(USDC, inbox, Q.program), quoteMint: USDC, epoch, holder: l.holder, holderTokenAccount: ata(USDC, l.holder, Q.program), quoteTokenProgram: Q.program, systemProgram: SystemProgram.programId })
      .instruction();
  await expectFail(conn, "claim during the challenge delay", [await claimTok(leaves[0], true)], [cranker], /ClaimNotOpen/);
  await expectFail(
    conn,
    "the SOL claim instruction on a USDC vault",
    [await m.claimReward(0, bn(USD(0.8)), tree.proof(0)).accountsPartial({ vault, inbox, epoch, holder: holders[0].publicKey, systemProgram: SystemProgram.programId }).instruction()],
    [cranker],
    /QuoteNotSol/,
  );
  await waitUntilChainTime(conn, Number(pe.data.claimStart) + 1);
  await expectFail(conn, "claim without a token account, create_if_missing = false", [await claimTok(leaves[0], false)], [cranker], /RecipientAccountMissing/);
  await mustSend(conn, "holder 0 creates their USDC account", [createAta(holders[0].publicKey, USDC, holders[0].publicKey, Q.program)], [holders[0]]);
  const kc = await bal(conn, cranker.publicKey);
  await mustSend(conn, "claim_reward_token", [await claimTok(leaves[0], false)], [cranker]);
  assert.equal(await tokenBalance(conn, ata(USDC, holders[0].publicKey, Q.program)), USD(0.8));
  assert.ok(kc - (await bal(conn, cranker.publicKey)) <= 10_000n, "no rent paid by whoever submitted the claim");
  await expectFail(conn, "double claim", [await claimTok(leaves[0], false)], [cranker], /AlreadyClaimed/);
  await expectFail(conn, "claim a larger amount", [await claimTok({ ...leaves[1], amount: USD(1.5) }, true)], [cranker], /InvalidProof/);
  await assertSolvent(mint, Q);
});

test("F1 graduation: pool-side instructions refused before the latch, fallback timing, the latching collect books curve fees under the bonding split, pool fees under the graduated split", async () => {
  const inbox = inboxPda(mint);
  // no dev-token release can happen on the curve: the dev thresholds are above anything the curve can read
  assert.ok(T_DEV1 > big((await fetchVault(mint)).gradCap));
  assert.equal(big((await fetchVault(mint)).devDistPendingTokens), 0n);
  await expectFail(conn, "note_completion while the curve is open", [await noteIx(mint)], [cranker], /CompletionNotNoted/);
  await expectFail(conn, "latch_graduation while the curve is open", [await latchIx(mint, Q)], [cranker], /CompletionNotNoted/);
  await completeCurve(mint, Q, USD(3_000));
  // the gap: curve complete, not migrated
  await expectFail(conn, "sync before the latch", [await syncIx(mint, Q)], [cranker], /GraduationNotLatched/);
  const noPool = await observe(mint, Q);
  assert.ok(!noPool.ok && /MarketUnavailable/.test(`${noPool.error}${(noPool.logs ?? []).join()}`), "no market to read between completion and migration");
  await migrate(mint, Q);
  await traderBuyPool(mint, Q, USD(2_000)); // creator fees start accruing on the pool
  // RACE: a cranker tries to get curve-phase fees booked under the graduated split, or to act on the pool, before the latch
  await expectFail(conn, "collect_amm before the latch", [await collectAmmIx(mint, Q)], [cranker], /NotGraduated/);
  const pp0 = await poolPlan(mint, Q);
  await expectFail(conn, "pool buyback before the latch", [await ammBuybackIx(mint, Q, USD(1), 1n)], [cranker], /NotGraduated/);
  await expectFail(conn, "sync before the latch (after migration)", [await syncIx(mint, Q)], [cranker], /GraduationNotLatched/);
  await expectFail(conn, "fallback latch on an attached coin before note_completion", [await latchIx(mint, Q)], [cranker], /CompletionNotNoted/);
  const note = await mustSend(conn, "note_completion", [await noteIx(mint)], [cranker]);
  assert.ok(eventOf(note.logs, "completionnoted"));
  await expectFail(conn, "note twice", [await noteIx(mint)], [cranker], /CompletionNotNoted/);
  await expectFail(conn, "fallback latch before the waiting period", [await latchIx(mint, Q)], [cranker], /LatchTooEarly/);
  let v = await fetchVault(mint);
  assert.equal(v.graduated, false);

  // the latching collect: everything earned on the curve is booked under the BONDING split, whoever cranks
  const stranger = Keypair.generate();
  await airdrop(conn, stranger.publicKey, 2);
  const before = await fetchVault(mint);
  const unbooked0 = (await vaultHeld(mint, Q)) - accounted(before);
  const h0 = await vaultHeld(mint, Q);
  const r = await mustSend(conn, "collect by a stranger (latches)", [await collectIx(mint, Q, stranger.publicKey)], [stranger], 800_000);
  const fresh = (await vaultHeld(mint, Q)) - h0 + unbooked0;
  assert.ok(fresh > USD(30), `curve fees left at completion: ${fresh}`);
  const ev = eventOf(r.logs, "feescollected");
  const g = eventOf(r.logs, "graduated");
  assert.equal(ev.data.phase, 0, "booked under the bonding split");
  assert.equal(ev.data.pumpCalled, true);
  assert.equal(ev.data.curveComplete, true);
  assert.equal(g.data.via, 0);
  v = await fetchVault(mint);
  const exp = expected(fresh, v.platformFeeBps, BONDING);
  assert.equal(big(v.rewardsAmount) - big(before.rewardsAmount), exp.holders);
  assert.equal(big(v.teamOwed[0]) - big(before.teamOwed[0]), exp.teamA);
  assert.equal(big(v.reserveAmount) - big(before.reserveAmount), exp.reserve);
  assert.equal(big(g.data.bookedUnderBondingSplit), big(ev.data.amount));
  assert.equal(v.graduated, true);
  assert.ok(big(v.graduatedAt) > 0n && big(v.graduatedSlot) > 0n);
  await expectFail(conn, "latch_graduation after the latch", [await latchIx(mint, Q)], [cranker], /AlreadyGraduated/);
  await expectFail(conn, "note_completion after the latch", [await noteIx(mint)], [cranker], /AlreadyGraduated/);

  // pool fees: booked under the GRADUATED split
  const b2 = await fetchVault(mint);
  const u2 = (await vaultHeld(mint, Q)) - accounted(b2);
  const h2 = await vaultHeld(mint, Q);
  const lam = await bal(conn, inbox);
  const ca = await mustSend(conn, "collect_amm (USDC)", [await collectAmmIx(mint, Q)], [cranker], 800_000);
  console.log(`      collect_amm (USDC, first time) compute units: ${ca.cu}`);
  const fresh2 = (await vaultHeld(mint, Q)) - h2 + u2;
  assert.ok(fresh2 > USD(15), `pool creator fees arrived in USDC: ${fresh2}`);
  const e2 = eventOf(ca.logs, "feescollected");
  assert.equal(e2.data.phase, 1);
  assert.equal(e2.data.viaAmmCpi, true);
  v = await fetchVault(mint);
  const exp2 = expected(fresh2, v.platformFeeBps, GRADUATED);
  assert.equal(big(v.buybackAmount) - big(b2.buybackAmount), exp2.buyback);
  assert.equal(big(v.rewardsAmount) - big(b2.rewardsAmount), exp2.holders);
  assert.equal(big(v.teamOwed[0]) - big(b2.teamOwed[0]), exp2.teamA);
  assert.equal(big(v.teamOwed[1]) - big(b2.teamOwed[1]), exp2.teamB);
  assert.equal(big(v.reserveAmount) - big(b2.reserveAmount), exp2.reserve);
  assert.equal(await bal(conn, inbox), lam);
  await mustSend(conn, "sync works again after the latch", [await syncIx(mint, Q)], [cranker]);

  // ---- buyback on the pool, in USDC; the impact cap shrinks with the 60% creator share in force ----
  const pp = await poolPlan(mint, Q);
  console.log(`      USDC pool: fees lp ${pp.fees.lp} protocol ${pp.fees.protocol} creator ${pp.fees.creator} bps, creator share 60% -> impact cap ${Number(pp.capCenti) / 100} bps = ${pp.impactCap} units (version 1's formula would give ${Number(pp.fees.protocol + pp.fees.creator) / 2 > 25 ? 25 : Number(pp.fees.protocol + pp.fees.creator) / 2} bps)`);
  assert.equal(pp.capCenti, (pp.fees.protocol * 100n + (pp.fees.creator * 4000n) / 100n) / 2n < 2500n ? (pp.fees.protocol * 100n + (pp.fees.creator * 4000n) / 100n) / 2n : 2500n);
  await expectFail(conn, "one unit above the pool impact cap", [await ammBuybackIx(mint, Q, pp.impactCap + 1n, pp.floor(pp.impactCap + 1n))], [cranker], /SpendAboveImpactCap|SpendAboveBucket|SpendAboveMax/);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const hb = await vaultHeld(mint, Q);
  await waitUntilChainTime(conn, Number((await fetchVault(mint)).lastBuybackTs) + 11);
  const ab = await mustSend(conn, "buyback_and_burn_amm (USDC)", [await ammBuybackIx(mint, Q, pp.allowed, pp.floor(pp.allowed))], [cranker], 800_000);
  console.log(`      buyback_and_burn_amm (USDC) compute units: ${ab.cu}`);
  const be = eventOf(ab.logs, "buybackburned");
  assert.equal(be.data.onAmm, true);
  assert.equal(big(be.data.impactCapCentiBps), pp.capCenti);
  assert.equal(hb - (await vaultHeld(mint, Q)), pp.allowed, "USDC bucket debited by exactly the spend");
  assert.equal(supply0 - BigInt((await conn.getTokenSupply(mint)).value.amount), big(be.data.tokensBurned));
  assert.equal(await bal(conn, inbox), lam, "inbox lamports unchanged by the pool buyback");
  await assertSolvent(mint, Q);
  void pp0;
});

test("F5 dev-token milestones after graduation: arming needs revealed samples, one tranche per window, token epochs with delay, veto, claims and burn at expiry; the creator vests only their portion", async () => {
  const inbox = inboxPda(mint);
  const vault = vaultPda(mint);
  // the reserve milestone (9,000 USDC) is first; the pool reads far above it
  const first = await observe(mint, Q);
  const mo = eventOf(first.logs, "marketobserved");
  const ps = await poolState(mint, Q);
  assert.equal(mo.data.onPool, true);
  assert.equal(big(mo.data.marketCap), ps.reading, "pool reading = effective quote x 1e15 / pool base reserves (fixed supply)");
  assert.equal(big(mo.data.depth), ps.quote, "depth = pool quote account + the signed virtual part");
  assert.ok(eventOf(first.logs, "milestonearmed"));
  await observeFor(mint, Q, (CONFIRM_SECS + 3) * 1000);
  for (let i = 0; i < 5 && !(await fetchMs(mint)).ready; i++) await observe(mint, Q);
  const f0 = await mustSend(conn, "fire milestone 0 (reserve)", [await fireIx(mint)], [cranker]);
  assert.equal(big(eventOf(f0.logs, "milestonefired").data.devTokensReleased), 0n);
  assert.equal((await fetchVault(mint)).reserveCumBps, 5000);

  // lift the pool above BOTH dev thresholds, for real
  for (let i = 0; i < 6 && (await poolState(mint, Q)).reading < T_DEV2 + USD(4_000); i++) await traderBuyPool(mint, Q, USD(1_000));
  assert.ok((await poolState(mint, Q)).reading > T_DEV2);
  // a dev milestone cannot arm before a sampling period has been revealed
  await sleep(2500);
  const noSamples = await observe(mint, Q);
  assert.ok(noSamples.ok && !eventOf(noSamples.logs, "milestonearmed"), "no revealed sampling period: not armed");
  assert.equal((await fetchMs(mint)).windowOpen, false);
  await revealOnePeriod(mint);
  const arm = await observe(mint, Q);
  assert.ok(eventOf(arm.logs, "milestonearmed"), "armed once a period is revealed");
  // early release attempt: nothing is distributable while the window runs
  assert.equal(big((await fetchVault(mint)).devDistPendingTokens), 0n);
  await expectFail(conn, "fire before the window is confirmed", [await fireIx(mint)], [launcher], /MilestoneNotReady/);
  const tree0 = buildTree(devEpochPda(vault, 0), [{ index: 0, holder: holders[0].publicKey, amount: 1n }]);
  const postDev = (root: number[], total: bigint, n: number, minLeaf: bigint, idx: number, id: number, signer = rewardsAuthority) =>
    m
      .postDevEpoch(root, bn(total), n, bn(minLeaf), bn(8), [...Buffer.alloc(32, 6)], idx)
      .accountsPartial({ rewardsAuthority: signer.publicKey, platform: platformPda(), vault, milestones: milestonesPda(mint), epoch: devEpochPda(vault, id), systemProgram: SystemProgram.programId })
      .instruction();
  await expectFail(conn, "dev epoch for a milestone that has not fired", [await postDev(tree0.root, 1n, 1, 1n, 1, 0)], [rewardsAuthority], /InvalidEpochParams/);
  await observeFor(mint, Q, (CONFIRM_SECS + 3) * 1000);
  for (let i = 0; i < 5 && !(await fetchMs(mint)).ready; i++) await observe(mint, Q);
  const f1 = await mustSend(conn, "fire milestone 1 (dev tokens)", [await fireIx(mint)], [cranker]);
  const fe = eventOf(f1.logs, "milestonefired");
  assert.equal(big(fe.data.devTokensReleased), alloc, "exactly this milestone's 25% of the dev lock");
  let v = await fetchVault(mint);
  assert.equal(big(v.devDistPendingTokens), alloc);
  assert.equal(v.reserveCumBps, 7000);
  // one tranche per window: milestone 2 is also above its threshold but needs its own window
  await expectFail(conn, "fire milestone 2 without its own window", [await fireIx(mint)], [cranker], /MilestoneNotReady/);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), L - big(v.devReleasedTokens), "nothing left the lock by firing");

  // ---- the token epoch: half the tranche now, half later ----
  const half = alloc / 2n;
  const e0 = devEpochPda(vault, 0);
  const leaves: RewardLeaf[] = [{ index: 0, holder: holders[0].publicKey, amount: (half * 6n) / 10n }, { index: 1, holder: holders[1].publicKey, amount: half - (half * 6n) / 10n }];
  const tree = buildTree(e0, leaves);
  await expectFail(conn, "dev epoch by a stranger", [await postDev(tree.root, half, 2, half / 10_000n, 1, 0, cranker)], [cranker], /NotRewardsAuthority/);
  await expectFail(conn, "dev epoch above its milestone's tranche", [await postDev(tree.root, alloc + 1n, 2, (alloc + 1n) / 10_000n + 1n, 1, 0)], [rewardsAuthority], /DevEpochAboveTranche/);
  // milestone 0 has fired too, but it released no dev tokens: an epoch cannot carry its index as a label
  await expectFail(conn, "dev epoch naming a fired milestone without a dev share", [await postDev(tree.root, half, 2, half / 10_000n, 0, 0)], [rewardsAuthority], /DevEpochAboveTranche/);
  assert.deepEqual((await fetchMs(mint)).devPending.map(big), [0n, alloc, 0n, 0n, 0n, 0n, 0n, 0n], "the tranche is recorded per milestone");
  await expectFail(conn, "minimum leaf under 1/10,000 of the tranche", [await postDev(tree.root, half, 2, half / 10_000n - 1n, 1, 0)], [rewardsAuthority], /DevLeafBelowMinimum/);
  const pd = await mustSend(conn, "post_dev_epoch", [await postDev(tree.root, half, 2, half / 10_000n, 1, 0)], [rewardsAuthority]);
  const de = eventOf(pd.logs, "devepochposted");
  assert.equal(de.data.milestoneIndex, 1);
  v = await fetchVault(mint);
  assert.equal(big(v.devDistPendingTokens), alloc - half);
  assert.equal(big(v.devDistReservedTokens), half);
  assert.equal(big((await fetchMs(mint)).devPending[1]), alloc - half, "debited from milestone 1's own tranche");
  await expectFail(conn, "second dev epoch inside the challenge delay", [await postDev(tree.root, 1n, 1, 1n, 1, 1)], [rewardsAuthority], /EpochTooSoon/);
  const claim = (ep: PublicKey, t: ReturnType<typeof buildTree>, l: RewardLeaf, create: boolean, payer = cranker) =>
    m
      .claimDevTokens(l.index, bn(l.amount), t.proof(l.index), create)
      .accountsPartial({ payer: payer.publicKey, vault, inbox, mint, devLockTokenAccount: devLockPda(mint), epoch: ep, holder: l.holder, holderTokenAccount: ata(mint, l.holder), tokenProgram: TOKEN_2022_PROGRAM_ID, systemProgram: SystemProgram.programId })
      .instruction();
  await expectFail(conn, "claim during the challenge delay", [await claim(e0, tree, leaves[0], true)], [cranker], /ClaimNotOpen/);
  await waitUntilChainTime(conn, Number(de.data.claimStart) + 1);
  await expectFail(conn, "claim into a missing token account, create_if_missing = false", [await claim(e0, tree, leaves[0], false)], [cranker], /RecipientAccountMissing/);
  await mustSend(conn, "holder 0 creates their coin account", [createAta(holders[0].publicKey, mint, holders[0].publicKey)], [holders[0]]);
  const k0 = await bal(conn, cranker.publicKey);
  const cl = await mustSend(conn, "claim_dev_tokens", [await claim(e0, tree, leaves[0], false)], [cranker]);
  console.log(`      claim_dev_tokens compute units: ${cl.cu}`);
  assert.equal(await tokenBalance(conn, ata(mint, holders[0].publicKey)), leaves[0].amount);
  assert.ok(k0 - (await bal(conn, cranker.publicKey)) <= 10_000n, "the submitter paid no rent");
  await expectFail(conn, "double claim", [await claim(e0, tree, leaves[0], false)], [cranker], /AlreadyClaimed/);
  await expectFail(conn, "overdraw: a leaf for more than the proof says", [await claim(e0, tree, { ...leaves[1], amount: half }, true)], [cranker], /InvalidProof/);
  await expectFail(
    conn,
    "a dev epoch through the fee-reward expiry instruction",
    [await m.expireRewardsEpoch().accountsPartial({ vault, epoch: e0, payer: rewardsAuthority.publicKey }).instruction()],
    [cranker],
    /ConstraintSeeds|WrongEpochAsset/,
  );

  // ---- guardian veto: a second epoch is cancelled and its tokens return to the pending pool ----
  const e1 = devEpochPda(vault, 1);
  const rest = alloc - half;
  const bad = buildTree(e1, [{ index: 0, holder: launcher.publicKey, amount: rest }]); // a root that pays the launcher everything
  await mustSend(conn, "post a (bad) second dev epoch", [await postDev(bad.root, rest, 1, rest / 10_000n, 1, 1)], [rewardsAuthority]);
  assert.equal(big((await fetchVault(mint)).devDistPendingTokens), 0n);
  const cancel = (signer: Keypair, ep = e1) =>
    m.cancelDevEpoch().accountsPartial({ guardian: signer.publicKey, platform: platformPda(), vault, milestones: milestonesPda(mint), epoch: ep, payer: rewardsAuthority.publicKey }).instruction();
  await expectFail(conn, "cancel by the rewards authority", [await cancel(rewardsAuthority)], [rewardsAuthority], /NotGuardian/);
  const cc = await mustSend(conn, "cancel_dev_epoch (guardian)", [await cancel(guardian)], [guardian]);
  assert.equal(big(eventOf(cc.logs, "devepochcancelled").data.returnedToPending), rest);
  v = await fetchVault(mint);
  assert.equal(big(v.devDistPendingTokens), rest, "back in the pending pool, not with the creator");
  assert.equal(big((await fetchMs(mint)).devPending[1]), rest, "returned to the same milestone's tranche");
  assert.equal(await conn.getAccountInfo(e1), null);

  // ---- expiry: unclaimed dev tokens are burned ----
  const expire = () => m.expireDevEpoch().accountsPartial({ vault, inbox, mint, devLockTokenAccount: devLockPda(mint), epoch: e0, payer: rewardsAuthority.publicKey, tokenProgram: TOKEN_2022_PROGRAM_ID }).instruction();
  await expectFail(conn, "expire before the window ends", [await expire()], [cranker], /EpochNotExpired/);
  await waitUntilChainTime(conn, Number(de.data.expiresAt) + 1);
  // once expired the guardian can no longer cancel: the unclaimed tokens must burn, not return to the pool
  await expectFail(conn, "cancel_dev_epoch after expiry", [await cancel(guardian, e0)], [guardian], /EpochExpired/);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const lock0 = await tokenBalance(conn, devLockPda(mint));
  const ex = await mustSend(conn, "expire_dev_epoch", [await expire()], [cranker]);
  assert.equal(big(eventOf(ex.logs, "devepochexpired").data.burned), leaves[1].amount);
  assert.equal(supply0 - BigInt((await conn.getTokenSupply(mint)).value.amount), leaves[1].amount, "unclaimed tokens burned");
  assert.equal(lock0 - (await tokenBalance(conn, devLockPda(mint))), leaves[1].amount);
  v = await fetchVault(mint);
  assert.equal(big(v.devDistBurnedTokens), leaves[1].amount);
  assert.equal(big(v.devDistClaimedTokens), leaves[0].amount);
  assert.equal(big(v.devDistReservedTokens), 0n);

  // ---- the creator vests their portion only; the holders' allocation never reaches them ----
  await waitUntilChainTime(conn, Number(v.devLockStartTs) + DEV_VESTING + 1);
  await mustSend(conn, "creator coin account", [createAta(cranker.publicKey, mint, creatorWallet.publicKey)], [cranker]);
  const rel = () => m.releaseDevTokens().accountsPartial({ vault, inbox, mint, devLockTokenAccount: devLockPda(mint), creatorTokenAccount: ata(mint, creatorWallet.publicKey), tokenProgram: TOKEN_2022_PROGRAM_ID }).instruction();
  await mustSend(conn, "release_dev_tokens after full vesting", [await rel()], [cranker]);
  assert.equal(await tokenBalance(conn, ata(mint, creatorWallet.publicKey)), L - 2n * alloc, "the creator received exactly the creator portion");
  await expectFail(conn, "release again", [await rel()], [cranker], /NothingVested/);
  v = await fetchVault(mint);
  const owed = 2n * alloc - big(v.devDistClaimedTokens) - big(v.devDistBurnedTokens);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), owed, "the lock holds exactly what is still owed to holders: milestone 2's tranche and the pending rest of milestone 1");
  assert.equal(owed, alloc + rest);

  // ---- two tranches pending at once: an epoch is still capped at the tranche of the milestone it names ----
  await revealOnePeriod(mint); // fresh samples for the next dev window
  for (let i = 0; i < 4 && !(await fetchMs(mint)).windowOpen; i++) { await observe(mint, Q); await sleep(700); }
  assert.equal((await fetchMs(mint)).windowOpen, true, "milestone 2's own window");
  await observeFor(mint, Q, (CONFIRM_SECS + 3) * 1000);
  for (let i = 0; i < 5 && !(await fetchMs(mint)).ready; i++) await observe(mint, Q);
  const f2 = await mustSend(conn, "fire milestone 2 (dev tokens)", [await fireIx(mint)], [cranker]);
  assert.equal(big(eventOf(f2.logs, "milestonefired").data.devTokensReleased), alloc);
  v = await fetchVault(mint);
  assert.equal(big(v.devDistPendingTokens), rest + alloc, "milestone 1's rest and milestone 2's whole tranche are pending together");
  assert.deepEqual((await fetchMs(mint)).devPending.map(big), [0n, rest, alloc, 0n, 0n, 0n, 0n, 0n]);
  const id = Number(v.nextDevEpoch);
  const both = rest + alloc;
  const any = buildTree(devEpochPda(vault, id), [{ index: 0, holder: holders[0].publicKey, amount: both }]);
  // ADVERSARIAL (review finding): one root, one delay and one veto for everything that is pending
  await expectFail(conn, "one epoch for both pending tranches, labelled milestone 2", [await postDev(any.root, both, 1, both / 10_000n + 1n, 2, id)], [rewardsAuthority], /DevEpochAboveTranche/);
  await expectFail(conn, "one epoch for both pending tranches, labelled milestone 1", [await postDev(any.root, both, 1, both / 10_000n + 1n, 1, id)], [rewardsAuthority], /DevEpochAboveTranche/);
  await expectFail(conn, "milestone 1's rest plus one token", [await postDev(any.root, rest + 1n, 1, (rest + 1n) / 10_000n + 1n, 1, id)], [rewardsAuthority], /DevEpochAboveTranche/);
  const p2 = await mustSend(conn, "post_dev_epoch for milestone 2's tranche", [await postDev(any.root, alloc, 1, alloc / 10_000n, 2, id)], [rewardsAuthority]);
  assert.equal(eventOf(p2.logs, "devepochposted").data.milestoneIndex, 2);
  assert.equal(big((await fetchVault(mint)).devDistPendingTokens), rest);
  assert.deepEqual((await fetchMs(mint)).devPending.map(big), [0n, rest, 0n, 0n, 0n, 0n, 0n, 0n]);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), owed, "posting moves nothing out of the lock");
  await assertSolvent(mint, Q);
  void Q_SOL; void CLAIM_DELAY; void inbox;
});
