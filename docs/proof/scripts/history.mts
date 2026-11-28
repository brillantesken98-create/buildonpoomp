// The coin's vault history, read from the LOCAL chain only: every transaction that touched the vault account,
// the vault events in its logs, the SOL each watched wallet gained or lost in it, and token burns.
//   tsx history.mts <mint> [extra address to watch]...
import fs from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { bondingCurvePda, eventDataToJson, inboxPda, parseVaultEvents, tokenAta, vaultPda } from "@bop/sdk";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost"].includes(new URL(RPC).hostname)) throw new Error("local RPC only");
const pub = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${process.env.KEYS_DIR}/${name}.json`, "utf8")))).publicKey;
const conn = new Connection(RPC, "confirmed");
const programId = pub("bop_vault-keypair");
const mint = new PublicKey(process.argv[2]);
const watch: Record<string, string> = { [inboxPda(programId, mint).toBase58()]: "inbox", [pub("proof-payout").toBase58()]: "payoutWallet", [pub("dev-treasury").toBase58()]: "treasury", [pub("proof-trader-a").toBase58()]: "traderA", [pub("proof-trader-b").toBase58()]: "traderB", [pub("dev-keeper").toBase58()]: "keeper" };
process.argv.slice(3).forEach((a, i) => (watch[a] = i === 0 ? "launcher" : `extra${i}`));
const curveAta = tokenAta(mint, bondingCurvePda(mint)).toBase58();
const inboxAta = tokenAta(mint, inboxPda(programId, mint)).toBase58();

const sigs = (await conn.getSignaturesForAddress(vaultPda(programId, mint), { limit: 1000 }, "confirmed")).reverse();
const rows = [];
for (const s of sigs) {
  const tx = await conn.getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx?.meta) continue;
  const keys = [...tx.transaction.message.staticAccountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])].map((k) => k.toBase58());
  const solDelta: Record<string, number> = {};
  keys.forEach((k, i) => { const d = tx.meta!.postBalances[i] - tx.meta!.preBalances[i]; if (watch[k] && d !== 0) solDelta[watch[k]] = d; });
  const tok = (list: typeof tx.meta.preTokenBalances, addr: string) => BigInt(list?.find((b) => keys[b.accountIndex] === addr)?.uiTokenAmount.amount ?? "0");
  const curveTokenDelta = tok(tx.meta.postTokenBalances, curveAta) - tok(tx.meta.preTokenBalances, curveAta);
  const logs = tx.meta.logMessages ?? [];
  rows.push({
    signature: s.signature, slot: tx.slot, blockTime: tx.blockTime && new Date(tx.blockTime * 1000).toISOString(), err: tx.meta.err, feePayer: watch[keys[0]] ?? keys[0],
    instructions: logs.filter((l) => l.startsWith("Program log: Instruction:")).map((l) => l.slice(26)),
    events: parseVaultEvents(programId, logs).map((e) => ({ name: e.name, ...eventDataToJson(e.data) })),
    solDelta, curveTokenDelta: curveTokenDelta.toString(), inboxTokenAccountAfter: tok(tx.meta.postTokenBalances, inboxAta).toString(),
  });
}
console.log(JSON.stringify(rows, null, 1));
