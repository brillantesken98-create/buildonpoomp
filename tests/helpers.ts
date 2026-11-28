// Shared helpers for the bop_vault integration tests.
// SAFETY: refuses to talk to anything but a local validator.
import * as anchor from "@coral-xyz/anchor";
import {
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SendTransactionError,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import { keccak_256 } from "@noble/hashes/sha3";
import BN from "bn.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");
export const KEYS_DIR = path.join(ROOT, ".keys");
export const RPC = process.env.SPIKE_RPC ?? "http://127.0.0.1:8899";
export const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
export const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const PUMP_AMM_PROGRAM_ID = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
export const PUMP_FEE_PROGRAM_ID = new PublicKey("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
export const INBOX_RESERVE = 890_880n;
/** Mirrors of the program's constants (programs/vault/src/constants.rs). */
export const RENT_CUSHION = 10_000_000n;
export const MIN_BUYBACK_SPEND = 1_000_000n;
export const MIN_FILL_BPS = 9_000n;
export const PUMP_ACCUMULATOR_RENT = 1_844_400n;

export function localConnection(): Connection {
  const u = new URL(RPC);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) {
    throw new Error(`refusing to run tests against non-local RPC ${RPC}`);
  }
  return new Connection(RPC, "confirmed");
}

export function loadKeypair(name: string): Keypair {
  const file = path.join(KEYS_DIR, `${name}.json`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
}

export const idl = JSON.parse(
  fs.readFileSync(path.join(ROOT, "packages", "sdk", "idl", "bop_vault.json"), "utf8"),
);
export const PROGRAM_ID = new PublicKey(idl.address);

export function makeProgram(conn: Connection, payer: Keypair): anchor.Program {
  const wallet = {
    publicKey: payer.publicKey,
    signTransaction: async (tx: any) => {
      tx.partialSign?.(payer) ?? tx.sign([payer]);
      return tx;
    },
    signAllTransactions: async (txs: any[]) => txs,
  };
  const provider = new anchor.AnchorProvider(conn, wallet as any, { commitment: "confirmed" });
  return new anchor.Program(idl as anchor.Idl, provider);
}

// ---- PDAs ------------------------------------------------------------------
const pda = (seeds: (Buffer | Uint8Array)[], program = PROGRAM_ID) =>
  PublicKey.findProgramAddressSync(seeds, program)[0];
export const platformPda = () => pda([Buffer.from("platform")]);
export const vaultPda = (mint: PublicKey) => pda([Buffer.from("vault"), mint.toBuffer()]);
export const inboxPda = (mint: PublicKey) => pda([Buffer.from("inbox"), mint.toBuffer()]);
export const devLockPda = (mint: PublicKey) => pda([Buffer.from("dev_lock"), mint.toBuffer()]);
export const epochPda = (vault: PublicKey, epochId: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(epochId));
  return pda([Buffer.from("epoch"), vault.toBuffer(), b]);
};
export const programDataPda = () =>
  pda([PROGRAM_ID.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"));

// ---- sending ---------------------------------------------------------------
export interface SendResult {
  ok: boolean;
  signature?: string;
  slot?: number;
  error?: string;
  logs?: string[];
  cu?: number;
}

export async function airdrop(conn: Connection, to: PublicKey, sol: number) {
  const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  const bh = await conn.getLatestBlockhash();
  await conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
}

/** Sends a legacy transaction and never throws: a failure is returned with its logs. */
export async function send(
  conn: Connection,
  ixs: TransactionInstruction[],
  signers: Keypair[],
  cu = 600_000,
): Promise<SendResult> {
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }));
  for (const ix of ixs) tx.add(ix);
  try {
    const signature = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
    const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    return {
      ok: true,
      signature,
      slot: t?.slot,
      logs: t?.meta?.logMessages ?? [],
      cu: t?.meta?.computeUnitsConsumed ?? undefined,
    };
  } catch (e: any) {
    let logs: string[] | undefined = e?.logs ?? e?.transactionLogs;
    if (!logs && e instanceof SendTransactionError) {
      try {
        logs = await e.getLogs(conn);
      } catch {}
    }
    return { ok: false, error: String(e?.message ?? e), logs };
  }
}

export async function mustSend(
  conn: Connection,
  label: string,
  ixs: TransactionInstruction[],
  signers: Keypair[],
  cu = 600_000,
): Promise<SendResult> {
  const r = await send(conn, ixs, signers, cu);
  if (!r.ok) {
    throw new Error(`${label} failed: ${r.error}\n${(r.logs ?? []).slice(-25).join("\n")}`);
  }
  return r;
}

/** Asserts that the transaction fails and that its error or logs match `pattern`. */
export async function expectFail(
  conn: Connection,
  label: string,
  ixs: TransactionInstruction[],
  signers: Keypair[],
  pattern: RegExp,
) {
  const r = await send(conn, ixs, signers);
  if (r.ok) throw new Error(`${label}: expected failure matching ${pattern}, but the transaction succeeded`);
  const text = `${r.error}\n${(r.logs ?? []).join("\n")}`;
  if (!pattern.test(text)) {
    throw new Error(`${label}: failed, but not with ${pattern}:\n${text.slice(0, 3000)}`);
  }
}

/** One v0 transaction through a fresh lookup table (needed for the atomic launch). */
export async function sendV0WithLookupTable(
  conn: Connection,
  ixs: TransactionInstruction[],
  payer: Keypair,
  signers: Keypair[],
  cu = 800_000,
  /** Pays for the lookup table instead of `payer` (keeps `payer`'s balance clean for P&L checks). */
  tablePayer: Keypair = payer,
): Promise<SendResult & { txBytes?: number }> {
  const signerKeys = new Set(signers.map((s) => s.publicKey.toBase58()));
  const addrs = new Map<string, PublicKey>();
  for (const ix of ixs) {
    addrs.set(ix.programId.toBase58(), ix.programId);
    for (const k of ix.keys) if (!signerKeys.has(k.pubkey.toBase58())) addrs.set(k.pubkey.toBase58(), k.pubkey);
  }
  const slot = await conn.getSlot("finalized");
  const [createIx, table] = AddressLookupTableProgram.createLookupTable({
    authority: tablePayer.publicKey,
    payer: tablePayer.publicKey,
    recentSlot: slot,
  });
  await mustSend(conn, "create lookup table", [createIx], [tablePayer]);
  const list = [...addrs.values()];
  for (let i = 0; i < list.length; i += 20) {
    await mustSend(
      conn,
      "extend lookup table",
      [
        AddressLookupTableProgram.extendLookupTable({
          lookupTable: table,
          authority: tablePayer.publicKey,
          payer: tablePayer.publicKey,
          addresses: list.slice(i, i + 20),
        }),
      ],
      [tablePayer],
    );
  }
  const start = await conn.getSlot("confirmed");
  while ((await conn.getSlot("confirmed")) < start + 2) await sleep(200);
  const alt = (await conn.getAddressLookupTable(table)).value;
  if (!alt) return { ok: false, error: "lookup table not found" };
  const bh = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: bh.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs],
  }).compileToV0Message([alt]);
  const tx = new VersionedTransaction(msg);
  tx.sign(signers);
  const txBytes = tx.serialize().length;
  try {
    const signature = await conn.sendTransaction(tx);
    const conf = await conn.confirmTransaction({ signature, ...bh }, "confirmed");
    const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (conf.value.err) {
      return { ok: false, error: JSON.stringify(conf.value.err), logs: t?.meta?.logMessages ?? [], txBytes };
    }
    return {
      ok: true,
      signature,
      slot: t?.slot,
      logs: t?.meta?.logMessages ?? [],
      cu: t?.meta?.computeUnitsConsumed ?? undefined,
      txBytes,
    };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e), logs: e?.logs, txBytes };
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Cluster clock (what the program sees), in seconds. */
export async function chainTime(conn: Connection): Promise<number> {
  const slot = await conn.getSlot("confirmed");
  const t = await conn.getBlockTime(slot);
  if (t === null) throw new Error("no block time");
  return t;
}

export async function waitUntilChainTime(conn: Connection, ts: number) {
  while ((await chainTime(conn)) < ts) await sleep(500);
}

export const bal = async (conn: Connection, k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));

export async function tokenBalance(conn: Connection, account: PublicKey): Promise<bigint> {
  try {
    return BigInt((await conn.getTokenAccountBalance(account, "confirmed")).value.amount);
  } catch {
    return 0n;
  }
}

// ---- pump.fun accounts -----------------------------------------------------
export const ata = (mint: PublicKey, owner: PublicKey, tokenProgram = TOKEN_2022_PROGRAM_ID) =>
  getAssociatedTokenAddressSync(mint, owner, true, tokenProgram);

/**
 * Accounts of bop_vault's dev_buy / buyback_and_burn that mirror pump's
 * buy_exact_quote_in_v3. Taken from the instruction the pump SDK builds, so the
 * tests do not re-derive pump's PDAs by hand.
 */
export async function pumpBuyAccounts(mint: PublicKey) {
  const inbox = inboxPda(mint);
  const ix = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
    user: inbox,
    mint,
    spendableQuoteIn: new BN(1),
    minTokensOut: new BN(1),
  });
  const k = ix.keys.map((x) => x.pubkey);
  return {
    vault: vaultPda(mint),
    inbox,
    mint,
    inboxTokenAccount: ata(mint, inbox),
    pumpGlobal: k[0],
    quoteMint: WSOL,
    bondingCurve: k[5],
    associatedBaseBondingCurve: k[6],
    associatedQuoteBondingCurve: k[7],
    inboxQuoteAccount: k[10],
    userVolumeAccumulator: k[11],
    pumpFeeConfig: k[12],
    pumpFeeProgram: PUMP_FEE_PROGRAM_ID,
    buybackFeeRecipient: k[13],
    pumpEventAuthority: k[15],
    pumpProgram: PUMP_PROGRAM_ID,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };
}

/** Accounts of bop_vault's collect (pump sweep_creator_fee + collect_creator_fee_v2). */
export async function collectAccounts(mint: PublicKey, cranker: PublicKey) {
  const inbox = inboxPda(mint);
  const sweep = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker, mint, creator: inbox, quoteMint: WSOL });
  const k = sweep.keys.map((x) => x.pubkey);
  return {
    cranker,
    vault: vaultPda(mint),
    inbox,
    mint,
    pumpGlobal: k[1],
    quoteMint: WSOL,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
    bondingCurve: k[7],
    associatedQuoteBondingCurve: k[8],
    creatorVault: k[9],
    creatorVaultQuoteAccount: k[10],
    inboxQuoteAccount: ata(WSOL, inbox, TOKEN_PROGRAM_ID),
    pumpEventAuthority: k[11],
    pumpProgram: PUMP_PROGRAM_ID,
  };
}

/** virtual reserves straight from the BondingCurve account bytes. */
export async function curveReserves(conn: Connection, bondingCurve: PublicKey) {
  const info = await conn.getAccountInfo(bondingCurve, "confirmed");
  if (!info) throw new Error("bonding curve missing");
  return decodeCurve(info.data);
}

export function decodeCurve(data: Buffer) {
  const info = { data };
  return {
    virtualToken: info.data.readBigUInt64LE(8),
    virtualQuote: info.data.readBigUInt64LE(16),
    realToken: info.data.readBigUInt64LE(24),
    complete: info.data[48] !== 0,
    createdAtSlot: info.data.length >= 174 ? info.data.readBigUInt64LE(166) : null,
    quoteMint: info.data.length >= 115 ? new PublicKey(info.data.subarray(83, 115)).toBase58() : null,
  };
}

/** Same formula as the program's min_out_floor (feeBps = pump's total trade fee). */
export function minOutFloor(
  r: { virtualToken: bigint; virtualQuote: bigint },
  spend: bigint,
  feeBps: bigint,
  slippageBps: bigint,
) {
  const quote = (r.virtualToken * spend) / (r.virtualQuote + spend);
  let keep = 10_000n - feeBps - slippageBps;
  if (keep < 0n) keep = 0n;
  return (quote * keep) / 10_000n;
}

/** Simulates a transaction (never sent) and returns its result plus the post-state of `addresses`. */
export async function simulate(conn: Connection, ixs: TransactionInstruction[], payer: PublicKey, addresses: PublicKey[] = []) {
  const bh = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: bh.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs],
  }).compileToLegacyMessage();
  const r = await conn.simulateTransaction(new VersionedTransaction(msg), {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: addresses.map((a) => a.toBase58()) },
  });
  const accounts = (r.value.accounts ?? []).map((a) =>
    a ? { lamports: BigInt(a.lamports), data: Buffer.from(a.data[0], "base64"), owner: new PublicKey(a.owner) } : null,
  );
  return { err: r.value.err, logs: r.value.logs ?? [], returnData: r.value.returnData, accounts };
}

export interface PumpFees {
  lp: bigint;
  protocol: bigint;
  creator: bigint;
  total: bigint;
  nonLp: bigint;
}

/**
 * The fee schedule the vault reads on-chain: the pump fee program's
 * get_fees_with_quote_mint view, called through a simulation. `configProgram`
 * is pump (curve) or PumpSwap (pool).
 */
export async function fetchPumpFees(conn: Connection, payer: PublicKey, configProgram: PublicKey, marketCap: bigint): Promise<PumpFees> {
  const feeConfig = PublicKey.findProgramAddressSync([Buffer.from("fee_config"), configProgram.toBuffer()], PUMP_FEE_PROGRAM_ID)[0];
  const data = Buffer.alloc(8 + 1 + 16 + 32);
  Buffer.from([154, 237, 138, 92, 162, 2, 162, 187]).copy(data, 0);
  data[8] = 1;
  data.writeBigUInt64LE(marketCap & ((1n << 64n) - 1n), 9);
  data.writeBigUInt64LE(marketCap >> 64n, 17);
  WSOL.toBuffer().copy(data, 25);
  const ix = new TransactionInstruction({
    programId: PUMP_FEE_PROGRAM_ID,
    keys: [
      { pubkey: feeConfig, isSigner: false, isWritable: false },
      { pubkey: configProgram, isSigner: false, isWritable: false },
    ],
    data,
  });
  const r = await simulate(conn, [ix], payer);
  if (r.err || !r.returnData) throw new Error(`get_fees_with_quote_mint failed: ${JSON.stringify(r.err)}\n${r.logs.join("\n")}`);
  const ret = Buffer.from(r.returnData.data[0], "base64");
  const lp = ret.readBigUInt64LE(0);
  const protocol = ret.readBigUInt64LE(8);
  const creator = ret.readBigUInt64LE(16);
  return { lp, protocol, creator, total: lp + protocol + creator, nonLp: protocol + creator };
}

export const min = (...v: bigint[]) => v.reduce((a, b) => (b < a ? b : a));

/**
 * Everything the program derives for a curve buyback, from the same inputs:
 * fees, impact cap, what the curve has left, the most a call may spend and the
 * min_tokens_out floor.
 */
export async function curveBuybackPlan(
  conn: Connection,
  payer: PublicKey,
  curve: ReturnType<typeof decodeCurve>,
  vault: { buybackLamports: any; buybackMaxSpendLamports: any; buybackMaxSlippageBps: number },
) {
  const marketCap = (curve.virtualQuote * 1_000_000_000_000_000n) / curve.virtualToken;
  const fees = await fetchPumpFees(conn, payer, PUMP_PROGRAM_ID, marketCap);
  const capBps = min(fees.nonLp / 2n, 50n);
  const impactCap = (curve.virtualQuote * capBps) / 10_000n;
  const toComplete = (curve.virtualQuote * curve.realToken) / (curve.virtualToken - curve.realToken);
  const bucket = BigInt(vault.buybackLamports.toString());
  const maxSpend = BigInt(vault.buybackMaxSpendLamports.toString());
  const allowed = min(bucket, maxSpend, impactCap, toComplete - 1n);
  const slippage = BigInt(vault.buybackMaxSlippageBps);
  return {
    fees,
    capBps,
    impactCap,
    toComplete,
    bucket,
    allowed,
    minSpend: (allowed * MIN_FILL_BPS) / 10_000n,
    floor: (spend: bigint) => minOutFloor(curve, spend, fees.total, slippage),
    feeFreeQuote: (spend: bigint) => minOutFloor(curve, spend, 0n, 0n),
  };
}

// ---- merkle tree (must match the program) ------------------------------------
export interface RewardLeaf {
  index: number;
  holder: PublicKey;
  amount: bigint;
}
const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64le = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
export function leafHash(epoch: PublicKey, l: RewardLeaf): Buffer {
  const inner = keccak_256(Buffer.concat([epoch.toBuffer(), u32le(l.index), l.holder.toBuffer(), u64le(l.amount)]));
  return Buffer.from(keccak_256(Buffer.concat([Buffer.from([0]), Buffer.from(inner)])));
}
const nodeHash = (a: Buffer, b: Buffer) => {
  const [x, y] = Buffer.compare(a, b) <= 0 ? [a, b] : [b, a];
  return Buffer.from(keccak_256(Buffer.concat([Buffer.from([1]), x, y])));
};
/** Sorted-pair tree; an odd node is carried up unchanged. */
export function buildTree(epoch: PublicKey, leaves: RewardLeaf[]) {
  const levels: Buffer[][] = [leaves.map((l) => leafHash(epoch, l))];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1];
    const next: Buffer[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? nodeHash(cur[i], cur[i + 1]) : cur[i]);
    levels.push(next);
  }
  const root = levels[levels.length - 1][0];
  const proof = (i: number) => {
    const out: number[][] = [];
    let idx = i;
    for (let lv = 0; lv < levels.length - 1; lv++) {
      const sib = idx ^ 1;
      if (sib < levels[lv].length) out.push([...levels[lv][sib]]);
      idx >>= 1;
    }
    return out;
  };
  return { root: [...root], proof };
}

export function parseEvents(program: anchor.Program, logs: string[]) {
  const parser = new anchor.EventParser(program.programId, program.coder);
  return [...parser.parseLogs(logs)];
}
