// Two LOCAL wallets (.keys/proof-trader-a.json, proof-trader-b.json) buy the coin on pump.fun's bonding curve
// so the vault earns creator fees. Trader A also sends a quarter of its tokens to <holder>.
//   tsx trade.mts <mint> <holder> <sol per buy> <buys A> <buys B>
import fs from "node:fs";
import BN from "bn.js";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, type TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import { tokenAta } from "@bop/sdk";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost"].includes(new URL(RPC).hostname)) throw new Error("local RPC only");
const key = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${process.env.KEYS_DIR}/${name}.json`, "utf8"))));
const [mintArg, holderArg, solArg, buysA, buysB] = process.argv.slice(2);
const mint = new PublicKey(mintArg);
const holder = new PublicKey(holderArg);
const conn = new Connection(RPC, "confirmed");
const perBuy = Math.round(Number(solArg) * LAMPORTS_PER_SOL);
const out: unknown[] = [];
for (const [name, buys] of [["proof-trader-a", Number(buysA)], ["proof-trader-b", Number(buysB)]] as const) {
  const trader = key(name);
  const send = (ixs: TransactionInstruction[]) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [trader], { commitment: "confirmed" });
  const drop = await conn.requestAirdrop(trader.publicKey, perBuy * buys + 2 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction({ signature: drop, ...(await conn.getLatestBlockhash()) }, "confirmed");
  const ata = tokenAta(mint, trader.publicKey);
  const signatures: string[] = [];
  for (let i = 0; i < buys; i++) {
    signatures.push(await send([
      createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, ata, trader.publicKey, mint, TOKEN_2022_PROGRAM_ID),
      await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint, spendableQuoteIn: new BN(perBuy), minTokensOut: new BN(1) }),
    ]));
  }
  const bought = BigInt((await conn.getTokenAccountBalance(ata)).value.amount);
  let transfer: string | null = null; let sent = 0n;
  if (name === "proof-trader-a") {
    sent = bought / 4n;
    const to = tokenAta(mint, holder);
    transfer = await send([
      createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, to, holder, mint, TOKEN_2022_PROGRAM_ID),
      createTransferCheckedInstruction(ata, mint, to, trader.publicKey, sent, 6, [], TOKEN_2022_PROGRAM_ID),
    ]);
  }
  out.push({ wallet: name, address: trader.publicKey.toBase58(), buys, solPerBuy: Number(solArg), buySignatures: signatures, tokensBought: bought.toString(), sentToHolder: sent.toString(), holder: sent ? holder.toBase58() : null, transferSignature: transfer });
}
console.log(JSON.stringify(out, null, 1));
