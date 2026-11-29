// Sending (or, in DRY_RUN, only simulating) the keeper's transactions.
import {
  ComputeBudgetProgram,
  type Connection,
  type Keypair,
  type PublicKey,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { MAX_TRANSACTION_BYTES, parseVaultEvents, type VaultEvent } from "@bop/sdk";
import { errorMessage, type Logger } from "./log.js";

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
