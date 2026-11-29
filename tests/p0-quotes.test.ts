// P0: what @bop/sdk tells a wallet, checked against the real pump.fun programs
// (growth plan section 11, WP20; design-p0-compat E4 to E7). Runs in the
// version 2 group on the patched-admin test bed. LOCAL VALIDATOR ONLY:
// helpers.localConnection refuses anything else.
//
//   E4   a launch, the vault's dev buy, a wallet buy and a wallet sale in ONE
//        transaction with pump.fun's first-slot fee at 500 bps: the SDK's
//        taxed quotes against what the program did (SOL and USDC)
//   E4b  the same trades in a later slot: untaxed, and equal to the plain quote
//   E5   getPendingCreatorFees against what collect and collect_amm book
//   E6   parseTradeEvents rows against the wallet's real balance change, and
//        where pump.fun's buyback slice sits
//   E7   checkPumpCompat on this validator
//
// The first-slot fee is 0 in the snapshot. This file switches it on with
// pump.fun's own admin instruction `set_block0_tax_bps` (the admin is a local
// test key on this bed) and puts the old rate back when it is done, so the
// files that run after it see the bed they expect.
//
// MEASURED (local validator, mainnet snapshot of 2026-11-28, test build of
// bop_vault; nothing here was run on devnet or mainnet):
//  - E4: coins received and quote received equal quoteBuy / quoteSell made
//    with `assumeCreationSlot`, to the base unit, on SOL and on USDC. The
//    vault's dev buy in the same transaction pays a first-slot fee of 0.
//  - E4: pump.fun rounds every fee UP on the amount that reaches (buy) or
//    leaves (sale) the curve, and `block0_fee` is the difference of two such
//    fees: ceil(x * (protocol + block0) / 10000) - ceil(x * protocol / 10000).
//    The quote's `feeProtocol` and `feeBlock0` round down, so each reads the
//    event's figure or one base unit under it, never above.
//  - E4: on a USDC coin, a launch with the vault's dev buy AND a wallet buy in
//    one transaction sits at the runtime's limit of 64 instructions per
//    transaction, inner ones counted. On a bed where pump.fun's fee recipient
//    had no USDC account yet it was refused (MaxInstructionTraceLengthExceeded);
//    once that account existed it fitted. So the USDC case launches without a
//    dev buy, and one test below only prints which way it went this time.
//  - E5: the total equals FeesCollected.amount + FeesCollected.dust before a
//    collect, and equals that dust (0 to 2 base units here) afterwards.
//  - E6: `buyback_fee` is INSIDE `fee` on the curve and inside `protocol_fee`
//    on PumpSwap: half of it at today's rate of 5000 bps. A wallet pays
//    quote_amount + fee + creator_fee and nothing on top.
//  - E6: PumpSwap's `buy_exact_quote_in_v2` (the buy @bop/sdk builds) writes
//    what the wallet paid into `quote_amount_in` and the amount after all fees
//    into `user_quote_amount_in`; `buy_v2` writes them the other way round.
//    parseTradeEvents used to read `user_quote_amount_in` only, so its pool
//    buy row was short by the three fees for the first instruction. The SDK
//    now takes the larger of the two fields and the last E6 test holds it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as anchor from "@coral-xyz/anchor";
import {
  AccountInfo,
  AddressLookupTableAccount,
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  VersionedTransactionResponse,
} from "@solana/web3.js";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import * as sdk from "@bop/sdk";
import { PROGRAM_ID, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID, ROOT, airdrop, bondingCurveOf, inboxPda, mustSend, sleep, tokenBalance } from "./helpers";
import {
  GLOBAL_PDA, Q_SOL, Q_USDC, SOL, USD, Quote, activateIx, ata, big, bn, collectAmmIx, collectIx, completeCurve, conn, cranker, createAta, createV2Ix, devBuyIx, eventOf, feeRecipientWallet, initVaultIx,
  migrate, mintQuote, poolOf, pumpAdmin, setupPlatform, split, trader,
} from "./v2-helpers";

const TAX_BPS = 500n;
const log = (s: string) => console.log(`      ${s}`);
// The SDK is built against its own copy of @solana/web3.js: the classes are the
// same code, but TypeScript treats them as different types.
const sdkConn = conn as any;
const key = (k: PublicKey) => k as any;

// ---- pump.fun's own definitions, from the vendored official IDLs -----------------
const readIdl = (name: string) => JSON.parse(fs.readFileSync(path.join(ROOT, "packages", "sdk", "idl", "pump", `${name}.json`), "utf8"));
const pumpIdl = readIdl("pump");
const ammIdl = readIdl("pump_amm");
const pumpEvents = new anchor.BorshEventCoder(pumpIdl);
const ammEvents = new anchor.BorshEventCoder(ammIdl);
const EVENT_IX_TAG = Buffer.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
const pumpEventAuthority = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], PUMP_PROGRAM_ID)[0];

/** Every pump.fun and PumpSwap event of a transaction, decoded here (not by the SDK) so the SDK's rows have something to be checked against. */
function rawEvents(tx: VersionedTransactionResponse): { name: string; d: Record<string, any> }[] {
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta!.loadedAddresses ?? undefined });
  const out: { name: string; d: Record<string, any> }[] = [];
  for (const group of tx.meta!.innerInstructions ?? []) {
    for (const ix of group.instructions) {
      const program = keys.get(ix.programIdIndex)!;
      const coder = program.equals(PUMP_PROGRAM_ID) ? pumpEvents : program.equals(PUMP_AMM_PROGRAM_ID) ? ammEvents : null;
      if (!coder) continue;
      const data = Buffer.from(anchor.utils.bytes.bs58.decode(ix.data));
      if (data.length < 16 || !data.subarray(0, 8).equals(EVENT_IX_TAG)) continue;
      const e = coder.decode(data.subarray(8).toString("base64"));
      if (e) out.push({ name: e.name, d: e.data as Record<string, any> });
    }
  }
  return out;
}
const n = (v: any): bigint => BigInt(v.toString());

function setBlock0Ix(bps: bigint): TransactionInstruction {
  const def = pumpIdl.instructions.find((i: any) => i.name === "set_block0_tax_bps");
  assert.ok(def, "the vendored IDL has set_block0_tax_bps");
  const arg = Buffer.alloc(8);
  arg.writeBigUInt64LE(bps);
  return new TransactionInstruction({
    programId: PUMP_PROGRAM_ID,
    keys: [
      { pubkey: GLOBAL_PDA, isSigner: false, isWritable: true },
      { pubkey: pumpAdmin.publicKey, isSigner: true, isWritable: true },
      { pubkey: pumpEventAuthority, isSigner: false, isWritable: false },
      { pubkey: PUMP_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from(def.discriminator), arg]),
  });
}
const liveBlock0 = async () => (await sdk.getBlock0Tax(sdkConn)).bps;

// ---- one transaction through one lookup table, simulated and sent ----------------
async function makeTable(ixs: TransactionInstruction[], signers: PublicKey[]): Promise<AddressLookupTableAccount> {
  const skip = new Set(signers.map((s) => s.toBase58()));
  const addrs = new Map<string, PublicKey>();
  for (const ix of ixs) {
    addrs.set(ix.programId.toBase58(), ix.programId);
    for (const k of ix.keys) if (!skip.has(k.pubkey.toBase58())) addrs.set(k.pubkey.toBase58(), k.pubkey);
  }
  const [createIx, table] = AddressLookupTableProgram.createLookupTable({ authority: cranker.publicKey, payer: cranker.publicKey, recentSlot: await conn.getSlot("finalized") });
  await mustSend(conn, "create lookup table", [createIx], [cranker]);
  const list = [...addrs.values()];
  for (let i = 0; i < list.length; i += 20) {
    await mustSend(conn, "extend lookup table", [AddressLookupTableProgram.extendLookupTable({ lookupTable: table, authority: cranker.publicKey, payer: cranker.publicKey, addresses: list.slice(i, i + 20) })], [cranker]);
  }
  const start = await conn.getSlot("confirmed");
  while ((await conn.getSlot("confirmed")) < start + 2) await sleep(200);
  const alt = (await conn.getAddressLookupTable(table)).value;
  assert.ok(alt, "the lookup table is readable");
  return alt!;
}
const CU = 1_400_000;
async function v0(ixs: TransactionInstruction[], payer: PublicKey, alt: AddressLookupTableAccount) {
  const bh = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: bh.blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: CU }), ...ixs] }).compileToV0Message([alt]);
  return { tx: new VersionedTransaction(msg), bh };
}
type Infos = Map<string, AccountInfo<Buffer> | null>;
/** Simulates and returns the accounts as they would be afterwards. Nothing is sent. */
async function simulateV0(label: string, ixs: TransactionInstruction[], payer: PublicKey, alt: AddressLookupTableAccount, addresses: PublicKey[]) {
  const { tx } = await v0(ixs, payer, alt);
  const r = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: addresses.map((a) => a.toBase58()) } });
  if (r.value.err) throw new Error(`${label}: simulation failed: ${JSON.stringify(r.value.err)}\n${(r.value.logs ?? []).slice(-25).join("\n")}`);
  const infos: Infos = new Map();
  addresses.forEach((a, i) => {
    const s = r.value.accounts?.[i];
    infos.set(a.toBase58(), s ? { lamports: s.lamports, data: Buffer.from(s.data[0], "base64"), owner: new PublicKey(s.owner), executable: s.executable, rentEpoch: s.rentEpoch } : null);
  });
  return { infos, slot: r.context.slot, units: r.value.unitsConsumed ?? 0 };
}
async function sendV0(label: string, ixs: TransactionInstruction[], payer: Keypair, signers: Keypair[], alt: AddressLookupTableAccount) {
  const { tx, bh } = await v0(ixs, payer.publicKey, alt);
  tx.sign(signers);
  const bytes = tx.serialize().length;
  const signature = await conn.sendTransaction(tx);
  const conf = await conn.confirmTransaction({ signature, ...bh }, "confirmed");
  const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (conf.value.err || !t) throw new Error(`${label} failed: ${JSON.stringify(conf.value.err)}\n${(t?.meta?.logMessages ?? []).slice(-25).join("\n")}`);
  return { signature, t, bytes };
}
/**
 * The local connection, except that the given accounts read as a simulation
 * left them. This is how a quote is made for a trade that rides in the launch
 * transaction itself, before the coin exists on chain.
 */
function overlay(infos: Infos, slot: number): any {
  const pick = (k: PublicKey, real: AccountInfo<Buffer> | null) => (infos.has(k.toBase58()) ? infos.get(k.toBase58())! : real);
  return new Proxy(conn, {
    get(target, prop) {
      if (prop === "getAccountInfo") return async (k: PublicKey, c?: any) => pick(k, await target.getAccountInfo(k, c));
      if (prop === "getMultipleAccountsInfo") return async (ks: PublicKey[], c?: any) => (await target.getMultipleAccountsInfo(ks, c)).map((real, i) => pick(ks[i], real));
      if (prop === "getMultipleAccountsInfoAndContext")
        return async (ks: PublicKey[], c?: any) => ({ context: { slot }, value: (await target.getMultipleAccountsInfo(ks, c)).map((real, i) => pick(ks[i], real)) });
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

/** The same accounts with the curve's created_at_slot set to 0: the coin as a later slot sees it. */
function longAgo(infos: Infos, curveKey: PublicKey): Infos {
  const copy: Infos = new Map(infos);
  const c = infos.get(curveKey.toBase58())!;
  const data = Buffer.from(c.data);
  data.writeBigUInt64LE(0n, 166);
  copy.set(curveKey.toBase58(), { ...c, data });
  return copy;
}

// ---- wallets and balances -----------------------------------------------------------
async function fundedWallet(sol = 100) {
  const k = Keypair.generate();
  await airdrop(conn, k.publicKey, sol);
  return k;
}
const txOf = async (signature: string) => (await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))!;
/** What a transaction did to one wallet's holding of the quote: lamports with the network fee added back, or its token account. Positive = received. */
function quoteDelta(t: VersionedTransactionResponse, wallet: PublicKey, q: Quote): bigint {
  const keys = t.transaction.message.getAccountKeys({ accountKeysFromLookups: t.meta!.loadedAddresses ?? undefined });
  if (q.kind === 0) {
    let i = -1;
    for (let j = 0; j < keys.length; j++) if (keys.get(j)!.equals(wallet)) i = j;
    assert.ok(i >= 0, "the wallet is in the transaction");
    const d = BigInt(t.meta!.postBalances[i]) - BigInt(t.meta!.preBalances[i]);
    return i === 0 ? d + BigInt(t.meta!.fee) : d;
  }
  const of = (list: { owner?: string; mint: string; uiTokenAmount: { amount: string } }[] | null | undefined) => BigInt(list?.find((b) => b.owner === wallet.toBase58() && b.mint === q.mint.toBase58())?.uiTokenAmount.amount ?? "0");
  return of(t.meta!.postTokenBalances) - of(t.meta!.preTokenBalances);
}
async function signAndSend(label: string, built: { transaction: any }, signer: Keypair) {
  const tx: VersionedTransaction = built.transaction;
  tx.sign([signer]);
  const signature = await conn.sendRawTransaction(tx.serialize());
  const bh = await conn.getLatestBlockhash("confirmed");
  const conf = await conn.confirmTransaction({ signature, ...bh }, "confirmed");
  const t = await txOf(signature);
  if (conf.value.err) throw new Error(`${label} failed: ${JSON.stringify(conf.value.err)}\n${(t?.meta?.logMessages ?? []).slice(-25).join("\n")}`);
  return { signature, t };
}
const curveRaw = async (mint: PublicKey) => {
  const d = (await conn.getAccountInfo(bondingCurveOf(mint), "confirmed"))!.data;
  return { creatorFee: d.readBigUInt64LE(125), protocolFees: d.readBigUInt64LE(133), createdAtSlot: d.readBigUInt64LE(166), exempt: new PublicKey(d.subarray(174, 206)), realQuote: d.readBigUInt64LE(32) };
};

// ---- set-up -------------------------------------------------------------------------------
let rateBefore = 0n;
let fingerprintAtOldRate: string | null = null;
before(async () => {
  await setupPlatform();
  rateBefore = await liveBlock0();
  fingerprintAtOldRate = (await sdk.checkPumpCompat(sdkConn)).configFingerprint;
  if (rateBefore !== TAX_BPS) await mustSend(conn, "pump.fun set_block0_tax_bps (admin, local test key)", [setBlock0Ix(TAX_BPS)], [pumpAdmin]);
  assert.equal(await liveBlock0(), TAX_BPS, "the first-slot fee is on");
  log(`pump.fun's first-slot fee on this validator: ${rateBefore} bps in the snapshot, ${TAX_BPS} bps for this file`);
});
after(async () => {
  if (rateBefore !== TAX_BPS) await mustSend(conn, "pump.fun set_block0_tax_bps (back to the snapshot's rate)", [setBlock0Ix(rateBefore)], [pumpAdmin]);
  assert.equal(await liveBlock0(), rateBefore);
});

const RULES = { splits: [split(5000, 3000, 2000), split(1000, 1000, 8000)] as any };
const ceilBps = (x: bigint, bps: bigint) => (x * bps + 9_999n) / 10_000n;
type CoinName = "sol" | "usdc";
const unit = (q: Quote) => (q.kind === 0 ? "lamports" : "USDC base units");

// ---- E4 -------------------------------------------------------------------------------------
interface Launched {
  mint: PublicKey;
  q: Quote;
  owner: Keypair;
  /** The amount of the wallet buy, in quote units. */
  buyIn: bigint;
  creationSignature: string;
  creation: VersionedTransactionResponse;
  /** The wallet's quote token balance change over the creation transaction (token quotes only). */
  creationWalletDelta: bigint | null;
}
const coins: Partial<Record<CoinName, Launched>> = {};
const coin = (name: CoinName): Launched => {
  const c = coins[name];
  assert.ok(c, `E4 ${name} ran first`);
  return c!;
};

async function launchWithOwnTrades(q: Quote, withDevBuy: boolean): Promise<Launched> {
  const owner = await fundedWallet();
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const inbox = inboxPda(mint);
  const devBuy = !withDevBuy ? 0n : q.kind === 0 ? SOL(0.5) : USD(50);
  const buyIn = q.kind === 0 ? SOL(1) : USD(100);
  if (q.kind !== 0) await mintQuote(q, owner.publicKey, devBuy + buyIn);
  const quoteArgs = q.kind === 0 ? {} : { quoteMint: q.mint, quoteTokenProgram: q.program };
  const opts = { quote: q, rules: RULES, devBuy, launcher: owner };

  // The wallet's trades are the instructions @bop/sdk's buildBuyTransaction and
  // buildSellTransaction send; here they ride in the launch transaction.
  const rawBuy = (minTokensOut: bigint) => PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: owner.publicKey, mint, spendableQuoteIn: bn(buyIn), minTokensOut: bn(minTokensOut), ...quoteArgs } as any);
  const rawSell = (tokens: bigint, minQuoteOut: bigint) => PUMP_SDK.getSellV3InstructionRaw({ user: owner.publicKey, mint, amount: bn(tokens), quoteAmount: bn(minQuoteOut), ...quoteArgs } as any);

  const create = [await initVaultIx(mint, opts), await createV2Ix(mint, owner.publicKey, q)];
  const probeBuy = await rawBuy(1n);
  const recipient = await feeRecipientWallet(q, probeBuy.keys[13].pubkey, "curve");
  const own = [createAta(owner.publicKey, mint, owner.publicKey), ...(recipient.length ? [createAta(owner.publicKey, q.mint, recipient[0].pubkey, q.program)] : [])];
  const bindIx = (seed: bigint) => (withDevBuy ? devBuyIx(mint, q, 1n, 0n, seed, seed, owner.publicKey) : activateIx(mint, q, seed, seed, null));
  const alt = await makeTable([...create, await bindIx(1n), ...own, probeBuy, await rawSell(1n, 1n)], [owner.publicKey, mint]);
  const curveKey = bondingCurveOf(mint);
  const watch = [curveKey, ata(mint, curveKey), mint];
  // The seed pump.fun gives a new curve on this quote, read from a simulated create.
  const sim0 = await simulateV0("create", create, owner.publicKey, alt, [curveKey]);
  const seed = sim0.infos.get(curveKey.toBase58())!.data.readBigUInt64LE(142);
  const launchIxs = [...create, await bindIx(seed), ...own];

  // 1. The buy is quoted from the curve as the launch (and the dev buy) leave it.
  const sim1 = await simulateV0("launch", launchIxs, owner.publicKey, alt, watch);
  const state1 = await sdk.getTradeState(overlay(sim1.infos, sim1.slot), key(mint), key(owner.publicKey), { assumeCreationSlot: true });
  assert.equal(state1.venue, "curve");
  assert.ok(state1.block0, "the curve carries the first-slot fields");
  assert.equal(state1.block0!.bps, TAX_BPS);
  assert.equal(state1.block0!.applies, true, "a wallet buy in the creation slot is in scope, the launcher's own wallet included");
  assert.equal(state1.block0!.exemptCreator.toBase58(), inbox.toBase58(), "only the vault's inbox is exempt");
  const exemptState = await sdk.getTradeState(overlay(sim1.infos, sim1.slot), key(mint), key(inbox), { assumeCreationSlot: true });
  assert.equal(exemptState.block0!.applies, false, "the inbox itself is not in scope");
  const untaxedState = await sdk.getTradeState(overlay(longAgo(sim1.infos, curveKey), sim1.slot), key(mint), key(owner.publicKey));
  assert.equal(untaxedState.block0!.applies, false, "the same curve seen from a later slot is not in scope");
  const base = untaxedState.fees!;
  assert.equal(state1.fees!.protocolBps, base.protocolBps + TAX_BPS, "the rate is inside the protocol rate of the taxed state");
  assert.equal(state1.fees!.creatorBps, base.creatorBps, "the creator rate is untouched");
  const qb = sdk.quoteBuy(state1, buyIn);
  const qbUntaxed = sdk.quoteBuy(untaxedState, buyIn);
  assert.ok(qb.tokensOut < qbUntaxed.tokensOut, "the taxed quote buys fewer coins than the untaxed one");

  // 2. The sale is quoted from the curve as that buy leaves it.
  const sim2 = await simulateV0("launch + wallet buy", [...launchIxs, await rawBuy(qb.minTokensOut)], owner.publicKey, alt, watch);
  const state2 = await sdk.getTradeState(overlay(sim2.infos, sim2.slot), key(mint), key(owner.publicKey), { assumeCreationSlot: true });
  const sellTokens = qb.tokensOut / 2n;
  const qs = sdk.quoteSell(state2, sellTokens);
  const qsUntaxed = sdk.quoteSell(await sdk.getTradeState(overlay(longAgo(sim2.infos, curveKey), sim2.slot), key(mint), key(owner.publicKey)), sellTokens);
  assert.ok(qs.quoteOut < qsUntaxed.quoteOut, "the taxed quote pays out less than the untaxed one");

  // 3. All of it in one transaction.
  const ixs = [...launchIxs, await rawBuy(qb.minTokensOut), await rawSell(sellTokens, qs.minQuoteOut)];
  const sent = await sendV0("launch, wallet buy and wallet sale in one transaction", ixs, owner, [owner, mintKp], alt);
  const t = sent.t;
  const c = await curveRaw(mint);
  assert.equal(c.createdAtSlot, BigInt(t.slot), "the trades landed in the coin's creation slot");
  assert.equal(c.exempt.toBase58(), inbox.toBase58());

  const raw = rawEvents(t).filter((e) => e.name === "TradeEvent").map((e) => e.d);
  const rows = sdk.parseTradeEvents(t as any, sent.signature, { mint: key(mint) });
  assert.equal(rows.length, withDevBuy ? 3 : 2, "the curve trades: the vault's dev buy (when there is one), the wallet's buy, the wallet's sale");
  assert.equal(raw.length, rows.length);
  const [buyRow, sellRow] = rows.slice(-2);
  const [buyRaw, sellRaw] = raw.slice(-2);
  const name = q.kind === 0 ? "SOL" : "USDC";
  log(`${name} launch transaction: ${sent.bytes} bytes, ${t.meta!.computeUnitsConsumed} compute units, slot ${t.slot} (${unit(q)} below)`);

  // the vault's dev buy pays nothing
  if (withDevBuy) {
    const devRow = rows[0];
    const devRaw = raw[0];
    assert.equal(devRow.trader!.toBase58(), inbox.toBase58());
    assert.equal(devRow.side, "buy");
    assert.equal(devRow.feeBlock0, 0n, "the vault's dev buy pays no first-slot fee");
    assert.equal(n(devRaw.block0_fee), 0n);
    assert.equal(n(devRaw.fee_basis_points), base.protocolBps, "and it is charged the plain protocol rate");
    const model = sdk.block0BuyFees({ protocolBps: base.protocolBps, creatorBps: base.creatorBps, block0Bps: TAX_BPS, lamports: devBuy }).exempt;
    assert.deepEqual([model.netLamports, model.protocolFee, model.creatorFee], [n(devRaw.quote_amount), n(devRaw.fee), n(devRaw.creator_fee)], "block0BuyFees' exempt side is the dev buy the program made");
    log(`  dev buy (inbox): spent ${devBuy}, fee rate ${n(devRaw.fee_basis_points)} bps, fee ${devRow.feeProtocol}, block0_fee ${devRow.feeBlock0}`);
  }

  // the wallet's buy
  assert.equal(buyRow.trader!.toBase58(), owner.publicKey.toBase58());
  assert.equal(buyRow.side, "buy");
  assert.equal(n(buyRaw.fee_basis_points), base.protocolBps + TAX_BPS, "the program charged the protocol rate plus the first-slot rate");
  assert.equal(buyRow.tokenAmount, qb.tokensOut, "coins received equal quoteBuy");
  assert.equal(await tokenBalance(conn, ata(mint, owner.publicKey)), qb.tokensOut - sellTokens, "the wallet holds what it bought less what it sold");
  const buyNet = n(buyRaw.quote_amount);
  assert.equal(buyNet + n(buyRaw.fee) + n(buyRaw.creator_fee), buyIn, "the buy spent exactly the amount quoted for, fees included");
  assert.equal(buyRow.quoteAmount, buyIn);
  assert.equal(n(buyRaw.fee), ceilBps(buyNet, base.protocolBps + TAX_BPS), "fee = ceil(net x rate)");
  assert.equal(buyRow.feeBlock0, ceilBps(buyNet, base.protocolBps + TAX_BPS) - ceilBps(buyNet, base.protocolBps), "block0_fee = the fee at the taxed rate less the fee at the plain rate");
  assert.ok(buyRow.feeBlock0 > 0n);
  const model = sdk.block0BuyFees({ protocolBps: base.protocolBps, creatorBps: base.creatorBps, block0Bps: TAX_BPS, lamports: buyIn }).taxed;
  assert.deepEqual([model.netLamports, model.protocolFee, model.creatorFee], [buyNet, n(buyRaw.fee), n(buyRaw.creator_fee)], "block0BuyFees' taxed side is the buy the program made");
  // the quote's fee figures round down where the program rounds up
  for (const [what, quoted, charged] of [["feeBlock0", qb.feeBlock0, buyRow.feeBlock0], ["feeProtocol", qb.feeProtocol, buyRow.feeProtocol], ["feeCreator", qb.feeCreator, buyRow.feeCreator]] as const)
    assert.ok(charged - quoted === 0n || charged - quoted === 1n, `buy ${what}: quoted ${quoted}, charged ${charged}`);
  log(`  wallet buy:  paid ${buyRow.quoteAmount}; coins ${buyRow.tokenAmount} = quoted ${qb.tokensOut} (a later-slot quote would say ${qbUntaxed.tokensOut}); fee ${buyRow.feeProtocol} at ${n(buyRaw.fee_basis_points)} bps (quoted ${qb.feeProtocol}), of which block0_fee ${buyRow.feeBlock0} (quoted ${qb.feeBlock0})`);

  // the wallet's sale
  assert.equal(sellRow.trader!.toBase58(), owner.publicKey.toBase58());
  assert.equal(sellRow.side, "sell");
  assert.equal(sellRow.tokenAmount, sellTokens);
  assert.equal(n(sellRaw.fee_basis_points), base.protocolBps + TAX_BPS);
  const gross = n(sellRaw.quote_amount);
  assert.equal(sellRow.quoteAmount, gross - n(sellRaw.fee) - n(sellRaw.creator_fee));
  assert.equal(sellRow.quoteAmount, qs.quoteOut, "quote received equals quoteSell");
  assert.equal(n(sellRaw.fee), ceilBps(gross, base.protocolBps + TAX_BPS), "fee = ceil(gross x rate)");
  assert.equal(sellRow.feeBlock0, ceilBps(gross, base.protocolBps + TAX_BPS) - ceilBps(gross, base.protocolBps), "the same rule on the sale");
  assert.ok(sellRow.feeBlock0 > 0n);
  for (const [what, quoted, charged] of [["feeBlock0", qs.feeBlock0, sellRow.feeBlock0], ["feeProtocol", qs.feeProtocol, sellRow.feeProtocol], ["feeCreator", qs.feeCreator, sellRow.feeCreator]] as const)
    assert.ok(charged - quoted === 0n || charged - quoted === 1n, `sale ${what}: quoted ${quoted}, charged ${charged}`);
  log(`  wallet sale: received ${sellRow.quoteAmount} = quoted ${qs.quoteOut} (a later-slot quote would say ${qsUntaxed.quoteOut}); fee ${sellRow.feeProtocol} (quoted ${qs.feeProtocol}), of which block0_fee ${sellRow.feeBlock0} (quoted ${qs.feeBlock0})`);

  // On a token quote the wallet's own balance says the same thing.
  let creationWalletDelta: bigint | null = null;
  if (q.kind !== 0) {
    creationWalletDelta = quoteDelta(t, owner.publicKey, q);
    assert.equal(creationWalletDelta, -devBuy - buyIn + qs.quoteOut, "the wallet's USDC moved by the dev buy, the buy and the quoted sale, and nothing else");
  }

  return { mint, q, owner, buyIn, creationSignature: sent.signature, creation: t, creationWalletDelta };
}

test("E4 SOL: launch, the vault's dev buy, a wallet buy and a wallet sale in one transaction at 500 bps equal the SDK's creation-slot quotes", async () => {
  coins.sol = await launchWithOwnTrades(Q_SOL, true);
});
test("E4 USDC, printed only: whether a launch with the vault's dev buy and a wallet buy fits in one transaction", async () => {
  const q = Q_USDC;
  const owner = await fundedWallet();
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  await mintQuote(q, owner.publicKey, USD(150));
  const buy = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: owner.publicKey, mint, spendableQuoteIn: bn(USD(100)), minTokensOut: bn(1n), quoteMint: q.mint, quoteTokenProgram: q.program } as any);
  const recipient = await feeRecipientWallet(q, buy.keys[13].pubkey, "curve");
  const create = [await initVaultIx(mint, { quote: q, rules: RULES, devBuy: USD(50), launcher: owner }), await createV2Ix(mint, owner.publicKey, q)];
  const own = [createAta(owner.publicKey, mint, owner.publicKey), ...(recipient.length ? [createAta(owner.publicKey, q.mint, recipient[0].pubkey, q.program)] : [])];
  const alt = await makeTable([...create, await devBuyIx(mint, q, 1n, 0n, 1n, 1n, owner.publicKey), ...own, buy], [owner.publicKey, mint]);
  const curveKey = bondingCurveOf(mint);
  const seed = (await simulateV0("create", create, owner.publicKey, alt, [curveKey])).infos.get(curveKey.toBase58())!.data.readBigUInt64LE(142);
  const { tx } = await v0([...create, await devBuyIx(mint, q, 1n, 0n, seed, seed, owner.publicKey), ...own, buy], owner.publicKey, alt);
  const r = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  log(`USDC launch + dev buy + wallet buy, simulated only: ${r.value.err ? `refused, ${JSON.stringify(r.value.err)}` : `fits, ${r.value.unitsConsumed} compute units`}`);
});
test("E4 USDC: launch, a wallet buy and a wallet sale in one transaction at 500 bps equal the SDK's creation-slot quotes", async () => {
  coins.usdc = await launchWithOwnTrades(Q_USDC, false);
});

// ---- E4b ------------------------------------------------------------------------------------
interface Measured {
  coin: CoinName;
  venue: "curve" | "pool";
  signature: string;
  t: VersionedTransactionResponse;
  /** The wallet's real change in the quote over the transaction (positive = received), network fee left out. */
  walletDelta: bigint;
  curveBefore?: Awaited<ReturnType<typeof curveRaw>>;
  curveAfter?: Awaited<ReturnType<typeof curveRaw>>;
}
const measured: Record<string, Measured> = {};

async function laterSlotTrades(name: CoinName) {
  const { mint, q, owner, buyIn, creation } = coin(name);
  if (q.kind !== 0) await mintQuote(q, owner.publicKey, buyIn);
  while ((await conn.getSlot("confirmed")) <= creation.slot) await sleep(200);
  const state = await sdk.getTradeState(sdkConn, key(mint), key(owner.publicKey));
  assert.equal(state.block0!.bps, TAX_BPS, "the rate is still set");
  assert.equal(state.block0!.createdAtSlot, BigInt(creation.slot));
  assert.equal(state.block0!.applies, false, "one slot later nobody is in scope");
  const taxed = sdk.quoteBuy(await sdk.getTradeState(sdkConn, key(mint), key(owner.publicKey), { assumeCreationSlot: true }), buyIn);

  // the buy, built and simulated by the SDK
  const held0 = await tokenBalance(conn, ata(mint, owner.publicKey));
  const curve0 = await curveRaw(mint);
  const builtBuy = await sdk.buildBuyTransaction({ connection: sdkConn, user: key(owner.publicKey), mint: key(mint), quoteIn: buyIn });
  assert.equal(builtBuy.venue, "curve");
  assert.equal(builtBuy.quote.feeBlock0, 0n);
  assert.equal(builtBuy.quote.tokensOut, sdk.quoteBuy(state, buyIn).tokensOut, "the transaction is built on the plain quote");
  assert.ok(builtBuy.quote.tokensOut > taxed.tokensOut, "and that quote is better than the creation-slot one");
  const buy = await signAndSend("later-slot buy (SDK)", builtBuy, owner);
  const curve1 = await curveRaw(mint);
  const [buyRow] = sdk.parseTradeEvents(buy.t as any, buy.signature, { mint: key(mint) });
  const got = (await tokenBalance(conn, ata(mint, owner.publicKey))) - held0;
  assert.equal(got, builtBuy.quote.tokensOut, "coins received equal the plain quote");
  assert.equal(buyRow.tokenAmount, got);
  assert.equal(buyRow.feeBlock0, 0n, "no first-slot fee one slot later");
  measured[`${name} curve buy`] = { coin: name, venue: "curve", signature: buy.signature, t: buy.t, walletDelta: quoteDelta(buy.t, owner.publicKey, q), curveBefore: curve0, curveAfter: curve1 };

  // and the sale of half of it
  const sellTokens = got / 2n;
  const builtSell = await sdk.buildSellTransaction({ connection: sdkConn, user: key(owner.publicKey), mint: key(mint), tokensIn: sellTokens });
  assert.equal(builtSell.quote.feeBlock0, 0n);
  const sell = await signAndSend("later-slot sale (SDK)", builtSell, owner);
  const curve2 = await curveRaw(mint);
  const [sellRow] = sdk.parseTradeEvents(sell.t as any, sell.signature, { mint: key(mint) });
  const received = quoteDelta(sell.t, owner.publicKey, q);
  assert.equal(received, builtSell.quote.quoteOut, "quote received equals the plain quote");
  assert.equal(sellRow.feeBlock0, 0n);
  measured[`${name} curve sale`] = { coin: name, venue: "curve", signature: sell.signature, t: sell.t, walletDelta: received, curveBefore: curve1, curveAfter: curve2 };
  log(`${name} one slot later: bought ${got} coins (plain quote ${builtBuy.quote.tokensOut}, creation-slot quote ${taxed.tokensOut}); sold ${sellTokens} for ${received} (plain quote ${builtSell.quote.quoteOut})`);
}
test("E4b SOL: the same trades one slot later are untaxed and equal the plain quote", () => laterSlotTrades("sol"));
test("E4b USDC: the same on the USDC coin", () => laterSlotTrades("usdc"));

// ---- E5 --------------------------------------------------------------------------------------
/** The vault's rounding dust: what a split of the fees cannot book. A handful of base units at most. */
const DUST_LIMIT = 8n;
const pending = (mint: PublicKey) => sdk.getPendingCreatorFees(sdkConn, key(PROGRAM_ID), key(mint));
const show = (p: Awaited<ReturnType<typeof pending>>) =>
  `on curve ${p.onCurve}, in pool ${p.inPool}, pump.fun creator vault ${p.inPumpCreatorVault}, PumpSwap creator vault ${p.inAmmCreatorVault}, unbooked on inbox ${p.unbookedOnInbox}, total ${p.total}`;
const sumOf = (p: Awaited<ReturnType<typeof pending>>) => p.onCurve + p.inPool + p.inPumpCreatorVault + p.inAmmCreatorVault + p.unbookedOnInbox;
const pumpSweepIx = (mint: PublicKey, q: Quote) =>
  PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint, creator: inboxPda(mint), quoteMint: q.mint, ...(q.kind === 0 ? {} : { quoteTokenProgram: q.program }) } as any);

async function pendingOnCurve(name: CoinName) {
  const { mint, q } = coin(name);
  const p0 = await pending(mint);
  log(`${name} after the v3 curve trades: ${show(p0)}`);
  assert.equal(p0.onCurve, (await curveRaw(mint)).creatorFee, "onCurve is BondingCurve.creator_fee");
  assert.ok(p0.onCurve > 0n, "v3 trades park the creator fee on the curve");
  assert.equal(p0.inPool, 0n);
  assert.equal(p0.total, sumOf(p0));
  // pump.fun's sweep on its own moves the fee into its creator vault: the total must not move
  await mustSend(conn, "pump.fun sweep_creator_fee alone", [await pumpSweepIx(mint, q)], [cranker], 400_000);
  const p1 = await pending(mint);
  log(`${name} after pump.fun's sweep alone: ${show(p1)}`);
  assert.equal(p1.onCurve, 0n);
  assert.equal(p1.inPumpCreatorVault, p0.inPumpCreatorVault + p0.onCurve, "the swept fee is counted in pump.fun's creator vault");
  assert.equal(p1.total, p0.total, "a sweep moves the fee, it does not change the total");
  const r = await mustSend(conn, "collect", [await collectIx(mint, q)], [cranker], 800_000);
  const e = eventOf(r.logs, "feescollected");
  const [amount, dust] = [big(e.data.amount), big(e.data.dust)];
  const p2 = await pending(mint);
  log(`${name} collect: FeesCollected.amount ${amount}, dust ${dust}; afterwards: ${show(p2)}`);
  assert.equal(p1.total, amount + dust, "the total before is what collect found: FeesCollected.amount plus its rounding dust");
  assert.ok(dust < DUST_LIMIT);
  assert.equal(p2.total, dust, "afterwards nothing is waiting but that dust");
  assert.equal(p2.onCurve + p2.inPool + p2.inPumpCreatorVault + p2.inAmmCreatorVault, 0n, "and none of it is at pump.fun");
}
test("E5 SOL: getPendingCreatorFees after v3 trades is what collect books, and nothing is left at pump.fun afterwards", () => pendingOnCurve("sol"));
test("E5 USDC: the same on the USDC coin", () => pendingOnCurve("usdc"));

// ---- pool trades (the E1d kind) and the pool side of E5 -------------------------------------
async function poolRound(name: CoinName) {
  const { mint, q, owner } = coin(name);
  await completeCurve(mint, q, q.kind === 0 ? SOL(30) : USD(3_000));
  const latch = await mustSend(conn, "collect on the complete curve (latches)", [await collectIx(mint, q)], [cranker], 800_000);
  assert.ok(eventOf(latch.logs, "graduated"), "collect set the latch");
  await migrate(mint, q);
  const pool = poolOf(mint, q);
  const amount = q.kind === 0 ? SOL(2) : USD(200);
  if (q.kind !== 0) await mintQuote(q, owner.publicKey, amount * 2n);
  const build = () => sdk.buildBuyTransaction({ connection: sdkConn, user: key(owner.publicKey), mint: key(mint), quoteIn: amount });
  // a wallet's first pool trade also pays for accounts; the second is the measured one
  await signAndSend("pool buy 1 (SDK)", await build(), owner);
  const builtBuy = await build();
  assert.equal(builtBuy.venue, "pool");
  const held0 = await tokenBalance(conn, ata(mint, owner.publicKey));
  const buy = await signAndSend("pool buy 2 (SDK)", builtBuy, owner);
  const got = (await tokenBalance(conn, ata(mint, owner.publicKey))) - held0;
  measured[`${name} pool buy_exact_quote_in_v2`] = { coin: name, venue: "pool", signature: buy.signature, t: buy.t, walletDelta: quoteDelta(buy.t, owner.publicKey, q) };
  const builtSell = await sdk.buildSellTransaction({ connection: sdkConn, user: key(owner.publicKey), mint: key(mint), tokensIn: got });
  const sell = await signAndSend("pool sale (SDK)", builtSell, owner);
  measured[`${name} pool sell_v2`] = { coin: name, venue: "pool", signature: sell.signature, t: sell.t, walletDelta: quoteDelta(sell.t, owner.publicKey, q) };
  assert.equal(got, builtBuy.quote.tokensOut, "pool buy: coins received equal the quote");
  assert.equal(measured[`${name} pool sell_v2`].walletDelta, builtSell.quote.quoteOut, "pool sale: quote received equals the quote");
  assert.equal(measured[`${name} pool buy_exact_quote_in_v2`].walletDelta, -amount, "pool buy: the wallet paid exactly the amount it asked to spend");
  // PumpSwap's other buy (a set number of coins for at most so much), as pump.fun's own SDK builds it
  for (let i = 0; i < 2; i++) {
    if (q.kind !== 0) await mintQuote(q, trader.publicKey, amount);
    const st = await new OnlinePumpAmmSdk(conn).swapSolanaState(pool, trader.publicKey);
    const ixs = await PUMP_AMM_SDK.buyQuoteInput(st, bn(amount), 5, { v2: true } as any);
    // on a token quote the buyback slice is paid into pump.fun's recipient's quote account, which nobody creates for the trader
    const recipient = await feeRecipientWallet(q, ixs.find((ix) => ix.programId.equals(PUMP_AMM_PROGRAM_ID))!.keys[14].pubkey, "pool");
    const pre = recipient.length ? [createAta(trader.publicKey, q.mint, recipient[0].pubkey, q.program)] : [];
    const r = await mustSend(conn, "PumpSwap buy_v2", [...pre, ...ixs], [trader]);
    const t = await txOf(r.signature!);
    measured[`${name} pool buy_v2`] = { coin: name, venue: "pool", signature: r.signature!, t, walletDelta: quoteDelta(t, trader.publicKey, q) };
  }
  log(`${name} pool: ${amount} bought ${got} coins (quote ${builtBuy.quote.tokensOut}); sold for ${measured[`${name} pool sell_v2`].walletDelta} (quote ${builtSell.quote.quoteOut})`);

  // E5 on the pool
  const poolCreatorFees = (await conn.getAccountInfo(pool, "confirmed"))!.data.readBigUInt64LE(279);
  const p0 = await pending(mint);
  log(`${name} after v2 pool trades: Pool.creator_fees ${poolCreatorFees}; ${show(p0)}`);
  assert.equal(p0.inPool, poolCreatorFees, "inPool is Pool.creator_fees");
  assert.ok(p0.inPool > 0n, "v2 pool trades leave the creator fee in the pool");
  assert.equal(p0.onCurve, 0n);
  assert.equal(p0.total, sumOf(p0));
  const r = await mustSend(conn, "collect_amm", [await collectAmmIx(mint, q)], [cranker], 800_000);
  const e = eventOf(r.logs, "feescollected");
  const [amountBooked, dust] = [big(e.data.amount), big(e.data.dust)];
  const p1 = await pending(mint);
  log(`${name} collect_amm: FeesCollected.amount ${amountBooked}, dust ${dust}; afterwards: ${show(p1)}`);
  assert.equal(p0.total, amountBooked + dust, "the total before is what collect_amm found");
  assert.ok(dust < DUST_LIMIT);
  assert.equal(p1.total, dust);
  assert.equal(p1.onCurve + p1.inPool + p1.inPumpCreatorVault + p1.inAmmCreatorVault, 0n);
}
test("E5 SOL pool: after graduation, getPendingCreatorFees is what collect_amm books", () => poolRound("sol"));
test("E5 USDC pool: the same on the USDC coin", () => poolRound("usdc"));

// ---- E6 ---------------------------------------------------------------------------------------
const filterOf = (c: Launched) => ({ mint: key(c.mint), pool: key(poolOf(c.mint, c.q)), quoteMint: key(c.q.mint) });
/** The one trade of a measured transaction: the SDK's row and the event as pump.fun wrote it. */
function oneTrade(name: string) {
  const m = measured[name];
  assert.ok(m, `"${name}" was measured by an earlier test`);
  const rows = sdk.parseTradeEvents(m.t as any, m.signature, filterOf(coin(m.coin)));
  const raw = rawEvents(m.t).filter((e) => ["TradeEvent", "BuyEvent", "SellEvent"].includes(e.name));
  assert.equal(rows.length, 1);
  assert.equal(raw.length, 1);
  return { m, row: rows[0], d: raw[0].d };
}

test("E6 curve: a row's quoteAmount is the wallet's real balance change, and buyback_fee is inside fee", () => {
  for (const name of ["sol", "usdc"] as const) {
    for (const side of ["buy", "sale"] as const) {
      const { m, row, d } = oneTrade(`${name} curve ${side}`);
      const [x, fee, creatorFee, buyback] = [n(d.quote_amount), n(d.fee), n(d.creator_fee), n(d.buyback_fee)];
      const inside = side === "buy" ? x + fee + creatorFee : x - fee - creatorFee;
      const beside = side === "buy" ? inside + buyback : inside - buyback;
      const wallet = side === "buy" ? -m.walletDelta : m.walletDelta;
      log(`${name} curve ${side}: wallet ${side === "buy" ? "paid" : "received"} ${wallet}; quote_amount ${x}, fee ${fee} (${n(d.fee_basis_points)} bps), creator_fee ${creatorFee}, buyback_fee ${buyback} (${n(d.buyback_fee_basis_points)} bps of the fee); with buyback inside fee ${inside}, beside it ${beside}`);
      assert.ok(buyback > 0n, "pump.fun's buyback slice is switched on in this snapshot, so the question can be answered");
      assert.equal(wallet, inside, "the wallet's balance moved by quote_amount and the two fees: buyback_fee is inside fee");
      assert.notEqual(wallet, beside);
      assert.equal(row.quoteAmount, wallet, "TradeRecord.quoteAmount is what the wallet paid or received");
      assert.deepEqual([row.feeProtocol, row.feeCreator, row.feeBuyback, row.feeBlock0, row.feeLp], [fee, creatorFee, buyback, 0n, 0n]);
      assert.ok(row.feeBuyback < row.feeProtocol);
      // where the fee went: the curve keeps the protocol fee less the buyback slice, and the whole creator fee
      assert.equal(m.curveAfter!.protocolFees - m.curveBefore!.protocolFees, fee - buyback, "BondingCurve.protocol_fees grew by fee less buyback_fee");
      assert.equal(m.curveAfter!.creatorFee - m.curveBefore!.creatorFee, creatorFee);
      assert.equal(m.curveAfter!.realQuote - m.curveBefore!.realQuote, side === "buy" ? x : -x);
    }
  }
});

test("E6 creation slot: the rows of the E4 transactions carry block0_fee and buyback_fee, both inside fee", () => {
  for (const name of ["sol", "usdc"] as const) {
    const c = coin(name);
    const rows = sdk.parseTradeEvents(c.creation as any, c.creationSignature, filterOf(c));
    const raw = rawEvents(c.creation).filter((e) => e.name === "TradeEvent").map((e) => e.d);
    assert.equal(rows.length, raw.length);
    rows.forEach((row, i) => {
      const d = raw[i];
      const wallet = row.trader!.equals(c.owner.publicKey);
      assert.deepEqual([row.feeProtocol, row.feeCreator, row.feeBlock0, row.feeBuyback], [n(d.fee), n(d.creator_fee), n(d.block0_fee), n(d.buyback_fee)]);
      assert.equal(row.feeBlock0 > 0n, wallet, "only the wallet's own trades pay the first-slot fee");
      assert.ok(row.feeBlock0 < row.feeProtocol, "block0_fee is part of fee");
      assert.ok(row.feeBuyback > 0n && row.feeBuyback < row.feeProtocol, "buyback_fee is part of fee");
      assert.equal(row.quoteAmount, row.side === "buy" ? n(d.quote_amount) + n(d.fee) + n(d.creator_fee) : n(d.quote_amount) - n(d.fee) - n(d.creator_fee));
      log(`${name} creation slot ${row.side} by ${wallet ? "the wallet" : "the inbox"}: quoteAmount ${row.quoteAmount}, fee ${row.feeProtocol}, block0_fee ${row.feeBlock0}, buyback_fee ${row.feeBuyback}`);
    });
    if (c.creationWalletDelta !== null) {
      const [buyRow, sellRow] = rows.slice(-2);
      assert.equal(c.creationWalletDelta, -buyRow.quoteAmount + sellRow.quoteAmount, "the wallet's USDC moved by exactly the two rows: nothing is charged beside fee in the creation slot either");
    }
  }
});

test("E6 pool: sales and buy_v2 rows are the wallet's real balance change, and buyback_fee is inside protocol_fee", () => {
  for (const name of ["sol", "usdc"] as const) {
    {
      const { m, row, d } = oneTrade(`${name} pool sell_v2`);
      const [lp, protocol, creatorFee, buyback] = [n(d.lp_fee), n(d.protocol_fee), n(d.coin_creator_fee), n(d.buyback_fee)];
      log(`${name} pool sell_v2: wallet received ${m.walletDelta}; quote_amount_out ${n(d.quote_amount_out)}, lp_fee ${lp}, protocol_fee ${protocol}, coin_creator_fee ${creatorFee}, buyback_fee ${buyback} (${n(d.buyback_fee_basis_points)} bps of the protocol fee), user_quote_amount_out ${n(d.user_quote_amount_out)}`);
      assert.ok(buyback > 0n);
      assert.equal(m.walletDelta, n(d.quote_amount_out) - lp - protocol - creatorFee, "the wallet received the gross less three fees: buyback_fee is inside protocol_fee");
      assert.equal(row.quoteAmount, m.walletDelta);
      assert.deepEqual([row.feeLp, row.feeProtocol, row.feeCreator, row.feeBuyback, row.feeBlock0], [lp, protocol, creatorFee, buyback, 0n]);
      assert.ok(row.feeBuyback < row.feeProtocol);
    }
    {
      const { m, row, d } = oneTrade(`${name} pool buy_v2`);
      const [lp, protocol, creatorFee, buyback] = [n(d.lp_fee), n(d.protocol_fee), n(d.coin_creator_fee), n(d.buyback_fee)];
      log(`${name} pool ${d.ix_name}: wallet paid ${-m.walletDelta}; quote_amount_in ${n(d.quote_amount_in)}, lp_fee ${lp}, protocol_fee ${protocol}, coin_creator_fee ${creatorFee}, buyback_fee ${buyback}, user_quote_amount_in ${n(d.user_quote_amount_in)}`);
      assert.equal(d.ix_name, "buy_v2");
      assert.equal(-m.walletDelta, n(d.quote_amount_in) + lp + protocol + creatorFee, "the wallet paid the net plus three fees: buyback_fee is inside protocol_fee");
      assert.equal(-m.walletDelta, n(d.user_quote_amount_in), "buy_v2 writes what the wallet paid into user_quote_amount_in");
      assert.equal(row.quoteAmount, -m.walletDelta);
      assert.equal(row.feeBuyback, buyback);
    }
  }
});

test("E6 pool: buy_exact_quote_in_v2 writes the two amount fields the other way round", () => {
  for (const name of ["sol", "usdc"] as const) {
    const { m, row, d } = oneTrade(`${name} pool buy_exact_quote_in_v2`);
    const [lp, protocol, creatorFee] = [n(d.lp_fee), n(d.protocol_fee), n(d.coin_creator_fee)];
    log(`${name} pool ${d.ix_name}: wallet paid ${-m.walletDelta}; quote_amount_in ${n(d.quote_amount_in)}, user_quote_amount_in ${n(d.user_quote_amount_in)}, lp_fee ${lp}, protocol_fee ${protocol}, coin_creator_fee ${creatorFee}; TradeRecord.quoteAmount ${row.quoteAmount}`);
    assert.equal(d.ix_name, "buy_exact_quote_in_v2");
    assert.equal(-m.walletDelta, n(d.quote_amount_in), "what the wallet paid is in quote_amount_in");
    assert.equal(n(d.user_quote_amount_in) + lp + protocol + creatorFee, -m.walletDelta, "and user_quote_amount_in is that amount after the three fees");
    assert.equal(row.tokenAmount, n(d.base_amount_out));
  }
});

// The assertion the row should meet. It does not today (see the note at the top
// of the file): @bop/sdk reads user_quote_amount_in for every pool buy.
// This was a defect found here (the row read `user_quote_amount_in` only and was
// short by the lp, protocol and creator fees); `poolRow` in the SDK now takes
// the larger of the two fields, and this holds it.
test("E6 pool: a buy_exact_quote_in_v2 row's quoteAmount is what the wallet paid", () => {
  for (const name of ["sol", "usdc"] as const) {
    const { m, row } = oneTrade(`${name} pool buy_exact_quote_in_v2`);
    assert.equal(row.quoteAmount, -m.walletDelta, `${name}: the row says ${row.quoteAmount}, the wallet paid ${-m.walletDelta}`);
  }
});

// ---- E7 ---------------------------------------------------------------------------------------
test("E7: checkPumpCompat on the local validator is ok, with three programs and a hash each", async () => {
  const report = await sdk.checkPumpCompat(sdkConn, { mint: key(coin("sol").mint), hashPrograms: true });
  log(`checkPumpCompat: ok ${report.ok}; cluster ${JSON.stringify(report.cluster)}; caps ${JSON.stringify(report.caps)}; upstreamChanged ${report.upstreamChanged}`);
  for (const p of report.programs) log(`  ${p.id}: executable ${p.executable}, last deploy slot ${p.lastDeploySlot}, sha256 ${p.dataHash}`);
  for (const w of report.warnings) log(`  warning: ${w}`);
  for (const p of report.problems) log(`  problem: ${p}`);
  assert.equal(report.ok, true);
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.programs.map((p) => p.id), [PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID].map((p) => p.toBase58()), "pump.fun's three programs");
  for (const p of report.programs) {
    assert.equal(p.executable, true);
    assert.match(p.dataHash ?? "", /^[0-9a-f]{64}$/, "a sha256 of the executable");
  }
  assert.equal(new Set(report.programs.map((p) => p.dataHash)).size, 3);
  assert.equal(report.cluster.globalSize, sdk.PUMP_LAYOUT.global.size);
  assert.equal(report.cluster.curveSize, sdk.PUMP_LAYOUT.bondingCurve.size);
  assert.equal(report.cluster.feeConfigFound && report.cluster.ammGlobalConfigFound, true);
  assert.equal(report.upstreamChanged, false);
  assert.deepEqual([report.caps.block0Tax, report.caps.createdAtSlot, report.caps.usdc], [true, true, true]);
  // Without the hashes (the cheap call a page makes) the answer is the same.
  const light = await sdk.checkPumpCompat(sdkConn);
  assert.equal(light.ok, true);
  assert.deepEqual(light.programs.map((p) => p.dataHash), [null, null, null]);
  // The first-slot rate is one of the settings the fingerprint covers: it moved when this file set the rate.
  log(`  config fingerprint at ${rateBefore} bps ${fingerprintAtOldRate}, at ${TAX_BPS} bps ${report.configFingerprint}`);
  assert.match(report.configFingerprint ?? "", /^[0-9a-f]+$/);
  assert.equal(light.configFingerprint, report.configFingerprint);
  if (rateBefore !== TAX_BPS) assert.notEqual(report.configFingerprint, fingerprintAtOldRate, "a change of pump.fun's first-slot rate changes the fingerprint");
});
