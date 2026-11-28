import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import bs58 from "bs58";
import { Keypair, PublicKey } from "@solana/web3.js";
import { PUMP_PROGRAM_ID } from "@bop/sdk";
import { describeConfig, loadConfig, parseKeypair } from "../src/config.js";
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
  const c = loadConfig({ ...base, RPC_URL: "https://rpc.example.invalid/v1/SECRET-API-KEY?token=abc", DATABASE_URL: "postgres://user:hunter2@db/x" });
  const lines: string[] = [];
  const log = createLogger("debug", { service: "t" }, (l) => lines.push(l));
  log.info("starting", describeConfig(c));
  log.child({ mint: new PublicKey(1) }).warn("x", { lamports: 12n, err: new Error("boom") });
  log.debug("d");
  const text = lines.join("\n");
  assert.ok(!text.includes("SECRET-API-KEY") && !text.includes("hunter2") && !text.includes(bs58.encode(kp.secretKey)) && !text.includes(secretJson));
  assert.ok(text.includes("rpc.example.invalid") && text.includes(kp.publicKey.toBase58()));
  const rec = JSON.parse(lines[1]!);
  assert.deepEqual([rec.level, rec.service, rec.lamports, rec.err.message, rec.mint], ["warn", "t", "12", "boom", new PublicKey(1).toBase58()]);
  const quiet: string[] = [];
  createLogger("warn", {}, (l) => quiet.push(l)).info("hidden");
  assert.equal(quiet.length, 0);
});

test("eventToRow: kinds and amounts for the indexed tables", () => {
  const mint = Keypair.generate().publicKey;
  const b = eventToRow({ name: "BuybackBurned", index: 2, data: { mint, lamportsSpent: 150_000_000n, tokensBought: 5n, tokensBurned: 5n, onAmm: false } }, "sig", 10, 1700000000);
  assert.deepEqual([b.kind, b.lamports, b.tokensBought, b.tokensBurned, b.eventIndex, b.data.lamportsSpent, b.data.mint], ["buyback_burn", 150_000_000n, 5n, 5n, 2, "150000000", mint.toBase58()]);
  assert.deepEqual([eventToRow({ name: "FeesCollected", index: 0, data: { amount: 7n } }, "s", 1, null).kind, eventToRow({ name: "FeesCollected", index: 0, data: { amount: 7n } }, "s", 1, null).lamports], ["collect", 7n]);
  assert.equal(eventToRow({ name: "CreatorPaid", index: 0, data: { amount: 1n } }, "s", 1, null).kind, "pay_creator");
  assert.equal(eventToRow({ name: "PlatformPaid", index: 0, data: { amount: 1n } }, "s", 1, null).kind, "pay_platform");
  assert.equal(eventToRow({ name: "RewardClaimed", index: 0, data: { amount: 1n } }, "s", 1, null).kind, "reward_claim");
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
  } finally {
    await new Promise((r) => server.close(r));
  }
});
