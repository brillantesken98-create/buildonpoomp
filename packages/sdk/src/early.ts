// F3: the early-buy rule and the holders figures.
//
// The rule, as version 3 builds it (PLAN section 2: no list on chain, no coin
// following): on a coin whose launch set a window of N slots, counted from
// the slot the coin was created in,
//   - coins bought inside the window never count for holder rewards,
//   - only coins a wallet bought ITSELF after the window count,
//   - sells come off counted coins first,
//   - coins that arrive by transfer count for nothing.
// In one line: a wallet's counted balance is
//   min(balance, max(0, bought after the window - sold after the window)).
// The rule leaves out early COINS, not early wallets: a wallet that bought in
// the window and buys again later is counted for the later coins.
//
// Everything here is recomputable from the coin's own public trades. The
// program stores the window's length and nothing else, so the rule is applied
// by whoever posts the rounds and the program cannot check it; what this file
// gives a verifier is the same functions the keeper uses.
//
// Three parts:
//   1. the window: who received coins in the first slots (`collectEarlyBuyers`,
//      `fetchEarlyBuyers`), and the published file of it (`buildEarlyFile`,
//      `verifyEarlyFile`). Read for every coin, rule or no rule, because the
//      holders figures show it.
//   2. the rule: `countableBalance`, `applyEarlyRule`, `computeEarlyWeights`,
//      and `fetchCountedBuys` for one wallet checking itself.
//   3. the holders figures: `holderBreakdown`, pure, from one read of the
//      coin's token accounts.
//
// Nothing here signs or sends. The pure functions take no connection; the
// `fetch*` ones and `createdSlotOf` read through the connection the caller
// passes. This file and `rewards.ts` import each other (the verifier there
// applies the rule, the file here is hashed like an epoch file); neither uses
// the other while loading, so the cycle is harmless.
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { type Connection, type Finality, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import { BURN_ADDRESSES, LAUNCH_SLOT_SPAN, MAX_SNIPER_WINDOW_SLOTS, PUMP_PROGRAM_ID, SNIPER_DISPLAY_SLOTS, WSOL_MINT } from "./constants.js";
import { toHex } from "./merkle.js";
import { bondingCurvePda, boostVaultAuthorityPda, canonicalPoolPda, devLockPda, inboxPda, pumpPoolAuthorityPda, vaultPda } from "./pda.js";
import { tokenAta } from "./pump.js";
import { canonicalJson, computeLoyaltyWeights, epochFileCommitment } from "./rewards.js";
import { decodeCurve } from "./state.js";
import { parseTradeEvents } from "./trade.js";

/** Where a creation slot was read: pump.fun's own curve field, or the slot of the transaction that created the coin. Same words as `EpochFileEarly.createdSlotSource`. */
export type CreatedSlotSource = "curve" | "create-transaction";
export interface CreatedSlot {
  slot: bigint;
  source: CreatedSlotSource;
}

/** The connection calls this file makes, so a test or a verifier can pass something smaller than a `Connection`. */
export type EarlyConnection = Pick<Connection, "getAccountInfo" | "getSignaturesForAddress" | "getTransaction">;

const big = (v: bigint | number | string): bigint => BigInt(v);
const cmpBytes = (a: Uint8Array, b: Uint8Array): number => {
  for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
};
const byWalletBytes = (a: string, b: string): number => cmpBytes(new PublicKey(a).toBytes(), new PublicKey(b).toBytes());

// ---- the window --------------------------------------------------------------------------------
/** The last slot of a window of `slots` slots counted from `createdSlot` (the creation slot is slot 1 of it). */
export function earlyWindowLastSlot(createdSlot: bigint, slots: number): bigint {
  if (!Number.isInteger(slots) || slots < 1) throw new Error("a window is at least one slot");
  return createdSlot + BigInt(slots) - 1n;
}

/** One wallet that received coins in a buy inside a coin's first slots. */
export interface EarlyBuyer {
  wallet: string;
  /** Slot of the wallet's first window buy, and its distance from the creation slot (0 = the creation slot). */
  firstSlot: bigint;
  slotOffset: number;
  firstSignature: string;
  /** Coins the wallet received in window buys, in base units. */
  tokens: bigint;
  /** Window transactions the wallet received coins in. */
  buys: number;
  /** Other wallets that received coins in `firstSignature` (0 = alone). */
  sameTxWallets: number;
  /** The same coins by slot, oldest first, one entry per slot: what lets one read serve windows of any shorter length. */
  fills: { slotOffset: number; tokens: bigint }[];
}

/** Coins of `buyer` received in the first `slots` slots (a shorter window inside the one that was read). */
export function earlyTokensWithin(buyer: Pick<EarlyBuyer, "fills">, slots: number): bigint {
  let n = 0n;
  for (const f of buyer.fills) if (f.slotOffset < slots) n += f.tokens;
  return n;
}

/**
 * Per-owner change of the coin's balance in one transaction, from the node's
 * `preTokenBalances` and `postTokenBalances`. Owners whose balance did not
 * change are left out. A token account the node reports no owner for is
 * skipped: it cannot be attributed.
 */
export function tokenDeltas(tx: VersionedTransactionResponse | null, mint: PublicKey): Map<string, bigint> {
  const out = new Map<string, bigint>();
  if (!tx?.meta) return out;
  const m = mint.toBase58();
  const add = (rows: typeof tx.meta.preTokenBalances, sign: bigint) => {
    for (const r of rows ?? []) {
      if (r.mint !== m || !r.owner) continue;
      out.set(r.owner, (out.get(r.owner) ?? 0n) + sign * BigInt(r.uiTokenAmount.amount));
    }
  };
  add(tx.meta.postTokenBalances, 1n);
  add(tx.meta.preTokenBalances, -1n);
  for (const [k, v] of out) if (v === 0n) out.delete(k);
  return out;
}

/**
 * Owners that hold the coin without being holders, so a window read never
 * lists them: pump.fun's curve and pool, the vault's own accounts (its locked
 * dev buy lands there) and the burn addresses.
 */
export function earlyExemptOwners(programId: PublicKey, mint: PublicKey, quoteMint: PublicKey = WSOL_MINT): string[] {
  const pool = canonicalPoolPda(mint, quoteMint);
  const out = new Set<string>([
    bondingCurvePda(mint).toBase58(),
    pumpPoolAuthorityPda(mint).toBase58(),
    pool.toBase58(),
    boostVaultAuthorityPda(pool).toBase58(),
    inboxPda(programId, mint).toBase58(),
    vaultPda(programId, mint).toBase58(),
    devLockPda(programId, mint).toBase58(),
    ...BURN_ADDRESSES,
  ]);
  return [...out].sort(byWalletBytes);
}

export interface CollectEarlyOptions {
  mint: PublicKey;
  /** The coin's canonical PumpSwap pool; needed to see a pool buy (a coin can graduate inside a long window). */
  pool?: PublicKey;
  quoteMint?: PublicKey;
  createdSlot: bigint;
  /** Slots read, counted from the creation slot. */
  windowSlots: number;
  /** Owners never listed (see `earlyExemptOwners`). */
  exclude: ReadonlySet<string>;
}
/**
 * Pure: the window buyers of a coin from its fetched transactions.
 *
 * A transaction counts when it succeeded, its slot is inside the window and
 * it carries at least one pump.fun or PumpSwap BUY event for the coin. Every
 * owner whose balance of the coin ROSE in it is a buyer for the rise, except
 * `exclude`. Going by balance changes and not by the event's `user` field
 * catches a buy whose coins land in someone else's account. A buy and a full
 * sell in one transaction nets to nothing and is not listed; a buy and a sell
 * in two transactions is.
 *
 * The input may be in any order (it is sorted by slot here, ties in the order
 * given). The result is sorted by first slot, then wallet.
 */
export function collectEarlyBuyers(txs: readonly { signature: string; tx: VersionedTransactionResponse | null }[], o: CollectEarlyOptions): EarlyBuyer[] {
  const last = earlyWindowLastSlot(o.createdSlot, o.windowSlots);
  const ordered = txs.map((t, i) => ({ ...t, i })).sort((a, b) => (a.tx?.slot ?? 0) - (b.tx?.slot ?? 0) || a.i - b.i);
  const found = new Map<string, EarlyBuyer>();
  const seen = new Set<string>();
  for (const { signature, tx } of ordered) {
    if (!tx || !tx.meta || tx.meta.err || seen.has(signature)) continue;
    seen.add(signature);
    const slot = BigInt(tx.slot);
    if (slot < o.createdSlot || slot > last) continue;
    const bought = parseTradeEvents(tx, signature, { mint: o.mint, pool: o.pool, quoteMint: o.quoteMint }).some((r) => r.side === "buy");
    if (!bought) continue;
    const receivers = [...tokenDeltas(tx, o.mint)].filter(([owner, d]) => d > 0n && !o.exclude.has(owner));
    const offset = Number(slot - o.createdSlot);
    for (const [wallet, amount] of receivers) {
      let b = found.get(wallet);
      if (!b) {
        b = { wallet, firstSlot: slot, slotOffset: offset, firstSignature: signature, tokens: 0n, buys: 0, sameTxWallets: receivers.length - 1, fills: [] };
        found.set(wallet, b);
      }
      b.tokens += amount;
      b.buys += 1;
      const fill = b.fills[b.fills.length - 1];
      if (fill && fill.slotOffset === offset) fill.tokens += amount;
      else b.fills.push({ slotOffset: offset, tokens: amount });
    }
  }
  return [...found.values()].sort((a, b) => (a.firstSlot === b.firstSlot ? (a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0) : a.firstSlot < b.firstSlot ? -1 : 1));
}

const PAGE = 1000;
/** Default bound on signatures read per address before a read gives up; see `fetchEarlyBuyers`. */
export const EARLY_MAX_SIGNATURES = 200_000;

/**
 * Successful signatures of `address` with `fromSlot <= slot <= toSlot`,
 * oldest first. The node only pages backwards from the newest, so reaching a
 * coin's first slots costs one call per thousand transactions the address has
 * ever seen. Throws rather than return part of the range.
 */
async function signaturesBetween(connection: EarlyConnection, address: PublicKey, fromSlot: bigint, toSlot: bigint, commitment: Finality, max: number): Promise<string[]> {
  const out: string[] = [];
  let before: string | undefined;
  let scanned = 0;
  for (;;) {
    const page = await connection.getSignaturesForAddress(address, { limit: PAGE, before }, commitment);
    let done = page.length < PAGE;
    for (const s of page) {
      const slot = BigInt(s.slot);
      if (slot < fromSlot) {
        done = true;
        break;
      }
      if (slot <= toSlot && !s.err) out.push(s.signature);
    }
    scanned += page.length;
    if (done) break;
    if (scanned >= max) throw new Error(`${address.toBase58()} has more than ${max} transactions after slot ${fromSlot}: refusing to return part of the range`);
    before = page[page.length - 1]!.signature;
  }
  return out.reverse();
}

/** The coin's quote mint as its curve says it, wrapped SOL when the curve cannot be read. */
async function quoteMintOf(connection: EarlyConnection, mint: PublicKey, commitment: Finality): Promise<PublicKey> {
  const key = bondingCurvePda(mint);
  const info = await connection.getAccountInfo(key, commitment);
  if (!info || !info.owner.equals(PUMP_PROGRAM_ID)) return WSOL_MINT;
  try {
    return decodeCurve(key, info.data).quoteMint;
  } catch {
    return WSOL_MINT;
  }
}

export interface FetchEarlyOptions {
  programId: PublicKey;
  mint: PublicKey;
  createdSlot: bigint;
  /** Slots to read, counted from the creation slot. */
  windowSlots: number;
  /** Default: read from the curve. */
  quoteMint?: PublicKey;
  /** Default: `earlyExemptOwners`. */
  exclude?: ReadonlySet<string>;
  /** Default `finalized`: a window is read once, so it is read from blocks that cannot change. */
  commitment?: Finality;
  /** Default `EARLY_MAX_SIGNATURES` per address. */
  maxSignatures?: number;
}
/**
 * Reads the window from the chain: the transactions of the coin's bonding
 * curve (and of its canonical pool, when it has one) inside the window, then
 * `collectEarlyBuyers`. Every buy of the coin names one of the two accounts.
 *
 * Needs a node that still serves the coin's first transactions: always true
 * on a local validator, an archive node elsewhere. One call per transaction
 * in the window plus one per thousand transactions the curve and the pool
 * have ever seen. Throws rather than return part of a window.
 */
export async function fetchEarlyBuyers(connection: EarlyConnection, o: FetchEarlyOptions): Promise<EarlyBuyer[]> {
  const commitment = o.commitment ?? "finalized";
  const max = o.maxSignatures ?? EARLY_MAX_SIGNATURES;
  const last = earlyWindowLastSlot(o.createdSlot, o.windowSlots);
  const quoteMint = o.quoteMint ?? (await quoteMintOf(connection, o.mint, commitment));
  const pool = canonicalPoolPda(o.mint, quoteMint);
  const signatures: string[] = [];
  const seen = new Set<string>();
  for (const address of [bondingCurvePda(o.mint), pool]) {
    for (const s of await signaturesBetween(connection, address, o.createdSlot, last, commitment, max)) {
      if (seen.has(s)) continue;
      seen.add(s);
      signatures.push(s);
    }
  }
  const txs: { signature: string; tx: VersionedTransactionResponse | null }[] = [];
  for (const signature of signatures) {
    const tx = await connection.getTransaction(signature, { commitment, maxSupportedTransactionVersion: 0 });
    if (!tx) throw new Error(`the node no longer serves transaction ${signature}: the window cannot be read from it`);
    txs.push({ signature, tx });
  }
  return collectEarlyBuyers(txs, { mint: o.mint, pool, quoteMint, createdSlot: o.createdSlot, windowSlots: o.windowSlots, exclude: o.exclude ?? new Set(earlyExemptOwners(o.programId, o.mint, quoteMint)) });
}

/**
 * The slot a coin was created in, and where the number came from.
 *
 *  - `curve`: pump.fun's own `BondingCurve.created_at_slot`. Curves made
 *    before pump.fun added the field (and pump.fun builds that lack it) read
 *    0, which is "not there".
 *  - `create-transaction`: the slot of the oldest successful transaction the
 *    mint itself SIGNED. A mint key signs exactly once, when the coin is
 *    created, so nobody can plant an older transaction by sending something
 *    to the address first. Costs one call per thousand transactions that ever
 *    named the mint.
 *
 * Without `source` the curve field is used when it is there, else the create
 * transaction. Pass `source` to force one (to compare the two). Null when the
 * asked-for source cannot answer.
 */
export async function createdSlotOf(connection: EarlyConnection, mint: PublicKey, opts: { source?: CreatedSlotSource; commitment?: Finality; maxSignatures?: number } = {}): Promise<CreatedSlot | null> {
  const commitment = opts.commitment ?? "confirmed";
  if (opts.source !== "create-transaction") {
    const key = bondingCurvePda(mint);
    const info = await connection.getAccountInfo(key, commitment);
    if (info && info.owner.equals(PUMP_PROGRAM_ID)) {
      try {
        const slot = decodeCurve(key, info.data).createdAtSlot;
        if (slot > 0n) return { slot, source: "curve" };
      } catch {
        // not a curve this build can read: fall through to the create transaction
      }
    }
    if (opts.source === "curve") return null;
  }
  const max = opts.maxSignatures ?? EARLY_MAX_SIGNATURES;
  // newest first, as the node pages; only the oldest thousand are kept
  let oldest: { signature: string; failed: boolean }[] = [];
  let before: string | undefined;
  let scanned = 0;
  for (;;) {
    const page = await connection.getSignaturesForAddress(mint, { limit: PAGE, before }, commitment);
    oldest = [...oldest, ...page.map((s) => ({ signature: s.signature, failed: !!s.err }))].slice(-PAGE);
    scanned += page.length;
    if (page.length < PAGE) break;
    if (scanned >= max) throw new Error(`${mint.toBase58()} is named in more than ${max} transactions: pass a larger maxSignatures to find its create transaction`);
    before = page[page.length - 1]!.signature;
  }
  let looked = 0;
  for (let i = oldest.length - 1; i >= 0 && looked < 25; i--) {
    const s = oldest[i]!;
    if (s.failed) continue;
    looked += 1;
    const tx = await connection.getTransaction(s.signature, { commitment, maxSupportedTransactionVersion: 0 });
    if (!tx || tx.meta?.err) continue;
    const message = tx.transaction.message;
    const signers = message.staticAccountKeys.slice(0, message.header.numRequiredSignatures);
    if (signers.some((k) => k.equals(mint))) return { slot: BigInt(tx.slot), source: "create-transaction" };
  }
  return null;
}

// ---- the published window file -------------------------------------------------------------------
/**
 * The public record of a coin's first slots: which wallets received coins in
 * a buy there, and how many. Written once the window has settled, for every
 * coin (the holders figures show it) and, on a coin with the rule, as the
 * record of which coins do not count. Canonical JSON (sorted keys, every
 * amount a decimal string); `commitment` is the keccak256 of the text.
 */
export interface EarlyFile {
  version: 1;
  programId: string;
  mint: string;
  vault: string;
  createdSlot: string;
  createdSlotSource: CreatedSlotSource;
  /** Slots the file covers, counted from the creation slot. May be more than the coin's own window. */
  windowSlots: number;
  /** `createdSlot + windowSlots - 1`. */
  lastSlot: string;
  /** The coin's own early window (`sniper_window_slots`); 0 when its launch set none. Never more than `windowSlots`. */
  ruleSlots: number;
  /** Last slot of the coin's own window; null without one. */
  ruleLastSlot: string | null;
  /** Owners never listed: the curve, the pool, the vault's accounts, burn addresses. Sorted by address bytes. */
  exempt: string[];
  /** Sorted by wallet bytes. */
  buyers: {
    wallet: string;
    firstSlot: string;
    slotOffset: number;
    firstSignature: string;
    /** Coins received in buys inside `windowSlots`. */
    tokens: string;
    buys: number;
    sameTxWallets: number;
    fills: { slotOffset: number; tokens: string }[];
  }[];
  /** Sum of `tokens`. */
  boughtTokens: string;
  /** The part of it received inside the coin's own window: the coins that never count. "0" without a window. */
  ruleBoughtTokens: string;
}

export interface BuildEarlyFileInput {
  programId: PublicKey;
  mint: PublicKey;
  createdSlot: bigint;
  createdSlotSource: CreatedSlotSource;
  /** Slots that were read. */
  windowSlots: number;
  /** The vault's `sniperWindowSlots`; 0 = no rule. */
  ruleSlots: number;
  /** What the read left out (what was passed as `exclude`). */
  exempt: readonly string[];
  buyers: readonly EarlyBuyer[];
}
/** The window file of a coin, its exact text and the text's keccak256. The same input in any order gives the same bytes. */
export function buildEarlyFile(o: BuildEarlyFileInput): { file: EarlyFile; body: string; commitment: Uint8Array } {
  if (!Number.isInteger(o.ruleSlots) || o.ruleSlots < 0 || o.ruleSlots > MAX_SNIPER_WINDOW_SLOTS) throw new Error(`a coin's window is 0 to ${MAX_SNIPER_WINDOW_SLOTS} slots`);
  if (o.ruleSlots > o.windowSlots) throw new Error("the file must cover at least the coin's own window");
  if (o.createdSlot <= 0n) throw new Error("the creation slot is not known");
  const last = earlyWindowLastSlot(o.createdSlot, o.windowSlots);
  const exempt = [...new Set(o.exempt)].sort(byWalletBytes);
  const out = new Set(exempt);
  const buyers = [...o.buyers].filter((b) => !out.has(b.wallet)).sort((a, b) => byWalletBytes(a.wallet, b.wallet));
  let bought = 0n;
  let ruleBought = 0n;
  for (const b of buyers) {
    bought += b.tokens;
    ruleBought += earlyTokensWithin(b, o.ruleSlots);
  }
  const file: EarlyFile = {
    version: 1,
    programId: o.programId.toBase58(),
    mint: o.mint.toBase58(),
    vault: vaultPda(o.programId, o.mint).toBase58(),
    createdSlot: o.createdSlot.toString(),
    createdSlotSource: o.createdSlotSource,
    windowSlots: o.windowSlots,
    lastSlot: last.toString(),
    ruleSlots: o.ruleSlots,
    ruleLastSlot: o.ruleSlots > 0 ? earlyWindowLastSlot(o.createdSlot, o.ruleSlots).toString() : null,
    exempt,
    buyers: buyers.map((b) => ({
      wallet: b.wallet,
      firstSlot: b.firstSlot.toString(),
      slotOffset: b.slotOffset,
      firstSignature: b.firstSignature,
      tokens: b.tokens.toString(),
      buys: b.buys,
      sameTxWallets: b.sameTxWallets,
      fills: b.fills.map((f) => ({ slotOffset: f.slotOffset, tokens: f.tokens.toString() })),
    })),
    boughtTokens: bought.toString(),
    ruleBoughtTokens: ruleBought.toString(),
  };
  const body = canonicalJson(file);
  return { file, body, commitment: epochFileCommitment(body) };
}

/** The buyers of a window file, as the functions here take them. */
export function earlyBuyersFromFile(file: Pick<EarlyFile, "buyers">): EarlyBuyer[] {
  return file.buyers.map((b) => ({
    wallet: b.wallet,
    firstSlot: big(b.firstSlot),
    slotOffset: b.slotOffset,
    firstSignature: b.firstSignature,
    tokens: big(b.tokens),
    buys: b.buys,
    sameTxWallets: b.sameTxWallets,
    fills: b.fills.map((f) => ({ slotOffset: f.slotOffset, tokens: big(f.tokens) })),
  }));
}

/**
 * Coins `wallet` received inside the coin's OWN window, by the file: the
 * coins of that wallet that never count for rewards. 0 for a wallet the file
 * does not list, and on a coin with no window.
 */
export function earlyCoinsOf(file: Pick<EarlyFile, "buyers" | "ruleSlots">, wallet: string): bigint {
  const row = file.buyers.find((b) => b.wallet === wallet);
  if (!row || file.ruleSlots <= 0) return 0n;
  let n = 0n;
  for (const f of row.fills) if (f.slotOffset < file.ruleSlots) n += big(f.tokens);
  return n;
}

export interface VerifyEarlyFileOptions {
  /** The commitment the file was published under (`early_files.commitment`), bytes or hex. */
  commitment?: Uint8Array | string;
  /** With a connection the window is read again from the chain and compared wallet by wallet. */
  connection?: EarlyConnection;
  /** Passed to the re-read. */
  commitmentLevel?: Finality;
  maxSignatures?: number;
}
/**
 * Checks a window file against itself (canonical form, sums, order, slots)
 * and, with `connection`, against the chain: the creation slot is read again
 * from the source the file names, the window is read again, and every wallet
 * and amount is compared. Without a connection the file only proves that it
 * is consistent, not that it is true.
 */
export async function verifyEarlyFile(text: string, opts: VerifyEarlyFileOptions = {}): Promise<{ ok: boolean; problems: string[] }> {
  const problems: string[] = [];
  let f: EarlyFile;
  try {
    f = JSON.parse(text) as EarlyFile;
  } catch {
    return { ok: false, problems: ["the file is not JSON"] };
  }
  if (!f || typeof f !== "object" || f.version !== 1 || !Array.isArray(f.buyers) || !Array.isArray(f.exempt)) return { ok: false, problems: ["the file is not a version 1 window file"] };
  if (canonicalJson(f) !== text) problems.push("the file is not in canonical form");
  if (opts.commitment !== undefined) {
    const want = typeof opts.commitment === "string" ? opts.commitment.toLowerCase() : toHex(opts.commitment);
    if (want !== toHex(epochFileCommitment(text))) problems.push("the commitment is not the hash of this file");
  }
  let programId: PublicKey;
  let mint: PublicKey;
  let created: bigint;
  try {
    programId = new PublicKey(f.programId);
    mint = new PublicKey(f.mint);
    created = big(f.createdSlot);
    for (const b of f.buyers) new PublicKey(b.wallet);
    for (const e of f.exempt) new PublicKey(e);
  } catch {
    return { ok: false, problems: [...problems, "the file names something that is not an address or a slot"] };
  }
  if (f.vault !== vaultPda(programId, mint).toBase58()) problems.push("the vault is not this coin's vault");
  if (f.createdSlotSource !== "curve" && f.createdSlotSource !== "create-transaction") problems.push("the creation slot names no source");
  if (created <= 0n) problems.push("the creation slot is not known");
  if (!Number.isInteger(f.windowSlots) || f.windowSlots < 1) return { ok: false, problems: [...problems, "the file covers no slots"] };
  if (!Number.isInteger(f.ruleSlots) || f.ruleSlots < 0 || f.ruleSlots > MAX_SNIPER_WINDOW_SLOTS || f.ruleSlots > f.windowSlots) problems.push("the coin's own window is not inside the slots the file covers");
  if (f.lastSlot !== earlyWindowLastSlot(created, f.windowSlots).toString()) problems.push("the last slot is not the creation slot plus the window");
  const ruleLast = Number.isInteger(f.ruleSlots) && f.ruleSlots > 0 ? earlyWindowLastSlot(created, f.ruleSlots).toString() : null;
  if (f.ruleLastSlot !== ruleLast) problems.push("the last slot of the coin's own window is wrong");
  const exempt = new Set(f.exempt);
  for (const must of [bondingCurvePda(mint), inboxPda(programId, mint), vaultPda(programId, mint)]) if (!exempt.has(must.toBase58())) problems.push(`${must.toBase58()} is one of the coin's own accounts and is not exempt`);
  let bought = 0n;
  let ruleBought = 0n;
  let buyers: EarlyBuyer[];
  try {
    buyers = earlyBuyersFromFile(f);
  } catch {
    return { ok: false, problems: [...problems, "a buyer's amounts are not numbers"] };
  }
  buyers.forEach((b, i) => {
    if (i > 0 && byWalletBytes(buyers[i - 1]!.wallet, b.wallet) >= 0) problems.push(`buyer ${b.wallet} is out of order or listed twice`);
    if (exempt.has(b.wallet)) problems.push(`${b.wallet} is exempt and listed`);
    const sum = b.fills.reduce((n, x) => n + x.tokens, 0n);
    const ordered = b.fills.every((x, j) => Number.isInteger(x.slotOffset) && x.slotOffset >= 0 && x.slotOffset < f.windowSlots && x.tokens > 0n && (j === 0 || x.slotOffset > b.fills[j - 1]!.slotOffset));
    if (b.fills.length === 0 || !ordered || sum !== b.tokens || b.fills[0]!.slotOffset !== b.slotOffset || b.firstSlot !== created + BigInt(b.slotOffset) || b.buys < b.fills.length || b.sameTxWallets < 0) problems.push(`buyer ${b.wallet}: the slots and amounts do not add up`);
    bought += b.tokens;
    ruleBought += earlyTokensWithin(b, f.ruleSlots);
  });
  if (f.boughtTokens !== bought.toString()) problems.push("the total is not the sum of the buyers");
  if (f.ruleBoughtTokens !== ruleBought.toString()) problems.push("the total inside the coin's own window is not the sum of the buyers");

  if (opts.connection && created > 0n) {
    const commitment = opts.commitmentLevel ?? "finalized";
    const source = f.createdSlotSource === "create-transaction" ? "create-transaction" : "curve";
    const onChain = await createdSlotOf(opts.connection, mint, { source, commitment, maxSignatures: opts.maxSignatures });
    if (!onChain) problems.push(`the chain does not give a creation slot from the ${source === "curve" ? "curve" : "create transaction"}`);
    else if (onChain.slot !== created) problems.push(`the chain says the coin was created in slot ${onChain.slot}, the file says ${created}`);
    const fresh = await fetchEarlyBuyers(opts.connection, { programId, mint, createdSlot: created, windowSlots: f.windowSlots, exclude: exempt, commitment, maxSignatures: opts.maxSignatures });
    const listed = new Map(buyers.map((b) => [b.wallet, b]));
    for (const b of fresh) {
      const l = listed.get(b.wallet);
      if (!l) problems.push(`${b.wallet} bought in the window and is not in the file`);
      else if (l.tokens !== b.tokens || l.firstSlot !== b.firstSlot || l.fills.length !== b.fills.length || l.fills.some((x, i) => x.slotOffset !== b.fills[i]!.slotOffset || x.tokens !== b.fills[i]!.tokens)) problems.push(`${b.wallet}: the chain gives other amounts than the file`);
      listed.delete(b.wallet);
    }
    for (const w of listed.keys()) problems.push(`${w} is in the file and did not buy in the window`);
  }
  return { ok: problems.length === 0, problems };
}

// ---- the rule ----------------------------------------------------------------------------------
/** A wallet's own trades of the coin after the window: coins bought and coins sold, in base units. */
export interface CountedBuys {
  bought: bigint;
  sold: bigint;
}

/**
 * The rule in one line: of `balance`, what counts is at most the coins the
 * wallet bought itself after the window, less what it sold after the window.
 *
 *  - a window buy then a later buy: only the later coins count
 *  - a sell comes off counted coins first, whichever coins left
 *  - a transfer in adds to the balance and to nothing else, so it counts 0
 *  - coins split across wallets and gathered again elsewhere count 0 there
 */
export function countableBalance(balance: bigint, boughtAfter: bigint, soldAfter: bigint): bigint {
  if (balance <= 0n) return 0n;
  const net = boughtAfter > soldAfter ? boughtAfter - soldAfter : 0n;
  return balance < net ? balance : net;
}

/**
 * Applies the rule to the samples of a round: every balance becomes
 * `countableBalance(balance, bought, sold)`, and wallets left with nothing
 * drop out. `counted` holds each wallet's buys and sells AFTER the window and
 * up to the round's last slot (`EpochFileEarly.lastSlot`); a wallet it does
 * not name bought nothing itself and counts 0. One figure per wallet is used
 * for every sample of the round, which is what lets a reader recompute a
 * round from its file. Samples stay raw on disk; the rule is applied when
 * weighing.
 */
export function applyEarlyRule(samples: readonly ReadonlyMap<string, bigint>[], counted: ReadonlyMap<string, CountedBuys>): Map<string, bigint>[] {
  return samples.map((sample) => {
    const out = new Map<string, bigint>();
    for (const [wallet, balance] of sample) {
      const c = counted.get(wallet);
      const n = c ? countableBalance(balance, c.bought, c.sold) : 0n;
      if (n > 0n) out.set(wallet, n);
    }
    return out;
  });
}

/** One wallet's line of a version 2 round: its average as sampled, and the part that counts. */
export interface EarlyWeight {
  /** Average balance over the window's samples, before the rule. */
  avg: bigint;
  /** Average COUNTED balance over the window's samples: what the weight is taken from. Never more than `avg`. */
  countable: bigint;
  /** Smallest counted balance over the lookback's samples; equal to min(smallest sampled balance, `countable`). */
  floor: bigint;
  /** countable x 10000 + floor x boost bps. */
  weight: bigint;
}
/**
 * The weights of a round on a coin with the rule: `computeLoyaltyWeights`
 * over the samples after `applyEarlyRule`. Wallets whose counted balance is
 * zero in every sample of the window get no line. The keeper writes these
 * lines into a version 2 epoch file and `verifyEpochFile` recomputes them.
 */
export function computeEarlyWeights(window: readonly ReadonlyMap<string, bigint>[], lookback: readonly ReadonlyMap<string, bigint>[], boostBps: number, counted: ReadonlyMap<string, CountedBuys>): Map<string, EarlyWeight> {
  const raw = computeLoyaltyWeights(window, lookback, boostBps);
  const ruled = computeLoyaltyWeights(applyEarlyRule(window, counted), applyEarlyRule(lookback, counted), boostBps);
  const out = new Map<string, EarlyWeight>();
  for (const [wallet, w] of ruled) out.set(wallet, { avg: raw.get(wallet)?.avg ?? w.avg, countable: w.avg, floor: w.floor, weight: w.weight });
  return out;
}

export interface CountedBuysRead extends CountedBuys {
  /** `countableBalance` needs only these two; this is max(0, bought - sold). */
  net: bigint;
  /** Trade events of the wallet that were counted. */
  trades: number;
}
/**
 * One wallet's own buys and sells of a coin after `lastSlot` (the last slot
 * of the coin's window), read from the chain: for a holder checking the
 * figure a round used for them. Reads the transactions of the wallet's token
 * accounts of the coin and counts pump.fun's and PumpSwap's own trade events
 * that name the wallet as the trader, which is what the keeper's query over
 * its `trades` table counts too. Pass `throughSlot` (a round's
 * `early.lastSlot`) to stop where the round stopped.
 *
 * One wallet only: a round is built from an index of every trade, not from
 * this. A trade the wallet made into a token account it has since closed and
 * that was not its associated account is not seen.
 */
export async function fetchCountedBuys(
  connection: EarlyConnection & Pick<Connection, "getTokenAccountsByOwner">,
  mint: PublicKey,
  wallet: PublicKey,
  lastSlot: bigint,
  opts: { throughSlot?: bigint; quoteMint?: PublicKey; commitment?: Finality; maxSignatures?: number } = {},
): Promise<CountedBuysRead> {
  const commitment = opts.commitment ?? "confirmed";
  const max = opts.maxSignatures ?? EARLY_MAX_SIGNATURES;
  const quoteMint = opts.quoteMint ?? (await quoteMintOf(connection, mint, commitment));
  const pool = canonicalPoolPda(mint, quoteMint);
  const mintInfo = await connection.getAccountInfo(mint, commitment);
  const tokenProgram = mintInfo?.owner ?? TOKEN_2022_PROGRAM_ID;
  const accounts = new Map<string, PublicKey>();
  const ata = tokenAta(mint, wallet, tokenProgram);
  accounts.set(ata.toBase58(), ata);
  for (const a of (await connection.getTokenAccountsByOwner(wallet, { mint }, commitment)).value) accounts.set(a.pubkey.toBase58(), a.pubkey);
  const through = opts.throughSlot ?? 0xffff_ffff_ffff_ffffn;
  const seen = new Set<string>();
  let bought = 0n;
  let sold = 0n;
  let trades = 0;
  for (const account of accounts.values()) {
    for (const signature of await signaturesBetween(connection, account, lastSlot + 1n, through, commitment, max)) {
      if (seen.has(signature)) continue;
      seen.add(signature);
      const tx = await connection.getTransaction(signature, { commitment, maxSupportedTransactionVersion: 0 });
      for (const row of parseTradeEvents(tx, signature, { mint, pool, quoteMint })) {
        if (!row.trader?.equals(wallet) || row.side === "boost") continue;
        if (row.side === "buy") bought += row.tokenAmount;
        else sold += row.tokenAmount;
        trades += 1;
      }
    }
  }
  return { bought, sold, net: bought > sold ? bought - sold : 0n, trades };
}

// ---- the holders figures -----------------------------------------------------------------------
/** Measured shares of a coin at one slot. Wallets, not people: one person can use many wallets. */
export interface HolderBreakdown {
  slot: number;
  supply: bigint;
  /** Wallets with a balance, after the exclusions. */
  holders: number;
  /** Largest first, ties by address. */
  top10: { wallet: string; tokens: bigint }[];
  top10Tokens: bigint;
  /** What the vault's dev lock account holds. */
  devLockTokens: bigint;
  /** What `insiders` hold between them: the launching wallet, the creator payout wallet, the team wallets. */
  insiderTokens: bigint;
  /** Wallets that first bought in the slot the coin was created in. `sameTx` is the most of them that share one transaction (0 = none do); `bought` what they received in that slot; `held` what they hold now. */
  launchSlot: { wallets: number; sameTx: number; bought: bigint; held: bigint };
  /** Wallets that first bought in the slots after it, up to `SNIPER_DISPLAY_SLOTS` in all: the same fixed window on every coin. */
  snipers: { wallets: number; bought: bigint; held: bigint };
  /** The coin's own window, null without one: wallets that bought in it, the coins they received in it, and everything they hold now (which may include coins bought later). */
  rule: { wallets: number; bought: bigint; held: bigint } | null;
}
export interface HolderBreakdownInput {
  supply: bigint;
  slot: number;
  /** Not holders: the curve, the pool, the vault's accounts, burn addresses (`exclusionsFor` in the keeper). */
  exclude: { owners: ReadonlySet<string>; tokenAccounts: ReadonlySet<string> };
  /** Address of the dev lock TOKEN ACCOUNT (`devLockPda`). */
  devLock: string;
  insiders: ReadonlySet<string>;
  /** The coin's window buyers, read over at least `SNIPER_DISPLAY_SLOTS` slots and the coin's own window. */
  early: readonly EarlyBuyer[];
  /** The coin's `sniperWindowSlots`; 0 = no rule. */
  ruleWindowSlots: number;
}
/** Pure: the holders figures from one full read of the coin's token accounts. Never a guess: a figure is a sum of rows that were read. */
export function holderBreakdown(rows: readonly { address: string; owner: string; amount: bigint }[], o: HolderBreakdownInput): HolderBreakdown {
  let devLockTokens = 0n;
  const balances = new Map<string, bigint>();
  for (const r of rows) {
    if (r.amount <= 0n) continue;
    if (r.address === o.devLock) {
      devLockTokens += r.amount;
      continue;
    }
    if (o.exclude.tokenAccounts.has(r.address) || o.exclude.owners.has(r.owner)) continue;
    balances.set(r.owner, (balances.get(r.owner) ?? 0n) + r.amount);
  }
  const top10 = [...balances]
    .sort((a, b) => (a[1] === b[1] ? (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) : a[1] > b[1] ? -1 : 1))
    .slice(0, 10)
    .map(([wallet, tokens]) => ({ wallet, tokens }));
  const held = (wallets: readonly EarlyBuyer[]) => wallets.reduce((n, b) => n + (balances.get(b.wallet) ?? 0n), 0n);
  const sum = (wallets: readonly EarlyBuyer[], slots: number) => wallets.reduce((n, b) => n + earlyTokensWithin(b, slots), 0n);
  const early = o.early.filter((b) => !o.exclude.owners.has(b.wallet));
  const launch = early.filter((b) => b.slotOffset < LAUNCH_SLOT_SPAN);
  const perTx = new Map<string, number>();
  for (const b of launch) perTx.set(b.firstSignature, (perTx.get(b.firstSignature) ?? 0) + 1);
  const most = Math.max(0, ...perTx.values());
  const snipers = early.filter((b) => b.slotOffset >= LAUNCH_SLOT_SPAN && b.slotOffset < SNIPER_DISPLAY_SLOTS);
  const ruled = o.ruleWindowSlots > 0 ? early.filter((b) => b.slotOffset < o.ruleWindowSlots) : null;
  let insiderTokens = 0n;
  for (const w of o.insiders) insiderTokens += balances.get(w) ?? 0n;
  return {
    slot: o.slot,
    supply: o.supply,
    holders: balances.size,
    top10,
    top10Tokens: top10.reduce((n, t) => n + t.tokens, 0n),
    devLockTokens,
    insiderTokens,
    launchSlot: { wallets: launch.length, sameTx: most >= 2 ? most : 0, bought: sum(launch, LAUNCH_SLOT_SPAN), held: held(launch) },
    // what they received after the creation slot and inside the display window
    snipers: { wallets: snipers.length, bought: sum(snipers, SNIPER_DISPLAY_SLOTS), held: held(snipers) },
    rule: ruled ? { wallets: ruled.length, bought: sum(ruled, o.ruleWindowSlots), held: held(ruled) } : null,
  };
}
