// F3 (WP21): the `early` task. Its states, with a fake node and a fake
// database: a window that is still open, one that can be read, one whose read
// fails, one that is already published. The transactions below carry pump.fun's
// real event layout (the vendored IDL), so the SDK's own reader decides who
// bought. Nothing here signs or sends: the fake chain throws if it is asked to.
//
// The SQL runs against a real PostgreSQL when TEST_DATABASE_URL is set
// (bash scripts/with-test-db.sh ...), and is skipped otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import BN from "bn.js";
import { BorshCoder } from "@coral-xyz/anchor";
import { Keypair, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import { PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, SNIPER_DISPLAY_SLOTS, WSOL_MINT, bondingCurvePda, buildEarlyFile, earlyBuyersFromFile, earlyCoinsOf, earlyExemptOwners, inboxPda, toHex, vaultPda, verifyEarlyFile, type EarlyBuyer, type EarlyFile } from "@bop/sdk";
import type { TaskDeps } from "../src/keeper.js";
import { createLogger } from "../src/log.js";
import { DryRepo, PgRepo, type PoolLike } from "../src/repo.js";
import { holdersRepoOf, type EarlyCandidate, type HoldersRepo } from "../src/repo-holders.js";
import { early, earlyCoinState, earlyLimits, earlyReadSlots } from "../src/tasks/early.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const k = () => Keypair.generate().publicKey;
const PROGRAM = k();
const CREATED = 5_000n;

// ---- pump.fun's buy event, as a node reports it inside a transaction ---------------------------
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
const pumpIdl = JSON.parse(fs.readFileSync(path.resolve(here, "../../../packages/sdk/idl/pump/pump.json"), "utf8"));
const tradeCoder = new BorshCoder({ address: pumpIdl.address, metadata: { name: pumpIdl.metadata.name, version: "0.0.0", spec: "0.1.0" }, instructions: [], accounts: [], events: [], types: pumpIdl.types.filter((t: { name: string }) => ["TradeEvent", "Shareholder"].includes(t.name)) } as never);
function tradeEvent(mint: PublicKey, user: string, tokens: bigint, isBuy: boolean) {
  const type = pumpIdl.types.find((t: { name: string }) => t.name === "TradeEvent");
  const values: Record<string, unknown> = { mint, user: new PublicKey(user), is_buy: isBuy, token_amount: new BN(tokens.toString()), quote_amount: new BN(1) };
  const filled: Record<string, unknown> = {};
  for (const f of type.type.fields as { name: string; type: unknown }[]) {
    if (f.name in values) filled[f.name] = values[f.name];
    else if (f.type === "bool") filled[f.name] = false;
    else if (f.type === "pubkey") filled[f.name] = PublicKey.default;
    else if (f.type === "string") filled[f.name] = "";
    else if (typeof f.type === "object" && f.type !== null && "vec" in (f.type as object)) filled[f.name] = [];
    else filled[f.name] = new BN(0);
  }
  const body = Buffer.from((tradeCoder.types as unknown as { encode(n: string, v: unknown): Buffer }).encode("TradeEvent", filled));
  const discriminator = Buffer.from((pumpIdl.events.find((e: { name: string }) => e.name === "TradeEvent") as { discriminator: number[] }).discriminator);
  return { programIdIndex: 0, data: base58(Buffer.concat([Buffer.from(EVENT_IX_TAG), discriminator, body])) };
}
interface Fake {
  signature: string;
  tx: VersionedTransactionResponse;
}
let counter = 0;
/** One transaction on the coin's curve: a buy of `tokens` by `user` whose coins land with `receiver` (the buyer unless said). */
function buyTx(mint: PublicKey, slot: bigint, user: string, tokens: bigint, o: { receiver?: string; failed?: boolean } = {}): Fake {
  const signature = `sig${String(++counter).padStart(5, "0")}`;
  const owner = o.receiver ?? user;
  const rows = (amount: bigint) => [{ accountIndex: 0, mint: mint.toBase58(), owner, uiTokenAmount: { amount: amount.toString(), decimals: 6, uiAmount: null } }];
  const tx = {
    slot: Number(slot),
    blockTime: 1_764_000_000,
    meta: { err: o.failed ? { InstructionError: [0, "Custom"] } : null, innerInstructions: [{ index: 0, instructions: [tradeEvent(mint, user, tokens, true)] }], loadedAddresses: undefined, preTokenBalances: rows(0n), postTokenBalances: rows(tokens), logMessages: [] },
    transaction: { message: { getAccountKeys: () => ({ get: (i: number) => [PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID][i] }), staticAccountKeys: [k(), PUMP_PROGRAM_ID], header: { numRequiredSignatures: 1 } } },
  } as unknown as VersionedTransactionResponse;
  return { signature, tx };
}

// ---- the node and the database ---------------------------------------------------------------
function fakeNode(o: { finalized: bigint; history?: Map<string, Fake[]>; drop?: Set<string> }) {
  const calls = { slot: [] as unknown[], signatures: [] as { address: string; commitment: unknown }[], transactions: [] as { signature: string; commitment: unknown }[] };
  const all = new Map<string, Fake>();
  const byAddress = new Map<string, Fake[]>();
  for (const [address, list] of o.history ?? []) {
    byAddress.set(address, [...list].sort((x, y) => y.tx.slot - x.tx.slot));
    for (const f of list) all.set(f.signature, f);
  }
  const state = { finalized: o.finalized, drop: o.drop ?? new Set<string>() };
  const connection = {
    getSlot: async (commitment: unknown) => (calls.slot.push(commitment), Number(state.finalized)),
    getAccountInfo: async () => null,
    getSignaturesForAddress: async (address: PublicKey, opts?: { limit?: number; before?: string }, commitment?: unknown) => {
      calls.signatures.push({ address: address.toBase58(), commitment });
      const list = byAddress.get(address.toBase58()) ?? [];
      const from = opts?.before ? list.findIndex((f) => f.signature === opts.before) + 1 : 0;
      return list.slice(from, from + (opts?.limit ?? 1000)).map((f) => ({ signature: f.signature, slot: f.tx.slot, err: f.tx.meta!.err, memo: null, blockTime: null }));
    },
    getTransaction: async (signature: string, opts?: { commitment?: unknown }) => {
      calls.transactions.push({ signature, commitment: opts?.commitment });
      return state.drop.has(signature) ? null : (all.get(signature)?.tx ?? null);
    },
  };
  return { connection, calls, state };
}
class MemHolders implements HoldersRepo {
  writable = true;
  candidates: EarlyCandidate[] = [];
  saved = new Map<string, { buyers: EarlyBuyer[]; commitment: string; body: string }>();
  /** A window another keeper wrote in the meantime. */
  taken = new Set<string>();
  earlyCandidates = async (limit: number) => this.candidates.filter((c) => !this.saved.has(c.mint) && !this.taken.has(c.mint)).slice(0, limit);
  saveEarlyWindow = async (mint: string, buyers: readonly EarlyBuyer[], file: { commitment: string; body: string }) => {
    if (this.saved.has(mint) || this.taken.has(mint)) return false;
    this.saved.set(mint, { buyers: [...buyers], ...file });
    return true;
  };
  earlyState = async () => null;
  tradeCursors = async () => [];
  countedBuys = async () => new Map();
  holderStates = async () => [];
  saveHolderStats = async () => {};
}
function world(o: { finalized: bigint; coins: { mint: PublicKey; ruleSlots?: number; created?: bigint; source?: EarlyCandidate["createdSlotSource"]; txs?: Fake[]; known?: boolean }[]; drop?: Set<string> }) {
  const db = new MemHolders();
  const history = new Map<string, Fake[]>();
  const coins: TaskDeps["coins"] extends () => readonly (infer C)[] ? C[] : never = [];
  for (const c of o.coins) {
    db.candidates.push({ mint: c.mint.toBase58(), createdSlot: c.created ?? CREATED, createdSlotSource: c.source ?? "curve", sniperWindowSlots: c.ruleSlots ?? 0 });
    history.set(bondingCurvePda(c.mint).toBase58(), c.txs ?? []);
    if (c.known !== false) coins.push({ mint: c.mint, vault: { mint: c.mint, quote: { mint: WSOL_MINT }, sniperWindowSlots: c.ruleSlots ?? 0 } as never, market: null });
  }
  const node = fakeNode({ finalized: o.finalized, history, drop: o.drop });
  const lines: Record<string, unknown>[] = [];
  const runs: Record<string, unknown>[] = [];
  const refuse = () => {
    throw new Error("the early task sends nothing");
  };
  const repo = { holdersRepo: db, writable: true, recordRun: async (r: Record<string, unknown>) => void runs.push(r) };
  const deps: TaskDeps = {
    cfg: { programId: PROGRAM } as never,
    chain: { connection: node.connection, send: refuse, simulate: refuse } as never,
    repo: repo as never,
    log: createLogger("debug", {}, (l) => lines.push(JSON.parse(l))),
    coins: () => coins,
    stopping: () => false,
  };
  return { db, node, deps, lines, runs, repo };
}
const limits = { maxCoinsPerTick: 5, maxSignatures: 20_000 };

test("how many slots a read covers, and when a window counts as settled", () => {
  assert.equal(earlyReadSlots(0), SNIPER_DISPLAY_SLOTS, "a coin with no rule is read over the fixed window the holders figures show");
  assert.equal(earlyReadSlots(5), SNIPER_DISPLAY_SLOTS);
  assert.equal(earlyReadSlots(50), 50);
  assert.equal(earlyReadSlots(150), 150);
  // created in 5000, ten slots: 5000..5009. Settled once slot 5009 is finalized.
  assert.equal(earlyCoinState(5_000n, 10, 5_008n), "window_open");
  assert.equal(earlyCoinState(5_000n, 10, 5_009n), "ready");
  assert.equal(earlyCoinState(5_000n, 10, 9_999n), "ready");
  assert.deepEqual(earlyLimits({}), { maxCoinsPerTick: 5, maxSignatures: 20_000 });
  assert.deepEqual(earlyLimits({ EARLY_MAX_COINS_PER_TICK: "2", EARLY_MAX_SIGNATURES: "5000" }), { maxCoinsPerTick: 2, maxSignatures: 5_000 });
  assert.throws(() => earlyLimits({ EARLY_MAX_COINS_PER_TICK: "0" }), /EARLY_MAX_COINS_PER_TICK/);
  assert.throws(() => earlyLimits({ EARLY_MAX_SIGNATURES: "many" }), /EARLY_MAX_SIGNATURES/);
});

test("window open: nothing is read and nothing is written until the window's last slot is finalized", async () => {
  const mint = k();
  const [A] = [k().toBase58()];
  const w = world({ finalized: CREATED + 8n, coins: [{ mint, txs: [buyTx(mint, CREATED, A, 100n)] }] });
  await early(w.deps, { limits });
  assert.deepEqual(w.node.calls.slot, ["finalized"], "the one question asked: how far the chain is final");
  assert.equal(w.node.calls.signatures.length, 0);
  assert.equal(w.db.saved.size, 0);
  // one slot later the window has settled
  w.node.state.finalized = CREATED + 9n;
  await early(w.deps, { limits });
  assert.equal(w.db.saved.size, 1);
});

test("settled: the window is read once at finalized, the buyers and the file are stored, and the file verifies", async () => {
  const mint = k();
  const [A, B, C, D, E] = Array.from({ length: 5 }, () => k().toBase58()) as [string, string, string, string, string];
  const inbox = inboxPda(PROGRAM, mint).toBase58();
  const txs = [
    buyTx(mint, CREATED, A, 100n), // the creation slot
    buyTx(mint, CREATED, inbox, 900n), // the vault's own locked dev buy: never listed
    buyTx(mint, CREATED + 3n, A, 40n),
    buyTx(mint, CREATED + 9n, B, 200n), // the last slot of the ten
    buyTx(mint, CREATED + 10n, C, 300n), // one slot too late
    buyTx(mint, CREATED + 2n, D, 50n, { failed: true }),
    buyTx(mint, CREATED + 4n, D, 70n, { receiver: E }), // D paid, the coins landed with E
  ];
  const w = world({ finalized: CREATED + 500n, coins: [{ mint, txs }] });
  await early(w.deps, { limits });
  const saved = w.db.saved.get(mint.toBase58())!;
  assert.ok(saved, "the window was written");
  assert.deepEqual(saved.buyers.map((b) => [b.wallet, b.slotOffset, b.tokens, b.buys]).sort(), [[A, 0, 140n, 2], [B, 9, 200n, 1], [E, 4, 70n, 1]].sort());
  // every read was at finalized: a window is read once, from blocks that cannot change
  assert.ok(w.node.calls.signatures.length > 0 && w.node.calls.signatures.every((c) => c.commitment === "finalized"));
  assert.ok(w.node.calls.transactions.every((c) => c.commitment === "finalized"));
  // the file: this coin has no rule, so it covers the fixed ten slots and names no rule window
  const file = JSON.parse(saved.body) as EarlyFile;
  assert.deepEqual([file.version, file.programId, file.mint, file.vault, file.createdSlot, file.createdSlotSource, file.windowSlots, file.lastSlot, file.ruleSlots, file.ruleLastSlot, file.boughtTokens, file.ruleBoughtTokens], [1, PROGRAM.toBase58(), mint.toBase58(), vaultPda(PROGRAM, mint).toBase58(), "5000", "curve", 10, "5009", 0, null, "410", "0"]);
  assert.deepEqual(file.exempt, earlyExemptOwners(PROGRAM, mint, WSOL_MINT));
  // the stored text is the canonical text, and the commitment is its hash: what /early/<mint>.json serves hashes to it
  const rebuilt = buildEarlyFile({ programId: PROGRAM, mint, createdSlot: CREATED, createdSlotSource: "curve", windowSlots: 10, ruleSlots: 0, exempt: file.exempt, buyers: earlyBuyersFromFile(file) });
  assert.equal(saved.body, rebuilt.body);
  assert.equal(saved.commitment, toHex(rebuilt.commitment));
  assert.deepEqual(await verifyEarlyFile(saved.body, { commitment: saved.commitment }), { ok: true, problems: [] });
  // and against the chain itself, wallet by wallet
  assert.deepEqual(await verifyEarlyFile(saved.body, { commitment: saved.commitment, connection: { ...w.node.connection, getAccountInfo: async () => null } as never }).then((r) => r.problems.filter((p) => !/creation slot/.test(p))), []);
  assert.deepEqual(w.lines.filter((l) => l.msg === "early window read").map((l) => [l.mint, l.buyers, l.windowSlots, l.ruleSlots]), [[mint.toBase58(), 3, 10, 0]]);
  // read once: the next tick finds nothing to do and asks the node nothing
  const before = { ...w.node.calls, slot: [...w.node.calls.slot], signatures: w.node.calls.signatures.length };
  await early(w.deps, { limits });
  assert.equal(w.node.calls.signatures.length, before.signatures);
  assert.equal(w.node.calls.slot.length, before.slot.length);
});

test("a coin with the rule: the read covers its own window, and the file says which coins never count", async () => {
  const mint = k();
  const [A, B, C] = [k().toBase58(), k().toBase58(), k().toBase58()];
  const txs = [buyTx(mint, CREATED, A, 100n), buyTx(mint, CREATED + 49n, B, 200n), buyTx(mint, CREATED + 50n, C, 300n), buyTx(mint, CREATED + 60n, A, 5n)];
  // the vault says 50; the coin row (not refreshed yet) still says 0: the vault's own field decides
  const w = world({ finalized: CREATED + 48n, coins: [{ mint, ruleSlots: 50, source: "create-transaction", txs }] });
  w.db.candidates[0]!.sniperWindowSlots = 0;
  await early(w.deps, { limits });
  assert.equal(w.db.saved.size, 0, "ten slots are final, the coin's fifty are not: not read yet");
  w.node.state.finalized = CREATED + 49n;
  await early(w.deps, { limits });
  const file = JSON.parse(w.db.saved.get(mint.toBase58())!.body) as EarlyFile;
  assert.deepEqual([file.windowSlots, file.ruleSlots, file.lastSlot, file.ruleLastSlot, file.createdSlotSource, file.ruleBoughtTokens], [50, 50, "5049", "5049", "create-transaction", "300"]);
  assert.deepEqual(file.buyers.map((b) => b.wallet).sort(), [A, B].sort());
  assert.equal(earlyCoinsOf(file, A), 100n, "what a holder is told: these coins of yours do not count here");
  assert.equal(earlyCoinsOf(file, C), 0n);
});

test("capped per tick, a coin discover has not handed over is left alone, and nothing is ever sent", async () => {
  const mints = [k(), k(), k(), k()];
  const w = world({ finalized: CREATED + 500n, coins: mints.map((mint, i) => ({ mint, known: i !== 0, txs: [buyTx(mint, CREATED, k().toBase58(), 1n)] })) });
  await early(w.deps, { limits: { ...limits, maxCoinsPerTick: 2 } });
  assert.deepEqual([...w.db.saved.keys()], [mints[1]!.toBase58(), mints[2]!.toBase58()], "two this tick, in the order the database gave them");
  await early(w.deps, { limits: { ...limits, maxCoinsPerTick: 2 } });
  assert.deepEqual([...w.db.saved.keys()], [mints[1]!.toBase58(), mints[2]!.toBase58(), mints[3]!.toBase58()]);
  assert.equal(w.db.saved.has(mints[0]!.toBase58()), false, "its window length is the vault's to say, and the keeper has no vault for it yet");
  // an empty window is a window too: a coin nobody bought early gets a file with no buyers
  const lonely = k();
  const w2 = world({ finalized: CREATED + 500n, coins: [{ mint: lonely, txs: [] }] });
  await early(w2.deps, { limits });
  assert.deepEqual((JSON.parse(w2.db.saved.get(lonely.toBase58())!.body) as EarlyFile).buyers, []);
});

test("a window that cannot be read is never guessed: nothing is written, it is said once, and it is tried again later with a growing pause", async () => {
  const mint = k();
  const tx = buyTx(mint, CREATED, k().toBase58(), 100n);
  const w = world({ finalized: CREATED + 500n, coins: [{ mint, txs: [tx] }], drop: new Set([tx.signature]) });
  let now = 1_000_000;
  const opts = { limits, nowMs: () => now };
  await early(w.deps, opts);
  assert.equal(w.db.saved.size, 0);
  const warned = () => w.lines.filter((l) => l.level === "warn");
  assert.equal(warned().length, 1);
  assert.match(String(warned()[0]!.error), /no longer serves transaction/);
  assert.deepEqual([warned()[0]!.failures, warned()[0]!.retryInSecs], [1, 300]);
  assert.deepEqual(w.runs.map((r) => [r.task, r.mint, r.status]), [["early", mint.toBase58(), "error"]]);
  // inside the pause the coin is not read again
  const asked = w.node.calls.signatures.length;
  now += 299_000;
  await early(w.deps, opts);
  assert.equal(w.node.calls.signatures.length, asked);
  // after it, it is; a second failure doubles the pause
  now += 2_000;
  await early(w.deps, opts);
  assert.deepEqual([warned().length, warned()[1]!.failures, warned()[1]!.retryInSecs], [2, 2, 600]);
  // the node serves it again: read, written, and the pause is forgotten
  w.node.state.drop.clear();
  now += 601_000;
  await early(w.deps, opts);
  assert.equal(w.db.saved.size, 1);
  assert.equal(warned().length, 2);
});

test("DRY_RUN, no database, and a window another keeper wrote first: no write, and no read where nothing could be written", async () => {
  const mint = k();
  const txs = [buyTx(mint, CREATED, k().toBase58(), 100n)];
  // DRY_RUN
  const dry = world({ finalized: CREATED + 500n, coins: [{ mint, txs }] });
  dry.db.writable = false;
  await early(dry.deps, { limits });
  assert.deepEqual([dry.db.saved.size, dry.node.calls.slot.length, dry.node.calls.signatures.length], [0, 0, 0]);
  // a repo with no database behind it (the keeper's own tests use one)
  const none = world({ finalized: CREATED + 500n, coins: [{ mint, txs }] });
  await early({ ...none.deps, repo: {} as never }, { limits });
  assert.equal(none.node.calls.slot.length, 0);
  // another keeper on the same database got there first: its file stands, and this one does not say it read the window
  const raced = world({ finalized: CREATED + 500n, coins: [{ mint, txs }] });
  raced.db.saveEarlyWindow = async () => false;
  await early(raced.deps, { limits });
  assert.equal(raced.lines.filter((l) => l.msg === "early window read").length, 0);
  assert.equal(raced.lines.filter((l) => l.level === "warn" || l.level === "error").length, 0);
});

// ============================================================================================
// the SQL, against a real PostgreSQL (when TEST_DATABASE_URL is set)
// ============================================================================================
const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : "TEST_DATABASE_URL not set (run under scripts/with-test-db.sh)";
const dbDir = path.resolve(here, "../../../packages/db");
async function withDb(fn: (db: pg.Pool) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `keeper_early_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: u.toString(), max: 3 });
  try {
    await pool.query(fs.readFileSync(path.join(dbDir, "schema.sql"), "utf8"));
    for (const f of fs.readdirSync(path.join(dbDir, "migrations")).filter((x) => x.endsWith(".sql")).sort()) await pool.query(fs.readFileSync(path.join(dbDir, "migrations", f), "utf8"));
    await fn(pool);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
}
async function insertCoin(db: pg.Pool, o: { createdSlot?: number; source?: "curve" | "create_tx"; ruleSlots?: number } = {}): Promise<string> {
  const mint = k().toBase58();
  await db.query(
    `INSERT INTO coins (mint, vault, inbox, launcher, creator_wallet, platform_fee_bps, buyback_bps, holders_bps, creator_bps, buyback_max_spend_lamports, buyback_min_interval_secs, buyback_max_slippage_bps, created_at, created_slot, created_slot_source, sniper_window_slots)
     VALUES ($1, $2, $3, 'L', 'C', 100, 5000, 3000, 2000, 1, 60, 500, now(), $4, $5, $6)`,
    [mint, k().toBase58(), k().toBase58(), o.createdSlot ?? null, o.createdSlot ? (o.source ?? "curve") : null, o.ruleSlots ?? 0],
  );
  return mint;
}

test("SQL: a window is written once, in one transaction, and the coin leaves the queue", { skip }, async () => {
  await withDb(async (db) => {
    const pgRepo = new PgRepo(db as unknown as PoolLike);
    const repo = holdersRepoOf(pgRepo)!;
    const noSlot = await insertCoin(db);
    const older = await insertCoin(db, { createdSlot: 4_000, source: "create_tx", ruleSlots: 50 });
    const newer = await insertCoin(db, { createdSlot: 5_000 });
    // the queue: coins with a creation slot and no window, newest coin first, in the SDK's spelling of the source
    assert.deepEqual(await repo.earlyCandidates(10), [
      { mint: newer, createdSlot: 5_000n, createdSlotSource: "curve", sniperWindowSlots: 0 },
      { mint: older, createdSlot: 4_000n, createdSlotSource: "create-transaction", sniperWindowSlots: 50 },
    ]);
    assert.equal((await repo.earlyCandidates(1)).length, 1);
    assert.deepEqual(await repo.earlyState(noSlot), { createdSlot: null, createdSlotSource: null, collected: false });
    assert.deepEqual(await repo.earlyState(older), { createdSlot: 4_000n, createdSlotSource: "create-transaction", collected: false });
    assert.equal(await repo.earlyState(k().toBase58()), null);

    const [A, B] = [k().toBase58(), k().toBase58()];
    const buyers: EarlyBuyer[] = [
      { wallet: A, firstSlot: 4_000n, slotOffset: 0, firstSignature: "s1", tokens: 18_446_744_073_709_551_000n, buys: 2, sameTxWallets: 1, fills: [{ slotOffset: 0, tokens: 18_446_744_073_709_551_000n }] },
      { wallet: B, firstSlot: 4_007n, slotOffset: 7, firstSignature: "s2", tokens: 5n, buys: 1, sameTxWallets: 0, fills: [{ slotOffset: 7, tokens: 5n }] },
    ];
    const built = buildEarlyFile({ programId: PROGRAM, mint: new PublicKey(older), createdSlot: 4_000n, createdSlotSource: "create-transaction", windowSlots: 50, ruleSlots: 50, exempt: [], buyers });
    const file = { commitment: toHex(built.commitment), body: built.body };
    assert.equal(await repo.saveEarlyWindow(older, buyers, file), true);
    const rows = (await db.query("SELECT wallet, first_slot::text, slot_offset, first_signature, tokens::text, buys, same_tx_wallets FROM early_buyers WHERE mint = $1 ORDER BY slot_offset", [older])).rows;
    assert.deepEqual(rows, [
      { wallet: A, first_slot: "4000", slot_offset: 0, first_signature: "s1", tokens: "18446744073709551000", buys: 2, same_tx_wallets: 1 },
      { wallet: B, first_slot: "4007", slot_offset: 7, first_signature: "s2", tokens: "5", buys: 1, same_tx_wallets: 0 },
    ]);
    // the keeper's own reader (what /early/<mint>.json serves) gives back the exact bytes
    assert.deepEqual(await pgRepo.getEarlyFile(older), file);
    assert.deepEqual(await repo.earlyState(older), { createdSlot: 4_000n, createdSlotSource: "create-transaction", collected: true });
    assert.deepEqual((await repo.earlyCandidates(10)).map((c) => c.mint), [newer]);
    // a second write changes nothing: a published file's bytes never change
    assert.equal(await repo.saveEarlyWindow(older, [], { commitment: "ff".repeat(32), body: "{}" }), false);
    assert.deepEqual(await pgRepo.getEarlyFile(older), file);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM early_buyers WHERE mint = $1", [older])).rows[0].n, 2);
    // a window nobody bought in: no rows, a file, and the timestamp
    assert.equal(await repo.saveEarlyWindow(newer, [], { commitment: "aa".repeat(32), body: '{"buyers":[]}' }), true);
    assert.deepEqual(await repo.earlyCandidates(10), []);
    // a failed write leaves nothing behind (the second row breaks the primary key)
    const third = await insertCoin(db, { createdSlot: 6_000 });
    await assert.rejects(repo.saveEarlyWindow(third, [buyers[0]!, buyers[0]!], file));
    assert.deepEqual([(await db.query("SELECT count(*)::int AS n FROM early_buyers WHERE mint = $1", [third])).rows[0].n, await pgRepo.getEarlyFile(third), (await repo.earlyState(third))!.collected], [0, null, false]);
    // DRY_RUN reads the queue and writes nothing
    const dry = holdersRepoOf(new DryRepo(pgRepo))!;
    assert.deepEqual((await dry.earlyCandidates(10)).map((c) => c.mint), [third]);
    assert.equal(await dry.saveEarlyWindow(third, [], file), false);
    assert.equal(await pgRepo.getEarlyFile(third), null);
  });
});
