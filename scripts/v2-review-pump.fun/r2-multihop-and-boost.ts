// REVIEW EXPERIMENT r2 (V2_SPEC.md, pump.fun lens). LOCAL VALIDATOR ONLY (review test bed, port 9099).
//   M  Cost of a one-instant market-cap spike on a graduated SOL coin A when the
//      attacker routes through PumpSwap `multi_hop_swap` and a throwaway coin B
//      that the attacker pairs with A (SOL -> A -> B, then B -> A -> SOL).
//      pump.fun's docs: creator fee and LP fee are charged only on the far-end hop.
//      Compare with spec 1.4 (direct buy + sell: 2x lift costs 0.97% of depth).
//   B  What pump.fun's boost authority can do to a USDC pool with the boost vault
//      the migration fills (boost_buy_and_burn), measured with the authority
//      replaced by the local test key.
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { createMintToInstruction, NATIVE_MINT } from "@solana/spl-token";
import { PUMP_SDK, OnlinePumpSdk, canonicalPumpPoolPda, canonicalPumpPoolPdaWithQuote, getPumpAmmProgram, getPumpProgram } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { airdrop, describeAccount, inboxPda, lamports, loadOrCreateKeypair, localConnection, must, trySend } from "../spike/lib";
import { USDC, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ata, createAta, curveState, tokBal } from "../spike/quote-lib";

const conn = localConnection();
if (!conn.rpcEndpoint.includes(":9099")) throw new Error("run against the review test bed: SPIKE_RPC=http://127.0.0.1:9099");
const payer = loadOrCreateKeypair("spike-payer");
const trader = loadOrCreateKeypair("spike-trader");
const cranker = loadOrCreateKeypair("spike-cranker");
const attacker = Keypair.generate();
const proxy = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, trader, cranker]) while ((await lamports(conn, k.publicKey)) < 300e9) await airdrop(conn, k.publicKey, 400);
await airdrop(conn, attacker.publicKey, 400);
const sdk = new OnlinePumpSdk(conn);
const pump: any = getPumpProgram(conn);
const amm: any = getPumpAmmProgram(conn);
const ammGlobalConfig = PublicKey.findProgramAddressSync([Buffer.from("global_config")], amm.programId)[0];
const short = (r: any) => ({ ok: r.ok, error: r.ok ? undefined : r.error, logs: r.ok ? undefined : (r.logs ?? []).filter((l: string) => /Error|error|failed/.test(l)).slice(-4) });
const out: any = {};
const save = () => fs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), `results-r2${process.env.ONLY ? "-" + process.env.ONLY : ""}.json`), JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const ONLY = process.env.ONLY;

// restore what r1 switched off on this validator
out.restore = {
  addUsdc: short(await trySend(conn, "add_quote_mint(USDC)", [await pump.methods.addQuoteMint(USDC).accountsPartial({ authority: payer.publicKey }).instruction()], [payer], { quiet: true })),
  ammCreatorFeeOn: short(await trySend(conn, "amm update_creator_fee_config(true)", [await amm.methods.updateCreatorFeeConfig(true, new BN(300)).accountsPartial({ admin: payer.publicKey, globalConfig: ammGlobalConfig }).instruction()], [payer], { quiet: true })),
};
const global: any = await sdk.fetchGlobal();

const readPool = async (poolKey: PublicKey, mint: PublicKey) => {
  const p: any = amm.coder.accounts.decode("pool", (await conn.getAccountInfo(poolKey, "confirmed"))!.data);
  const base = await tokBal(conn, p.poolBaseTokenAccount);
  const quoteVault = await tokBal(conn, p.poolQuoteTokenAccount);
  const eff = quoteVault + BigInt(p.virtualQuoteReserves.toString());
  const supply = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
  return { p, base, quoteVault, virtualQuote: BigInt(p.virtualQuoteReserves.toString()), eff, creatorFees: BigInt(p.creatorFees.toString()), protocolFees: BigInt(p.protocolFees.toString()), supply, marketCap: (eff * supply) / base };
};
const view = (s: any) => ({ base: s.base, quoteVault: s.quoteVault, virtualQuote: s.virtualQuote, effective: s.eff, creatorFees: s.creatorFees, protocolFees: s.protocolFees, supply: s.supply, marketCap: s.marketCap });

if (!ONLY || ONLY === "M") {
  console.log("== M multi-hop spike");
  const r: any = (out.M = {});
  try {
    const A = Keypair.generate();
    const [inbox] = inboxPda(proxy, A.publicKey);
    must(await trySend(conn, "create A (SOL pair, creator = inbox PDA)", [await PUMP_SDK.createV2Instruction({ mint: A.publicKey, name: "A", symbol: "A", uri: "https://example.invalid/a.json", creator: inbox, user: payer.publicKey, mayhemMode: false })], [payer, A], { quiet: true }), "create A");
    const buyA = async (l: bigint) => trySend(conn, "buy A", [createAta(trader.publicKey, A.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID), await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint: A.publicKey, spendableQuoteIn: new BN(l.toString()), minTokensOut: new BN(1) })], [trader], { quiet: true });
    let a = await curveState(conn, A.publicKey);
    // small last steps so the completing buy barely overshoots (pool opens near the curve's end price)
    for (let i = 0; i < 200 && !a.complete; i++) {
      const left = 115_000_000_000n - BigInt(a.vQuote);
      must(await buyA(left > 12_000_000_000n ? 10_000_000_000n : left > 1_500_000_000n ? 1_000_000_000n : 200_000_000n), "buy A");
      a = await curveState(conn, A.publicKey);
    }
    must(await trySend(conn, "migrate A", [await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint: A.publicKey, user: cranker.publicKey, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID })], [cranker], { cu: 1_000_000, quiet: true }), "migrate A");
    const aPool = canonicalPumpPoolPda(A.publicKey);
    if (process.env.PRELIFT) {
      // a little real demand first, so the pool sits in the fee tier above 420 SOL of market cap (lp 20, protocol 5, creator 95)
      must(await trySend(conn, "trader wsol ata", [createAta(trader.publicKey, NATIVE_MINT, trader.publicKey, TOKEN_PROGRAM_ID)], [trader], { quiet: true }), "wsol");
      const hops = await sdk.resolveMultiHopRoute([NATIVE_MINT, A.publicKey], "buy");
      const pre = await readPool(aPool, A.publicKey);
      const spend = BigInt(process.env.PRELIFT) * 1_000_000_000n;
      const lamT = await lamports(conn, trader.publicKey);
      must(await trySend(conn, "trader buys A on the pool", await PUMP_SDK.multiHopSwapInstructions({ user: trader.publicKey, hops, side: "buy", amountIn: new BN(spend.toString()), minAmountOut: new BN(1) }), [trader], { cu: 600_000, quiet: true }), "prelift");
      const post = await readPool(aPool, A.publicKey);
      r.prelift = { spend: spend.toString(), creatorFeeOnA: (post.creatorFees - pre.creatorFees).toString(), protocolFeeOnA: (post.protocolFees - pre.protocolFees).toString(), marketCapAfter: post.marketCap.toString() };
    }
    const p0 = await readPool(aPool, A.publicKey);
    r.poolA_before = view(p0);
    const boostAuth = PublicKey.findProgramAddressSync([Buffer.from("boost_vault"), aPool.toBuffer()], amm.programId)[0];
    r.solPoolBoostVault = { account: await describeAccount(conn, ata(NATIVE_MINT, boostAuth, TOKEN_PROGRAM_ID)), balance: (await tokBal(conn, ata(NATIVE_MINT, boostAuth, TOKEN_PROGRAM_ID))).toString() };

    // the attacker pairs a throwaway coin B with A
    const B = Keypair.generate();
    const pq = (await sdk.fetchPumpQuote(A.publicKey, { global }))!;
    const lamBeforeSetup = await lamports(conn, attacker.publicKey);
    must(await trySend(conn, "attacker creates B paired with A", [await PUMP_SDK.createV2Instruction({ mint: B.publicKey, name: "B", symbol: "B", uri: "https://example.invalid/b.json", creator: attacker.publicKey, user: attacker.publicKey, mayhemMode: false, quoteMint: A.publicKey, quoteTokenProgram: TOKEN_2022_PROGRAM_ID, pumpQuote: pq.accounts })], [attacker, B], { cu: 800_000, quiet: true }), "create B");
    must(await trySend(conn, "attacker token accounts", [createAta(attacker.publicKey, B.publicKey, attacker.publicKey, TOKEN_2022_PROGRAM_ID), createAta(attacker.publicKey, NATIVE_MINT, attacker.publicKey, TOKEN_PROGRAM_ID)], [attacker], { quiet: true }), "atas");
    r.setupCostLamports = lamBeforeSetup - (await lamports(conn, attacker.publicKey));
    r.curveB = await curveState(conn, B.publicKey);

    let bFeeSeen = 0n;
    const runSpike = async (label: string, capital: bigint) => {
      const s: any = {};
      const lam0 = await lamports(conn, attacker.publicKey);
      const pa = await readPool(aPool, A.publicKey);
      const buyHops = await sdk.resolveMultiHopRoute([NATIVE_MINT, A.publicKey, B.publicKey], "buy");
      s.buyHops = buyHops.map((h: any) => `${h.venue}:${h.baseMint.toBase58().slice(0, 4)}/${h.quoteMint.toBase58().slice(0, 4)}`);
      const buyIxs = await PUMP_SDK.multiHopSwapInstructions({ user: attacker.publicKey, hops: buyHops, side: "buy", amountIn: new BN(capital.toString()), minAmountOut: new BN(1) });
      const b = await trySend(conn, `${label}: multi_hop_swap SOL -> A -> B`, buyIxs, [attacker], { cu: 1_000_000, quiet: true });
      s.buy = short(b);
      if (!b.ok) return s;
      const pb = await readPool(aPool, A.publicKey);
      s.poolA_atPeak = view(pb);
      s.lift = Number((pb.marketCap * 10_000n) / pa.marketCap) / 10_000;
      s.creatorFeeAccruedOnA_buyLeg = (pb.creatorFees - pa.creatorFees).toString();
      s.protocolFeeAccruedOnA_buyLeg = (pb.protocolFees - pa.protocolFees).toString();
      s.curveB_atPeak = { complete: (await curveState(conn, B.publicKey)).complete };
      const heldB = await tokBal(conn, ata(B.publicKey, attacker.publicKey, TOKEN_2022_PROGRAM_ID));
      const sellHops = await sdk.resolveMultiHopRoute([B.publicKey, A.publicKey, NATIVE_MINT], "sell");
      const sellIxs = await PUMP_SDK.multiHopSwapInstructions({ user: attacker.publicKey, hops: sellHops, side: "sell", amountIn: new BN(heldB.toString()), minAmountOut: new BN(1) });
      const sres = await trySend(conn, `${label}: multi_hop_swap B -> A -> SOL`, sellIxs, [attacker], { cu: 1_000_000, quiet: true });
      s.sell = short(sres);
      const pc = await readPool(aPool, A.publicKey);
      s.poolA_after = view(pc);
      s.creatorFeeAccruedOnA_total = (pc.creatorFees - pa.creatorFees).toString();
      // unwrap whatever came back as wrapped SOL
      const wsolBal = await tokBal(conn, ata(NATIVE_MINT, attacker.publicKey, TOKEN_PROGRAM_ID));
      s.wsolLeft = wsolBal.toString();
      const lam1 = await lamports(conn, attacker.publicKey);
      const loss = BigInt(lam0) - BigInt(lam1) - wsolBal;
      s.capitalLamports = capital.toString();
      s.lossLamports = loss.toString();
      s.lossPctOfCapital = Number((loss * 1_000_000n) / capital) / 10_000;
      s.lossPctOfDepth = Number((loss * 1_000_000n) / pa.eff) / 10_000;
      // B's creator is the attacker: the creator fee B's curve charged (in A) is the attacker's own money
      const bFeeInA = BigInt((await curveState(conn, B.publicKey)).creatorFeeUnswept) - bFeeSeen;
      bFeeSeen += bFeeInA;
      const bFeeLamports = (bFeeInA * pc.eff) / pc.base;
      s.attackerOwnCreatorFeeOnB = { inA: bFeeInA.toString(), atPoolPriceLamports: bFeeLamports.toString() };
      s.lossNetOfOwnFeePctOfDepth = Number(((loss - bFeeLamports) * 1_000_000n) / pa.eff) / 10_000;
      s.lossNetOfOwnFeePctOfCapital = Number(((loss - bFeeLamports) * 1_000_000n) / capital) / 10_000;
      return s;
    };
    const depth = p0.eff;
    r.spike_1_25x = await runSpike("1.25x", (depth * 1194n) / 10_000n); // spec 1.4: 11.80 SOL on 98.8 SOL
    save();
    r.spike_2x = await runSpike("2x", (depth * 4194n) / 10_000n); // spec 1.4: 41.44 SOL on 98.8 SOL
    r.specBaseline = { direct_1_25x: { lossPctOfDepth: 0.28 }, direct_2x: { lossPctOfDepth: 0.97, lossPctOfCapital: 2.31 } };
  } catch (e: any) { r.threw = String(e?.message ?? e).slice(0, 900); console.log("threw", r.threw); }
  save();
}

if (!ONLY || ONLY === "B") {
  console.log("== B boost");
  const r: any = (out.B = {});
  try {
    must(await trySend(conn, "mint test USDC", [createAta(payer.publicKey, USDC, trader.publicKey, TOKEN_PROGRAM_ID), createMintToInstruction(USDC, ata(USDC, trader.publicKey, TOKEN_PROGRAM_ID), payer.publicKey, 1_000_000_000_000n)], [payer], { quiet: true }), "mint");
    const U = Keypair.generate();
    const [inbox] = inboxPda(proxy, U.publicKey);
    must(await trySend(conn, "create U (USDC pair)", [await PUMP_SDK.createV2Instruction({ mint: U.publicKey, name: "U", symbol: "U", uri: "https://example.invalid/u.json", creator: inbox, user: payer.publicKey, mayhemMode: false, quoteMint: USDC, quoteTokenProgram: TOKEN_PROGRAM_ID })], [payer, U], { quiet: true }), "create U");
    const buyIx = (q: bigint) => PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint: U.publicKey, spendableQuoteIn: new BN(q.toString()), minTokensOut: new BN(1), quoteMint: USDC, quoteTokenProgram: TOKEN_PROGRAM_ID });
    const probe = await buyIx(1n);
    const recip = (global.buybackFeeRecipients as PublicKey[]).find((w) => ata(USDC, w, TOKEN_PROGRAM_ID).equals(probe.keys[13].pubkey))!;
    let c = await curveState(conn, U.publicKey);
    for (let i = 0; i < 200 && !c.complete; i++) {
      const left = 16_454_000_000n - BigInt(c.vQuote);
      must(await trySend(conn, "buy U", [createAta(trader.publicKey, USDC, recip, TOKEN_PROGRAM_ID), createAta(trader.publicKey, U.publicKey, trader.publicKey, TOKEN_2022_PROGRAM_ID), await buyIx(left > 2_500_000_000n ? 2_000_000_000n : left > 300_000_000n ? 200_000_000n : 30_000_000n)], [trader], { quiet: true }), "buy U");
      c = await curveState(conn, U.publicKey);
    }
    must(await trySend(conn, "migrate U", [await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint: U.publicKey, user: cranker.publicKey, quoteMint: USDC, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID })], [cranker], { cu: 1_200_000, quiet: true }), "migrate U");
    const poolKey = canonicalPumpPoolPdaWithQuote(U.publicKey, USDC);
    const p0 = await readPool(poolKey, U.publicKey);
    const boostAuth = PublicKey.findProgramAddressSync([Buffer.from("boost_vault"), poolKey.toBuffer()], amm.programId)[0];
    const boostVault = ata(USDC, boostAuth, TOKEN_PROGRAM_ID);
    r.before = { ...view(p0), boostVault: (await tokBal(conn, boostVault)).toString() };
    r.setBoostAuthority = short(await trySend(conn, "set_boost_authority(local test key)", [await amm.methods.setBoostAuthority().accountsPartial({ admin: payer.publicKey, globalConfig: ammGlobalConfig, boostAuthority: payer.publicKey }).instruction()], [payer], { quiet: true }));
    const bbb = await trySend(conn, "boost_buy_and_burn(whole vault)", [await amm.methods.boostBuyAndBurn(new BN((await tokBal(conn, boostVault)).toString()), new BN(0)).accountsPartial({ pool: poolKey, authority: payer.publicKey, baseMint: U.publicKey, quoteMint: USDC, poolBaseTokenAccount: p0.p.poolBaseTokenAccount, poolQuoteTokenAccount: p0.p.poolQuoteTokenAccount, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID }).instruction()], [payer], { quiet: true });
    r.boostBuyAndBurn = short(bbb);
    const p1 = await readPool(poolKey, U.publicKey);
    r.after = { ...view(p1), boostVault: (await tokBal(conn, boostVault)).toString() };
    r.marketCapChange = Number((p1.marketCap * 10_000n) / p0.marketCap) / 10_000;
    r.priceChange = Number((p1.eff * p0.base * 10_000n) / (p0.eff * p1.base)) / 10_000;
    r.supplyBurned = (p0.supply - p1.supply).toString();
  } catch (e: any) { r.threw = String(e?.message ?? e).slice(0, 900); console.log("threw", r.threw); }
  save();
}
console.log(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
