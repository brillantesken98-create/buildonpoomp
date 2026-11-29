// The buyback impact cap shrinks with the creator share (V2 spec 5.3, decision
// D23): a sandwicher who is the creator gets the creator fee back through the
// vault, so only the part the team cannot get back counts. The share that
// counts is the one the sandwich's fees can still be COLLECTED under: 100%
// while the rules are unlocked (they can change before the collect), the
// larger of the two splits on a locked vault before the latch.
// SOL coin on the bonding curve. Local validator only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram } from "@solana/web3.js";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import { airdrop, bal, bondingCurveOf, expectFail, inboxPda, mustSend, simulate, tokenBalance } from "./helpers";
import { Q_SOL, SOL, ata, big, bn, buybackIx, conn, cranker, createAta, curveOf, curvePlan, eventOf, fetchVault, launch, launcher, setupPlatform, split, syncIx, trader, traderSellCurveIx, updateRulesIx } from "./v2-helpers";

before(setupPlatform);

test("locked rules: creator share 0% reproduces version 1's cap (50 bps on the curve), 100% in either split gives 47.5 bps; unlocked rules always count as 100%, so changing the split around a buyback gains nothing; an insider's one-transaction sandwich still loses after getting the creator fee back", async () => {
  const insider = Keypair.generate(); // the only team wallet AND the sandwicher
  await airdrop(conn, insider.publicKey, 100);
  const team = [{ wallet: insider.publicKey, bps: 10_000 }];
  const donate = async (mint: any) =>
    mustSend(conn, "donate + sync", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inboxPda(mint), lamports: Number(SOL(3)) }), await syncIx(mint, Q_SOL)], [trader]);

  // ---- locked, 0% creator share in both splits: version 1's cap ----
  const lockedZero = await launch({ rules: { team, splits: [split(10_000, 0, 0), split(10_000, 0, 0)], buybackMaxSpend: SOL(5), lock: true } });
  await donate(lockedZero.mint); // a transfer to the inbox is income like any other
  const pl = await curvePlan(lockedZero.mint, Q_SOL);
  assert.equal(pl.fees.protocol, 95n);
  assert.equal(pl.fees.creator, 30n);
  assert.equal(pl.capCenti, 5000n, "locked, creator share 0%: min(50, (95 + 30) / 2) = 50 bps, version 1's value");
  const rl = await mustSend(conn, "buyback at 50 bps on the locked vault", [await buybackIx(lockedZero.mint, Q_SOL, pl.impactCap, pl.floor(pl.impactCap))], [cranker], 800_000);
  assert.equal(big(eventOf(rl.logs, "buybackburned").data.impactCapCentiBps), 5000n);

  // ---- locked, 0% on the curve but 100% after graduation: fees of a sandwich made now can still be collected
  //      under the graduated split, so the larger share counts ----
  const lockedMixed = await launch({ rules: { team, splits: [split(10_000, 0, 0), split(0, 0, 10_000)], buybackMaxSpend: SOL(5), lock: true } });
  await donate(lockedMixed.mint);
  const pm = await curvePlan(lockedMixed.mint, Q_SOL);
  assert.equal(pm.capCenti, 4750n, "locked, 0% / 100%: the larger creator share counts");
  await expectFail(conn, "50 bps on the mixed vault", [await buybackIx(lockedMixed.mint, Q_SOL, pl.impactCap, pm.floor(pl.impactCap))], [cranker], /SpendAboveImpactCap/);

  // ---- unlocked, 0% creator share: the authority could raise the share before the sandwich's fees are collected ----
  const { mint } = await launch({ rules: { team, splits: [split(10_000, 0, 0), split(10_000, 0, 0)], buybackMaxSpend: SOL(5) } });
  await donate(mint);
  const p0 = await curvePlan(mint, Q_SOL);
  assert.equal(p0.capCenti, 4750n, "unlocked: the whole creator fee is assumed to come back, (95 + 30 x 0) / 2 = 47.5 bps");
  const v1cap = (p0.c.virtualQuote * 50n) / 10_000n;
  // ADVERSARIAL (review finding): update_rules(0%) ... buyback at the 0% cap ... update_rules(100%), collect
  await expectFail(conn, "unlocked vault at a 0% creator share: version 1's 50 bps cap is refused", [await buybackIx(mint, Q_SOL, v1cap, p0.floor(v1cap), insider.publicKey)], [insider], /SpendAboveImpactCap/);
  await mustSend(conn, "update_rules: 100% creator share", [await updateRulesIx(mint, launcher.publicKey, { team, splits: [split(0, 0, 10_000), split(0, 0, 10_000)], buybackMaxSpend: SOL(5) })], [launcher]);
  const p1 = await curvePlan(mint, Q_SOL);
  assert.equal(p1.capCenti, 4750n, "creator share 100%: (95 + 30 x 0) / 2 = 47.5 bps");
  assert.equal(p1.impactCap, (p1.c.virtualQuote * 4750n) / 1_000_000n);
  assert.equal(p1.impactCap, p0.impactCap, "the cap did not depend on the split while the rules were unlocked");
  await expectFail(conn, "one lamport above the cap", [await buybackIx(mint, Q_SOL, p1.impactCap + 1n, p1.floor(p1.impactCap + 1n), insider.publicKey)], [insider], /SpendAboveImpactCap/);

  // ADVERSARIAL: the insider sandwiches the crank in one transaction and is credited the creator fee of all three trades
  await mustSend(conn, "insider token account", [createAta(insider.publicKey, mint, insider.publicKey)], [insider]);
  for (const size of [SOL(1), SOL(10), SOL(40)]) {
    const buy = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: insider.publicKey, mint, spendableQuoteIn: bn(size), minTokensOut: new BN(1) });
    const s1 = await simulate(conn, [buy], insider.publicKey, [ata(mint, insider.publicKey), bondingCurveOf(mint)]);
    assert.equal(s1.err, null);
    const got = s1.accounts[0]!.data.readBigUInt64LE(64);
    const d = s1.accounts[1]!.data;
    const shifted = { virtualToken: d.readBigUInt64LE(8), virtualQuote: d.readBigUInt64LE(16) };
    const v = await fetchVault(mint);
    const cap = (shifted.virtualQuote * 4750n) / 1_000_000n;
    const spend = big(v.buybackAmount) < cap ? big(v.buybackAmount) : cap;
    const floor = (((shifted.virtualToken * spend) / (shifted.virtualQuote + spend)) * (10_000n - p1.feeForFloor - BigInt(v.buybackMaxSlippageBps))) / 10_000n;
    const fee0 = (await conn.getAccountInfo(bondingCurveOf(mint)))!.data.readBigUInt64LE(125); // BondingCurve.creator_fee
    const b0 = await bal(conn, insider.publicKey);
    const s = await simulate(conn, [buy, await buybackIx(mint, Q_SOL, spend, floor, insider.publicKey), await traderSellCurveIx(mint, Q_SOL, got, insider)], insider.publicKey, [insider.publicKey, bondingCurveOf(mint)]);
    assert.equal(s.err, null, `sandwich simulation: ${s.logs.slice(-6).join(" | ")}`);
    const pnl = s.accounts[0]!.lamports - b0;
    const creatorFees = s.accounts[1]!.data.readBigUInt64LE(125) - fee0;
    const back = (creatorFees * BigInt(10_000 - v.platformFeeBps)) / 10_000n; // what the vault credits the insider
    console.log(`      insider sandwich on the curve, size ${Number(size) / 1e9} SOL: trade P&L ${pnl} lamports, creator fee returned through the vault ${back}, net ${pnl + back}`);
    assert.ok(pnl + back < 0n, "not profitable even with the whole creator fee returned");
  }
  // the crank itself works at the stricter cap
  const r = await mustSend(conn, "buyback at the 47.5 bps cap", [await buybackIx(mint, Q_SOL, p1.impactCap, p1.floor(p1.impactCap), insider.publicKey)], [insider], 800_000);
  assert.equal(big(eventOf(r.logs, "buybackburned").data.impactCapCentiBps), 4750n);
  void tokenBalance; void curveOf;
});
