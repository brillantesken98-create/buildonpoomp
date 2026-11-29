// SPIKE 08 (V2 design, F6): a USDC-quoted coin whose creator is the inbox PDA.
// Local validator only; "USDC" is the real mint address loaded with a test mint
// authority (patch-usdc-mint.ts). Needs the signer proxy: deploy-signer.sh.
// Questions answered:
//   - does create_v2 accept USDC with a PDA creator, what are the curve's seeds
//   - in which token and where creator fees accrue (curve, creator vault)
//   - how they reach a token account owned by the PDA (who must create it)
//   - can the PDA buy the coin with USDC on the curve (dev buy, buyback)
//   - graduation: migrate_v2, the pool's address, fees and buys after it
//   - the fee schedule and the market cap unit pump-fees uses for USDC
import { Keypair, PublicKey } from "@solana/web3.js";
import { createMintToInstruction, createBurnInstruction } from "@solana/spl-token";
import {
  PUMP_SDK,
  OnlinePumpSdk,
  canonicalPumpPoolPdaWithQuote,
  creatorVaultPda,
  getPumpAmmProgram,
  getPumpProgram,
  userVolumeAccumulatorPda,
  GLOBAL_PDA,
} from "@pump-fun/pump-sdk";
import BN from "bn.js";
import { airdrop, describeAccount, inboxPda, lamports, loadOrCreateKeypair, localConnection, must, saveResult, trySend } from "./lib";
import { USDC, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, asInbox, ata, collectCreatorFeeV2, createAta, curveState, feeConfigPda, tokBal, viewFees } from "./quote-lib";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer"); // also the local USDC mint authority
const trader = loadOrCreateKeypair("spike-trader");
const cranker = loadOrCreateKeypair("spike-cranker");
const proxy = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, trader, cranker]) if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);
if (!(await describeAccount(conn, proxy)).exists) throw new Error("signer proxy not deployed: run deploy-signer.sh");

const out: any = { steps: {} };
const sdk = new OnlinePumpSdk(conn);
const pump = getPumpProgram(conn);
const amm = getPumpAmmProgram(conn);
const gInfo = (await conn.getAccountInfo(GLOBAL_PDA))!;
out.global = {
  dataLen: gInfo.data.length,
  minConfigurableCreatorFeeBps: gInfo.data.readBigUInt64LE(1088).toString(),
  block0TaxBps: gInfo.data.readBigUInt64LE(1096).toString(),
};

const mint = Keypair.generate();
const [inbox, bump] = inboxPda(proxy, mint.publicKey);
const Q = USDC;
const QP = TOKEN_PROGRAM_ID;
const inboxQ = ata(Q, inbox, QP);
const inboxBase = ata(mint.publicKey, inbox, TOKEN_2022_PROGRAM_ID);
const traderQ = ata(Q, trader.publicKey, QP);
const traderBase = ata(mint.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID);
const creatorVault = creatorVaultPda(inbox);
const creatorVaultQ = ata(Q, creatorVault, QP);
console.log(`mint=${mint.publicKey.toBase58()} inbox=${inbox.toBase58()}`);

// fund the trader with test USDC
must(
  await trySend(conn, "mint 5,000,000 test USDC to trader", [createAta(payer.publicKey, Q, trader.publicKey, QP), createMintToInstruction(Q, traderQ, payer.publicKey, 5_000_000_000_000n)], [payer]),
  "mint usdc",
);

// --- 1. create ------------------------------------------------------------------
// creator_fee_bps is ignored on USDC according to the docs: send 77 and read back.
const createIx = await PUMP_SDK.createV2Instruction({
  mint: mint.publicKey,
  name: "USDC Spike",
  symbol: "USPK",
  uri: "https://example.invalid/u.json",
  creator: inbox,
  user: payer.publicKey,
  mayhemMode: false,
  quoteMint: Q,
  quoteTokenProgram: QP,
  creatorFeeBps: new BN(77),
});
const create = await trySend(conn, "create_v2(quote=USDC, creator=PDA, creator_fee_bps=77)", [createIx], [payer, mint], { cu: 600_000 });
const createTx = create.signature ? await conn.getTransaction(create.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
out.steps.create = { ok: create.ok, error: create.error, logs: create.ok ? undefined : create.logs?.slice(-10), cu: createTx?.meta?.computeUnitsConsumed, accounts: createIx.keys.length, curve: create.ok ? await curveState(conn, mint.publicKey) : null };
must(create, "create");

// --- 2. the PDA buys with USDC it holds (dev buy / buyback building block) ----------
// The inbox PDA has no lamports yet: fund rent reserve + cushion like init_vault does.
const buyIx = async (user: PublicKey, quoteIn: bigint, minOut = 1n) =>
  PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user, mint: mint.publicKey, spendableQuoteIn: new BN(quoteIn.toString()), minTokensOut: new BN(minOut.toString()), quoteMint: Q, quoteTokenProgram: QP });
const rawBuy = await buyIx(inbox, 100_000_000n);
out.steps.buyAccounts = rawBuy.keys.map((k) => k.pubkey.toBase58());
const buybackRecipientAta = rawBuy.keys[13].pubkey;
out.steps.buybackFeeRecipientAtaExistsBefore = (await describeAccount(conn, buybackRecipientAta)).exists;
await airdrop(conn, inbox, 1);
must(await trySend(conn, "fund inbox USDC ATA with 100 USDC (deposit)", [createAta(payer.publicKey, Q, inbox, QP), createMintToInstruction(Q, inboxQ, payer.publicKey, 100_000_000n)], [payer]), "fund inbox");
// 2a. without creating the buyback fee recipient's USDC ATA first
const inboxLamBefore = await lamports(conn, inbox);
let pdaBuy = await trySend(conn, "PDA buy_exact_quote_in_v3 100 USDC (no pre-created recipient ATA)", [createAta(cranker.publicKey, mint.publicKey, inbox, TOKEN_2022_PROGRAM_ID), asInbox(proxy, mint.publicKey, inbox, bump, rawBuy)], [cranker]);
out.steps.pdaBuyWithoutRecipientAta = { ok: pdaBuy.ok, error: pdaBuy.error, logs: pdaBuy.ok ? undefined : pdaBuy.logs?.slice(-8) };
if (!pdaBuy.ok) {
  // the wallet behind that ATA: find it among Global.buybackFeeRecipients
  const global: any = await sdk.fetchGlobal();
  const owner = (global.buybackFeeRecipients as PublicKey[]).find((w) => ata(Q, w, QP).equals(buybackRecipientAta));
  out.steps.buybackRecipientWallet = owner?.toBase58() ?? "not found among Global.buybackFeeRecipients";
  pdaBuy = await trySend(
    conn,
    "PDA buy 100 USDC (recipient ATA created first by cranker)",
    [createAta(cranker.publicKey, Q, owner!, QP), createAta(cranker.publicKey, mint.publicKey, inbox, TOKEN_2022_PROGRAM_ID), asInbox(proxy, mint.publicKey, inbox, bump, rawBuy)],
    [cranker],
  );
}
const pdaBuyTx = pdaBuy.signature ? await conn.getTransaction(pdaBuy.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
out.steps.pdaBuy = {
  ok: pdaBuy.ok,
  error: pdaBuy.error,
  logs: pdaBuy.ok ? undefined : pdaBuy.logs?.slice(-10),
  cu: pdaBuyTx?.meta?.computeUnitsConsumed,
  inboxLamportsBefore: inboxLamBefore,
  inboxLamportsAfter: await lamports(conn, inbox),
  inboxUsdcAfter: (await tokBal(conn, inboxQ)).toString(),
  inboxCoinAfter: (await tokBal(conn, inboxBase)).toString(),
  volumeAccumulator: await describeAccount(conn, userVolumeAccumulatorPda(inbox)),
  curve: await curveState(conn, mint.publicKey),
};

// --- 3. public trades, fee accrual ------------------------------------------------
const c0 = await curveState(conn, mint.publicKey);
must(await trySend(conn, "trader buy 1000 USDC", [createAta(trader.publicKey, mint.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID), await buyIx(trader.publicKey, 1_000_000_000n)], [trader]), "trader buy");
const c1 = await curveState(conn, mint.publicKey);
const traderTokens = await tokBal(conn, traderBase);
const sellIx = await PUMP_SDK.getSellV3InstructionRaw({ user: trader.publicKey, mint: mint.publicKey, amount: new BN((traderTokens / 4n).toString()), quoteAmount: new BN(1), quoteMint: Q, quoteTokenProgram: QP });
const sell = await trySend(conn, "trader sell_v3 a quarter", [sellIx], [trader]);
const c2 = await curveState(conn, mint.publicKey);
out.steps.trades = {
  buy1000: {
    creatorFeeAccrued: (BigInt(c1.creatorFeeUnswept) - BigInt(c0.creatorFeeUnswept)).toString(),
    protocolFeeAccrued: (BigInt(c1.protocolFeesUnswept) - BigInt(c0.protocolFeesUnswept)).toString(),
    creatorFeeBpsOfSpend: Number((BigInt(c1.creatorFeeUnswept) - BigInt(c0.creatorFeeUnswept)) * 1_000_000n / 1_000_000_000n) / 100,
  },
  sell: { ok: sell.ok, error: sell.error, creatorFeeAccrued: (BigInt(c2.creatorFeeUnswept) - BigInt(c1.creatorFeeUnswept)).toString() },
  curveLamportsUnchanged: c0.lamports === c2.lamports,
  curveAfter: c2,
  creatorVaultLamports: await lamports(conn, creatorVault),
  creatorVaultUsdc: (await tokBal(conn, creatorVaultQ)).toString(),
};

// --- 4. collect into a token account owned by the PDA --------------------------------
const sweepIx = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint: mint.publicKey, creator: inbox, quoteMint: Q, quoteTokenProgram: QP });
const collectIx = await collectCreatorFeeV2(conn, inbox, Q, QP);
out.steps.collectAccounts = collectIx.keys.map((k) => `${k.pubkey.toBase58()}${k.isWritable ? "*" : ""}`);
// close-ish check: what happens when the inbox's USDC ATA does not exist? Use a second,
// throwaway creator for that: cannot close inboxQ without the PDA, so test on balances instead.
const inboxQBefore = await tokBal(conn, inboxQ);
const inboxLam1 = await lamports(conn, inbox);
const crankerLam1 = await lamports(conn, cranker.publicKey);
const col = await trySend(conn, "sweep_creator_fee + collect_creator_fee_v2 (USDC)", [sweepIx, collectIx], [cranker]);
const colTx = col.signature ? await conn.getTransaction(col.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
out.steps.collect = {
  ok: col.ok,
  error: col.error,
  logs: col.ok ? undefined : col.logs?.slice(-10),
  cu: colTx?.meta?.computeUnitsConsumed,
  inboxUsdcGain: ((await tokBal(conn, inboxQ)) - inboxQBefore).toString(),
  inboxLamportsChange: (await lamports(conn, inbox)) - inboxLam1,
  crankerLamportsChange: (await lamports(conn, cranker.publicKey)) - crankerLam1,
  creatorVaultUsdcAfter: (await tokBal(conn, creatorVaultQ)).toString(),
  creatorVaultAccount: await describeAccount(conn, creatorVault),
  creatorVaultUsdcAccount: await describeAccount(conn, creatorVaultQ),
  curveCreatorFeeAfter: (await curveState(conn, mint.publicKey)).creatorFeeUnswept,
};

// 4b. a creator whose USDC ATA does NOT exist: does collect create it, fail, or skip?
{
  const mint2 = Keypair.generate();
  const [inbox2] = inboxPda(proxy, mint2.publicKey);
  const ix2 = await PUMP_SDK.createV2Instruction({ mint: mint2.publicKey, name: "U2", symbol: "U2", uri: "https://example.invalid/u2.json", creator: inbox2, user: payer.publicKey, mayhemMode: false, quoteMint: Q, quoteTokenProgram: QP });
  must(await trySend(conn, "create second USDC coin (creator = fresh PDA, no accounts)", [ix2], [payer, mint2]), "create2");
  must(
    await trySend(conn, "trader buys 500 USDC of coin 2", [createAta(trader.publicKey, mint2.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID), await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint: mint2.publicKey, spendableQuoteIn: new BN(500_000_000), minTokensOut: new BN(1), quoteMint: Q, quoteTokenProgram: QP })], [trader]),
    "buy2",
  );
  const sweep2 = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint: mint2.publicKey, creator: inbox2, quoteMint: Q, quoteTokenProgram: QP });
  const collect2 = await collectCreatorFeeV2(conn, inbox2, Q, QP);
  const r = await trySend(conn, "coin 2: sweep + collect with NO creator USDC ATA and NO lamports on the PDA", [sweep2, collect2], [cranker]);
  const inbox2Q = ata(Q, inbox2, QP);
  out.steps.collectWithoutAta = {
    ok: r.ok,
    error: r.error,
    logs: r.logs?.slice(-10),
    inbox2: await describeAccount(conn, inbox2),
    inbox2UsdcAta: await describeAccount(conn, inbox2Q),
    inbox2Usdc: (await tokBal(conn, inbox2Q)).toString(),
    creatorVault2Usdc: (await tokBal(conn, ata(Q, creatorVaultPda(inbox2), QP))).toString(),
  };
  if ((await tokBal(conn, inbox2Q)) === 0n) {
    const r2 = await trySend(conn, "coin 2: cranker creates the PDA's USDC ATA, then sweep + collect", [createAta(cranker.publicKey, Q, inbox2, QP), sweep2, collect2], [cranker]);
    out.steps.collectAfterCreatingAta = { ok: r2.ok, error: r2.error, logs: r2.ok ? undefined : r2.logs?.slice(-10), inbox2Usdc: (await tokBal(conn, inbox2Q)).toString(), inbox2: await describeAccount(conn, inbox2) };
  }
}

// --- 5. fee schedule and market-cap unit ------------------------------------------------
out.steps.feeViews = {
  usdcCurve_mcap0: await viewFees(conn, payer.publicKey, "curve", 0n, Q),
  usdcCurve_mcap1e12: await viewFees(conn, payer.publicKey, "curve", 1_000_000_000_000n, Q),
  usdcPool_below59k: await viewFees(conn, payer.publicKey, "pool", 58_999_999_999n, Q),
  usdcPool_at59k: await viewFees(conn, payer.publicKey, "pool", 59_000_000_000n, Q),
  usdcPool_at20m: await viewFees(conn, payer.publicKey, "pool", 20_000_000_000_000n, Q),
  solPool_below420: await viewFees(conn, payer.publicKey, "pool", 419_999_999_999n, new PublicKey("So11111111111111111111111111111111111111112")),
  solPool_at420: await viewFees(conn, payer.publicKey, "pool", 420_000_000_000n, new PublicKey("So11111111111111111111111111111111111111112")),
  exoticCurve: await viewFees(conn, payer.publicKey, "curve", 123n, mint.publicKey),
  exoticPool: await viewFees(conn, payer.publicKey, "pool", 123n, mint.publicKey),
};

// --- 6. graduate -----------------------------------------------------------------------
console.log("6. buying out the USDC curve");
let c = await curveState(conn, mint.publicKey);
out.steps.beforeGraduation = c;
for (let i = 0; i < 12 && !c.complete; i++) {
  must(await trySend(conn, `trader buy 3000 USDC #${i + 1}`, [await buyIx(trader.publicKey, 3_000_000_000n)], [trader], { quiet: true }), "curve buy");
  c = await curveState(conn, mint.publicKey);
}
out.steps.curveComplete = c;
if (!c.complete) throw new Error("curve did not complete");
const global: any = await sdk.fetchGlobal();
const migrateIx = await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint: mint.publicKey, user: cranker.publicKey, quoteMint: Q, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: QP });
const crankerLam2 = await lamports(conn, cranker.publicKey);
const mig = await trySend(conn, "migrate_v2 (USDC) by a stranger", [migrateIx], [cranker], { cu: 1_000_000 });
const migTx = mig.signature ? await conn.getTransaction(mig.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
const poolKey = canonicalPumpPoolPdaWithQuote(mint.publicKey, Q);
const poolInfo = await conn.getAccountInfo(poolKey, "confirmed");
const pool: any = poolInfo ? amm.coder.accounts.decode("pool", poolInfo.data) : null;
const readPool = async () => {
  const p: any = amm.coder.accounts.decode("pool", (await conn.getAccountInfo(poolKey, "confirmed"))!.data);
  const base = await tokBal(conn, p.poolBaseTokenAccount);
  const quoteVault = await tokBal(conn, p.poolQuoteTokenAccount);
  const eff = quoteVault + BigInt(p.virtualQuoteReserves.toString());
  const supply = BigInt((await conn.getTokenSupply(mint.publicKey, "confirmed")).value.amount);
  return {
    base: base.toString(),
    quoteVault: quoteVault.toString(),
    virtualQuote: p.virtualQuoteReserves.toString(),
    effectiveQuote: eff.toString(),
    creatorFees: p.creatorFees.toString(),
    protocolFees: p.protocolFees.toString(),
    creatorFeeBps: p.creatorFeeBps.toString(),
    supply: supply.toString(),
    marketCap: ((eff * supply) / base).toString(),
  };
};
out.steps.migrate = {
  ok: mig.ok,
  error: mig.error,
  logs: mig.ok ? undefined : mig.logs?.slice(-14),
  cu: migTx?.meta?.computeUnitsConsumed,
  crankerLamportsChange: (await lamports(conn, cranker.publicKey)) - crankerLam2,
  pool: poolKey.toBase58(),
  poolExists: !!poolInfo,
  poolDataLen: poolInfo?.data.length,
  coinCreatorIsInbox: pool?.coinCreator.equals(inbox),
  poolQuoteMint: pool?.quoteMint.toBase58(),
  poolCreatorIsPoolAuthority: pool?.creator.toBase58(),
  state: pool ? await readPool() : null,
  curveAfter: await curveState(conn, mint.publicKey),
};
must(mig, "migrate");

// --- 7. AMM trades and fee route --------------------------------------------------------
const ammGlobalConfig = PublicKey.findProgramAddressSync([Buffer.from("global_config")], amm.programId)[0];
const gc: any = amm.coder.accounts.decode("globalConfig", (await conn.getAccountInfo(ammGlobalConfig))!.data);
const ammBuybackWallet: PublicKey = (gc.buybackFeeRecipients as PublicKey[]).find((k) => !k.equals(PublicKey.default))!;
const ammVolAcc = (u: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("user_volume_accumulator"), u.toBuffer()], amm.programId)[0];
const ammBuy = async (user: PublicKey, quoteIn: bigint, minOut = 1n) =>
  amm.methods
    .buyExactQuoteInV2(new BN(quoteIn.toString()), new BN(minOut.toString()))
    .accountsPartial({
      pool: poolKey,
      user,
      globalConfig: ammGlobalConfig,
      baseMint: mint.publicKey,
      quoteMint: Q,
      userBaseTokenAccount: ata(mint.publicKey, user, TOKEN_2022_PROGRAM_ID),
      userQuoteTokenAccount: ata(Q, user, QP),
      poolBaseTokenAccount: pool.poolBaseTokenAccount,
      poolQuoteTokenAccount: pool.poolQuoteTokenAccount,
      baseTokenProgram: TOKEN_2022_PROGRAM_ID,
      quoteTokenProgram: QP,
      userVolumeAccumulator: ammVolAcc(user),
      feeConfig: feeConfigPda(amm.programId),
      buybackFeeRecipient: ata(Q, ammBuybackWallet, QP),
    })
    .instruction();
const p0 = await readPool();
const tb0 = await tokBal(conn, traderBase);
const tq0 = await tokBal(conn, traderQ);
const ab = await trySend(conn, "PumpSwap buy_exact_quote_in_v2 2000 USDC (trader)", [createAta(trader.publicKey, Q, ammBuybackWallet, QP), await ammBuy(trader.publicKey, 2_000_000_000n)], [trader]);
const p1 = ab.ok ? await readPool() : null;
out.steps.ammBuy = {
  ok: ab.ok,
  error: ab.error,
  logs: ab.ok ? undefined : ab.logs?.slice(-12),
  poolBefore: p0,
  poolAfter: p1,
  tokensOut: ((await tokBal(conn, traderBase)) - tb0).toString(),
  usdcSpent: (tq0 - (await tokBal(conn, traderQ))).toString(),
  creatorFeeAccrued: p1 ? (BigInt(p1.creatorFees) - BigInt(p0.creatorFees)).toString() : null,
  feeViewAtThatMcap: await viewFees(conn, payer.publicKey, "pool", BigInt(p0.marketCap), Q),
};

// PDA buys on the pool with USDC (the AMM buyback building block)
must(await trySend(conn, "top up inbox USDC by 50", [createMintToInstruction(Q, inboxQ, payer.publicKey, 50_000_000n)], [payer], { quiet: true }), "topup");
const inboxLam3 = await lamports(conn, inbox);
const pdaAmm = await trySend(conn, "PDA PumpSwap buy_exact_quote_in_v2 50 USDC", [asInbox(proxy, mint.publicKey, inbox, bump, await ammBuy(inbox, 50_000_000n))], [cranker]);
const pdaAmmTx = pdaAmm.signature ? await conn.getTransaction(pdaAmm.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
out.steps.pdaAmmBuy = { ok: pdaAmm.ok, error: pdaAmm.error, logs: pdaAmm.ok ? undefined : pdaAmm.logs?.slice(-12), cu: pdaAmmTx?.meta?.computeUnitsConsumed, inboxLamportsChange: (await lamports(conn, inbox)) - inboxLam3, inboxCoin: (await tokBal(conn, inboxBase)).toString() };
// burn what the PDA holds (Token-2022 burn signed by the PDA)
const held = await tokBal(conn, inboxBase);
const burn = await trySend(conn, "PDA burns its coins", [asInbox(proxy, mint.publicKey, inbox, bump, createBurnInstruction(inboxBase, mint.publicKey, inbox, held, [], TOKEN_2022_PROGRAM_ID))], [cranker]);
out.steps.pdaBurn = { ok: burn.ok, error: burn.error, burned: held.toString(), supplyAfter: (await conn.getTokenSupply(mint.publicKey, "confirmed")).value.amount };

// AMM creator fee route: sweep (pool -> AMM creator vault ATA) -> transfer_creator_fees_to_pump_v2 -> collect_creator_fee_v2
const ammVaultAuth = PublicKey.findProgramAddressSync([Buffer.from("creator_vault"), inbox.toBuffer()], amm.programId)[0];
const ammVaultAta = ata(Q, ammVaultAuth, QP);
const sweepAmm = await amm.methods
  .sweepCreatorFee()
  .accountsPartial({ payer: cranker.publicKey, globalConfig: ammGlobalConfig, pool: poolKey, quoteMint: Q, quoteTokenProgram: QP, poolQuoteTokenAccount: pool.poolQuoteTokenAccount, recipient: ammVaultAuth, recipientTokenAccount: ammVaultAta })
  .instruction();
const transferIx = await amm.methods
  .transferCreatorFeesToPumpV2()
  .accountsPartial({ payer: cranker.publicKey, quoteMint: Q, tokenProgram: QP, coinCreator: inbox, coinCreatorVaultAuthority: ammVaultAuth, coinCreatorVaultAta: ammVaultAta, pumpCreatorVault: creatorVault, pumpCreatorVaultAta: creatorVaultQ })
  .instruction();
const pBefore = await readPool();
const inboxQ3 = await tokBal(conn, inboxQ);
const inboxLam4 = await lamports(conn, inbox);
const crankerLam4 = await lamports(conn, cranker.publicKey);
const route = await trySend(conn, "AMM sweep_creator_fee + transfer_creator_fees_to_pump_v2 + collect_creator_fee_v2 (USDC)", [sweepAmm, transferIx, collectIx], [cranker]);
const routeTx = route.signature ? await conn.getTransaction(route.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
out.steps.ammFeeRoute = {
  ok: route.ok,
  error: route.error,
  logs: route.ok ? undefined : route.logs?.slice(-14),
  cu: routeTx?.meta?.computeUnitsConsumed,
  poolCreatorFeesBefore: pBefore.creatorFees,
  poolCreatorFeesAfter: (await readPool()).creatorFees,
  inboxUsdcGain: ((await tokBal(conn, inboxQ)) - inboxQ3).toString(),
  inboxLamportsChange: (await lamports(conn, inbox)) - inboxLam4,
  crankerLamportsChange: (await lamports(conn, cranker.publicKey)) - crankerLam4,
  ammVaultAtaAfter: (await tokBal(conn, ammVaultAta)).toString(),
  poolAfter: await readPool(),
};

// curve-side leftovers after migration
const left = await trySend(conn, "post-migration pump sweep_creator_fee + collect (USDC)", [sweepIx, collectIx], [cranker]);
out.steps.curveLeftoversAfterMigration = { ok: left.ok, error: left.error, logs: left.ok ? undefined : left.logs?.slice(-8), inboxUsdc: (await tokBal(conn, inboxQ)).toString() };

out.addresses = { mint: mint.publicKey.toBase58(), inbox: inbox.toBase58(), pool: poolKey.toBase58() };
console.log(JSON.stringify(out, null, 1));
saveResult("08-usdc-pair", out);
