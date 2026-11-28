// Shared helpers for the PDA-as-creator feasibility spike.
// SAFETY: every script refuses to send to anything but a local validator.
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
  ComputeBudgetProgram,
  sendAndConfirmTransaction,
  SendTransactionError,
  AddressLookupTableProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(here, "..", "..");
export const KEYS_DIR = path.join(PROJECT_ROOT, ".keys");
export const SPIKE_DIR = here;
export const RESULTS_DIR = path.join(here, "results");

export const LOCAL_RPC = process.env.SPIKE_RPC ?? "http://127.0.0.1:8899";
export const MAINNET_RPC =
  process.env.MAINNET_RPC ?? "https://api.mainnet-beta.solana.com";

export const WSOL = new PublicKey("So11111111111111111111111111111111111111112");

/** Connection that is only ever allowed to point at localhost. */
export function localConnection(): Connection {
  const u = new URL(LOCAL_RPC);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) {
    throw new Error(
      `refusing to run spike against non-local RPC ${LOCAL_RPC}: transactions must never reach mainnet`,
    );
  }
  return new Connection(LOCAL_RPC, "confirmed");
}

/** Load (or create) a throwaway keypair under .keys/. Never touches ~/.config/solana. */
export function loadOrCreateKeypair(name: string): Keypair {
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  const file = path.join(KEYS_DIR, `${name}.json`);
  if (fs.existsSync(file)) {
    return Keypair.fromSecretKey(
      Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))),
    );
  }
  const kp = Keypair.generate();
  fs.writeFileSync(file, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}

export async function airdrop(conn: Connection, to: PublicKey, sol: number) {
  const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  const bh = await conn.getLatestBlockhash();
  await conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
}

export interface SendResult {
  ok: boolean;
  signature?: string;
  error?: string;
  logs?: string[];
  slot?: number;
}

/** Send a transaction and never throw: failures are data for the spike report. */
export async function trySend(
  conn: Connection,
  label: string,
  ixs: TransactionInstruction[],
  signers: Keypair[],
  opts: { cu?: number; quiet?: boolean } = {},
): Promise<SendResult> {
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cu ?? 600_000 }));
  for (const ix of ixs) tx.add(ix);
  try {
    const signature = await sendAndConfirmTransaction(conn, tx, signers, {
      commitment: "confirmed",
      skipPreflight: false,
    });
    const st = await conn.getSignatureStatus(signature);
    if (!opts.quiet) console.log(`  [ok]   ${label}  slot=${st.value?.slot} sig=${signature.slice(0, 16)}…`);
    return { ok: true, signature, slot: st.value?.slot };
  } catch (e: any) {
    let logs: string[] | undefined = e?.logs ?? e?.transactionLogs;
    if (!logs && e instanceof SendTransactionError) {
      try {
        logs = await e.getLogs(conn);
      } catch {}
    }
    const error = String(e?.message ?? e).split("\n")[0];
    if (!opts.quiet) {
      console.log(`  [FAIL] ${label}: ${error}`);
      for (const l of (logs ?? []).slice(-14)) console.log(`         ${l}`);
    }
    return { ok: false, error, logs };
  }
}

/**
 * Send instructions as ONE v0 transaction through a fresh address lookup table
 * holding every non-signer account. Used where a legacy transaction is too large.
 */
export async function trySendV0WithLookupTable(
  conn: Connection,
  label: string,
  ixs: TransactionInstruction[],
  payer: Keypair,
  signers: Keypair[],
  cu = 800_000,
): Promise<SendResult & { txBytes?: number }> {
  const signerKeys = new Set(signers.map((s) => s.publicKey.toBase58()));
  const addrs = new Map<string, PublicKey>();
  for (const ix of ixs) {
    addrs.set(ix.programId.toBase58(), ix.programId);
    for (const k of ix.keys) if (!signerKeys.has(k.pubkey.toBase58())) addrs.set(k.pubkey.toBase58(), k.pubkey);
  }
  const slot = await conn.getSlot("finalized");
  const [createIx, table] = AddressLookupTableProgram.createLookupTable({
    authority: payer.publicKey,
    payer: payer.publicKey,
    recentSlot: slot,
  });
  const list = [...addrs.values()];
  must(await trySend(conn, "create lookup table", [createIx], [payer], { quiet: true }), "create ALT");
  for (let i = 0; i < list.length; i += 20) {
    must(
      await trySend(
        conn,
        "extend lookup table",
        [
          AddressLookupTableProgram.extendLookupTable({
            lookupTable: table,
            authority: payer.publicKey,
            payer: payer.publicKey,
            addresses: list.slice(i, i + 20),
          }),
        ],
        [payer],
        { quiet: true },
      ),
      "extend ALT",
    );
  }
  // a table is usable one slot after its last extension
  const start = await conn.getSlot("confirmed");
  while ((await conn.getSlot("confirmed")) < start + 2) await new Promise((r) => setTimeout(r, 200));
  const alt = (await conn.getAddressLookupTable(table)).value;
  if (!alt) return { ok: false, error: "lookup table not found" };
  try {
    const bh = await conn.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: bh.blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs],
    }).compileToV0Message([alt]);
    const tx = new VersionedTransaction(msg);
    tx.sign(signers);
    const txBytes = tx.serialize().length;
    const signature = await conn.sendTransaction(tx);
    const conf = await conn.confirmTransaction({ signature, ...bh }, "confirmed");
    if (conf.value.err) {
      const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      console.log(`  [FAIL] ${label}: ${JSON.stringify(conf.value.err)}`);
      return { ok: false, error: JSON.stringify(conf.value.err), logs: t?.meta?.logMessages ?? undefined, txBytes };
    }
    const st = await conn.getSignatureStatus(signature);
    console.log(`  [ok]   ${label}  slot=${st.value?.slot} bytes=${txBytes} sig=${signature.slice(0, 16)}…`);
    return { ok: true, signature, slot: st.value?.slot, txBytes };
  } catch (e: any) {
    const logs: string[] | undefined = e?.logs ?? e?.transactionLogs;
    const error = String(e?.message ?? e).split("\n")[0];
    console.log(`  [FAIL] ${label}: ${error}`);
    for (const l of (logs ?? []).slice(-14)) console.log(`         ${l}`);
    return { ok: false, error, logs };
  }
}

export function must(r: SendResult, label: string): SendResult {
  if (!r.ok) throw new Error(`required step failed: ${label}: ${r.error}`);
  return r;
}

export async function lamports(conn: Connection, k: PublicKey): Promise<number> {
  return conn.getBalance(k, "confirmed");
}

export async function describeAccount(conn: Connection, k: PublicKey) {
  const a = await conn.getAccountInfo(k, "confirmed");
  if (!a) return { exists: false as const, lamports: 0 };
  return {
    exists: true as const,
    lamports: a.lamports,
    owner: a.owner.toBase58(),
    dataLen: a.data.length,
    executable: a.executable,
  };
}

export function saveResult(name: string, data: unknown) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const file = path.join(RESULTS_DIR, `${name}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n",
  );
  console.log(`\nresult written to ${file}`);
}

/** The preferred design: a never-allocated, system-owned PDA of the vault program. */
export function inboxPda(vaultProgramId: PublicKey, mint: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("inbox"), mint.toBuffer()],
    vaultProgramId,
  );
}

export const sol = (l: number | bigint) => (Number(l) / LAMPORTS_PER_SOL).toFixed(9);
