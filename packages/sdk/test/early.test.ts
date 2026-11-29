// F3 (WP15): the window buyers, the counted-balance rule, the creation slot's
// two sources, the published window file and the holders figures. No chain:
// every transaction and account below is built here. The one test that can
// look at a real local validator is the last one, and it reports and skips
// unless it is pointed at one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BN from "bn.js";
import { BorshCoder } from "@coral-xyz/anchor";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import {
  BURN_ADDRESSES,
  EARLY_MAX_SIGNATURES,
  LAUNCH_SLOT_SPAN,
  MAX_SNIPER_WINDOW_SLOTS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_LAYOUT,
  PUMP_PROGRAM_ID,
  SNIPER_DISPLAY_SLOTS,
  WSOL_MINT,
  applyEarlyRule,
  bondingCurvePda,
  buildEarlyFile,
  canonicalJson,
  canonicalPoolPda,
  collectEarlyBuyers,
  computeEarlyWeights,
  computeLoyaltyWeights,
  countableBalance,
  createdSlotOf,
  devLockPda,
  earlyBuyersFromFile,
  earlyCoinsOf,
  earlyExemptOwners,
  earlyTokensWithin,
  earlyWindowLastSlot,
  epochFileCommitment,
  fetchCountedBuys,
  fetchEarlyBuyers,
  holderBreakdown,
  inboxPda,
  toHex,
  tokenAta,
  tokenDeltas,
  vaultPda,
  verifyEarlyFile,
  type CountedBuys,
  type EarlyBuyer,
  type EarlyFile,
} from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sdkDir = path.resolve(here, "..");

const programId = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const curve = bondingCurvePda(mint);
const pool = canonicalPoolPda(mint, WSOL_MINT);
const inbox = inboxPda(programId, mint).toBase58();
const key = () => Keypair.generate().publicKey;
const [A, B, C, D, E] = Array.from({ length: 5 }, () => key().toBase58()) as [string, string, string, string, string];
const CREATED = 5_000n;

// ---- building what a node would report --------------------------------------------------------------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58 = (bytes: Uint8Array): string => {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out || "1";
};
const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
const idls = new Map<string, { idl: any; coder: BorshCoder }>();
function vendored(file: string, event: string) {
  const k = `${file}:${event}`;
  let v = idls.get(k);
  if (!v) {
    const idl = JSON.parse(fs.readFileSync(path.join(sdkDir, "idl/pump", file), "utf8"));
    const coder = new BorshCoder({ address: idl.address, metadata: { name: idl.metadata.name, version: "0.0.0", spec: "0.1.0" }, instructions: [], accounts: [], events: [], types: idl.types.filter((t: { name: string }) => [event, "Shareholder"].includes(t.name)) });
    v = { idl, coder };
    idls.set(k, v);
  }
  return v;
}
/** Anchor's self-CPI event instruction, as a node reports it inside a transaction: pump.fun's real layout from the vendored IDL. */
function eventIx(file: "pump.json" | "pump_amm.json", event: string, values: Record<string, unknown>) {
  const { idl, coder } = vendored(file, event);
  const type = idl.types.find((t: { name: string }) => t.name === event);
  const filled: Record<string, unknown> = {};
  for (const f of type.type.fields as { name: string; type: unknown }[]) {
    if (f.name in values) filled[f.name] = values[f.name];
    else if (f.type === "bool") filled[f.name] = false;
    else if (f.type === "pubkey") filled[f.name] = PublicKey.default;
    else if (f.type === "string") filled[f.name] = "";
    else if (typeof f.type === "object" && f.type !== null && "vec" in (f.type as object)) filled[f.name] = [];
    else filled[f.name] = new BN(0);
  }
  const body = Buffer.from(coder.types.encode(event, filled));
  const discriminator = Buffer.from((idl.events.find((e: { name: string }) => e.name === event) as { discriminator: number[] }).discriminator);
  return { programIdIndex: file === "pump.json" ? 0 : 1, data: base58(Buffer.concat([Buffer.from(EVENT_IX_TAG), discriminator, body])) };
}
const curveBuy = (user: string, tokens: bigint) => eventIx("pump.json", "TradeEvent", { mint, user: new PublicKey(user), is_buy: true, token_amount: new BN(tokens.toString()), quote_amount: new BN(1) });
const curveSell = (user: string, tokens: bigint) => eventIx("pump.json", "TradeEvent", { mint, user: new PublicKey(user), is_buy: false, token_amount: new BN(tokens.toString()), quote_amount: new BN(1) });
const poolBuy = (user: string, tokens: bigint) => eventIx("pump_amm.json", "BuyEvent", { pool, user: new PublicKey(user), base_amount_out: new BN(tokens.toString()), pool_base_token_reserves: new BN(1_000_000), pool_quote_token_reserves: new BN(1_000_000) });

interface Fake {
  signature: string;
  tx: VersionedTransactionResponse;
}
let counter = 0;
/** One transaction: its slot, pump.fun's events, and each owner's balance of the coin before and after. */
function fakeTx(slot: bigint, events: { programIdIndex: number; data: string }[], balances: Record<string, [bigint, bigint]>, o: { failed?: boolean; signers?: PublicKey[]; otherMint?: Record<string, [bigint, bigint]> } = {}): Fake {
  const signature = `sig${String(++counter).padStart(5, "0")}`;
  const rows = (which: 0 | 1) => [
    ...Object.entries(balances).map(([owner, v], accountIndex) => ({ accountIndex, mint: mint.toBase58(), owner, uiTokenAmount: { amount: v[which].toString(), decimals: 6, uiAmount: null } })),
    ...Object.entries(o.otherMint ?? {}).map(([owner, v], i) => ({ accountIndex: 100 + i, mint: WSOL_MINT.toBase58(), owner, uiTokenAmount: { amount: v[which].toString(), decimals: 9, uiAmount: null } })),
  ];
  const signers = o.signers ?? [key()];
  const tx = {
    slot: Number(slot),
    blockTime: 1_764_000_000,
    meta: { err: o.failed ? { InstructionError: [0, "Custom"] } : null, innerInstructions: [{ index: 0, instructions: events }], loadedAddresses: undefined, preTokenBalances: rows(0), postTokenBalances: rows(1), logMessages: [] },
    transaction: { message: { getAccountKeys: () => ({ get: (i: number) => [PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID][i] }), staticAccountKeys: [...signers, PUMP_PROGRAM_ID], header: { numRequiredSignatures: signers.length } } },
  } as unknown as VersionedTransactionResponse;
  return { signature, tx };
}

/** A node, as far as this module asks: accounts, signature pages (newest first, honouring `limit` and `before`) and transactions. */
function fakeConnection(o: { accounts?: Map<string, { owner: PublicKey; data: Buffer }>; history?: Map<string, Fake[]>; tokenAccounts?: PublicKey[]; drop?: Set<string> }) {
  const calls = { signatures: 0, transactions: 0 };
  const byAddress = new Map<string, Fake[]>();
  const all = new Map<string, Fake>();
  for (const [address, list] of o.history ?? []) {
    // newest first, as getSignaturesForAddress answers; ties keep the order given (oldest first), reversed
    byAddress.set(address, [...list].map((f, i) => ({ f, i })).sort((x, y) => y.f.tx.slot - x.f.tx.slot || y.i - x.i).map((x) => x.f));
    for (const f of list) all.set(f.signature, f);
  }
  const connection = {
    getAccountInfo: async (address: PublicKey) => {
      const a = o.accounts?.get(address.toBase58());
      return a ? { ...a, executable: false, lamports: 1, rentEpoch: 0 } : null;
    },
    getSignaturesForAddress: async (address: PublicKey, opts?: { limit?: number; before?: string }) => {
      calls.signatures += 1;
      const list = byAddress.get(address.toBase58()) ?? [];
      const from = opts?.before ? list.findIndex((f) => f.signature === opts.before) + 1 : 0;
      return list.slice(from, from + (opts?.limit ?? 1000)).map((f) => ({ signature: f.signature, slot: f.tx.slot, err: f.tx.meta!.err, memo: null, blockTime: null }));
    },
    getTransaction: async (signature: string) => {
      calls.transactions += 1;
      return o.drop?.has(signature) ? null : (all.get(signature)?.tx ?? null);
    },
    getTokenAccountsByOwner: async () => ({ context: { slot: 1 }, value: (o.tokenAccounts ?? []).map((pubkey) => ({ pubkey, account: null })) }),
  };
  return { connection: connection as never, calls };
}

const exclude = new Set(earlyExemptOwners(programId, mint));
const opts = (windowSlots: number) => ({ mint, pool, quoteMint: WSOL_MINT, createdSlot: CREATED, windowSlots, exclude });

// ---- the window --------------------------------------------------------------------------------------
test("tokenDeltas: each owner's change of the coin in one transaction, and nothing for another mint", () => {
  const { tx } = fakeTx(CREATED, [], { [A]: [0n, 700n], [B]: [900n, 400n], [C]: [5n, 5n] }, { otherMint: { [D]: [0n, 99n] } });
  assert.deepEqual([...tokenDeltas(tx, mint)].sort(), [[A, 700n], [B, -500n]].sort());
  assert.deepEqual([...tokenDeltas(tx, WSOL_MINT)], [[D, 99n]]);
  assert.equal(tokenDeltas(null, mint).size, 0);
  // two token accounts of one owner add up; an account that only exists afterwards starts from nothing
  const two = fakeTx(CREATED, [], { [A]: [0n, 10n] });
  (two.tx.meta!.postTokenBalances as unknown[]).push({ accountIndex: 9, mint: mint.toBase58(), owner: A, uiTokenAmount: { amount: "5", decimals: 6, uiAmount: null } });
  assert.deepEqual([...tokenDeltas(two.tx, mint)], [[A, 15n]]);
  // a row with no owner cannot be attributed and is skipped
  (two.tx.meta!.postTokenBalances as unknown[]).push({ accountIndex: 10, mint: mint.toBase58(), uiTokenAmount: { amount: "77", decimals: 6, uiAmount: null } });
  assert.deepEqual([...tokenDeltas(two.tx, mint)], [[A, 15n]]);
});

test("the window is counted by slot from the creation slot: offset 0 and n-1 are in, n is out", () => {
  assert.equal(earlyWindowLastSlot(CREATED, 1), CREATED);
  assert.equal(earlyWindowLastSlot(CREATED, 10), CREATED + 9n);
  assert.throws(() => earlyWindowLastSlot(CREATED, 0));
  const txs = [
    fakeTx(CREATED, [curveBuy(A, 100n)], { [A]: [0n, 100n] }),
    fakeTx(CREATED + 9n, [curveBuy(B, 200n)], { [B]: [0n, 200n] }),
    fakeTx(CREATED + 10n, [curveBuy(C, 300n)], { [C]: [0n, 300n] }),
    fakeTx(CREATED - 1n, [curveBuy(D, 400n)], { [D]: [0n, 400n] }),
  ];
  const ten = collectEarlyBuyers(txs, opts(10));
  assert.deepEqual(ten.map((b) => [b.wallet, b.slotOffset, b.firstSlot, b.tokens, b.buys, b.sameTxWallets]), [[A, 0, CREATED, 100n, 1, 0], [B, 9, CREATED + 9n, 200n, 1, 0]]);
  assert.deepEqual(collectEarlyBuyers(txs, opts(1)).map((b) => b.wallet), [A], "a window of 1 is the creation slot only");
  assert.deepEqual(collectEarlyBuyers(txs, opts(11)).map((b) => b.wallet), [A, B, C]);
  // the order the transactions are handed over in does not matter
  assert.deepEqual(collectEarlyBuyers([...txs].reverse(), opts(11)), collectEarlyBuyers(txs, opts(11)));
  // nor does handing the same transaction over twice
  assert.deepEqual(collectEarlyBuyers([...txs, txs[0]!], opts(10)), ten);
});

test("window buyers: who is listed and who is not", () => {
  const stranger = key().toBase58();
  const txs = [
    // a failed buy bought nothing
    fakeTx(CREATED, [curveBuy(A, 100n)], { [A]: [0n, 100n] }, { failed: true }),
    // the vault's own locked dev buy lands in the inbox: never listed
    fakeTx(CREATED, [curveBuy(inbox, 5_000n)], { [inbox]: [0n, 5_000n], [curve.toBase58()]: [9_000n, 4_000n] }),
    // B pays, the coins land in C's account: C is the one who holds early coins
    fakeTx(CREATED, [curveBuy(B, 300n)], { [C]: [0n, 300n], [curve.toBase58()]: [4_000n, 3_700n] }),
    // one transaction, two receivers (a bundle)
    fakeTx(CREATED + 1n, [curveBuy(D, 50n), curveBuy(E, 70n)], { [D]: [0n, 50n], [E]: [0n, 70n] }),
    // D buys again one slot later, then sells everything: still listed, with what it bought
    fakeTx(CREATED + 2n, [curveBuy(D, 25n)], { [D]: [50n, 75n] }),
    fakeTx(CREATED + 3n, [curveSell(D, 75n)], { [D]: [75n, 0n], [curve.toBase58()]: [1n, 76n] }),
    // a plain transfer inside the window is not a buy: the receiver is not a window buyer
    fakeTx(CREATED + 3n, [], { [E]: [70n, 0n], [stranger]: [0n, 70n] }),
    // a buy of ANOTHER coin whose transaction also moves this coin is not a buy of this one
    fakeTx(CREATED + 3n, [eventIx("pump.json", "TradeEvent", { mint: key(), user: new PublicKey(A), is_buy: true, token_amount: new BN(9) })], { [stranger]: [70n, 80n] }),
    // a coin can graduate inside a long window: a pool buy counts the same
    fakeTx(CREATED + 4n, [poolBuy(A, 11n)], { [A]: [0n, 11n], [pool.toBase58()]: [500n, 489n] }),
  ];
  const buyers = collectEarlyBuyers(txs, opts(10));
  const by = new Map(buyers.map((b) => [b.wallet, b]));
  assert.deepEqual([...by.keys()].sort(), [A, C, D, E].sort());
  assert.ok(!by.has(B) && !by.has(inbox) && !by.has(stranger) && !by.has(curve.toBase58()));
  assert.deepEqual([by.get(C)!.tokens, by.get(C)!.slotOffset], [300n, 0]);
  assert.deepEqual([by.get(D)!.tokens, by.get(D)!.buys, by.get(D)!.sameTxWallets, by.get(D)!.fills], [75n, 2, 1, [{ slotOffset: 1, tokens: 50n }, { slotOffset: 2, tokens: 25n }]]);
  assert.deepEqual([by.get(E)!.sameTxWallets, by.get(E)!.firstSignature], [1, by.get(D)!.firstSignature]);
  assert.deepEqual([by.get(A)!.tokens, by.get(A)!.slotOffset], [11n, 4], "the failed buy is not A's first buy");
  // sorted by first slot, then wallet
  assert.deepEqual(buyers.map((b) => b.slotOffset), [0, 1, 1, 4]);
  // one read serves any shorter window
  assert.deepEqual([earlyTokensWithin(by.get(D)!, 1), earlyTokensWithin(by.get(D)!, 2), earlyTokensWithin(by.get(D)!, 3)], [0n, 50n, 75n]);
  // without the pool a pool buy cannot be seen, so the caller must pass it
  assert.ok(!collectEarlyBuyers(txs, { ...opts(10), pool: undefined }).some((b) => b.wallet === A));
});

test("earlyExemptOwners: the curve, the pool, the vault's accounts and the burn addresses", () => {
  const list = earlyExemptOwners(programId, mint);
  for (const k of [curve, pool, inboxPda(programId, mint), vaultPda(programId, mint), devLockPda(programId, mint)]) assert.ok(list.includes(k.toBase58()));
  for (const b of BURN_ADDRESSES) assert.ok(list.includes(b));
  assert.equal(new Set(list).size, list.length);
  // another quote mint, another pool
  assert.notDeepEqual(earlyExemptOwners(programId, mint, key()), list);
});

const curveAccount = (createdAtSlot: bigint, size: number = PUMP_LAYOUT.bondingCurve.size) => {
  const data = Buffer.alloc(size);
  if (size >= PUMP_LAYOUT.bondingCurve.createdAtSlot + 8) data.writeBigUInt64LE(createdAtSlot, PUMP_LAYOUT.bondingCurve.createdAtSlot);
  return { owner: PUMP_PROGRAM_ID, data };
};

test("fetchEarlyBuyers pages back to the coin's first slots and reads only the window", async () => {
  const window = [
    fakeTx(CREATED, [curveBuy(A, 100n)], { [A]: [0n, 100n] }),
    fakeTx(CREATED + 2n, [curveBuy(B, 200n)], { [B]: [0n, 200n] }),
    fakeTx(CREATED + 2n, [curveBuy(C, 1n)], { [C]: [0n, 1n] }, { failed: true }),
  ];
  // 2,300 later trades the read has to page past, and one transaction older than the coin's creation slot
  const later = Array.from({ length: 2_300 }, (_, i) => fakeTx(CREATED + 500n + BigInt(i), [], {}));
  const older = fakeTx(CREATED - 20n, [curveBuy(D, 9n)], { [D]: [0n, 9n] });
  const poolTx = fakeTx(CREATED + 3n, [poolBuy(E, 40n)], { [E]: [0n, 40n] });
  const accounts = new Map([[curve.toBase58(), curveAccount(CREATED)]]);
  const node = fakeConnection({ accounts, history: new Map([[curve.toBase58(), [older, ...window, ...later]], [pool.toBase58(), [poolTx]]]) });
  const buyers = await fetchEarlyBuyers(node.connection, { programId, mint, createdSlot: CREATED, windowSlots: 10 });
  assert.deepEqual(buyers.map((b) => [b.wallet, b.tokens]), [[A, 100n], [B, 200n], [E, 40n]]);
  assert.equal(node.calls.transactions, 3, "only the successful transactions inside the window are fetched");
  assert.equal(node.calls.signatures, 4, "three pages of the curve, one of the pool");
  // the same answer as the pure function over the same transactions
  assert.deepEqual(buyers, collectEarlyBuyers([...window, poolTx, older], opts(10)));

  // a node that has dropped a window transaction cannot give the window: it throws, it does not shorten the list
  const lossy = fakeConnection({ accounts, history: new Map([[curve.toBase58(), window]]), drop: new Set([window[1]!.signature]) });
  await assert.rejects(fetchEarlyBuyers(lossy.connection, { programId, mint, createdSlot: CREATED, windowSlots: 10 }), /no longer serves/);
  // and a read that would be cut short refuses too
  await assert.rejects(fetchEarlyBuyers(node.connection, { programId, mint, createdSlot: CREATED, windowSlots: 10, maxSignatures: 1_000 }), /refusing to return part/);
  assert.ok(EARLY_MAX_SIGNATURES >= 100_000);
});

// ---- the creation slot -------------------------------------------------------------------------------
test("createdSlotOf: the curve's field and the create transaction agree; a short curve falls back", async () => {
  const create = fakeTx(CREATED, [], {}, { signers: [key(), mint] });
  // sent to the mint's address before the coin existed, and a failed attempt signed by the mint: neither is the create
  const planted = fakeTx(CREATED - 50n, [], {});
  const failed = fakeTx(CREATED - 10n, [], {}, { failed: true, signers: [key(), mint] });
  const trades = Array.from({ length: 1_200 }, (_, i) => fakeTx(CREATED + 1n + BigInt(i), [], {}));
  const history = new Map([[mint.toBase58(), [planted, failed, create, ...trades]]]);

  const full = fakeConnection({ accounts: new Map([[curve.toBase58(), curveAccount(CREATED)]]), history });
  const fromCurve = await createdSlotOf(full.connection, mint);
  assert.deepEqual(fromCurve, { slot: CREATED, source: "curve" });
  assert.equal(full.calls.signatures, 0, "the curve field needs no history");
  const fromTx = await createdSlotOf(full.connection, mint, { source: "create-transaction" });
  assert.deepEqual(fromTx, { slot: CREATED, source: "create-transaction" });
  assert.equal(fromCurve!.slot, fromTx!.slot, "both sources name the same slot");
  assert.deepEqual(await createdSlotOf(full.connection, mint, { source: "curve" }), { slot: CREATED, source: "curve" });

  // a curve from before pump.fun added the field (166 bytes), and one that has the bytes but holds 0
  for (const account of [curveAccount(0n, 166), curveAccount(0n)]) {
    const old = fakeConnection({ accounts: new Map([[curve.toBase58(), account]]), history });
    assert.deepEqual(await createdSlotOf(old.connection, mint), { slot: CREATED, source: "create-transaction" });
    assert.equal(await createdSlotOf(old.connection, mint, { source: "curve" }), null);
  }
  // an account at the curve's address that pump.fun does not own says nothing
  const wrongOwner = fakeConnection({ accounts: new Map([[curve.toBase58(), { ...curveAccount(CREATED), owner: key() }]]), history });
  assert.deepEqual(await createdSlotOf(wrongOwner.connection, mint), { slot: CREATED, source: "create-transaction" });
  // nothing to go on: null, never a guess
  const empty = fakeConnection({});
  assert.equal(await createdSlotOf(empty.connection, mint), null);
  const noCreate = fakeConnection({ history: new Map([[mint.toBase58(), [planted, ...trades.slice(0, 5)]]]) });
  assert.equal(await createdSlotOf(noCreate.connection, mint), null);
  await assert.rejects(createdSlotOf(fakeConnection({ history }).connection, mint, { maxSignatures: 1_000 }), /maxSignatures/);
});

// ---- the rule ----------------------------------------------------------------------------------------
test("countableBalance: only coins a wallet bought itself after the window count", () => {
  const table: [string, bigint, bigint, bigint, bigint][] = [
    // what happened, balance, bought after the window, sold after the window, counted
    ["bought in the window only", 1_000n, 0n, 0n, 0n],
    ["window buy of 1000, then a later buy of 400", 1_400n, 400n, 0n, 400n],
    ["bought 400 after the window, nothing else", 400n, 400n, 0n, 400n],
    ["window 1000, later 400, then sold 300: the sell comes off counted coins first", 1_100n, 400n, 300n, 100n],
    ["window 1000, later 400, then sold 400: nothing counts, though 1000 are held", 1_000n, 400n, 400n, 0n],
    ["window 1000, later 400, sold 900: more sold than bought later", 500n, 400n, 900n, 0n],
    ["a transfer in of 5000 to a wallet that never bought", 5_000n, 0n, 0n, 0n],
    ["bought 400 later, then received 5000 by transfer: the transfer adds nothing", 5_400n, 400n, 0n, 400n],
    ["bought 400 later, then sent 300 away: cannot count more than is held", 100n, 400n, 0n, 100n],
    ["bought 400 later and sent all of it away", 0n, 400n, 0n, 0n],
    ["sold and bought back later: counts for what it now holds", 250n, 650n, 400n, 250n],
  ];
  for (const [what, balance, bought, sold, want] of table) assert.equal(countableBalance(balance, bought, sold), want, what);
  assert.equal(countableBalance(-1n, 5n, 0n), 0n);
});

test("applyEarlyRule: a window buyer, a later buyer, a transfer receiver, and coins split and gathered again", () => {
  const sniper = A; // bought 1000 in the window, 400 later
  const later = B; // bought 700 after the window
  const receiver = C; // was sent 500 by the sniper, never bought
  const gather = D; // the sniper split 600 across two fresh wallets and gathered them here
  const hop1 = E;
  const counted = new Map<string, CountedBuys>([[sniper, { bought: 400n, sold: 0n }], [later, { bought: 700n, sold: 0n }]]);
  const before = new Map([[sniper, 1_400n], [later, 700n]]);
  const split = new Map([[sniper, 300n], [later, 700n], [receiver, 500n], [hop1, 300n], [key().toBase58(), 300n]]);
  const after = new Map([[sniper, 300n], [later, 700n], [receiver, 500n], [gather, 600n]]);
  const [s0, s1, s2] = applyEarlyRule([before, split, after], counted) as [Map<string, bigint>, Map<string, bigint>, Map<string, bigint>];
  assert.deepEqual([...s0], [[sniper, 400n], [later, 700n]], "the window coins never count, the later 400 do");
  assert.deepEqual([...s1], [[sniper, 300n], [later, 700n]], "coins moved to other wallets count for nobody there");
  assert.deepEqual([...s2], [[sniper, 300n], [later, 700n]], "and gathering them in one wallet does not bring them back");
  assert.ok(!s2.has(gather) && !s2.has(receiver) && !s1.has(hop1));
  // the samples themselves are untouched: they stay raw on disk
  assert.equal(before.get(sniper), 1_400n);
  // no rule figures at all: nobody counts
  assert.deepEqual(applyEarlyRule([before], new Map()), [new Map()]);
  // a sell after the window comes off counted coins first
  assert.deepEqual([...applyEarlyRule([new Map([[sniper, 1_100n]])], new Map([[sniper, { bought: 400n, sold: 300n }]]))[0]!], [[sniper, 100n]]);
});

test("computeEarlyWeights: the weight is taken from the counted part, and the floor follows it", () => {
  const counted = new Map<string, CountedBuys>([[A, { bought: 400n, sold: 0n }], [B, { bought: 700n, sold: 0n }], [D, { bought: 50n, sold: 0n }]]);
  const window = [new Map([[A, 1_400n], [B, 700n], [C, 900n]]), new Map([[A, 1_400n], [B, 300n], [C, 900n], [D, 80n]])];
  const lookback = [new Map([[A, 1_000n], [B, 700n]]), ...window];
  const w = computeEarlyWeights(window, lookback, 5_000, counted);
  assert.deepEqual([...w.keys()].sort(), [A, B, D].sort(), "C never bought after the window: no line");
  assert.deepEqual(w.get(A), { avg: 1_400n, countable: 400n, floor: 400n, weight: 400n * 10_000n + 400n * 5_000n });
  // B sent 400 away between the samples: counted 700 then 300, so 500 on average and 300 held throughout
  assert.deepEqual(w.get(B), { avg: 500n, countable: 500n, floor: 300n, weight: 500n * 10_000n + 300n * 5_000n });
  // D is in one of two samples and was not there in the lookback
  assert.deepEqual(w.get(D), { avg: 40n, countable: 25n, floor: 0n, weight: 250_000n });
  // with everything bought after the window the rule changes nothing
  const all = new Map<string, CountedBuys>([A, B, C, D].map((k) => [k, { bought: 1_000_000n, sold: 0n }]));
  const plain = computeLoyaltyWeights(window, lookback, 5_000);
  for (const [k, x] of computeEarlyWeights(window, lookback, 5_000, all)) assert.deepEqual([x.avg, x.countable, x.floor, x.weight], [plain.get(k)!.avg, plain.get(k)!.avg, plain.get(k)!.floor, plain.get(k)!.weight]);

  // the identity verifyEpochFile leans on: floor = min(floor as sampled, countable), for any balances and any counts
  let seed = 12345;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  for (let round = 0; round < 300; round++) {
    const wallets = [A, B, C, D, E];
    const samples = Array.from({ length: 1 + rnd(5) }, () => new Map(wallets.filter(() => rnd(4) > 0).map((k) => [k, BigInt(1 + rnd(1_000))])));
    const win = samples.slice(rnd(samples.length));
    const cnt = new Map<string, CountedBuys>(wallets.filter(() => rnd(3) > 0).map((k) => [k, { bought: BigInt(rnd(1_200)), sold: BigInt(rnd(400)) }]));
    const boost = rnd(10_001);
    const raw = computeLoyaltyWeights(win, samples, boost);
    for (const [k, x] of computeEarlyWeights(win, samples, boost, cnt)) {
      const r = raw.get(k)!;
      assert.ok(x.countable > 0n && x.countable <= r.avg && x.avg === r.avg);
      assert.equal(x.floor, r.floor < x.countable ? r.floor : x.countable);
      assert.equal(x.weight, x.countable * 10_000n + x.floor * BigInt(boost));
    }
  }
});

test("fetchCountedBuys: one wallet's own trades after the window, for a self-check", async () => {
  const wallet = key();
  const w = wallet.toBase58();
  const ata = tokenAta(mint, wallet, TOKEN_2022_PROGRAM_ID);
  const second = key();
  const last = earlyWindowLastSlot(CREATED, 10);
  const inWindow = fakeTx(CREATED + 3n, [curveBuy(w, 1_000n)], { [w]: [0n, 1_000n] });
  const lastSlotBuy = fakeTx(last, [curveBuy(w, 50n)], { [w]: [1_000n, 1_050n] });
  const laterBuy = fakeTx(last + 1n, [curveBuy(w, 400n)], { [w]: [1_050n, 1_450n] });
  const transferIn = fakeTx(last + 5n, [], { [w]: [1_450n, 6_450n] });
  const sell = fakeTx(last + 9n, [curveSell(w, 300n)], { [w]: [6_450n, 6_150n] });
  const someoneElse = fakeTx(last + 10n, [curveBuy(A, 77n)], { [w]: [6_150n, 6_227n] });
  const failedBuy = fakeTx(last + 11n, [curveBuy(w, 999n)], {}, { failed: true });
  const poolBuyLater = fakeTx(last + 20n, [poolBuy(w, 25n)], { [w]: [6_227n, 6_252n] });
  const accounts = new Map([[curve.toBase58(), curveAccount(CREATED)], [mint.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: Buffer.alloc(82) }]]);
  const node = fakeConnection({
    accounts,
    tokenAccounts: [ata, second],
    history: new Map([[ata.toBase58(), [inWindow, lastSlotBuy, laterBuy, transferIn, sell, someoneElse, failedBuy]], [second.toBase58(), [poolBuyLater, laterBuy]]]),
  });
  const read = await fetchCountedBuys(node.connection, mint, wallet, last);
  assert.deepEqual(read, { bought: 425n, sold: 300n, net: 125n, trades: 3 }, "the window buys, the transfer in and another wallet's buy count for nothing; a transaction on two accounts counts once");
  assert.equal(countableBalance(6_252n, read.bought, read.sold), 125n);
  // stop where a round stopped
  assert.deepEqual(await fetchCountedBuys(node.connection, mint, wallet, last, { throughSlot: last + 5n }), { bought: 400n, sold: 0n, net: 400n, trades: 1 });
  // a wallet that never traded
  assert.deepEqual(await fetchCountedBuys(fakeConnection({ accounts }).connection, mint, key(), last), { bought: 0n, sold: 0n, net: 0n, trades: 0 });
});

// ---- the published window file -----------------------------------------------------------------------
const windowTxs = () => [
  fakeTx(CREATED, [curveBuy(A, 100n), curveBuy(B, 60n)], { [A]: [0n, 100n], [B]: [0n, 60n] }),
  fakeTx(CREATED + 4n, [curveBuy(A, 30n)], { [A]: [100n, 130n] }),
  fakeTx(CREATED + 12n, [curveBuy(C, 500n)], { [C]: [0n, 500n] }),
];

test("buildEarlyFile: one canonical text whatever order the buyers come in, and a commitment over it", async () => {
  const buyers = collectEarlyBuyers(windowTxs(), opts(20));
  const input = { programId, mint, createdSlot: CREATED, createdSlotSource: "curve" as const, windowSlots: 20, ruleSlots: 10, exempt: [...exclude], buyers };
  const built = buildEarlyFile(input);
  assert.equal(built.body, canonicalJson(built.file));
  assert.deepEqual(built.commitment, epochFileCommitment(built.body));
  assert.equal(buildEarlyFile({ ...input, buyers: [...buyers].reverse(), exempt: [...exclude].reverse() }).body, built.body);
  const f = built.file;
  assert.deepEqual([f.version, f.windowSlots, f.lastSlot, f.ruleSlots, f.ruleLastSlot, f.createdSlot, f.vault], [1, 20, (CREATED + 19n).toString(), 10, (CREATED + 9n).toString(), CREATED.toString(), vaultPda(programId, mint).toBase58()]);
  assert.deepEqual([f.boughtTokens, f.ruleBoughtTokens], ["690", "190"], "C bought in slot 13: inside what was read, outside the coin's own window of 10");
  for (let i = 1; i < f.buyers.length; i++) assert.ok(Buffer.compare(new PublicKey(f.buyers[i - 1]!.wallet).toBuffer(), new PublicKey(f.buyers[i]!.wallet).toBuffer()) < 0, "sorted by wallet bytes");
  assert.deepEqual(earlyBuyersFromFile(f).sort((x, y) => (x.wallet < y.wallet ? -1 : 1)), [...buyers].sort((x, y) => (x.wallet < y.wallet ? -1 : 1)), "a file reads back into the same buyers");
  // one wallet looked up in the file: the coins of it that never count
  assert.deepEqual([earlyCoinsOf(f, A), earlyCoinsOf(f, B), earlyCoinsOf(f, C), earlyCoinsOf(f, D)], [130n, 60n, 0n, 0n]);
  // every amount is a string, so the file survives JSON
  assert.deepEqual(JSON.parse(built.body), f);
  assert.deepEqual(await verifyEarlyFile(built.body, { commitment: built.commitment }), { ok: true, problems: [] });
  assert.deepEqual(await verifyEarlyFile(built.body, { commitment: toHex(built.commitment).toUpperCase() }), { ok: true, problems: [] });

  // no rule: the file is still written (the holders figures read it) and nothing in it is barred
  const none = buildEarlyFile({ ...input, ruleSlots: 0 });
  assert.deepEqual([none.file.ruleSlots, none.file.ruleLastSlot, none.file.ruleBoughtTokens, earlyCoinsOf(none.file, A)], [0, null, "0", 0n]);
  assert.deepEqual(await verifyEarlyFile(none.body), { ok: true, problems: [] });
  // no buyers at all
  const empty = buildEarlyFile({ ...input, buyers: [] });
  assert.deepEqual([empty.file.buyers, empty.file.boughtTokens], [[], "0"]);
  assert.deepEqual(await verifyEarlyFile(empty.body), { ok: true, problems: [] });
  // an exempt owner handed in by mistake is not written
  const leak: EarlyBuyer = { wallet: inbox, firstSlot: CREATED, slotOffset: 0, firstSignature: "x", tokens: 5n, buys: 1, sameTxWallets: 0, fills: [{ slotOffset: 0, tokens: 5n }] };
  assert.equal(buildEarlyFile({ ...input, buyers: [...buyers, leak] }).body, built.body);

  assert.throws(() => buildEarlyFile({ ...input, ruleSlots: 21 }), /cover at least/);
  assert.throws(() => buildEarlyFile({ ...input, windowSlots: 200, ruleSlots: MAX_SNIPER_WINDOW_SLOTS + 1 }), /0 to 150/);
  assert.throws(() => buildEarlyFile({ ...input, createdSlot: 0n }), /not known/);
});

test("verifyEarlyFile: a changed file is caught, and with a connection so is one that differs from the chain", async () => {
  const txs = windowTxs();
  const buyers = collectEarlyBuyers(txs, opts(20));
  const built = buildEarlyFile({ programId, mint, createdSlot: CREATED, createdSlotSource: "curve", windowSlots: 20, ruleSlots: 10, exempt: [...exclude], buyers });
  const broken = async (change: (f: EarlyFile) => void, expect: RegExp, extra: Parameters<typeof verifyEarlyFile>[1] = {}) => {
    const f = JSON.parse(built.body) as EarlyFile;
    change(f);
    const v = await verifyEarlyFile(canonicalJson(f), extra);
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => expect.test(p)), `${v.problems.join("; ")} should match ${expect}`);
  };
  await broken((f) => (f.buyers[0]!.tokens = (BigInt(f.buyers[0]!.tokens) + 1n).toString()), /do not add up/);
  await broken((f) => (f.boughtTokens = "1"), /total is not the sum/);
  await broken((f) => (f.ruleBoughtTokens = "1"), /inside the coin's own window/);
  await broken((f) => f.buyers.reverse(), /out of order/);
  await broken((f) => f.buyers.push({ ...f.buyers[f.buyers.length - 1]! }), /listed twice/);
  await broken((f) => (f.lastSlot = "1"), /last slot is not/);
  await broken((f) => (f.ruleSlots = 5), /own window is wrong/);
  await broken((f) => (f.ruleSlots = 30), /not inside the slots/);
  await broken((f) => (f.vault = key().toBase58()), /not this coin's vault/);
  await broken((f) => (f.exempt = f.exempt.filter((e) => e !== inbox)), /is not exempt/);
  await broken((f) => (f.buyers[0]!.firstSlot = "1"), /do not add up/);
  await broken((f) => (f.buyers[0]!.fills[0]!.slotOffset = 25), /do not add up/);
  await broken((f) => (f.createdSlotSource = "keeper" as never), /names no source/);
  await broken((f) => (f.mint = "nope"), /not an address/);
  await broken(() => {}, /commitment is not the hash/, { commitment: new Uint8Array(32) });
  assert.deepEqual((await verifyEarlyFile("{nope")).problems, ["the file is not JSON"]);
  assert.deepEqual((await verifyEarlyFile(JSON.stringify({ version: 2 }))).problems, ["the file is not a version 1 window file"]);
  assert.equal((await verifyEarlyFile(JSON.stringify(JSON.parse(built.body), null, 1))).problems[0], "the file is not in canonical form");

  // against the chain: the same window read again
  const create = fakeTx(CREATED, [], {}, { signers: [key(), mint] });
  const node = () => fakeConnection({ accounts: new Map([[curve.toBase58(), curveAccount(CREATED)]]), history: new Map([[curve.toBase58(), txs], [mint.toBase58(), [create, ...txs]]]) });
  assert.deepEqual(await verifyEarlyFile(built.body, { connection: node().connection }), { ok: true, problems: [] });
  // a wallet left out of the file (a friend), with every total made to fit
  const without = buildEarlyFile({ programId, mint, createdSlot: CREATED, createdSlotSource: "curve", windowSlots: 20, ruleSlots: 10, exempt: [...exclude], buyers: buyers.filter((b) => b.wallet !== B) });
  assert.deepEqual(await verifyEarlyFile(without.body), { ok: true, problems: [] }, "the file alone cannot show it");
  assert.ok((await verifyEarlyFile(without.body, { connection: node().connection })).problems.some((p) => p === `${B} bought in the window and is not in the file`));
  // a wallet added that never bought, and an amount changed
  const stranger: EarlyBuyer = { wallet: D, firstSlot: CREATED + 1n, slotOffset: 1, firstSignature: "made-up", tokens: 9n, buys: 1, sameTxWallets: 0, fills: [{ slotOffset: 1, tokens: 9n }] };
  const padded = buildEarlyFile({ programId, mint, createdSlot: CREATED, createdSlotSource: "curve", windowSlots: 20, ruleSlots: 10, exempt: [...exclude], buyers: [...buyers.map((b) => (b.wallet === A ? { ...b, tokens: 120n, fills: [{ slotOffset: 0, tokens: 100n }, { slotOffset: 4, tokens: 20n }] } : b)), stranger] });
  const v = await verifyEarlyFile(padded.body, { connection: node().connection });
  assert.ok(v.problems.includes(`${D} is in the file and did not buy in the window`) && v.problems.includes(`${A}: the chain gives other amounts than the file`));
  // a wrong creation slot moves the whole window
  const shifted = buildEarlyFile({ programId, mint, createdSlot: CREATED - 1n, createdSlotSource: "curve", windowSlots: 20, ruleSlots: 10, exempt: [...exclude], buyers: [] });
  assert.ok((await verifyEarlyFile(shifted.body, { connection: node().connection })).problems.some((p) => /the chain says the coin was created in slot 5000, the file says 4999/.test(p)));
  // a file that names the create transaction as its source is checked against that source
  const fromTx = buildEarlyFile({ programId, mint, createdSlot: CREATED, createdSlotSource: "create-transaction", windowSlots: 20, ruleSlots: 10, exempt: [...exclude], buyers });
  assert.deepEqual(await verifyEarlyFile(fromTx.body, { connection: node().connection }), { ok: true, problems: [] });
  const noHistory = fakeConnection({ accounts: new Map([[curve.toBase58(), curveAccount(CREATED)]]), history: new Map([[curve.toBase58(), txs]]) });
  assert.ok((await verifyEarlyFile(fromTx.body, { connection: noHistory.connection })).problems.some((p) => /does not give a creation slot from the create transaction/.test(p)));
});

// ---- the holders figures -----------------------------------------------------------------------------
test("holderBreakdown: fixed rows give fixed figures, and what is not a holder never shows", () => {
  const devLock = devLockPda(programId, mint).toBase58();
  const launcher = key().toBase58();
  const team = key().toBase58();
  const late = key().toBase58();
  const dust = Array.from({ length: 9 }, () => key().toBase58());
  const acct = () => key().toBase58();
  const curveAta = acct();
  const exclusions = { owners: new Set([curve.toBase58(), pool.toBase58(), inbox, ...BURN_ADDRESSES]), tokenAccounts: new Set([curveAta, devLock]) };
  const rows = [
    { address: curveAta, owner: curve.toBase58(), amount: 600_000n },
    { address: acct(), owner: pool.toBase58(), amount: 50_000n },
    { address: acct(), owner: BURN_ADDRESSES[0]!, amount: 10_000n },
    { address: devLock, owner: vaultPda(programId, mint).toBase58(), amount: 80_000n },
    { address: acct(), owner: launcher, amount: 30_000n },
    { address: acct(), owner: team, amount: 5_000n },
    { address: acct(), owner: A, amount: 40_000n },
    { address: acct(), owner: A, amount: 2_000n }, // a second account of the same wallet
    { address: acct(), owner: B, amount: 25_000n },
    { address: acct(), owner: C, amount: 0n }, // sold everything
    { address: acct(), owner: D, amount: 7_000n },
    { address: acct(), owner: late, amount: 60_000n },
    ...dust.map((owner, i) => ({ address: acct(), owner, amount: BigInt(100 + i) })),
  ];
  const fill = (slotOffset: number, tokens: bigint) => ({ slotOffset, tokens });
  const early: EarlyBuyer[] = [
    { wallet: A, firstSlot: CREATED, slotOffset: 0, firstSignature: "bundle", tokens: 45_000n, buys: 2, sameTxWallets: 1, fills: [fill(0, 40_000n), fill(3, 5_000n)] },
    { wallet: B, firstSlot: CREATED, slotOffset: 0, firstSignature: "bundle", tokens: 25_000n, buys: 1, sameTxWallets: 1, fills: [fill(0, 25_000n)] },
    { wallet: C, firstSlot: CREATED, slotOffset: 0, firstSignature: "alone", tokens: 9_000n, buys: 1, sameTxWallets: 0, fills: [fill(0, 9_000n)] },
    { wallet: D, firstSlot: CREATED + 4n, slotOffset: 4, firstSignature: "s4", tokens: 8_000n, buys: 2, sameTxWallets: 0, fills: [fill(4, 6_000n), fill(30, 2_000n)] },
    { wallet: E, firstSlot: CREATED + 40n, slotOffset: 40, firstSignature: "s40", tokens: 1_000n, buys: 1, sameTxWallets: 0, fills: [fill(40, 1_000n)] },
    { wallet: inbox, firstSlot: CREATED, slotOffset: 0, firstSignature: "dev", tokens: 80_000n, buys: 1, sameTxWallets: 0, fills: [fill(0, 80_000n)] },
  ];
  const h = holderBreakdown(rows, { supply: 1_000_000n, slot: 777, exclude: exclusions, devLock, insiders: new Set([launcher, team]), early, ruleWindowSlots: 50 });
  assert.deepEqual([h.slot, h.supply, h.holders], [777, 1_000_000n, 6 + dust.length]);
  assert.equal(h.devLockTokens, 80_000n);
  assert.equal(h.insiderTokens, 35_000n);
  assert.equal(h.top10.length, 10);
  assert.deepEqual(h.top10.slice(0, 6).map((t) => [t.wallet, t.tokens]), [[late, 60_000n], [A, 42_000n], [launcher, 30_000n], [B, 25_000n], [D, 7_000n], [team, 5_000n]]);
  assert.equal(h.top10Tokens, 169_000n + 108n + 107n + 106n + 105n);
  const shown = new Set(h.top10.map((t) => t.wallet));
  for (const never of [curve.toBase58(), pool.toBase58(), inbox, BURN_ADDRESSES[0]!, vaultPda(programId, mint).toBase58()]) assert.ok(!shown.has(never));
  // the creation slot: three wallets, two of them in one transaction; what they got then and hold now
  assert.equal(LAUNCH_SLOT_SPAN, 1);
  assert.deepEqual(h.launchSlot, { wallets: 3, sameTx: 2, bought: 74_000n, held: 67_000n });
  // the slots after it, up to the display window: D only (E came in slot 41)
  assert.equal(SNIPER_DISPLAY_SLOTS, 10);
  assert.deepEqual(h.snipers, { wallets: 1, bought: 6_000n, held: 7_000n });
  // the coin's own window of 50 slots: A, B, C, D and E
  assert.deepEqual(h.rule, { wallets: 5, bought: 45_000n + 25_000n + 9_000n + 8_000n + 1_000n, held: 42_000n + 25_000n + 7_000n });

  // no rule on the coin: that figure is not measured, the others do not move
  const off = holderBreakdown(rows, { supply: 1_000_000n, slot: 777, exclude: exclusions, devLock, insiders: new Set(), early, ruleWindowSlots: 0 });
  assert.equal(off.rule, null);
  assert.deepEqual([off.launchSlot, off.snipers, off.insiderTokens], [h.launchSlot, h.snipers, 0n]);
  // nobody bought in one transaction with another wallet: 0, not 1
  assert.equal(holderBreakdown(rows, { supply: 1n, slot: 1, exclude: exclusions, devLock, insiders: new Set(), early: early.filter((b) => b.wallet === C), ruleWindowSlots: 0 }).launchSlot.sameTx, 0);
  // an empty coin
  assert.deepEqual(holderBreakdown([], { supply: 0n, slot: 1, exclude: exclusions, devLock, insiders: new Set(), early: [], ruleWindowSlots: 1 }), {
    slot: 1, supply: 0n, holders: 0, top10: [], top10Tokens: 0n, devLockTokens: 0n, insiderTokens: 0n,
    launchSlot: { wallets: 0, sameTx: 0, bought: 0n, held: 0n }, snipers: { wallets: 0, bought: 0n, held: 0n }, rule: { wallets: 0, bought: 0n, held: 0n },
  });
});

// ---- the fixture check (PLAN section 13) -------------------------------------------------------------
// Whether the local pump.fun fixture writes `created_at_slot` is not known from a unit test. Point this at a LOCAL
// validator that has a coin on it and it says what it found; with nothing to look at it reports that and skips.
test("fixture: a real local curve's created_at_slot against its create transaction", async (t) => {
  const url = process.env.EARLY_FIXTURE_RPC;
  const coin = process.env.EARLY_FIXTURE_MINT;
  if (!url || !coin) return t.skip("not run: set EARLY_FIXTURE_RPC (a local validator) and EARLY_FIXTURE_MINT to check a real curve");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") return t.skip(`not run: ${host} is not a local validator, and this test only ever reads a local one`);
  const connection = new Connection(url, "confirmed");
  const m = new PublicKey(coin);
  const fromTx = await createdSlotOf(connection, m, { source: "create-transaction" });
  assert.ok(fromTx, "the coin's create transaction was not found");
  const fromCurve = await createdSlotOf(connection, m, { source: "curve" });
  if (!fromCurve) return t.skip(`MEASURED: this fixture's curve carries no created_at_slot; the create transaction is in slot ${fromTx.slot} and that is the source in use`);
  t.diagnostic(`MEASURED: created_at_slot ${fromCurve.slot}, create transaction in slot ${fromTx.slot}`);
  assert.equal(fromCurve.slot, fromTx.slot, "the curve's field and the create transaction name different slots");
});
