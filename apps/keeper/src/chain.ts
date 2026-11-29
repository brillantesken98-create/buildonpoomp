// Sending (or, in DRY_RUN, only simulating) the keeper's transactions.
import {
  ComputeBudgetProgram,
  type Connection,
  type Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import {
  BPF_UPGRADEABLE_LOADER_ID,
  MAX_TRANSACTION_BYTES,
  PUMP_AMM_PROGRAM_ID,
  PUMP_DISCRIMINATORS,
  WSOL_MINT,
  ammCreatorVaultAuthorityPda,
  ammEventAuthorityPda,
  isSolQuote,
  parseVaultEvents,
  programDataPda,
  tokenAta,
  type QuoteRef,
  type VaultEvent,
} from "@bop/sdk";
import { errorMessage, type Logger } from "./log.js";

/** Printed on everything this keeper publishes about a coin. */
export const NOTICE = "Not affiliated with pump.fun";

const GENESIS: Record<string, string> = {
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d": "mainnet-beta",
  EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: "devnet",
  "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY": "testnet",
};
/** The name of the cluster a genesis hash belongs to. Anything unknown is a local or private cluster; nothing is ever guessed to be mainnet. */
export const clusterLabel = (genesisHash: string | null | undefined): string => (genesisHash && GENESIS[genesisHash]) || (genesisHash ? "local" : "unknown");

/** F1: the wallet that paid for a transaction (its first account key), or null when the response does not carry one. */
export function feePayerOf(t: unknown): string | null {
  try {
    const msg = (t as { transaction?: { message?: { staticAccountKeys?: PublicKey[]; accountKeys?: PublicKey[] } } } | null)?.transaction?.message;
    const first = msg?.staticAccountKeys?.[0] ?? msg?.accountKeys?.[0];
    return first ? new PublicKey(first).toBase58() : null;
  } catch {
    return null;
  }
}

/** What kind of account an address is. "missing" is an address with no account, which is what a wallet that never held SOL looks like too. */
export type KeyKind = "wallet" | "program_account" | "program" | "missing";
/** F2: one read that says, for each address, whether it is a plain wallet, a program, or an account a program controls. */
export async function classifyAddresses(connection: Connection, addresses: readonly string[]): Promise<Record<string, KeyKind>> {
  const out: Record<string, KeyKind> = {};
  const unique = [...new Set(addresses)];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const infos = await connection.getMultipleAccountsInfo(chunk.map((a) => new PublicKey(a)), { commitment: "confirmed", dataSlice: { offset: 0, length: 0 } });
    chunk.forEach((a, j) => {
      const info = infos[j];
      out[a] = !info ? "missing" : info.executable ? "program" : info.owner.equals(SystemProgram.programId) ? "wallet" : "program_account";
    });
  }
  return out;
}

export interface UpgradeRecord {
  /** False when the record could not be read; nothing is claimed then. */
  known: boolean;
  /** Null with `known`: nobody can upgrade the program. */
  authority: string | null;
  lastDeployedSlot: bigint | null;
}
const IMMUTABLE_LOADERS = new Set(["BPFLoader1111111111111111111111111111111111", "BPFLoader2111111111111111111111111111111111"]);
/**
 * F2: who can replace a program's code, read from its ProgramData account
 * (header: u32 tag 3, u64 slot of the last deploy, then an optional key).
 * Read-only. A program under a loader this code does not know reads as
 * "not known" rather than as immutable.
 */
export async function readUpgradeRecord(connection: Connection, programId: PublicKey): Promise<UpgradeRecord> {
  const unknown: UpgradeRecord = { known: false, authority: null, lastDeployedSlot: null };
  try {
    const [program, data] = await connection.getMultipleAccountsInfo([programId, programDataPda(programId)], { commitment: "confirmed", dataSlice: { offset: 0, length: 45 } });
    if (!program) return unknown;
    if (IMMUTABLE_LOADERS.has(program.owner.toBase58())) return { known: true, authority: null, lastDeployedSlot: null };
    if (!program.owner.equals(BPF_UPGRADEABLE_LOADER_ID) || !data || data.data.length < 13) return unknown;
    const d = Buffer.from(data.data);
    if (d.readUInt32LE(0) !== 3) return unknown;
    const lastDeployedSlot = d.readBigUInt64LE(4);
    if (d[12] === 0) return { known: true, authority: null, lastDeployedSlot };
    if (d.length < 45) return unknown;
    return { known: true, authority: new PublicKey(d.subarray(13, 45)).toBase58(), lastDeployedSlot };
  } catch {
    return unknown;
  }
}

/**
 * F3: the slot a coin was created in. pump.fun's curve carries it on current
 * builds (`created_at_slot`). Where it does not, it is the slot of the oldest
 * successful transaction the mint itself SIGNED: a mint key signs exactly
 * once, when the coin is created, so nobody can plant an older transaction by
 * sending something to the address first. Null when that history is longer
 * than `maxPages` pages or holds no such transaction: the caller tries again
 * later and nothing is guessed.
 */
export async function readCreatedSlot(connection: Connection, mint: PublicKey, curveCreatedAtSlot: bigint, maxPages = 10): Promise<{ slot: bigint; source: "curve" | "create_tx" } | null> {
  if (curveCreatedAtSlot > 0n) return { slot: curveCreatedAtSlot, source: "curve" };
  let before: string | undefined;
  let oldestPage: { signature: string; err: unknown }[] = [];
  let reachedEnd = false;
  for (let page = 0; page < maxPages && !reachedEnd; page++) {
    const sigs = await connection.getSignaturesForAddress(mint, { before, limit: 1000 }, "confirmed");
    if (sigs.length > 0) oldestPage = sigs;
    reachedEnd = sigs.length < 1000;
    before = sigs[sigs.length - 1]?.signature;
  }
  if (!reachedEnd) return null;
  // oldest first; the create is the first one, or close to it when somebody sent dust to the address beforehand
  const candidates = oldestPage.filter((x) => !x.err).reverse().slice(0, 25);
  for (const c of candidates) {
    const t = await connection.getTransaction(c.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!t || t.meta?.err) continue;
    const msg = t.transaction.message as unknown as { staticAccountKeys?: PublicKey[]; accountKeys?: PublicKey[]; header: { numRequiredSignatures: number } };
    const keys = msg.staticAccountKeys ?? msg.accountKeys ?? [];
    const at = keys.findIndex((k) => k.equals(mint));
    if (at >= 0 && at < msg.header.numRequiredSignatures) return { slot: BigInt(t.slot), source: "create_tx" };
  }
  return null;
}

/**
 * P0: pump.fun's own documented single-creator route for a PumpSwap pool, for
 * the case where the vault's `collect_amm` cannot run: PumpSwap
 * `sweep_creator_fee`, then `collect_coin_creator_fee` into the inbox's own
 * quote account. Neither needs a signature from the creator, and neither can
 * send the money anywhere but the inbox's account. The caller follows with the
 * vault's `unwrap_quote` (SOL) or `sync` (token), which splits it by the
 * coin's rules.
 *
 * On a SOL coin the inbox's wrapped-SOL account may not exist; `payer` then
 * pays its rent, and `unwrap_quote` closes it into the vault afterwards, so
 * that rent ends up with the coin, not back with the payer.
 */
export async function ammFallbackInstructions(p: { mint: PublicKey; inbox: PublicKey; payer: PublicKey; quote: QuoteRef }): Promise<TransactionInstruction[]> {
  const sol = isSolQuote(p.quote);
  const quoteMint = sol ? WSOL_MINT : p.quote.mint;
  const quoteProgram = sol ? TOKEN_PROGRAM_ID : p.quote.tokenProgram;
  const sweep = (PUMP_SDK as unknown as { sweepPoolCreatorFeeInstruction?: (a: Record<string, unknown>) => Promise<TransactionInstruction> }).sweepPoolCreatorFeeInstruction;
  if (typeof sweep !== "function") throw new Error("this build of pump.fun's SDK has no PumpSwap sweep");
  const authority = ammCreatorVaultAuthorityPda(p.inbox);
  const inboxQuote = tokenAta(quoteMint, p.inbox, quoteProgram);
  const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  const rw = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  const collect = new TransactionInstruction({
    programId: PUMP_AMM_PROGRAM_ID,
    // the account order of `collect_coin_creator_fee` in the vendored official IDL
    keys: [ro(quoteMint), ro(quoteProgram), ro(p.inbox), ro(authority), rw(tokenAta(quoteMint, authority, quoteProgram)), rw(inboxQuote), ro(ammEventAuthorityPda()), ro(PUMP_AMM_PROGRAM_ID)],
    data: Buffer.from(PUMP_DISCRIMINATORS.pumpAmm.instructions.collectCoinCreatorFee),
  });
  return [
    await sweep.call(PUMP_SDK, { payer: p.payer, mint: p.mint, coinCreator: p.inbox, quoteMint, quoteTokenProgram: quoteProgram }),
    ...(sol ? [createAssociatedTokenAccountIdempotentInstruction(p.payer, inboxQuote, p.inbox, quoteMint, quoteProgram)] : []),
    collect,
  ];
}

export interface TxResult {
  /** True when the transaction succeeded on-chain (or, in dry run, in simulation). */
  ok: boolean;
  /** True when nothing was sent. */
  simulated: boolean;
  signature: string | null;
  slot: number | null;
  logs: string[];
  events: VaultEvent[];
  error: string | null;
  /** Name of the bop_vault error, when the logs carry one. */
  errorCode: string | null;
}

export interface ChainOptions {
  connection: Connection;
  programId: PublicKey;
  payer: Keypair;
  dryRun: boolean;
  priorityFeeMicroLamports: number;
  log: Logger;
  /** How long to keep re-broadcasting one signed transaction before giving up on it (ms). */
  confirmTimeoutMs?: number;
  /** How often the status of a sent transaction is polled (ms). Default 400. */
  confirmPollMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function anchorErrorCode(logs: readonly string[]): string | null {
  for (const l of logs) {
    const m = /Error Code: (\w+)/.exec(l);
    if (m) return m[1] ?? null;
  }
  return null;
}

export class Chain {
  readonly connection: Connection;
  readonly programId: PublicKey;
  readonly payer: Keypair;
  readonly dryRun: boolean;
  private readonly opts: ChainOptions;

  constructor(opts: ChainOptions) {
    this.opts = opts;
    this.connection = opts.connection;
    this.programId = opts.programId;
    this.payer = opts.payer;
    this.dryRun = opts.dryRun;
  }

  private async build(ixs: TransactionInstruction[], signers: Keypair[], cu: number, blockhash: string): Promise<VersionedTransaction> {
    const pre = [ComputeBudgetProgram.setComputeUnitLimit({ units: cu })];
    if (this.opts.priorityFeeMicroLamports > 0) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: this.opts.priorityFeeMicroLamports }));
    const msg = new TransactionMessage({ payerKey: this.payer.publicKey, recentBlockhash: blockhash, instructions: [...pre, ...ixs] }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    const all = new Map<string, Keypair>([[this.payer.publicKey.toBase58(), this.payer]]);
    for (const k of signers) all.set(k.publicKey.toBase58(), k);
    tx.sign([...all.values()]);
    return tx;
  }

  /** Serialized size of a transaction with these instructions, or Infinity when it cannot be built. */
  async size(ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<number> {
    try {
      return (await this.build(ixs, signers, 200_000, this.payer.publicKey.toBase58())).serialize().length;
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }

  /** Runs the instructions in simulation only. Never sends. */
  async simulate(ixs: TransactionInstruction[], cu = 400_000, signers: Keypair[] = []): Promise<TxResult> {
    try {
      const tx = await this.build(ixs, signers, cu, this.payer.publicKey.toBase58());
      const r = await this.connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
      const logs = r.value.logs ?? [];
      return { ok: !r.value.err, simulated: true, signature: null, slot: r.context.slot, logs, events: parseVaultEvents(this.programId, logs), error: r.value.err ? JSON.stringify(r.value.err) : null, errorCode: anchorErrorCode(logs) };
    } catch (e) {
      return { ok: false, simulated: true, signature: null, slot: null, logs: [], events: [], error: errorMessage(e), errorCode: null };
    }
  }

  /**
   * Sends one transaction and waits for it. The same signed transaction is
   * re-broadcast until it confirms or its blockhash expires, so a retry can
   * never execute twice. When this returns `ok: false` the transaction either
   * failed on-chain or can no longer land; the caller re-reads the chain on its
   * next tick and decides again. In DRY_RUN it only simulates.
   */
  async send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 400_000): Promise<TxResult> {
    if (this.dryRun) {
      const r = await this.simulate(ixs, cu, signers);
      this.opts.log.info("dry run: transaction simulated, not sent", { label, ok: r.ok, error: r.error, errorCode: r.errorCode, events: r.events.map((e) => e.name) });
      return r;
    }
    const fail = (error: string, logs: string[] = [], signature: string | null = null): TxResult => ({ ok: false, simulated: false, signature, slot: null, logs, events: [], error, errorCode: anchorErrorCode(logs) });
    let tx: VersionedTransaction;
    let lastValidBlockHeight: number;
    try {
      const bh = await this.connection.getLatestBlockhash("confirmed");
      lastValidBlockHeight = bh.lastValidBlockHeight;
      tx = await this.build(ixs, signers, cu, bh.blockhash);
      if (tx.serialize().length > MAX_TRANSACTION_BYTES) return fail("transaction too large");
    } catch (e) {
      return fail(errorMessage(e));
    }
    const raw = tx.serialize();
    let signature: string;
    try {
      signature = await this.connection.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 0 });
    } catch (e) {
      const logs = (e as { logs?: string[] }).logs ?? [];
      return fail(errorMessage(e).split("\n")[0] ?? "send failed", logs);
    }
    const deadline = Date.now() + (this.opts.confirmTimeoutMs ?? 90_000);
    let lastSend = Date.now();
    for (;;) {
      try {
        const st = (await this.connection.getSignatureStatuses([signature])).value[0];
        if (st?.err) {
          const t = await this.connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
          return fail(JSON.stringify(st.err), t?.meta?.logMessages ?? [], signature);
        }
        if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
          let logs: string[] = [];
          let slot: number | null = st.slot;
          for (let i = 0; i < 10; i++) {
            const t = await this.connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
            if (t) {
              logs = t.meta?.logMessages ?? [];
              slot = t.slot;
              break;
            }
            await sleep(300);
          }
          return { ok: true, simulated: false, signature, slot, logs, events: parseVaultEvents(this.programId, logs), error: null, errorCode: null };
        }
        if (!st) {
          const height = await this.connection.getBlockHeight("confirmed");
          if (height > lastValidBlockHeight) return fail("blockhash expired before the transaction confirmed", [], signature);
          if (Date.now() - lastSend > 2_000) {
            lastSend = Date.now();
            await this.connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
          }
        }
      } catch (e) {
        this.opts.log.debug("status check failed, retrying", { label, error: errorMessage(e) });
      }
      if (Date.now() > deadline) return fail("timed out waiting for confirmation (the transaction may still land until its blockhash expires)", [], signature);
      await sleep(this.opts.confirmPollMs ?? 400);
    }
  }

  /** Cluster clock in unix seconds: what the program's Clock sysvar says, give or take a slot. */
  async now(): Promise<number> {
    const slot = await this.connection.getSlot("confirmed");
    const t = await this.connection.getBlockTime(slot).catch(() => null);
    return t ?? Math.floor(Date.now() / 1000);
  }
}
