// SPIKE 09 (V2 design, F7): custom pairs with a creator-chosen creator fee rate.
// Local validator only. Needs the signer proxy (deploy-signer.sh) and the
// quote-control fixture (patch-usdc-mint.ts DoGEV7LASBkQbibMc5k5vKnTZoMg423GpJ5QtJEGfm7R).
//   Part X: quote = a quote-control mint (plain SPL Token, 8 decimals)
//   Part Y: quote = another pump coin A (Token-2022), itself SOL-paired
// For each: bounds of creator_fee_bps, the curve's seed, the rate actually
// charged, where fees accrue, collection into a PDA-owned token account, a buy
// signed by the PDA, graduation, the pool's creator fee, the AMM fee route.
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { createMintToInstruction } from "@solana/spl-token";
import {
  PUMP_SDK,
  OnlinePumpSdk,
  canonicalPumpPoolPda,
  canonicalPumpPoolPdaWithQuote,
  creatorVaultPda,
  getPumpAmmProgram,
} from "@pump-fun/pump-sdk";
import BN from "bn.js";
import { WSOL, airdrop, describeAccount, inboxPda, lamports, loadOrCreateKeypair, localConnection, must, saveResult, trySend } from "./lib";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, asInbox, ata, collectCreatorFeeV2, createAta, curveState, feeConfigPda, tokBal, viewFees } from "./quote-lib";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer");
const trader = loadOrCreateKeypair("spike-trader");
const cranker = loadOrCreateKeypair("spike-cranker");
const proxy = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, cranker]) if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);
while ((await lamports(conn, trader.publicKey)) < 600e9) await airdrop(conn, trader.publicKey, 500);
if (!(await describeAccount(conn, proxy)).exists) throw new Error("signer proxy not deployed: run deploy-signer.sh");

const sdk = new OnlinePumpSdk(conn);
const amm = getPumpAmmProgram(conn);
const ammGlobalConfig = PublicKey.findProgramAddressSync([Buffer.from("global_config")], amm.programId)[0];
const gc: any = amm.coder.accounts.decode("globalConfig", (await conn.getAccountInfo(ammGlobalConfig))!.data);
const global: any = await sdk.fetchGlobal();
const ammBuybackWallet: PublicKey = (gc.buybackFeeRecipients as PublicKey[]).find((k) => !k.equals(PublicKey.default))!;
const ammVolAcc = (u: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("user_volume_accumulator"), u.toBuffer()], amm.programId)[0];
const txInfo = async (sig?: string) => (sig ? await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null);
const out: any = {
  ammGlobalConfig: { creatorFeeConfigurable: gc.creatorFeeConfigurable, maxConfigurableCreatorFeeBps: gc.maxConfigurableCreatorFeeBps?.toString(), coinCreatorFeeBasisPoints: gc.coinCreatorFeeBasisPoints?.toString() },
  pumpGlobal: { creatorFeeConfigurable: global.creatorFeeConfigurable, max: global.maxConfigurableCreatorFeeBps.toString(), maxCurveDepth: global.maxCurveDepth },
};

async function createOn(label: string, Q: PublicKey, QP: PublicKey, creatorFeeBps: number | null, pumpQuote?: any) {
  const mint = Keypair.generate();
  const [inbox, bump] = inboxPda(proxy, mint.publicKey);
  const ix = await PUMP_SDK.createV2Instruction({
    mint: mint.publicKey,
    name: "Pair Spike",
    symbol: "PSPK",
    uri: "https://example.invalid/p.json",
    creator: inbox,
    user: payer.publicKey,
    mayhemMode: false,
    quoteMint: Q,
    quoteTokenProgram: QP,
    ...(creatorFeeBps === null ? {} : { creatorFeeBps: new BN(creatorFeeBps) }),
    ...(pumpQuote ? { pumpQuote } : {}),
  });
  const r = await trySend(conn, `${label}: create_v2 creator_fee_bps=${creatorFeeBps}`, [ix], [payer, mint], { cu: 800_000, quiet: true });
  const t = await txInfo(r.signature);
  const err = r.ok ? undefined : (r.logs ?? []).filter((l) => /Error Code|custom program error/.test(l)).slice(-2);
  console.log(`  ${r.ok ? "[ok]  " : "[FAIL]"} ${label}: create_v2 creator_fee_bps=${creatorFeeBps} ${err ? err.join(" | ") : ""}`);
  return { mint, inbox, bump, ok: r.ok, err, cu: t?.meta?.computeUnitsConsumed, accounts: ix.keys.length, curve: r.ok ? await curveState(conn, mint.publicKey) : null };
}

async function lifecycle(label: string, Q: PublicKey, QP: PublicKey, fee: number, traderQuoteBudget: bigint, pumpQuoteFn?: () => Promise<any>) {
  const res: any = {};
  // bounds
  res.bounds = {};
  for (const f of [null, 0, 1, 29, 30, 100, 101]) {
    const c = await createOn(label, Q, QP, f, pumpQuoteFn ? await pumpQuoteFn() : undefined);
    res.bounds[String(f)] = { ok: c.ok, err: c.err, storedCreatorFeeBps: c.curve?.creatorFeeBps, cu: c.cu, accounts: c.accounts };
  }
  const c = await createOn(label, Q, QP, fee, pumpQuoteFn ? await pumpQuoteFn() : undefined);
  if (!c.ok) throw new Error(`${label}: create failed`);
  const { mint, inbox, bump } = c;
  res.create = { cu: c.cu, accounts: c.accounts, curve: c.curve };
  const inboxQ = ata(Q, inbox, QP);
  const inboxBase = ata(mint.publicKey, inbox, TOKEN_2022_PROGRAM_ID);
  const traderQ = ata(Q, trader.publicKey, QP);
  const traderBase = ata(mint.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID);
  const buyIx = (user: PublicKey, quoteIn: bigint) =>
    PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user, mint: mint.publicKey, spendableQuoteIn: new BN(quoteIn.toString()), minTokensOut: new BN(1), quoteMint: Q, quoteTokenProgram: QP });
  const probe = await buyIx(trader.publicKey, 1n);
  const recipientAta = probe.keys[13].pubkey;
  const recipientWallet = (global.buybackFeeRecipients as PublicKey[]).find((w) => ata(Q, w, QP).equals(recipientAta))!;
  res.buybackRecipientAtaExisted = (await describeAccount(conn, recipientAta)).exists;
  const pre: TransactionInstruction[] = [createAta(trader.publicKey, Q, recipientWallet, QP), createAta(trader.publicKey, mint.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID)];

  // a public buy: observe the rates charged
  const unit = traderQuoteBudget / 100n;
  const c0 = await curveState(conn, mint.publicKey);
  const tq0 = await tokBal(conn, traderQ);
  const b = await trySend(conn, `${label}: trader buy_exact_quote_in_v3 ${unit}`, [...pre, await buyIx(trader.publicKey, unit)], [trader]);
  if (!b.ok) { res.buy = { ok: false, error: b.error, logs: b.logs?.slice(-10) }; return res; }
  const c1 = await curveState(conn, mint.publicKey);
  const spent = tq0 - (await tokBal(conn, traderQ));
  const cFee = BigInt(c1.creatorFeeUnswept) - BigInt(c0.creatorFeeUnswept);
  const pFee = BigInt(c1.protocolFeesUnswept) - BigInt(c0.protocolFeesUnswept);
  const netIn = BigInt(c1.realQuote) - BigInt(c0.realQuote);
  res.buy = {
    cu: (await txInfo(b.signature))?.meta?.computeUnitsConsumed,
    spent: spent.toString(),
    intoCurve: netIn.toString(),
    creatorFee: cFee.toString(),
    protocolFeeLeftOnCurve: pFee.toString(),
    creatorFeeBpsOfNet: Number((cFee * 1_000_000n) / netIn) / 100,
    totalFeeBpsOfNet: Number(((spent - netIn) * 1_000_000n) / netIn) / 100,
    feeView: await viewFees(conn, payer.publicKey, "curve", BigInt(c0.marketCap), Q),
    curveLamportsUnchanged: c0.lamports === c1.lamports,
  };

  // collect into a token account owned by the PDA
  const sweepIx = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint: mint.publicKey, creator: inbox, quoteMint: Q, quoteTokenProgram: QP });
  const collectIx = await collectCreatorFeeV2(conn, inbox, Q, QP);
  const col = await trySend(conn, `${label}: create PDA quote ATA + sweep + collect`, [createAta(cranker.publicKey, Q, inbox, QP), sweepIx, collectIx], [cranker]);
  res.collect = { ok: col.ok, error: col.error, logs: col.ok ? undefined : col.logs?.slice(-10), cu: (await txInfo(col.signature))?.meta?.computeUnitsConsumed, inboxQuote: (await tokBal(conn, inboxQ)).toString(), inboxAccount: await describeAccount(conn, inbox) };

  // the PDA buys with the fees it just collected (buyback building block)
  await airdrop(conn, inbox, 1);
  const have = await tokBal(conn, inboxQ);
  const lam0 = await lamports(conn, inbox);
  const pb = await trySend(conn, `${label}: PDA buys with ${have} collected quote`, [createAta(cranker.publicKey, mint.publicKey, inbox, TOKEN_2022_PROGRAM_ID), asInbox(proxy, mint.publicKey, inbox, bump, await buyIx(inbox, have))], [cranker]);
  res.pdaBuy = { ok: pb.ok, error: pb.error, logs: pb.ok ? undefined : pb.logs?.slice(-10), cu: (await txInfo(pb.signature))?.meta?.computeUnitsConsumed, inboxLamportsChange: (await lamports(conn, inbox)) - lam0, inboxCoin: (await tokBal(conn, inboxBase)).toString(), inboxQuoteLeft: (await tokBal(conn, inboxQ)).toString() };

  // graduate
  let cs = await curveState(conn, mint.publicKey);
  res.beforeGraduation = { marketCap: cs.marketCap, vQuote: cs.vQuote, realQuote: cs.realQuote };
  for (let i = 0; i < 40 && !cs.complete; i++) {
    const bal = await tokBal(conn, traderQ);
    const amt = bal < unit * 10n ? bal : unit * 10n;
    if (amt === 0n) break;
    const r = await trySend(conn, `${label}: curve buy #${i + 1}`, [await buyIx(trader.publicKey, amt)], [trader], { quiet: true });
    if (!r.ok) { res.graduationBuyError = { error: r.error, logs: r.logs?.slice(-8) }; break; }
    cs = await curveState(conn, mint.publicKey);
  }
  res.curveComplete = cs;
  if (!cs.complete) return res;
  const migrateIx = await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint: mint.publicKey, user: cranker.publicKey, quoteMint: Q, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: QP });
  const crLam = await lamports(conn, cranker.publicKey);
  const mig = await trySend(conn, `${label}: migrate_v2`, [migrateIx], [cranker], { cu: 1_200_000 });
  const poolKey = canonicalPumpPoolPdaWithQuote(mint.publicKey, Q);
  res.migrate = { ok: mig.ok, error: mig.error, logs: mig.ok ? undefined : mig.logs?.slice(-14), cu: (await txInfo(mig.signature))?.meta?.computeUnitsConsumed, crankerLamportsChange: (await lamports(conn, cranker.publicKey)) - crLam, pool: poolKey.toBase58() };
  if (!mig.ok) return res;
  const pool: any = amm.coder.accounts.decode("pool", (await conn.getAccountInfo(poolKey, "confirmed"))!.data);
  const readPool = async () => {
    const p: any = amm.coder.accounts.decode("pool", (await conn.getAccountInfo(poolKey, "confirmed"))!.data);
    const base = await tokBal(conn, p.poolBaseTokenAccount);
    const quoteVault = await tokBal(conn, p.poolQuoteTokenAccount);
    const eff = quoteVault + BigInt(p.virtualQuoteReserves.toString());
    const supply = BigInt((await conn.getTokenSupply(mint.publicKey, "confirmed")).value.amount);
    return { base: base.toString(), quoteVault: quoteVault.toString(), virtualQuote: p.virtualQuoteReserves.toString(), effectiveQuote: eff.toString(), creatorFees: p.creatorFees.toString(), protocolFees: p.protocolFees.toString(), creatorFeeBps: p.creatorFeeBps.toString(), coinCreatorIsInbox: p.coinCreator.equals(inbox), marketCap: ((eff * supply) / base).toString() };
  };
  const p0 = await readPool();
  res.pool = p0;
  const ammBuy = (user: PublicKey, quoteIn: bigint) =>
    amm.methods
      .buyExactQuoteInV2(new BN(quoteIn.toString()), new BN(1))
      .accountsPartial({
        pool: poolKey, user, globalConfig: ammGlobalConfig, baseMint: mint.publicKey, quoteMint: Q,
        userBaseTokenAccount: ata(mint.publicKey, user, TOKEN_2022_PROGRAM_ID), userQuoteTokenAccount: ata(Q, user, QP),
        poolBaseTokenAccount: pool.poolBaseTokenAccount, poolQuoteTokenAccount: pool.poolQuoteTokenAccount,
        baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: QP,
        userVolumeAccumulator: ammVolAcc(user), feeConfig: feeConfigPda(amm.programId), buybackFeeRecipient: ata(Q, ammBuybackWallet, QP),
      })
      .instruction();
  const tq1 = await tokBal(conn, traderQ);
  const amt = (await tokBal(conn, traderQ)) < unit ? await tokBal(conn, traderQ) : unit;
  const ab = await trySend(conn, `${label}: PumpSwap buy_exact_quote_in_v2 ${amt}`, [createAta(trader.publicKey, Q, ammBuybackWallet, QP), await ammBuy(trader.publicKey, amt)], [trader]);
  const p1 = ab.ok ? await readPool() : null;
  const ammSpent = tq1 - (await tokBal(conn, traderQ));
  res.ammBuy = {
    ok: ab.ok, error: ab.error, logs: ab.ok ? undefined : ab.logs?.slice(-12),
    spent: ammSpent.toString(),
    creatorFeeAccrued: p1 ? (BigInt(p1.creatorFees) - BigInt(p0.creatorFees)).toString() : null,
    creatorFeeBpsOfSpend: p1 && ammSpent > 0n ? Number(((BigInt(p1.creatorFees) - BigInt(p0.creatorFees)) * 1_000_000n) / ammSpent) / 100 : null,
    feeView: await viewFees(conn, payer.publicKey, "pool", BigInt(p0.marketCap), Q),
    poolAfter: p1,
  };
  // AMM creator-fee route to the PDA's token account
  const ammVaultAuth = PublicKey.findProgramAddressSync([Buffer.from("creator_vault"), inbox.toBuffer()], amm.programId)[0];
  const ammVaultAta = ata(Q, ammVaultAuth, QP);
  const creatorVault = creatorVaultPda(inbox);
  const sweepAmm = await amm.methods.sweepCreatorFee().accountsPartial({ payer: cranker.publicKey, globalConfig: ammGlobalConfig, pool: poolKey, quoteMint: Q, quoteTokenProgram: QP, poolQuoteTokenAccount: pool.poolQuoteTokenAccount, recipient: ammVaultAuth, recipientTokenAccount: ammVaultAta }).instruction();
  const transferIx = await amm.methods.transferCreatorFeesToPumpV2().accountsPartial({ payer: cranker.publicKey, quoteMint: Q, tokenProgram: QP, coinCreator: inbox, coinCreatorVaultAuthority: ammVaultAuth, coinCreatorVaultAta: ammVaultAta, pumpCreatorVault: creatorVault, pumpCreatorVaultAta: ata(Q, creatorVault, QP) }).instruction();
  const iq = await tokBal(conn, inboxQ);
  const route = await trySend(conn, `${label}: AMM sweep + transfer_creator_fees_to_pump_v2 + collect`, [sweepAmm, transferIx, collectIx], [cranker]);
  res.ammFeeRoute = { ok: route.ok, error: route.error, logs: route.ok ? undefined : route.logs?.slice(-14), cu: (await txInfo(route.signature))?.meta?.computeUnitsConsumed, inboxQuoteGain: ((await tokBal(conn, inboxQ)) - iq).toString(), poolCreatorFeesAfter: (await readPool()).creatorFees };
  // PDA buys on the pool
  const have2 = await tokBal(conn, inboxQ);
  const pab = await trySend(conn, `${label}: PDA PumpSwap buy with ${have2}`, [asInbox(proxy, mint.publicKey, inbox, bump, await ammBuy(inbox, have2))], [cranker]);
  res.pdaAmmBuy = { ok: pab.ok, error: pab.error, logs: pab.ok ? undefined : pab.logs?.slice(-12), cu: (await txInfo(pab.signature))?.meta?.computeUnitsConsumed, inboxCoin: (await tokBal(conn, inboxBase)).toString() };
  res.addresses = { mint: mint.publicKey.toBase58(), inbox: inbox.toBase58(), pool: poolKey.toBase58() };
  return res;
}

// ---------------- Part X: quote-control mint --------------------------------------------
const DOGE = new PublicKey("DoGEV7LASBkQbibMc5k5vKnTZoMg423GpJ5QtJEGfm7R");
if (process.env.SKIP_X !== "1") {
  console.log("Part X: quote-control mint (SPL Token, 8 decimals)");
  must(await trySend(conn, "mint 5,000,000 test tokens of the quote-control mint to trader", [createAta(payer.publicKey, DOGE, trader.publicKey, TOKEN_PROGRAM_ID), createMintToInstruction(DOGE, ata(DOGE, trader.publicKey, TOKEN_PROGRAM_ID), payer.publicKey, 500_000_000_000_000n)], [payer]), "mint qc");
  out.quoteControl = await lifecycle("QC", DOGE, TOKEN_PROGRAM_ID, 100, 60_000_000_000_000n);
  saveResult("09-custom-pair", out);
}

// ---------------- Part Y: pump coin as quote --------------------------------------------
console.log("Part Y: pump coin A as quote");
const A = Keypair.generate();
const aCreator = Keypair.generate().publicKey;
must(await trySend(conn, "create coin A (SOL pair)", [await PUMP_SDK.createV2Instruction({ mint: A.publicKey, name: "Quote A", symbol: "QA", uri: "https://example.invalid/a.json", creator: aCreator, user: payer.publicKey, mayhemMode: false })], [payer, A]), "create A");
const buyA = async (lamportsIn: bigint) =>
  trySend(conn, `trader buys A with ${Number(lamportsIn) / 1e9} SOL`, [createAta(trader.publicKey, A.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID), await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint: A.publicKey, spendableQuoteIn: new BN(lamportsIn.toString()), minTokensOut: new BN(1) })], [trader], { quiet: true });
must(await buyA(10_000_000_000n), "buy A");
const aBefore = await curveState(conn, A.publicKey);
const pumpQuoteFn = async () => (await sdk.fetchPumpQuote(A.publicKey, { global }))!.accounts;
// Y1: A still on its curve. Bounds + a coin, traded with the A the trader has (not graduated: the trader cannot hold enough A while A is on its curve).
out.pumpCoinQuote_onCurve = await lifecycle("PC(A on curve)", A.publicKey, TOKEN_2022_PROGRAM_ID, 100, await tokBal(conn, ata(A.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID)), pumpQuoteFn);
out.pumpCoinQuote_onCurve.quoteCoinA = { marketCapLamports: aBefore.marketCap, vQuote: aBefore.vQuote, vToken: aBefore.vToken };
saveResult("09-custom-pair", out);

// Y2: graduate A, migrate it, then a coin quoted in the migrated A, driven to graduation.
let a = await curveState(conn, A.publicKey);
for (let i = 0; i < 8 && !a.complete; i++) { must(await buyA(20_000_000_000n), "buy A big"); a = await curveState(conn, A.publicKey); }
must(await trySend(conn, "migrate A", [await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint: A.publicKey, user: cranker.publicKey, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID })], [cranker], { cu: 1_000_000 }), "migrate A");
const aPoolKey = canonicalPumpPoolPda(A.publicKey);
const aPool: any = amm.coder.accounts.decode("pool", (await conn.getAccountInfo(aPoolKey))!.data);
const traderA = await tokBal(conn, ata(A.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID));
out.quoteCoinA_migrated = {
  traderHoldsA: traderA.toString(),
  poolBase: (await tokBal(conn, aPool.poolBaseTokenAccount)).toString(),
  poolQuoteLamports: (await tokBal(conn, aPool.poolQuoteTokenAccount)).toString(),
  poolVirtualQuote: aPool.virtualQuoteReserves.toString(),
};
out.pumpCoinQuote_migrated = await lifecycle("PC(A migrated)", A.publicKey, TOKEN_2022_PROGRAM_ID, 100, traderA, pumpQuoteFn);
out.exoticFeeViews = { curve: await viewFees(conn, payer.publicKey, "curve", 10n ** 15n, A.publicKey), pool: await viewFees(conn, payer.publicKey, "pool", 10n ** 15n, A.publicKey) };
out.WSOL = WSOL.toBase58();
console.log(JSON.stringify(out, null, 1));
saveResult("09-custom-pair", out);
