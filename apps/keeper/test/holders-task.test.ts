// F3 (WP21): the `holders` task. Its gate (no trade and a fresh row means no
// read), its order and cap, and the figures it writes, with a fake node and a
// fake database. Nothing here signs or sends: the fake chain throws if asked.
//
// The SQL runs against a real PostgreSQL when TEST_DATABASE_URL is set
// (bash scripts/with-test-db.sh ...), and is skipped otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Keypair, PublicKey } from "@solana/web3.js";
import { WSOL_MINT, bondingCurvePda, buildEarlyFile, devLockPda, inboxPda, tokenAta, toHex, type EarlyBuyer, type HolderBreakdown } from "@bop/sdk";
import type { TaskDeps } from "../src/keeper.js";
import { createLogger } from "../src/log.js";
import { DryRepo, PgRepo, type PoolLike } from "../src/repo.js";
import { holdersRepoOf, type HolderStatsState, type HoldersRepo } from "../src/repo-holders.js";
import { holders, holdersDue, holdersLimits, pickHolders } from "../src/tasks/holders.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const k = () => Keypair.generate().publicKey;
const PROGRAM = k();
const NOW = 1_800_000_000;
const limits = { maxCoinsPerTick: 20, maxAgeSecs: 3_600 };
const st = (mint: string, statsSlot: bigint | null, takenAt: number | null, newestTradeSlot: bigint | null): HolderStatsState => ({ mint, statsSlot, takenAt, newestTradeSlot });

test("the gate: no trade since and a fresh row means no read; a newer trade, an old row or no row at all means one", () => {
  // fresh figures, nothing traded since
  assert.equal(holdersDue(st("m", 500n, NOW - 60, 500n), NOW, 3_600), null);
  assert.equal(holdersDue(st("m", 500n, NOW - 60, 400n), NOW, 3_600), null);
  assert.equal(holdersDue(st("m", 500n, NOW - 60, null), NOW, 3_600), null, "a coin nobody ever traded");
  // a trade indexed after the figures were read
  assert.equal(holdersDue(st("m", 500n, NOW - 60, 501n), NOW, 3_600), "traded");
  // transfers do not show up in `trades`, so figures also age out
  assert.equal(holdersDue(st("m", 500n, NOW - 3_599, 500n), NOW, 3_600), null);
  assert.equal(holdersDue(st("m", 500n, NOW - 3_600, 500n), NOW, 3_600), "old");
  assert.equal(holdersDue(st("m", null, null, null), NOW, 3_600), "never_measured");
  assert.deepEqual(holdersLimits({}), { maxCoinsPerTick: 20, maxAgeSecs: 3_600 });
  assert.deepEqual(holdersLimits({ HOLDERS_MAX_COINS_PER_TICK: "3", HOLDERS_MAX_AGE_SECS: "60" }), { maxCoinsPerTick: 3, maxAgeSecs: 60 });
  assert.throws(() => holdersLimits({ HOLDERS_MAX_COINS_PER_TICK: "0" }), /HOLDERS_MAX_COINS_PER_TICK/);
  assert.throws(() => holdersLimits({ HOLDERS_MAX_AGE_SECS: "soon" }), /HOLDERS_MAX_AGE_SECS/);
});

test("the order and the cap: coins with no figures first, then the oldest figures, and no more than the cap", () => {
  const states = [st("fresh", 9n, NOW - 10, 9n), st("tradedNew", 9n, NOW - 20, 10n), st("old", 9n, NOW - 9_000, 9n), st("neverB", null, null, 5n), st("tradedOld", 9n, NOW - 500, 10n), st("neverA", null, null, null)];
  assert.deepEqual(pickHolders(states, NOW, limits), [
    { mint: "neverA", why: "never_measured" },
    { mint: "neverB", why: "never_measured" },
    { mint: "old", why: "old" },
    { mint: "tradedOld", why: "traded" },
    { mint: "tradedNew", why: "traded" },
  ]);
  assert.deepEqual(pickHolders(states, NOW, { ...limits, maxCoinsPerTick: 2 }).map((p) => p.mint), ["neverA", "neverB"]);
  assert.deepEqual(pickHolders([st("fresh", 9n, NOW - 10, 9n)], NOW, limits), []);
});

// ---- the node and the database ---------------------------------------------------------------
interface Row {
  address: PublicKey;
  owner: PublicKey;
  amount: bigint;
}
function fakeNode(accounts: Map<string, Row[]>, supply: Map<string, bigint>, slot = 7_777) {
  const calls = { programAccounts: [] as string[], supply: [] as string[] };
  const state = { fail: new Set<string>() };
  const connection = {
    getProgramAccounts: async (_program: PublicKey, cfg: { filters: { memcmp: { bytes: string } }[] }) => {
      const mint = cfg.filters[0]!.memcmp.bytes;
      calls.programAccounts.push(mint);
      if (state.fail.has(mint)) throw new Error("429 from the node");
      return {
        context: { slot },
        value: (accounts.get(mint) ?? []).map((r) => {
          const data = Buffer.alloc(40);
          r.owner.toBuffer().copy(data, 0);
          data.writeBigUInt64LE(r.amount, 32);
          return { pubkey: r.address, account: { data } };
        }),
      };
    },
    getTokenSupply: async (mint: PublicKey) => (calls.supply.push(mint.toBase58()), { context: { slot }, value: { amount: (supply.get(mint.toBase58()) ?? 0n).toString(), decimals: 6 } }),
  };
  return { connection, calls, state };
}
class MemHolders implements HoldersRepo {
  writable = true;
  states: HolderStatsState[] = [];
  saved: { mint: string; figures: HolderBreakdown; takenAt: number }[] = [];
  earlyCandidates = async () => [];
  saveEarlyWindow = async () => false;
  earlyState = async () => null;
  tradeCursors = async () => [];
  countedBuys = async () => new Map();
  holderStates = async () => this.states;
  saveHolderStats = async (mint: string, figures: HolderBreakdown, takenAt: number) => {
    this.saved.push({ mint, figures, takenAt });
    const s = this.states.find((x) => x.mint === mint);
    if (s) Object.assign(s, { statsSlot: BigInt(figures.slot), takenAt });
  };
}
const buyer = (wallet: PublicKey, slotOffset: number, tokens: bigint, firstSignature: string, sameTxWallets = 0): EarlyBuyer => ({ wallet: wallet.toBase58(), firstSlot: 5_000n + BigInt(slotOffset), slotOffset, firstSignature, tokens, buys: 1, sameTxWallets, fills: [{ slotOffset, tokens }] });
function windowFile(mint: PublicKey, ruleSlots: number, buyers: EarlyBuyer[]) {
  const built = buildEarlyFile({ programId: PROGRAM, mint, createdSlot: 5_000n, createdSlotSource: "curve", windowSlots: Math.max(10, ruleSlots), ruleSlots, exempt: [], buyers });
  return { commitment: toHex(built.commitment), body: built.body };
}
interface CoinSpec {
  mint: PublicKey;
  ruleSlots?: number;
  authority?: PublicKey;
  creatorWallet?: PublicKey;
  team?: PublicKey[];
  rows?: Row[];
  supply?: bigint;
  early?: EarlyBuyer[];
  /** No window file (it vanished): nothing is written for the coin. */
  noFile?: boolean;
  /** `discover` does not know the coin. */
  unknown?: boolean;
}
function world(specs: CoinSpec[], o: { extraExcluded?: string[] } = {}) {
  const db = new MemHolders();
  const files = new Map<string, { commitment: string; body: string }>();
  const accounts = new Map<string, Row[]>();
  const supply = new Map<string, bigint>();
  const coins: ReturnType<TaskDeps["coins"]>[number][] = [];
  for (const c of specs) {
    const key = c.mint.toBase58();
    accounts.set(key, c.rows ?? []);
    supply.set(key, c.supply ?? 1_000_000n);
    if (!c.noFile) files.set(key, windowFile(c.mint, c.ruleSlots ?? 0, c.early ?? []));
    if (!c.unknown) {
      const vault = { mint: c.mint, inbox: inboxPda(PROGRAM, c.mint), authority: c.authority ?? k(), creatorWallet: c.creatorWallet ?? k(), team: (c.team ?? []).map((wallet) => ({ wallet })), quote: { mint: WSOL_MINT }, sniperWindowSlots: c.ruleSlots ?? 0 };
      coins.push({ mint: c.mint, vault: vault as never, market: null });
    }
  }
  const node = fakeNode(accounts, supply);
  const lines: Record<string, unknown>[] = [];
  const runs: Record<string, unknown>[] = [];
  const refuse = () => {
    throw new Error("the holders task sends nothing");
  };
  const repo = { holdersRepo: db, writable: true, getEarlyFile: async (mint: string) => files.get(mint) ?? null, recordRun: async (r: Record<string, unknown>) => void runs.push(r) };
  const deps: TaskDeps = {
    cfg: { programId: PROGRAM, extraExcludedOwners: o.extraExcluded ?? [] } as never,
    chain: { connection: node.connection, send: refuse, simulate: refuse } as never,
    repo: repo as never,
    log: createLogger("debug", {}, (l) => lines.push(JSON.parse(l))),
    coins: () => coins,
    stopping: () => false,
  };
  return { db, node, deps, lines, runs, files };
}
const opts = { limits, now: () => NOW };

test("no trade and a fresh row: the heavy read is not made", async () => {
  const mint = k();
  const w = world([{ mint }]);
  w.db.states = [st(mint.toBase58(), 7_000n, NOW - 100, 6_999n)];
  await holders(w.deps, opts);
  assert.deepEqual([w.node.calls.programAccounts.length, w.node.calls.supply.length, w.db.saved.length], [0, 0, 0]);
  // a trade is indexed after the figures: read, written, and then quiet again
  w.db.states[0]!.newestTradeSlot = 7_500n;
  await holders(w.deps, opts);
  assert.deepEqual([w.node.calls.programAccounts.length, w.db.saved.length], [1, 1]);
  assert.deepEqual([w.db.saved[0]!.figures.slot, w.db.saved[0]!.takenAt], [7_777, NOW]);
  await holders(w.deps, opts);
  assert.equal(w.node.calls.programAccounts.length, 1, "the row is fresh again and its slot is past the trade");
  // an hour later the row is old (transfers do not show up in trades)
  await holders(w.deps, { limits, now: () => NOW + 3_600 });
  assert.equal(w.node.calls.programAccounts.length, 2);
});

test("the figures: sums of rows that were read, with the curve, the vault's accounts and configured owners left out", async () => {
  const mint = k();
  const [launcher, creator, teamA, whale, early0a, early0b, sniper, late, cex] = Array.from({ length: 9 }, k) as [PublicKey, PublicKey, PublicKey, PublicKey, PublicKey, PublicKey, PublicKey, PublicKey, PublicKey];
  const curve = bondingCurvePda(mint);
  const acct = (owner: PublicKey, amount: bigint, address: PublicKey = k()): Row => ({ address, owner, amount });
  const rows: Row[] = [
    acct(curve, 500_000n, tokenAta(mint, curve)), // pump.fun's curve: not a holder
    acct(inboxPda(PROGRAM, mint), 9_000n), // the vault's inbox: not a holder
    acct(k(), 40_000n, devLockPda(PROGRAM, mint)), // the dev lock token account: its own figure
    acct(cex, 77_000n), // configured as excluded
    acct(whale, 100_000n),
    acct(launcher, 30_000n),
    acct(creator, 20_000n),
    acct(teamA, 10_000n),
    acct(early0a, 8_000n),
    acct(early0a, 2_000n), // a second account of the same wallet adds up
    acct(early0b, 0n), // sold everything: not a holder any more, still a launch-slot wallet
    acct(sniper, 5_000n),
    acct(late, 1_000n),
  ];
  const early = [buyer(early0a, 0, 15_000n, "sigX", 1), buyer(early0b, 0, 6_000n, "sigX", 1), buyer(sniper, 3, 5_000n, "sigY"), buyer(late, 20, 1_000n, "sigZ")];
  const w = world([{ mint, ruleSlots: 25, authority: launcher, creatorWallet: creator, team: [teamA], rows, supply: 999_000n, early }], { extraExcluded: [cex.toBase58()] });
  w.db.states = [st(mint.toBase58(), null, null, null)];
  await holders(w.deps, opts);
  assert.equal(w.db.saved.length, 1);
  const f = w.db.saved[0]!.figures;
  assert.deepEqual([f.slot, f.supply, f.holders, f.devLockTokens, f.insiderTokens], [7_777, 999_000n, 7, 40_000n, 60_000n]);
  assert.deepEqual(f.top10.map((t) => [t.wallet, t.tokens]), [[whale, 100_000n], [launcher, 30_000n], [creator, 20_000n], [teamA, 10_000n], [early0a, 10_000n], [sniper, 5_000n], [late, 1_000n]].map(([p, n]) => [(p as PublicKey).toBase58(), n]).sort((a, b) => (a[1] === b[1] ? ((a[0] as string) < (b[0] as string) ? -1 : 1) : (a[1] as bigint) > (b[1] as bigint) ? -1 : 1)));
  assert.equal(f.top10Tokens, 176_000n);
  // the creation slot: two wallets in one transaction, what they received there, what they still hold
  assert.deepEqual(f.launchSlot, { wallets: 2, sameTx: 2, bought: 21_000n, held: 10_000n });
  // the slots after it, inside the fixed display window of ten
  assert.deepEqual(f.snipers, { wallets: 1, bought: 5_000n, held: 5_000n });
  // the coin's own window of 25 slots takes all four
  assert.deepEqual(f.rule, { wallets: 4, bought: 27_000n, held: 16_000n });
  assert.deepEqual(w.node.calls.supply, [mint.toBase58()], "the supply is read fresh, not taken from an older pass");
  assert.equal(w.lines.filter((l) => l.level === "error" || l.level === "warn").length, 0);
});

test("a coin with no rule has no rule figure, another coin's inbox is never a holder, and nothing is written without a window file", async () => {
  const [a, b, noFile, unknown] = [k(), k(), k(), k()];
  const holder = k();
  const w = world([
    { mint: a, rows: [{ address: k(), owner: holder, amount: 5n }, { address: k(), owner: inboxPda(PROGRAM, b), amount: 900n }] },
    { mint: b },
    { mint: noFile, noFile: true, rows: [{ address: k(), owner: holder, amount: 5n }] },
    { mint: unknown, unknown: true },
  ]);
  w.db.states = [a, b, noFile, unknown].map((m) => st(m.toBase58(), null, null, null));
  await holders(w.deps, opts);
  assert.deepEqual(w.db.saved.map((s) => s.mint).sort(), [a.toBase58(), b.toBase58()].sort());
  const fa = w.db.saved.find((s) => s.mint === a.toBase58())!.figures;
  assert.deepEqual([fa.holders, fa.top10Tokens, fa.rule], [1, 5n, null]);
  assert.deepEqual(w.db.saved.find((s) => s.mint === b.toBase58())!.figures.launchSlot, { wallets: 0, sameTx: 0, bought: 0n, held: 0n }, "a window that was read and had no buyers is a measured zero");
  assert.equal(w.node.calls.programAccounts.includes(noFile.toBase58()), false, "no file, no read: the first-slot figures would be a guess");
  assert.equal(w.node.calls.programAccounts.includes(unknown.toBase58()), false);
});

test("capped per tick, a failing coin does not hold the front of the queue, DRY_RUN and no database read nothing", async () => {
  const mints = [k(), k(), k()].sort((x, y) => (x.toBase58() < y.toBase58() ? -1 : 1));
  const w = world(mints.map((mint) => ({ mint })));
  w.db.states = mints.map((m) => st(m.toBase58(), null, null, null));
  w.node.state.fail.add(mints[0]!.toBase58());
  let now = NOW;
  const o = { limits: { ...limits, maxCoinsPerTick: 2 }, now: () => now };
  await holders(w.deps, o);
  assert.deepEqual(w.node.calls.programAccounts, [mints[0]!.toBase58(), mints[1]!.toBase58()], "two per tick");
  assert.deepEqual(w.db.saved.map((s) => s.mint), [mints[1]!.toBase58()]);
  assert.deepEqual(w.runs.map((r) => [r.task, r.mint, r.status]), [["holders", mints[0]!.toBase58(), "error"]]);
  assert.equal(w.lines.filter((l) => l.level === "error").length, 1);
  // next tick: the failed coin is paused, so the third coin is reached
  now += 120;
  await holders(w.deps, o);
  assert.deepEqual(w.node.calls.programAccounts.slice(2), [mints[2]!.toBase58()]);
  // after the pause it is tried again
  w.node.state.fail.clear();
  now += 600;
  await holders(w.deps, o);
  assert.ok(w.db.saved.some((s) => s.mint === mints[0]!.toBase58()));

  const dry = world([{ mint: mints[0]! }]);
  dry.db.states = [st(mints[0]!.toBase58(), null, null, null)];
  dry.db.writable = false;
  await holders(dry.deps, opts);
  assert.deepEqual([dry.node.calls.programAccounts.length, dry.db.saved.length], [0, 0]);
  await holders({ ...dry.deps, repo: {} as never }, opts);
  assert.equal(dry.node.calls.programAccounts.length, 0);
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
  const name = `keeper_holders_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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
async function insertCoin(db: pg.Pool, windowRead: boolean): Promise<string> {
  const mint = k().toBase58();
  await db.query(
    `INSERT INTO coins (mint, vault, inbox, launcher, creator_wallet, platform_fee_bps, buyback_bps, holders_bps, creator_bps, buyback_max_spend_lamports, buyback_min_interval_secs, buyback_max_slippage_bps, created_at, created_slot, created_slot_source, early_collected_at)
     VALUES ($1, $2, $3, 'L', 'C', 100, 5000, 3000, 2000, 1, 60, 500, now(), 5000, 'curve', $4)`,
    [mint, k().toBase58(), k().toBase58(), windowRead ? new Date() : null],
  );
  return mint;
}

test("SQL: the gate's inputs and the one overwritten row per coin, as the site reads it", { skip }, async () => {
  await withDb(async (db) => {
    const pgRepo = new PgRepo(db as unknown as PoolLike);
    const repo = holdersRepoOf(pgRepo)!;
    const read = await insertCoin(db, true);
    const traded = await insertCoin(db, true);
    await insertCoin(db, false); // its window has not been read: not listed
    for (const [i, slot] of [6_000, 6_500].entries()) {
      await db.query("INSERT INTO trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after) VALUES ($1, $2, 0, $3, now(), 'curve', 'buy', 'T', 1, 1, 0.000001, 1)", [traded, `s${i}`, slot]);
    }
    const byMint = async () => new Map((await repo.holderStates()).map((s) => [s.mint, s]));
    assert.deepEqual([...(await byMint()).keys()].sort(), [read, traded].sort());
    assert.deepEqual((await byMint()).get(read), { mint: read, statsSlot: null, takenAt: null, newestTradeSlot: null });
    assert.deepEqual((await byMint()).get(traded), { mint: traded, statsSlot: null, takenAt: null, newestTradeSlot: 6_500n });
    assert.deepEqual(pickHolders(await repo.holderStates(), NOW, limits).map((p) => p.why), ["never_measured", "never_measured"]);

    const [A, B] = [k().toBase58(), k().toBase58()];
    const figures: HolderBreakdown = { slot: 6_400, supply: 18_446_744_073_709_551_615n, holders: 2, top10: [{ wallet: A, tokens: 18_446_744_073_709_551_000n }, { wallet: B, tokens: 5n }], top10Tokens: 18_446_744_073_709_551_005n, devLockTokens: 11n, insiderTokens: 12n, launchSlot: { wallets: 2, sameTx: 2, bought: 13n, held: 14n }, snipers: { wallets: 1, bought: 15n, held: 16n }, rule: { wallets: 3, bought: 17n, held: 18n } };
    await repo.saveHolderStats(traded, figures, NOW);
    const row = (await db.query("SELECT slot::text, extract(epoch FROM taken_at)::int AS taken_at, supply::text, holders, top10, top10_tokens::text, dev_lock_tokens::text, insider_tokens::text, launch_wallets, launch_same_tx, launch_bought::text, launch_held::text, sniper_wallets, sniper_bought::text, sniper_held::text, rule_wallets, rule_held::text, carried_held FROM holder_stats WHERE mint = $1", [traded])).rows[0];
    assert.deepEqual(row, {
      slot: "6400", taken_at: NOW, supply: "18446744073709551615", holders: 2,
      top10: [{ wallet: A, tokens: "18446744073709551000" }, { wallet: B, tokens: "5" }], top10_tokens: "18446744073709551005",
      dev_lock_tokens: "11", insider_tokens: "12", launch_wallets: 2, launch_same_tx: 2, launch_bought: "13", launch_held: "14",
      sniper_wallets: 1, sniper_bought: "15", sniper_held: "16", rule_wallets: 3, rule_held: "18",
      carried_held: null, // coins that are sent on are not followed in version 3: never measured, never a made-up 0
    });
    // the gate now sees the row: the trade at 6500 is newer than the figures at 6400
    assert.deepEqual((await byMint()).get(traded), { mint: traded, statsSlot: 6_400n, takenAt: NOW, newestTradeSlot: 6_500n });
    assert.equal(holdersDue((await byMint()).get(traded)!, NOW + 1, 3_600), "traded");
    // overwritten, not appended; a coin with no rule stores NULL, not 0
    await repo.saveHolderStats(traded, { ...figures, slot: 6_600, holders: 9, rule: null }, NOW + 50);
    const again = (await db.query("SELECT count(*)::int AS n, max(slot)::text AS slot, max(holders) AS holders, max(rule_wallets) AS rule_wallets, max(rule_held) AS rule_held FROM holder_stats WHERE mint = $1", [traded])).rows[0];
    assert.deepEqual(again, { n: 1, slot: "6600", holders: 9, rule_wallets: null, rule_held: null });
    assert.equal(holdersDue((await byMint()).get(traded)!, NOW + 51, 3_600), null, "fresh, and past the newest trade");
    // DRY_RUN reads the same states and writes nothing
    const dry = holdersRepoOf(new DryRepo(pgRepo))!;
    assert.equal((await dry.holderStates()).length, 2);
    await dry.saveHolderStats(read, figures, NOW);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM holder_stats WHERE mint = $1", [read])).rows[0].n, 0);
  });
});
