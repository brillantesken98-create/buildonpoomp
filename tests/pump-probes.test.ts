// F4 probes P1 to P4 (design-f4-f8 section 0), kept as tripwires for a change
// on pump.fun's side. F4 ("fees into the pool") is deferred; these tests only
// measure pump.fun as the test bed has it and print what they measured.
//
//   P1  PumpSwap `deposit` on a pool that migrate_v2 made is refused with
//       6064 BoostPoolLiquidityUnsupported (SOL and USDC coin). EXPECTED by the
//       design; the test bed's snapshot does NOT refuse (see P1_OPTIONS below).
//   P2  Quote sent straight into the pool's quote account counts as reserves
//       at once; Pool.virtual_quote_reserves does not move.
//   P3  After such a transfer, trades, pump.fun's fee sweeps, the vault's
//       collect_amm and buyback_and_burn_amm and pump.fun's boost burn all
//       still work, and the sweeps pay exactly the booked fees.
//   P4  SyncNative needs no signer, also on an account owned by a program's PDA.
//
// LOCAL VALIDATOR ONLY (probe-helpers refuses any other RPC). Needs the test
// bed with pump.fun's admin replaced by the local test key (the "v2" group of
// scripts/test-vault.sh). Imports only its own frozen helper copy.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createSyncNativeInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import {
  BUYBACK_INTERVAL_SECS, PUMP_AMM_PROGRAM_ID, Q_SOL, Q_USDC, SOL, USD, WSOL,
  airdrop, amm, ammBuybackIx, ammCreatorVaultAuthority, ammGlobal, ammGlobalConfig, ata, bal, big, bn, boostVaultAuthority, buyQuoteNow, chainTime, collectAmmIx, conn, cranker, createAta,
  creatorVaultPda, eventOf, failureOf, fetchVault, fundQuote, graduatedCoin, inboxPda, mustSend, poolBuyIxs, poolPlan, poolSellIx, poolState, pumpAdmin, send, setupPlatform, sleep, tokenBalance, trader,
} from "./probe-helpers";
import type { Quote, SendResult } from "./probe-helpers";

const QUOTES: Quote[] = [Q_SOL, Q_USDC];
/** What P2 sends into each pool, and what P3 trades with. */
const DONATION: Record<string, bigint> = { SOL: SOL(0.1), USDC: USD(10) };
const TRADE: Record<string, bigint> = { SOL: SOL(2), USDC: USD(400) };
const QUOTE_PROBE: Record<string, bigint> = { SOL: SOL(1), USDC: USD(200) };
const BOOST_POOL_LIQUIDITY_UNSUPPORTED = 6064;

interface Coin {
  q: Quote;
  mint: PublicKey;
  /** The vault's own pool instructions on this pool BEFORE anything was sent into it. */
  baseline: { collectAmm: SendResult; buyback: SendResult | null; buybackNote: string };
  donated: boolean;
}
const coins = new Map<string, Coin>();
const donor = Keypair.generate();
const say = (probe: string, q: Quote | null, text: string) => console.log(`      [${probe}${q ? " " + q.name : ""}] ${text}`);
const short = (r: SendResult) => (r.ok ? "ok" : `FAILED ${JSON.stringify(failureOf(r))} ${(r.error ?? "").slice(0, 160)}`);
const unit = (q: Quote) => (q.kind === 0 ? "lamports" : "USDC base units");

/** One vault buyback on the pool at the most the program allows; waits out the vault's interval first. */
async function vaultPoolBuyback(c: Coin): Promise<{ r: SendResult | null; note: string }> {
  const v = await fetchVault(c.mint);
  const next = Number(big(v.lastBuybackTs)) + BUYBACK_INTERVAL_SECS + 1;
  while ((await chainTime()) < next) await sleep(500);
  const plan = await poolPlan(c.mint, c.q);
  const note = `bucket ${plan.bucket}, impact cap ${plan.impactCap}, spend ${plan.allowed} ${unit(c.q)}`;
  if (plan.allowed <= 0n) return { r: null, note: `${note}: nothing to spend` };
  return { r: await send([await ammBuybackIx(c.mint, c.q, plan.allowed, plan.floor(plan.allowed))], [cranker], 1_000_000), note };
}

before(async () => {
  await setupPlatform();
  await airdrop(donor.publicKey, 10);
  for (const q of QUOTES) {
    const mint = await graduatedCoin(q);
    // a first pool trade, then the vault's two pool instructions as a baseline:
    // a later failure in P3 can then be told apart from one that was there anyway
    await fundQuote(q, trader, TRADE[q.name] * 4n);
    await mustSend("first pool buy", await poolBuyIxs(mint, q, TRADE[q.name]), [trader]);
    const c: Coin = { q, mint, baseline: { collectAmm: { ok: false }, buyback: null, buybackNote: "" }, donated: false };
    c.baseline.collectAmm = await send([await collectAmmIx(mint, q)], [cranker], 800_000);
    const b = await vaultPoolBuyback(c);
    c.baseline.buyback = b.r;
    c.baseline.buybackNote = b.note;
    coins.set(q.name, c);
  }
});

// P1 is the one probe whose expected answer (a refusal) the test bed does not
// give: on the mainnet snapshot PumpSwap ACCEPTS the deposit. The assertion
// stays as the plan wrote it (exactly 6064) and is reported as a node:test
// "todo" so the shared v2 group stays usable: the failure and everything
// measured are printed on every run. PROBE_STRICT=1 makes it a hard failure.
const P1_OPTIONS = process.env.PROBE_STRICT ? {} : { todo: "tripped: PumpSwap accepts `deposit` on these pools on the test bed's snapshot; the F4 decision is the owner's" };

test("P1: PumpSwap refuses `deposit` on the pools migrate_v2 makes, with 6064", P1_OPTIONS, async () => {
  const g = await ammGlobal();
  say("P1", null, `GlobalConfig.disable_flags = ${g.g.disableFlags} (0b${Number(g.g.disableFlags).toString(2).padStart(8, "0")}), GlobalConfig size ${g.size} bytes, boost_enabled = ${g.g.boostEnabled}`);
  const seen: { q: Quote; r: SendResult; f: ReturnType<typeof failureOf> }[] = [];
  for (const q of QUOTES) {
    const { mint } = coins.get(q.name)!;
    const s = await poolState(mint, q);
    const boostVault = ata(q.mint, boostVaultAuthority(s.key), q.program);
    const boostSum = s.virtualQuote + s.protocolFees + s.creatorFees;
    say("P1", q, `pool ${s.key.toBase58()} size ${s.size} bytes (287 expected for the vendored IDL)`);
    say("P1", q, `virtual_quote_reserves ${s.virtualQuote}, quote account ${s.quoteVault}, protocol_fees ${s.protocolFees}, creator_fees ${s.creatorFees}, lp_supply ${s.lpSupply}, boost vault ${await tokenBalance(boostVault)}`);
    say("P1", q, `boosted by pump.fun's rule (virtual + protocol_fees + creator_fees != 0): ${boostSum !== 0n}`);

    // a depositor that lacks nothing: both sides in hand and an LP token account
    const lpMint: PublicKey = s.p.lpMint;
    const lpInfo = await conn.getAccountInfo(lpMint, "confirmed");
    const lpProgram = lpInfo?.owner ?? TOKEN_2022_PROGRAM_ID;
    if (lpInfo) await mustSend("LP token account", [createAta(trader.publicKey, lpMint, trader.publicKey, lpProgram)], [trader]);
    else say("P1", q, "the pool's LP mint account does not exist");
    const userBase = ata(mint, trader.publicKey);
    const userQuote = ata(q.mint, trader.publicKey, q.program);
    const userLp = ata(lpMint, trader.publicKey, lpProgram);
    const haveBase = await tokenBalance(userBase);
    const haveQuote = await tokenBalance(userQuote);
    const lpOut = s.lpSupply >= 10_000n ? s.lpSupply / 10_000n : 1n;
    const needBase = s.lpSupply > 0n ? (s.base * lpOut) / s.lpSupply + 1n : 0n;
    const needQuote = s.lpSupply > 0n ? (s.quote * lpOut) / s.lpSupply + 1n : 0n;
    say("P1", q, `depositor holds ${haveBase} coins and ${haveQuote} ${unit(q)}; ${lpOut} LP tokens would need about ${needBase} and ${needQuote}`);
    assert.ok(haveBase > needBase * 2n && haveQuote > needQuote * 2n, "the depositor holds enough of both sides, so a refusal is not about balances");

    const accounts = {
      pool: s.key,
      globalConfig: ammGlobalConfig(),
      user: trader.publicKey,
      baseMint: mint,
      quoteMint: q.mint,
      lpMint,
      userBaseTokenAccount: userBase,
      userQuoteTokenAccount: userQuote,
      userPoolTokenAccount: userLp,
      poolBaseTokenAccount: s.p.poolBaseTokenAccount,
      poolQuoteTokenAccount: s.p.poolQuoteTokenAccount,
    };
    const r = await send([await amm.methods.deposit(bn(lpOut), bn(haveBase), bn(haveQuote)).accountsPartial(accounts).instruction()], [trader]);
    const f = failureOf(r);
    seen.push({ q, r, f });
    if (!r.ok) {
      say("P1", q, `deposit refused by ${f.failedProgram} with code ${f.code} (${f.name ?? "no name logged"})`);
      if (f.anchorLine) say("P1", q, f.anchorLine.replace(/^Program log: /, ""));
      const after = await poolState(mint, q);
      assert.equal(after.base, s.base);
      assert.equal(after.quoteVault, s.quoteVault);
      continue;
    }
    // the deposit went through: record what it did, then take the same LP tokens out again
    const d = await poolState(mint, q);
    const gotLp = await tokenBalance(userLp);
    say("P1", q, "deposit SUCCEEDED: the deposit path is open on this pool");
    say("P1", q, `deposit took ${haveBase - (await tokenBalance(userBase))} coins and ${haveQuote - (await tokenBalance(userQuote))} ${unit(q)}, minted ${gotLp} LP tokens; lp_supply ${s.lpSupply} -> ${d.lpSupply}`);
    say("P1", q, `pool after the deposit: base ${s.base} -> ${d.base}, quote account ${s.quoteVault} -> ${d.quoteVault}, virtual_quote_reserves ${s.virtualQuote} -> ${d.virtualQuote}`);
    const w = await send([await amm.methods.withdraw(bn(gotLp), bn(1), bn(1)).accountsPartial(accounts).instruction()], [trader]);
    const e = await poolState(mint, q);
    say("P1", q, `withdraw of the same ${gotLp} LP tokens: ${short(w)}; pool base ${d.base} -> ${e.base}, quote account ${d.quoteVault} -> ${e.quoteVault}, virtual_quote_reserves ${d.virtualQuote} -> ${e.virtualQuote}, lp_supply ${e.lpSupply}`);
  }
  for (const { q, r, f } of seen) {
    assert.equal(r.ok, false, `${q.name}: deposit went through. PumpSwap takes deposits on these pools: revisit F4 (design-f4-f8 section F4.8)`);
    assert.equal(f.failedProgram, PUMP_AMM_PROGRAM_ID.toBase58(), `${q.name}: the refusal did not come from PumpSwap:\n${(r.logs ?? []).slice(-12).join("\n")}`);
    assert.equal(f.code, BOOST_POOL_LIQUIDITY_UNSUPPORTED, `${q.name}: refused, but not with 6064 BoostPoolLiquidityUnsupported:\n${(r.logs ?? []).slice(-12).join("\n")}`);
  }
});

test("P2: quote sent straight into the pool's quote account is part of the reserves at once", async () => {
  for (const q of QUOTES) {
    const c = coins.get(q.name)!;
    const { mint } = c;
    const amount = DONATION[q.name];
    const s0 = await poolState(mint, q);
    const out0 = await buyQuoteNow(mint, q, QUOTE_PROBE[q.name]);
    const poolQuote: PublicKey = s0.p.poolQuoteTokenAccount;

    if (q.kind === 0) {
      // lamports first: the token amount must not move until SyncNative runs
      await mustSend("system transfer into the pool's wrapped-SOL account", [SystemProgram.transfer({ fromPubkey: donor.publicKey, toPubkey: poolQuote, lamports: amount })], [donor]);
      const mid = await tokenBalance(poolQuote);
      say("P2", q, `after the plain transfer of ${amount} lamports the token amount moved by ${mid - s0.quoteVault} (SyncNative not yet run)`);
      // SyncNative alone in a transaction whose only signer is an unrelated fee payer
      await mustSend("SyncNative on the pool's wrapped-SOL account", [createSyncNativeInstruction(poolQuote, TOKEN_PROGRAM_ID)], [cranker]);
    } else {
      await fundQuote(q, donor, amount);
      await mustSend(
        "transfer_checked into the pool's USDC account",
        [createTransferCheckedInstruction(ata(q.mint, donor.publicKey, q.program), q.mint, poolQuote, donor.publicKey, amount, q.decimals, [], q.program)],
        [donor],
      );
    }
    c.donated = true;
    const s1 = await poolState(mint, q);
    const out1 = await buyQuoteNow(mint, q, QUOTE_PROBE[q.name]);
    say("P2", q, `sent ${amount} ${unit(q)}: quote account ${s0.quoteVault} -> ${s1.quoteVault} (+${s1.quoteVault - s0.quoteVault}), effective quote reserves ${s0.quote} -> ${s1.quote}`);
    say("P2", q, `virtual_quote_reserves ${s0.virtualQuote} -> ${s1.virtualQuote}; creator_fees ${s0.creatorFees} -> ${s1.creatorFees}; protocol_fees ${s0.protocolFees} -> ${s1.protocolFees}; base ${s0.base} -> ${s1.base}`);
    // same buy, same fees: tokens out scale with base / (quote + net in), so out1 / out0 is about (Q0 + x) / (Q1 + x)
    const x = QUOTE_PROBE[q.name];
    const predicted = (out0 * (s0.quote + x)) / (s1.quote + x);
    const drift = predicted > out1 ? predicted - out1 : out1 - predicted;
    say("P2", q, `buy quote for ${x} ${unit(q)}: ${out0} -> ${out1} coins; constant product on the raised reserves predicts ${predicted} (off by ${drift}, gross of fees)`);

    assert.equal(s1.quoteVault - s0.quoteVault, amount, "the pool's quote account rose by exactly the amount sent");
    assert.equal(s1.quote - s0.quote, amount, "effective quote reserves rose by exactly the amount sent");
    assert.equal(s1.virtualQuote, s0.virtualQuote, "Pool.virtual_quote_reserves unchanged");
    assert.equal(s1.creatorFees, s0.creatorFees, "the transfer is not booked as creator fees");
    assert.equal(s1.protocolFees, s0.protocolFees, "the transfer is not booked as protocol fees");
    assert.equal(s1.base, s0.base);
    assert.ok(out1 < out0, "the same buy now returns fewer coins: the price moved up");
    assert.ok(drift * 1_000n <= out0, `the quote moved as constant product on the raised reserves predicts (within 0.1%): predicted ${predicted}, read ${out1}`);
  }
});

test("P3: after the transfer, trades, pump.fun's sweeps, the vault's pool instructions and the boost burn still work; sweeps pay exactly the booked fees", async () => {
  for (const q of QUOTES) {
    const c = coins.get(q.name)!;
    const { mint } = c;
    assert.ok(c.donated, "P2 must have sent quote into this pool first");
    const inbox = inboxPda(mint);
    say("P3", q, `baseline before the transfer: collect_amm ${short(c.baseline.collectAmm)}; buyback_and_burn_amm ${c.baseline.buyback ? short(c.baseline.buyback) : "not sent"} (${c.baseline.buybackNote})`);
    const sA = await poolState(mint, q);
    const poolQuote: PublicKey = sA.p.poolQuoteTokenAccount;

    // ---- an ordinary wallet trades both ways ----------------------------------
    const base0 = await tokenBalance(ata(mint, trader.publicKey));
    await mustSend("buy_exact_quote_in_v2 after the transfer", await poolBuyIxs(mint, q, TRADE[q.name]), [trader]);
    const bought = (await tokenBalance(ata(mint, trader.publicKey))) - base0;
    assert.ok(bought > 0n);
    const quote0 = await tokenBalance(ata(q.mint, trader.publicKey, q.program));
    await mustSend("sell_v2 after the transfer", [await poolSellIx(mint, q, bought / 2n)], [trader]);
    const soldFor = (await tokenBalance(ata(q.mint, trader.publicKey, q.program))) - quote0;
    assert.ok(soldFor > 0n);
    const sB = await poolState(mint, q);
    say("P3", q, `buy_exact_quote_in_v2 ok (${TRADE[q.name]} -> ${bought} coins); sell_v2 ok (${bought / 2n} coins -> ${soldFor})`);
    say("P3", q, `booked on the pool after both trades: creator_fees ${sA.creatorFees} -> ${sB.creatorFees}, protocol_fees ${sA.protocolFees} -> ${sB.protocolFees}`);
    assert.ok(sB.creatorFees > sA.creatorFees && sB.protocolFees > sA.protocolFees, "both fee buckets grew with the trades");
    assert.ok(sB.creatorFees - sA.creatorFees < DONATION[q.name] && sB.protocolFees - sA.protocolFees < DONATION[q.name], "the buckets grew by trade fees, not by the amount sent in");

    // ---- PumpSwap sweep_creator_fee ---------------------------------------------
    const cvAuth = ammCreatorVaultAuthority(inbox);
    const cvAta = ata(q.mint, cvAuth, q.program);
    const cv0 = await tokenBalance(cvAta);
    await mustSend(
      "PumpSwap sweep_creator_fee",
      [await amm.methods.sweepCreatorFee().accountsPartial({ payer: cranker.publicKey, globalConfig: ammGlobalConfig(), pool: sB.key, quoteMint: q.mint, quoteTokenProgram: q.program, poolQuoteTokenAccount: poolQuote, recipient: cvAuth, recipientTokenAccount: cvAta }).instruction()],
      [cranker],
    );
    const sC = await poolState(mint, q);
    const creatorSwept = (await tokenBalance(cvAta)) - cv0;
    say("P3", q, `sweep_creator_fee paid ${creatorSwept}; Pool.creator_fees was ${sB.creatorFees}, now ${sC.creatorFees}; pool quote account ${sB.quoteVault} -> ${sC.quoteVault}`);
    assert.equal(creatorSwept, sB.creatorFees, "the creator sweep pays exactly Pool.creator_fees");
    assert.equal(sC.creatorFees, 0n);
    assert.equal(sB.quoteVault - sC.quoteVault, sB.creatorFees, "nothing else left the pool's quote account");

    // ---- PumpSwap sweep_protocol_fee --------------------------------------------
    const g = (await ammGlobal()).g;
    const recipients = (g.protocolFeeRecipients as PublicKey[]).filter((k) => !k.equals(PublicKey.default));
    let protocolSwept: bigint | null = null;
    let lastRefusal = "";
    for (const recipient of recipients) {
      const rAta = ata(q.mint, recipient, q.program);
      const r0 = await tokenBalance(rAta);
      const r = await send(
        [await amm.methods.sweepProtocolFee().accountsPartial({ payer: cranker.publicKey, globalConfig: ammGlobalConfig(), pool: sB.key, quoteMint: q.mint, quoteTokenProgram: q.program, poolQuoteTokenAccount: poolQuote, recipient, recipientTokenAccount: rAta }).instruction()],
        [cranker],
      );
      if (r.ok) {
        protocolSwept = (await tokenBalance(rAta)) - r0;
        say("P3", q, `sweep_protocol_fee ok to recipient ${recipient.toBase58()}`);
        break;
      }
      lastRefusal = short(r);
    }
    assert.notEqual(protocolSwept, null, `sweep_protocol_fee failed for every protocol fee recipient; last: ${lastRefusal}`);
    const sD = await poolState(mint, q);
    say("P3", q, `sweep_protocol_fee paid ${protocolSwept}; Pool.protocol_fees was ${sC.protocolFees}, now ${sD.protocolFees}; pool quote account ${sC.quoteVault} -> ${sD.quoteVault}`);
    assert.equal(protocolSwept, sC.protocolFees, "the protocol sweep pays exactly Pool.protocol_fees");
    assert.equal(sD.protocolFees, 0n);
    assert.equal(sC.quoteVault - sD.quoteVault, sC.protocolFees, "nothing else left the pool's quote account");
    // with both buckets swept, what the pool holds is its reserves: the amount sent in is still there
    say("P3", q, `effective quote reserves with both buckets swept: ${sD.quote}`);

    // ---- transfer_creator_fees_to_pump_v2 -----------------------------------------
    const pumpVault = creatorVaultPda(inbox);
    const pumpVaultAta = ata(q.mint, pumpVault, q.program);
    const pv0 = { lamports: await bal(pumpVault), tokens: await tokenBalance(pumpVaultAta) };
    const held0 = await tokenBalance(cvAta);
    await mustSend(
      "transfer_creator_fees_to_pump_v2",
      [await amm.methods.transferCreatorFeesToPumpV2().accountsPartial({ payer: cranker.publicKey, quoteMint: q.mint, tokenProgram: q.program, coinCreator: inbox, coinCreatorVaultAuthority: cvAuth, coinCreatorVaultAta: cvAta, pumpCreatorVault: pumpVault, pumpCreatorVaultAta: pumpVaultAta }).instruction()],
      [cranker],
    );
    const pv1 = { lamports: await bal(pumpVault), tokens: await tokenBalance(pumpVaultAta) };
    const moved = q.kind === 0 ? pv1.lamports - pv0.lamports + (pv1.tokens - pv0.tokens) : pv1.tokens - pv0.tokens;
    say("P3", q, `transfer_creator_fees_to_pump_v2 ok: PumpSwap creator vault held ${held0}; pump.fun creator vault gained ${pv1.lamports - pv0.lamports} lamports and ${pv1.tokens - pv0.tokens} token units`);
    assert.ok(moved >= held0 && held0 >= creatorSwept, "what the creator sweep paid reached pump.fun's creator vault");

    // ---- the vault's collect_amm (does its own sweep of a fresh fee) -----------------
    await mustSend("pool buy before collect_amm", await poolBuyIxs(mint, q, TRADE[q.name]), [trader]);
    const sE = await poolState(mint, q);
    const ca = await send([await collectAmmIx(mint, q)], [cranker], 800_000);
    say("P3", q, `collect_amm ${short(ca)}`);
    assert.ok(ca.ok, `collect_amm failed after the transfer (baseline before it: ${short(c.baseline.collectAmm)}):\n${(ca.logs ?? []).slice(-20).join("\n")}`);
    const ev = eventOf(ca.logs, "feescollected");
    const sF = await poolState(mint, q);
    const expected = held0 + sE.creatorFees;
    const collected = ev ? big(ev.data.amount) : null;
    say("P3", q, `collect_amm booked ${collected} (first sweep ${held0} + fresh pool fee ${sE.creatorFees} = ${expected}); Pool.creator_fees now ${sF.creatorFees}`);
    assert.ok(ev, "FeesCollected event");
    assert.equal(sF.creatorFees, 0n);
    assert.ok(collected! >= expected && collected! - expected < DONATION[q.name] / 10n, `collect_amm booked the creator fees, not the amount sent in: booked ${collected}, fees ${expected}`);

    // ---- the vault's buyback_and_burn_amm ----------------------------------------------
    const supply0 = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
    const bb = await vaultPoolBuyback(c);
    say("P3", q, `buyback_and_burn_amm ${bb.r ? short(bb.r) : "not sent"} (${bb.note})`);
    assert.ok(bb.r, `no buyback could be sent: ${bb.note}`);
    assert.ok(bb.r.ok, `buyback_and_burn_amm failed after the transfer (baseline before it: ${c.baseline.buyback ? short(c.baseline.buyback) : "not sent"}):\n${(bb.r.logs ?? []).slice(-20).join("\n")}`);
    const burned = big(eventOf(bb.r.logs, "buybackburned").data.tokensBurned);
    const supply1 = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
    say("P3", q, `buyback burned ${burned} coins; supply ${supply0} -> ${supply1}`);
    assert.ok(burned > 0n);
    assert.equal(supply0 - supply1, burned);

    // ---- pump.fun's boost_buy_and_burn, authority replaced by the local test key -------
    const g0 = (await ammGlobal()).g;
    const boostVault = ata(q.mint, boostVaultAuthority(sF.key), q.program);
    const boostHeld = await tokenBalance(boostVault);
    say("P3", q, `boost vault holds ${boostHeld}; boost_enabled ${g0.boostEnabled}; GlobalConfig.admin is the local test key: ${(g0.admin as PublicKey).equals(pumpAdmin.publicKey)}`);
    assert.ok((g0.admin as PublicKey).equals(pumpAdmin.publicKey), "this probe needs the test bed whose pump.fun admin is the local test key (scripts/test-vault.sh, group v2)");
    assert.ok(boostHeld > 0n, "migrate_v2 left this pool a funded boost vault");
    const original: PublicKey = g0.boostAuthority;
    const setAuthority = (to: PublicKey) => amm.methods.setBoostAuthority().accountsPartial({ admin: pumpAdmin.publicKey, globalConfig: ammGlobalConfig(), boostAuthority: to }).instruction();
    if (!original.equals(pumpAdmin.publicKey)) await mustSend("set_boost_authority (local test key)", [await setAuthority(pumpAdmin.publicKey)], [pumpAdmin]);
    let boost: SendResult;
    const sG = await poolState(mint, q);
    try {
      boost = await send(
        [
          await amm.methods
            .boostBuyAndBurn(bn(boostHeld), bn(0))
            .accountsPartial({ pool: sG.key, authority: pumpAdmin.publicKey, baseMint: mint, quoteMint: q.mint, poolBaseTokenAccount: sG.p.poolBaseTokenAccount, poolQuoteTokenAccount: poolQuote, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: q.program })
            .instruction(),
        ],
        [pumpAdmin],
      );
    } finally {
      // other test files share this validator: put pump.fun's own key back
      if (!original.equals(pumpAdmin.publicKey)) await mustSend("set_boost_authority (back to the original)", [await setAuthority(original)], [pumpAdmin]);
    }
    const sH = await poolState(mint, q);
    const supply2 = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
    say("P3", q, `boost_buy_and_burn ${short(boost)}: boost vault ${boostHeld} -> ${await tokenBalance(boostVault)}, supply ${supply1} -> ${supply2}, virtual_quote_reserves ${sG.virtualQuote} -> ${sH.virtualQuote}, quote account ${sG.quoteVault} -> ${sH.quoteVault}`);
    assert.ok(boost.ok, `boost_buy_and_burn failed after the transfer:\n${(boost.logs ?? []).slice(-20).join("\n")}`);
    assert.ok(supply2 < supply1, "the boost burn reduced the supply");
  }
});

test("P4: SyncNative needs no signer on a wrapped-SOL account owned by a program's PDA", async () => {
  const { mint } = coins.get("SOL")!;
  const inbox = inboxPda(mint);
  const target = ata(WSOL, inbox, TOKEN_PROGRAM_ID);
  const ix = createSyncNativeInstruction(target, TOKEN_PROGRAM_ID);
  assert.ok(ix.keys.every((k) => !k.isSigner), "the instruction names no signer");
  // the account's owner is the vault's inbox PDA: no key can sign for it outside the vault program
  await mustSend("the inbox's wrapped-SOL account", [createAta(cranker.publicKey, WSOL, inbox, TOKEN_PROGRAM_ID)], [cranker]);
  const info = await conn.getAccountInfo(target, "confirmed");
  assert.equal(new PublicKey(info!.data.subarray(32, 64)).toBase58(), inbox.toBase58(), "token account owner is the inbox PDA");
  assert.equal(PublicKey.isOnCurve(inbox.toBytes()), false, "the inbox is a program address");
  const amount = SOL(0.01);
  const a0 = await tokenBalance(target);
  await mustSend("plain transfer", [SystemProgram.transfer({ fromPubkey: donor.publicKey, toPubkey: target, lamports: amount })], [donor]);
  const a1 = await tokenBalance(target);
  const r = await send([ix], [cranker]); // the only signature is the fee payer's
  const a2 = await tokenBalance(target);
  say("P4", null, `account ${target.toBase58()} owned by the inbox PDA: amount ${a0} -> ${a1} after a plain transfer of ${amount} lamports -> ${a2} after SyncNative signed by an unrelated fee payer only (${short(r)})`);
  say("P4", null, "P2 did the same on the SOL pool's quote account, which PumpSwap's pool PDA owns. NOT MEASURED: SyncNative through a CPI from a program (needs a test program build)");
  assert.ok(r.ok, `SyncNative failed:\n${(r.logs ?? []).slice(-10).join("\n")}`);
  assert.equal(a1, a0, "lamports alone do not change the token amount");
  assert.equal(a2 - a0, amount, "SyncNative credited exactly the lamports sent");
});
