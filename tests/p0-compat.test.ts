// P0: compatibility with the current pump.fun programs (growth plan 4.5 and
// section 11, WP03). Runs in the version 2 group on the patched-admin test bed
// (pump.fun's admin keys are a local test key there, so its creator redirects
// can be exercised). LOCAL VALIDATOR ONLY: helpers.localConnection refuses
// anything else.
//
//   E1, E1b  collect_amm on a pool nobody has traded on yet (SOL, USDC)
//   E1c      collect_amm with a wrong coin_creator_vault_ata is refused
//   E1d      two collect_amm calls in a row: what is booked, what the sender pays
//   E1e      pump.fun's documented single-creator route books the same amount
//   E1f      fees left in pump.fun's creator vaults after a creator redirect
//   E8       the fallback latch waits until nothing is parked on the curve
//   E2, E2b  a dev buy may not complete the curve
//   E3       pump.fun's name and ticker limits are counted in bytes
//
// MEASURED on the unpatched program (git bfb469e, test build, same test bed,
// snapshot of 2026-11-28): E1 and E1b both FAIL. collect_amm reverts inside
// PumpSwap transfer_creator_fees_to_pump_v2 with Anchor 3012
// AccountNotInitialized on coin_creator_vault_ata (custom program error
// 0xbc4), for SOL and for USDC. So the fresh-pool revert is real, and the
// token_account_ready guard is what makes these two tests pass.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { OnlinePumpSdk, PUMP_SDK, creatorVaultPda, feeSharingConfigPda } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";
import { INBOX_RESERVE, PUMP_AMM_PROGRAM_ID, WSOL, airdrop, bal, bondingCurveOf, expectFail, inboxPda, mustSend, send, simulate, tokenBalance, vaultPda, waitUntilChainTime } from "./helpers";
import {
  Q_SOL, Q_USDC, SOL, USD, Quote, accounted, assertSolvent, ata, big, bn, collectAmmIx, collectIx, completeCurve, conn, cranker, createAta, createV2Ix, curveOf, devBuyIx, eventOf, fetchVault,
  getPumpAmmProgram, latchIx, launch, m, migrate, noteIx, poolOf, pumpAdmin, pumpTakeover, setupPlatform, split, syncIx, trader, traderBuyCurve, traderBuyPool, vaultHeld,
} from "./v2-helpers";

before(setupPlatform);

const BONDING = split(5000, 3000, 2000);
const GRADUATED = split(1000, 1000, 8000);
const TWO_SPLITS = { splits: [BONDING, GRADUATED] as any };
const amm = new OnlinePumpAmmSdk(conn);
const ammCreatorVaultAuthority = (creator: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("creator_vault"), creator.toBuffer()], PUMP_AMM_PROGRAM_ID)[0];
const log = (s: string) => console.log(`      ${s}`);

// ---- raw readers (offsets of the official IDL; a shorter account reads as 0) ----
async function curveFeeWaiting(mint: PublicKey): Promise<bigint> {
  const d = (await conn.getAccountInfo(bondingCurveOf(mint), "confirmed"))!.data;
  return d.length >= 133 ? d.readBigUInt64LE(125) : 0n;
}
async function poolRaw(mint: PublicKey, q: Quote) {
  const d = (await conn.getAccountInfo(poolOf(mint, q), "confirmed"))!.data;
  return { size: d.length, coinCreator: new PublicKey(d.subarray(211, 243)), creatorFees: d.length >= 287 ? d.readBigUInt64LE(279) : 0n };
}
/** What sits in pump.fun's two creator vaults of this coin's inbox (never the curve or the pool itself). */
async function inCreatorVaults(mint: PublicKey, q: Quote) {
  const inbox = inboxPda(mint);
  const pumpVault = creatorVaultPda(inbox);
  const ammVaultAta = ata(q.mint, ammCreatorVaultAuthority(inbox), q.program);
  let pump: bigint;
  if (q.kind === 0) {
    const info = await conn.getAccountInfo(pumpVault, "confirmed");
    // a SOL creator vault keeps its rent floor (the same 890,880 lamports as the inbox)
    pump = info && BigInt(info.lamports) > INBOX_RESERVE ? BigInt(info.lamports) - INBOX_RESERVE : 0n;
    // wrapped SOL the sweep left in the vault's own token account, if any
    pump += await tokenBalance(conn, ata(q.mint, pumpVault, q.program));
  } else {
    pump = await tokenBalance(conn, ata(q.mint, pumpVault, q.program));
  }
  const ammVault = await tokenBalance(conn, ammVaultAta);
  return { pump, amm: ammVault, total: pump + ammVault, ammVaultAta, ammVaultExists: !!(await conn.getAccountInfo(ammVaultAta, "confirmed")) };
}
const unbooked = async (mint: PublicKey, q: Quote) => (await vaultHeld(mint, q)) - accounted(await fetchVault(mint));
/** FeesCollected.amount + dust is exactly what the call found unbooked. */
const fresh = (e: any) => big(e.data.amount) + big(e.data.dust);
async function feeOf(signature: string): Promise<bigint> {
  const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  return BigInt(t!.meta!.fee);
}

// ---- actions ----------------------------------------------------------------------
/** Completes the curve with v3 buys only, collects (which sets the latch) and runs pump.fun's migration. */
async function graduate(mint: PublicKey, q: Quote) {
  await completeCurve(mint, q, q.kind === 0 ? SOL(30) : USD(3_000));
  const c = await mustSend(conn, "collect on the complete curve (latches)", [await collectIx(mint, q)], [cranker], 800_000);
  assert.ok(eventOf(c.logs, "graduated"), "collect set the latch");
  await migrate(mint, q);
}
/** One PumpSwap v2 buy by the trader (v2 pool trades leave the creator fee inside the pool). */
async function poolBuyV2(mint: PublicKey, q: Quote, amount: bigint) {
  if (q.kind !== 0) return traderBuyPool(mint, q, amount);
  const state = await amm.swapSolanaState(poolOf(mint, q), trader.publicKey);
  return mustSend(conn, "PumpSwap v2 buy", await PUMP_AMM_SDK.buyQuoteInput(state, bn(amount), 5, { v2: true } as any), [trader]);
}
const pumpSweepIx = (mint: PublicKey, q: Quote, creator: PublicKey) =>
  PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint, creator, quoteMint: q.mint, ...(q.kind === 0 ? {} : { quoteTokenProgram: q.program }) } as any);
const poolSweepIx = (mint: PublicKey, q: Quote, coinCreator: PublicKey) =>
  (PUMP_SDK as any).sweepPoolCreatorFeeInstruction({ payer: cranker.publicKey, mint, coinCreator, quoteMint: q.mint, quoteTokenProgram: q.program }) as Promise<TransactionInstruction>;
/** PumpSwap collect_coin_creator_fee: the coin creator's vault to the creator's own quote account. Nobody but the payer signs. */
function collectCoinCreatorFeeIx(mint: PublicKey, q: Quote) {
  const inbox = inboxPda(mint);
  const authority = ammCreatorVaultAuthority(inbox);
  return getPumpAmmProgram(conn)
    .methods.collectCoinCreatorFee()
    .accountsPartial({
      quoteMint: q.mint, quoteTokenProgram: q.program, coinCreator: inbox, coinCreatorVaultAuthority: authority, coinCreatorVaultAta: ata(q.mint, authority, q.program),
      coinCreatorTokenAccount: ata(q.mint, inbox, q.program),
    })
    .instruction();
}
const unwrapIx = (mint: PublicKey) =>
  m
    .unwrapQuote()
    .accountsPartial({ vault: vaultPda(mint), inbox: inboxPda(mint), inboxQuoteAccount: ata(WSOL, inboxPda(mint), TOKEN_PROGRAM_ID), quoteTokenProgram: TOKEN_PROGRAM_ID, bondingCurve: bondingCurveOf(mint) })
    .instruction();
/** pump.fun's fee-sharing route, run by pump.fun's admin (the local test key on this bed): the coin's creator becomes the sharing config. */
async function redirectToSharingConfig(mint: PublicKey, pool: PublicKey | null) {
  return mustSend(conn, "pump.fun create_fee_sharing_config (admin)", [await PUMP_SDK.createFeeSharingConfig({ creator: pumpAdmin.publicKey, mint, pool })], [pumpAdmin], 800_000);
}

// ---- shared graduated coins ----------------------------------------------------------
let coinG: PublicKey | undefined; // SOL
let coinU: PublicKey | undefined; // USDC
async function solCoin() {
  if (!coinG) {
    const { mint } = await launch({ rules: TWO_SPLITS });
    await traderBuyCurve(mint, Q_SOL, SOL(3));
    await graduate(mint, Q_SOL);
    coinG = mint;
  }
  return coinG;
}
async function usdcCoin() {
  if (!coinU) {
    const { mint } = await launch({ quote: Q_USDC, rules: { ...TWO_SPLITS, buybackMaxSpend: USD(50) } });
    await traderBuyCurve(mint, Q_USDC, USD(500));
    await graduate(mint, Q_USDC);
    coinU = mint;
  }
  return coinU;
}

/**
 * E1 / E1b. A graduated coin whose pool nobody has traded on: Pool.creator_fees
 * is 0 and PumpSwap's creator vault token account of the inbox does not exist.
 * The unpatched program reverted here (see the note at the top of the file).
 */
async function freshPoolCollect(mint: PublicKey, q: Quote) {
  const inbox = inboxPda(mint);
  const p = await poolRaw(mint, q);
  assert.equal(p.coinCreator.toBase58(), inbox.toBase58(), "the pool pays the inbox");
  assert.equal(p.creatorFees, 0n, "nothing is waiting in the pool");
  const before = await inCreatorVaults(mint, q);
  log(`pool account ${p.size} bytes; PumpSwap creator vault token account exists before the call: ${before.ammVaultExists}; in pump.fun's creator vaults: ${before.total}`);
  const waiting = (await unbooked(mint, q)) + before.total;
  const c0 = await bal(conn, cranker.publicKey);
  const r = await send(conn, [await collectAmmIx(mint, q)], [cranker], 800_000);
  if (!r.ok) log(`collect_amm on a fresh pool FAILED: ${r.error}\n${(r.logs ?? []).slice(-12).join("\n")}`);
  assert.ok(r.ok, "collect_amm on a pool nobody has traded on succeeds");
  const e = eventOf(r.logs, "feescollected");
  assert.equal(e.data.viaAmmCpi, true);
  assert.equal(e.data.phase, 1);
  assert.equal(fresh(e), waiting, "it books what was already waiting and nothing from the pool");
  const paid = c0 - (await bal(conn, cranker.publicKey));
  const after = await inCreatorVaults(mint, q);
  log(`collect_amm on a fresh pool: ok, booked ${big(e.data.amount)} (${waiting} was waiting outside the pool), ${r.cu} compute units, sender paid ${paid} (fee ${await feeOf(r.signature!)}); creator vault token account exists after: ${after.ammVaultExists}`);
  assert.equal(after.total, 0n);
  await assertSolvent(mint, q);
}
test("E1 SOL: collect_amm on a graduated coin before any pool trade succeeds and collects nothing from the pool", async () => {
  await freshPoolCollect(await solCoin(), Q_SOL);
});
test("E1b USDC: the same on a USDC coin", async () => {
  await freshPoolCollect(await usdcCoin(), Q_USDC);
});

test("E1c: collect_amm with a coin_creator_vault_ata that is not PumpSwap's creator vault account of the inbox fails with WrongQuoteAccount instead of skipping the transfer", async () => {
  const mint = await solCoin();
  const inbox = inboxPda(mint);
  await poolBuyV2(mint, Q_SOL, SOL(4));
  assert.ok((await poolRaw(mint, Q_SOL)).creatorFees > 0n, "a v2 pool trade left creator fees in the pool");
  const real = ata(WSOL, ammCreatorVaultAuthority(inbox), TOKEN_PROGRAM_ID);
  const swapped = async (wrong: PublicKey) => {
    const ix: TransactionInstruction = await collectAmmIx(mint, Q_SOL);
    const k = ix.keys.find((x) => x.pubkey.equals(real));
    assert.ok(k, "the instruction names the real account");
    k!.pubkey = wrong;
    return ix;
  };
  // an address that does not exist (the sender's way to make the old guard skip the transfer)
  await expectFail(conn, "collect_amm with an empty address as the creator vault account", [await swapped(Keypair.generate().publicKey)], [cranker], /WrongQuoteAccount/, 800_000);
  // a live wrapped-SOL account of somebody else
  const other = ata(WSOL, cranker.publicKey, TOKEN_PROGRAM_ID);
  await mustSend(conn, "the cranker's own wrapped-SOL account", [createAssociatedTokenAccountIdempotentInstruction(cranker.publicKey, other, cranker.publicKey, WSOL, TOKEN_PROGRAM_ID)], [cranker]);
  await expectFail(conn, "collect_amm with somebody else's token account", [await swapped(other)], [cranker], /WrongQuoteAccount/, 800_000);
  // the inbox's own quote account is not it either
  await expectFail(conn, "collect_amm with the inbox quote account in that slot", [await swapped(ata(WSOL, inbox, TOKEN_PROGRAM_ID))], [cranker], /WrongQuoteAccount/, 800_000);
  assert.ok((await poolRaw(mint, Q_SOL)).creatorFees > 0n, "nothing moved");
});

test("E1d: collect_amm calls in a row: the first books exactly Pool.creator_fees; a repeat costs the sender the transaction fee only; the creator vault token account is paid for once per coin", async () => {
  const mint = await solCoin();
  if ((await poolRaw(mint, Q_SOL)).creatorFees === 0n) await poolBuyV2(mint, Q_SOL, SOL(4));
  const waiting = (await poolRaw(mint, Q_SOL)).creatorFees;
  const vaults0 = await inCreatorVaults(mint, Q_SOL);
  const u0 = await unbooked(mint, Q_SOL);
  const c0 = await bal(conn, cranker.publicKey);
  const r1 = await mustSend(conn, "collect_amm (first)", [await collectAmmIx(mint, Q_SOL)], [cranker], 800_000);
  const c1 = await bal(conn, cranker.publicKey);
  const e1 = eventOf(r1.logs, "feescollected");
  assert.equal(e1.data.phase, 1);
  assert.equal(e1.data.pumpCalled, true);
  assert.equal(fresh(e1), u0 + vaults0.total + waiting, "FeesCollected covers Pool.creator_fees (plus what was already unbooked or in the creator vaults)");
  assert.equal(vaults0.total, 0n, "test setup: the creator vaults were empty, so the amount is the pool's");
  assert.ok(u0 < 12n, "test setup: only rounding dust was unbooked");
  assert.equal((await poolRaw(mint, Q_SOL)).creatorFees, 0n);
  const fee1 = await feeOf(r1.signature!);
  const vaults1 = await inCreatorVaults(mint, Q_SOL);
  const r2 = await mustSend(conn, "collect_amm (second, nothing new)", [await collectAmmIx(mint, Q_SOL)], [cranker], 800_000);
  const c2 = await bal(conn, cranker.publicKey);
  const fee2 = await feeOf(r2.signature!);
  const e2 = eventOf(r2.logs, "feescollected");
  log(`E1d first call: Pool.creator_fees ${waiting}, FeesCollected.amount ${big(e1.data.amount)} + dust ${big(e1.data.dust)}, sender paid ${c0 - c1} (fee ${fee1}), ${r1.cu} compute units; creator vault token account existed before: ${vaults0.ammVaultExists}, after: ${vaults1.ammVaultExists}`);
  log(`E1d second call: FeesCollected.amount ${big(e2.data.amount)}, sender paid ${c1 - c2} (fee ${fee2}), ${r2.cu} compute units`);
  // MEASURED (drives the SDK planner's skip rule on SOL pools):
  //  - the second call in a row costs the sender its transaction fee only;
  //  - the first sweep of a coin's life creates PumpSwap's creator vault
  //    wrapped-SOL account of the inbox and the sender pays its rent
  //    (2,039,280 lamports) once. PumpSwap's transfer does not close it, so
  //    later rounds (new fees, sweep, transfer, collect) cost the fee only.
  assert.equal(c1 - c2, fee2, "the second call costs the sender its transaction fee only");
  assert.ok(big(e2.data.amount) < 12n);
  assert.equal(vaults0.ammVaultExists, false, "test setup: this was the coin's first sweep");
  assert.equal(vaults1.ammVaultExists, true, "the account outlives the transfer");
  assert.equal(c0 - c1, fee1 + 2_039_280n, "the first sweep costs the sender one token account rent on top of the fee");
  await poolBuyV2(mint, Q_SOL, SOL(4));
  const waiting3 = (await poolRaw(mint, Q_SOL)).creatorFees;
  const u3 = await unbooked(mint, Q_SOL);
  const r3 = await mustSend(conn, "collect_amm (third, new fees in the pool)", [await collectAmmIx(mint, Q_SOL)], [cranker], 800_000);
  const c3 = await bal(conn, cranker.publicKey);
  const e3 = eventOf(r3.logs, "feescollected");
  assert.equal(fresh(e3), u3 + waiting3);
  assert.equal(c2 - c3, await feeOf(r3.signature!), "a later round with fees to sweep costs the sender the fee only");
  log(`E1d third call (after another pool trade): Pool.creator_fees ${waiting3}, booked ${big(e3.data.amount)}, sender paid ${c2 - c3}, ${r3.cu} compute units`);
  await assertSolvent(mint, Q_SOL);
});

test("E1e SOL: pump.fun's documented single-creator route (PumpSwap sweep, collect_coin_creator_fee to the inbox's wrapped-SOL account, unwrap_quote) books the same amount under the graduated split", async () => {
  const mint = await solCoin();
  const inbox = inboxPda(mint);
  await poolBuyV2(mint, Q_SOL, SOL(4));
  const waiting = (await poolRaw(mint, Q_SOL)).creatorFees;
  assert.ok(waiting > 0n);
  const u0 = await unbooked(mint, Q_SOL);
  const inboxWsol = ata(WSOL, inbox, TOKEN_PROGRAM_ID);
  await mustSend(
    conn,
    "PumpSwap sweep_creator_fee + collect_coin_creator_fee (no vault instruction, a stranger pays)",
    [await poolSweepIx(mint, Q_SOL, inbox), createAssociatedTokenAccountIdempotentInstruction(cranker.publicKey, inboxWsol, inbox, WSOL, TOKEN_PROGRAM_ID), await collectCoinCreatorFeeIx(mint, Q_SOL)],
    [cranker],
    800_000,
  );
  assert.equal(await tokenBalance(conn, inboxWsol), waiting, "the whole pool bucket reached the inbox as wrapped SOL");
  const accountLamports = BigInt((await conn.getAccountInfo(inboxWsol, "confirmed"))!.lamports);
  const r = await mustSend(conn, "unwrap_quote", [await unwrapIx(mint)], [cranker]);
  const e = eventOf(r.logs, "feescollected");
  assert.equal(e.data.phase, 1);
  // the token account's own rent (paid by whoever created it) arrives with the fees: a gift to the vault
  assert.equal(fresh(e), u0 + accountLamports, "unwrap_quote books the fees plus the closed account's rent");
  assert.equal(accountLamports - waiting, 2_039_280n, "that rent is one token account");
  log(`E1e SOL: Pool.creator_fees ${waiting} arrived through the documented route; booked ${big(e.data.amount)} under split 1 (includes ${accountLamports - waiting} lamports of token account rent the sender gave up)`);
  await assertSolvent(mint, Q_SOL);
});

test("E1e USDC: the same route with sync books exactly Pool.creator_fees under the graduated split", async () => {
  const mint = await usdcCoin();
  await poolBuyV2(mint, Q_USDC, USD(2_000));
  const waiting = (await poolRaw(mint, Q_USDC)).creatorFees;
  assert.ok(waiting > 0n);
  const u0 = await unbooked(mint, Q_USDC);
  await mustSend(conn, "PumpSwap sweep_creator_fee + collect_coin_creator_fee (USDC)", [await poolSweepIx(mint, Q_USDC, inboxPda(mint)), await collectCoinCreatorFeeIx(mint, Q_USDC)], [cranker], 800_000);
  assert.equal(await unbooked(mint, Q_USDC), u0 + waiting, "the pool bucket is on the inbox quote account");
  const r = await mustSend(conn, "sync", [await syncIx(mint, Q_USDC)], [cranker]);
  const e = eventOf(r.logs, "feescollected");
  assert.equal(e.data.phase, 1);
  assert.equal(fresh(e), u0 + waiting);
  log(`E1e USDC: Pool.creator_fees ${waiting}; sync booked ${big(e.data.amount)} under split 1`);
  // and collect_amm afterwards finds nothing
  const again = await mustSend(conn, "collect_amm after the documented route", [await collectAmmIx(mint, Q_USDC)], [cranker], 800_000);
  assert.ok(big(eventOf(again.logs, "feescollected").data.amount) < 12n);
  await assertSolvent(mint, Q_USDC);
});

// ---- E1f: fees left behind when pump.fun gives the coin another creator ---------------
type Redirect = "sharing-config" | "admin_cto";
async function redirect(kind: Redirect, mint: PublicKey, graduated: boolean) {
  if (kind === "sharing-config") {
    await redirectToSharingConfig(mint, graduated ? poolOf(mint, Q_SOL) : null);
    return feeSharingConfigPda(mint);
  }
  const usurper = Keypair.generate().publicKey;
  await pumpTakeover(mint, { newCreator: usurper });
  return usurper;
}
for (const kind of ["sharing-config", "admin_cto"] as Redirect[]) {
  test(`E1f curve, ${kind} route: fees swept into pump.fun's creator vault of the inbox before the redirect still reach the vault through collect`, async () => {
    const { mint } = await launch({ rules: TWO_SPLITS });
    const inbox = inboxPda(mint);
    await traderBuyCurve(mint, Q_SOL, SOL(6));
    const parked = await curveFeeWaiting(mint);
    assert.ok(parked > 0n, "v3 trades park the creator fee on the curve");
    await mustSend(conn, "pump.fun sweep_creator_fee (a stranger)", [await pumpSweepIx(mint, Q_SOL, inbox)], [cranker]);
    assert.equal(await curveFeeWaiting(mint), 0n);
    assert.equal((await inCreatorVaults(mint, Q_SOL)).pump, parked, "the fee now sits in pump.fun's creator vault of the inbox");
    const i0 = await bal(conn, inbox);
    const now = await redirect(kind, mint, false);
    assert.equal((await curveOf(mint)).creator.toBase58(), now.toBase58(), "the curve names another creator");
    const paidAtRedirect = (await bal(conn, inbox)) - i0;
    const stranded = await inCreatorVaults(mint, Q_SOL);
    log(`E1f curve ${kind}: ${parked} swept before the redirect; pump.fun paid ${paidAtRedirect} to the inbox at the redirect; left in the creator vault: ${stranded.pump}`);
    assert.equal(paidAtRedirect + stranded.pump, parked, "nothing was lost at the redirect");
    // later trades pay the new creator, not us
    await traderBuyCurve(mint, Q_SOL, SOL(1));
    const u0 = await unbooked(mint, Q_SOL);
    const r = await mustSend(conn, "collect on the detached coin", [await collectIx(mint, Q_SOL)], [cranker], 800_000);
    const e = eventOf(r.logs, "feescollected");
    assert.ok(eventOf(r.logs, "vaultdetached"), "the vault is marked detached");
    assert.equal(e.data.pumpCalled, false, "pump_called keeps meaning: the coin still pays the inbox");
    assert.equal(fresh(e), u0 + stranded.pump, "collect brought in what was left in the creator vault");
    assert.equal((await inCreatorVaults(mint, Q_SOL)).total, 0n, "nothing is pending any more");
    assert.ok(big((await fetchVault(mint)).detachedAt) > 0n);
    // a repeat is a harmless no-op
    const again = await mustSend(conn, "collect again", [await collectIx(mint, Q_SOL)], [cranker], 800_000);
    assert.ok(big(eventOf(again.logs, "feescollected").data.amount) < 12n);
    await assertSolvent(mint, Q_SOL);
  });

  test(`E1f pool, ${kind} route: fees swept into PumpSwap's creator vault of the inbox before the redirect still reach the vault through collect_amm`, async () => {
    const { mint } = await launch({ rules: TWO_SPLITS });
    const inbox = inboxPda(mint);
    await traderBuyCurve(mint, Q_SOL, SOL(3));
    await graduate(mint, Q_SOL);
    await mustSend(conn, "collect_amm (clean start)", [await collectAmmIx(mint, Q_SOL)], [cranker], 800_000);
    await poolBuyV2(mint, Q_SOL, SOL(5));
    const waiting = (await poolRaw(mint, Q_SOL)).creatorFees;
    assert.ok(waiting > 0n);
    await mustSend(conn, "PumpSwap sweep_creator_fee (a stranger)", [await poolSweepIx(mint, Q_SOL, inbox)], [cranker], 800_000);
    const swept = await inCreatorVaults(mint, Q_SOL);
    assert.equal(swept.amm, waiting, "the fee now sits in PumpSwap's creator vault account of the inbox");
    const inboxWsol = ata(WSOL, inbox, TOKEN_PROGRAM_ID);
    assert.equal(await conn.getAccountInfo(inboxWsol, "confirmed"), null, "test setup: the inbox has no wrapped-SOL account");
    const i0 = await bal(conn, inbox);
    const now = await redirect(kind, mint, true);
    assert.equal((await poolRaw(mint, Q_SOL)).coinCreator.toBase58(), now.toBase58(), "the pool names another creator");
    const paidAtRedirect = (await bal(conn, inbox)) - i0;
    // pump.fun's takeover pays the old creator's PumpSwap vault out as WRAPPED SOL, to the inbox's own token account
    const wrapped = await tokenBalance(conn, inboxWsol);
    const stranded = await inCreatorVaults(mint, Q_SOL);
    log(`E1f pool ${kind}: ${waiting} swept before the redirect; at the redirect pump.fun paid the inbox ${paidAtRedirect} lamports and ${wrapped} wrapped lamports; left in the creator vaults: pump ${stranded.pump}, PumpSwap ${stranded.amm}`);
    assert.equal(paidAtRedirect + wrapped + stranded.total, waiting, "nothing was lost at the redirect");
    await poolBuyV2(mint, Q_SOL, SOL(1)); // pays the new creator
    const u0 = await unbooked(mint, Q_SOL);
    const r = await mustSend(conn, "collect_amm on the detached coin", [await collectAmmIx(mint, Q_SOL)], [cranker], 800_000);
    const e = eventOf(r.logs, "feescollected");
    assert.ok(eventOf(r.logs, "vaultdetached"), "the vault is marked detached");
    assert.equal(e.data.pumpCalled, false);
    assert.equal(e.data.phase, 1);
    assert.equal(fresh(e), u0 + stranded.total, "collect_amm brought in what was left in both creator vaults");
    assert.equal((await inCreatorVaults(mint, Q_SOL)).total, 0n, "nothing is pending any more");
    // plain collect also works on it and finds nothing more
    const c = await mustSend(conn, "collect on the detached, graduated coin", [await collectIx(mint, Q_SOL)], [cranker], 800_000);
    assert.ok(big(eventOf(c.logs, "feescollected").data.amount) < 12n);
    await mustSend(conn, "collect_amm again", [await collectAmmIx(mint, Q_SOL)], [cranker], 800_000);
    if (wrapped > 0n) {
      // what pump.fun paid out as wrapped SOL is booked by the permissionless unwrap_quote
      const accountLamports = BigInt((await conn.getAccountInfo(inboxWsol, "confirmed"))!.lamports);
      const u1 = await unbooked(mint, Q_SOL);
      const un = await mustSend(conn, "unwrap_quote", [await unwrapIx(mint)], [cranker]);
      const ue = eventOf(un.logs, "feescollected");
      assert.equal(ue.data.phase, 1);
      assert.equal(fresh(ue), u1 + accountLamports, "unwrap_quote books the wrapped payout (and the closed account's rent)");
      assert.ok(accountLamports >= wrapped);
    }
    assert.equal(await tokenBalance(conn, inboxWsol), 0n);
    assert.ok((await unbooked(mint, Q_SOL)) < 12n, "everything the coin earned for the inbox is booked");
    await assertSolvent(mint, Q_SOL);
  });
}

// ---- E8: the fallback latch and fees parked on the curve --------------------------------
async function completedAndNoted() {
  const { mint } = await launch({ rules: TWO_SPLITS });
  await traderBuyCurve(mint, Q_SOL, SOL(5));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  await completeCurve(mint, Q_SOL, SOL(30)); // v3 buys only: their creator fee stays on the curve
  const parked = await curveFeeWaiting(mint);
  assert.ok(parked > 0n, "the completing trades parked creator fees on the curve");
  const n = await mustSend(conn, "note_completion", [await noteIx(mint)], [cranker]);
  await waitUntilChainTime(conn, Number(eventOf(n.logs, "completionnoted").data.at) + 5); // LATCH_FALLBACK_SECS = 4 in the test build
  await expectFail(conn, "latch_graduation while creator fees are parked on the curve", [await latchIx(mint, Q_SOL)], [cranker], /CurveFeesNotSwept/);
  assert.equal((await fetchVault(mint)).graduated, false);
  return { mint, parked };
}
test("E8: curve completed with v3 buys, fallback time passed: latch_graduation fails with CurveFeesNotSwept; collect then books the parked fee under the bonding split and sets the latch itself", async () => {
  const { mint, parked } = await completedAndNoted();
  const u0 = await unbooked(mint, Q_SOL);
  const r = await mustSend(conn, "collect (sweeps, collects, latches)", [await collectIx(mint, Q_SOL)], [cranker], 800_000);
  const e = eventOf(r.logs, "feescollected");
  assert.equal(e.data.phase, 0, "the parked fee is booked under split 0");
  assert.equal(fresh(e), u0 + parked);
  const g = eventOf(r.logs, "graduated");
  assert.equal(g.data.via, 0);
  assert.equal(big(g.data.bookedUnderBondingSplit), big(e.data.amount));
  await expectFail(conn, "latch_graduation afterwards", [await latchIx(mint, Q_SOL)], [cranker], /AlreadyGraduated/);
  log(`E8: ${parked} lamports parked on the curve were booked under the bonding split by collect`);
  await assertSolvent(mint, Q_SOL);
});
test("E8 fallback proper: after pump.fun's own sweep and collect (no vault instruction) nothing is parked, latch_graduation opens and books that fee under the bonding split", async () => {
  const { mint, parked } = await completedAndNoted();
  const inbox = inboxPda(mint);
  const u0 = await unbooked(mint, Q_SOL);
  // the sweep alone clears the curve; pump.fun's collect then pays the inbox
  await mustSend(conn, "pump.fun sweep_creator_fee + collect_creator_fee (a stranger)", [await pumpSweepIx(mint, Q_SOL, inbox), ...(await new OnlinePumpSdk(conn).collectCoinCreatorFeeInstructions(inbox, cranker.publicKey))], [cranker], 800_000);
  assert.equal(await curveFeeWaiting(mint), 0n);
  assert.equal(await unbooked(mint, Q_SOL), u0 + parked);
  const r = await mustSend(conn, "latch_graduation (fallback)", [await latchIx(mint, Q_SOL)], [cranker]);
  const e = eventOf(r.logs, "feescollected");
  assert.equal(e.data.phase, 0);
  assert.equal(fresh(e), u0 + parked);
  assert.equal(eventOf(r.logs, "graduated").data.via, 1);
  assert.equal(eventOf(r.logs, "vaultdetached"), undefined);
  await assertSolvent(mint, Q_SOL);
});

// ---- E2: a dev buy may not complete the curve ---------------------------------------------
const cancelDevBuyIx = (mint: PublicKey, authority: PublicKey) =>
  m
    .cancelDevBuy()
    .accountsPartial({ authority, vault: vaultPda(mint), inbox: inboxPda(mint), systemProgram: SystemProgram.programId, inboxQuoteAccount: null, authorityQuoteAccount: null, quoteMint: null, quoteTokenProgram: null })
    .instruction();
/**
 * The largest exact-quote-in buy on a brand new SOL curve that leaves it open,
 * found by simulating pump.fun's own instruction (nothing is sent).
 */
async function largestOpenBuy(): Promise<{ max: bigint; net: bigint }> {
  const kp = Keypair.generate();
  await mustSend(conn, "a fresh coin to measure on", [await createV2Ix(kp.publicKey, trader.publicKey)], [trader, kp], 800_000);
  const c = await curveOf(kp.publicKey);
  const net = (c.virtualQuote * c.realToken) / (c.virtualToken - c.realToken);
  const completes = async (spend: bigint) => {
    const ix = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint: kp.publicKey, spendableQuoteIn: bn(spend), minTokensOut: new BN(1) } as any);
    const s = await simulate(conn, [createAta(trader.publicKey, kp.publicKey, trader.publicKey), ix], trader.publicKey, [bondingCurveOf(kp.publicKey)]);
    assert.equal(s.err, null, `simulated buy of ${spend}: ${JSON.stringify(s.err)}\n${s.logs.slice(-6).join("\n")}`);
    return s.accounts[0]!.data[48] !== 0;
  };
  let lo = net / 2n; // open
  let hi = net * 2n; // complete
  assert.equal(await completes(lo), false);
  assert.equal(await completes(hi), true);
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (await completes(mid)) hi = mid;
    else lo = mid;
  }
  return { max: lo, net };
}
let openBuy: { max: bigint; net: bigint } | undefined;
const whale = Keypair.generate();
async function devBuyCap() {
  if (!openBuy) {
    openBuy = await largestOpenBuy();
    await airdrop(conn, whale.publicKey, 400);
  }
  return openBuy;
}
test("E2: a dev buy that would complete the curve fails with DevBuyCompletesCurve and the deposit is recoverable", async () => {
  const { max, net } = await devBuyCap();
  log(`E2: a fresh SOL curve costs ${net} lamports net to complete; the largest exact-in buy that leaves it open is ${max} (gross, ${((max - net) * 10_000n) / net} bps above net)`);
  const deposit = max + 1n;
  const { mint, seed } = await launch({ devBuy: deposit, launcher: whale, bind: "none" });
  assert.equal(big((await fetchVault(mint)).devBuyPendingAmount), deposit);
  await expectFail(conn, "dev_buy one lamport above the cap, min_tokens_out = 1", [await devBuyIx(mint, Q_SOL, 1n, 0n, seed, seed, whale.publicKey)], [whale], /DevBuyCompletesCurve/, 1_000_000);
  const c = await curveOf(mint);
  assert.equal(c.complete, false);
  assert.equal(c.realQuote, 0n, "the whole instruction was reverted");
  const v = await fetchVault(mint);
  assert.equal(v.active, false);
  assert.equal(big(v.devBuyPendingAmount), deposit, "the deposit is still the launcher's");
  const w0 = await bal(conn, whale.publicKey);
  const r = await mustSend(conn, "cancel_dev_buy", [await cancelDevBuyIx(mint, whale.publicKey)], [whale]);
  assert.equal((await bal(conn, whale.publicKey)) - w0, deposit - (await feeOf(r.signature!)), "the deposit came back in full");
  assert.equal(big((await fetchVault(mint)).devBuyPendingAmount), 0n);
  assert.equal(await bal(conn, inboxPda(mint)), INBOX_RESERVE);
});
test("E2b: a dev buy of exactly the cap succeeds and leaves the curve open", async () => {
  const { max } = await devBuyCap();
  const { mint } = await launch({ devBuy: max, launcher: whale });
  const c = await curveOf(mint);
  assert.equal(c.complete, false, "the curve is still open");
  const v = await fetchVault(mint);
  assert.equal(v.active, true);
  assert.equal(v.devBuyDone, true);
  assert.equal(big(v.devBuyPendingAmount), 0n);
  log(`E2b: dev buy of ${max} lamports bought ${big(v.devLockedTokens)} tokens; the curve has ${c.realToken} left`);
  assert.ok(c.realToken > 0n);
  await assertSolvent(mint, Q_SOL);
});

// ---- E3: pump.fun's text limits -----------------------------------------------------------
test("E3: pump.fun counts the name and the ticker in bytes: 32 and 13 land, 33 and 14 fail", async () => {
  const bytes = (s: string) => Buffer.byteLength(s, "utf8");
  const tryCreate = async (over: Record<string, string>) => {
    const kp = Keypair.generate();
    return send(conn, [await createV2Ix(kp.publicKey, trader.publicKey, Q_SOL, over)], [trader, kp], 800_000);
  };
  const code = (r: { error?: string; logs?: string[] }) => /custom program error: (0x[0-9a-f]+)/i.exec(`${r.error}\n${(r.logs ?? []).join("\n")}`)?.[1] ?? "none";
  const name32 = "é".repeat(16); // 16 characters, 32 bytes
  const name33 = "€".repeat(11); // 11 characters, 33 bytes
  const name32chars = "é".repeat(17); // 17 characters, 34 bytes: under 32 characters, over 32 bytes
  assert.deepEqual([bytes(name32), bytes(name33), bytes(name32chars)], [32, 33, 34]);
  const a = await tryCreate({ name: name32 });
  assert.ok(a.ok, `a 32-byte name lands: ${a.error}`);
  const b = await tryCreate({ name: name33 });
  assert.equal(b.ok, false, "a 33-byte name of 11 characters is refused: the limit is in bytes");
  const c = await tryCreate({ name: name32chars });
  assert.equal(c.ok, false);
  const sym13 = "é".repeat(6) + "A"; // 7 characters, 13 bytes
  const sym14 = "é".repeat(7); // 7 characters, 14 bytes
  assert.deepEqual([bytes(sym13), bytes(sym14)], [13, 14]);
  const d = await tryCreate({ symbol: sym13 });
  assert.ok(d.ok, `a 13-byte ticker lands: ${d.error}`);
  const e = await tryCreate({ symbol: sym14 });
  assert.equal(e.ok, false, "a 14-byte ticker is refused");
  log(`E3: pump.fun error for a 33-byte name: ${code(b)} (${parseInt(code(b), 16)}); for a 14-byte ticker: ${code(e)} (${parseInt(code(e), 16)})`);
  assert.equal(parseInt(code(b), 16), 6043, "NameTooLong");
});
