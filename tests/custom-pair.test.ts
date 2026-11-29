// F7 custom pairs through the vault: a quote-control mint (kind 2) taken from
// launch to the pool, and another pump.fun coin as quote (kind 3) on the
// curve. Every bucket is kept and paid in the quote token. Local validator only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { OnlinePumpSdk } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import { INBOX_RESERVE, USDC, bal, bondingCurveOf, expectFail, inboxPda, mustSend, platformPda, send, sendV0WithLookupTable, tokenBalance, vaultPda, waitUntilChainTime } from "./helpers";
import {
  Q_DOGE, Q_SOL, SOL, accounted, activateIx, ammBuybackIx, checkBindingIx, poolBuyIxs, poolOf, ammGlobalConfig, assertSolvent, ata, big, bn, buybackIx, collectAmmIx, collectIx, completeCurve, conn, cranker, createAta, createV2Ix, curveOf,
  curvePlan, eventOf, fetchVault, getPumpAmmProgram, initVaultIx, launch, launcher, m, migrate, mintQuote, poolPlan, poolState, pumpAdmin, setupPlatform, split, syncIx, trader, traderBuyCurve, traderBuyPool,
  treasuryKp, vaultHeld, type Quote,
} from "./v2-helpers";

before(setupPlatform);
const PREPAY = 12_000_000n;
const S = [split(5000, 3000, 2000), split(5000, 3000, 2000)] as any;
const sweepIx = (mint: PublicKey) =>
  m.sweepInboxLamports().accountsPartial({ platform: platformPda(), vault: vaultPda(mint), inbox: inboxPda(mint), treasury: treasuryKp.publicKey, systemProgram: SystemProgram.programId }).instruction();
const closeIx = (mint: PublicKey, q: Quote) =>
  m
    .closeUnboundVault()
    .accountsPartial({
      authority: launcher.publicKey, vault: vaultPda(mint), inbox: inboxPda(mint), mint, bondingCurve: bondingCurveOf(mint), quoteMint: q.mint, quoteBondingCurve: q.kind === 3 ? bondingCurveOf(q.mint) : null, milestones: null,
      inboxQuoteAccount: ata(q.mint, inboxPda(mint), q.program), authorityQuoteAccount: ata(q.mint, launcher.publicKey, q.program), quoteTokenProgram: q.program, systemProgram: SystemProgram.programId,
    })
    .instruction();

test("quote-control pair: rent prepayment, mandatory seed range, creator rate at launch, fees / buyback / refunds in the quote token, pool with PumpSwap's rate gate off, stray lamports swept", async () => {
  const Q = Q_DOGE;
  await mintQuote(Q, launcher.publicKey, 1n); // the launcher's token account exists
  // pump.fun's own bounds on the creator rate (30..100 bps on the snapshot)
  for (const rate of [29, 101]) {
    const kp = Keypair.generate();
    const r = await send(conn, [await createV2Ix(kp.publicKey, launcher.publicKey, Q, { creatorFeeBps: new BN(rate) })], [launcher, kp], 800_000);
    assert.ok(!r.ok, `pump.fun refuses a creator rate of ${rate} bps`);
  }
  const { mint, seed } = await launch({ quote: Q, rules: { splits: S, buybackMaxSpend: 1n, lock: true }, creatorFeeBps: 100, bind: "none" });
  const inbox = inboxPda(mint);
  let v = await fetchVault(mint);
  assert.equal(big(v.rentPrepaidLamports), PREPAY);
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + PREPAY, "inbox = rent reserve + the launcher's 0.012 SOL prepayment");
  console.log(`      quote-control seed: ${seed} units`);
  // binding: the seed range is mandatory and at most 1.5x wide
  await expectFail(conn, "collect cannot bind a custom pair (no seed range)", [await collectIx(mint, Q)], [cranker], /SeedOutOfRange/);
  await expectFail(conn, "activate without a range", [await activateIx(mint, Q, 0n, 18446744073709551615n)], [cranker, launcher], /SeedOutOfRange/);
  await expectFail(conn, "range wider than 1.5x", [await activateIx(mint, Q, seed / 2n, seed)], [cranker, launcher], /SeedOutOfRange/);
  await expectFail(conn, "seed above the range", [await activateIx(mint, Q, (seed * 80n) / 100n, (seed * 99n) / 100n)], [cranker, launcher], /SeedOutOfRange/);
  await expectFail(conn, "seed below the range", [await activateIx(mint, Q, seed + 1n, seed + 2n)], [cranker, launcher], /SeedOutOfRange/);
  // on a custom pair only the vault authority may bind: the range is the launcher's protection against a seed
  // somebody moved, so a stranger must not be able to choose it (a range that contains the live seed is used here)
  await expectFail(conn, "activate by a stranger, no authority account", [await activateIx(mint, Q, (seed * 95n) / 100n, (seed * 105n) / 100n, null)], [cranker], /NotVaultAuthority/);
  await expectFail(conn, "activate by a stranger signing as authority", [await activateIx(mint, Q, (seed * 95n) / 100n, (seed * 105n) / 100n, cranker.publicKey)], [cranker], /NotVaultAuthority/);
  assert.equal((await fetchVault(mint)).active, false);
  const act = await mustSend(conn, "activate inside the range (vault authority)", [await activateIx(mint, Q, (seed * 95n) / 100n, (seed * 105n) / 100n)], [cranker, launcher]);
  const ae = eventOf(act.logs, "vaultactivated");
  assert.equal(ae.data.quoteKind, 2);
  assert.equal(ae.data.pumpCreatorFeeBpsAtLaunch, 100, "the rate the launcher chose, recorded as the rate at launch");
  assert.equal(big(ae.data.seed), seed);

  // ---- fees in the quote token; the first collect's rent is refunded from the prepayment ----
  const buy = seed / 5n;
  await traderBuyCurve(mint, Q, buy);
  const k0 = await bal(conn, cranker.publicKey);
  const c = await mustSend(conn, "collect (quote-control)", [await collectIx(mint, Q)], [cranker], 800_000);
  const fresh = await vaultHeld(mint, Q);
  const rate = Number((fresh * 1_000_000n) / buy) / 100;
  console.log(`      creator fee collected: ${fresh} units = ${rate} bps of the trader's spend (pump.fun charged the coin's own 100 bps on the net amount)`);
  assert.ok(rate > 95 && rate <= 100, "the coin's own rate, not the schedule's 30 bps");
  const rf = eventOf(c.logs, "rentrefunded");
  assert.ok(rf, "RentRefunded event");
  const paidByCranker = k0 - (await bal(conn, cranker.publicKey));
  assert.ok(paidByCranker <= 10_000n, `the cranker paid the network fee only (${paidByCranker} lamports); pump.fun's creator-vault account rent was refunded`);
  v = await fetchVault(mint);
  assert.equal(big(v.rentPrepaidLamports), PREPAY - big(rf.data.lamports));
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + big(v.rentPrepaidLamports), "inbox lamports = reserve + what is left of the prepayment");
  assert.ok(fresh - accounted(v) < 8n);

  // ---- buyback on the curve: floors from the seed, fee awareness for the coin's own rate ----
  const plan = await curvePlan(mint, Q);
  assert.equal(plan.feeForFloor, 195n, "floor uses protocol 95 + the higher creator rate (100)");
  assert.equal(plan.capCenti, 5000n, "cap uses the LOWER creator rate (schedule 30): min(50, (95 + 30 x 0.8) / 2)");
  const maxSpend = seed / 3000n;
  assert.ok(plan.allowed <= maxSpend, "per-call maximum is floored at seed / 3000 when the stored setting (1 unit) is lower");
  await expectFail(conn, "above the seed-based per-call maximum", [await buybackIx(mint, Q, maxSpend + 1n, plan.floor(maxSpend + 1n))], [cranker], /SpendAboveMax|SpendAboveBucket/);
  await expectFail(conn, "below the minimum fill", [await buybackIx(mint, Q, plan.allowed / 2n, plan.floor(plan.allowed / 2n))], [cranker], /SpendBelowMinimum/);
  const pre = big((await fetchVault(mint)).rentPrepaidLamports);
  const h0 = await vaultHeld(mint, Q);
  const bb = await mustSend(conn, "buyback_and_burn (quote-control)", [await buybackIx(mint, Q, plan.allowed, plan.floor(plan.allowed))], [cranker], 800_000);
  const be = eventOf(bb.logs, "buybackburned");
  assert.equal(h0 - (await vaultHeld(mint, Q)), plan.allowed);
  assert.ok(big(be.data.tokensBurned) > 0n);
  v = await fetchVault(mint);
  const refunded = pre - big(v.rentPrepaidLamports);
  assert.equal(refunded, big(eventOf(bb.logs, "rentrefunded").data.lamports));
  assert.ok(refunded >= big(be.data.rentPaidByCranker) && refunded <= pre, "the refund covers pump.fun's rent and never exceeds the prepayment");
  console.log(`      first buyback: pump.fun charged ${be.data.rentPaidByCranker} lamports of rent to the buyer; ${refunded} lamports refunded to the cranker; prepayment left ${v.rentPrepaidLamports}`);
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + big(v.rentPrepaidLamports));

  // ---- lamports that reach the inbox of a token-quote vault are not income ----
  const tc0 = big(v.totalCollected);
  await mustSend(conn, "stray SOL + sync", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inbox, lamports: Number(SOL(0.3)) }), await syncIx(mint, Q)], [trader]);
  assert.equal(big((await fetchVault(mint)).totalCollected) - tc0 < 8n, true, "SOL on the inbox books nothing");
  const t0 = await bal(conn, treasuryKp.publicKey);
  const sw = await mustSend(conn, "sweep_inbox_lamports (permissionless)", [await sweepIx(mint)], [cranker]);
  assert.equal(big(eventOf(sw.logs, "inboxlamportsswept").data.lamports), SOL(0.3));
  assert.equal((await bal(conn, treasuryKp.publicKey)) - t0, SOL(0.3), "exactly the stray lamports go to the treasury");
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + big(v.rentPrepaidLamports), "reserve and prepayment untouched");
  await expectFail(conn, "nothing left to sweep", [await sweepIx(mint)], [cranker], /NothingToSweep/);
  const solCoin = await launch();
  await mustSend(conn, "SOL to a SOL coin's inbox", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inboxPda(solCoin.mint), lamports: 1_000_000 })], [trader]);
  await expectFail(conn, "sweep on a SOL coin (its lamports are income)", [await sweepIx(solCoin.mint)], [cranker], /NothingToSweep/);

  // ---- graduation and the pool ----
  await completeCurve(mint, Q, seed * 3n);
  const lc = await mustSend(conn, "collect (latches)", [await collectIx(mint, Q)], [cranker], 800_000);
  assert.ok(eventOf(lc.logs, "graduated"));
  await migrate(mint, Q);
  await traderBuyPool(mint, Q, seed);
  const ps = await poolState(mint, Q);
  assert.equal(ps.creatorFeeBps, 100n, "the pool carries the coin's rate");
  // check_binding also reads the pool when it is passed: an attached pool changes nothing, another account is refused
  await mustSend(conn, "check_binding with the canonical pool (attached)", [await checkBindingIx(mint, poolOf(mint, Q))], [cranker]);
  assert.equal(big((await fetchVault(mint)).detachedAt), 0n);
  await expectFail(conn, "check_binding with an account that is not the canonical pool", [await checkBindingIx(mint, ps.p.poolQuoteTokenAccount)], [cranker], /InvalidPool/);
  const k1 = await bal(conn, cranker.publicKey);
  const hb = await vaultHeld(mint, Q);
  const ca = await mustSend(conn, "collect_amm (quote-control)", [await collectAmmIx(mint, Q)], [cranker], 800_000);
  assert.ok((await vaultHeld(mint, Q)) > hb, "pool creator fees arrived in the quote token");
  assert.equal(eventOf(ca.logs, "feescollected").data.phase, 1);
  assert.ok(k1 - (await bal(conn, cranker.publicKey)) <= 10_000n, "PumpSwap's creator-vault account rent was refunded from the prepayment");
  const pp = await poolPlan(mint, Q);
  console.log(`      pool: schedule lp ${pp.fees.lp} protocol ${pp.fees.protocol} creator ${pp.fees.creator} bps, coin rate ${ps.creatorFeeBps} bps -> impact cap ${Number(pp.capCenti) / 100} bps, floor fee ${pp.feeForFloor} bps`);
  assert.equal(pp.capCenti, (pp.fees.protocol * 100n + (pp.fees.creator * 8000n) / 100n) / 2n, "cap from the schedule's (lower) creator rate: it must hold when pump.fun switches per-coin rates off");
  assert.equal(pp.feeForFloor, pp.fees.lp + pp.fees.protocol + 100n);
  await waitUntilChainTime(conn, Number((await fetchVault(mint)).lastBuybackTs) + 11);
  const ab = await mustSend(conn, "buyback_and_burn_amm (gate on)", [await ammBuybackIx(mint, Q, pp.allowed, pp.floor(pp.allowed))], [cranker], 800_000);
  assert.ok(big(eventOf(ab.logs, "buybackburned").data.tokensBurned) > 0n);
  // PumpSwap's admin switches per-coin rates off: the pool now charges the schedule rate; the vault's bounds still work
  const amm = getPumpAmmProgram(conn);
  const gate = (on: boolean) => amm.methods.updateCreatorFeeConfig(on, new BN(300)).accountsPartial({ admin: pumpAdmin.publicKey, globalConfig: ammGlobalConfig() }).instruction();
  await mustSend(conn, "PumpSwap creator_fee_configurable off", [await gate(false)], [pumpAdmin]);
  try {
    await traderBuyPool(mint, Q, seed);
    await mustSend(conn, "collect_amm (gate off)", [await collectAmmIx(mint, Q)], [cranker], 800_000);
    const pp2 = await poolPlan(mint, Q);
    assert.equal(pp2.capCenti, pp.capCenti, "the impact cap does not depend on the gate");
    await waitUntilChainTime(conn, Number((await fetchVault(mint)).lastBuybackTs) + 11);
    const ab2 = await mustSend(conn, "buyback_and_burn_amm (gate off): the floor is still reachable", [await ammBuybackIx(mint, Q, pp2.allowed, pp2.floor(pp2.allowed))], [cranker], 800_000);
    assert.ok(big(eventOf(ab2.logs, "buybackburned").data.tokensBurned) > 0n);
  } finally {
    await mustSend(conn, "PumpSwap creator_fee_configurable on again", [await gate(true)], [pumpAdmin]);
  }
  v = await fetchVault(mint);
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + big(v.rentPrepaidLamports), "after every crank: inbox lamports = reserve + prepayment left");
  await assertSolvent(mint, Q);
});

test("quotes a vault refuses: an SPL mint with a freeze authority, a quote other than the one declared; closing returns the rent prepayment", async () => {
  // USDC declared as a quote-control mint: it has a freeze authority (accepted only as kind 1)
  const a = await launch({ quote: { kind: 2, mint: USDC, program: Q_DOGE.program }, rules: { splits: S }, bind: "none" });
  await expectFail(conn, "SPL quote with a freeze authority", [await activateIx(a.mint, a.q, a.seed, a.seed)], [cranker, launcher], /UnsupportedQuoteMint/);
  const l0 = await bal(conn, launcher.publicKey);
  await mustSend(conn, "close_unbound_vault returns the prepayment", [await closeIx(a.mint, a.q)], [launcher]);
  assert.ok((await bal(conn, launcher.publicKey)) - l0 >= PREPAY + INBOX_RESERVE, "prepayment and reserve returned");
  // declared quote-control, but the coin was created against SOL
  const kp = Keypair.generate();
  await mintQuote(Q_DOGE, launcher.publicKey, 1n);
  await mustSend(conn, "init_vault (kind 2)", [await initVaultIx(kp.publicKey, { quote: Q_DOGE, rules: { splits: S } })], [launcher, kp]);
  await mustSend(conn, "create_v2 on SOL", [await createV2Ix(kp.publicKey, launcher.publicKey, Q_SOL)], [launcher, kp], 800_000);
  await expectFail(conn, "curve quote differs from the declared quote", [await activateIx(kp.publicKey, Q_DOGE, SOL(29), SOL(31))], [cranker, launcher], /QuoteMintMismatch/);
  await mustSend(conn, "close", [await closeIx(kp.publicKey, Q_DOGE)], [launcher]);
  // a bound custom-pair vault cannot be closed
  const b = await launch({ quote: Q_DOGE, rules: { splits: S }, seedRange: [1n, 1n], bind: "none" });
  await expectFail(conn, "close a bindable vault", [await closeIx(b.mint, Q_DOGE)], [launcher], /VaultBindable/);
});

test("another pump.fun coin as quote (kind 3): binds with the quote coin's curve and a seed range; a launch outside the range reverts as a whole; a bindable vault cannot be closed by leaving the quote curve out; fees and buyback in the quote coin, on the curve and after graduation on the pool", async () => {
  // coin A: an ordinary SOL-paired pump.fun coin, still on its curve
  const A = Keypair.generate();
  await mustSend(conn, "create coin A", [await createV2Ix(A.publicKey, trader.publicKey, Q_SOL, { creator: trader.publicKey })], [trader, A], 800_000);
  await traderBuyCurve(A.publicKey, Q_SOL, SOL(10));
  const QA: Quote = { kind: 3, mint: A.publicKey, program: TOKEN_2022_PROGRAM_ID };
  const sdk = new OnlinePumpSdk(conn);
  const pumpQuote = async () => ((await sdk.fetchPumpQuote(A.publicKey, { global: await sdk.fetchGlobal() } as any)) as any).accounts;
  await mustSend(conn, "launcher's account for A", [createAta(launcher.publicKey, A.publicKey, launcher.publicKey, TOKEN_2022_PROGRAM_ID)], [launcher]);

  // a launch whose seed is outside the quoted range reverts as a whole: no coin is created
  const kp0 = Keypair.generate();
  await mustSend(conn, "init_vault", [await initVaultIx(kp0.publicKey, { quote: QA, rules: { splits: S } })], [launcher, kp0]);
  const atomic = await sendV0WithLookupTable(
    conn,
    [await createV2Ix(kp0.publicKey, launcher.publicKey, QA, { creatorFeeBps: new BN(50), pumpQuote: await pumpQuote() }), await activateIx(kp0.publicKey, QA, 1n, 1n)],
    launcher,
    [launcher, kp0],
    1_000_000,
  );
  assert.ok(!atomic.ok && /SeedOutOfRange|0x17b|custom program error/.test(`${atomic.error}${(atomic.logs ?? []).join()}`), `create_v2 + activate with a stale seed range fails: ${atomic.error}`);
  assert.ok((atomic.logs ?? []).some((l) => /SeedOutOfRange/.test(l)), "it failed on the seed range");
  assert.equal(await conn.getAccountInfo(bondingCurveOf(kp0.publicKey)), null, "the coin was not created");
  await mustSend(conn, "close the unbound vault", [await closeIx(kp0.publicKey, QA)], [launcher]);

  // the real launch
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const inbox = inboxPda(mint);
  await mustSend(conn, "init_vault (kind 3)", [await initVaultIx(mint, { quote: QA, rules: { splits: S, buybackMaxSpend: 1n, lock: true } })], [launcher, kp]);
  const cr = await sendV0WithLookupTable(conn, [await createV2Ix(mint, launcher.publicKey, QA, { creatorFeeBps: new BN(50), pumpQuote: await pumpQuote() })], launcher, [launcher, kp], 1_000_000);
  assert.ok(cr.ok, `create_v2 with a pump.fun coin as quote: ${cr.error} ${(cr.logs ?? []).slice(-6).join(" | ")}`);
  const seed = (await curveOf(mint)).seed;
  console.log(`      kind 3: seed ${seed} units of coin A (computed by pump.fun from A's live reserves)`);
  const lo = (seed * 95n) / 100n;
  const hi = (seed * 105n) / 100n;
  const noCurve = await m
    .activate(bn(lo), bn(hi))
    .accountsPartial({ vault: vaultPda(mint), inbox, mint, bondingCurve: bondingCurveOf(mint), quoteMint: A.publicKey, quoteBondingCurve: null, authority: launcher.publicKey })
    .instruction();
  await expectFail(conn, "kind 3 without the quote coin's bonding curve", [noCurve], [cranker, launcher], /QuoteCurveRequired/);
  // ADVERSARIAL (review finding, reproduced before the fix): the vault has locked rules, the coin is live and
  // bindable. Closing it must fail whether or not the launcher passes the quote coin's curve.
  assert.equal((await fetchVault(mint)).locked, true);
  await expectFail(conn, "close a bindable kind 3 vault", [await closeIx(mint, QA)], [launcher], /VaultBindable/);
  const closeNoCurve = await m
    .closeUnboundVault()
    .accountsPartial({
      authority: launcher.publicKey, vault: vaultPda(mint), inbox, mint, bondingCurve: bondingCurveOf(mint), quoteMint: A.publicKey, quoteBondingCurve: null, milestones: null,
      inboxQuoteAccount: ata(A.publicKey, inbox, QA.program), authorityQuoteAccount: ata(A.publicKey, launcher.publicKey, QA.program), quoteTokenProgram: QA.program, systemProgram: SystemProgram.programId,
    })
    .instruction();
  await expectFail(conn, "close a bindable kind 3 vault, quote coin's curve left out", [closeNoCurve], [launcher], /QuoteCurveRequired/);
  assert.ok(await conn.getAccountInfo(vaultPda(mint)), "the vault is still there");
  await expectFail(conn, "activate (kind 3) by a stranger", [await activateIx(mint, QA, lo, hi, null)], [cranker], /NotVaultAuthority/);
  const act = await mustSend(conn, "activate (kind 3)", [await activateIx(mint, QA, lo, hi)], [cranker, launcher]);
  const ae = eventOf(act.logs, "vaultactivated");
  assert.equal(ae.data.quoteKind, 3);
  assert.equal(ae.data.pumpCreatorFeeBpsAtLaunch, 50);
  assert.equal(ae.data.quoteDecimals, 6);

  // trade with coin A, collect in coin A
  const have = await tokenBalance(conn, ata(A.publicKey, trader.publicKey));
  const spend = have / 4n;
  await traderBuyCurve(mint, QA, spend);
  const k0 = await bal(conn, cranker.publicKey);
  const c = await mustSend(conn, "collect (in coin A)", [await collectIx(mint, QA)], [cranker], 800_000);
  const fresh = await vaultHeld(mint, QA);
  console.log(`      collected ${fresh} units of coin A = ${Number((fresh * 1_000_000n) / spend) / 100} bps of the spend`);
  assert.ok(fresh > 0n);
  assert.equal(eventOf(c.logs, "feescollected").data.quoteMint.toBase58(), A.publicKey.toBase58());
  assert.ok(k0 - (await bal(conn, cranker.publicKey)) <= 10_000n, "rent refunded from the prepayment");
  const plan = await curvePlan(mint, QA);
  assert.equal(plan.feeForFloor, 95n + 50n);
  const h0 = await vaultHeld(mint, QA);
  const bb = await mustSend(conn, "buyback_and_burn (paying coin A)", [await buybackIx(mint, QA, plan.allowed, plan.floor(plan.allowed))], [cranker], 800_000);
  assert.equal(h0 - (await vaultHeld(mint, QA)), plan.allowed);
  assert.ok(big(eventOf(bb.logs, "buybackburned").data.tokensBurned) > 0n);
  let v = await fetchVault(mint);
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + big(v.rentPrepaidLamports));
  await assertSolvent(mint, QA);

  // ---- graduation of a pump.fun-coin pair: latch, migration, pool fees and pool buyback in coin A ----
  await traderBuyCurve(A.publicKey, Q_SOL, SOL(45)); // the trader needs enough of coin A to fill the curve
  for (let i = 0; i < 14 && !(await curveOf(mint)).complete; i++) {
    const left = await tokenBalance(conn, ata(A.publicKey, trader.publicKey));
    await traderBuyCurve(mint, QA, left / 2n > seed ? seed : left / 2n);
  }
  assert.equal((await curveOf(mint)).complete, true, "the curve filled with coin A");
  const lc = await mustSend(conn, "collect (latches, kind 3)", [await collectIx(mint, QA)], [cranker], 800_000);
  assert.ok(eventOf(lc.logs, "graduated"));
  assert.equal(eventOf(lc.logs, "feescollected").data.phase, 0);
  await migrate(mint, QA);
  const ps = await poolState(mint, QA);
  assert.equal(ps.creatorFeeBps, 50n, "the pool carries the coin's rate");
  assert.equal(ps.p.quoteMint.toBase58(), A.publicKey.toBase58());
  await mustSend(conn, "trader pool buy with coin A", await poolBuyIxs(mint, QA, seed / 10n), [trader], 800_000);
  const hb = await vaultHeld(mint, QA);
  const k1 = await bal(conn, cranker.publicKey);
  const ca = await mustSend(conn, "collect_amm (kind 3)", [await collectAmmIx(mint, QA)], [cranker], 800_000);
  assert.equal(eventOf(ca.logs, "feescollected").data.phase, 1);
  assert.ok((await vaultHeld(mint, QA)) > hb, "pool creator fees arrived in coin A");
  assert.ok(k1 - (await bal(conn, cranker.publicKey)) <= 10_000n, "PumpSwap's rents were refunded from the prepayment");
  const pp = await poolPlan(mint, QA);
  assert.ok(pp.allowed > 0n);
  await waitUntilChainTime(conn, Number((await fetchVault(mint)).lastBuybackTs) + 11);
  const h1 = await vaultHeld(mint, QA);
  const ab = await mustSend(conn, "buyback_and_burn_amm (paying coin A)", [await ammBuybackIx(mint, QA, pp.allowed, pp.floor(pp.allowed))], [cranker], 800_000);
  const abe = eventOf(ab.logs, "buybackburned");
  assert.equal(abe.data.onAmm, true);
  assert.ok(big(abe.data.tokensBurned) > 0n);
  assert.equal(h1 - (await vaultHeld(mint, QA)), pp.allowed);
  v = await fetchVault(mint);
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + big(v.rentPrepaidLamports), "inbox lamports = reserve + prepayment left");
  await assertSolvent(mint, QA);
});
