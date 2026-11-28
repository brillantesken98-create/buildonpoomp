// Makes trading volume on the LOCAL dev stack so a coin earns creator fees:
//   tsx scripts/dev-stack-trade.ts <mint> [holder address] [sol per buy] [buys]
// A throwaway trader buys the coin on pump.fun's bonding curve. With a holder
// address, the trader also sends that wallet a quarter of what it bought, so
// the wallet becomes a holder and earns rewards. Refuses any RPC that is not this machine.
import BN from "bn.js";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, type TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import { tokenAta } from "@bop/sdk";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(RPC).hostname)) throw new Error(`refusing to run against non-local RPC ${RPC}`);
const [mintArg, holderArg, solArg = "2", buysArg = "3"] = process.argv.slice(2);
if (!mintArg) throw new Error("usage: dev-stack-trade.ts <mint> [holder address] [sol per buy] [buys]");
const mint = new PublicKey(mintArg);
const holder = holderArg && holderArg !== "-" ? new PublicKey(holderArg) : null;
const conn = new Connection(RPC, "confirmed");
const trader = Keypair.generate();
const send = (ixs: TransactionInstruction[]) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [trader], { commitment: "confirmed" });

const perBuy = Math.round(Number(solArg) * LAMPORTS_PER_SOL);
const buys = Number(buysArg);
const drop = await conn.requestAirdrop(trader.publicKey, perBuy * buys + 2 * LAMPORTS_PER_SOL);
await conn.confirmTransaction({ signature: drop, ...(await conn.getLatestBlockhash()) }, "confirmed");

const ata = tokenAta(mint, trader.publicKey);
for (let i = 0; i < buys; i++) {
  await send([
    createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, ata, trader.publicKey, mint, TOKEN_2022_PROGRAM_ID),
    await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint, spendableQuoteIn: new BN(perBuy), minTokensOut: new BN(1) }),
  ]);
}
const bought = BigInt((await conn.getTokenAccountBalance(ata)).value.amount);
let sent = 0n;
if (holder) {
  sent = bought / 4n;
  const to = tokenAta(mint, holder);
  await send([
    createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, to, holder, mint, TOKEN_2022_PROGRAM_ID),
    createTransferCheckedInstruction(ata, mint, to, trader.publicKey, sent, 6, [], TOKEN_2022_PROGRAM_ID),
  ]);
}
process.stdout.write(JSON.stringify({ trader: trader.publicKey.toBase58(), buys, solPerBuy: Number(solArg), tokensBought: bought.toString(), sentToHolder: sent.toString() }) + "\n");
