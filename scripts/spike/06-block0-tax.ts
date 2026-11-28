// SPIKE 06: block-0 tax with a PDA creator. Needs the validator started with a
// Global whose block0_tax_bps > 0:
//   npx tsx spike/patch-global-block0-tax.ts 500
//   SPIKE_GLOBAL_OVERRIDE="$PWD/spike/fixtures/global-block0-tax.json" bash spike/start-validator.sh
//   bash spike/deploy-signer.sh
// Compares, for identical 0.5 SOL dev buys in the creation transaction:
//   W: buyer = the launching wallet (NOT the tax_exempt_creator when creator is a PDA)
//   P: buyer = the inbox PDA itself (IS the tax_exempt_creator), signed by CPI
//   K: control, creator = launching wallet and buyer = launching wallet (exempt)
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_SDK, GLOBAL_PDA } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import {
  airdrop,
  describeAccount,
  inboxPda,
  lamports,
  loadOrCreateKeypair,
  localConnection,
  saveResult,
  trySendV0WithLookupTable,
} from "./lib";
import { buyV3, readCurve, tokenBalance, userAta } from "./pump";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer");
const trader = loadOrCreateKeypair("spike-trader");
const proxyProgram = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, trader]) {
  if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);
}
const g = (await conn.getAccountInfo(GLOBAL_PDA))!;
const taxBps = g.data.length >= 1104 ? g.data.readBigUInt64LE(1096) : 0n;
console.log(`Global.block0_tax_bps on this validator = ${taxBps}`);
const proxyDeployed = (await describeAccount(conn, proxyProgram)).exists;
const DEV_BUY = 0.5e9;
const out: any = { block0TaxBps: taxBps.toString(), devBuyLamports: DEV_BUY, cases: {} };

async function launch(name: string, creatorKind: "pda" | "wallet", buyer: "wallet" | "pda") {
  const mint = Keypair.generate();
  const [inbox, bump] = inboxPda(proxyProgram, mint.publicKey);
  const creator = creatorKind === "pda" ? inbox : payer.publicKey;
  const user = buyer === "pda" ? inbox : payer.publicKey;
  const ata = userAta(mint.publicKey, user);
  let buy = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
    user,
    mint: mint.publicKey,
    spendableQuoteIn: new BN(DEV_BUY),
    minTokensOut: new BN(1),
  });
  const ixs: TransactionInstruction[] = [];
  if (buyer === "pda") {
    ixs.push(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: inbox, lamports: DEV_BUY + 0.01e9 }));
    buy = new TransactionInstruction({
      programId: proxyProgram,
      keys: [
        { pubkey: buy.programId, isSigner: false, isWritable: false },
        ...buy.keys.map((k) => (k.pubkey.equals(inbox) ? { ...k, isSigner: false } : k)),
      ],
      data: Buffer.concat([Buffer.from([bump]), mint.publicKey.toBuffer(), buy.data]),
    });
  }
  ixs.push(
    await PUMP_SDK.createV2Instruction({
      mint: mint.publicKey,
      name: "Spike Coin",
      symbol: "SPIKE",
      uri: "https://example.invalid/spike.json",
      creator,
      user: payer.publicKey,
      mayhemMode: false,
    }),
    createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, user, mint.publicKey, TOKEN_2022_PROGRAM_ID),
    buy,
  );
  const res = await trySendV0WithLookupTable(conn, `${name}: create_v2 + dev buy (v0)`, ixs, payer, [payer, mint]);
  const c: any = { ok: res.ok, error: res.error, logsTail: res.ok ? undefined : res.logs?.slice(-12), creator: creator.toBase58(), buyer: user.toBase58() };
  if (res.ok) {
    const curve = await readCurve(conn, mint.publicKey);
    c.sameSlot = String(res.slot) === curve.createdAtSlot;
    c.taxExemptCreator = curve.taxExemptCreator;
    c.buyerIsTaxExempt = curve.taxExemptCreator === user.toBase58();
    c.tokensReceived = (await tokenBalance(conn, ata)).toString();
    c.curveProtocolFeesUnswept = curve.protocolFeesUnswept;
    c.curveCreatorFeeUnswept = curve.creatorFeeUnswept;
    c.realQuoteReserves = curve.realQuoteReserves;
    // next-slot buy by an unrelated trader, same size, for reference
    const before = await tokenBalance(conn, userAta(mint.publicKey, trader.publicKey));
    const nb = await buyV3(conn, trader, mint.publicKey, DEV_BUY, `${name}: later-slot trader buy`);
    const after = await readCurve(conn, mint.publicKey);
    c.laterSlotTraderBuy = {
      ok: nb.ok,
      tokens: ((await tokenBalance(conn, userAta(mint.publicKey, trader.publicKey))) - before).toString(),
      protocolFeeDelta: (BigInt(after.protocolFeesUnswept) - BigInt(curve.protocolFeesUnswept)).toString(),
    };
    console.log(`   ${name}: sameSlot=${c.sameSlot} buyerIsTaxExempt=${c.buyerIsTaxExempt} tokens=${c.tokensReceived} protocolFees=${c.curveProtocolFeesUnswept} (later-slot buy protocol fee +${c.laterSlotTraderBuy.protocolFeeDelta})`);
  }
  out.cases[name] = c;
  return c;
}

const K = await launch("K_wallet_creator_wallet_buyer", "wallet", "wallet");
const W = await launch("W_pda_creator_wallet_buyer", "pda", "wallet");
const P = proxyDeployed ? await launch("P_pda_creator_pda_buyer", "pda", "pda") : null;
if (!proxyDeployed) console.log("   (signer proxy not deployed: case P skipped)");

out.verdict = {
  taxActive: taxBps > 0n,
  walletDevBuyPaysTaxWhenCreatorIsPda:
    W.ok && K.ok ? BigInt(W.tokensReceived) < BigInt(K.tokensReceived) : null,
  pdaDevBuyIsExempt: P?.ok && K.ok ? BigInt(P.tokensReceived) === BigInt(K.tokensReceived) : null,
};
console.log("\nVERDICT", out.verdict);
saveResult(`06-block0-tax-${taxBps}bps`, out);
