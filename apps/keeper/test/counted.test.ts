// F3 (WP21): the counted buys of a round and the gate a round waits at.
//
// Two layers, as in keeper-v3.test.ts:
//  1. Always run, no chain and no database: the gate against a fake node, the
//     query's bounds against a fake pool, and `earlyRound` end to end with
//     in-memory fakes.
//  2. Run when TEST_DATABASE_URL is set (bash scripts/with-test-db.sh ...):
//     the real SQL against a real PostgreSQL with every migration applied.
//     Skipped otherwise, and the skip says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Keypair, PublicKey } from "@solana/web3.js";
import { WSOL_MINT, bondingCurvePda, canonicalPoolPda, computeEarlyWeights, computeLoyaltyWeights, type CountedBuys } from "@bop/sdk";
import type { TaskDeps } from "../src/keeper.js";
import { createLogger } from "../src/log.js";
import { DryRepo, PgRepo, type PoolLike, type Queryable } from "../src/repo.js";
import { DryHoldersRepo, PgHoldersRepo, holdersRepoOf, type EarlyState, type HoldersRepo, type TradeCursor } from "../src/repo-holders.js";
import { GATE_PAGE, countedBuysForRound, cursorCovers, tradesGate } from "../src/tasks/counted.js";
import { EARLY_WAIT, earlyRound } from "../src/tasks/early.js";

const k = () => Keypair.generate().publicKey;
const PROGRAM = k();
const quiet = createLogger("error", {}, () => {});

// ---- a node, as far as the gate asks ---------------------------------------------------------
interface Sig {
  signature: string;
  slot: number;
  err: unknown;
}
function fakeNode(history: Map<string, Sig[]>, o: { fail?: boolean; nodeSlot?: number } = {}) {
  const calls: { address: string; until: string | undefined; limit: number | undefined; minContextSlot: number | undefined; commitment: unknown }[] = [];
  const connection = {
    getSignaturesForAddress: async (address: PublicKey, opts?: { until?: string; limit?: number; minContextSlot?: number }, commitment?: unknown) => {
      calls.push({ address: address.toBase58(), until: opts?.until, limit: opts?.limit, minContextSlot: opts?.minContextSlot, commitment });
      if (o.fail) throw new Error("503 from the node");
      if (o.nodeSlot !== undefined && opts?.minContextSlot !== undefined && o.nodeSlot < opts.minContextSlot) throw new Error("Minimum context slot has not been reached");
      // newest first, stopping before `until`
      const list = [...(history.get(address.toBase58()) ?? [])].sort((a, b) => b.slot - a.slot);
      const stop = opts?.until ? list.findIndex((s) => s.signature === opts.until) : -1;
      return (stop >= 0 ? list.slice(0, stop) : list).slice(0, opts?.limit ?? 1000);
    },
  };
  return { connection: connection as never, calls };
}
const sig = (signature: string, slot: number, err: unknown = null): Sig => ({ signature, slot, err });
const cur = (venue: "curve" | "pool", lastSignature: string | null, lastSlot: bigint | null): TradeCursor => ({ venue, lastSignature, lastSlot });

test("cursorCovers: a cursor covers a slot only when it exists and is at or past it", () => {
  assert.equal(cursorCovers(undefined, 5n), false);
  assert.equal(cursorCovers({ lastSlot: null }, 5n), false);
  assert.equal(cursorCovers({ lastSlot: 4n }, 5n), false);
  assert.equal(cursorCovers({ lastSlot: 5n }, 5n), true);
  assert.equal(cursorCovers({ lastSlot: 6n }, 5n), true);
});

test("the gate: both cursors at or past the sample slot pass without asking the node", async () => {
  const mint = k();
  const node = fakeNode(new Map());
  const g = await tradesGate(node.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c9", 900n), cur("pool", "p7", 700n)], sampleSlot: 700n });
  assert.deepEqual(g, { caughtUp: true, throughSlot: 700n });
  assert.equal(node.calls.length, 0);
  const g2 = await tradesGate(node.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c9", 900n), cur("pool", "p8", 800n)], sampleSlot: 700n });
  assert.deepEqual(g2, { caughtUp: true, throughSlot: 800n }, "known to hold as far as the venue that is least far along");
});

test("the gate: a cursor behind the sample slot with an un-indexed trade at or before it makes the round wait", async () => {
  const mint = k();
  const curve = bondingCurvePda(mint).toBase58();
  // the index stopped at c1 (slot 100); c2 landed at slot 150; the sample was read at slot 200
  const node = fakeNode(new Map([[curve, [sig("c1", 100), sig("c2", 150)]]]));
  const g = await tradesGate(node.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c1", 100n)], sampleSlot: 200n });
  assert.equal(g.caughtUp, false);
  assert.equal(g.caughtUp === false && g.venue, "curve");
  assert.match(g.caughtUp === false ? g.reason : "", /has not caught up with the round's newest sample/);
  // what the node was asked: that venue, newer than the cursor, at `confirmed`, and not from a node behind the sample
  assert.deepEqual(node.calls, [{ address: curve, until: "c1", limit: GATE_PAGE, minContextSlot: 200, commitment: "confirmed" }]);
  // exactly at the sample slot is still "at or before"
  const edge = fakeNode(new Map([[curve, [sig("c1", 100), sig("c2", 200)]]]));
  assert.equal((await tradesGate(edge.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c1", 100n)], sampleSlot: 200n })).caughtUp, false);
});

test("the gate: a quiet coin passes although its cursor is old, and so does one whose only new transactions are after the sample or failed", async () => {
  const mint = k();
  const curve = bondingCurvePda(mint).toBase58();
  const pool = canonicalPoolPda(mint, WSOL_MINT).toBase58();
  // nothing since the cursor
  const quietCoin = fakeNode(new Map([[curve, [sig("c1", 100)]]]));
  assert.deepEqual(await tradesGate(quietCoin.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c1", 100n)], sampleSlot: 5_000n }), { caughtUp: true, throughSlot: 5_000n });
  assert.deepEqual(quietCoin.calls.map((c) => c.address), [curve, pool], "the pool is asked too, whether or not the keeper has seen one");
  // a trade after the sample slot does not belong to this round
  const later = fakeNode(new Map([[curve, [sig("c1", 100), sig("c2", 5_001)]]]));
  assert.equal((await tradesGate(later.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c1", 100n)], sampleSlot: 5_000n })).caughtUp, true);
  // a failed transaction moved no coins
  const failed = fakeNode(new Map([[curve, [sig("c1", 100), sig("c2", 150, { InstructionError: [0, "Custom"] })]]]));
  assert.equal((await tradesGate(failed.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c1", 100n)], sampleSlot: 5_000n })).caughtUp, true);
});

test("the gate: no cursor at all, an un-indexed pool, a full page and a node that cannot answer all make the round wait", async () => {
  const mint = k();
  const curve = bondingCurvePda(mint).toBase58();
  const pool = canonicalPoolPda(mint, WSOL_MINT).toBase58();
  // the trades task never ran: the create itself is un-indexed
  const fresh = fakeNode(new Map([[curve, [sig("create", 90)]]]));
  const g1 = await tradesGate(fresh.connection, { mint, quoteMint: WSOL_MINT, cursors: [], sampleSlot: 200n });
  assert.equal(g1.caughtUp, false);
  assert.equal(fresh.calls[0]!.until, undefined);
  // the coin graduated and the pool's trades are not indexed yet (no pool cursor), the curve is fine
  const grad = fakeNode(new Map([[curve, [sig("c1", 100)]], [pool, [sig("p1", 150)]]]));
  const g2 = await tradesGate(grad.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c1", 300n)], sampleSlot: 200n });
  assert.equal(g2.caughtUp === false && g2.venue, "pool");
  // the pool of another quote is another address: a USDC coin is asked about its own pool
  const usdc = k();
  const other = fakeNode(new Map());
  await tradesGate(other.connection, { mint, quoteMint: usdc, cursors: [cur("curve", "c1", 300n)], sampleSlot: 200n });
  assert.deepEqual(other.calls.map((c) => c.address), [canonicalPoolPda(mint, usdc).toBase58()]);
  // a thousand un-indexed transactions, all after the sample: the older ones are out of sight, so it is not a pass
  const many = fakeNode(new Map([[curve, Array.from({ length: GATE_PAGE + 5 }, (_x, i) => sig(`n${i}`, 10_000 + i))]]));
  const g3 = await tradesGate(many.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "gone", 100n)], sampleSlot: 200n });
  assert.equal(g3.caughtUp, false);
  assert.match(g3.caughtUp === false ? g3.reason : "", /far behind/);
  // the node errors, or has not reached the sample slot itself
  for (const node of [fakeNode(new Map(), { fail: true }), fakeNode(new Map(), { nodeSlot: 150 })]) {
    const g = await tradesGate(node.connection, { mint, quoteMint: WSOL_MINT, cursors: [cur("curve", "c1", 100n)], sampleSlot: 200n });
    assert.equal(g.caughtUp, false);
    assert.doesNotMatch(g.caughtUp === false ? g.reason : "", /503|Minimum/, "a fixed sentence, so it is logged once");
  }
});

test("counted buys for a round: after the coin's own window, up to the round's last slot, for the round's wallets", async () => {
  const asked: unknown[][] = [];
  const repo = { countedBuys: async (...a: unknown[]) => (asked.push(a), new Map<string, CountedBuys>([["w", { bought: 5n, sold: 1n }]])) } as unknown as Pick<HoldersRepo, "countedBuys">;
  // created in slot 1000, window of 5 slots: slots 1000..1004 are the window, counting starts at 1005
  const got = await countedBuysForRound(repo, { mint: "m", createdSlot: 1_000n, windowSlots: 5, lastSlot: 2_000n, wallets: ["w", "x"] });
  assert.deepEqual(asked, [["m", 1_004n, 2_000n, ["w", "x"]]]);
  assert.deepEqual(got.get("w"), { bought: 5n, sold: 1n });
  // a round whose balances were read inside the window has no counted buys, and no query is made for it
  assert.equal((await countedBuysForRound(repo, { mint: "m", createdSlot: 1_000n, windowSlots: 5, lastSlot: 1_004n, wallets: ["w"] })).size, 0);
  assert.equal((await countedBuysForRound(repo, { mint: "m", createdSlot: 1_000n, windowSlots: 5, lastSlot: 2_000n, wallets: [] })).size, 0);
  assert.equal(asked.length, 1);
});

test("the counted buys query: its bounds and filters, and nothing asked for an empty range", async () => {
  const seen: { text: string; params: unknown[] }[] = [];
  const query = async (text: string, params: unknown[] = []) => (seen.push({ text, params }), { rows: [{ trader: "A", bought: "18446744073709551615", sold: "0" }, { trader: "B", bought: "0", sold: "7" }], rowCount: 2 });
  const pool: PoolLike = { query, connect: async () => ({ query, release: () => {} }) as Queryable & { release(): void }, end: async () => {} };
  const repo = new PgHoldersRepo(pool);
  const got = await repo.countedBuys("MINT", 1_004n, 2_000n, ["A", "B"]);
  assert.deepEqual([...got], [["A", { bought: 18446744073709551615n, sold: 0n }], ["B", { bought: 0n, sold: 7n }]], "a u64 survives the trip");
  assert.deepEqual(seen[0]!.params, ["MINT", "1004", "2000", ["A", "B"]]);
  const sql = seen[0]!.text.replace(/\s+/g, " ");
  assert.match(sql, /FROM trades WHERE mint = \$1 AND slot > \$2 AND slot <= \$3 AND side IN \('buy', 'sell'\) AND trader IS NOT NULL/);
  assert.match(sql, /GROUP BY trader/);
  // without a wallet list every trader is returned
  await repo.countedBuys("MINT", 1_004n, 2_000n);
  assert.equal(seen[1]!.params[3], null);
  // an empty range or an empty wallet list is not a query
  assert.equal((await repo.countedBuys("MINT", 2_000n, 2_000n)).size, 0);
  assert.equal((await repo.countedBuys("MINT", 1n, 2n, [])).size, 0);
  assert.equal(seen.length, 2);
});

test("holdersRepoOf: a fake's own object, the pool of a PgRepo, read-only through a DryRepo, and null for a repo with no database", async () => {
  const query = async () => ({ rows: [], rowCount: 0 });
  const pool: PoolLike = { query, connect: async () => ({ query, release: () => {} }) as Queryable & { release(): void }, end: async () => {} };
  const real = new PgRepo(pool);
  const viaPg = holdersRepoOf(real);
  assert.ok(viaPg instanceof PgHoldersRepo);
  assert.equal(viaPg!.writable, true);
  assert.equal(holdersRepoOf(real), viaPg, "remembered per repo");
  const viaDry = holdersRepoOf(new DryRepo(real));
  assert.ok(viaDry instanceof DryHoldersRepo);
  assert.equal(viaDry!.writable, false);
  assert.equal(await viaDry!.saveEarlyWindow("m", [], { commitment: "c", body: "{}" }), false);
  assert.equal(holdersRepoOf(new DryRepo(null)), null, "DRY_RUN with no database");
  assert.equal(holdersRepoOf({ listCoins: async () => [] }), null);
  assert.equal(holdersRepoOf(undefined), null);
  const fake = { countedBuys: async () => new Map(), holderStates: async () => [], writable: true };
  assert.equal(holdersRepoOf({ holdersRepo: fake }), fake);
  // a repo that says it writes nothing never gets a writing one
  assert.equal(holdersRepoOf({ holdersRepo: fake, writable: false })!.writable, false);
});

// ---- earlyRound end to end with in-memory fakes ----------------------------------------------
class MemHolders implements HoldersRepo {
  writable = true;
  state: EarlyState | null = { createdSlot: 1_000n, createdSlotSource: "curve", collected: true };
  cursors: TradeCursor[] = [];
  /** [trader, side, tokens, slot] */
  trades: [string, "buy" | "sell", bigint, bigint][] = [];
  countedCalls: [bigint, bigint][] = [];
  earlyCandidates = async () => [];
  saveEarlyWindow = async () => true;
  earlyState = async () => this.state;
  tradeCursors = async () => this.cursors;
  countedBuys = async (_mint: string, after: bigint, through: bigint, wallets?: readonly string[]) => {
    this.countedCalls.push([after, through]);
    const out = new Map<string, CountedBuys>();
    for (const [w, side, n, slot] of this.trades) {
      if (slot <= after || slot > through || (wallets && !wallets.includes(w))) continue;
      const c = out.get(w) ?? { bought: 0n, sold: 0n };
      if (side === "buy") c.bought += n;
      else c.sold += n;
      out.set(w, c);
    }
    return out;
  };
  holderStates = async () => [];
  saveHolderStats = async () => {};
}
function roundDeps(mint: PublicKey, db: HoldersRepo | null, connection: unknown): TaskDeps {
  const vault = { mint, quote: { mint: WSOL_MINT }, sniperWindowSlots: 5 };
  return { cfg: { programId: PROGRAM } as never, chain: { connection } as never, repo: (db ? { holdersRepo: db } : {}) as never, log: quiet, coins: () => [{ mint, vault: vault as never, market: null }], stopping: () => false };
}

test("a round on a coin with the rule waits while the trades cursor is behind, and is cut from the counted buys once it has caught up", async () => {
  const mint = k();
  const curve = bondingCurvePda(mint).toBase58();
  const [A, B, C, D] = [k().toBase58(), k().toBase58(), k().toBase58(), k().toBase58()];
  const db = new MemHolders();
  // window: slots 1000..1004. A bought 100 in it (never counts) and 50 later; B bought 80 later; C was sent 500; D bought 60 later and sold 20
  db.trades = [[A, "buy", 100n, 1_002n], [A, "buy", 50n, 1_500n], [B, "buy", 80n, 1_600n], [D, "buy", 60n, 1_700n], [D, "sell", 20n, 1_800n], [B, "buy", 999n, 2_001n]];
  db.cursors = [cur("curve", "c1", 1_500n)];
  const sample = { id: "cut-1", slot: 2_000n, balances: new Map([[A, 150n], [B, 80n], [C, 500n], [D, 40n]]) };
  const input = { mint: mint.toBase58(), windowSlots: 5, window: [sample], lookback: [sample], boostBps: 0 };

  // the index stopped at slot 1500 and the chain has trades up to the sample slot that it has not seen
  const behind = fakeNode(new Map([[curve, [sig("c1", 1_500), sig("c2", 1_600), sig("c3", 1_700), sig("c4", 1_800)]]]));
  const waiting = await earlyRound(roundDeps(mint, db, behind.connection), input);
  assert.equal(waiting.ready, false);
  assert.match(waiting.ready === false ? waiting.reason : "", /has not caught up/);
  assert.deepEqual(db.countedCalls, [], "no count is read from an index that is behind");
  // the same answer, word for word, on the next pass: the keeper logs a reason once
  assert.deepEqual(await earlyRound(roundDeps(mint, db, behind.connection), input), waiting);

  // the trades task catches up
  db.cursors = [cur("curve", "c4", 1_800n)];
  const g = await earlyRound(roundDeps(mint, db, behind.connection), input);
  assert.equal(g.ready, true);
  if (!g.ready) return;
  assert.deepEqual(g.early, { windowSlots: 5, createdSlot: "1000", createdSlotSource: "curve", lastSlot: "2000", tradesThroughSlot: "2000" });
  assert.deepEqual(db.countedCalls, [[1_004n, 2_000n]], "after the window's last slot, up to the round's last slot");
  // a window buy then a later buy: only the later coins. A later buyer: all of it. A transfer receiver: no line. A seller: what is left of the counted coins.
  assert.deepEqual([...g.weights].sort((x, y) => Number(x[1].countable - y[1].countable)).map(([w, x]) => [w, x.avg, x.countable]), [[D, 40n, 40n], [A, 150n, 50n], [B, 80n, 80n]]);
  assert.equal(g.weights.has(C), false);
  // the arithmetic is the SDK's own, the one the public verifier runs
  const counted = new Map<string, CountedBuys>([[A, { bought: 50n, sold: 0n }], [B, { bought: 80n, sold: 0n }], [D, { bought: 60n, sold: 20n }]]);
  assert.deepEqual([...g.weights].sort(), [...computeEarlyWeights([sample.balances], [sample.balances], 0, counted)].sort());
  // and without the rule the transfer receiver would have had the largest weight: the rule is what removed it
  assert.equal(computeLoyaltyWeights([sample.balances], [sample.balances], 0).get(C)!.weight, 500n * 10_000n);
});

test("earlyRound: the newest sample of window and lookback is the round's last slot, and the loyalty boost goes through", async () => {
  const mint = k();
  const db = new MemHolders();
  const A = k().toBase58();
  db.trades = [[A, "buy", 300n, 1_100n], [A, "sell", 100n, 2_500n]];
  const node = fakeNode(new Map());
  const s1 = { id: "p0-0", slot: 2_000n, balances: new Map([[A, 300n]]) };
  const s2 = { id: "p0-1", slot: 3_000n, balances: new Map([[A, 200n]]) };
  const g = await earlyRound(roundDeps(mint, db, node.connection), { mint: mint.toBase58(), windowSlots: 5, window: [s2], lookback: [s1, s2], boostBps: 5_000 });
  assert.equal(g.ready, true);
  if (!g.ready) return;
  assert.equal(g.early.lastSlot, "3000");
  assert.deepEqual(db.countedCalls, [[1_004n, 3_000n]]);
  assert.deepEqual(g.weights.get(A), computeEarlyWeights([s2.balances], [s1.balances, s2.balances], 5_000, new Map([[A, { bought: 300n, sold: 100n }]])).get(A));
  assert.equal(g.weights.get(A)!.countable, 200n);
});

test("earlyRound: every reason a round waits before the trades are even looked at", async () => {
  const mint = k();
  const node = fakeNode(new Map());
  const sample = { id: "cut-1", slot: 2_000n, balances: new Map([[k().toBase58(), 1n]]) };
  const input = { mint: mint.toBase58(), windowSlots: 5, window: [sample], lookback: [sample], boostBps: 0 };
  const reason = async (deps: TaskDeps, i = input) => {
    const g = await earlyRound(deps, i);
    return g.ready ? "ready" : g.reason;
  };
  assert.equal(await reason(roundDeps(mint, null, node.connection)), EARLY_WAIT.noDatabase);
  assert.equal(await reason({} as never), EARLY_WAIT.noDatabase, "the stub's old contract: never ready with made-up weights");
  const db = new MemHolders();
  assert.equal(await reason(roundDeps(mint, db, node.connection), { ...input, windowSlots: 0 }), EARLY_WAIT.badWindow);
  assert.equal(await reason(roundDeps(mint, db, node.connection), { ...input, window: [] }), EARLY_WAIT.noSamples);
  db.state = null;
  assert.equal(await reason(roundDeps(mint, db, node.connection)), EARLY_WAIT.unknownCoin);
  db.state = { createdSlot: null, createdSlotSource: null, collected: false };
  assert.equal(await reason(roundDeps(mint, db, node.connection)), EARLY_WAIT.noCreatedSlot);
  db.state = { createdSlot: 1_000n, createdSlotSource: "create-transaction", collected: false };
  assert.equal(await reason(roundDeps(mint, db, node.connection)), EARLY_WAIT.windowNotRead);
  assert.equal(node.calls.length, 0, "the node is not asked before the window file exists");
  // a coin `discover` has not handed over: its quote, and so its pool, is not known
  db.state = { createdSlot: 1_000n, createdSlotSource: "create-transaction", collected: true };
  const noCoin = { ...roundDeps(mint, db, node.connection), coins: () => [] };
  assert.equal(await reason(noCoin), EARLY_WAIT.unknownCoin);
  // and with everything in place the source is written as the published files spell it
  const g = await earlyRound(roundDeps(mint, db, node.connection), input);
  assert.equal(g.ready && g.early.createdSlotSource, "create-transaction");
  // no sentence carries a number or a dash that would change from pass to pass
  for (const s of Object.values(EARLY_WAIT)) assert.doesNotMatch(s, new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]|\\d{4,}`));
});

// ============================================================================================
// 2. the SQL, against a real PostgreSQL (when TEST_DATABASE_URL is set)
// ============================================================================================
const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : "TEST_DATABASE_URL not set (run under scripts/with-test-db.sh)";
const dbDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/db");

async function withDb(fn: (db: pg.Pool) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `keeper_counted_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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
async function insertCoin(db: pg.Pool): Promise<string> {
  const mint = k().toBase58();
  await db.query(
    `INSERT INTO coins (mint, vault, inbox, launcher, creator_wallet, platform_fee_bps, buyback_bps, holders_bps, creator_bps, buyback_max_spend_lamports, buyback_min_interval_secs, buyback_max_slippage_bps, created_at)
     VALUES ($1, $2, $3, 'L', 'C', 100, 5000, 3000, 2000, 1, 60, 500, now())`,
    [mint, k().toBase58(), k().toBase58()],
  );
  return mint;
}
let n = 0;
async function insertTrade(db: pg.Pool, mint: string, t: { trader: string | null; side: "buy" | "sell" | "boost"; tokens: bigint; slot: number; venue?: string }) {
  await db.query(
    `INSERT INTO trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after)
     VALUES ($1, $2, 0, $3, now(), $4, $5, $6, $7, 1, 0.000001, 1)`,
    [mint, `sig-${++n}`, t.slot, t.venue ?? "curve", t.side, t.trader, t.tokens.toString()],
  );
}

test("SQL: counted buys are each trader's own buys and sells after the window and up to the round's last slot, on every venue", { skip }, async () => {
  await withDb(async (db) => {
    const repo = holdersRepoOf(new PgRepo(db as unknown as PoolLike))!;
    assert.ok(repo instanceof PgHoldersRepo, "the F3 queries run on the keeper's own pool");
    const mint = await insertCoin(db);
    const other = await insertCoin(db);
    const [A, B, C] = [k().toBase58(), k().toBase58(), k().toBase58()];
    // window ends at slot 1004
    await insertTrade(db, mint, { trader: A, side: "buy", tokens: 100n, slot: 1_004 }); // the window's last slot: not counted
    await insertTrade(db, mint, { trader: A, side: "buy", tokens: 50n, slot: 1_005 }); // the first slot after it
    await insertTrade(db, mint, { trader: A, side: "buy", tokens: 7n, slot: 1_900, venue: "curve-completion" });
    await insertTrade(db, mint, { trader: A, side: "sell", tokens: 20n, slot: 1_950, venue: "pool" });
    await insertTrade(db, mint, { trader: A, side: "buy", tokens: 1_000n, slot: 2_001 }); // after the round's last slot
    await insertTrade(db, mint, { trader: B, side: "buy", tokens: 18_446_744_073_709_551_000n, slot: 2_000, venue: "pool" }); // exactly the last slot, and a u64-sized amount
    await insertTrade(db, mint, { trader: null, side: "boost", tokens: 5_000n, slot: 1_500, venue: "pool" }); // pump.fun's own buy and burn: no trader
    await insertTrade(db, other, { trader: A, side: "buy", tokens: 9_999n, slot: 1_500 }); // another coin
    const all = await repo.countedBuys(mint, 1_004n, 2_000n);
    assert.deepEqual([...all].sort(), [[A, { bought: 57n, sold: 20n }], [B, { bought: 18_446_744_073_709_551_000n, sold: 0n }]].sort());
    assert.deepEqual([...(await repo.countedBuys(mint, 1_004n, 2_000n, [A, C]))], [[A, { bought: 57n, sold: 20n }]], "narrowed to the round's wallets; one with no trade has no row");
    assert.equal((await repo.countedBuys(mint, 1_004n, 2_000n, [])).size, 0);
    assert.equal((await repo.countedBuys(mint, 2_001n, 2_001n)).size, 0);
    // through a DryRepo the same figures are read
    const dry = holdersRepoOf(new DryRepo(new PgRepo(db as unknown as PoolLike)))!;
    assert.deepEqual([...(await dry.countedBuys(mint, 1_004n, 2_000n, [A]))], [[A, { bought: 57n, sold: 20n }]]);
  });
});

test("SQL: the trade cursors read back as the trades task wrote them", { skip }, async () => {
  await withDb(async (db) => {
    const repo = holdersRepoOf(new PgRepo(db as unknown as PoolLike))!;
    const mint = await insertCoin(db);
    assert.deepEqual(await repo.tradeCursors(mint), []);
    await db.query("INSERT INTO trade_cursors (mint, venue, last_signature, last_slot) VALUES ($1, 'curve', 'c9', 900), ($1, 'pool', NULL, NULL)", [mint]);
    assert.deepEqual((await repo.tradeCursors(mint)).sort((a, b) => (a.venue < b.venue ? -1 : 1)), [{ venue: "curve", lastSignature: "c9", lastSlot: 900n }, { venue: "pool", lastSignature: null, lastSlot: null }]);
  });
});
