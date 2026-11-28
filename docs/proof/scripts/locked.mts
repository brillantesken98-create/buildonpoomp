// Tries to change the rules of a LOCKED vault, three ways, on the LOCAL chain only.
//   tsx locked.mts <site coin mint>
import fs from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { buildLaunchTransaction, getVaultState, updateRulesInstruction, type VaultRules } from "@bop/sdk";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost"].includes(new URL(RPC).hostname)) throw new Error("local RPC only");
const key = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${process.env.KEYS_DIR}/${name}.json`, "utf8"))));
const conn = new Connection(RPC, "confirmed");
const programId = key("bop_vault-keypair").publicKey;
const ctx = { connection: conn, programId };
const mint = new PublicKey(process.argv[2]);
const stranger = key("proof-stranger");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const idl = JSON.parse(fs.readFileSync(process.env.IDL!, "utf8")) as { errors: { code: number; name: string; msg: string }[] };
const errName = (err: unknown) => {
  const code = (err as { InstructionError?: [number, { Custom?: number }] })?.InstructionError?.[1]?.Custom;
  const e = idl.errors.find((x) => x.code === code);
  return { raw: err, custom: code ?? null, name: e?.name ?? null, msg: e?.msg ?? null };
};
const rulesShort = (v: Awaited<ReturnType<typeof getVaultState>>) => v && { locked: v.locked, buybackBps: v.buybackBps, holdersBps: v.holdersBps, creatorBps: v.creatorBps, creatorWallet: v.creatorWallet.toBase58(), buybackMaxSpendLamports: v.buybackMaxSpendLamports.toString(), buybackMinIntervalSecs: v.buybackMinIntervalSecs.toString(), buybackMaxSlippageBps: v.buybackMaxSlippageBps };
/** Sends without preflight so a refused transaction still lands on chain and has a signature to look up. */
async function sendRaw(ixs: TransactionInstruction[], signers: Keypair[]) {
  const bh = await conn.getLatestBlockhash();
  const tx = new Transaction({ feePayer: signers[0].publicKey, ...bh }).add(...ixs);
  tx.sign(...signers);
  const signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  await conn.confirmTransaction({ signature, ...bh }, "confirmed");
  let got = null;
  for (let i = 0; i < 20 && !got; i++) { got = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); if (!got) await sleep(300); }
  return { signature, landed: !!got, err: got?.meta?.err ? errName(got.meta.err) : null, logs: got?.meta?.logMessages?.filter((l) => /Instruction:|AnchorError|failed/.test(l)) };
}

const drop = await conn.requestAirdrop(stranger.publicKey, 2 * LAMPORTS_PER_SOL);
await conn.confirmTransaction({ signature: drop, ...(await conn.getLatestBlockhash()) }, "confirmed");

const before = await getVaultState(conn, mint, { programId });
if (!before) throw new Error("no vault for that mint");
const wanted = (authority: PublicKey): VaultRules => ({ creatorWallet: authority, buybackBps: 0, holdersBps: 0, creatorBps: 10_000, buybackMaxSpendLamports: 250_000_000n, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300, lock: false });

// 1. The real authority's address, signature checks off: the program runs exactly as if the launcher had signed.
const ix1 = await updateRulesInstruction(ctx, { mint, authority: before.authority, rules: wanted(before.authority) });
const msg = new TransactionMessage({ payerKey: before.authority, recentBlockhash: (await conn.getLatestBlockhash()).blockhash, instructions: [ix1] }).compileToV0Message();
const sim = await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
const asAuthority = { how: "simulated, signature checks off, authority = the launcher", err: errName(sim.value.err), logs: sim.value.logs?.filter((l) => /Instruction:|AnchorError|failed/.test(l)) };

// 2. A real signed transaction from a wallet that is not the authority.
const asStranger = { how: "real transaction signed by a stranger naming itself authority", ...(await sendRaw([await updateRulesInstruction(ctx, { mint, authority: stranger.publicKey, rules: wanted(stranger.publicKey) })], [stranger])) };
const after = await getVaultState(conn, mint, { programId });

// 3. Control, on a second coin the stranger launches UNLOCKED through the SDK (not through the site):
//    a change goes through, a change that locks goes through, the next change is refused. All real, signed by its authority.
const controlMint = Keypair.generate();
const plan = await buildLaunchTransaction({ connection: conn, programId, launcher: stranger.publicKey, mint: controlMint.publicKey, name: "control brick", symbol: "CTRL", uri: "http://localhost:3331/m/none.json", mayhemMode: false, rules: { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500, locked: false }, creatorPayoutWallet: stranger.publicKey });
const launchSigs: string[] = [];
for (const t of plan.transactions) {
  t.transaction.sign([stranger, controlMint].filter((k) => t.signers.some((s) => s.equals(k.publicKey))));
  const signature = await conn.sendRawTransaction(t.transaction.serialize());
  await conn.confirmTransaction({ signature, blockhash: plan.recentBlockhash, lastValidBlockHeight: plan.lastValidBlockHeight! }, "confirmed");
  launchSigs.push(signature);
}
const c0 = rulesShort(await getVaultState(conn, controlMint.publicKey, { programId }));
const change = (rules: Partial<VaultRules>) => updateRulesInstruction(ctx, { mint: controlMint.publicKey, authority: stranger.publicKey, rules: { ...wanted(stranger.publicKey), buybackBps: 5000, holdersBps: 3000, creatorBps: 2000, ...rules } });
const whileUnlocked = await sendRaw([await change({})], [stranger]);
const c1 = rulesShort(await getVaultState(conn, controlMint.publicKey, { programId }));
const locking = await sendRaw([await change({ lock: true })], [stranger]);
const c2 = rulesShort(await getVaultState(conn, controlMint.publicKey, { programId }));
const afterLock = await sendRaw([await change({ buybackBps: 0, holdersBps: 0, creatorBps: 10_000 })], [stranger]);
const c3 = rulesShort(await getVaultState(conn, controlMint.publicKey, { programId }));

console.log(JSON.stringify({
  siteCoin: { mint: mint.toBase58(), authority: before.authority.toBase58(), rulesBefore: rulesShort(before), asAuthority, asStranger, rulesAfter: rulesShort(after), unchanged: JSON.stringify(rulesShort(before)) === JSON.stringify(rulesShort(after)) },
  controlCoin: { mint: controlMint.publicKey.toBase58(), authority: stranger.publicKey.toBase58(), launchSignatures: launchSigs, rulesAtLaunch: c0, changeWhileUnlocked: whileUnlocked, rulesAfterChange: c1, changeThatLocks: locking, rulesAfterLock: c2, changeAfterLock: afterLock, rulesAfterRefusal: c3 },
}, null, 1));
