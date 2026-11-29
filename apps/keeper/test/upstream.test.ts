// U11 and the rest of WP09: the `upstream` watch, the acknowledgement CLI's
// plan, the fees waiting at pump.fun, and the two new trade columns.
//
// Everything here runs without a cluster and without a database: the
// connection is a fake that can only read accounts (it has no method that
// could send anything) and the database is a fake pool that records the SQL it
// is given. What the SQL does to a real PostgreSQL is covered by the migration
// tests in packages/db and by the keeper's end-to-end run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, type AccountInfo } from "@solana/web3.js";
import {
  BPF_UPGRADEABLE_LOADER_ID,
  PUMP_AMM_PROGRAM_ID,
  PUMP_FEE_PROGRAM_ID,
  PUMP_LAYOUT,
  PUMP_PROGRAM_ID,
  ammGlobalConfigPda,
  programDataPda,
  pumpFeeConfigPda,
  pumpGlobalPda,
  type PumpCompatReport,
  type TradeRecord,
} from "@bop/sdk";
import type { Chain } from "../src/chain.js";
import { describeConfig, loadConfig, loadDbConfig } from "../src/config.js";
import { Keeper, TASKS } from "../src/keeper.js";
import { createLogger } from "../src/log.js";
import { PgRepo, type PoolLike, type Queryable, type Repo } from "../src/repo.js";
import { checkUpstream, diffUpstream, pumpSwapErrorNames, type StoredUpstreamRow, type UpstreamReading } from "../src/upstream.js";
import { ackPlan } from "../src/ack-upstream.js";

const PUMP = PUMP_PROGRAM_ID.toBase58();
const AMM = PUMP_AMM_PROGRAM_ID.toBase58();
const FEES = PUMP_FEE_PROGRAM_ID.toBase58();

/** Enough environment for loadConfig; no key of anybody's, no real endpoint. */
const baseEnv = { RPC_URL: "http://127.0.0.1:1", DATABASE_URL: "postgres://u@h/db", KEEPER_KEYPAIR: JSON.stringify([...Keypair.generate().secretKey]), BOP_VAULT_PROGRAM_ID: Keypair.generate().publicKey.toBase58() };

// ---- a report to compare against, with nothing wrong in it -------------------
function report(over: Partial<PumpCompatReport> = {}): PumpCompatReport {
  return {
    ok: true,
    cluster: { genesisHash: "G", label: "local", globalSize: PUMP_LAYOUT.global.size, feeConfigFound: true, ammGlobalConfigFound: true, curveSize: null },
    problems: [],
    warnings: [],
    caps: { block0Tax: true, createdAtSlot: null, v3Trades: null, sweeps: null, usdc: true },
    upstreamChanged: false,
    configFingerprint: "cfg1",
    programs: [
      { id: PUMP, executable: true, lastDeploySlot: 100n, dataHash: "hash-pump" },
      { id: AMM, executable: true, lastDeploySlot: 200n, dataHash: "hash-amm" },
      { id: FEES, executable: true, lastDeploySlot: 300n, dataHash: "hash-fees" },
    ],
    ...over,
  };
}

const stored = (over: Partial<StoredUpstreamRow> & { programId: string }): StoredUpstreamRow => ({
  lastDeploySlot: null,
  dataHash: null,
  ackedDeploySlot: null,
  ackedDataHash: null,
  configFingerprint: null,
  ackedConfigFingerprint: null,
  ...over,
});

/** Every program acknowledged exactly as the clean report reads it. */
const ackedRows = (): StoredUpstreamRow[] =>
  report().programs.map((p) =>
    stored({ programId: p.id, lastDeploySlot: p.lastDeploySlot, dataHash: p.dataHash, ackedDeploySlot: p.lastDeploySlot, ackedDataHash: p.dataHash, configFingerprint: "cfg1", ackedConfigFingerprint: "cfg1" }),
  );

test("U11 the flag: an acknowledged build that has not moved leaves it false", () => {
  const { status, rows } = diffUpstream(report(), ackedRows());
  assert.deepEqual([status.changed, status.configChanged, status.ok, status.acknowledged], [false, false, true, true]);
  assert.deepEqual(status.notes, [], "nothing to say about a build that matches");
  assert.deepEqual(status.programs.map((p) => [p.programId, p.changed, p.acknowledged, p.lastDeploySlot]), [
    [PUMP, false, true, "100"],
    [AMM, false, true, "200"],
    [FEES, false, true, "300"],
  ]);
  assert.deepEqual(rows.map((r) => r.moved), [false, false, false], "nothing changed_at");
  assert.deepEqual(rows.map((r) => r.configFingerprint), ["cfg1", "cfg1", "cfg1"]);
  // the status goes into /healthz as JSON: no bigint may survive in it
  assert.doesNotThrow(() => JSON.stringify(status));
});

test("U11 the flag: a different program hash sets it, and the row is marked moved", () => {
  const moved = report();
  moved.programs[1] = { id: AMM, executable: true, lastDeploySlot: 200n, dataHash: "hash-amm-NEW" };
  const { status, rows } = diffUpstream(moved, ackedRows());
  assert.equal(status.changed, true);
  assert.deepEqual(status.programs.map((p) => p.changed), [false, true, false]);
  assert.match(status.notes.join(" "), /different program bytes/);
  assert.deepEqual(rows.map((r) => r.moved), [false, true, false]);
  assert.equal(status.configChanged, false, "the settings did not move");
});

test("U11 the flag: a new deploy slot sets it and the note names both slots", () => {
  const redeployed = report();
  redeployed.programs[0] = { id: PUMP, executable: true, lastDeploySlot: 999n, dataHash: "hash-pump" };
  const { status } = diffUpstream(redeployed, ackedRows());
  assert.equal(status.changed, true);
  assert.match(status.notes[0] ?? "", /slot 999/);
  assert.match(status.notes[0] ?? "", /acknowledged build was slot 100/);
});

test("U11 ack clears it: the same report against the new acknowledged values is quiet again", () => {
  const moved = report();
  moved.programs[1] = { id: AMM, executable: true, lastDeploySlot: 201n, dataHash: "hash-amm-NEW" };
  assert.equal(diffUpstream(moved, ackedRows()).status.changed, true);
  // ack-upstream copies last_* into acked_*
  const afterAck = ackedRows().map((r) => (r.programId === AMM ? stored({ programId: AMM, lastDeploySlot: 201n, dataHash: "hash-amm-NEW", ackedDeploySlot: 201n, ackedDataHash: "hash-amm-NEW", configFingerprint: "cfg1", ackedConfigFingerprint: "cfg1" }) : r));
  assert.equal(diffUpstream(moved, afterAck).status.changed, false);
});

test("U11 a config fingerprint change sets only the note", () => {
  const { status } = diffUpstream(report({ configFingerprint: "cfg2" }), ackedRows());
  assert.deepEqual([status.changed, status.configChanged, status.ok], [false, true, true], "settings move without a deploy: a note, never a pause");
  assert.match(status.notes.join(" "), /note, not a pause/);
  assert.equal(status.programs.every((p) => !p.changed), true);
});

test("U11 first sight: nothing acknowledged is not a change, it is its own sentence", () => {
  const { status, rows } = diffUpstream(report(), []);
  assert.deepEqual([status.changed, status.configChanged, status.acknowledged], [false, false, false]);
  assert.equal(status.notes.length, 3);
  for (const id of [PUMP, AMM, FEES]) assert.match(status.notes.join(" "), new RegExp(`${id} has no acknowledged build`));
  assert.match(status.notes.join(" "), /run ack-upstream/);
  assert.deepEqual(rows.map((r) => r.moved), [false, false, false], "a first reading is not a change");
});

test("U11 a problem or a longer account sets the flag; a missing survey is only a warning", () => {
  const broken = diffUpstream(report({ ok: false, problems: ["PumpSwap is not deployed on this cluster"] }), ackedRows());
  assert.equal(broken.status.changed, true);
  assert.deepEqual(broken.status.problems, ["PumpSwap is not deployed on this cluster"]);
  const longer = diffUpstream(report({ upstreamChanged: true, warnings: ["pump.fun's Global account is 1200 bytes"] }), ackedRows());
  assert.equal(longer.status.changed, true);
  assert.match(longer.status.notes.join(" "), /longer than the vendored IDL/);
  const unknown = diffUpstream(report({ warnings: ["no read-only survey of this cluster has been recorded"] }), ackedRows());
  assert.deepEqual([unknown.status.changed, unknown.status.ok], [false, true], "an unknown cluster survey never looks like a change");
});

test("U11 a reading we do not have never erases the stored one", () => {
  const missing = report({ ok: false, problems: ["pump.fun's fee program is not deployed on this cluster"] });
  missing.programs[2] = { id: FEES, executable: false, lastDeploySlot: null, dataHash: null };
  const { status, rows } = diffUpstream(missing, ackedRows());
  assert.deepEqual(rows[2], { programId: FEES, lastDeploySlot: null, dataHash: null, configFingerprint: "cfg1", moved: false });
  assert.deepEqual([status.programs[2]!.executable, status.programs[2]!.changed], [false, false], "not read is not the same as changed");
  assert.equal(status.changed, true, "but the problem itself does set the flag");
});

test("the diff output carries PumpSwap's error names from the vendored IDL", () => {
  const names = pumpSwapErrorNames();
  assert.ok(names.includes("6081 CreatorFeesNotSwept"), "the sweep's own refusal");
  assert.ok(names.includes("6048 CreatorVaultMigratedToSharingConfig"));
  assert.ok(names.includes("6064 BoostPoolLiquidityUnsupported"));
  assert.equal(names[0], "6000 FeeBasisPointsExceedsMaximum", "lowest code first");
});

// ---- the whole task over a fake connection -----------------------------------
/** Reads accounts and nothing else. There is no method here that could sign or send. */
function fakeConnection(accounts: Map<string, AccountInfo<Buffer>>, calls: string[][] = []) {
  return {
    calls,
    async getGenesisHash(): Promise<string> {
      return "FAKEgenesisHASH";
    },
    async getMultipleAccountsInfo(keys: PublicKey[]): Promise<(AccountInfo<Buffer> | null)[]> {
      calls.push(keys.map((k) => k.toBase58()));
      return keys.map((k) => accounts.get(k.toBase58()) ?? null);
    },
  };
}

function cluster(opts: { hashes?: Record<string, number>; globalSize?: number } = {}) {
  const accounts = new Map<string, AccountInfo<Buffer>>();
  const put = (key: PublicKey, owner: PublicKey, data: Buffer, executable = false) => accounts.set(key.toBase58(), { owner, data, executable, lamports: 1, rentEpoch: 0 });
  put(pumpGlobalPda(), PUMP_PROGRAM_ID, Buffer.alloc(opts.globalSize ?? PUMP_LAYOUT.global.size));
  put(pumpFeeConfigPda(PUMP_PROGRAM_ID), PUMP_FEE_PROGRAM_ID, Buffer.alloc(64, 7));
  put(ammGlobalConfigPda(), PUMP_AMM_PROGRAM_ID, Buffer.alloc(PUMP_LAYOUT.ammGlobalConfig.size));
  for (const [i, id] of [PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID].entries()) {
    // an upgradeable program: the program account points at its ProgramData,
    // whose header is 4 bytes of tag, the deploy slot, the authority, then the bytes
    put(id, BPF_UPGRADEABLE_LOADER_ID, Buffer.alloc(36), true);
    const data = Buffer.alloc(45 + 32);
    data.writeBigUInt64LE(BigInt(1000 + i), 4);
    data.fill(opts.hashes?.[id.toBase58()] ?? 1, 45);
    put(programDataPda(id), BPF_UPGRADEABLE_LOADER_ID, data);
  }
  return accounts;
}

/** The three rows, in memory, with the same rules the SQL has. */
class FakeRepo {
  readonly writable: boolean;
  rows = new Map<string, StoredUpstreamRow>();
  saves = 0;
  constructor(writable = true) {
    this.writable = writable;
  }
  async listUpstream(): Promise<StoredUpstreamRow[]> {
    return [...this.rows.values()].sort((a, b) => (a.programId < b.programId ? -1 : 1));
  }
  async saveUpstream(rows: readonly UpstreamReading[]): Promise<void> {
    this.saves++;
    for (const r of rows) {
      const old = this.rows.get(r.programId) ?? stored({ programId: r.programId });
      this.rows.set(r.programId, { ...old, lastDeploySlot: r.lastDeploySlot ?? old.lastDeploySlot, dataHash: r.dataHash ?? old.dataHash, configFingerprint: r.configFingerprint ?? old.configFingerprint });
    }
  }
  ack(): void {
    for (const [k, r] of this.rows) this.rows.set(k, { ...r, ackedDeploySlot: r.lastDeploySlot, ackedDataHash: r.dataHash, ackedConfigFingerprint: r.configFingerprint });
  }
}

test("U11 end to end over a fake connection: first run, ack, a redeploy, ack again", async () => {
  const lines: string[] = [];
  const log = createLogger("debug", {}, (l) => lines.push(l));
  const repo = new FakeRepo();
  const accounts = cluster();
  const conn = fakeConnection(accounts);

  const first = await checkUpstream({ connection: conn, repo, log, mint: Keypair.generate().publicKey });
  assert.deepEqual([first.ok, first.changed, first.acknowledged], [true, false, false], "a cluster nobody acknowledged is readable, unacknowledged and not 'changed'");
  assert.equal(repo.saves, 1);
  assert.deepEqual((await repo.listUpstream()).map((r) => [r.programId, r.lastDeploySlot?.toString()]), [
    [PUMP, "1000"],
    [AMM, "1001"],
    [FEES, "1002"],
  ]);
  assert.equal((await repo.listUpstream()).every((r) => (r.dataHash ?? "").length === 64 && r.configFingerprint !== null), true, "the programs were hashed and the settings fingerprinted");
  assert.ok(conn.calls.some((c) => c.includes(pumpGlobalPda().toBase58())), "it read pump.fun's Global");

  repo.ack();
  const quiet = await checkUpstream({ connection: conn, repo, log });
  assert.deepEqual([quiet.changed, quiet.configChanged, quiet.acknowledged, quiet.notes.length], [false, false, true, 0]);

  // pump.fun redeploys PumpSwap: different bytes in its ProgramData
  const after = cluster({ hashes: { [AMM]: 9 } });
  after.set(programDataPda(PUMP_AMM_PROGRAM_ID).toBase58(), { ...after.get(programDataPda(PUMP_AMM_PROGRAM_ID).toBase58())!, data: (() => { const d = Buffer.alloc(45 + 32, 9); d.writeBigUInt64LE(5000n, 4); return d; })() });
  const moved = await checkUpstream({ connection: fakeConnection(after), repo, log });
  assert.equal(moved.changed, true);
  assert.deepEqual(moved.programs.map((p) => p.changed), [false, true, false]);
  const warnLine = lines.map((l) => JSON.parse(l)).find((r) => r.msg === "pump.fun program changed, compat recheck needed");
  assert.ok(warnLine, "the change is logged once, as a warning");
  assert.ok((warnLine.sweepErrorNames as string[]).includes("6081 CreatorFeesNotSwept"), "the diff output prints the sweep's error table");
  assert.equal(warnLine.sweepErrorProgram, AMM);
  assert.equal(warnLine.idl.commit.length, 40, "and which vendored IDL commit it compared against");

  repo.ack();
  assert.equal((await checkUpstream({ connection: fakeConnection(after), repo, log })).changed, false, "acknowledging the new build clears it");
});

test("the upstream check writes nothing when the database is read-only (DRY_RUN), and a short Global is still readable", async () => {
  const repo = new FakeRepo(false);
  const log = createLogger("error", {}, () => {});
  // a cluster behind mainnet: the first-slot fee field is past the end
  const short = await checkUpstream({ connection: fakeConnection(cluster({ globalSize: 1088 })), repo, log });
  assert.equal(repo.saves, 0, "DRY_RUN writes nothing");
  assert.deepEqual([short.ok, short.caps.block0Tax], [true, false], "a field past the end turns its capability off and is not a problem");
  assert.match(short.warnings.join(" "), /1088 bytes/);
});

test("the upstream check survives a database that cannot be read or written", async () => {
  const lines: string[] = [];
  const log = createLogger("debug", {}, (l) => lines.push(l));
  const broken = {
    writable: true,
    listUpstream: async (): Promise<StoredUpstreamRow[]> => { throw new Error("database down"); },
    saveUpstream: async (): Promise<void> => { throw new Error("database down"); },
  };
  const status = await checkUpstream({ connection: fakeConnection(cluster()), repo: broken, log });
  assert.deepEqual([status.ok, status.changed, status.acknowledged], [true, false, false], "no comparison is possible, and the keeper keeps cranking");
  const warned = lines.map((l) => JSON.parse(l)).filter((r) => r.level === "warn");
  assert.equal(warned.length, 2, "both failures are said out loud");
  assert.ok(warned.every((r) => !JSON.stringify(r).includes("postgres://")), "and no connection string with them");
});

// ---- the task in its place, and what configures it ---------------------------
test("the keeper runs `upstream` as a task and keeps its status for /healthz", async () => {
  const cfg = loadConfig(baseEnv);
  const log = createLogger("error", {}, () => {});
  const inner = new FakeRepo();
  const calls: string[] = [];
  const repo = {
    writable: true,
    listCoins: async () => [],
    recordRun: async () => { calls.push("recordRun"); },
    listUpstream: () => inner.listUpstream(),
    saveUpstream: (rows: readonly UpstreamReading[]) => inner.saveUpstream(rows),
  } as unknown as Repo;
  const chain = { connection: fakeConnection(cluster()), dryRun: false } as unknown as Chain;
  const keeper = new Keeper(cfg, chain, repo, log);

  assert.ok(TASKS.includes("upstream"), "the task list has it");
  assert.equal(keeper.upstreamStatus === null, true, "nothing before the first run");
  assert.equal(await keeper.runTask("upstream"), true);
  const status = keeper.upstreamStatus;
  assert.deepEqual([status?.ok, status?.changed, status?.acknowledged], [true, false, false]);
  assert.equal(keeper.status.upstream.runs, 1);
  assert.equal(inner.saves, 1, "one check, one write of what it read");
  assert.deepEqual(calls, [], "the task sends nothing, so there is no run to record");
});

test("the `index` task's pending-fee read is capped and can be turned off", async () => {
  const log = createLogger("error", {}, () => {});
  const asked: number[] = [];
  const base = { writable: true, listCoins: async () => [], pendingFeeCandidates: async (n: number) => { asked.push(n); return []; }, setPendingCreatorFees: async () => { throw new Error("nothing to write"); } };
  const chain = { connection: fakeConnection(cluster()), dryRun: false } as unknown as Chain;
  await new Keeper(loadConfig(baseEnv), chain, base as unknown as Repo, log).runTask("index");
  assert.deepEqual(asked, [100], "the default cap, once per tick");
  await new Keeper(loadConfig({ ...baseEnv, MAX_PENDING_FEE_COINS_PER_TICK: "0" }), chain, base as unknown as Repo, log).runTask("index");
  assert.deepEqual(asked, [100], "0 asks for nothing at all");
});

test("the version 3 settings: defaults, limits, and a database-only loader for the CLI", () => {
  const c = loadConfig(baseEnv);
  assert.deepEqual([c.intervals.upstream, c.maxPendingFeeCoinsPerTick, c.upstreamSampleMint], [3600, 100, null]);
  assert.equal(loadConfig({ ...baseEnv, MAX_PENDING_FEE_COINS_PER_TICK: "0" }).maxPendingFeeCoinsPerTick, 0, "the figure can be turned off");
  assert.throws(() => loadConfig({ ...baseEnv, UPSTREAM_INTERVAL_SECS: "0" }), /UPSTREAM_INTERVAL_SECS/);
  assert.throws(() => loadConfig({ ...baseEnv, MAX_PENDING_FEE_COINS_PER_TICK: "-1" }), /MAX_PENDING_FEE_COINS_PER_TICK/);
  assert.throws(() => loadConfig({ ...baseEnv, UPSTREAM_SAMPLE_MINT: "not-an-address" }), /UPSTREAM_SAMPLE_MINT/);
  const mint = Keypair.generate().publicKey;
  assert.ok(loadConfig({ ...baseEnv, UPSTREAM_SAMPLE_MINT: mint.toBase58() }).upstreamSampleMint?.equals(mint));
  const d = describeConfig(loadConfig({ ...baseEnv, UPSTREAM_SAMPLE_MINT: mint.toBase58() }));
  assert.deepEqual([d.maxPendingFeeCoinsPerTick, d.upstreamSampleMint], [100, mint.toBase58()]);
  // ack-upstream needs the database and nothing else: no key, no RPC, no program id
  assert.deepEqual(loadDbConfig({ DATABASE_URL: "postgres://u@h/db" }), { databaseUrl: "postgres://u@h/db", databaseSsl: false });
  assert.deepEqual(loadDbConfig({ DATABASE_URL: "postgres://u@h/db", DATABASE_SSL: "true" }).databaseSsl, { rejectUnauthorized: true });
  assert.throws(() => loadDbConfig({}), /DATABASE_URL/);
});

// ---- ack-upstream's plan -----------------------------------------------------
test("ackPlan says what it would acknowledge, and nothing when there is nothing", () => {
  assert.deepEqual(ackPlan([]).lines, ["upstream_programs is empty: start the keeper once so its 'upstream' task reads pump.fun's programs, then run this again."]);
  assert.deepEqual(ackPlan(ackedRows()), { lines: [`${PUMP}: already acknowledged`, `${AMM}: already acknowledged`, `${FEES}: already acknowledged`], changes: 0 });
  const fresh = ackPlan([stored({ programId: PUMP, lastDeploySlot: 7n, dataHash: "a".repeat(64), configFingerprint: "cfg1" })]);
  assert.equal(fresh.changes, 1);
  assert.match(fresh.lines[0]!, /deploy slot none -> 7/);
  assert.match(fresh.lines[0]!, /program bytes none -> aaaaaaaaaaaa/);
  assert.match(fresh.lines[0]!, /settings none -> cfg1/);
});

// ---- the SQL the new writes send --------------------------------------------
function fakePool(answers: Record<string, any[]> = {}): PoolLike & { log: { text: string; params: unknown[] }[] } {
  const log: { text: string; params: unknown[] }[] = [];
  const query = async (text: string, params: unknown[] = []) => {
    log.push({ text, params });
    const key = Object.keys(answers).find((k) => text.includes(k));
    const rows = key ? answers[key]! : [];
    return { rows, rowCount: rows.length };
  };
  const client: Queryable & { release(): void } = { query, release: () => {} };
  return { log, query, connect: async () => client, end: async () => {} };
}

const trade = (over: Partial<TradeRecord> = {}): TradeRecord => ({
  mint: new PublicKey(1),
  signature: "sig",
  eventIndex: 0,
  slot: 10,
  blockTime: 1_700_000_000,
  venue: "curve",
  side: "buy",
  trader: new PublicKey(2),
  tokenAmount: 1_000n,
  quoteAmount: 500n,
  quoteMint: new PublicKey(3),
  feeProtocol: 9n,
  feeCreator: 4n,
  feeLp: 0n,
  feeBlock0: 7n,
  feeBuyback: 3n,
  priceNum: 1n,
  priceDen: 2n,
  marketCapAfter: 42n,
  ...over,
});

test("P0.10: a trade row carries fee_block0 and fee_buyback, copied from the event", async () => {
  const pool = fakePool();
  const repo = new PgRepo(pool);
  await repo.insertTrades("M", "curve", [trade(), trade({ signature: "sig2", side: "boost", trader: null, feeBlock0: 0n, feeBuyback: 11n })], "INBOX", { signature: "sig2", slot: 11 });
  const inserts = pool.log.filter((q) => q.text.includes("INSERT INTO trades"));
  assert.equal(inserts.length, 2);
  assert.match(inserts[0]!.text, /fee_block0, fee_buyback/);
  // one placeholder per column, and the two new values in order
  assert.equal(inserts[0]!.params.length, 18);
  assert.deepEqual(inserts[0]!.params.slice(15, 18), ["7", "3", false]);
  assert.deepEqual(inserts[1]!.params.slice(15, 18), ["0", "11", false]);
  // a row the venue already has is rewritten only when a figure from the same event differs
  assert.match(inserts[0]!.text, /ON CONFLICT \(signature, event_index\) DO UPDATE SET/);
  assert.match(inserts[0]!.text, /fee_block0 = EXCLUDED\.fee_block0, fee_buyback = EXCLUDED\.fee_buyback/);
  assert.match(inserts[0]!.text, /WHERE trades\.price IS DISTINCT FROM EXCLUDED\.price/);
  assert.match(inserts[0]!.text, /trades\.fee_buyback IS DISTINCT FROM EXCLUDED\.fee_buyback/);
  assert.ok(!/\bmint = EXCLUDED|signature = EXCLUDED|side = EXCLUDED|slot = EXCLUDED/.test(inserts[0]!.text), "what identifies a trade is never rewritten");
  assert.ok(pool.log.some((q) => q.text.includes("INSERT INTO trade_cursors")), "the cursor still moves");
});

test("P0.7: the pending-fee write is capped, round robin, and one statement", async () => {
  const pool = fakePool({ "SELECT mint FROM coins": [{ mint: "A" }, { mint: "B" }] });
  const repo = new PgRepo(pool);
  assert.deepEqual(await repo.pendingFeeCandidates(100), ["A", "B"]);
  assert.match(pool.log[0]!.text, /ORDER BY updated_at NULLS FIRST, mint LIMIT \$1/);
  assert.deepEqual(pool.log[0]!.params, [100]);
  assert.deepEqual(await repo.pendingFeeCandidates(0), [], "the figure can be turned off without a query");
  assert.equal(pool.log.length, 1);
  await repo.setPendingCreatorFees([{ mint: "A", amount: 123n }, { mint: "B", amount: 0n }]);
  const update = pool.log[1]!;
  assert.match(update.text, /UPDATE coins AS c SET pending_creator_fee = v\.amount::numeric, updated_at = now\(\)/);
  assert.deepEqual(update.params, [["A", "B"], ["123", "0"]]);
  await repo.setPendingCreatorFees([]);
  assert.equal(pool.log.length, 2, "nothing to write, nothing sent");
});

test("P0.12b: the upstream rows keep what a tick could not read, and ack copies last into acked", async () => {
  const row = {
    program_id: PUMP,
    last_deploy_slot: "1000",
    data_hash: "h",
    acked_deploy_slot: null,
    acked_data_hash: null,
    config_fingerprint: "cfg1",
    acked_config_fingerprint: null,
  };
  const pool = fakePool({ "FROM upstream_programs": [row] });
  const repo = new PgRepo(pool);
  assert.deepEqual(await repo.listUpstream(), [stored({ programId: PUMP, lastDeploySlot: 1000n, dataHash: "h", configFingerprint: "cfg1" })]);

  await repo.saveUpstream([
    { programId: PUMP, lastDeploySlot: 1001n, dataHash: "h2", configFingerprint: "cfg1", moved: true },
    { programId: AMM, lastDeploySlot: null, dataHash: null, configFingerprint: "cfg1", moved: false },
  ]);
  const upserts = pool.log.filter((q) => q.text.includes("INSERT INTO upstream_programs"));
  assert.equal(upserts.length, 2);
  assert.match(upserts[0]!.text, /COALESCE\(EXCLUDED\.last_deploy_slot, upstream_programs\.last_deploy_slot\)/);
  assert.match(upserts[0]!.text, /changed_at\s+= CASE WHEN \$5 THEN now\(\) ELSE upstream_programs\.changed_at END/);
  assert.match(upserts[0]!.text, /checked_at\s+= now\(\)/);
  assert.deepEqual(upserts[0]!.params, [PUMP, "1001", "h2", "cfg1", true]);
  assert.deepEqual(upserts[1]!.params, [AMM, null, null, "cfg1", false], "nothing read: the stored values stay");
  assert.ok(pool.log.some((q) => q.text === "BEGIN") && pool.log.some((q) => q.text === "COMMIT"), "one transaction");

  await repo.ackUpstream();
  const ack = pool.log.find((q) => q.text.startsWith("UPDATE upstream_programs SET acked_deploy_slot"));
  assert.ok(ack, "ack is one UPDATE");
  assert.match(ack!.text, /acked_data_hash = data_hash/);
  assert.match(ack!.text, /acked_config_fingerprint = config_fingerprint/);
  assert.deepEqual(ack!.params, []);
});
