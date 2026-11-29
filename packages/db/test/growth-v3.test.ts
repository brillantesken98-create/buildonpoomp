// 0005_growth_v3.sql against a real Postgres. Runs when TEST_DATABASE_URL is
// set (bash scripts/with-test-db.sh npm --prefix packages/db test); skipped otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { loadMigrations, migrate } from "../migrate.ts";

const url = process.env.TEST_DATABASE_URL;
const here = path.dirname(fileURLToPath(import.meta.url));
const skip = url ? false : "TEST_DATABASE_URL not set";
const all = loadMigrations(path.resolve(here, ".."));
const V3 = "0005_growth_v3";

const OLD_KINDS = ["collect", "buyback_burn", "pay_creator", "pay_platform", "reward_claim", "dev_claim", "graduated", "milestone", "reserve_release", "detached", "other"];
const NEW_KINDS = ["stalled_release", "dev_stall_burn", "dev_release", "trial", "held_share"];

/** A fresh database for one test, dropped afterwards. */
async function withDb(fn: (c: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `bop_v3_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: u.toString() });
  await client.connect();
  try {
    await fn(client);
  } finally {
    await client.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
}

const COIN = `INSERT INTO coins (mint, vault, inbox, launcher, creator_wallet, platform_fee_bps, buyback_bps, holders_bps, creator_bps, buyback_max_spend_lamports, buyback_min_interval_secs, buyback_max_slippage_bps, created_at)
  VALUES ($1, $1 || 'v', $1 || 'i', 'L', 'C', 100, 5000, 3000, 2000, 1000, 60, 300, now())`;
const EVENT = "INSERT INTO vault_events (mint, signature, event_index, event_name, kind, slot, data) VALUES ($1, $2, 0, 'X', $3, 1, '{}')";
const TRADE = `INSERT INTO trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after)
  VALUES ($1, $2, 0, $3, now(), 'curve', $4, $5, $6, 1, 1, 1)`;

async function columns(c: pg.Client, table: string): Promise<Map<string, { type: string; nullable: boolean; def: string | null }>> {
  const r = await c.query("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [table]);
  return new Map(r.rows.map((x) => [String(x.column_name), { type: String(x.data_type), nullable: x.is_nullable === "YES", def: x.column_default === null ? null : String(x.column_default) }]));
}

test("the migration files are 0000 to 0005, in order, and 0005 is the last", () => {
  assert.deepEqual(all.map((m) => m.version), ["0000_schema", "0001_coin_metadata", "0002_metadata_limits", "0003_vault_v2", "0004_trades", V3]);
});

test("0005 text: nothing that was cut or ruled out is created", () => {
  // comments say what is left out, so look at the statements only
  const sql = all.find((m) => m.version === V3)!.sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
  for (const banned of ["partner", "referr", "click", "visit", "carry_", "early_list", "in_list", "claim_key", "claim_link", "secret", "lottery", "points", "presale"]) {
    assert.ok(!sql.includes(banned), `0005 must not create anything named like "${banned}"`);
  }
  assert.ok(!/\bdrop\s+(table|column)\b/.test(sql), "0005 is additive: it drops no table and no column");
  assert.ok(!/\b(delete\s+from|update\s+\w+\s+set|truncate)\b/.test(sql), "0005 rewrites no row");
});

test("0001 to 0005 apply on an empty database, twice in a row, and 0005 can be piped in again by hand", { skip }, async () => {
  await withDb(async (c) => {
    const first = await migrate(c, all);
    assert.deepEqual(first.applied, all.map((m) => m.version));
    const second = await migrate(c, all);
    assert.deepEqual(second.applied, []);
    assert.deepEqual(second.alreadyApplied, all.map((m) => m.version));
    const snapshot = async () =>
      (await c.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2")).rows;
    const constraints = async () =>
      (await c.query("SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2")).rows;
    const before = [await snapshot(), await constraints()];
    const v3 = all.find((m) => m.version === V3)!;
    await c.query(v3.sql);
    await c.query(v3.sql);
    assert.deepEqual([await snapshot(), await constraints()], before, "running 0005 again changes nothing");
    // schema.sql by hand after everything else still works too
    await c.query(all[0]!.sql);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0]!.n, all.length);
  });
});

test("rows written before 0005 stay valid and read as every new rule off", { skip }, async () => {
  await withDb(async (c) => {
    const upTo4 = all.filter((m) => m.version !== V3);
    await migrate(c, upTo4);
    await c.query(COIN, ["oldMint"]);
    for (const [i, kind] of OLD_KINDS.entries()) await c.query(EVENT, ["oldMint", `oldsig${i}`, kind]);
    await c.query(TRADE, ["oldMint", "oldtrade", 5, "buy", "W", 1000]);
    await c.query("INSERT INTO reward_epochs (mint, asset, epoch_id, epoch_address, merkle_root, total_lamports, num_leaves, claim_window_secs, snapshot_slot) VALUES ('oldMint', 0, 0, 'E', $1, 1, 1, 1, 1)", ["ab".repeat(32)]);
    await c.query("INSERT INTO team_members (mint, idx, wallet, bps) VALUES ('oldMint', 0, 'C', 10000)");
    const counts = async () => (await c.query("SELECT (SELECT count(*) FROM coins)::int AS coins, (SELECT count(*) FROM vault_events)::int AS events, (SELECT count(*) FROM trades)::int AS trades, (SELECT count(*) FROM reward_epochs)::int AS epochs")).rows[0];
    const had = await counts();

    const r = await migrate(c, all);
    assert.deepEqual(r.applied, [V3]);
    assert.deepEqual(await counts(), had, "no row was lost");

    const coin = (await c.query(`SELECT pending_creator_fee::text, rewards_stall_secs::text, rewards_due_since, stall_anchor, created_slot, created_slot_source, sniper_window_slots,
      early_collected_at, trial_secs, trial_state, trial_end, trial_escrow_lamports::text, dev_vest_start, held_expired FROM coins WHERE mint = 'oldMint'`)).rows[0];
    assert.deepEqual(coin, {
      pending_creator_fee: "0", rewards_stall_secs: "0", rewards_due_since: null, stall_anchor: null, created_slot: null, created_slot_source: null, sniper_window_slots: 0,
      early_collected_at: null, trial_secs: 0, trial_state: 0, trial_end: null, trial_escrow_lamports: "0", dev_vest_start: 0, held_expired: 0,
    });
    const trade = (await c.query("SELECT fee_block0::text, fee_buyback::text, fee_protocol::text FROM trades WHERE signature = 'oldtrade'")).rows[0];
    assert.deepEqual(trade, { fee_block0: "0", fee_buyback: "0", fee_protocol: "0" });
    assert.equal((await c.query("SELECT count(*)::int AS n FROM vault_events WHERE fee_payer IS NULL")).rows[0]!.n, OLD_KINDS.length, "old events have no sender, not a guessed one");
    assert.equal((await c.query("SELECT reset_signature FROM reward_epochs WHERE mint = 'oldMint'")).rows[0]!.reset_signature, null);
    // the old insert statements (no new column named) still work
    await c.query(COIN, ["oldStyleMint"]);
    await c.query(EVENT, ["oldMint", "oldsig-after", "collect"]);
    await c.query(TRADE, ["oldMint", "oldtrade-after", 6, "sell", "W", 10]);
    // and the candles view was not touched
    assert.equal((await c.query("SELECT trades FROM candles_1m WHERE mint = 'oldMint'")).rows[0]!.trades, 2);
  });
});

test("vault_events.kind: the old kinds plus the five new ones, nothing else", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    await c.query(COIN, ["m"]);
    for (const [i, kind] of [...OLD_KINDS, ...NEW_KINDS].entries()) await c.query(EVENT, ["m", `sig${i}`, kind]);
    for (const bad of ["nonsense", "", "Trial", "stall", "partner_paid", "tip"]) {
      await assert.rejects(c.query(EVENT, ["m", `bad-${bad}`, bad]), /vault_events_kind_check/, `kind "${bad}" is refused`);
    }
    await assert.rejects(c.query("INSERT INTO vault_events (mint, signature, event_index, event_name, kind, slot, data) VALUES ('m', 'nullkind', 0, 'X', NULL, 1, '{}')"), /not-null|null value/);
    const def = String((await c.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'vault_events_kind_check'")).rows[0]!.def);
    const listed = [...def.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(listed, [...OLD_KINDS, ...NEW_KINDS].sort());
    assert.equal((await c.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'vault_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%kind%'")).rows[0]!.n, 1, "one kind check, not two");
    // the sender column
    await c.query("UPDATE vault_events SET fee_payer = 'SomeWallet' WHERE signature = 'sig0'");
  });
});

test("trades has the four columns the counted buys query needs, plus the two new fee columns", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const cols = await columns(c, "trades");
    assert.deepEqual({ ...cols.get("trader") }, { type: "text", nullable: true, def: null }, "wallet");
    assert.deepEqual({ type: cols.get("side")?.type, nullable: cols.get("side")?.nullable }, { type: "text", nullable: false }, "side");
    assert.deepEqual({ type: cols.get("token_amount")?.type, nullable: cols.get("token_amount")?.nullable }, { type: "numeric", nullable: false }, "token amount");
    assert.deepEqual({ type: cols.get("slot")?.type, nullable: cols.get("slot")?.nullable }, { type: "bigint", nullable: false }, "slot");
    for (const fee of ["fee_block0", "fee_buyback"]) assert.deepEqual({ ...cols.get(fee) }, { type: "numeric", nullable: false, def: "0" }, fee);

    // the query itself: what each wallet bought and sold after the window's last slot
    await c.query(COIN, ["m"]);
    await c.query("UPDATE coins SET created_slot = 100, created_slot_source = 'curve', sniper_window_slots = 3 WHERE mint = 'm'");
    await c.query(TRADE, ["m", "a", 100, "buy", "early", 500]); // in the window
    await c.query(TRADE, ["m", "b", 102, "buy", "early", 500]); // last window slot
    await c.query(TRADE, ["m", "c", 103, "buy", "early", 70]); // first slot after it
    await c.query(TRADE, ["m", "d", 104, "sell", "early", 20]);
    await c.query(TRADE, ["m", "e", 150, "buy", "late", "18446744073709551615"]);
    await c.query(TRADE, ["m", "f", 151, "boost", null, 9]); // no trader, never counted
    const rows = (await c.query(
      `SELECT trader, coalesce(sum(token_amount) FILTER (WHERE side = 'buy'), 0)::text AS bought, coalesce(sum(token_amount) FILTER (WHERE side = 'sell'), 0)::text AS sold
         FROM trades WHERE mint = $1 AND slot > (SELECT created_slot + sniper_window_slots - 1 FROM coins WHERE mint = $1) AND side IN ('buy', 'sell') AND trader IS NOT NULL
        GROUP BY trader ORDER BY trader`,
      ["m"],
    )).rows;
    assert.deepEqual(rows, [
      { trader: "early", bought: "70", sold: "20" },
      { trader: "late", bought: "18446744073709551615", sold: "0" },
    ]);
    await c.query("UPDATE trades SET fee_block0 = 18446744073709551615, fee_buyback = 7 WHERE signature = 'a'");
    await assert.rejects(c.query("UPDATE trades SET fee_block0 = NULL WHERE signature = 'a'"), /not-null|null value/);
  });
});

test("new tables and columns: shapes, keys and the checks that protect the data", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    await c.query(COIN, ["m"]);

    // coins: the checks on the new columns
    await assert.rejects(c.query("UPDATE coins SET created_slot_source = 'guess' WHERE mint = 'm'"), /check/i);
    await c.query("UPDATE coins SET created_slot = 12345678901, created_slot_source = 'create_tx' WHERE mint = 'm'");
    await assert.rejects(c.query("UPDATE coins SET trial_state = 5 WHERE mint = 'm'"), /check/i);
    await assert.rejects(c.query("UPDATE coins SET dev_vest_start = 2 WHERE mint = 'm'"), /check/i);
    await assert.rejects(c.query("UPDATE coins SET held_expired = 256 WHERE mint = 'm'"), /check/i);
    await assert.rejects(c.query("UPDATE coins SET sniper_window_slots = 256 WHERE mint = 'm'"), /check/i);
    await c.query(`UPDATE coins SET pending_creator_fee = 18446744073709551615, rewards_stall_secs = 2592000, rewards_due_since = now(), stall_anchor = now(), sniper_window_slots = 255,
      early_collected_at = now(), trial_secs = 604800, trial_state = 4, trial_end = now(), trial_escrow_lamports = 18446744073709551615, dev_vest_start = 1, held_expired = 255 WHERE mint = 'm'`);

    // upstream_programs: one row per program, a full u64 slot fits, the keeper's upsert works
    const up = `INSERT INTO upstream_programs (program_id, last_deploy_slot, data_hash, config_fingerprint) VALUES ($1, $2, $3, $4)
      ON CONFLICT (program_id) DO UPDATE SET last_deploy_slot = EXCLUDED.last_deploy_slot, data_hash = EXCLUDED.data_hash, config_fingerprint = EXCLUDED.config_fingerprint, checked_at = now()`;
    await c.query(up, ["P1", "18446744073709551615", "h1", "f1"]);
    await c.query(up, ["P1", "5", "h2", "f2"]);
    const p = (await c.query("SELECT last_deploy_slot::text, data_hash, acked_deploy_slot, acked_data_hash, config_fingerprint, acked_config_fingerprint, changed_at, first_seen_at IS NOT NULL AS seen FROM upstream_programs")).rows;
    assert.deepEqual(p, [{ last_deploy_slot: "5", data_hash: "h2", acked_deploy_slot: null, acked_data_hash: null, config_fingerprint: "f2", acked_config_fingerprint: null, changed_at: null, seen: true }]);

    // keeper_heartbeat: one row per task
    const hb = "INSERT INTO keeper_heartbeat (task, keeper, last_started_at) VALUES ($1, $2, now()) ON CONFLICT (task) DO UPDATE SET keeper = EXCLUDED.keeper, last_started_at = now()";
    await c.query(hb, ["collect", "K1"]);
    await c.query(hb, ["collect", "K2"]);
    assert.deepEqual((await c.query("SELECT task, keeper, last_ok_at, last_error FROM keeper_heartbeat")).rows, [{ task: "collect", keeper: "K2", last_ok_at: null, last_error: null }]);
    await assert.rejects(c.query("INSERT INTO keeper_heartbeat (task) VALUES ('x')"), /not-null|null value/);

    // platform_state and its history
    await c.query(`INSERT INTO platform_state (program_id, admin, guardian, rewards_authority, treasury, platform_fee_bps, min_claim_window_secs, allowed_quote_kinds, read_slot)
      VALUES ('PROG', 'A', 'G', 'R', 'T', 100, 86400, 3, 9)`);
    const ps = (await c.query("SELECT pending_admin, upgrade_authority, upgrade_authority_known, program_last_deployed_slot, key_kinds FROM platform_state")).rows[0];
    assert.deepEqual(ps, { pending_admin: null, upgrade_authority: null, upgrade_authority_known: false, program_last_deployed_slot: null, key_kinds: {} });
    await assert.rejects(c.query("INSERT INTO platform_state (program_id, admin, guardian, rewards_authority, treasury, platform_fee_bps, min_claim_window_secs, allowed_quote_kinds, read_slot) VALUES ('PROG', 'A', 'G', 'R', 'T', 100, 1, 1, 1)"), /duplicate key/);
    await c.query("INSERT INTO platform_key_changes (program_id, role, old_address, new_address, seen_slot) VALUES ('PROG', 'guardian', 'G', 'G2', 10), ('PROG', 'guardian', 'G2', 'G3', 11)");
    assert.deepEqual((await c.query("SELECT new_address FROM platform_key_changes WHERE program_id = 'PROG' ORDER BY seen_slot DESC, id DESC")).rows.map((r) => r.new_address), ["G3", "G2"]);

    // reward_epochs.reset_signature
    await c.query("INSERT INTO reward_epochs (mint, asset, epoch_id, epoch_address, merkle_root, total_lamports, num_leaves, claim_window_secs, snapshot_slot, reset_signature) VALUES ('m', 0, 0, 'E', $1, 1, 1, 1, 1, 'resetSig')", ["ab".repeat(32)]);

    // early_buyers: one row per coin and wallet, no list bookkeeping
    const eb = "INSERT INTO early_buyers (mint, wallet, first_slot, slot_offset, first_signature, tokens, buys) VALUES ('m', $1, 100, $2, 's', 1000, 1)";
    await c.query(eb, ["w1", 0]);
    await c.query(eb, ["w2", 7]);
    await assert.rejects(c.query(eb, ["w1", 1]), /duplicate key/);
    await assert.rejects(c.query("INSERT INTO early_buyers (mint, wallet, first_slot, slot_offset, first_signature, tokens, buys) VALUES ('nope', 'w', 1, 0, 's', 1, 1)"), /foreign key/);
    const ebCols = await columns(c, "early_buyers");
    assert.deepEqual([...ebCols.keys()].sort(), ["buys", "first_signature", "first_slot", "mint", "same_tx_wallets", "slot_offset", "tokens", "wallet"]);
    await c.query("UPDATE coins SET sniper_window_slots = 3 WHERE mint = 'm'");
    const inRule = (await c.query("SELECT b.wallet FROM early_buyers b JOIN coins c USING (mint) WHERE b.mint = 'm' AND b.slot_offset < c.sniper_window_slots")).rows.map((r) => r.wallet);
    assert.deepEqual(inRule, ["w1"], "inside the coin's own rule is a comparison, not a stored flag");

    // early_files: one per coin
    await c.query("INSERT INTO early_files (mint, commitment, body) VALUES ('m', 'c1', '{}')");
    await assert.rejects(c.query("INSERT INTO early_files (mint, commitment, body) VALUES ('m', 'c2', '{}')"), /duplicate key/);

    // holder_stats: one row per coin, overwritten; the rule figures may be "not measured"
    const hs = `INSERT INTO holder_stats (mint, slot, taken_at, supply, holders, top10, top10_tokens, dev_lock_tokens, insider_tokens, launch_wallets, launch_same_tx, launch_bought, launch_held, sniper_wallets, sniper_bought, sniper_held)
      VALUES ('m', $1, now(), 1000000000000000, 0, '[]', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
      ON CONFLICT (mint) DO UPDATE SET slot = EXCLUDED.slot, taken_at = EXCLUDED.taken_at`;
    await c.query(hs, [1]);
    await c.query(hs, [2]);
    assert.deepEqual((await c.query("SELECT slot::text, holders, rule_wallets, rule_held, carried_held FROM holder_stats")).rows, [{ slot: "2", holders: 0, rule_wallets: null, rule_held: null, carried_held: null }]);

    // held_shares
    const held = "INSERT INTO held_shares (mint, idx, address, status, deadline) VALUES ($1, $2, 'H', $3, $4)";
    await c.query(held, ["m", 1, "open", new Date(Date.now() + 60_000)]);
    await c.query(held, ["m", 7, "open", new Date(Date.now() - 60_000)]);
    await assert.rejects(c.query(held, ["m", 1, "open", new Date()]), /duplicate key/);
    await assert.rejects(c.query(held, ["m", 8, "open", new Date()]), /check/i);
    await assert.rejects(c.query(held, ["m", -1, "open", new Date()]), /check/i);
    await assert.rejects(c.query(held, ["m", 2, "pending", new Date()]), /check/i);
    await assert.rejects(c.query(held, ["nope", 2, "open", new Date()]), /foreign key/);
    await assert.rejects(c.query("INSERT INTO held_shares (mint, idx, address, status) VALUES ('m', 3, 'H', 'open')"), /not-null|null value/);
    const due = (await c.query("SELECT idx FROM held_shares WHERE status = 'open' AND deadline <= now() ORDER BY deadline")).rows.map((r) => r.idx);
    assert.deepEqual(due, [7], "the expiry scan finds what is past its deadline");
    await c.query("UPDATE held_shares SET status = 'expired', expired_at = now(), moved_amount = 18446744073709551615, expire_signature = 'x' WHERE mint = 'm' AND idx = 7");
    await c.query("UPDATE held_shares SET status = 'claimed', wallet = 'W', claimed_at = now(), claim_signature = 'y' WHERE mint = 'm' AND idx = 1");
    const idx = String((await c.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'held_shares_open'")).rows[0]!.indexdef);
    assert.match(idx, /\(deadline\) WHERE \(status = 'open'/);
    const heldCols = [...(await columns(c, "held_shares")).keys()].sort();
    assert.deepEqual(heldCols, ["address", "claim_signature", "claimed_at", "deadline", "expire_signature", "expired_at", "idx", "mint", "moved_amount", "register_signature", "status", "updated_at", "wallet"], "no column holds a claim key or a link");
    // joined onto the team by idx
    await c.query("INSERT INTO team_members (mint, idx, wallet, bps) VALUES ('m', 0, 'C', 6000), ('m', 1, 'W', 4000)");
    const team = (await c.query("SELECT t.idx, h.status FROM team_members t LEFT JOIN held_shares h USING (mint, idx) WHERE t.mint = 'm' ORDER BY t.idx")).rows;
    assert.deepEqual(team, [{ idx: 0, status: null }, { idx: 1, status: "claimed" }]);

    // a coin's rows go with the coin, like every other per-coin table
    await c.query("DELETE FROM coins WHERE mint = 'm'");
    const left = (await c.query("SELECT (SELECT count(*) FROM early_buyers)::int AS a, (SELECT count(*) FROM early_files)::int AS b, (SELECT count(*) FROM holder_stats)::int AS c, (SELECT count(*) FROM held_shares)::int AS d")).rows[0];
    assert.deepEqual(left, { a: 0, b: 0, c: 0, d: 0 });
  });
});

test("nothing that was cut exists in the migrated database", { skip }, async () => {
  await withDb(async (c) => {
    await migrate(c, all);
    const names = (await c.query("SELECT table_name || '.' || column_name AS n FROM information_schema.columns WHERE table_schema = 'public'")).rows.map((r) => String(r.n));
    for (const banned of [/partner/, /referr/, /click/, /visit/, /^carry_/, /early_list/, /\.in_list$/, /claim_key/, /claim_link/, /last_reward_claim_at/, /total_rewards_stall_released/, /trial_dest/, /total_trial_escrowed/]) {
      assert.deepEqual(names.filter((n) => banned.test(n)), [], `nothing matches ${banned}`);
    }
  });
});
