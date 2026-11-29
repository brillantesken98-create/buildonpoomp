// REVIEW EXPERIMENT r1 (V2_SPEC.md, pump.fun lens). LOCAL VALIDATOR ONLY, on the
// review test bed (start.sh): pump.fun's mainnet snapshot with pump.fun's ADMIN
// keys replaced by the local test key, so admin instructions can be observed.
//   S1 USDC coin: sweep + collect on a COMPLETE, NOT MIGRATED curve (spec 1.5);
//      where the raised quote goes at migration (boost vault); who can call
//      init_boost / boost_buy_and_burn; a large sell on a pool with virtual quote.
//   S2 USDC coin: pump.fun community takeover (admin_cto, new creator) on a coin
//      whose creator is the inbox PDA; what the vault's collect route does after.
//   S3 USDC coin: admin_cto converting the coin to a holder rewards coin.
//   S4 custom pair (quote-control mint, creator_fee_bps 100): the rate charged
//      after pump.fun switches creator_fee_configurable off (curve and pool);
//      trading, collecting and migrating after pump.fun removes the quote mint
//      from QuoteControl.
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { createMintToInstruction } from "@solana/spl-token";
import { PUMP_SDK, OnlinePumpSdk, canonicalPumpPoolPdaWithQuote, creatorVaultPda, getPumpAmmProgram, getPumpProgram } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { airdrop, describeAccount, inboxPda, lamports, loadOrCreateKeypair, localConnection, must, trySend } from "../spike/lib";
import { USDC, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, asInbox, ata, collectCreatorFeeV2, createAta, curveState, feeConfigPda, tokBal, viewFees } from "../spike/quote-lib";

const conn = localConnection();
if (!conn.rpcEndpoint.includes(":9099")) throw new Error("run against the review test bed: SPIKE_RPC=http://127.0.0.1:9099");
const payer = loadOrCreateKeypair("spike-payer"); // test mint authority AND (patched) pump.fun admin
const trader = loadOrCreateKeypair("spike-trader");
const cranker = loadOrCreateKeypair("spike-cranker");
const stranger = Keypair.generate();
const proxy = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, trader, cranker, stranger]) if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);

const sdk = new OnlinePumpSdk(conn);
const pump: any = getPumpProgram(conn);
const amm: any = getPumpAmmProgram(conn);
const ammGlobalConfig = PublicKey.findProgramAddressSync([Buffer.from("global_config")], amm.programId)[0];
const gc: any = amm.coder.accounts.decode("globalConfig", (await conn.getAccountInfo(ammGlobalConfig))!.data);
let global: any = await sdk.fetchGlobal();
const ammBuybackWallet: PublicKey = (gc.buybackFeeRecipients as PublicKey[]).find((k) => !k.equals(PublicKey.default))!;
const ammVolAcc = (u: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("user_volume_accumulator"), u.toBuffer()], amm.programId)[0];
const short = (r: any) => ({ ok: r.ok, error: r.ok ? undefined : r.error, logs: r.ok ? undefined : (r.logs ?? []).filter((l: string) => /Error|error|failed/.test(l)).slice(-4) });
const out: any = { ammGlobal: { boostAuthority: gc.boostAuthority?.toBase58(), boostEnabled: gc.boostEnabled, disableFlags: gc.disableFlags, admin: gc.admin.toBase58() }, payer: payer.publicKey.toBase58() };
const save = () => fs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), process.env.ONLY ? `results-r1-${process.env.ONLY}.json` : "results-r1.json"), JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");

async function mk(Q: PublicKey, QP: PublicKey, fee?: number) {
  const mint = Keypair.generate();
  const [inbox, bump] = inboxPda(proxy, mint.publicKey);
  const ix = await PUMP_SDK.createV2Instruction({ mint: mint.publicKey, name: "Review", symbol: "RVW", uri: "https://example.invalid/r.json", creator: inbox, user: payer.publicKey, mayhemMode: false, quoteMint: Q, quoteTokenProgram: QP, ...(fee === undefined ? {} : { creatorFeeBps: new BN(fee) }) });
  must(await trySend(conn, "create_v2", [ix], [payer, mint], { cu: 800_000, quiet: true }), "create");
  const buyIx = (user: PublicKey, quoteIn: bigint) => PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user, mint: mint.publicKey, spendableQuoteIn: new BN(quoteIn.toString()), minTokensOut: new BN(1), quoteMint: Q, quoteTokenProgram: QP });
  const probe = await buyIx(trader.publicKey, 1n);
  const recipientWallet = (global.buybackFeeRecipients as PublicKey[]).find((w) => ata(Q, w, QP).equals(probe.keys[13].pubkey))!;
  const pre: TransactionInstruction[] = [createAta(trader.publicKey, Q, recipientWallet, QP), createAta(trader.publicKey, mint.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID)];
  const buy = async (quoteIn: bigint, quiet = true) => trySend(conn, `buy ${quoteIn}`, [...pre, await buyIx(trader.publicKey, quoteIn)], [trader], { quiet });
  const sell = async (amount: bigint) => trySend(conn, `sell_v3 ${amount}`, [await PUMP_SDK.getSellV3InstructionRaw({ user: trader.publicKey, mint: mint.publicKey, amount: new BN(amount.toString()), quoteAmount: new BN(1), quoteMint: Q, quoteTokenProgram: QP })], [trader], { quiet: true });
  const sweepIx = (creator: PublicKey) => PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint: mint.publicKey, creator, quoteMint: Q, quoteTokenProgram: QP });
  const collectIx = (creator: PublicKey) => collectCreatorFeeV2(conn, creator, Q, QP);
  /** what the vault's `collect` does: sweep to the INBOX's creator vault, then collect to the inbox */
  const vaultCollect = async () => trySend(conn, "vault-style collect (sweep to inbox vault + collect)", [createAta(cranker.publicKey, Q, inbox, QP), await sweepIx(inbox), await collectIx(inbox)], [cranker], { quiet: true });
  const rate = async (quoteIn: bigint) => {
    const c0 = await curveState(conn, mint.publicKey);
    const r = await buy(quoteIn);
    if (!r.ok) return short(r);
    const c1 = await curveState(conn, mint.publicKey);
    const net = BigInt(c1.realQuote) - BigInt(c0.realQuote);
    return { ok: true, creatorFeeBpsOfNet: Number(((BigInt(c1.creatorFeeUnswept) - BigInt(c0.creatorFeeUnswept)) * 1_000_000n) / net) / 100, storedCreatorFeeBps: c1.creatorFeeBps, view: await viewFees(conn, payer.publicKey, "curve", BigInt(c0.marketCap), Q) };
  };
  const migrate = async () => trySend(conn, "migrate_v2", [await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint: mint.publicKey, user: cranker.publicKey, quoteMint: Q, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: QP })], [cranker], { cu: 1_200_000, quiet: true });
  const poolKey = canonicalPumpPoolPdaWithQuote(mint.publicKey, Q);
  const readPool = async () => {
    const p: any = amm.coder.accounts.decode("pool", (await conn.getAccountInfo(poolKey, "confirmed"))!.data);
    const base = await tokBal(conn, p.poolBaseTokenAccount);
    const quoteVault = await tokBal(conn, p.poolQuoteTokenAccount);
    const eff = quoteVault + BigInt(p.virtualQuoteReserves.toString());
    const supply = BigInt((await conn.getTokenSupply(mint.publicKey, "confirmed")).value.amount);
    return { p, base, quoteVault, virtualQuote: BigInt(p.virtualQuoteReserves.toString()), eff, creatorFees: BigInt(p.creatorFees.toString()), creatorFeeBps: p.creatorFeeBps.toString(), coinCreator: p.coinCreator.toBase58(), isHolderReward: p.isHolderReward, supply, marketCap: (eff * supply) / base };
  };
  const ammBuyIx = async (user: PublicKey, quoteIn: bigint) => {
    const { p } = await readPool();
    return amm.methods.buyExactQuoteInV2(new BN(quoteIn.toString()), new BN(1)).accountsPartial({ pool: poolKey, user, globalConfig: ammGlobalConfig, baseMint: mint.publicKey, quoteMint: Q, userBaseTokenAccount: ata(mint.publicKey, user, TOKEN_2022_PROGRAM_ID), userQuoteTokenAccount: ata(Q, user, QP), poolBaseTokenAccount: p.poolBaseTokenAccount, poolQuoteTokenAccount: p.poolQuoteTokenAccount, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: QP, userVolumeAccumulator: ammVolAcc(user), feeConfig: feeConfigPda(amm.programId), buybackFeeRecipient: ata(Q, ammBuybackWallet, QP) }).instruction();
  };
  const ammSellIx = async (user: PublicKey, baseIn: bigint) => {
    const { p } = await readPool();
    return amm.methods.sellV2(new BN(baseIn.toString()), new BN(1)).accountsPartial({ pool: poolKey, user, globalConfig: ammGlobalConfig, baseMint: mint.publicKey, quoteMint: Q, userBaseTokenAccount: ata(mint.publicKey, user, TOKEN_2022_PROGRAM_ID), userQuoteTokenAccount: ata(Q, user, QP), poolBaseTokenAccount: p.poolBaseTokenAccount, poolQuoteTokenAccount: p.poolQuoteTokenAccount, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: QP, userVolumeAccumulator: ammVolAcc(user), feeConfig: feeConfigPda(amm.programId), buybackFeeRecipient: ata(Q, ammBuybackWallet, QP) }).instruction();
  };
  const poolRate = async (quoteIn: bigint) => {
    const p0 = await readPool();
    const q0 = await tokBal(conn, ata(Q, trader.publicKey, QP));
    const r = await trySend(conn, "amm buy", [createAta(trader.publicKey, Q, ammBuybackWallet, QP), await ammBuyIx(trader.publicKey, quoteIn)], [trader], { quiet: true });
    if (!r.ok) return short(r);
    const p1 = await readPool();
    const spent = q0 - (await tokBal(conn, ata(Q, trader.publicKey, QP)));
    return { ok: true, creatorFeeBpsOfSpend: Number(((p1.creatorFees - p0.creatorFees) * 1_000_000n) / spent) / 100, storedCreatorFeeBps: p1.creatorFeeBps, view: await viewFees(conn, payer.publicKey, "pool", p0.marketCap, Q) };
  };
  const complete = async (step: bigint) => {
    let c = await curveState(conn, mint.publicKey);
    for (let i = 0; i < 60 && !c.complete; i++) {
      const r = await buy(step);
      if (!r.ok) return { ...short(r), complete: false };
      c = await curveState(conn, mint.publicKey);
    }
    return { complete: c.complete, curve: c };
  };
  return { mint, inbox, bump, Q, QP, buy, sell, sweepIx, collectIx, vaultCollect, rate, migrate, poolKey, readPool, ammBuyIx, ammSellIx, poolRate, complete, inboxQ: ata(Q, inbox, QP) };
}
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const section = async (name: string, f: () => Promise<any>) => {
  if (ONLY && !ONLY.some((o) => name.startsWith(o))) return;
  console.log(`== ${name}`);
  try { out[name] = await f(); } catch (e: any) { out[name] = { ...(out[name] ?? {}), threw: String(e?.message ?? e).slice(0, 600) }; console.log("   threw:", out[name].threw); }
  save();
};

must(await trySend(conn, "mint test USDC", [createAta(payer.publicKey, USDC, trader.publicKey, TOKEN_PROGRAM_ID), createMintToInstruction(USDC, ata(USDC, trader.publicKey, TOKEN_PROGRAM_ID), payer.publicKey, 5_000_000_000_000n)], [payer], { quiet: true }), "mint usdc");

await section("S1_usdc_gap_and_boost", async () => {
  const r: any = {};
  const c = await mk(USDC, TOKEN_PROGRAM_ID);
  const done = await c.complete(3_000_000_000n);
  r.curveAtCompletion = done.curve;
  const before = await tokBal(conn, c.inboxQ);
  const col = await c.vaultCollect();
  r.collectOnCompleteUnmigratedCurve = { ...short(col), inboxGain: ((await tokBal(conn, c.inboxQ)) - before).toString(), curveCreatorFeeAfter: (await curveState(conn, c.mint.publicKey)).creatorFeeUnswept };
  r.sellOnCompleteCurve = short(await c.sell(1_000_000n));
  r.buyOnCompleteCurve = short(await c.buy(1_000_000n));
  const curveQ = ata(USDC, PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), c.mint.publicKey.toBuffer()], pump.programId)[0], TOKEN_PROGRAM_ID);
  r.curveQuoteAccountBeforeMigrate = (await tokBal(conn, curveQ)).toString();
  r.migrate = short(await c.migrate());
  const p = await c.readPool();
  const boostAuth = PublicKey.findProgramAddressSync([Buffer.from("boost_vault"), c.poolKey.toBuffer()], amm.programId)[0];
  const boostVault = ata(USDC, boostAuth, TOKEN_PROGRAM_ID);
  r.afterMigrate = { poolBase: p.base, poolQuoteVault: p.quoteVault, virtualQuote: p.virtualQuote, effective: p.eff, marketCap: p.marketCap, curveQuoteAccountAfter: (await tokBal(conn, curveQ)).toString(), boostVault: boostVault.toBase58(), boostVaultAccount: await describeAccount(conn, boostVault), boostVaultBalance: (await tokBal(conn, boostVault)).toString() };
  // who can init a boost / spend it
  const initBoost = async (signer: Keypair) => trySend(conn, "init_boost", [await amm.methods.initBoost().accountsPartial({ pool: c.poolKey, creator: signer.publicKey, baseMint: c.mint.publicKey, quoteMint: USDC, poolBaseTokenAccount: p.p.poolBaseTokenAccount, poolQuoteTokenAccount: p.p.poolQuoteTokenAccount, quoteTokenProgram: TOKEN_PROGRAM_ID }).instruction()], [signer], { quiet: true });
  r.initBoostByStranger = short(await initBoost(stranger));
  const bbb = async (signer: Keypair) => trySend(conn, "boost_buy_and_burn", [await amm.methods.boostBuyAndBurn(new BN(1_000_000), new BN(0)).accountsPartial({ pool: c.poolKey, authority: signer.publicKey, baseMint: c.mint.publicKey, quoteMint: USDC, poolBaseTokenAccount: p.p.poolBaseTokenAccount, poolQuoteTokenAccount: p.p.poolQuoteTokenAccount, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID }).instruction()], [signer], { quiet: true });
  r.boostBuyAndBurnByStranger = short(await bbb(stranger));
  const pAfter = await c.readPool();
  r.afterBoostAttempts = { poolQuoteVault: pAfter.quoteVault, virtualQuote: pAfter.virtualQuote, effective: pAfter.eff, marketCap: pAfter.marketCap, boostVaultBalance: (await tokBal(conn, boostVault)).toString() };
  // a large sell on a pool whose effective reserves exceed the real vault
  const held = await tokBal(conn, ata(c.mint.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID));
  r.traderHolds = held;
  const q0 = await tokBal(conn, ata(USDC, trader.publicKey, TOKEN_PROGRAM_ID));
  const sellAll = await trySend(conn, "sell everything the trader holds on the pool", [await c.ammSellIx(trader.publicKey, held)], [trader], { quiet: true });
  const pS = await c.readPool();
  r.sellAllOnPool = { ...short(sellAll), received: ((await tokBal(conn, ata(USDC, trader.publicKey, TOKEN_PROGRAM_ID))) - q0).toString(), poolAfter: { quoteVault: pS.quoteVault, virtualQuote: pS.virtualQuote, effective: pS.eff, base: pS.base, marketCap: pS.marketCap } };
  if (!sellAll.ok) {
    const half = await trySend(conn, "sell half", [await c.ammSellIx(trader.publicKey, held / 2n)], [trader], { quiet: true });
    const pH = await c.readPool();
    r.sellHalfOnPool = { ...short(half), poolAfter: { quoteVault: pH.quoteVault, virtualQuote: pH.virtualQuote, effective: pH.eff, base: pH.base, marketCap: pH.marketCap } };
  }
  return r;
});

await section("S2_usdc_cto_new_creator", async () => {
  const r: any = {};
  const c = await mk(USDC, TOKEN_PROGRAM_ID);
  must(await c.buy(1_000_000_000n), "buy");
  must(await trySend(conn, "create inbox ata", [createAta(cranker.publicKey, USDC, c.inbox, TOKEN_PROGRAM_ID)], [cranker], { quiet: true }), "ata");
  const newCreator = Keypair.generate().publicKey;
  const before = await tokBal(conn, c.inboxQ);
  const ixs = await sdk.adminCtoInstructions(c.mint.publicKey, { newCreator, adminSetCreatorAuthority: payer.publicKey } as any);
  const cto = await trySend(conn, "admin_cto(new_creator)", ixs.slice(1), [payer], { cu: 800_000, quiet: true });
  r.adminCto = { ...short(cto), instructions: ixs.length, inboxGainAtCto: ((await tokBal(conn, c.inboxQ)) - before).toString() };
  const cs = await curveState(conn, c.mint.publicKey);
  r.curveCreatorAfter = { creator: cs.creator, isInbox: cs.creator === c.inbox.toBase58(), isNewCreator: cs.creator === newCreator.toBase58() };
  must(await c.buy(1_000_000_000n), "buy after cto");
  r.creatorFeeOnCurveAfterMoreTrades = (await curveState(conn, c.mint.publicKey)).creatorFeeUnswept;
  const b2 = await tokBal(conn, c.inboxQ);
  const vc = await c.vaultCollect();
  r.vaultStyleCollectAfterCto = { ...short(vc), inboxGain: ((await tokBal(conn, c.inboxQ)) - b2).toString() };
  // the curve can still complete; can the vault's latching collect ever succeed?
  const done = await c.complete(3_000_000_000n);
  r.completeAfterCto = done.complete;
  r.vaultStyleCollectOnCompleteCurveAfterCto = short(await c.vaultCollect());
  r.collectOnlyNoSweep = short(await trySend(conn, "collect_creator_fee_v2(inbox) only", [await c.collectIx(c.inbox)], [cranker], { quiet: true }));
  r.migrate = short(await c.migrate());
  const p = await c.readPool();
  r.poolCoinCreator = { coinCreator: p.coinCreator, isInbox: p.coinCreator === c.inbox.toBase58() };
  return r;
});

await section("S3_usdc_cto_holder_rewards", async () => {
  const r: any = {};
  const c = await mk(USDC, TOKEN_PROGRAM_ID);
  must(await c.buy(1_000_000_000n), "buy");
  must(await trySend(conn, "create inbox ata", [createAta(cranker.publicKey, USDC, c.inbox, TOKEN_PROGRAM_ID)], [cranker], { quiet: true }), "ata");
  r.holderRewardEnabled = global.isHolderRewardEnabled;
  let ixs: TransactionInstruction[];
  try { ixs = await sdk.adminCtoInstructions(c.mint.publicKey, { isHolderReward: true, adminSetCreatorAuthority: payer.publicKey } as any); } catch (e: any) { return { ...r, sdkRefused: String(e?.message ?? e).slice(0, 300) }; }
  const cto = await trySend(conn, "admin_cto(holder rewards)", ixs.slice(1), [payer], { cu: 800_000, quiet: true });
  r.adminCto = short(cto);
  const info = (await conn.getAccountInfo(PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), c.mint.publicKey.toBuffer()], pump.programId)[0]))!;
  r.curveAfter = { creator: new PublicKey(info.data.subarray(49, 81)).toBase58(), inbox: c.inbox.toBase58(), isHolderRewardByte124: info.data[124] };
  must(await c.buy(1_000_000_000n), "buy after");
  r.vaultStyleCollectAfter = short(await c.vaultCollect());
  return r;
});

// pump-sdk 4.3.1's IDL predates min_configurable_creator_fee_bps: build the call from pump.fun's current IDL (PUMP_IDL=<path to pump.json>)
const freshIdl = JSON.parse(fs.readFileSync(process.env.PUMP_IDL!, "utf8"));
const ucf = freshIdl.instructions.find((i: any) => i.name === "update_creator_fee_config");
const pda = (seed: string) => PublicKey.findProgramAddressSync([Buffer.from(seed)], pump.programId)[0];
const updateCreatorFeeConfigIx = (on: boolean) => {
  const data = Buffer.alloc(8 + 1 + 8 + 8);
  Buffer.from(ucf.discriminator).copy(data, 0);
  data[8] = on ? 1 : 0;
  data.writeBigUInt64LE(100n, 9);
  data.writeBigUInt64LE(30n, 17);
  return new TransactionInstruction({ programId: pump.programId, keys: [{ pubkey: pda("global"), isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: true, isWritable: true }, { pubkey: pda("__event_authority"), isSigner: false, isWritable: false }, { pubkey: pump.programId, isSigner: false, isWritable: false }], data });
};
const DOGE = new PublicKey("DoGEV7LASBkQbibMc5k5vKnTZoMg423GpJ5QtJEGfm7R");
await section("S4_custom_pair_admin_switches", async () => {
  const r: any = {};
  must(await trySend(conn, "mint quote-control test tokens", [createAta(payer.publicKey, DOGE, trader.publicKey, TOKEN_PROGRAM_ID), createMintToInstruction(DOGE, ata(DOGE, trader.publicKey, TOKEN_PROGRAM_ID), payer.publicKey, 500_000_000_000_000n)], [payer], { quiet: true }), "mint qc");
  const unit = 600_000_000_000n;
  const c = await mk(DOGE, TOKEN_PROGRAM_ID, 100);
  r.seed = (await curveState(conn, c.mint.publicKey)).initialVQuote;
  r.curveRate_configurableOn = await c.rate(unit);
  const setCfg = async (on: boolean) => trySend(conn, `pump update_creator_fee_config(${on})`, [updateCreatorFeeConfigIx(on)], [payer], { quiet: true });
  r.switchOff = short(await setCfg(false));
  global = await sdk.fetchGlobal();
  r.globalAfterOff = { creatorFeeConfigurable: global.creatorFeeConfigurable };
  r.curveRate_configurableOff = await c.rate(unit);
  r.switchOn = short(await setCfg(true));
  r.curveRate_backOn = await c.rate(unit);
  // pump.fun delists the quote mint
  const rm = await trySend(conn, "remove_quote_control_mint", [await pump.methods.removeQuoteControlMint(DOGE).accountsPartial({ authority: payer.publicKey }).instruction()], [payer], { quiet: true });
  r.removeQuoteControlMint = short(rm);
  r.afterDelist = {};
  r.afterDelist.buy = await c.rate(unit);
  const held = await tokBal(conn, ata(c.mint.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID));
  r.afterDelist.sell = short(await c.sell(held / 10n));
  const b = await tokBal(conn, c.inboxQ);
  const vc = await c.vaultCollect();
  r.afterDelist.vaultStyleCollect = { ...short(vc), inboxGain: ((await tokBal(conn, c.inboxQ)) - b).toString() };
  // a NEW coin on the delisted quote
  try { await mk(DOGE, TOKEN_PROGRAM_ID, 100); r.afterDelist.newCoinOnDelistedQuote = "created"; } catch (e: any) { r.afterDelist.newCoinOnDelistedQuote = String(e?.message ?? e).slice(0, 200); }
  const done = await c.complete(unit * 10n);
  r.afterDelist.complete = done.complete ?? done;
  if (done.complete) {
    r.afterDelist.migrate = short(await c.migrate());
    if (r.afterDelist.migrate.ok) {
      const p = await c.readPool();
      r.afterDelist.pool = { creatorFeeBps: p.creatorFeeBps, virtualQuote: p.virtualQuote, quoteVault: p.quoteVault, effective: p.eff };
      r.poolRate_ammConfigurableOn = await c.poolRate(unit);
      r.ammSwitchOff = short(await trySend(conn, "amm update_creator_fee_config(false)", [await amm.methods.updateCreatorFeeConfig(false, new BN(300)).accountsPartial({ admin: payer.publicKey, globalConfig: ammGlobalConfig }).instruction()], [payer], { quiet: true }));
      r.poolRate_ammConfigurableOff = await c.poolRate(unit);
      // PumpSwap admin kill switches
      const disable = async (buy: boolean, sell: boolean) => trySend(conn, "amm disable", [await amm.methods.disable(false, false, false, buy, sell).accountsPartial({ admin: payer.publicKey, globalConfig: ammGlobalConfig }).instruction()], [payer], { quiet: true });
      r.ammDisableBuy = short(await disable(true, false));
      r.buyWhileBuyDisabled = await c.poolRate(unit);
      r.sellWhileBuyDisabled = short(await trySend(conn, "amm sell", [await c.ammSellIx(trader.publicKey, 1_000_000_000n)], [trader], { quiet: true }));
      r.ammEnableAgain = short(await disable(false, false));
    }
  }
  return r;
});

await section("S5_usdc_delisted", async () => {
  const r: any = {};
  const c = await mk(USDC, TOKEN_PROGRAM_ID);
  must(await c.buy(1_000_000_000n), "buy");
  r.rateBefore = await c.rate(500_000_000n);
  r.removeQuoteMint = short(await trySend(conn, "remove_quote_mint(USDC)", [await pump.methods.removeQuoteMint(USDC).accountsPartial({ authority: payer.publicKey }).instruction()], [payer], { quiet: true }));
  global = await sdk.fetchGlobal();
  r.whitelistAfter = global.whitelistedQuoteMints.map((k: PublicKey) => k.toBase58());
  r.rateAfter = await c.rate(500_000_000n);
  const held = await tokBal(conn, ata(c.mint.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID));
  r.sellAfter = short(await c.sell(held / 10n));
  const b = await tokBal(conn, c.inboxQ);
  r.vaultStyleCollectAfter = { ...short(await c.vaultCollect()), inboxGain: ((await tokBal(conn, c.inboxQ)) - b).toString() };
  const done = await c.complete(3_000_000_000n);
  r.completeAfter = done.complete ?? done;
  if (done.complete) {
    r.migrateAfter = short(await c.migrate());
    if (r.migrateAfter.ok) { const p = await c.readPool(); r.pool = { virtualQuote: p.virtualQuote, quoteVault: p.quoteVault, effective: p.eff, marketCap: p.marketCap }; r.poolRate = await c.poolRate(1_000_000_000n); }
  }
  return r;
});
console.log(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
