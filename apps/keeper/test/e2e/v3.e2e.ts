// End-to-end, version 3: the three things the plan asks the whole stack to
// prove on the local test bed (pump.fun's real programs + the bop_vault TEST
// build + a real PostgreSQL), with the keeper running as its REAL LOOP
// (`Keeper.start()`), not task by task:
//
//  1. F3, the early rule. A coin launched with the rule; one wallet buys
//     inside the window, one buys after it, one buys in both, and one is only
//     sent coins. The loop reads the window, indexes the trades, cuts a round
//     and publishes its file. The weights in that file are the rule's: early
//     coins and coins that arrived by transfer count for nothing.
//  2. F5, the hold. A coin launched with the creator's fee share held first.
//     Nobody collects it; the loop's next booking after the collect window
//     moves it to buy and burn and the vault reads state 4 (lapsed).
//  3. F1, the public crank. The operator's keeper is stopped. `bop-crank`,
//     run as a real process with a wallet that holds no role, keeps a coin
//     collecting, burning and paying (team, platform, and the holders of a
//     round that was already posted, from a plain mirror of its file), and
//     settles a second lapsed hold.
//
// Started by scripts/test-keeper.sh, which gives this file its own fresh
// ledger. Local validator only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import {
  type AddressLookupTableAccount,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  type TransactionInstruction,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import {
  TRIAL_STATE,
  buildBuyTransaction,
  buildLaunchTransaction,
  epochFileCommitment,
  getLaunchLookupAddresses,
  getPlatformState,
  getRewardEpoch,
  getVaultState,
  inboxPda,
  initializePlatformInstruction,
  lookupTableInstructions,
  toHex,
  tokenAta,
  verifyEpochFile,
  type Ctx,
} from "@bop/sdk";
import { Chain } from "../../src/chain.js";
import { loadConfig, type Config } from "../../src/config.js";
import { Keeper, TASKS } from "../../src/keeper.js";
import { createLogger } from "../../src/log.js";
import { PgRepo } from "../../src/repo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "../../../..");
const KEEPER_DIR = path.resolve(here, "../..");
const RPC = process.env.SPIKE_RPC ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(RPC).hostname)) throw new Error(`refusing to run against non-local RPC ${RPC}`);
const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) throw new Error("TEST_DATABASE_URL is not set: run scripts/test-keeper.sh");

const loadKey = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(ROOT, ".keys", `${name}.json`), "utf8"))));
const conn = new Connection(RPC, "confirmed");
const admin = loadKey("bop-admin"); // upgrade authority of the local deployment
const programId = loadKey("bop_vault-keypair").publicKey;
const ctx: Ctx = { connection: conn, programId };

// per-run stand-ins: none of these is a real treasury or operator key
const keeperKey = Keypair.generate();
const guardian = Keypair.generate();
const treasury = Keypair.generate().publicKey;
const launcher = Keypair.generate();
const creatorWallet = Keypair.generate().publicKey;
/** The payout wallet of the two hold coins: it must end the run with nothing. */
const holdCreator = Keypair.generate().publicKey;
/** Buys inside the early window only. */
const sniper = Keypair.generate();
/** Buys after the window only, then sends a quarter of it to `receiver`. */
const later = Keypair.generate();
/** Buys inside the window and again after it. */
const mixed = Keypair.generate();
/** Never buys: it is only sent coins. */
const receiver = Keypair.generate();
const whale = Keypair.generate();
/** The stranger who runs bop-crank: no role on the platform or on any coin. */
const cranker = Keypair.generate();
const mintE = Keypair.generate(); // early rule
const mintH = Keypair.generate(); // hold, lapses inside the keeper's loop
const mintH2 = Keypair.generate(); // hold, settled by bop-crank

/** Slots of the early rule on the test coin: long enough that the first buys land inside it, short enough to wait out. */
const WINDOW_SLOTS = 40;
/** The TEST build of the program: a hold of at least 4 s, then 8 s to collect it (production: 3 days and 14 days). */
const TEST_HOLD_SECS = 4;
const TEST_COMMIT_WINDOW_SECS = 8;
const DAY = 86_400;

const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bal = async (k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));
const tokenBal = async (account: PublicKey) => {
  const info = await conn.getAccountInfo(account, "confirmed");
  return info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : 0n;
};
const coinsOf = (mint: PublicKey, who: PublicKey) => tokenBal(tokenAta(mint, who));
const quietLog = createLogger(process.env.E2E_LOG === "1" ? "debug" : "error", { service: "keeper-v3-e2e" });
const note = (s: string) => console.log(`      ${s}`);

async function airdrop(to: PublicKey, sol: number) {
  const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
}
const sendLegacy = (ixs: TransactionInstruction[], signers: Keypair[]) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
async function sendSigned(tx: VersionedTransaction, signers: Keypair[]): Promise<{ signature: string; slot: number }> {
  tx.sign(signers);
  const signature = await conn.sendRawTransaction(tx.serialize());
  const r = await conn.confirmTransaction({ signature, ...(await conn.getLatestBlockhash("confirmed")) }, "confirmed");
  if (r.value.err) {
    const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    throw new Error(`transaction failed: ${JSON.stringify(r.value.err)}\n${(t?.meta?.logMessages ?? []).slice(-15).join("\n")}`);
  }
  const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  return { signature, slot: t?.slot ?? r.context.slot };
}
async function chainTime(): Promise<number> {
  const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
  if (t === null) throw new Error("no block time");
  return t;
}
async function waitUntilChainTime(ts: number) {
  while ((await chainTime()) < ts) await sleep(300);
}
/** A buy through the SDK's trading builder. Returns the coins that arrived and the slot it landed in. */
async function buy(who: Keypair, mint: PublicKey, quoteIn: bigint) {
  const before = await coinsOf(mint, who.publicKey);
  const built = await buildBuyTransaction({ connection: conn, user: who.publicKey, mint, quoteIn, slippageBps: 1000 });
  const sent = await sendSigned(built.transaction, [who]);
  return { got: (await coinsOf(mint, who.publicKey)) - before, slot: sent.slot };
}
async function waitFor<T>(what: string, timeoutMs: number, probe: () => Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

let db: pg.Client;
let dbUrl: string;
let repo: PgRepo;
let cfg: Config;
let keeper: Keeper;
let lookupTable: AddressLookupTableAccount;
let tmp: string;
const one = async <T = any>(sql: string, params: unknown[] = []): Promise<T> => (await db.query(sql, params)).rows[0];
const many = async <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query(sql, params)).rows;
const vaultOf = async (mint: PublicKey) => {
  const v = await getVaultState(conn, mint, { programId });
  assert.ok(v, "vault exists");
  return v;
};

/**
 * The SDK's launch builder refuses a hold under 3 days, which is the
 * production program's floor. The TEST build's floor is 4 seconds, so a test
 * that wants to see a hold lapse builds the launch with 3 days and rewrites
 * that one number: `trial_secs` is the last field of `init_vault`'s
 * arguments, a u32. Everything else in the transaction is the builder's.
 */
function withTestHold(tx: VersionedTransaction, secs: number): VersionedTransaction {
  const msg = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: [lookupTable] });
  const disc = createHash("sha256").update("global:init_vault").digest().subarray(0, 8);
  const built = Buffer.alloc(4);
  built.writeUInt32LE(3 * DAY);
  let patched = 0;
  for (const ix of msg.instructions) {
    if (!ix.programId.equals(programId) || !Buffer.from(ix.data.subarray(0, 8)).equals(disc)) continue;
    assert.ok(Buffer.from(ix.data.subarray(-4)).equals(built), "init_vault ends with the hold's length");
    ix.data.writeUInt32LE(secs, ix.data.length - 4);
    patched++;
  }
  assert.equal(patched, 1, "one init_vault in the launch");
  return new VersionedTransaction(msg.compileToV0Message([lookupTable]));
}

/** A SOL coin with no dev buy and the creator's fee share held first, for the TEST build's 4 seconds. */
async function launchHold(mintKey: Keypair, symbol: string) {
  const plan = await buildLaunchTransaction({
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    mint: mintKey.publicKey,
    name: `Keeper V3 ${symbol}`,
    symbol,
    uri: "https://example.invalid/h.json",
    mayhemMode: false,
    creatorPayoutWallet: holdCreator,
    rules: { bonding: { buybackBurnBps: 4000, holderRewardsBps: 2000, creatorPayoutBps: 4000 }, locked: false },
    buyback: { maxSpend: SOL(0.2), minIntervalSeconds: 10, maxSlippageBps: 500 },
    trial: { seconds: 3 * DAY },
    lookupTables: [lookupTable],
  });
  assert.deepEqual([plan.transactions.length, plan.binding, plan.extras.trialSecs], [1, "activate", 3 * DAY], "a launch with a hold is one transaction, so the hold starts in it");
  await sendSigned(withTestHold(plan.transactions[0]!.transaction, TEST_HOLD_SECS), [launcher, mintKey]);
  const v = await vaultOf(mintKey.publicKey);
  assert.deepEqual([v.active, v.locked, v.trialSecs, v.trialState], [true, false, TEST_HOLD_SECS, TRIAL_STATE.running]);
  return v;
}

/** `bop-crank` as a real process, from its source through tsx (the bin is the same file, compiled). */
function bopCrank(args: string[], timeoutMs = 120_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(KEEPER_DIR, "node_modules/.bin/tsx"), [path.join(KEEPER_DIR, "src/crank-main.ts"), ...args], {
      cwd: KEEPER_DIR,
      // nothing of this test's environment that names a database or a key reaches it
      env: { PATH: process.env.PATH ?? "", HOME: tmp, TMPDIR: process.env.TMPDIR ?? os.tmpdir() },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

before(async () => {
  const info = await conn.getAccountInfo(programId);
  assert.ok(info?.executable, `bop_vault is not deployed at ${programId.toBase58()}: run scripts/test-keeper.sh`);
  assert.equal(await getPlatformState(conn, { programId }), null, "this file needs a fresh ledger: scripts/test-keeper.sh gives each e2e file its own");
  for (const k of [launcher, sniper, later, mixed]) await airdrop(k.publicKey, 100);
  await airdrop(whale.publicKey, 500);
  await airdrop(keeperKey.publicKey, 5);
  await airdrop(cranker.publicKey, 2);

  const adminDb = new pg.Client({ connectionString: DB_URL });
  await adminDb.connect();
  const dbName = `bop_keeper_v3_e2e_${Date.now()}`;
  await adminDb.query(`CREATE DATABASE ${dbName}`);
  await adminDb.end();
  const u = new URL(DB_URL);
  u.pathname = `/${dbName}`;
  dbUrl = u.toString();
  db = new pg.Client({ connectionString: dbUrl });
  await db.connect();
  const { migrate, loadMigrations } = (await import(path.join(ROOT, "packages/db/migrate.ts"))) as {
    migrate: (client: pg.Client, migrations: unknown[]) => Promise<{ applied: string[] }>;
    loadMigrations: (dir: string) => unknown[];
  };
  const applied = await migrate(db, loadMigrations(path.join(ROOT, "packages/db")));
  assert.equal(applied.applied.at(-1), "0005_growth_v3");

  // the platform, with this run's keeper key as the rewards authority
  await sendLegacy([await initializePlatformInstruction(ctx, { upgradeAuthority: admin.publicKey, admin: admin.publicKey, guardian: guardian.publicKey, treasury, rewardsAuthority: keeperKey.publicKey, platformFeeBps: 100, minClaimWindowSecs: 5 })], [admin]);
  const addresses = await getLaunchLookupAddresses(ctx);
  const lut = lookupTableInstructions({ authority: admin.publicKey, payer: admin.publicKey, recentSlot: await conn.getSlot("finalized"), addresses });
  await sendLegacy([lut.create], [admin]);
  for (const ext of lut.extend) await sendLegacy([ext], [admin]);
  const start = await conn.getSlot("confirmed");
  while ((await conn.getSlot("confirmed")) < start + 2) await sleep(200);
  lookupTable = (await conn.getAddressLookupTable(lut.table)).value!;

  // the loop's own intervals, in seconds: short, so a coin's whole story fits in a test
  cfg = loadConfig({
    RPC_URL: RPC,
    DATABASE_URL: dbUrl,
    KEEPER_KEYPAIR: JSON.stringify([...keeperKey.secretKey]),
    BOP_VAULT_PROGRAM_ID: programId.toBase58(),
    PORT: "0",
    DISCOVER_INTERVAL_SECS: "2",
    INDEX_INTERVAL_SECS: "2",
    TRADES_INTERVAL_SECS: "2",
    EARLY_INTERVAL_SECS: "2",
    COLLECT_INTERVAL_SECS: "3",
    BUYBACK_INTERVAL_SECS: "4",
    PAYOUT_INTERVAL_SECS: "4",
    REWARDS_INTERVAL_SECS: "4",
    CLAIMS_INTERVAL_SECS: "4",
    HOLDERS_INTERVAL_SECS: "5",
    SAMPLING_INTERVAL_SECS: "3",
    MILESTONES_INTERVAL_SECS: "3",
    MIN_COLLECT_LAMPORTS: "1000000",
    MIN_PAYOUT_LAMPORTS: "1000000",
    MIN_REWARDS_EPOCH_LAMPORTS: "5000000",
    // the TEST build of the program: 6 s challenge delay, 5 s minimum claim window, 4 s latch fallback
    REWARDS_CLAIM_DELAY_SECS: "6",
    REWARDS_CLAIM_WINDOW_SECS: "900",
    LATCH_FALLBACK_SECS: "4",
    REARM_COOLDOWN_SECS: "2",
    TRIAL_COMMIT_WINDOW_SECS: String(TEST_COMMIT_WINDOW_SECS),
    OBSERVE_MIN_DELAY_SECS: "0",
    OBSERVE_MAX_DELAY_SECS: "0",
    CONFIRM_POLL_MS: "100",
    BUYBACK_JITTER_SECS: "0",
    // holders of the posted round are left unpaid by the keeper on purpose: part 3 has bop-crank pay them
    CRANK_CLAIMS: "false",
  });
  repo = PgRepo.connect(dbUrl, false);
  const chain = new Chain({ connection: conn, programId, payer: cfg.keeper, dryRun: false, priorityFeeMicroLamports: 0, log: quietLog, confirmPollMs: cfg.confirmPollMs });
  keeper = new Keeper(cfg, chain, repo, quietLog);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bop-v3-e2e-"));
});

after(async () => {
  await keeper?.stop(60_000);
  await repo?.close().catch(() => {});
  await db?.end().catch(() => {});
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("F3 through the real loop: a window buyer, a later buyer, a wallet that bought in both and a transfer receiver get the rule's weights", async () => {
  const mint = mintE.publicKey;
  const key = mint.toBase58();
  const plan = await buildLaunchTransaction({
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    mint,
    name: "Keeper V3 Early",
    symbol: "KEAR",
    uri: "https://example.invalid/e.json",
    mayhemMode: false,
    creatorPayoutWallet: creatorWallet,
    rules: { bonding: { buybackBurnBps: 3000, holderRewardsBps: 5000, creatorPayoutBps: 2000 }, locked: true },
    buyback: { maxSpend: SOL(0.2), minIntervalSeconds: 10, maxSlippageBps: 500 },
    earlyRule: { windowSlots: WINDOW_SLOTS },
    lookupTables: [lookupTable],
  });
  assert.deepEqual([plan.extras.sniperWindowSlots, plan.extras.trialSecs, plan.extras.heldSlots.length], [WINDOW_SLOTS, 0, 0]);
  let createdSlot = 0;
  for (const t of plan.transactions) createdSlot ||= (await sendSigned(t.transaction, [launcher, mintE])).slot;
  const v0 = await vaultOf(mint);
  assert.deepEqual([v0.active, v0.sniperWindowSlots, v0.loyaltyMode], [true, WINDOW_SLOTS, 0], "the program stores the window's length and nothing else about the rule");
  const windowLast = createdSlot + WINDOW_SLOTS - 1;

  // inside the window
  const sniped = await buy(sniper, mint, SOL(3));
  const mixedEarly = await buy(mixed, mint, SOL(2));
  assert.ok(sniped.slot <= windowLast && mixedEarly.slot <= windowLast, `the first buys landed inside the window (created ${createdSlot}, buys ${sniped.slot} and ${mixedEarly.slot}, window ends ${windowLast})`);

  // the loop starts here and runs until the end of part 2
  keeper.start();

  // after the window
  await waitFor("the end of the early window", 60_000, async () => (await conn.getSlot("confirmed")) > windowLast + 1);
  const bought = await buy(later, mint, SOL(4));
  const mixedLate = await buy(mixed, mint, SOL(1));
  assert.ok(bought.slot > windowLast && mixedLate.slot > windowLast);
  const sent = bought.got / 4n;
  await sendLegacy(
    [createAssociatedTokenAccountIdempotentInstruction(later.publicKey, tokenAta(mint, receiver.publicKey), receiver.publicKey, mint, TOKEN_2022_PROGRAM_ID), createTransferCheckedInstruction(tokenAta(mint, later.publicKey), mint, tokenAta(mint, receiver.publicKey), later.publicKey, sent, 6, [], TOKEN_2022_PROGRAM_ID)],
    [later],
  );
  // income for the holder bucket beyond the trades' creator fees, so the round is well above its minimum
  await sendLegacy([SystemProgram.transfer({ fromPubkey: whale.publicKey, toPubkey: inboxPda(programId, mint), lamports: Number(SOL(1)) })], [whale]);
  const holds = { sniper: await coinsOf(mint, sniper.publicKey), later: await coinsOf(mint, later.publicKey), mixed: await coinsOf(mint, mixed.publicKey), receiver: await coinsOf(mint, receiver.publicKey) };
  assert.deepEqual([holds.sniper, holds.later, holds.mixed, holds.receiver], [sniped.got, bought.got - sent, mixedEarly.got + mixedLate.got, sent]);

  // the loop does the rest: discover, the window read (once its last slot is finalized), the trade index, collect, the round
  const row = await waitFor("the loop to post the coin's first round", 240_000, async () => {
    const r = await one("SELECT status, commitment, merkle_root, total_lamports::text AS total, num_leaves FROM reward_epochs WHERE mint = $1 AND asset = 0 AND epoch_id = 0", [key]);
    return r?.status === "posted" ? r : null;
  });
  for (const t of TASKS) assert.equal(keeper.status[t].lastError, null, `task ${t}`);

  // the window file: who bought in the window, published before any round was cut
  const early = (await keeper.files(`/early/${key}.json`))!;
  assert.ok(early && typeof early.body === "string", "the window file is published at /early/<mint>.json");
  const earlyFile = JSON.parse(early.body as string);
  const buyers = await many("SELECT wallet, slot_offset, tokens::text AS tokens, buys FROM early_buyers WHERE mint = $1 ORDER BY wallet", [key]);
  const inRule = buyers.filter((b) => b.slot_offset < WINDOW_SLOTS);
  assert.deepEqual(inRule.map((b) => b.wallet).sort(), [sniper.publicKey.toBase58(), mixed.publicKey.toBase58()].sort(), "exactly the two wallets that bought inside the window");
  assert.deepEqual(new Map(inRule.map((b) => [b.wallet, BigInt(b.tokens)])), new Map([[sniper.publicKey.toBase58(), sniped.got], [mixed.publicKey.toBase58(), mixedEarly.got]]), "with the coins each bought there");
  assert.ok(JSON.stringify(earlyFile).includes(sniper.publicKey.toBase58()) && !JSON.stringify(earlyFile).includes(later.publicKey.toBase58()), "the file names the window buyer and not the later buyer");
  const coin = await one("SELECT sniper_window_slots, created_slot::text AS created_slot, early_collected_at IS NOT NULL AS collected FROM coins WHERE mint = $1", [key]);
  assert.deepEqual([coin.sniper_window_slots, coin.created_slot, coin.collected], [WINDOW_SLOTS, String(createdSlot), true]);

  // the round's file: version 2, with the rule's inputs, and its hash on chain
  const epoch = (await getRewardEpoch(conn, mint, 0, { programId }))!;
  assert.ok(epoch, "epoch 0 exists on chain");
  const file = (await keeper.files(`/epoch-files/${key}/0/0.json`))!.body as string;
  assert.equal(toHex(epochFileCommitment(file)), toHex(epoch.commitment), "the on-chain commitment is the hash of the published file");
  assert.equal(row.commitment, toHex(epoch.commitment));
  const parsed = JSON.parse(file);
  assert.equal(parsed.version, 2, "a round of a coin with the rule is a version 2 file");
  assert.deepEqual([parsed.early.windowSlots, parsed.early.createdSlot], [WINDOW_SLOTS, String(createdSlot)]);
  assert.ok(BigInt(parsed.early.tradesThroughSlot) >= BigInt(parsed.early.lastSlot), "the trade history had caught up with the balances the round weighs");
  assert.ok(BigInt(parsed.early.lastSlot) > BigInt(windowLast));

  const w = new Map<string, { avg: bigint; countable: bigint; weight: bigint }>(parsed.weights.map((x: any) => [x.wallet, { avg: BigInt(x.avg), countable: BigInt(x.countable ?? x.avg), weight: BigInt(x.weight) }]));
  const weightOf = (k: Keypair) => w.get(k.publicKey.toBase58())?.weight ?? 0n;
  const countableOf = (k: Keypair) => w.get(k.publicKey.toBase58())?.countable ?? 0n;
  // the later buyer: everything it still holds it bought itself after the window
  assert.equal(countableOf(later), holds.later, "the later buyer counts for all it holds");
  // bought in both: only the later buy counts, although it holds both
  assert.equal(countableOf(mixed), mixedLate.got, "of a wallet that bought in the window and after it, only the later coins count");
  assert.ok(countableOf(mixed) < holds.mixed);
  // the window buyer and the wallet that was only sent coins count for nothing
  assert.equal(weightOf(sniper), 0n, "coins bought in the window count for nothing");
  assert.equal(weightOf(receiver), 0n, "coins that arrived by transfer count for nothing");
  // one snapshot, no loyalty boost: weight is the countable balance, in the file's fixed scale
  assert.equal(weightOf(later) * countableOf(mixed), weightOf(mixed) * countableOf(later), "weights are in proportion to the coins that count");

  // the leaves follow the weights: two holders are paid, in that proportion, and nobody else
  const leaves = new Map<string, bigint>(parsed.leaves.map((l: any) => [l.holder, BigInt(l.amount)]));
  assert.deepEqual([...leaves.keys()].sort(), [later.publicKey.toBase58(), mixed.publicKey.toBase58()].sort(), "only the two wallets with coins that count are in the round");
  const [la, lm] = [leaves.get(later.publicKey.toBase58())!, leaves.get(mixed.publicKey.toBase58())!];
  const cross = la * countableOf(mixed) - lm * countableOf(later);
  assert.ok((cross < 0n ? -cross : cross) <= countableOf(later) + countableOf(mixed), `leaves ${la} and ${lm} are in the weights' proportion (each rounded down)`);
  assert.equal(la + lm, epoch.totalAmount);
  assert.equal(Number(row.num_leaves), 2);

  // anyone can recompute it from the published inputs
  const verdict = await verifyEpochFile(file, { fetchSample: async (s: { path: string }) => (await keeper.files(s.path))!.body as Uint8Array, onChain: { commitment: epoch.commitment, merkleRoot: epoch.merkleRoot } });
  assert.deepEqual(verdict, { ok: true, problems: [] }, "the round recomputes from its published file");
  const tampered = JSON.parse(file);
  tampered.weights = tampered.weights.map((x: any) => (x.wallet === later.publicKey.toBase58() ? { ...x, countable: (BigInt(x.countable) + 1n).toString() } : x));
  assert.equal((await verifyEpochFile(JSON.stringify(tampered), { fetchSample: async (s: { path: string }) => (await keeper.files(s.path))!.body as Uint8Array })).ok, false, "a file with a changed counted balance does not verify");

  // the holders figures of the same loop
  const stats = await waitFor("the holders figures", 60_000, () => one("SELECT holders, sniper_wallets, rule_wallets FROM holder_stats WHERE mint = $1", [key]));
  note(`early coin: created in slot ${createdSlot}, window to ${windowLast}; counted later ${countableOf(later)}, mixed ${countableOf(mixed)} of ${holds.mixed}; leaves ${la} and ${lm} lamports; holders figures ${JSON.stringify(stats)}`);
});

test("F5 through the real loop: a hold nobody collects is settled by the keeper's own settle_trial, state 4, and its share goes to buy and burn", async () => {
  const mint = mintH.publicKey;
  const key = mint.toBase58();
  const v0 = await launchHold(mintH, "KHLD");
  const endTs = Number(v0.trialEndTs);
  // income while the hold runs: the creator's share is kept in the vault, not owed to anyone
  await buy(whale, mint, SOL(5));
  await sendLegacy([SystemProgram.transfer({ fromPubkey: whale.publicKey, toPubkey: inboxPda(programId, mint), lamports: Number(SOL(0.5)) })], [whale]);
  const held = await waitFor("the loop to book income under the hold", 60_000, async () => {
    const v = await vaultOf(mint);
    return v.totalCollected > 0n ? v : null;
  });
  if (held.trialState === TRIAL_STATE.running) {
    assert.ok(held.trialEscrowAmount > 0n, "the creator's share is held");
    assert.equal(held.team.reduce((a, t) => a + t.owed, 0n), 0n, "and owed to nobody while the hold runs");
  }
  // the collect window passes with no word from the creator and no new income: `discover` settles it itself
  // (TRIAL_COMMIT_WINDOW_SECS tells the keeper the TEST build's window)
  await waitUntilChainTime(endTs + TEST_COMMIT_WINDOW_SECS + 1);
  const v = await waitFor("the hold to lapse", 60_000, async () => {
    const x = await vaultOf(mint);
    return x.trialState === TRIAL_STATE.lapsed ? x : null;
  });
  assert.equal(TRIAL_STATE.lapsed, 4);
  assert.deepEqual([v.trialState, v.trialEscrowAmount, v.locked], [4, 0n, true], "state 4: nothing is held any more and the rules are locked");
  assert.equal(v.teamOwedTotal + v.totalTeamPaid, 0n, "the creator was never credited or paid");
  assert.equal(await bal(holdCreator), 0n, "and its wallet holds nothing");
  // the database follows: the coin's row and the event
  const coin = await waitFor("the coin's row to read state 4", 30_000, async () => {
    const r = await one("SELECT trial_state, locked FROM coins WHERE mint = $1", [key]);
    return r?.trial_state === 4 ? r : null;
  });
  assert.equal(coin.locked, true);
  const ev = await waitFor("the forfeit event in the index", 30_000, async () => {
    const r = await many("SELECT data, fee_payer, signature FROM vault_events WHERE mint = $1 AND kind = 'trial' ORDER BY id", [key]);
    return r.some((e) => Number(e.data.reason) === 1) ? r : null;
  });
  const forfeit = ev.find((e) => Number(e.data.reason) === 1)!;
  assert.equal(forfeit.fee_payer, keeperKey.publicKey.toBase58(), "sent by the keeper");
  const settled = await waitFor<{ signature: string; status: string }>("the keeper's settle_trial run", 30_000, async () => (await one("SELECT signature, status FROM keeper_runs WHERE mint = $1 AND task = 'settle_trial' ORDER BY id LIMIT 1", [key])) ?? null);
  assert.deepEqual([settled.status, settled.signature], ["ok", forfeit.signature], "the forfeit is the keeper's own settle_trial, not a booking");
  // from here every booking sends the creator's share to the buyback
  const before = await vaultOf(mint);
  await sendLegacy([SystemProgram.transfer({ fromPubkey: whale.publicKey, toPubkey: inboxPda(programId, mint), lamports: Number(SOL(0.5)) })], [whale]);
  const afterV = await waitFor("another booking", 60_000, async () => {
    const x = await vaultOf(mint);
    return x.totalCollected > before.totalCollected ? x : null;
  });
  assert.equal(afterV.teamOwedTotal + afterV.totalTeamPaid, 0n, "still nothing for the creator");
  note(`hold coin: ${BigInt(forfeit.data.amount)} lamports of held fees went to buy and burn when the hold lapsed; burned so far ${afterV.totalTokensBurned}`);
  for (const t of TASKS) assert.equal(keeper.status[t].lastError, null, `task ${t}`);
});

test("F1: the operator's keeper is stopped; bop-crank with a wallet that has no role keeps a coin collecting, burning and paying, and settles a lapsed hold", async () => {
  const mint = mintE.publicKey;
  const key = mint.toBase58();
  // the round of part 1 is posted and unpaid (the keeper ran with CRANK_CLAIMS off)
  const epoch = (await getRewardEpoch(conn, mint, 0, { programId }))!;
  assert.deepEqual([epoch.claimedCount, epoch.numLeaves], [0, 2]);
  const file = (await keeper.files(`/epoch-files/${key}/0/0.json`))!.body as string;
  const leaves = new Map<string, bigint>(JSON.parse(file).leaves.map((l: any) => [l.holder, BigInt(l.amount)]));

  // ---- the operator goes away ----
  assert.equal(await keeper.stop(120_000), true, "the keeper stopped cleanly");
  for (const t of TASKS) assert.equal(keeper.status[t].lastError, null, `task ${t}`);
  const errors = await many("SELECT task, mint, error FROM keeper_runs WHERE status = 'error'");
  assert.deepEqual(errors, [], "no keeper transaction failed in the whole run");
  const keeperBal = await bal(keeperKey.publicKey);
  const keeperTxs = (await conn.getSignaturesForAddress(keeperKey.publicKey, { limit: 1000 }, "confirmed")).length;
  const runs = (await one("SELECT count(*)::int AS n FROM keeper_runs")).n;

  // a plain mirror of the published round file: a folder behind a web server, nothing else
  const mirror = path.join(tmp, "mirror");
  fs.mkdirSync(path.join(mirror, "epoch-files", key, "0"), { recursive: true });
  fs.writeFileSync(path.join(mirror, "epoch-files", key, "0", "0.json"), file);
  const server = http.createServer((req, res) => {
    const f = path.join(mirror, path.normalize((req.url ?? "").split("?")[0]!));
    if (!f.startsWith(mirror) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" }).end(fs.readFileSync(f));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const mirrorUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  // the cranker's wallet: one file, named on the command line
  const keyFile = path.join(tmp, "cranker.json");
  fs.writeFileSync(keyFile, JSON.stringify([...cranker.secretKey]), { mode: 0o600 });
  const platform = (await getPlatformState(conn, { programId }))!;
  for (const role of [platform.admin, platform.guardian, platform.rewardsAuthority, platform.treasury, launcher.publicKey, creatorWallet]) assert.ok(!role.equals(cranker.publicKey));
  const common = ["--rpc", RPC, "--program", programId.toBase58(), "--keypair", keyFile, "--min-collect", "1000000", "--min-payout", "1000000", "--latch-fallback-secs", "4", "--rearm-cooldown-secs", "2", "--trial-commit-window-secs", String(TEST_COMMIT_WINDOW_SECS)];

  // --help names the cluster and carries both notices
  const help = await bopCrank(["--help", "--rpc", RPC]);
  assert.equal(help.code, 0);
  assert.ok(help.out.includes("devnet preview") && help.out.includes("Not affiliated with pump.fun"), "both notices are in --help");
  // without a keypair it sends nothing
  const refused = await bopCrank(["--rpc", RPC, "--program", programId.toBase58(), "--once"]);
  assert.equal(refused.code, 1);
  assert.ok(/needs --keypair/.test(refused.out) && refused.out.includes("sends nothing"));

  // a second hold, launched now, that nobody will ever book income for
  const h2 = await launchHold(mintH2, "KHL2");

  // new income on the early coin, with nobody but the cranker to move it
  const v0 = await vaultOf(mint);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  await buy(whale, mint, SOL(6));
  await sendLegacy([SystemProgram.transfer({ fromPubkey: whale.publicKey, toPubkey: inboxPda(programId, mint), lamports: Number(SOL(1)) })], [whale]);
  await waitUntilChainTime(Number(epoch.claimStart) + 1);
  const balBefore = new Map<string, bigint>();
  for (const h of leaves.keys()) balBefore.set(h, await bal(new PublicKey(h)));
  const creatorBefore = await bal(creatorWallet);
  const treasuryBefore = await bal(treasury);
  const crankerBefore = await bal(cranker.publicKey);

  // a dry run first: it plans and simulates, and sends nothing
  const dry = await bopCrank([...common, "--mint", key, "--once", "--dry-run", "--epoch-files", mirrorUrl]);
  assert.equal(dry.code, 0, dry.out);
  assert.ok(/Dry run, nothing sent/.test(dry.out), dry.out);
  assert.equal(await bal(cranker.publicKey), crankerBefore, "the dry run cost nothing");
  assert.deepEqual((await vaultOf(mint)).totalCollected, v0.totalCollected);

  // rounds until the coin has collected, burned and paid (the buyback has its own minimum interval, so one round is not enough)
  let log = "";
  const done = async () => {
    const v = await vaultOf(mint);
    const e = (await getRewardEpoch(conn, mint, 0, { programId }))!;
    return v.totalCollected > v0.totalCollected && v.totalTokensBurned > v0.totalTokensBurned && v.totalTeamPaid > v0.totalTeamPaid && v.totalPlatformPaid > v0.totalPlatformPaid && e.claimedCount === e.numLeaves;
  };
  for (let i = 0; i < 8 && !(await done()); i++) {
    const r = await bopCrank([...common, "--mint", key, "--once", "--epoch-files", mirrorUrl]);
    assert.equal(r.code, 0, r.out);
    log += r.out;
    if (!(await done())) await sleep(4000);
  }
  assert.ok(await done(), `bop-crank did not finish the coin's work:\n${log}`);
  const v1 = await vaultOf(mint);
  // collecting
  assert.ok(v1.totalCollected - v0.totalCollected >= SOL(1), "the new income was collected");
  // burning
  assert.equal(BigInt((await conn.getTokenSupply(mint)).value.amount), supply0 - (v1.totalTokensBurned - v0.totalTokensBurned), "the supply shrank by exactly what the buyback burned");
  // paying: the team, the platform, and the holders of the posted round
  assert.equal((await bal(creatorWallet)) - creatorBefore, v1.totalTeamPaid - v0.totalTeamPaid, "the creator share reached the creator's wallet");
  assert.equal((await bal(treasury)) - treasuryBefore, v1.totalPlatformPaid - v0.totalPlatformPaid, "the platform fee reached the treasury");
  for (const [h, amount] of leaves) assert.equal((await bal(new PublicKey(h))) - balBefore.get(h)!, amount, `holder ${h} was paid exactly its leaf`);
  const e1 = (await getRewardEpoch(conn, mint, 0, { programId }))!;
  assert.deepEqual([e1.claimedCount, e1.claimedAmount], [e1.numLeaves, e1.totalAmount]);

  // the second hold: its collect window passes, no income arrives, and the crank settles it
  await waitUntilChainTime(Number(h2.trialEndTs) + TEST_COMMIT_WINDOW_SECS + 1);
  const settle = await bopCrank([...common, "--mint", mintH2.publicKey.toBase58(), "--once"]);
  assert.equal(settle.code, 0, settle.out);
  const vh2 = await vaultOf(mintH2.publicKey);
  assert.deepEqual([vh2.trialState, vh2.locked, vh2.totalCollected], [TRIAL_STATE.lapsed, true, 0n], `a hold with no income is settled by the crank, state 4:\n${settle.out}`);

  // who did all of it: the cranker, and only the cranker
  assert.equal(await bal(keeperKey.publicKey), keeperBal, "the operator's key paid for nothing");
  assert.equal((await conn.getSignaturesForAddress(keeperKey.publicKey, { limit: 1000 }, "confirmed")).length, keeperTxs, "and signed nothing");
  assert.equal((await one("SELECT count(*)::int AS n FROM keeper_runs")).n, runs, "the database heard nothing: bop-crank has none");
  const sigs = await conn.getSignaturesForAddress(cranker.publicKey, { limit: 1000 }, "confirmed");
  const failed = sigs.filter((s) => s.err);
  assert.deepEqual(failed, [], "no transaction of the cranker landed with an error");
  const spent = crankerBefore - (await bal(cranker.publicKey));
  assert.ok(spent > 0n && spent < SOL(0.05), `the cranker paid ${spent} lamports in fees and one-time rents and gained nothing`);
  const sentLines = (log + settle.out).split("\n").filter((l) => / sent/.test(l) && !/nothing sent/.test(l) && !/round done/.test(l));
  const kinds = new Set(sentLines.map((l) => l.split(" ")[1]!.replace(":", "")));
  assert.equal(await bal(holdCreator), 0n, "the creator of the two hold coins was never paid");
  note(`bop-crank sent ${sigs.length - 1} transactions (${[...kinds].sort().join(", ")}) and spent ${Number(spent) / 1e9} SOL; the keeper key signed none of them`);
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(keyFile, { force: true });
});
