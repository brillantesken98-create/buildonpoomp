// Launch = init_vault (bop_vault) + create_v2 (pump.fun, creator = the vault's
// inbox PDA) + optionally the locked dev buy, as unsigned v0 transactions for a
// wallet and the mint keypair to sign in the browser.
import { Buffer } from "buffer";
import {
  AddressLookupTableProgram,
  type AddressLookupTableAccount,
  ComputeBudgetProgram,
  type Connection,
  Keypair,
  PublicKey,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import {
  DEFAULT_BUYBACK_MAX_SLIPPAGE_BPS,
  DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS,
  DEFAULT_BUYBACK_MIN_INTERVAL_SECS,
  INBOX_RESERVE_LAMPORTS,
  MAX_TRANSACTION_BYTES,
  PUMP_PROGRAM_ID,
  RENT_CUSHION_LAMPORTS,
} from "./constants.js";
import { fetchPumpFees } from "./fees.js";
import { devBuyInstruction, initVaultInstruction, type Ctx } from "./instructions.js";
import { curveMarketCap, minOutFloor, solToLamports, totalFeeBps, validateDevLock, validateRules } from "./math.js";
import { bondingCurvePda, inboxPda, vaultPda } from "./pda.js";
import { getProgram } from "./program.js";
import { pumpBuyAccounts } from "./pump.js";
import { getPlatformState } from "./state.js";

export interface LaunchRules {
  /** Share of creator fees (after the platform fee) that buys the coin back and burns it. Basis points. */
  buybackBurnBps: number;
  /** Share paid pro rata to holders. */
  holderRewardsBps: number;
  /** Share paid to `creatorPayoutWallet`. The three sum to 10000. */
  creatorPayoutBps: number;
  /** True locks the rules forever in the launch transaction. */
  locked: boolean;
}
export interface LaunchBuybackLimits {
  /** Most one buyback may spend. Default 0.25 SOL, minimum 0.01 SOL. */
  maxSpendLamports?: bigint;
  /** Least pause between two buybacks. Default 60, range 10 to 86400. */
  minIntervalSeconds?: number;
  /** Tolerance below the fee-adjusted spot quote. Default 300, range 50 to 1000. Can only be raised once locked. */
  maxSlippageBps?: number;
}
export interface LaunchDevBuy {
  /** SOL the launcher deposits for the dev buy ("0.5" or 0.5). */
  solAmount: number | string;
  /** Tolerance of the dev buy against the fresh curve's quote, basis points. */
  slippageBps: number;
  /** Nothing is released before this many seconds after the buy. */
  cliffSeconds: number;
  /** After the cliff the tokens release linearly over this many seconds (0 = all at once when the cliff ends). */
  vestSeconds: number;
}

export interface BuildLaunchParams {
  /** RPC connection to the cluster to launch on. */
  connection: Connection;
  /** bop_vault program id on that cluster. */
  programId: PublicKey;
  /** Wallet that pays, signs and becomes the vault authority. */
  launcher: PublicKey;
  /** Public key of the fresh mint keypair. The keypair must sign the first transaction. */
  mint: PublicKey;
  name: string;
  symbol: string;
  /** Metadata JSON URI. */
  uri: string;
  /** Must be false: the vault refuses mayhem-mode coins, so one could never be activated. */
  mayhemMode: boolean;
  rules: LaunchRules;
  creatorPayoutWallet: PublicKey;
  buyback?: LaunchBuybackLimits;
  devBuy?: LaunchDevBuy;
  /** Default: the platform fee in force when the transaction is built, so a later raise makes the launch fail instead of applying. */
  maxPlatformFeeBps?: number;
  /** The platform's lookup table(s). Needed to fit a launch with a dev buy in one transaction. */
  lookupTables?: AddressLookupTableAccount[];
  /** Default: fetched from `connection`. */
  recentBlockhash?: string;
  /** Default 400000 for the launch, 300000 for a separate dev buy. */
  computeUnitLimit?: number;
  /** Priority fee; none by default. */
  computeUnitPriceMicroLamports?: number;
}

export interface LaunchTransaction {
  label: "launch" | "dev-buy";
  /** Unsigned. */
  transaction: VersionedTransaction;
  /** Keys that must sign it, fee payer first. */
  signers: PublicKey[];
  bytes: number;
}
export interface LaunchPlan {
  /** Send in order; wait for each to confirm before sending the next. */
  transactions: LaunchTransaction[];
  /** True when create and dev buy are one transaction (the dev buy lands in the creation slot). */
  atomic: boolean;
  mint: PublicKey;
  vault: PublicKey;
  inbox: PublicKey;
  bondingCurve: PublicKey;
  /** Fee the vault will snapshot, as read when building. */
  platformFeeBps: number;
  maxPlatformFeeBps: number;
  devBuy: { lamports: bigint; minTokensOut: bigint; expectedTokensBeforeFees: bigint } | null;
  recentBlockhash: string;
  /** Null when the caller supplied the blockhash. */
  lastValidBlockHeight: number | null;
}

function compile(payer: PublicKey, blockhash: string, ixs: TransactionInstruction[], tables: AddressLookupTableAccount[]): { tx: VersionedTransaction; bytes: number } {
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(tables);
  const tx = new VersionedTransaction(msg);
  let bytes = Number.POSITIVE_INFINITY;
  try {
    bytes = tx.serialize().length;
  } catch {
    // too large to serialize at all
  }
  return { tx, bytes };
}

function budget(limit: number, price: number | undefined): TransactionInstruction[] {
  const out = [ComputeBudgetProgram.setComputeUnitLimit({ units: limit })];
  if (price && price > 0) out.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }));
  return out;
}

export interface UnsignedTransactionParams {
  connection: Connection;
  payer: PublicKey;
  instructions: TransactionInstruction[];
  lookupTables?: AddressLookupTableAccount[];
  recentBlockhash?: string;
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
}
/** Wraps instructions into an unsigned v0 transaction (for claims, rule changes, cranks sent from a wallet). */
export async function buildUnsignedTransaction(p: UnsignedTransactionParams): Promise<{ transaction: VersionedTransaction; bytes: number; recentBlockhash: string; lastValidBlockHeight: number | null }> {
  let blockhash = p.recentBlockhash;
  let lastValidBlockHeight: number | null = null;
  if (!blockhash) {
    const bh = await p.connection.getLatestBlockhash("confirmed");
    blockhash = bh.blockhash;
    lastValidBlockHeight = bh.lastValidBlockHeight;
  }
  const pre = p.computeUnitLimit ? budget(p.computeUnitLimit, p.computeUnitPriceMicroLamports) : [];
  const { tx, bytes } = compile(p.payer, blockhash, [...pre, ...p.instructions], p.lookupTables ?? []);
  if (bytes > MAX_TRANSACTION_BYTES) throw new Error(`transaction is ${bytes} bytes, over the ${MAX_TRANSACTION_BYTES}-byte limit`);
  return { transaction: tx, bytes, recentBlockhash: blockhash, lastValidBlockHeight };
}

/** `min_tokens_out` of a dev buy on a fresh curve, and the fee-free quote it is derived from. */
export async function quoteDevBuy(connection: Connection, p: { lamports: bigint; slippageBps: number; payer: PublicKey }): Promise<{ minTokensOut: bigint; expectedTokensBeforeFees: bigint; feeBps: bigint }> {
  const globalKey = PublicKey.findProgramAddressSync([Buffer.from("global")], PUMP_PROGRAM_ID)[0];
  const info = await connection.getAccountInfo(globalKey, "confirmed");
  if (!info) throw new Error("pump.fun's Global account was not found on this cluster");
  const global = PUMP_SDK.decodeGlobal(info);
  const virtualToken = BigInt(global.initialVirtualTokenReserves.toString());
  const virtualQuote = BigInt(global.initialVirtualSolReserves.toString());
  const fees = await fetchPumpFees(connection, { configProgram: PUMP_PROGRAM_ID, marketCap: curveMarketCap({ virtualToken, virtualQuote }), payer: p.payer });
  const feeBps = totalFeeBps(fees);
  const minOut = minOutFloor(virtualToken, virtualQuote, p.lamports, feeBps, BigInt(p.slippageBps));
  return { minTokensOut: minOut > 0n ? minOut : 1n, expectedTokensBeforeFees: minOutFloor(virtualToken, virtualQuote, p.lamports, 0n, 0n), feeBps };
}

/**
 * Builds the launch. Returns one transaction when everything fits in 1232
 * bytes (always without a dev buy; with one only when `lookupTables` covers
 * the static accounts), otherwise two: the launch, then the dev buy.
 */
export async function buildLaunchTransaction(p: BuildLaunchParams): Promise<LaunchPlan> {
  const { connection, programId, launcher, mint } = p;
  const ctx: Ctx = { connection, programId };
  if (p.mayhemMode) throw new Error("mayhem-mode coins are not supported: the vault program refuses to bind to them, so the coin's rules could never take effect");
  if (!p.name.trim() || !p.symbol.trim() || !p.uri.trim()) throw new Error("name, symbol and uri are required");
  if (p.creatorPayoutWallet.equals(PublicKey.default)) throw new Error("creatorPayoutWallet must be a real address");

  const rules = {
    creatorWallet: p.creatorPayoutWallet,
    buybackBps: p.rules.buybackBurnBps,
    holdersBps: p.rules.holderRewardsBps,
    creatorBps: p.rules.creatorPayoutBps,
    buybackMaxSpendLamports: p.buyback?.maxSpendLamports ?? DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS,
    buybackMinIntervalSecs: p.buyback?.minIntervalSeconds ?? DEFAULT_BUYBACK_MIN_INTERVAL_SECS,
    buybackMaxSlippageBps: p.buyback?.maxSlippageBps ?? DEFAULT_BUYBACK_MAX_SLIPPAGE_BPS,
    lock: p.rules.locked,
  };
  const problems = validateRules(rules);
  let devLamports = 0n;
  if (p.devBuy) {
    devLamports = solToLamports(p.devBuy.solAmount);
    if (devLamports <= 0n) problems.push("a dev buy must be more than 0 SOL");
    if (!Number.isInteger(p.devBuy.slippageBps) || p.devBuy.slippageBps < 0 || p.devBuy.slippageBps >= 10_000) problems.push("dev buy slippage must be 0 to 9999 basis points");
    problems.push(...validateDevLock(p.devBuy.cliffSeconds, p.devBuy.vestSeconds));
  }
  if (problems.length) throw new Error(`invalid launch: ${problems.join("; ")}`);

  const platform = await getPlatformState(connection, { programId });
  if (!platform) throw new Error("the vault program's platform config does not exist on this cluster (wrong program id or RPC endpoint?)");
  const maxPlatformFeeBps = p.maxPlatformFeeBps ?? platform.platformFeeBps;
  if (platform.platformFeeBps > maxPlatformFeeBps) throw new Error(`the platform fee is ${platform.platformFeeBps} bps, above the ${maxPlatformFeeBps} bps this launch accepts`);

  const inbox = inboxPda(programId, mint);
  const initIx = await initVaultInstruction(ctx, {
    launcher,
    mint,
    rules,
    maxPlatformFeeBps,
    devBuyLamports: devLamports,
    devCliffSecs: p.devBuy?.cliffSeconds ?? 0,
    devVestingSecs: p.devBuy?.vestSeconds ?? 0,
  });
  const createIx = await PUMP_SDK.createV2Instruction({ mint, name: p.name, symbol: p.symbol, uri: p.uri, creator: inbox, user: launcher, mayhemMode: false });

  let blockhash = p.recentBlockhash;
  let lastValidBlockHeight: number | null = null;
  if (!blockhash) {
    const bh = await connection.getLatestBlockhash("confirmed");
    blockhash = bh.blockhash;
    lastValidBlockHeight = bh.lastValidBlockHeight;
  }
  const tables = p.lookupTables ?? [];
  const price = p.computeUnitPriceMicroLamports;
  const base = { mint, vault: vaultPda(programId, mint), inbox, bondingCurve: bondingCurvePda(mint), platformFeeBps: platform.platformFeeBps, maxPlatformFeeBps, recentBlockhash: blockhash, lastValidBlockHeight };

  if (!p.devBuy) {
    const { tx, bytes } = compile(launcher, blockhash, [...budget(p.computeUnitLimit ?? 400_000, price), initIx, createIx], tables);
    if (bytes > MAX_TRANSACTION_BYTES) throw new Error(`launch transaction is ${bytes} bytes, over the ${MAX_TRANSACTION_BYTES}-byte limit: shorten the name, symbol or uri, or pass the platform lookup table`);
    return { ...base, transactions: [{ label: "launch", transaction: tx, signers: [launcher, mint], bytes }], atomic: true, devBuy: null };
  }

  const quote = await quoteDevBuy(connection, { lamports: devLamports, slippageBps: p.devBuy.slippageBps, payer: launcher });
  const devIx = await devBuyInstruction(ctx, { mint, authority: launcher, minTokensOut: quote.minTokensOut });
  const devBuy = { lamports: devLamports, minTokensOut: quote.minTokensOut, expectedTokensBeforeFees: quote.expectedTokensBeforeFees };

  const one = compile(launcher, blockhash, [...budget(p.computeUnitLimit ?? 400_000, price), initIx, createIx, devIx], tables);
  if (one.bytes <= MAX_TRANSACTION_BYTES) {
    return { ...base, transactions: [{ label: "launch", transaction: one.tx, signers: [launcher, mint], bytes: one.bytes }], atomic: true, devBuy };
  }
  const first = compile(launcher, blockhash, [...budget(p.computeUnitLimit ?? 400_000, price), initIx, createIx], tables);
  const second = compile(launcher, blockhash, [...budget(300_000, price), devIx], tables);
  if (first.bytes > MAX_TRANSACTION_BYTES || second.bytes > MAX_TRANSACTION_BYTES) {
    throw new Error(`launch does not fit even in two transactions (${first.bytes} and ${second.bytes} bytes): shorten the name, symbol or uri, or pass the platform lookup table`);
  }
  return {
    ...base,
    transactions: [
      { label: "launch", transaction: first.tx, signers: [launcher, mint], bytes: first.bytes },
      { label: "dev-buy", transaction: second.tx, signers: [launcher], bytes: second.bytes },
    ],
    atomic: false,
    devBuy,
  };
}

/** Lamports a launch takes from the launcher's wallet, itemised. Network fees and pump.fun's own create costs are not included. */
export async function estimateLaunchCost(connection: Connection, p: { programId: PublicKey; devBuyLamports?: bigint }): Promise<{ vaultRent: bigint; inboxReserve: bigint; devBuy: bigint; refundableCushion: bigint; total: bigint }> {
  const size = getProgram(connection, p.programId).account.vault.size;
  const vaultRent = BigInt(await connection.getMinimumBalanceForRentExemption(size));
  const devBuy = p.devBuyLamports ?? 0n;
  const refundableCushion = devBuy > 0n ? RENT_CUSHION_LAMPORTS : 0n;
  return { vaultRent, inboxReserve: INBOX_RESERVE_LAMPORTS, devBuy, refundableCushion, total: vaultRent + INBOX_RESERVE_LAMPORTS + devBuy + refundableCushion };
}

/**
 * Addresses of a launch that are the same for every coin and launcher: what the
 * platform's address lookup table should hold so a launch with a dev buy fits
 * in one transaction. Found by building eight launches for throwaway keys and
 * keeping the accounts they share (nothing is sent).
 */
export async function getLaunchLookupAddresses(ctx: Ctx): Promise<PublicKey[]> {
  const sample = async () => {
    const mint = Keypair.generate().publicKey;
    const launcher = Keypair.generate().publicKey;
    const init = await initVaultInstruction(ctx, {
      launcher,
      mint,
      rules: { creatorWallet: launcher, buybackBps: 10_000, holdersBps: 0, creatorBps: 0, buybackMaxSpendLamports: DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300, lock: false },
      maxPlatformFeeBps: 0,
      devBuyLamports: 1n,
      devCliffSecs: 0,
      devVestingSecs: 0,
    });
    const create = await PUMP_SDK.createV2Instruction({ mint, name: "x", symbol: "x", uri: "x", creator: inboxPda(ctx.programId, mint), user: launcher, mayhemMode: false });
    const dev = await devBuyInstruction(ctx, { mint, authority: launcher, minTokensOut: 1n });
    const keys = new Map<string, PublicKey>();
    for (const ix of [init, create, dev]) {
      keys.set(ix.programId.toBase58(), ix.programId);
      for (const k of ix.keys) if (!k.isSigner) keys.set(k.pubkey.toBase58(), k.pubkey);
    }
    keys.set(ComputeBudgetProgram.programId.toBase58(), ComputeBudgetProgram.programId);
    return keys;
  };
  // pump.fun's SDK picks its fee recipients at random from short lists (8 entries) on every build. With two samples
  // the same one came up in both about one time in eight, and the result then held an address most launches do not
  // use: a table made from that list failed the site's check against a list worked out later. Eight samples make
  // that chance negligible (one in 8^7 per random account), so two calls give the same list.
  const [a, ...rest] = await Promise.all(Array.from({ length: 8 }, sample));
  return [...a.entries()].filter(([k]) => rest.every((b) => b.has(k))).map(([, v]) => v);
}

/** Instructions that create a lookup table and fill it (20 addresses per instruction; send each in its own transaction, in order). */
export function lookupTableInstructions(p: { authority: PublicKey; payer: PublicKey; recentSlot: number; addresses: PublicKey[] }): { table: PublicKey; create: TransactionInstruction; extend: TransactionInstruction[] } {
  const [create, table] = AddressLookupTableProgram.createLookupTable({ authority: p.authority, payer: p.payer, recentSlot: p.recentSlot });
  const extend: TransactionInstruction[] = [];
  for (let i = 0; i < p.addresses.length; i += 20) {
    extend.push(AddressLookupTableProgram.extendLookupTable({ lookupTable: table, authority: p.authority, payer: p.payer, addresses: p.addresses.slice(i, i + 20) }));
  }
  return { table, create, extend };
}

/** The dev buy on its own, for a launch that was split in two or whose dev buy failed on slippage. */
export async function buildDevBuyTransaction(p: { connection: Connection; programId: PublicKey; mint: PublicKey; authority: PublicKey; minTokensOut: bigint; lookupTables?: AddressLookupTableAccount[]; recentBlockhash?: string; computeUnitPriceMicroLamports?: number }) {
  const ix = await devBuyInstruction({ connection: p.connection, programId: p.programId }, { mint: p.mint, authority: p.authority, minTokensOut: p.minTokensOut });
  return buildUnsignedTransaction({ connection: p.connection, payer: p.authority, instructions: [ix], lookupTables: p.lookupTables, recentBlockhash: p.recentBlockhash, computeUnitLimit: 300_000, computeUnitPriceMicroLamports: p.computeUnitPriceMicroLamports });
}

// re-exported so a caller can check the accounts a dev buy touches without importing pump.ts
export { pumpBuyAccounts };
