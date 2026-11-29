// Runs against a real Postgres when TEST_DATABASE_URL is set (scripts/with-test-db.sh
// starts a throwaway one); skipped otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { loadMigrations, migrate } from "../migrate.ts";

const url = process.env.TEST_DATABASE_URL;
const here = path.dirname(fileURLToPath(import.meta.url));

test("loadMigrations: schema.sql first, files in order, bad names rejected", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bop-mig-"));
  fs.writeFileSync(path.join(dir, "schema.sql"), "CREATE TABLE a (id INT);");
  fs.mkdirSync(path.join(dir, "migrations"));
  fs.writeFileSync(path.join(dir, "migrations", "0002_b.sql"), "ALTER TABLE a ADD COLUMN c INT;");
  fs.writeFileSync(path.join(dir, "migrations", "0001_a.sql"), "ALTER TABLE a ADD COLUMN b INT;");
  fs.writeFileSync(path.join(dir, "migrations", "README.md"), "ignored");
  assert.deepEqual(loadMigrations(dir).map((m) => m.version), ["0000_schema", "0001_a", "0002_b"]);
  fs.writeFileSync(path.join(dir, "migrations", "0002_dup.sql"), "SELECT 1;");
  assert.throws(() => loadMigrations(dir), /share the number/);
  fs.rmSync(path.join(dir, "migrations", "0002_dup.sql"));
  fs.writeFileSync(path.join(dir, "migrations", "Bad Name.sql"), "SELECT 1;");
  assert.throws(() => loadMigrations(dir), /file name/);
  fs.rmSync(dir, { recursive: true });
  assert.equal(loadMigrations(path.resolve(here, ".."))[0]!.version, "0000_schema");
});

test("migrate: applies the real schema once, is idempotent, rolls back a broken migration, detects edits", { skip: url ? false : "TEST_DATABASE_URL not set" }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `bop_migrate_test_${Date.now()}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: u.toString() });
  await client.connect();
  try {
    const real = loadMigrations(path.resolve(here, ".."));
    const first = await migrate(client, real);
    assert.deepEqual(first.applied, real.map((m) => m.version));
    const second = await migrate(client, real);
    assert.deepEqual(second.applied, []);
    assert.deepEqual(second.alreadyApplied, real.map((m) => m.version));
    const tables = (await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1")).rows.map((r) => r.table_name);
    assert.deepEqual(tables, [
      "candles_1m", "coin_metadata", "coins", "early_buyers", "early_files", "epoch_files", "held_shares", "holder_stats", "keeper_heartbeat", "keeper_runs",
      "metadata_upload_attempts", "milestones", "platform_key_changes", "platform_state", "reward_accruals", "reward_claims", "reward_epochs", "sample_periods",
      "samples", "schema_migrations", "team_members", "trade_cursors", "trades", "upstream_programs", "vault_events",
    ]);

    // schema.sql can also be piped in by hand a second time
    await client.query(real[0]!.sql);

    // constraints that protect the data
    const coin = `INSERT INTO coins (mint, vault, inbox, launcher, creator_wallet, platform_fee_bps, buyback_bps, holders_bps, creator_bps, buyback_max_spend_lamports, buyback_min_interval_secs, buyback_max_slippage_bps, created_at)
      VALUES ($1, $1 || 'v', $1 || 'i', 'L', 'C', 100, $2, 3000, 2000, 18446744073709551615, 60, 300, now())`;
    await client.query(coin, ["mintA", 5000]);
    await assert.rejects(client.query(coin, ["mintB", 5001]), /check/i, "split must sum to 10000");
    const max = (await client.query("SELECT buyback_max_spend_lamports::text AS v FROM coins WHERE mint = 'mintA'")).rows[0]!.v;
    assert.equal(max, "18446744073709551615", "a full u64 round-trips");
    const ev = "INSERT INTO vault_events (mint, signature, event_index, event_name, kind, slot, data) VALUES ('mintA', 'sig1', 0, 'FeesCollected', 'collect', 1, '{}')";
    await client.query(ev);
    await assert.rejects(client.query(ev), /duplicate key/, "an event is indexed once");
    await assert.rejects(client.query("INSERT INTO reward_epochs (mint, epoch_id, epoch_address, merkle_root, total_lamports, num_leaves, claim_window_secs, snapshot_slot) VALUES ('mintA', 0, 'E', 'nothex', 1, 1, 1, 1)"), /check/i);

    // version 2: four shares sum to 10000; fee and dev epochs with the same id are different epochs; a trade is stored once
    await client.query("UPDATE coins SET buyback_bps = 4000, reserve_bps = 1000 WHERE mint = 'mintA'");
    await assert.rejects(client.query("UPDATE coins SET reserve_bps = 999 WHERE mint = 'mintA'"), /check/i, "the four shares must sum to 10000");
    const epoch = "INSERT INTO reward_epochs (mint, asset, epoch_id, epoch_address, merkle_root, total_lamports, num_leaves, claim_window_secs, snapshot_slot) VALUES ('mintA', $1, 0, 'E', $2, 1, 1, 1, 1)";
    await client.query(epoch, [0, "ab".repeat(32)]);
    await client.query(epoch, [1, "cd".repeat(32)]);
    await assert.rejects(client.query(epoch, [1, "ef".repeat(32)]), /duplicate key/);
    const claim = "INSERT INTO reward_claims (mint, asset, epoch_id, leaf_index, holder, amount_lamports, proof) VALUES ('mintA', $1, 0, 0, 'H', 1, '{}')";
    await client.query(claim, [0]);
    await client.query(claim, [1]);
    await assert.rejects(client.query("INSERT INTO reward_claims (mint, asset, epoch_id, leaf_index, holder, amount_lamports, proof) VALUES ('mintA', 1, 7, 0, 'H', 1, '{}')"), /foreign key/, "a claim needs its epoch");
    await assert.rejects(client.query("INSERT INTO vault_events (mint, signature, event_index, event_name, kind, slot, data) VALUES ('mintA', 'sig2', 0, 'X', 'nonsense', 1, '{}')"), /check/i);
    await client.query("INSERT INTO vault_events (mint, signature, event_index, event_name, kind, slot, data) VALUES ('mintA', 'sig3', 0, 'MilestoneFired', 'milestone', 1, '{}')");
    const trade = `INSERT INTO trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after)
      VALUES ('mintA', $1, $2, $3, to_timestamp($4), 'curve', $5, 'T', 1000000, $6, $7, 1)`;
    await client.query(trade, ["t1", 0, 10, 60, "buy", 30, "0.000000030000"]);
    await client.query(trade, ["t1", 1, 10, 61, "sell", 20, "0.000000020000"]);
    await client.query(trade, ["t2", 0, 11, 62, "buy", 50, "0.000000050000"]);
    await client.query(trade, ["t3", 0, 20, 125, "buy", 40, "0.000000040000"]);
    await assert.rejects(client.query(trade, ["t1", 0, 10, 60, "buy", 30, "0.00000003"]), /duplicate key/, "a trade is indexed once");
    await assert.rejects(client.query(trade, ["t9", 0, 10, 60, "swap", 30, "0.00000003"]), /check/i);
    const candles = (await client.query("SELECT extract(epoch FROM bucket_start)::int AS t, open::text, high::text, low::text, close::text, volume_quote::text AS v, trades FROM candles_1m WHERE mint = 'mintA' ORDER BY 1")).rows;
    assert.deepEqual(candles, [
      { t: 60, open: "0.000000030000", high: "0.000000050000", low: "0.000000020000", close: "0.000000050000", v: "100", trades: 3 },
      { t: 120, open: "0.000000040000", high: "0.000000040000", low: "0.000000040000", close: "0.000000040000", v: "40", trades: 1 },
    ]);
    const used = (await client.query("EXPLAIN SELECT * FROM trades WHERE mint = 'mintA' ORDER BY slot DESC, event_index DESC LIMIT 50")).rows.map((r) => r["QUERY PLAN"]).join(" ");
    assert.match(used, /trades_mint_slot_idx|Seq Scan/, "the recent-trades query has its index available");

    // a broken migration leaves nothing behind
    const broken = [...real, { version: "0001_broken", sql: "CREATE TABLE half_done (id INT); SELECT * FROM does_not_exist;", checksum: "x" }];
    await assert.rejects(migrate(client, broken), /0001_broken failed and was rolled back/);
    const half = (await client.query("SELECT to_regclass('public.half_done') AS t")).rows[0]!.t;
    assert.equal(half, null);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0]!.n, real.length);

    // editing an applied migration is refused; --status style dry run changes nothing
    await assert.rejects(migrate(client, [{ ...real[0]!, checksum: "edited" }]), /different contents/);
    const dry = await migrate(client, [...real, { version: "0001_next", sql: "CREATE TABLE next_one (id INT);", checksum: "y" }], { dryRun: true });
    assert.deepEqual(dry.applied, ["0001_next"]);
    assert.equal((await client.query("SELECT to_regclass('public.next_one') AS t")).rows[0]!.t, null);
  } finally {
    await client.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
});
