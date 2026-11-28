// End-to-end: @bop/sdk launches coins on the local test bed (pump.fun's real
// programs + the bop_vault TEST build), then the keeper runs against them with
// a real PostgreSQL. Started by scripts/test-keeper.sh. Local validator only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import BN from "bn.js";
import {
  type AddressLookupTableAccount,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
  type VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import {
  INBOX_RESERVE_LAMPORTS,
  bondingCurvePda,
  buildLaunchTransaction,
  canonicalPoolPda,
  devLockPda,
  epochPda,
  fromHex,
  getCoinMarket,
  getCoinMetadata,
  getLaunchLookupAddresses,
  getPlatformState,
  getRewardEpoch,
  getVaultState,
  inboxPda,
  initializePlatformInstruction,
  leafHash,
  listCoins,
  listRewardEpochs,
  listVaults,
  lookupTableInstructions,
  tokenAta,
  unbookedLamports,
  vaultPda,
  verifyRewardProof,
  type Ctx,
} from "@bop/sdk";
import { Chain } from "../../src/chain.js";
import { loadConfig, type Config } from "../../src/config.js";
import { Keeper } from "../../src/keeper.js";
import { createLogger } from "../../src/log.js";
import { DryRepo, PgRepo, type Repo } from "../../src/repo.js";
import { findProgramOwned } from "../../src/snapshot.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "../../../..");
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
const traders = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
const mintA = Keypair.generate(); // atomic launch with a locked dev buy, rules locked
const mintB = Keypair.generate(); // launched without a lookup table: two transactions; later graduated
const mintC = Keypair.generate(); // no dev buy, rules open: the keeper has to activate it

const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bal = async (k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));
const quietLog = createLogger(process.env.E2E_LOG === "1" ? "debug" : "error", { service: "keeper-e2e" });

async function airdrop(to: PublicKey, sol: number) {
  const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
}
async function sendLegacy(ixs: TransactionInstruction[], signers: Keypair[]): Promise<string> {
  return sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
}
async function sendSigned(tx: VersionedTransaction, signers: Keypair[]): Promise<{ signature: string; slot: number }> {
  tx.sign(signers);
  const signature = await conn.sendRawTransaction(tx.serialize());
  const bh = await conn.getLatestBlockhash("confirmed");
  const r = await conn.confirmTransaction({ signature, ...bh }, "confirmed");
  if (r.value.err) {
    const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    throw new Error(`transaction failed: ${JSON.stringify(r.value.err)}\n${(t?.meta?.logMessages ?? []).slice(-15).join("\n")}`);
  }
  return { signature, slot: r.context.slot };
}
async function chainTime(): Promise<number> {
  const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
  if (t === null) throw new Error("no block time");
  return t;
}
async function waitUntilChainTime(ts: number) {
  while ((await chainTime()) < ts) await sleep(400);
}
async function traderBuy(trader: Keypair, mint: PublicKey, lamports: bigint) {
  await sendLegacy(
    [
      createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, tokenAta(mint, trader.publicKey), trader.publicKey, mint, TOKEN_2022_PROGRAM_ID),
      await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint, spendableQuoteIn: new BN(lamports.toString()), minTokensOut: new BN(1) }),
    ],
    [trader],
  );
}

let db: pg.Client;
let dbName: string;
let dbUrl: string;
let repo: PgRepo;
let cfg: Config;
let keeper: Keeper;
let lookupTable: AddressLookupTableAccount;
const one = async <T = any>(sql: string, params: unknown[] = []): Promise<T> => (await db.query(sql, params)).rows[0];
const many = async <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query(sql, params)).rows;
const vaultOf = async (mint: PublicKey) => {
  const v = await getVaultState(conn, mint, { programId });
  assert.ok(v, "vault exists");
  return v;
};

function makeKeeper(r: Repo, over: Partial<Config> = {}): Keeper {
  const c = { ...cfg, ...over };
  const chain = new Chain({ connection: conn, programId, payer: c.keeper, dryRun: c.dryRun, priorityFeeMicroLamports: 0, log: quietLog });
  return new Keeper(c, chain, r, quietLog);
}

before(async () => {
  const info = await conn.getAccountInfo(programId);
  assert.ok(info?.executable, `bop_vault is not deployed at ${programId.toBase58()}: run scripts/test-keeper.sh`);
  for (const k of [launcher, ...traders]) await airdrop(k.publicKey, 150);
  await airdrop(traders[0]!.publicKey, 200);
  await airdrop(keeperKey.publicKey, 5);
  await airdrop(guardian.publicKey, 1);

  const adminDb = new pg.Client({ connectionString: DB_URL });
  await adminDb.connect();
  dbName = `bop_keeper_e2e_${Date.now()}`;
  await adminDb.query(`CREATE DATABASE ${dbName}`);
  await adminDb.end();
  const u = new URL(DB_URL);
  u.pathname = `/${dbName}`;
  dbUrl = u.toString();
  db = new pg.Client({ connectionString: dbUrl });
  await db.connect();
  // the real migration runner and schema, loaded from packages/db
  const { migrate, loadMigrations } = (await import(path.join(ROOT, "packages/db/migrate.ts"))) as {
    migrate: (client: pg.Client, migrations: unknown[]) => Promise<{ applied: string[] }>;
    loadMigrations: (dir: string) => unknown[];
  };
  const applied = await migrate(db, loadMigrations(path.join(ROOT, "packages/db")));
  assert.deepEqual(applied.applied, ["0000_schema", "0001_coin_metadata", "0002_metadata_limits"]);

  cfg = loadConfig({
    RPC_URL: RPC,
    DATABASE_URL: dbUrl,
    KEEPER_KEYPAIR: JSON.stringify([...keeperKey.secretKey]),
    BOP_VAULT_PROGRAM_ID: programId.toBase58(),
    PORT: "0",
    MIN_COLLECT_LAMPORTS: "1000000",
    MIN_PAYOUT_LAMPORTS: "1000000",
    MIN_REWARDS_EPOCH_LAMPORTS: "5000000",
    // the TEST build of the program: 6 s challenge delay, 5 s minimum claim window
    REWARDS_CLAIM_DELAY_SECS: "6",
    REWARDS_CLAIM_WINDOW_SECS: "12",
    BUYBACK_JITTER_SECS: "0",
  });
  repo = PgRepo.connect(dbUrl, false);
});

after(async () => {
  await keeper?.stop(5_000);
  await repo?.close().catch(() => {});
  await db?.end().catch(() => {});
});

test("platform setup through the SDK: every address is supplied by the caller", async () => {
  assert.equal(await getPlatformState(conn, { programId }), null, "fresh ledger expected");
  const ix = await initializePlatformInstruction(ctx, {
    upgradeAuthority: admin.publicKey,
    admin: admin.publicKey,
    guardian: guardian.publicKey,
    treasury,
    rewardsAuthority: keeperKey.publicKey,
    platformFeeBps: 100,
    minClaimWindowSecs: 5,
  });
  await sendLegacy([ix], [admin]);
  const p = await getPlatformState(conn, { programId });
  assert.ok(p);
  assert.deepEqual([p.platformFeeBps, p.treasury.toBase58(), p.rewardsAuthority.toBase58(), p.guardian.toBase58()], [100, treasury.toBase58(), keeperKey.publicKey.toBase58(), guardian.publicKey.toBase58()]);

  // the platform lookup table that lets a launch with a dev buy fit in one transaction
  const addresses = await getLaunchLookupAddresses(ctx);
  assert.ok(addresses.length >= 12 && addresses.length <= 40, `${addresses.length} static launch addresses`);
  const lut = lookupTableInstructions({ authority: admin.publicKey, payer: admin.publicKey, recentSlot: await conn.getSlot("finalized"), addresses });
  await sendLegacy([lut.create], [admin]);
  for (const ext of lut.extend) await sendLegacy([ext], [admin]);
  const start = await conn.getSlot("confirmed");
  while ((await conn.getSlot("confirmed")) < start + 2) await sleep(200);
  const alt = (await conn.getAddressLookupTable(lut.table)).value;
  assert.ok(alt && alt.state.addresses.length === addresses.length);
  lookupTable = alt;
});

test("buildLaunchTransaction: one atomic transaction with the lookup table (create_v2 + init_vault + locked dev buy)", async () => {
  const base = {
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    mint: mintA.publicKey,
    name: "Keeper E2E Coin A",
    symbol: "KEEPA",
    uri: "https://example.invalid/a.json",
    mayhemMode: false,
    rules: { buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000, locked: true },
    creatorPayoutWallet: creatorWallet,
    buyback: { maxSpendLamports: SOL(0.2), minIntervalSeconds: 10, maxSlippageBps: 500 },
  };
  // what the builder refuses before anything is signed
  await assert.rejects(buildLaunchTransaction({ ...base, mayhemMode: true }), /mayhem/);
  await assert.rejects(buildLaunchTransaction({ ...base, rules: { ...base.rules, creatorPayoutBps: 2001 } }), /sum to 10000/);
  await assert.rejects(buildLaunchTransaction({ ...base, maxPlatformFeeBps: 50 }), /platform fee is 100 bps/);
  await assert.rejects(buildLaunchTransaction({ ...base, devBuy: { solAmount: 0, slippageBps: 500, cliffSeconds: 0, vestSeconds: 0 } }), /more than 0 SOL/);
  await assert.rejects(buildLaunchTransaction({ ...base, buyback: { maxSlippageBps: 10 } }), /slippage/);
  await assert.rejects(buildLaunchTransaction({ ...base, programId: Keypair.generate().publicKey }), /platform config does not exist/);

  const launcherBefore = await bal(launcher.publicKey);
  const plan = await buildLaunchTransaction({ ...base, devBuy: { solAmount: "0.3", slippageBps: 500, cliffSeconds: 3600, vestSeconds: 86_400 }, lookupTables: [lookupTable] });
  assert.equal(plan.transactions.length, 1);
  assert.equal(plan.atomic, true);
  const t = plan.transactions[0]!;
  assert.ok(t.bytes <= 1232, `${t.bytes} bytes`);
  assert.deepEqual(t.signers.map((s) => s.toBase58()), [launcher.publicKey.toBase58(), mintA.publicKey.toBase58()]);
  assert.ok(t.transaction.signatures.every((s) => s.every((b) => b === 0)), "returned unsigned");
  assert.ok(plan.vault.equals(vaultPda(programId, mintA.publicKey)) && plan.inbox.equals(inboxPda(programId, mintA.publicKey)));
  const sent = await sendSigned(t.transaction, [launcher, mintA]);
  console.log(`      atomic launch with dev buy: ${t.bytes} bytes, slot ${sent.slot}`);

  const v = await vaultOf(mintA.publicKey);
  assert.deepEqual([v.active, v.locked, v.devBuyDone, v.platformFeeBps, v.buybackBps, v.holdersBps, v.creatorBps], [true, true, true, 100, 5000, 3000, 2000]);
  assert.ok(v.authority.equals(launcher.publicKey) && v.creatorWallet.equals(creatorWallet));
  assert.deepEqual([v.buybackMaxSpendLamports, v.buybackMinIntervalSecs, v.buybackMaxSlippageBps, v.devCliffSecs, v.devVestingSecs], [SOL(0.2), 10n, 500, 3600n, 86_400n]);
  assert.ok(v.devLockedTokens >= plan.devBuy!.minTokensOut, "dev buy cleared its slippage bound");
  assert.ok(v.devLockedTokens <= plan.devBuy!.expectedTokensBeforeFees);
  assert.equal(BigInt((await conn.getTokenAccountBalance(devLockPda(programId, mintA.publicKey))).value.amount), v.devLockedTokens);
  assert.equal(await bal(v.inbox), INBOX_RESERVE_LAMPORTS, "the dev-buy deposit was spent; only the rent reserve is left");
  const market = await getCoinMarket(conn, mintA.publicKey, { programId });
  assert.ok(market.curve!.creator.equals(v.inbox), "pump.fun creator is the vault's inbox");
  assert.deepEqual([market.venue, market.graduated, market.unsupportedReason], ["curve", false, null]);
  assert.deepEqual(await getCoinMetadata(conn, mintA.publicKey), { name: "Keeper E2E Coin A", symbol: "KEEPA", uri: "https://example.invalid/a.json" });
  const spent = launcherBefore - (await bal(launcher.publicKey));
  console.log(`      launch cost the launcher ${Number(spent) / 1e9} SOL including the 0.3 SOL dev buy`);
});

test("buildLaunchTransaction: without the lookup table a dev-buy launch is split in two; without a dev buy it is one", async () => {
  const base = {
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    name: "Keeper E2E Coin",
    uri: "https://example.invalid/x.json",
    mayhemMode: false,
    creatorPayoutWallet: creatorWallet,
  };
  const planB = await buildLaunchTransaction({
    ...base,
    mint: mintB.publicKey,
    symbol: "KEEPB",
    rules: { buybackBurnBps: 10_000, holderRewardsBps: 0, creatorPayoutBps: 0, locked: true },
    buyback: { maxSpendLamports: SOL(1), minIntervalSeconds: 10, maxSlippageBps: 500 },
    devBuy: { solAmount: 0.1, slippageBps: 300, cliffSeconds: 0, vestSeconds: 0 },
  });
  assert.deepEqual([planB.transactions.length, planB.atomic, planB.transactions.map((t) => t.label).join()], [2, false, "launch,dev-buy"]);
  assert.deepEqual(planB.transactions[1]!.signers.map((s) => s.toBase58()), [launcher.publicKey.toBase58()]);
  await sendSigned(planB.transactions[0]!.transaction, [launcher, mintB]);
  let vb = await vaultOf(mintB.publicKey);
  assert.deepEqual([vb.active, vb.devBuyDone, vb.devBuyPendingLamports], [false, false, SOL(0.1)]);
  await sendSigned(planB.transactions[1]!.transaction, [launcher]);
  vb = await vaultOf(mintB.publicKey);
  assert.deepEqual([vb.active, vb.devBuyDone, vb.devBuyPendingLamports], [true, true, 0n]);

  const planC = await buildLaunchTransaction({ ...base, mint: mintC.publicKey, symbol: "KEEPC", rules: { buybackBurnBps: 0, holderRewardsBps: 5000, creatorPayoutBps: 5000, locked: false } });
  assert.deepEqual([planC.transactions.length, planC.atomic, planC.devBuy], [1, true, null]);
  await sendSigned(planC.transactions[0]!.transaction, [launcher, mintC]);
  const vc = await vaultOf(mintC.publicKey);
  assert.deepEqual([vc.active, vc.locked, vc.buybackMaxSpendLamports, vc.buybackMaxSlippageBps], [false, false, 250_000_000n, 300], "defaults applied; not bound to its coin yet");

  // listings
  const all = await listVaults(conn, { programId });
  assert.deepEqual(all.map((v) => v.mint.toBase58()).sort(), [mintA, mintB, mintC].map((m) => m.publicKey.toBase58()).sort());
  assert.equal((await listVaults(conn, { programId, authority: Keypair.generate().publicKey })).length, 0);
  assert.equal((await listVaults(conn, { programId, authority: launcher.publicKey, activeOnly: true })).length, 2);
  const listed = await listCoins(conn, { programId });
  assert.ok(listed.every((c) => c.curve && !c.curveComplete && c.inboxLamports >= INBOX_RESERVE_LAMPORTS));
  assert.equal(await getVaultState(conn, Keypair.generate().publicKey, { programId }), null);
});

test("DRY_RUN: the keeper simulates and reports, sends nothing and writes nothing", async () => {
  // trades on coin A so there are creator fees to collect, plus a direct transfer to its inbox
  await traderBuy(traders[0]!, mintA.publicKey, SOL(10));
  await traderBuy(traders[1]!, mintA.publicKey, SOL(5));
  await traderBuy(traders[2]!, mintA.publicKey, SOL(1));
  await sendLegacy([SystemProgram.transfer({ fromPubkey: traders[0]!.publicKey, toPubkey: inboxPda(programId, mintA.publicKey), lamports: Number(SOL(2)) })], [traders[0]!]);

  const beforeA = await vaultOf(mintA.publicKey);
  const keeperBal = await bal(keeperKey.publicKey);
  const dry = makeKeeper(new DryRepo(repo), { dryRun: true });
  await dry.runOnce();
  for (const t of Object.values(dry.status)) assert.equal(t.lastError, null);
  assert.equal(dry.coinCount, 3);
  const afterA = await vaultOf(mintA.publicKey);
  assert.deepEqual(afterA, beforeA, "vault A unchanged");
  assert.equal((await vaultOf(mintC.publicKey)).active, false, "coin C was not activated");
  assert.equal(await bal(keeperKey.publicKey), keeperBal, "the keeper paid no fee");
  for (const table of ["coins", "vault_events", "reward_epochs", "reward_claims", "reward_accruals", "keeper_runs"]) {
    assert.equal((await one(`SELECT count(*)::int AS n FROM ${table}`)).n, 0, `${table} is empty`);
  }
  // DRY_RUN also works with no database at all
  const noDb = makeKeeper(new DryRepo(null), { dryRun: true });
  await noDb.runOnce();
  for (const t of Object.values(noDb.status)) assert.equal(t.lastError, null);
});

test("keeper pass: discover + activate, collect, randomised buyback, payouts, holder snapshot and rewards epoch, all indexed", async () => {
  const mint = mintA.publicKey;
  const v0 = await vaultOf(mint);
  const inbox0 = await bal(v0.inbox);
  const unbooked = unbookedLamports(inbox0, v0);
  assert.ok(unbooked >= SOL(2), "the direct transfer is waiting on the inbox");
  const supplyBefore = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const creatorBefore = await bal(creatorWallet);

  // crash injection: the process "dies" after the rewards transaction lands and before the database hears about it
  let crashed = false;
  const flaky: Repo = new Proxy(repo, {
    get(target, prop, receiver) {
      if (prop === "confirmEpoch" && !crashed) {
        return async () => {
          crashed = true;
          throw new Error("injected crash after post_rewards_epoch");
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  keeper = makeKeeper(flaky);
  await keeper.runOnce();
  for (const [name, t] of Object.entries(keeper.status)) assert.equal(t.lastError, null, `task ${name}`);
  assert.equal(crashed, true, "the injected crash happened");

  // discover
  const coins = await many("SELECT mint, name, symbol, uri, launcher, locked, active, graduated, buyback_bps, holders_bps, creator_bps FROM coins ORDER BY symbol");
  assert.deepEqual(coins.map((c) => [c.symbol, c.name, c.locked, c.active, c.graduated]), [
    ["KEEPA", "Keeper E2E Coin A", true, true, false],
    ["KEEPB", "Keeper E2E Coin", true, true, false],
    ["KEEPC", "Keeper E2E Coin", false, true, false],
  ]);
  assert.equal((await vaultOf(mintC.publicKey)).active, true, "the keeper bound coin C to its vault (permissionless activate)");
  assert.ok(coins.every((c) => c.launcher === launcher.publicKey.toBase58()));

  // collect: pump's curve fees + the direct transfer, split by the locked rules
  const v1 = await vaultOf(mint);
  assert.ok(v1.totalCollectedLamports >= unbooked, `collected ${v1.totalCollectedLamports}`);
  const creatorFees = v1.totalCollectedLamports - unbooked;
  assert.ok(creatorFees > 0n, "creator fees from the three trades arrived through pump's sweep + collect");
  console.log(`      collected ${v1.totalCollectedLamports} lamports (${creatorFees} of them pump.fun creator fees from 16 SOL of buys)`);

  // buyback: one chunk, inside the band the program enforces, burnt
  assert.ok(v1.totalBuybackSpentLamports > 0n && v1.totalBuybackSpentLamports <= SOL(0.2), `spent ${v1.totalBuybackSpentLamports}`);
  assert.ok(v1.totalTokensBurned > 0n);
  assert.equal(BigInt((await conn.getTokenSupply(mint)).value.amount), supplyBefore - v1.totalTokensBurned, "the supply shrank by exactly what was burnt");
  assert.equal(BigInt((await conn.getTokenAccountBalance(tokenAta(mint, v1.inbox))).value.amount), 0n, "nothing bought stays on the inbox");

  // payouts go to the addresses stored on-chain
  assert.equal((await bal(creatorWallet)) - creatorBefore, v1.totalCreatorPaidLamports);
  assert.ok(v1.totalCreatorPaidLamports > 0n && v1.creatorLamports === 0n);
  assert.equal(await bal(treasury), v1.totalPlatformPaidLamports);
  assert.ok(v1.totalPlatformPaidLamports > 0n);

  // rewards epoch 0: on-chain, and after the injected crash still `pending` in the database
  const epoch = await getRewardEpoch(conn, mint, 0, { programId });
  assert.ok(epoch, "epoch 0 exists on-chain");
  assert.ok(epoch.address.equals(epochPda(programId, v1.address, 0)));
  const row = await one("SELECT status, merkle_root, total_lamports::text AS total, num_leaves FROM reward_epochs WHERE mint = $1 AND epoch_id = 0", [mint.toBase58()]);
  assert.equal(row.status, "pending");
  assert.equal(row.merkle_root, Buffer.from(epoch.merkleRoot).toString("hex"));
  assert.equal(BigInt(row.total), epoch.totalLamports);
  const claims = await many("SELECT leaf_index, holder, amount_lamports::text AS amount, proof FROM reward_claims WHERE mint = $1 AND epoch_id = 0 ORDER BY leaf_index", [mint.toBase58()]);
  assert.equal(claims.length, epoch.numLeaves);
  // exactly the three traders: not the curve, the inbox, the vault or the dev lock (which hold far more)
  assert.deepEqual(claims.map((c) => c.holder).sort(), traders.map((t) => t.publicKey.toBase58()).sort());
  assert.deepEqual(claims.map((c) => c.holder), [traders[0]!, traders[1]!, traders[2]!].map((t) => t.publicKey.toBase58()), "largest holder first");
  assert.equal(claims.reduce((a, c) => a + BigInt(c.amount), 0n), epoch.totalLamports);
  const bucketBefore = epoch.totalLamports + v1.rewardsLamports;
  assert.ok(epoch.totalLamports * 2n <= bucketBefore, "at most half of the holder bucket");
  for (const c of claims) {
    assert.ok(BigInt(c.amount) >= epoch.minLeafLamports);
    const leaf = leafHash(epoch.address, { index: c.leaf_index, holder: new PublicKey(c.holder), amount: BigInt(c.amount) });
    assert.ok(verifyRewardProof(c.proof.map(fromHex), epoch.merkleRoot, leaf), `stored proof ${c.leaf_index} verifies against the on-chain root`);
  }
  // pro rata: the 10 SOL buyer gets more than the 5 SOL buyer, who gets more than the 1 SOL buyer
  assert.ok(BigInt(claims[0]!.amount) > BigInt(claims[1]!.amount) && BigInt(claims[1]!.amount) > BigInt(claims[2]!.amount));
  assert.deepEqual([...(await findProgramOwned(conn, [bondingCurvePda(mint).toBase58(), traders[0]!.publicKey.toBase58(), Keypair.generate().publicKey.toBase58()]))], [bondingCurvePda(mint).toBase58()]);

  // what was sent is on record
  const runs = await many("SELECT task, status, signature FROM keeper_runs WHERE mint = $1 ORDER BY id", [mint.toBase58()]);
  const ok = runs.filter((r) => r.status === "ok").map((r) => r.task);
  for (const task of ["collect", "buyback_and_burn", "pay_creator", "pay_platform", "post_rewards_epoch"]) assert.ok(ok.includes(task), `${task} recorded`);
  assert.ok(runs.filter((r) => r.status === "ok").every((r) => typeof r.signature === "string" && r.signature.length > 80));
  assert.equal(runs.filter((r) => r.status === "error").length, 1, "only the injected crash");
});

test("recovery and claims: the pending epoch is confirmed from the chain, claims are cranked after the challenge delay, events are indexed once", async () => {
  const mint = mintA.publicKey;
  const key = mint.toBase58();
  keeper = makeKeeper(repo);
  await keeper.runTask("discover");
  await keeper.runTask("rewards");
  assert.equal(keeper.status.rewards.lastError, null);
  const e = await one("SELECT status, extract(epoch FROM claim_start)::bigint AS claim_start, extract(epoch FROM expires_at)::bigint AS expires_at FROM reward_epochs WHERE mint = $1 AND epoch_id = 0", [key]);
  const epoch = (await getRewardEpoch(conn, mint, 0, { programId }))!;
  assert.deepEqual([e.status, BigInt(e.claim_start), BigInt(e.expires_at)], ["posted", epoch.claimStart, epoch.expiresAt], "confirmed from the chain, not re-posted");
  assert.equal((await vaultOf(mint)).nextEpoch, 1n, "no second epoch was posted for the same snapshot");
  assert.equal((await one("SELECT count(*)::int AS n FROM reward_accruals WHERE mint = $1 AND staged_epoch_id IS NOT NULL", [key])).n, 0, "staged accruals were applied");

  // before the challenge delay ends nothing is claimed
  const claims = await many("SELECT leaf_index, holder, amount_lamports::text AS amount FROM reward_claims WHERE mint = $1 AND epoch_id = 0 ORDER BY leaf_index", [key]);
  const balancesBefore = await Promise.all(claims.map((c) => bal(new PublicKey(c.holder))));
  if ((await chainTime()) < Number(epoch.claimStart) - 1) {
    await keeper.runTask("claims");
    assert.equal((await getRewardEpoch(conn, mint, 0, { programId }))!.claimedCount, 0, "no claim during the challenge delay");
  }
  await waitUntilChainTime(Number(epoch.claimStart) + 1);
  await keeper.runTask("claims");
  assert.equal(keeper.status.claims.lastError, null);
  const after = (await getRewardEpoch(conn, mint, 0, { programId }))!;
  assert.equal(after.claimedCount, claims.length);
  assert.equal(after.claimedLamports, after.totalLamports);
  for (let i = 0; i < claims.length; i++) {
    assert.equal((await bal(new PublicKey(claims[i]!.holder))) - balancesBefore[i]!, BigInt(claims[i]!.amount), `holder ${i} was paid exactly its leaf`);
  }
  // a second crank finds nothing left to do and pays nobody twice
  await keeper.runTask("claims");
  assert.equal((await getRewardEpoch(conn, mint, 0, { programId }))!.claimedLamports, after.totalLamports);

  // index
  await keeper.runTask("index");
  assert.equal(keeper.status.index.lastError, null);
  const kinds = async () => Object.fromEntries((await many("SELECT kind, count(*)::int AS n FROM vault_events WHERE mint = $1 GROUP BY kind", [key])).map((r) => [r.kind, r.n]));
  const k1 = await kinds();
  assert.ok(k1.collect >= 1 && k1.buyback_burn >= 1 && k1.pay_creator === 1 && k1.pay_platform === 1, JSON.stringify(k1));
  assert.equal(k1.reward_claim, claims.length);
  const names = (await many("SELECT DISTINCT event_name FROM vault_events WHERE mint = $1", [key])).map((r) => r.event_name);
  for (const n of ["VaultInitialized", "VaultActivated", "DevBuyExecuted", "FeesCollected", "BuybackBurned", "RewardsEpochPosted", "RewardClaimed"]) assert.ok(names.includes(n), `${n} indexed`);
  const v = await vaultOf(mint);
  const sums = await one(
    `SELECT coalesce(sum(lamports) FILTER (WHERE kind = 'collect'), 0)::text AS collected, coalesce(sum(lamports) FILTER (WHERE kind = 'buyback_burn'), 0)::text AS spent,
            coalesce(sum(tokens_burned), 0)::text AS burned, coalesce(sum(lamports) FILTER (WHERE kind = 'reward_claim'), 0)::text AS claimed
     FROM vault_events WHERE mint = $1`,
    [key],
  );
  assert.deepEqual([BigInt(sums.collected), BigInt(sums.spent), BigInt(sums.burned), BigInt(sums.claimed)], [v.totalCollectedLamports, v.totalBuybackSpentLamports, v.totalTokensBurned, v.totalRewardsClaimedLamports], "indexed amounts equal the vault's own lifetime counters");
  const bb = await one("SELECT signature, lamports::text AS lamports, tokens_bought::text AS bought, tokens_burned::text AS burned, data FROM vault_events WHERE mint = $1 AND kind = 'buyback_burn' ORDER BY id LIMIT 1", [key]);
  assert.equal(bb.bought, bb.burned);
  assert.ok(BigInt(bb.data.minTokensOut) > 0n && BigInt(bb.bought) >= BigInt(bb.data.minTokensOut), "the buyback cleared the slippage bound computed from live reserves");
  assert.ok((await conn.getTransaction(bb.signature, { maxSupportedTransactionVersion: 0 }))?.meta?.err === null, "the stored signature is the real transaction");
  const dbClaims = await many("SELECT claimed, claim_signature FROM reward_claims WHERE mint = $1 AND epoch_id = 0", [key]);
  assert.ok(dbClaims.every((c) => c.claimed && c.claim_signature));
  const ep = await one("SELECT claimed_count, claimed_lamports::text AS claimed FROM reward_epochs WHERE mint = $1 AND epoch_id = 0", [key]);
  assert.deepEqual([ep.claimed_count, BigInt(ep.claimed)], [claims.length, after.totalLamports]);
  const coin = await one("SELECT total_collected_lamports::text AS c, total_tokens_burned::text AS b, last_indexed_signature FROM coins WHERE mint = $1", [key]);
  assert.deepEqual([BigInt(coin.c), BigInt(coin.b)], [v.totalCollectedLamports, v.totalTokensBurned]);

  // idempotent: index again, then wipe the cursor and index everything a second time
  const total = (await one("SELECT count(*)::int AS n FROM vault_events")).n;
  await keeper.runTask("index");
  assert.equal((await one("SELECT count(*)::int AS n FROM vault_events")).n, total);
  await db.query("UPDATE coins SET last_indexed_signature = NULL");
  await keeper.runTask("index");
  assert.equal((await one("SELECT count(*)::int AS n FROM vault_events")).n, total, "re-reading the whole history adds nothing");
  const ep2 = await one("SELECT claimed_count, claimed_lamports::text AS claimed FROM reward_epochs WHERE mint = $1 AND epoch_id = 0", [key]);
  assert.deepEqual([ep2.claimed_count, BigInt(ep2.claimed)], [claims.length, after.totalLamports], "claims are not counted twice");
  assert.equal(await kinds().then((k) => k.reward_claim), claims.length);
});

test("rewards bookkeeping: a pending epoch that never landed is abandoned; an expired epoch is closed", async () => {
  const mint = mintA.publicKey;
  const key = mint.toBase58();
  const v = await vaultOf(mint);
  // a post that was written to the database and then never reached the chain (10 minutes ago)
  await db.query(
    `INSERT INTO reward_epochs (mint, epoch_id, epoch_address, merkle_root, total_lamports, num_leaves, claim_window_secs, snapshot_slot, status, created_at)
     VALUES ($1, $2, $3, $4, 1000000, 1, 12, 1, 'pending', now() - interval '10 minutes')`,
    [key, v.nextEpoch.toString(), epochPda(programId, v.address, v.nextEpoch).toBase58(), "ab".repeat(32)],
  );
  await db.query("INSERT INTO reward_claims (mint, epoch_id, leaf_index, holder, amount_lamports, proof) VALUES ($1, $2, 0, $3, 1000000, '{}')", [key, v.nextEpoch.toString(), traders[0]!.publicKey.toBase58()]);
  await db.query("INSERT INTO reward_accruals (mint, holder, lamports, staged_lamports, staged_epoch_id) VALUES ($1, 'ghost', 0, 5, $2)", [key, v.nextEpoch.toString()]);
  // keep the keeper from posting a real epoch in this pass, so only the reconciliation is observed
  const idle = makeKeeper(repo, { minRewardsEpochLamports: 10n ** 15n });
  await idle.runTask("discover");
  await waitUntilChainTime(Number((await getRewardEpoch(conn, mint, 0, { programId }))!.expiresAt) + 1);
  await idle.runTask("rewards");
  assert.equal(idle.status.rewards.lastError, null);
  assert.equal((await one("SELECT status FROM reward_epochs WHERE mint = $1 AND epoch_id = $2", [key, v.nextEpoch.toString()])).status, "abandoned");
  assert.equal((await one("SELECT count(*)::int AS n FROM reward_claims WHERE mint = $1 AND epoch_id = $2", [key, v.nextEpoch.toString()])).n, 0);
  assert.equal((await one("SELECT count(*)::int AS n FROM reward_accruals WHERE holder = 'ghost'")).n, 0);
  // epoch 0 is past its window: closed on-chain, rent back to the key that posted it, marked in the database
  assert.equal(await getRewardEpoch(conn, mint, 0, { programId }), null, "epoch 0 was closed on-chain");
  assert.equal((await one("SELECT status FROM reward_epochs WHERE mint = $1 AND epoch_id = 0", [key])).status, "expired");
  assert.equal((await listRewardEpochs(conn, mint, { programId })).length, 0);
  assert.equal((await vaultOf(mint)).rewardsReservedLamports, 0n);

  // the next real epoch reuses the abandoned id without a conflict
  const real = makeKeeper(repo);
  await real.runTask("discover");
  await real.runTask("rewards");
  assert.equal(real.status.rewards.lastError, null);
  const e1 = await one("SELECT status, num_leaves FROM reward_epochs WHERE mint = $1 AND epoch_id = $2", [key, v.nextEpoch.toString()]);
  assert.equal(e1.status, "posted");
  assert.ok(await getRewardEpoch(conn, mint, v.nextEpoch, { programId }));
});

test("graduation: the keeper runs pump's migration, collects PumpSwap creator fees and buys back on the pool", async () => {
  const mint = mintB.publicKey;
  const key = mint.toBase58();
  const whale = traders[0]!;
  for (let i = 0; i < 6 && !(await getCoinMarket(conn, mint)).curve!.complete; i++) await traderBuy(whale, mint, SOL(30));
  let market = await getCoinMarket(conn, mint, { programId });
  assert.deepEqual([market.curve!.complete, market.pool, market.venue], [true, null, null], "curve complete, not migrated yet: nowhere to trade");

  const k = makeKeeper(repo);
  await k.runTask("discover");
  assert.equal(k.status.discover.lastError, null);
  market = await getCoinMarket(conn, mint, { programId });
  assert.ok(market.pool && market.graduated && market.venue === "pool", "the keeper ran migrate_v2");
  assert.ok(market.pool.address.equals(canonicalPoolPda(mint)));
  assert.ok(market.pool.coinCreator!.equals(inboxPda(programId, mint)), "the pool's coin creator is still the vault's inbox");
  assert.equal((await one("SELECT graduated, curve_complete FROM coins WHERE mint = $1", [key])).graduated, true);

  // trades on the pool leave creator fees there
  const amm = new OnlinePumpAmmSdk(conn);
  for (const v2 of [true, false]) {
    const state = await amm.swapSolanaState(market.pool.address, whale.publicKey);
    await sendLegacy(await PUMP_AMM_SDK.buyQuoteInput(state, new BN(SOL(10).toString()), 5, { v2 }), [whale]);
  }
  const v0 = await vaultOf(mint);
  await k.runTask("collect");
  assert.equal(k.status.collect.lastError, null);
  const v1 = await vaultOf(mint);
  assert.ok(v1.totalCollectedLamports > v0.totalCollectedLamports, "fees collected after graduation");
  await k.runTask("index");
  const viaAmm = await many("SELECT lamports::text AS lamports FROM vault_events WHERE mint = $1 AND kind = 'collect' AND (data->>'viaAmmCpi')::boolean", [key]);
  assert.ok(viaAmm.length >= 1 && BigInt(viaAmm[0]!.lamports) > 0n, "collect_amm booked PumpSwap creator fees");

  // buyback on the pool (coin B sends 100% of its fees to buyback-and-burn)
  await waitUntilChainTime(Number(v1.lastBuybackTs + v1.buybackMinIntervalSecs) + 1);
  const poolNow = (await getCoinMarket(conn, mint, { programId })).pool!; // reserves the buyback trades against
  await k.runTask("buyback");
  assert.equal(k.status.buyback.lastError, null);
  const v2 = await vaultOf(mint);
  assert.ok(v2.totalBuybackSpentLamports > v1.totalBuybackSpentLamports, "bought back on the pool");
  assert.ok(v2.totalTokensBurned > v1.totalTokensBurned);
  await k.runTask("index");
  const onAmm = await one("SELECT lamports::text AS lamports, tokens_burned::text AS burned, data FROM vault_events WHERE mint = $1 AND kind = 'buyback_burn' AND (data->>'onAmm')::boolean ORDER BY id DESC LIMIT 1", [key]);
  assert.ok(onAmm, "pool buyback indexed");
  console.log(`      pool buyback: spent ${onAmm.lamports} lamports against ${poolNow.quoteReserves} of quote reserves, burned ${onAmm.burned}`);
  assert.ok(BigInt(onAmm.lamports) <= (poolNow.quoteReserves * 25n) / 10_000n, "inside the 25 bps pool impact cap");
  assert.ok(BigInt(onAmm.lamports) >= 1_000_000n, "at least the program's minimum spend");
  assert.ok(BigInt(onAmm.burned) >= BigInt(onAmm.data.minTokensOut));
  // too soon for another chunk: the keeper does not send one
  const runsBefore = (await one("SELECT count(*)::int AS n FROM keeper_runs WHERE mint = $1 AND task LIKE 'buyback%'", [key])).n;
  await k.runTask("buyback");
  assert.equal((await one("SELECT count(*)::int AS n FROM keeper_runs WHERE mint = $1 AND task LIKE 'buyback%'", [key])).n, runsBefore);
});

test("loop: start, healthy, graceful stop; the keeper key gained nothing but spent fees", async () => {
  const k = makeKeeper(repo);
  k.start();
  await sleep(2500);
  assert.ok(k.status.discover.runs >= 1);
  assert.ok(Date.now() - k.lastLoopAt < 60_000);
  assert.equal(await k.stop(60_000), true, "stopped cleanly after the task in flight");
  assert.equal(k.isStopping, true);
  const errors = await many("SELECT task, error FROM keeper_runs WHERE status = 'error' AND error NOT LIKE '%injected crash%'");
  assert.deepEqual(errors, [], "no keeper transaction failed in the whole run");
  const end = await bal(keeperKey.publicKey);
  assert.ok(end < SOL(5), "the keeper only ever paid fees and rent; no fee income or user funds landed on it");
  console.log(`      keeper spent ${(Number(SOL(5) - end) / 1e9).toFixed(6)} SOL on fees and rent over the run`);
});
