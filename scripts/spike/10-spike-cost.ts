// SPIKE 10 (V2 design, milestones): what it costs to push the quote-denominated
// market cap of a SOL coin above a threshold for one instant (buy, read, sell)
// on the bonding curve and on the PumpSwap pool. Local validator only.
// Also prints the mint layout of a pump coin (is it a safe quote for F7?).
import { Keypair, PublicKey } from "@solana/web3.js";
import { getMint, getExtensionTypes, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createSyncNativeInstruction } from "@solana/spl-token";
import { PUMP_SDK, OnlinePumpSdk, canonicalPumpPoolPda, getPumpAmmProgram } from "@pump-fun/pump-sdk";
import { SystemProgram } from "@solana/web3.js";
import BN from "bn.js";
import { WSOL, airdrop, lamports, loadOrCreateKeypair, localConnection, must, saveResult, trySend } from "./lib";
import { ata, createAta, curveState, feeConfigPda, tokBal } from "./quote-lib";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer");
const whale = Keypair.generate();
const cranker = loadOrCreateKeypair("spike-cranker");
for (let i = 0; i < 6; i++) await airdrop(conn, whale.publicKey, 500);
for (const k of [payer, cranker]) if ((await lamports(conn, k.publicKey)) < 20e9) await airdrop(conn, k.publicKey, 100);
const sdk = new OnlinePumpSdk(conn);
const global: any = await sdk.fetchGlobal();
const amm = getPumpAmmProgram(conn);
const out: any = { curve: [], pool: [] };

const mint = Keypair.generate();
must(await trySend(conn, "create SOL coin", [await PUMP_SDK.createV2Instruction({ mint: mint.publicKey, name: "Cost", symbol: "COST", uri: "https://example.invalid/c.json", creator: Keypair.generate().publicKey, user: payer.publicKey, mayhemMode: false })], [payer, mint]), "create");
const m = await getMint(conn, mint.publicKey, "confirmed", TOKEN_2022_PROGRAM_ID);
out.pumpCoinMint = { owner: "Token-2022", decimals: m.decimals, mintAuthority: m.mintAuthority?.toBase58() ?? null, freezeAuthority: m.freezeAuthority?.toBase58() ?? null, extensions: getExtensionTypes(m.tlvData), dataLen: (await conn.getAccountInfo(mint.publicKey))!.data.length, ataDataLen: 0 };
const whaleBase = ata(mint.publicKey, whale.publicKey, TOKEN_2022_PROGRAM_ID);
const buy = (l: bigint) => PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: whale.publicKey, mint: mint.publicKey, spendableQuoteIn: new BN(l.toString()), minTokensOut: new BN(1) });
const sell = (t: bigint) => PUMP_SDK.getSellV3InstructionRaw({ user: whale.publicKey, mint: mint.publicKey, amount: new BN(t.toString()), quoteAmount: new BN(1) });
// warm up: first trade pays volume-accumulator rent, keep it out of the measurement
must(await trySend(conn, "warm-up buy 0.01 SOL", [createAta(whale.publicKey, mint.publicKey, whale.publicKey, TOKEN_2022_PROGRAM_ID), await buy(10_000_000n)], [whale], { quiet: true }), "warm");
out.pumpCoinMint.ataDataLen = (await conn.getAccountInfo(whaleBase))!.data.length;
must(await trySend(conn, "sell warm-up", [await sell(await tokBal(conn, whaleBase))], [whale], { quiet: true }), "warm sell");

// curve: lift the market cap by r, then sell everything
for (const r of [1.25, 2, 4]) {
  const c0 = await curveState(conn, mint.publicKey);
  const net = BigInt(Math.floor(Number(c0.vQuote) * (Math.sqrt(r) - 1)));
  const gross = (net * 10125n) / 10000n + 1000n;
  const l0 = await lamports(conn, whale.publicKey);
  must(await trySend(conn, `curve buy ${Number(gross) / 1e9} SOL (target x${r})`, [await buy(gross)], [whale], { quiet: true }), "spike buy");
  const c1 = await curveState(conn, mint.publicKey);
  must(await trySend(conn, "curve sell all", [await sell(await tokBal(conn, whaleBase))], [whale], { quiet: true }), "spike sell");
  const l1 = await lamports(conn, whale.publicKey);
  out.curve.push({ target: r, mcapBefore: c0.marketCap, mcapPeak: c1.marketCap, lift: Number(c1.marketCap) / Number(c0.marketCap), depthVirtualQuote: c0.vQuote, capitalNeededLamports: gross.toString(), lossLamports: l0 - l1, lossPctOfDepth: ((l0 - l1) / Number(c0.vQuote)) * 100, lossPctOfCapital: ((l0 - l1) / Number(gross)) * 100 });
}

// graduate and migrate
let c = await curveState(conn, mint.publicKey);
for (let i = 0; i < 8 && !c.complete; i++) { must(await trySend(conn, "buy 20 SOL", [await buy(20_000_000_000n)], [whale], { quiet: true }), "grad buy"); c = await curveState(conn, mint.publicKey); }
must(await trySend(conn, "migrate", [await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint: mint.publicKey, user: cranker.publicKey, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID })], [cranker], { cu: 1_000_000 }), "migrate");
const poolKey = canonicalPumpPoolPda(mint.publicKey);
const pool: any = amm.coder.accounts.decode("pool", (await conn.getAccountInfo(poolKey))!.data);
const ammGlobalConfig = PublicKey.findProgramAddressSync([Buffer.from("global_config")], amm.programId)[0];
const gc: any = amm.coder.accounts.decode("globalConfig", (await conn.getAccountInfo(ammGlobalConfig))!.data);
const bbWallet: PublicKey = (gc.buybackFeeRecipients as PublicKey[]).find((k) => !k.equals(PublicKey.default))!;
const volAcc = PublicKey.findProgramAddressSync([Buffer.from("user_volume_accumulator"), whale.publicKey.toBuffer()], amm.programId)[0];
const whaleW = ata(WSOL, whale.publicKey, TOKEN_PROGRAM_ID);
const accts = { pool: poolKey, user: whale.publicKey, globalConfig: ammGlobalConfig, baseMint: mint.publicKey, quoteMint: WSOL, userBaseTokenAccount: whaleBase, userQuoteTokenAccount: whaleW, poolBaseTokenAccount: pool.poolBaseTokenAccount, poolQuoteTokenAccount: pool.poolQuoteTokenAccount, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID, userVolumeAccumulator: volAcc, feeConfig: feeConfigPda(amm.programId), buybackFeeRecipient: ata(WSOL, bbWallet, TOKEN_PROGRAM_ID) };
const readPool = async () => {
  const p: any = amm.coder.accounts.decode("pool", (await conn.getAccountInfo(poolKey, "confirmed"))!.data);
  const base = await tokBal(conn, p.poolBaseTokenAccount);
  const eff = (await tokBal(conn, p.poolQuoteTokenAccount)) + BigInt(p.virtualQuoteReserves.toString());
  const supply = BigInt((await conn.getTokenSupply(mint.publicKey, "confirmed")).value.amount);
  return { base, eff, mcap: (eff * supply) / base };
};
// wrap 1000 SOL once; sell whatever the whale still holds from graduation first so the pool is "at rest"
must(await trySend(conn, "wrap 1000 SOL", [createAta(whale.publicKey, WSOL, whale.publicKey, TOKEN_PROGRAM_ID), SystemProgram.transfer({ fromPubkey: whale.publicKey, toPubkey: whaleW, lamports: 1000_000_000_000 }), createSyncNativeInstruction(whaleW)], [whale], { quiet: true }), "wrap");
must(await trySend(conn, "warm-up pool buy", [await amm.methods.buyExactQuoteInV2(new BN(10_000_000), new BN(1)).accountsPartial(accts).instruction()], [whale], { quiet: true }), "warm amm");
for (const r of [1.25, 2, 4]) {
  const p0 = await readPool();
  const net = BigInt(Math.floor(Number(p0.eff) * (Math.sqrt(r) - 1)));
  const gross = (net * 10125n) / 10000n + 1000n;
  const w0 = await tokBal(conn, whaleW);
  const t0 = await tokBal(conn, whaleBase);
  must(await trySend(conn, `pool buy ${Number(gross) / 1e9} SOL (target x${r})`, [await amm.methods.buyExactQuoteInV2(new BN(gross.toString()), new BN(1)).accountsPartial(accts).instruction()], [whale], { quiet: true }), "pool buy");
  const p1 = await readPool();
  const got = (await tokBal(conn, whaleBase)) - t0;
  must(await trySend(conn, "pool sell", [await amm.methods.sellV2(new BN(got.toString()), new BN(1)).accountsPartial(accts).instruction()], [whale], { quiet: true }), "pool sell");
  const w1 = await tokBal(conn, whaleW);
  out.pool.push({ target: r, mcapBefore: p0.mcap.toString(), mcapPeak: p1.mcap.toString(), lift: Number(p1.mcap) / Number(p0.mcap), depthEffectiveQuote: p0.eff.toString(), capitalNeededLamports: gross.toString(), lossLamports: (w0 - w1).toString(), lossPctOfDepth: (Number(w0 - w1) / Number(p0.eff)) * 100, lossPctOfCapital: (Number(w0 - w1) / Number(gross)) * 100 });
}
console.log(JSON.stringify(out, null, 1));
saveResult("10-spike-cost", out);
