import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import bs58 from "bs58";
import { Keypair, PublicKey } from "@solana/web3.js";
import { PUMP_PROGRAM_ID, REWARDS_STALL_FLOOR_LAMPORTS, REWARDS_STALL_FLOOR_SEED_DIVISOR } from "@bop/sdk";
import { MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR, describeConfig, loadConfig, parseKeypair } from "../src/config.js";
import { startHealthServer } from "../src/health.js";
import { eventToRow } from "../src/keeper.js";
import { createLogger } from "../src/log.js";
import { anchorErrorCode } from "../src/chain.js";

const kp = Keypair.generate();
const secretJson = JSON.stringify([...kp.secretKey]);
const base = { RPC_URL: "http://127.0.0.1:8899", DATABASE_URL: "postgres://u@h/db", KEEPER_KEYPAIR: secretJson, BOP_VAULT_PROGRAM_ID: Keypair.generate().publicKey.toBase58() };

test("parseKeypair: JSON array, base58, file path; bad input never echoes the secret", () => {
  assert.ok(parseKeypair(secretJson, "K").publicKey.equals(kp.publicKey));
  assert.ok(parseKeypair(bs58.encode(kp.secretKey), "K").publicKey.equals(kp.publicKey));
  assert.ok(parseKeypair("/keys/keeper.json", "K", (p) => (p === "/keys/keeper.json" ? secretJson : "")).publicKey.equals(kp.publicKey));
  for (const bad of ["", "nope", "[1,2,3]", bs58.encode(kp.secretKey.slice(0, 32)), '["a"]']) {
    assert.throws(() => parseKeypair(bad, "KEEPER_KEYPAIR"), (e: Error) => /KEEPER_KEYPAIR/.test(e.message) && (bad.length < 8 || !e.message.includes(bad)));
  }
});

test("loadConfig: defaults, required values, validation", () => {
  const c = loadConfig(base);
  assert.equal(c.dryRun, false);
  assert.ok(c.rewardsKey.publicKey.equals(c.keeper.publicKey), "rewards key defaults to the keeper key");
  assert.equal(c.intervals.buyback, 20);
  assert.equal(c.rewardsClaimDelaySecs, 86_400);
  // version 2 defaults: production values of the program's own clocks, sampling every six hours or so, readings 40 to 80 s apart
  assert.deepEqual([c.intervals.trades, c.intervals.sampling, c.intervals.milestones], [10, 20, 15]);
  assert.equal(c.trialCommitWindowSecs, 14 * 86_400, "the production collect window of a hold");
  assert.equal(loadConfig({ ...base, TRIAL_COMMIT_WINDOW_SECS: "8" }).trialCommitWindowSecs, 8);
  assert.throws(() => loadConfig({ ...base, TRIAL_COMMIT_WINDOW_SECS: "0" }), /TRIAL_COMMIT_WINDOW_SECS/);
  assert.deepEqual([c.latchFallbackSecs, c.rearmCooldownSecs, c.samplePeriodSlots, c.minWindowSamples, c.sampleLateSlots, c.observeMinDelaySecs, c.observeMaxDelaySecs, c.confirmPollMs, c.tokenQuoteThresholdDivisor], [3600, 900, 54_000, 8, 150, 40, 80, 400, 3000n]);
  assert.throws(() => loadConfig({ ...base, SAMPLE_PERIOD_SLOTS: "432001" }), /SAMPLE_PERIOD_SLOTS/);
  assert.throws(() => loadConfig({ ...base, SAMPLE_PERIOD_SLOTS: "7" }), /SAMPLE_PERIOD_SLOTS/);
  assert.throws(() => loadConfig({ ...base, OBSERVE_MIN_DELAY_SECS: "90" }), /OBSERVE_MAX_DELAY_SECS/);
  assert.throws(() => loadConfig({ ...base, TOKEN_QUOTE_THRESHOLD_DIVISOR: "0" }), /TOKEN_QUOTE_THRESHOLD_DIVISOR/);
  assert.throws(() => loadConfig({ ...base, SAMPLE_MASTER_SECRET: "short" }), /SAMPLE_MASTER_SECRET/);
  // the sampling secret: derived from the rewards key unless one is configured; stable; never the key itself
  assert.equal(c.sampleMasterSecret.length, 32);
  assert.deepEqual(loadConfig(base).sampleMasterSecret, c.sampleMasterSecret, "the same rewards key always gives the same secret");
  assert.notDeepEqual(loadConfig({ ...base, REWARDS_KEYPAIR: bs58.encode(Keypair.generate().secretKey) }).sampleMasterSecret, c.sampleMasterSecret);
  const own = loadConfig({ ...base, SAMPLE_MASTER_SECRET: "x".repeat(40) }).sampleMasterSecret;
  assert.notDeepEqual(own, c.sampleMasterSecret);
  assert.deepEqual(loadConfig({ ...base, SAMPLE_MASTER_SECRET: "x".repeat(40), REWARDS_KEYPAIR: bs58.encode(Keypair.generate().secretKey) }).sampleMasterSecret, own, "a configured secret does not depend on the rewards key");
  assert.ok(!Buffer.from(kp.secretKey).includes(Buffer.from(c.sampleMasterSecret)));
  assert.equal(c.port, 8080);
  assert.equal(c.databaseSsl, false);
  assert.deepEqual(loadConfig({ ...base, DATABASE_SSL: "true" }).databaseSsl, { rejectUnauthorized: true }, "TLS verifies the certificate unless told otherwise");
  assert.deepEqual(loadConfig({ ...base, DATABASE_SSL: "true", DATABASE_SSL_REJECT_UNAUTHORIZED: "false" }).databaseSsl, { rejectUnauthorized: false });
  for (const missing of ["RPC_URL", "DATABASE_URL", "KEEPER_KEYPAIR", "BOP_VAULT_PROGRAM_ID"]) {
    assert.throws(() => loadConfig({ ...base, [missing]: "" }), new RegExp(missing));
  }
  assert.equal(loadConfig({ ...base, DATABASE_URL: "", DRY_RUN: "true" }).databaseUrl, null, "DRY_RUN works without a database");
  assert.throws(() => loadConfig({ ...base, RPC_URL: "ftp://x" }), /RPC_URL/);
  assert.throws(() => loadConfig({ ...base, DRY_RUN: "maybe" }), /DRY_RUN/);
  assert.throws(() => loadConfig({ ...base, BUYBACK_INTERVAL_SECS: "0" }), /BUYBACK_INTERVAL_SECS/);
  assert.throws(() => loadConfig({ ...base, BUYBACK_SLIPPAGE_BPS: "1001" }), /BUYBACK_SLIPPAGE_BPS/);
  assert.throws(() => loadConfig({ ...base, MIN_PAYOUT_LAMPORTS: "1000" }), /MIN_PAYOUT_LAMPORTS/, "a payout below the rent minimum cannot land on an empty wallet");
  assert.throws(() => loadConfig({ ...base, MIN_COLLECT_LAMPORTS: "1.5" }), /MIN_COLLECT_LAMPORTS/);
  assert.throws(() => loadConfig({ ...base, EXCLUDED_HOLDERS: "abc" }), /EXCLUDED_HOLDERS/);
  assert.throws(() => loadConfig({ ...base, LOG_LEVEL: "loud" }), /LOG_LEVEL/);
  const other = Keypair.generate();
  assert.ok(loadConfig({ ...base, REWARDS_KEYPAIR: bs58.encode(other.secretKey) }).rewardsKey.publicKey.equals(other.publicKey));
});

test("loadConfig: pump.fun's program ids can be stated but not changed", () => {
  assert.doesNotThrow(() => loadConfig({ ...base, PUMP_PROGRAM_ID: PUMP_PROGRAM_ID.toBase58() }));
  assert.throws(() => loadConfig({ ...base, PUMP_PROGRAM_ID: Keypair.generate().publicKey.toBase58() }), /cannot be changed/);
  assert.throws(() => loadConfig({ ...base, PUMP_AMM_PROGRAM_ID: PUMP_PROGRAM_ID.toBase58() }), /cannot be changed/);
});

test("describeConfig and the logger never print secrets", () => {
  const c = loadConfig({ ...base, RPC_URL: "https://rpc.example.invalid/v1/SECRET-API-KEY?token=abc", DATABASE_URL: "postgres://user:hunter2@db/x", SAMPLE_MASTER_SECRET: "sampling-secret-sampling-secret-123" });
  const lines: string[] = [];
  const log = createLogger("debug", { service: "t" }, (l) => lines.push(l));
  log.info("starting", describeConfig(c));
  log.child({ mint: new PublicKey(1) }).warn("x", { lamports: 12n, err: new Error("boom") });
  log.debug("d");
  const text = lines.join("\n");
  assert.ok(!text.includes("SECRET-API-KEY") && !text.includes("hunter2") && !text.includes(bs58.encode(kp.secretKey)) && !text.includes(secretJson));
  assert.ok(!text.includes("sampling-secret") && !text.includes(Buffer.from(c.sampleMasterSecret).toString("hex")) && !/sampleMasterSecret/.test(text), "the sampling secret is never described");
  assert.ok(text.includes("rpc.example.invalid") && text.includes(kp.publicKey.toBase58()));
  const rec = JSON.parse(lines[1]!);
  assert.deepEqual([rec.level, rec.service, rec.lamports, rec.err.message, rec.mint], ["warn", "t", "12", "boom", new PublicKey(1).toBase58()]);
  const quiet: string[] = [];
  createLogger("warn", {}, (l) => quiet.push(l)).info("hidden");
  assert.equal(quiet.length, 0);
});

test("eventToRow: kinds and amounts for the indexed tables", () => {
  const mint = Keypair.generate().publicKey;
  const b = eventToRow({ name: "BuybackBurned", index: 2, data: { mint, quoteSpent: 150_000_000n, tokensBought: 5n, tokensBurned: 5n, onAmm: false } }, "sig", 10, 1700000000);
  assert.deepEqual([b.kind, b.lamports, b.tokensBought, b.tokensBurned, b.eventIndex, b.data.quoteSpent, b.data.mint], ["buyback_burn", 150_000_000n, 5n, 5n, 2, "150000000", mint.toBase58()]);
  assert.deepEqual([eventToRow({ name: "FeesCollected", index: 0, data: { amount: 7n } }, "s", 1, null).kind, eventToRow({ name: "FeesCollected", index: 0, data: { amount: 7n } }, "s", 1, null).lamports], ["collect", 7n]);
  // version 2: a team payout is the old creator payout, per member
  const t = eventToRow({ name: "TeamMemberPaid", index: 0, data: { index: 2, wallet: mint, amount: 9n } }, "s", 1, null);
  assert.deepEqual([t.kind, t.lamports, t.data.index, t.data.wallet], ["pay_creator", 9n, 2, mint.toBase58()]);
  assert.equal(eventToRow({ name: "PlatformPaid", index: 0, data: { amount: 1n } }, "s", 1, null).kind, "pay_platform");
  assert.equal(eventToRow({ name: "RewardClaimed", index: 0, data: { amount: 1n } }, "s", 1, null).kind, "reward_claim");
  // dev tokens are coins, not quote: no amount in the quote column
  assert.deepEqual([eventToRow({ name: "DevTokensClaimed", index: 0, data: { amount: 5n } }, "s", 1, null).kind, eventToRow({ name: "DevTokensClaimed", index: 0, data: { amount: 5n } }, "s", 1, null).lamports], ["dev_claim", null]);
  assert.deepEqual([eventToRow({ name: "DevEpochExpired", index: 0, data: { burned: 4n } }, "s", 1, null).kind, eventToRow({ name: "DevEpochExpired", index: 0, data: { burned: 4n } }, "s", 1, null).tokensBurned], ["other", 4n]);
  assert.equal(eventToRow({ name: "Graduated", index: 0, data: { via: 0 } }, "s", 1, null).kind, "graduated");
  for (const n of ["MilestoneArmed", "MilestoneConfirmed", "MilestoneDisarmed", "MilestoneFired"]) assert.equal(eventToRow({ name: n, index: 0, data: {} }, "s", 1, null).kind, "milestone");
  assert.deepEqual([eventToRow({ name: "ReserveReleased", index: 0, data: { amount: 3n } }, "s", 1, null).kind, eventToRow({ name: "ReserveReleased", index: 0, data: { amount: 3n } }, "s", 1, null).lamports], ["reserve_release", 3n]);
  assert.equal(eventToRow({ name: "VaultDetached", index: 0, data: {} }, "s", 1, null).kind, "detached");
  const nested = eventToRow({ name: "RulesUpdated", index: 0, data: { splits: [{ buybackBps: 1, reserveBps: 2 }], team: [{ wallet: mint, bps: 10_000 }] } }, "s", 1, null);
  assert.deepEqual(nested.data, { splits: [{ buybackBps: 1, reserveBps: 2 }], team: [{ wallet: mint.toBase58(), bps: 10_000 }] });
  const o = eventToRow({ name: "RewardsEpochPosted", index: 0, data: { merkleRoot: Uint8Array.from([1, 255]) } }, "s", 1, null);
  assert.deepEqual([o.kind, o.lamports, o.data.merkleRoot], ["other", null, "01ff"]);
  assert.equal(anchorErrorCode(["Program log: AnchorError occurred. Error Code: BuybackTooSoon. Error Number: 6020."]), "BuybackTooSoon");
  assert.equal(anchorErrorCode(["Program log: hi"]), null);
});

test("/healthz: 200 when healthy, 503 when not, 404 elsewhere", async () => {
  let ok = true;
  const server = await startHealthServer(0, () => ({ ok, body: { status: ok ? "ok" : "stalled" } }));
  const port = (server.address() as { port: number }).port;
  const get = (path: string) =>
    new Promise<{ code: number; body: string }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ code: res.statusCode ?? 0, body }));
      }).on("error", reject);
    });
  try {
    assert.deepEqual(await get("/healthz"), { code: 200, body: '{"status":"ok"}' });
    ok = false;
    assert.deepEqual(await get("/healthz?x=1"), { code: 503, body: '{"status":"stalled"}' });
    assert.equal((await get("/admin")).code, 404);
    assert.equal((await get("/epoch-files/x/0/0.json")).code, 404, "no published files unless a lookup is given");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("published files: epoch files and samples are served read-only from the lookup; anything else is 404", async () => {
  const asked: string[] = [];
  const server = await startHealthServer(0, () => ({ ok: true, body: {} }), async (path) => {
    asked.push(path);
    if (path === "/epoch-files/M/0/3.json") return { contentType: "application/json", body: '{"a":1}' };
    if (path === "/samples/M/p1-0.bin") return { contentType: "application/octet-stream", body: Uint8Array.from([1, 2, 3, 255]) };
    if (path === "/samples/M/boom.bin") throw new Error("database down");
    return null;
  });
  const port = (server.address() as { port: number }).port;
  const get = (path: string, method = "GET") =>
    new Promise<{ code: number; body: Buffer; type: string | undefined; cache: string | undefined }>((resolve, reject) => {
      http.request({ host: "127.0.0.1", port, path, method }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => resolve({ code: res.statusCode ?? 0, body: Buffer.concat(chunks), type: res.headers["content-type"], cache: res.headers["cache-control"] }));
      }).on("error", reject).end();
    });
  try {
    const f = await get("/epoch-files/M/0/3.json");
    assert.deepEqual([f.code, f.body.toString(), f.type], [200, '{"a":1}', "application/json"]);
    assert.match(f.cache ?? "", /immutable/, "a published file never changes");
    const s = await get("/samples/M/p1-0.bin");
    assert.deepEqual([s.code, [...s.body], s.type], [200, [1, 2, 3, 255], "application/octet-stream"]);
    assert.equal((await get("/samples/M/none.bin")).code, 404);
    assert.equal((await get("/samples/M/boom.bin")).code, 503);
    assert.equal((await get("/epoch-files/M/0/3.json", "POST")).code, 404, "read-only");
    assert.equal((await get("/coins")).code, 404);
    assert.ok(!asked.includes("/coins") && !asked.includes("/healthz"));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ---- version 3 -------------------------------------------------------------------
test("config guards: the keeper may never wait for more than the program's stall floor before it posts a round", () => {
  // SOL coins: the floor is 0.05 SOL, which is also the default
  assert.equal(loadConfig(base).minRewardsEpochLamports, REWARDS_STALL_FLOOR_LAMPORTS);
  assert.equal(loadConfig({ ...base, MIN_REWARDS_EPOCH_LAMPORTS: "50000000" }).minRewardsEpochLamports, 50_000_000n);
  assert.equal(loadConfig({ ...base, MIN_REWARDS_EPOCH_LAMPORTS: "5000000" }).minRewardsEpochLamports, 5_000_000n, "lower is fine: the keeper then posts sooner");
  assert.throws(() => loadConfig({ ...base, MIN_REWARDS_EPOCH_LAMPORTS: "50000001" }), /MIN_REWARDS_EPOCH_LAMPORTS must not be above 50000000/);
  // token quotes: the keeper's smallest round is 5 x seed / divisor, the floor is seed / 600
  assert.equal(MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR, 3000n);
  assert.equal(MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR, REWARDS_STALL_FLOOR_SEED_DIVISOR * 5n);
  assert.equal(loadConfig({ ...base, TOKEN_QUOTE_THRESHOLD_DIVISOR: "3000" }).tokenQuoteThresholdDivisor, 3000n);
  assert.equal(loadConfig({ ...base, TOKEN_QUOTE_THRESHOLD_DIVISOR: "300000" }).tokenQuoteThresholdDivisor, 300_000n, "higher is fine");
  assert.throws(() => loadConfig({ ...base, TOKEN_QUOTE_THRESHOLD_DIVISOR: "2999" }), /TOKEN_QUOTE_THRESHOLD_DIVISOR must be at least 3000/);
  // the arithmetic the guard stands for, on a real seed: at the limit the keeper's threshold equals the floor, never above it
  const seed = 30_000_000_000n;
  assert.ok((seed / MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR) * 5n <= seed / REWARDS_STALL_FLOOR_SEED_DIVISOR);
});

test("config: the three new tasks have intervals, with defaults and a floor of one second", () => {
  const c = loadConfig(base);
  assert.deepEqual([c.intervals.early, c.intervals.holders, c.intervals.stall], [30, 120, 3600]);
  const d = loadConfig({ ...base, EARLY_INTERVAL_SECS: "5", HOLDERS_INTERVAL_SECS: "7", STALL_INTERVAL_SECS: "9" });
  assert.deepEqual([d.intervals.early, d.intervals.holders, d.intervals.stall], [5, 7, 9]);
  for (const name of ["EARLY_INTERVAL_SECS", "HOLDERS_INTERVAL_SECS", "STALL_INTERVAL_SECS"]) assert.throws(() => loadConfig({ ...base, [name]: "0" }), new RegExp(name));
  assert.deepEqual((describeConfig(c).intervals as Record<string, number>).stall, 3600, "and they are in what is logged at start");
});

test("published files: the epoch file index and the early-window file are served, with the cache rule the lookup gives them", async () => {
  const server = await startHealthServer(0, () => ({ ok: true, body: {} }), async (path) => {
    if (path === "/epoch-files/M/index.json") return { contentType: "application/json", body: '{"files":[]}', cacheControl: "public, max-age=30" };
    if (path === "/early/M.json") return { contentType: "application/json", body: '{"file":{}}', cacheControl: "public, max-age=60" };
    return null;
  });
  const port = (server.address() as { port: number }).port;
  const get = (path: string, method = "GET") =>
    new Promise<{ code: number; body: string; cache: string | undefined; cors: string | undefined }>((resolve, reject) => {
      http.request({ host: "127.0.0.1", port, path, method }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => resolve({ code: res.statusCode ?? 0, body: Buffer.concat(chunks).toString(), cache: res.headers["cache-control"], cors: res.headers["access-control-allow-origin"] as string | undefined }));
      }).on("error", reject).end();
    });
  try {
    assert.deepEqual(await get("/epoch-files/M/index.json"), { code: 200, body: '{"files":[]}', cache: "public, max-age=30", cors: "*" });
    assert.deepEqual(await get("/early/M.json"), { code: 200, body: '{"file":{}}', cache: "public, max-age=60", cors: "*" });
    assert.equal((await get("/early/none.json")).code, 404, "a coin whose window has not been read yet");
    assert.equal((await get("/early/M.json", "POST")).code, 404, "read-only");
    assert.equal((await get("/early")).code, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
