// SPIKE 03: post-graduation route. Drive a PDA-creator coin to graduation on the
// local validator, migrate it to PumpSwap, trade there, and check both ways of
// getting the AMM creator fee to the never-allocated inbox PDA:
//   Route W: PumpSwap sweep_creator_fee -> collect_coin_creator_fee -> WSOL in a
//            token account owned by the PDA (unwrapping needs the PDA's signature).
//   Route N: PumpSwap sweep_creator_fee -> transfer_creator_fees_to_pump_v2 ->
//            pump collect_creator_fee_v2 -> NATIVE lamports on the PDA.
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PUMP_SDK, OnlinePumpSdk, canonicalPumpPoolPda } from "@pump-fun/pump-sdk";
import {
  OnlinePumpAmmSdk,
  PUMP_AMM_SDK,
  OFFLINE_PUMP_AMM_PROGRAM,
  coinCreatorVaultAuthorityPda,
  coinCreatorVaultAtaPda,
} from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";
import {
  WSOL,
  airdrop,
  describeAccount,
  inboxPda,
  lamports,
  loadOrCreateKeypair,
  localConnection,
  must,
  saveResult,
  sol,
  trySend,
} from "./lib";
import {
  buyV3,
  collectCreatorFeeV2Ix,
  createCoinWithMint,
  creatorVaultPda,
  readCurve,
  sweepCreatorFeeIx,
  tokenBalance,
  userAta,
} from "./pump";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer");
const trader = loadOrCreateKeypair("spike-trader");
const cranker = loadOrCreateKeypair("spike-cranker");
const placeholderVaultProgram = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, cranker]) {
  if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);
}
while ((await lamports(conn, trader.publicKey)) < 400e9) await airdrop(conn, trader.publicKey, 500);

const out: any = { steps: [] };
const step = (name: string, data: any) => out.steps.push({ name, ...data });

// --- create with PDA creator ------------------------------------------------
const mint = Keypair.generate();
const [inbox] = inboxPda(placeholderVaultProgram, mint.publicKey);
const creatorVault = creatorVaultPda(inbox);
console.log(`mint=${mint.publicKey.toBase58()} inbox=${inbox.toBase58()}`);
must(await createCoinWithMint(conn, { payer, mint, creator: inbox, devBuyLamports: 0.5e9, label: "create_v2(creator=PDA) + dev buy" }), "create");

// --- buy the curve out --------------------------------------------------------
console.log("1. buying out the bonding curve");
let curve = await readCurve(conn, mint.publicKey);
for (let i = 0; i < 6 && !curve.complete; i++) {
  must(await buyV3(conn, trader, mint.publicKey, new BN(30e9), `buy_exact_quote_in_v3 30 SOL #${i + 1}`), "curve buy");
  curve = await readCurve(conn, mint.publicKey);
  console.log(`   complete=${curve.complete} realTokenReserves=${curve.realTokenReserves} realQuote=${sol(BigInt(curve.realQuoteReserves))}`);
}
step("curve_completed", { curve });
if (!curve.complete) throw new Error("curve did not complete");

// --- migrate (permissionless?) ------------------------------------------------
console.log("2. migrate_v2 called by an unrelated wallet");
const sdk = new OnlinePumpSdk(conn);
const global = await sdk.fetchGlobal();
const migrateIx = await PUMP_SDK.migrateV2Instruction({
  withdrawAuthority: global.withdrawAuthority,
  mint: mint.publicKey,
  user: cranker.publicKey,
  baseTokenProgram: TOKEN_2022_PROGRAM_ID,
  quoteTokenProgram: TOKEN_PROGRAM_ID,
});
const mig = await trySend(conn, "migrate_v2", [migrateIx], [cranker], { cu: 1_000_000 });
step("migrate_v2", { ok: mig.ok, error: mig.error, logsTail: mig.ok ? undefined : mig.logs?.slice(-12) });
must(mig, "migrate_v2");

const poolKey = canonicalPumpPoolPda(mint.publicKey);
const amm = new OnlinePumpAmmSdk(conn);
let pool = await amm.fetchPool(poolKey);
console.log(`   pool=${poolKey.toBase58()} pool.coin_creator=${pool.coinCreator.toBase58()}`);
step("pool_after_migrate", {
  pool: poolKey.toBase58(),
  coinCreator: pool.coinCreator.toBase58(),
  coinCreatorIsInbox: pool.coinCreator.equals(inbox),
});

// Fees still waiting on the (migrated) curve from the v3 buys: sweep + collect.
const inboxA = await lamports(conn, inbox);
const curveSweep = await trySend(
  conn,
  "post-migration: pump sweep_creator_fee + collect_creator_fee_v2",
  [await sweepCreatorFeeIx(cranker.publicKey, mint.publicKey, inbox), await collectCreatorFeeV2Ix(conn, inbox)],
  [cranker],
);
const inboxB = await lamports(conn, inbox);
console.log(`   curve-side fees collected after migration: inbox ${inboxA} -> ${inboxB} (+${sol(inboxB - inboxA)} SOL)`);
step("curve_fees_after_migration", { ok: curveSweep.ok, error: curveSweep.error, inboxBefore: inboxA, inboxAfter: inboxB, gain: inboxB - inboxA });

// --- PumpSwap trades ----------------------------------------------------------
async function ammBuy(quoteLamports: number, v2: boolean) {
  const state = await amm.swapSolanaState(poolKey, trader.publicKey);
  const ixs = await PUMP_AMM_SDK.buyQuoteInput(state, new BN(quoteLamports), 5, { v2 });
  return trySend(conn, `PumpSwap ${v2 ? "buy_v2" : "buy"} ${quoteLamports / 1e9} SOL`, ixs, [trader]);
}
async function ammSell(tokens: bigint, v2: boolean) {
  const state = await amm.swapSolanaState(poolKey, trader.publicKey);
  const ixs = await PUMP_AMM_SDK.sellBaseInput(state, new BN(tokens.toString()), 5, { v2 });
  return trySend(conn, `PumpSwap ${v2 ? "sell_v2" : "sell"}`, ixs, [trader]);
}

const vaultAuth = coinCreatorVaultAuthorityPda(inbox);
const vaultAta = coinCreatorVaultAtaPda(vaultAuth, WSOL, TOKEN_PROGRAM_ID);
const inboxWsolAta = getAssociatedTokenAddressSync(WSOL, inbox, true, TOKEN_PROGRAM_ID);

console.log("3. PumpSwap trades (v1 pays the creator vault ATA per trade, v2 keeps fees in the pool)");
const t1 = await ammBuy(5e9, false);
const vaultAfterV1 = await tokenBalance(conn, vaultAta);
const t2 = await ammBuy(5e9, true);
const bal = await tokenBalance(conn, userAta(mint.publicKey, trader.publicKey));
const t3 = await ammSell(bal / 20n, true);
const t4 = await ammSell(bal / 20n, false);
pool = await amm.fetchPool(poolKey);
const vaultAfterAll = await tokenBalance(conn, vaultAta);
console.log(`   AMM creator vault ATA: afterV1Buy=${vaultAfterV1} afterAll=${vaultAfterAll}; pool.creator_fees (unswept)=${pool.creatorFees.toString()}`);
step("amm_trades", {
  buyV1: { ok: t1.ok, error: t1.error, logsTail: t1.ok ? undefined : t1.logs?.slice(-10) },
  buyV2: { ok: t2.ok, error: t2.error, logsTail: t2.ok ? undefined : t2.logs?.slice(-10) },
  sellV2: { ok: t3.ok, error: t3.error, logsTail: t3.ok ? undefined : t3.logs?.slice(-10) },
  sellV1: { ok: t4.ok, error: t4.error, logsTail: t4.ok ? undefined : t4.logs?.slice(-10) },
  ammCreatorVaultAta: vaultAta.toBase58(),
  vaultAtaAfterV1Buy: vaultAfterV1.toString(),
  vaultAtaAfterAll: vaultAfterAll.toString(),
  poolCreatorFeesUnswept: pool.creatorFees.toString(),
});

// --- Route W: WSOL to a token account owned by the PDA --------------------------
console.log("4. Route W: sweep_creator_fee (AMM) + collect_coin_creator_fee -> WSOL ATA owned by the PDA");
const collectIx = await OFFLINE_PUMP_AMM_PROGRAM.methods
  .collectCoinCreatorFee()
  .accountsPartial({
    coinCreator: inbox,
    coinCreatorTokenAccount: inboxWsolAta,
    quoteMint: WSOL,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
  })
  .instruction();
const routeW = await trySend(
  conn,
  "AMM sweep_creator_fee + create PDA WSOL ATA + collect_coin_creator_fee",
  [
    await amm.sweepCreatorFeeInstruction(poolKey, cranker.publicKey),
    createAssociatedTokenAccountIdempotentInstruction(cranker.publicKey, inboxWsolAta, inbox, WSOL, TOKEN_PROGRAM_ID),
    collectIx,
  ],
  [cranker],
);
const wsolOnPda = await tokenBalance(conn, inboxWsolAta);
const inboxWsolInfo = await describeAccount(conn, inboxWsolAta);
console.log(`   ok=${routeW.ok}; WSOL in PDA-owned ATA = ${wsolOnPda} (${sol(wsolOnPda)} SOL); AMM vault ATA now ${await tokenBalance(conn, vaultAta)}`);
step("route_W_wsol_to_pda_ata", {
  ok: routeW.ok,
  error: routeW.error,
  logsTail: routeW.ok ? undefined : routeW.logs?.slice(-12),
  inboxWsolAta: inboxWsolAta.toBase58(),
  wsolReceived: wsolOnPda.toString(),
  inboxWsolAtaAccount: inboxWsolInfo,
  inboxStillSystemOwnedOrAbsent: await describeAccount(conn, inbox),
  note: "Unwrapping (CloseAccount) needs the PDA's signature via invoke_signed from the vault program: not exercised here.",
});

// --- Route N: native SOL via transfer_creator_fees_to_pump_v2 -------------------
console.log("5. more AMM trades, then Route N: AMM sweep + transfer_creator_fees_to_pump_v2 + pump collect_creator_fee_v2");
const t5 = await ammBuy(5e9, true);
const t6 = await ammBuy(5e9, false);
pool = await amm.fetchPool(poolKey);
const pendingPool = pool.creatorFees.toString();
const pendingVaultAta = await tokenBalance(conn, vaultAta);
const inboxC = await lamports(conn, inbox);
const pumpVaultC = await lamports(conn, creatorVault);
const routeN = await trySend(
  conn,
  "AMM sweep_creator_fee + transfer_creator_fees_to_pump_v2 + collect_creator_fee_v2",
  [
    await amm.sweepCreatorFeeInstruction(poolKey, cranker.publicKey),
    await amm.transferCreatorFeesToPumpV2Instruction(cranker.publicKey, inbox, WSOL),
    await collectCreatorFeeV2Ix(conn, inbox),
  ],
  [cranker],
);
const inboxD = await lamports(conn, inbox);
console.log(
  `   ok=${routeN.ok}; pending pool.creator_fees=${pendingPool} + vault ATA=${pendingVaultAta}; inbox lamports ${inboxC} -> ${inboxD} (+${sol(inboxD - inboxC)} SOL)`,
);
step("route_N_native_via_transfer_to_pump", {
  moreTrades: { buyV2: t5.ok, buyV1: t6.ok },
  ok: routeN.ok,
  error: routeN.error,
  logsTail: routeN.ok ? undefined : routeN.logs?.slice(-14),
  pendingPoolCreatorFees: pendingPool,
  pendingVaultAta: pendingVaultAta.toString(),
  pumpCreatorVaultBefore: pumpVaultC,
  pumpCreatorVaultAfter: await lamports(conn, creatorVault),
  inboxLamportsBefore: inboxC,
  inboxLamportsAfter: inboxD,
  gain: inboxD - inboxC,
  ammVaultAtaAfter: (await tokenBalance(conn, vaultAta)).toString(),
  inboxAccount: await describeAccount(conn, inbox),
});

out.addresses = { mint: mint.publicKey.toBase58(), inbox: inbox.toBase58(), pool: poolKey.toBase58() };
out.verdict = {
  graduatedAndMigrated: mig.ok,
  poolCoinCreatorIsPda: pool.coinCreator.equals(inbox),
  routeW_wsolToPdaAta: routeW.ok && wsolOnPda > 0n,
  routeN_nativeSolToPda: routeN.ok && inboxD > inboxC,
};
console.log("\nVERDICT", out.verdict);
saveResult("03-graduate-and-amm", out);
