// End-to-end, version 2: @bop/sdk launches three coins on the local test bed
// (pump.fun's real programs + the bop_vault TEST build): a SOL coin and a USDC
// coin with every feature switched on, and a custom-pair coin (a quote-control
// token). Two wallets trade them through the SDK's trading builders; the keeper
// then runs against them with a real PostgreSQL: fee collection, buyback and
// burn, team payouts, loyalty-weighted epochs with claims, burn milestones,
// graduation with the split switching, dev-lock milestones paying holders, and
// the trades index. Started by scripts/test-keeper.sh. Local validator only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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
  type TransactionInstruction,
  type VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction } from "@solana/spl-token";
import {
  INBOX_RESERVE_LAMPORTS,
  USDC_MINT,
  buildBuyTransaction,
  buildLaunchTransaction,
  buildMigrateTransaction,
  buildSellTransaction,
  fetchRecentTrades,
  canonicalPoolPda,
  createTokenAccountInstruction,
  devLockPda,
  fromHex,
  getCoinMarket,
  getCreatorFeeLimits,
  getCurveProgress,
  getGraduationStatus,
  getLaunchLookupAddresses,
  getMarketCap,
  getMilestones,
  getPlatformState,
  getRewardEpoch,
  getTopHolders,
  getTradeState,
  getVaultState,
  inboxPda,
  initializePlatformInstruction,
  leafHash,
  listVaults,
  lookupTableInstructions,
  quoteBuy,
  quoteSell,
  splitFees,
  tokenAta,
  toHex,
  updatePlatformInstruction,
  vaultPda,
  verifyEpochFile,
  verifyRewardProof,
  epochFileCommitment,
  USDC_QUOTE,
  type Ctx,
  type LaunchPlan,
  type QuoteRef,
} from "@bop/sdk";
import { Chain } from "../../src/chain.js";
import { loadConfig, type Config } from "../../src/config.js";
import { Keeper } from "../../src/keeper.js";
import { createLogger } from "../../src/log.js";
import { DryRepo, PgRepo, type Repo } from "../../src/repo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "../../../..");
const RPC = process.env.SPIKE_RPC ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(RPC).hostname)) throw new Error(`refusing to run against non-local RPC ${RPC}`);
const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) throw new Error("TEST_DATABASE_URL is not set: run scripts/test-keeper.sh");

const loadKey = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(ROOT, ".keys", `${name}.json`), "utf8"))));
const conn = new Connection(RPC, "confirmed");
const admin = loadKey("bop-admin"); // upgrade authority of the local deployment
const fixtureMintAuthority = loadKey("spike-payer"); // local mint authority of the USDC and quote-control fixtures
const programId = loadKey("bop_vault-keypair").publicKey;
const ctx: Ctx = { connection: conn, programId };
/** The quote-control fixture: a plain SPL Token mint pump.fun lists as a quote on the test bed. */
const DOGE = new PublicKey("DoGEV7LASBkQbibMc5k5vKnTZoMg423GpJ5QtJEGfm7R");

// per-run stand-ins: none of these is a real treasury or operator key
const keeperKey = Keypair.generate();
const guardian = Keypair.generate();
const treasury = Keypair.generate().publicKey;
const launcher = Keypair.generate();
const creatorWallet = Keypair.generate().publicKey;
const team = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
/** alice and bob trade every coin through the SDK's trading builders; carol buys late (the loyalty weighting must show it); whale completes curves. */
const alice = Keypair.generate();
const bob = Keypair.generate();
const carol = Keypair.generate();
const whale = Keypair.generate();
const mintS = Keypair.generate(); // SOL, every feature
const mintU = Keypair.generate(); // USDC, every feature
const mintC = Keypair.generate(); // custom pair: priced in the quote-control token

const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
const USD = (n: number) => BigInt(Math.round(n * 1e6));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bal = async (k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));
const tokenBal = async (account: PublicKey) => {
  const info = await conn.getAccountInfo(account, "confirmed");
  return info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : 0n;
};
const quietLog = createLogger(process.env.E2E_LOG === "1" ? "debug" : "error", { service: "keeper-e2e" });
const note = (s: string) => console.log(`      ${s}`);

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
  while ((await chainTime()) < ts) await sleep(300);
}
/** Mints test quote tokens (the fixtures' mint authority is a local key; this exists only on the test bed). */
async function mintQuote(mint: PublicKey, to: PublicKey, amount: bigint) {
  const ata = tokenAta(mint, to, TOKEN_PROGRAM_ID);
  await sendLegacy([createAssociatedTokenAccountIdempotentInstruction(fixtureMintAuthority.publicKey, ata, to, mint, TOKEN_PROGRAM_ID), createMintToInstruction(mint, ata, fixtureMintAuthority.publicKey, amount)], [fixtureMintAuthority]);
}
/** A buy through the SDK's trading builder, signed by an ordinary wallet. Returns the quote it was built from and what arrived. */
async function buy(who: Keypair, mint: PublicKey, quoteIn: bigint, slippageBps?: number) {
  const coin = tokenAta(mint, who.publicKey);
  const before = await tokenBal(coin);
  const built = await buildBuyTransaction({ connection: conn, user: who.publicKey, mint, quoteIn, slippageBps });
  const sent = await sendSigned(built.transaction, [who]);
  const got = (await tokenBal(coin)) - before;
  assert.ok(got >= built.quote.minTokensOut, `buy delivered ${got}, below the minimum ${built.quote.minTokensOut}`);
  return { ...built, got, signature: sent.signature };
}
async function sell(who: Keypair, mint: PublicKey, tokensIn: bigint, quote: QuoteRef, slippageBps?: number) {
  const account = quote.kind === 0 ? null : tokenAta(quote.mint, who.publicKey, quote.tokenProgram);
  const before = account ? await tokenBal(account) : await bal(who.publicKey);
  const built = await buildSellTransaction({ connection: conn, user: who.publicKey, mint, tokensIn, slippageBps });
  const sent = await sendSigned(built.transaction, [who]);
  const got = (account ? await tokenBal(account) : await bal(who.publicKey)) - before;
  return { ...built, got, signature: sent.signature };
}

let db: pg.Client;
let dbName: string;
let dbUrl: string;
let repo: PgRepo;
let cfg: Config;
let keeper: Keeper;
let lookupTable: AddressLookupTableAccount;
let dogeQuote: QuoteRef;
let dogeUnit: bigint; // 10^decimals of the quote-control token
const plans: Record<string, LaunchPlan> = {};
const one = async <T = any>(sql: string, params: unknown[] = []): Promise<T> => (await db.query(sql, params)).rows[0];
const many = async <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query(sql, params)).rows;
const vaultOf = async (mint: PublicKey) => {
  const v = await getVaultState(conn, mint, { programId });
  assert.ok(v, "vault exists");
  return v;
};
const noErrors = (k: Keeper, ...tasks: (keyof Keeper["status"])[]) => {
  for (const t of tasks.length ? tasks : (Object.keys(k.status) as (keyof Keeper["status"])[])) assert.equal(k.status[t].lastError, null, `task ${t}`);
};

function makeKeeper(r: Repo, over: Partial<Config> = {}): Keeper {
  const c = { ...cfg, ...over };
  const chain = new Chain({ connection: conn, programId, payer: c.keeper, dryRun: c.dryRun, priorityFeeMicroLamports: 0, log: quietLog, confirmPollMs: c.confirmPollMs });
  return new Keeper(c, chain, r, quietLog);
}
/** Runs keeper tasks in turn until `done()` or the time is up. */
async function runUntil(k: Keeper, tasks: (keyof Keeper["status"])[], done: () => Promise<boolean>, timeoutMs: number, what: string) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    for (const t of tasks) {
      await k.runTask(t);
      assert.equal(k.status[t].lastError, null, `task ${t} while waiting for ${what}`);
    }
    if (await done()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}

const TEST_LIMITS = { intervalSecs: 2, minConfirmSecs: 24, minConfirmSecsDev: 24, maxConfirmSecs: 2016 * 2 };
const coins = () => [
  { name: "S", mint: mintS.publicKey, quote: { kind: 0, mint: new PublicKey("So11111111111111111111111111111111111111112"), tokenProgram: TOKEN_PROGRAM_ID } as QuoteRef, unit: SOL(1) },
  { name: "U", mint: mintU.publicKey, quote: USDC_QUOTE, unit: USD(1) },
  { name: "C", mint: mintC.publicKey, quote: dogeQuote, unit: dogeUnit },
];

before(async () => {
  const info = await conn.getAccountInfo(programId);
  assert.ok(info?.executable, `bop_vault is not deployed at ${programId.toBase58()}: run scripts/test-keeper.sh`);
  for (const k of [launcher, alice, bob, carol]) await airdrop(k.publicKey, 200);
  await airdrop(whale.publicKey, 2000);
  await airdrop(keeperKey.publicKey, 5);
  await airdrop(guardian.publicKey, 1);
  await airdrop(fixtureMintAuthority.publicKey, 10);
  const doge = await conn.getAccountInfo(DOGE);
  assert.ok(doge && doge.owner.equals(TOKEN_PROGRAM_ID), "the quote-control fixture is loaded (scripts/spike/fixtures/v2-extra)");
  dogeUnit = 10n ** BigInt(doge.data[44]!);
  dogeQuote = { kind: 2, mint: DOGE, tokenProgram: TOKEN_PROGRAM_ID };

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
  assert.deepEqual(applied.applied, ["0000_schema", "0001_coin_metadata", "0002_metadata_limits", "0003_vault_v2", "0004_trades", "0005_growth_v3"]);

  cfg = loadConfig({
    RPC_URL: RPC,
    DATABASE_URL: dbUrl,
    KEEPER_KEYPAIR: JSON.stringify([...keeperKey.secretKey]),
    BOP_VAULT_PROGRAM_ID: programId.toBase58(),
    PORT: "0",
    MIN_COLLECT_LAMPORTS: "1000000",
    MIN_PAYOUT_LAMPORTS: "1000000",
    MIN_REWARDS_EPOCH_LAMPORTS: "5000000",
    TOKEN_QUOTE_THRESHOLD_DIVISOR: "300000",
    // the TEST build of the program: 6 s challenge delay, 5 s minimum claim window, 4 s latch fallback, 2 s milestone intervals
    REWARDS_CLAIM_DELAY_SECS: "6",
    REWARDS_CLAIM_WINDOW_SECS: "900",
    LATCH_FALLBACK_SECS: "4",
    REARM_COOLDOWN_SECS: "2",
    OBSERVE_MIN_DELAY_SECS: "0",
    OBSERVE_MAX_DELAY_SECS: "0",
    SAMPLE_PERIOD_SLOTS: "48",
    MIN_WINDOW_SAMPLES: "3",
    CONFIRM_POLL_MS: "100",
    BUYBACK_JITTER_SECS: "0",
  });
  repo = PgRepo.connect(dbUrl, false);
});

after(async () => {
  await keeper?.stop(5_000);
  await repo?.close().catch(() => {});
  await db?.end().catch(() => {});
});

test("platform setup through the SDK: every address is the caller's; USDC and custom pairs are switched on by the admin", async () => {
  assert.equal(await getPlatformState(conn, { programId }), null, "fresh ledger expected");
  await sendLegacy([await initializePlatformInstruction(ctx, { upgradeAuthority: admin.publicKey, admin: admin.publicKey, guardian: guardian.publicKey, treasury, rewardsAuthority: keeperKey.publicKey, platformFeeBps: 100, minClaimWindowSecs: 5 })], [admin]);
  let p = (await getPlatformState(conn, { programId }))!;
  assert.deepEqual([p.platformFeeBps, p.treasury.toBase58(), p.rewardsAuthority.toBase58(), p.guardian.toBase58(), p.allowedQuoteKinds], [100, treasury.toBase58(), keeperKey.publicKey.toBase58(), guardian.publicKey.toBase58(), 1]);
  // before the admin switches it on, a USDC launch is refused when it is built
  const base = { connection: conn, programId, launcher: launcher.publicKey, mint: Keypair.generate().publicKey, name: "x", symbol: "X", uri: "https://example.invalid/x.json", mayhemMode: false, creatorPayoutWallet: creatorWallet, rules: { bonding: { buybackBurnBps: 10_000, holderRewardsBps: 0, creatorPayoutBps: 0 }, locked: false } };
  await assert.rejects(buildLaunchTransaction({ ...base, quote: { kind: "usdc" } }), /switched off/);
  await sendLegacy([await updatePlatformInstruction(ctx, { admin: admin.publicKey, allowedQuoteKinds: 0b1111 })], [admin]);
  p = (await getPlatformState(conn, { programId }))!;
  assert.equal(p.allowedQuoteKinds, 0b1111);

  // the platform lookup table: the static addresses of a SOL launch and of a USDC launch
  const addresses = new Map<string, PublicKey>();
  for (const q of [undefined, USDC_QUOTE]) for (const a of await getLaunchLookupAddresses(ctx, q)) addresses.set(a.toBase58(), a);
  const list = [...addresses.values()];
  assert.ok(list.length >= 12 && list.length <= 60, `${list.length} static launch addresses`);
  const lut = lookupTableInstructions({ authority: admin.publicKey, payer: admin.publicKey, recentSlot: await conn.getSlot("finalized"), addresses: list });
  await sendLegacy([lut.create], [admin]);
  for (const ext of lut.extend) await sendLegacy([ext], [admin]);
  const start = await conn.getSlot("confirmed");
  while ((await conn.getSlot("confirmed")) < start + 2) await sleep(200);
  lookupTable = (await conn.getAddressLookupTable(lut.table)).value!;
  assert.equal(lookupTable.state.addresses.length, list.length);
  // the treasury's quote token accounts are the platform operator's to create, once per quote
  await sendLegacy([createTokenAccountInstruction({ payer: admin.publicKey, owner: treasury, tokenMint: USDC_MINT, tokenProgram: TOKEN_PROGRAM_ID }), createTokenAccountInstruction({ payer: admin.publicKey, owner: treasury, tokenMint: DOGE, tokenProgram: TOKEN_PROGRAM_ID })], [admin]);
});

test("buildLaunchTransaction v2: a SOL coin and a USDC coin with every feature, and a custom-pair coin with a chosen creator fee rate", async () => {
  const now = Math.floor(Date.now() / 1000);
  const teamList = [
    { wallet: team[0]!.publicKey, bps: 5000 },
    { wallet: team[1]!.publicKey, bps: 3000 },
    { wallet: team[2]!.publicKey, bps: 2000 },
  ];
  const full = {
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    uri: "https://example.invalid/a.json",
    mayhemMode: false,
    creatorPayoutWallet: creatorWallet,
    team: teamList,
    // F1: two splits; F4: a burn reserve share in both
    rules: { bonding: { buybackBurnBps: 3000, holderRewardsBps: 3000, creatorPayoutBps: 2000, burnReserveBps: 2000 }, graduated: { buybackBurnBps: 2000, holderRewardsBps: 4000, creatorPayoutBps: 3000, burnReserveBps: 1000 }, locked: true },
    // F2
    loyalty: { boostBps: 5000, lookbackSeconds: 86_400 },
    reserveDeadline: now + 30 * 86_400,
    lookupTables: [lookupTable],
  };
  const seedSol = 30_000_000_000n;
  const msSol = { confirmSeconds: 24, testLimits: TEST_LIMITS, items: [{ threshold: SOL(160), burnReserveReleaseBps: 5000 }, { threshold: SOL(700), burnReserveReleaseBps: 5000, devReleaseBps: 2500 }] };
  const baseS = { ...full, mint: mintS.publicKey, name: "Keeper E2E Sol", symbol: "KSOL", buyback: { maxSpend: SOL(0.2), minIntervalSeconds: 10, maxSlippageBps: 500 }, milestones: msSol, devBuy: { solAmount: "0.5", slippageBps: 500, cliffSeconds: 3600, vestSeconds: 86_400 } };

  // what the builder refuses before anything is signed
  await assert.rejects(buildLaunchTransaction({ ...baseS, mayhemMode: true }), /mayhem/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, rules: { ...baseS.rules, bonding: { ...baseS.rules.bonding, burnReserveBps: 2001 } } }), /sum to 10000/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, team: [teamList[0]!, { wallet: team[1]!.publicKey, bps: 4000 }] }), /team shares must sum/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, milestones: { ...msSol, items: [{ threshold: seedSol, burnReserveReleaseBps: 5000 }] } }), /2 x the seed/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, milestones: { ...msSol, items: [msSol.items[0]!, { threshold: SOL(500), devReleaseBps: 2500 }] } }), /1\.5 x the graduation market cap/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, milestones: { ...msSol, items: [msSol.items[0]!, { threshold: SOL(700), devReleaseBps: 2600 }] } }), /25%/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, milestones: { confirmSeconds: 24, items: msSol.items } }), /confirmation time/, "production limits apply unless test limits are passed");
  await assert.rejects(buildLaunchTransaction({ ...baseS, reserveDeadline: undefined }), /reserveDeadline/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, maxPlatformFeeBps: 50 }), /platform fee is 100 bps/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, devBuy: undefined }), /need a dev buy/);
  await assert.rejects(buildLaunchTransaction({ ...baseS, quote: { kind: "custom", mint: DOGE } }), /SOL and USDC coins only/);

  // ---- S: SOL, everything ----
  const s = (plans.S = await buildLaunchTransaction(baseS));
  note(`SOL launch: ${s.transactions.map((t) => `${t.label} ${t.bytes} bytes`).join(" + ")}; seed ${s.seed}, launch market cap ${Number(s.launchMarketCap) / 1e9} SOL, graduation ${Number(s.graduationMarketCap) / 1e9} SOL`);
  assert.deepEqual([s.binding, s.quote.kind, s.seed, s.seedRange.min, s.seedRange.max], ["dev-buy", 0, seedSol, seedSol, seedSol]);
  assert.ok(s.transactions.every((t) => t.bytes <= 1232 && t.transaction.signatures.every((sig) => sig.every((b) => b === 0))), "unsigned and within the size limit");
  assert.equal(s.transactions[s.transactions.length - 1]!.label === "launch" || s.transactions[s.transactions.length - 1]!.label === "create", true);
  assert.ok(s.cost.milestonesRent > 0n && s.cost.devBuyAmount === SOL(0.5) && s.cost.totalQuoteTokens === 0n && s.cost.totalLamports > SOL(0.5));
  for (const t of s.transactions) await sendSigned(t.transaction, [launcher, mintS]);
  const vs = await vaultOf(mintS.publicKey);
  assert.deepEqual([vs.active, vs.locked, vs.devBuyDone, vs.graduated, vs.quote.kind, vs.seed, vs.gradCap, vs.hasMilestones, vs.devHasShares], [true, true, true, false, 0, seedSol, s.graduationMarketCap, true, true]);
  assert.deepEqual(vs.splits, [{ buybackBps: 3000, holdersBps: 3000, creatorBps: 2000, reserveBps: 2000 }, { buybackBps: 2000, holdersBps: 4000, creatorBps: 3000, reserveBps: 1000 }]);
  assert.deepEqual(vs.team.map((t) => [t.wallet.toBase58(), t.bps, t.owed]), teamList.map((t) => [t.wallet.toBase58(), t.bps, 0n]));
  assert.deepEqual([vs.loyaltyMode, vs.loyaltyBoostBps, vs.loyaltyLookbackSecs, vs.minEligibleBalance, vs.reserveDeadlineTs], [1, 5000, 86_400n, 10_000_000_000n, BigInt(now + 30 * 86_400)]);
  assert.ok(vs.devLockedTokens >= s.devBuy!.minTokensOut && vs.devHolderAllocTokens === (vs.devLockedTokens * 2500n) / 10_000n && vs.devCreatorPortionTokens === vs.devLockedTokens - vs.devHolderAllocTokens);
  assert.equal(await tokenBal(devLockPda(programId, mintS.publicKey)), vs.devLockedTokens);
  const mss = (await getMilestones(conn, mintS.publicKey, { programId }))!;
  assert.deepEqual(mss.items.map((m) => [m.threshold, m.reserveReleaseBps, m.devReleaseBps, m.fired]), [[SOL(160), 5000, 0, false], [SOL(700), 5000, 2500, false]]);
  assert.deepEqual([mss.intervals, mss.needGood, mss.maxBad, mss.next, mss.windowOpen], [12, 10, 1, 0, false]);

  // ---- U: USDC, everything; the dev buy is paid in USDC ----
  await mintQuote(USDC_MINT, launcher.publicKey, USD(100));
  const u = (plans.U = await buildLaunchTransaction({
    ...full,
    mint: mintU.publicKey,
    name: "Keeper E2E Usdc",
    symbol: "KUSD",
    quote: { kind: "usdc" },
    milestones: { confirmSeconds: 24, testLimits: TEST_LIMITS, items: [{ threshold: USD(23_000), burnReserveReleaseBps: 10_000 }, { threshold: USD(130_000), devReleaseBps: 2500 }] },
    devBuy: { amount: USD(50), slippageBps: 500, cliffSeconds: 0, vestSeconds: 0 },
  }));
  note(`USDC launch: ${u.transactions.map((t) => `${t.label} ${t.bytes} bytes`).join(" + ")}; seed ${Number(u.seed) / 1e6} USDC, graduation market cap ${Number(u.graduationMarketCap) / 1e6} USDC`);
  assert.deepEqual([u.quote.kind, u.quoteDecimals, u.cost.totalQuoteTokens, u.cost.inboxQuoteAccountRent > 0n, u.cost.customPairRentPrepay], [1, 6, USD(50), true, 0n]);
  await assert.rejects(buildLaunchTransaction({ ...full, mint: mintU.publicKey, name: "x", symbol: "X", quote: { kind: "usdc" }, devBuy: { solAmount: 1, slippageBps: 500, cliffSeconds: 0, vestSeconds: 0 } }), /solAmount is for SOL coins/);
  const launcherUsdc = tokenAta(USDC_MINT, launcher.publicKey, TOKEN_PROGRAM_ID);
  const usdcBefore = await tokenBal(launcherUsdc);
  for (const t of u.transactions) await sendSigned(t.transaction, [launcher, mintU]);
  const vu = await vaultOf(mintU.publicKey);
  assert.deepEqual([vu.active, vu.devBuyDone, vu.quote.kind, vu.quote.mint.toBase58(), vu.quoteDecimals, vu.seed, vu.gradCap], [true, true, 1, USDC_MINT.toBase58(), 6, u.seed, u.graduationMarketCap]);
  assert.ok(usdcBefore - (await tokenBal(launcherUsdc)) <= USD(50) && usdcBefore - (await tokenBal(launcherUsdc)) > USD(49), "the dev buy was paid in USDC");
  assert.ok(vu.buybackMaxSpend === u.seed / 3000n, "default per-call maximum is seed / 3000 for a token quote");

  // ---- C: custom pair on the quote-control token, creator fee rate chosen inside pump.fun's live limits ----
  const limits = await getCreatorFeeLimits(conn);
  note(`pump.fun creator fee limits read on chain: configurable ${limits.configurable}, ${limits.minBps} to ${limits.maxBps} bps (pool gate ${limits.poolConfigurable}, max ${limits.poolMaxBps})`);
  assert.ok(limits.configurable && limits.minBps >= 1 && limits.maxBps >= limits.minBps);
  const baseC = {
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    mint: mintC.publicKey,
    name: "Keeper E2E Custom",
    symbol: "KCUS",
    uri: "https://example.invalid/c.json",
    mayhemMode: false,
    creatorPayoutWallet: creatorWallet,
    team: [{ wallet: team[0]!.publicKey, bps: 6000 }, { wallet: team[1]!.publicKey, bps: 4000 }],
    rules: { bonding: { buybackBurnBps: 4000, holderRewardsBps: 4000, creatorPayoutBps: 2000 }, graduated: { buybackBurnBps: 1000, holderRewardsBps: 4000, creatorPayoutBps: 5000 }, locked: true },
    loyalty: { boostBps: 10_000, lookbackSeconds: 86_400 },
    lookupTables: [lookupTable],
  };
  await assert.rejects(buildLaunchTransaction({ ...baseC, quote: { kind: "custom", mint: DOGE, creatorFeeBps: limits.maxBps + 1 } }), /creator fee rate of/);
  await assert.rejects(buildLaunchTransaction({ ...baseC, quote: { kind: "custom", mint: DOGE, creatorFeeBps: limits.minBps - 1 || 100_000 } }), /creator fee rate of/);
  await assert.rejects(buildLaunchTransaction({ ...baseC, quote: { kind: "custom", mint: USDC_MINT } }), /choose that pair/);
  const rate = Math.min(80, limits.maxBps);
  const c = (plans.C = await buildLaunchTransaction({ ...baseC, quote: { kind: "custom", mint: DOGE, creatorFeeBps: rate } }));
  note(`custom-pair launch: ${c.transactions.map((t) => `${t.label} ${t.bytes} bytes`).join(" + ")}; seed ${Number(c.seed) / Number(dogeUnit)} quote tokens; creator fee rate sent ${c.creatorFee!.sentBps} bps`);
  assert.deepEqual([c.quote.kind, c.binding, c.creatorFee!.sentBps, c.cost.customPairRentPrepay, c.milestones], [2, "activate", rate, 12_000_000n, null]);
  for (const t of c.transactions) await sendSigned(t.transaction, [launcher, mintC]);
  const vc = await vaultOf(mintC.publicKey);
  assert.deepEqual([vc.active, vc.quote.kind, vc.quote.mint.toBase58(), vc.pumpCreatorFeeBpsAtLaunch, vc.rentPrepaidLamports, vc.seed, vc.hasMilestones], [true, 2, DOGE.toBase58(), rate, 12_000_000n, c.seed, false]);
  const mc = await getCoinMarket(conn, mintC.publicKey, { programId, quoteMint: DOGE });
  assert.deepEqual([mc.curve!.creatorFeeBps, mc.venue, mc.unsupportedReason, mc.quoteDecimals], [BigInt(rate), "curve", null, Number(dogeUnit.toString().length - 1)]);
  assert.deepEqual((await listVaults(conn, { programId })).map((v) => v.mint.toBase58()).sort(), [mintS, mintU, mintC].map((m) => m.publicKey.toBase58()).sort());
});

test("trading builders (F8) on the bonding curve: two wallets buy and sell each coin; quotes match what the chain delivers", async () => {
  // the quote tokens the traders need (on the test bed they are minted locally)
  for (const who of [alice, bob, carol, whale]) {
    await mintQuote(USDC_MINT, who.publicKey, USD(who === whale ? 60_000 : 6_000));
    await mintQuote(DOGE, who.publicKey, plans.C!.seed * (who === whale ? 20n : 2n));
  }
  for (const k of coins()) {
    const seed = plans[k.name]!.seed;
    const progress0 = (await getCurveProgress(conn, k.mint))!;
    const cap0 = (await getMarketCap(conn, k.mint))!;
    assert.deepEqual([(await getGraduationStatus(conn, k.mint)).status, progress0.complete, cap0.unit], ["curve", false, k.name === "S" ? "SOL" : k.name === "U" ? "USDC" : "token"]);
    assert.ok(cap0.quoteMint.equals(k.quote.mint) && cap0.marketCapFixedSupply > 0n);

    // a live quote, then the same trade through the builder
    const stateA = await getTradeState(conn, k.mint, alice.publicKey);
    const amountA = (seed * 30n) / 100n; // 30% of the seed
    const quoteA = quoteBuy(stateA, amountA);
    assert.deepEqual([quoteA.venue, quoteA.slippageBps, quoteA.crossesGraduation], ["curve", 300, false]);
    assert.ok(quoteA.fees.protocolBps > 0n && quoteA.fees.creatorBps > 0n && quoteA.fees.lpBps === 0n);
    if (k.name === "C") assert.equal(quoteA.fees.creatorBps, BigInt(plans.C!.creatorFee!.sentBps!), "the custom pair charges the rate chosen at launch");
    const a1 = await buy(alice, k.mint, amountA);
    assert.equal(a1.got, quoteA.tokensOut, `${k.name}: the buy delivered exactly the quoted amount`);
    assert.equal(a1.quote.minTokensOut, (quoteA.tokensOut * 9700n) / 10_000n);
    const b1 = await buy(bob, k.mint, (seed * 35n) / 100n, 150);
    assert.equal(b1.quote.slippageBps, 150);
    assert.ok(b1.quote.priceImpactBps > 0 && b1.quote.priceAfter.num * b1.quote.priceBefore.den > b1.quote.priceBefore.num * b1.quote.priceAfter.den);

    // sells: bob sells 10% of what he holds, alice 5%
    const bobHolds = await tokenBal(tokenAta(k.mint, bob.publicKey));
    const sq = quoteSell(await getTradeState(conn, k.mint, bob.publicKey), bobHolds / 10n);
    const s1 = await sell(bob, k.mint, bobHolds / 10n, k.quote);
    if (k.quote.kind === 0) assert.ok(s1.got >= sq.minQuoteOut - 20_000n && s1.got <= sq.quoteOut, "lamports received = quote less the network fee");
    else assert.equal(s1.got, sq.quoteOut, `${k.name}: the sale paid exactly the quoted amount`);
    await sell(alice, k.mint, (await tokenBal(tokenAta(k.mint, alice.publicKey))) / 20n, k.quote, 200);

    // refusals
    await assert.rejects(buildBuyTransaction({ connection: conn, user: alice.publicKey, mint: k.mint, quoteIn: amountA, slippageBps: 2600 }), /10 to 2500/);
    await assert.rejects(buildBuyTransaction({ connection: conn, user: alice.publicKey, mint: k.mint, quoteIn: amountA, slippageBps: 1500 }), /acknowledgeHighSlippage/);
    await assert.rejects(buildSellTransaction({ connection: conn, user: carol.publicKey, mint: k.mint, tokensIn: 1_000_000n }), /holds 0 base units/);
    const progress1 = (await getCurveProgress(conn, k.mint))!;
    assert.ok(progress1.progressBps > progress0.progressBps && progress1.quoteToComplete < progress0.quoteToComplete && progress1.tokensSold > progress0.tokensSold);
    note(`${k.name}: curve ${progress1.progressBps / 100}% sold; market cap ${Number((await getMarketCap(conn, k.mint))!.marketCapFixedSupply) / Number(k.unit)} ${cap0.unit}; fees ${quoteA.fees.protocolBps}+${quoteA.fees.creatorBps} bps`);
  }
  // a wallet without the quote token is told so instead of getting a transaction that fails
  const empty = Keypair.generate();
  await airdrop(empty.publicKey, 1);
  await assert.rejects(buildBuyTransaction({ connection: conn, user: empty.publicKey, mint: mintU.publicKey, quoteIn: USD(5) }), /priced in EPjFWdd5/);
  // never through the vault: a trade transaction names neither the vault program nor a vault account
  const probe = await buildBuyTransaction({ connection: conn, user: alice.publicKey, mint: mintS.publicKey, quoteIn: SOL(0.01) });
  const keys = probe.transaction.message.staticAccountKeys.map((x) => x.toBase58());
  assert.ok(!keys.includes(programId.toBase58()) && !keys.includes(vaultPda(programId, mintS.publicKey).toBase58()));
});

test("DRY_RUN: the keeper simulates and reports, sends nothing and writes nothing", async () => {
  const before = await Promise.all(coins().map((k) => vaultOf(k.mint)));
  const keeperBal = await bal(keeperKey.publicKey);
  const dry = makeKeeper(new DryRepo(repo), { dryRun: true });
  await dry.runOnce();
  noErrors(dry);
  assert.equal(dry.coinCount, 3);
  assert.deepEqual(await Promise.all(coins().map((k) => vaultOf(k.mint))), before, "no vault changed");
  assert.equal(await bal(keeperKey.publicKey), keeperBal, "the keeper paid no fee");
  for (const table of ["coins", "vault_events", "reward_epochs", "reward_claims", "reward_accruals", "keeper_runs", "team_members", "milestones", "sample_periods", "samples", "epoch_files", "trades", "trade_cursors"]) {
    assert.equal((await one(`SELECT count(*)::int AS n FROM ${table}`)).n, 0, `${table} is empty`);
  }
  const noDb = makeKeeper(new DryRepo(null), { dryRun: true });
  await noDb.runOnce();
  noErrors(noDb);
});

test("keeper pass: discover, collect in each quote, buyback and burn, team payouts (never paying a member's account rent), trades indexed", async () => {
  // SOL sent straight to the SOL coin's inbox is income too
  await sendLegacy([SystemProgram.transfer({ fromPubkey: whale.publicKey, toPubkey: inboxPda(programId, mintS.publicKey), lamports: Number(SOL(2)) })], [whale]);
  // team[0] and team[1] create their own USDC accounts; team[2] does not. On the custom pair only team[0] does.
  for (const [m, members] of [[USDC_MINT, [team[0]!, team[1]!]], [DOGE, [team[0]!]]] as const) {
    for (const t of members) await sendLegacy([createTokenAccountInstruction({ payer: whale.publicKey, owner: t.publicKey, tokenMint: m, tokenProgram: TOKEN_PROGRAM_ID })], [whale]);
  }
  const supply0 = new Map<string, bigint>();
  for (const k of coins()) supply0.set(k.name, BigInt((await conn.getTokenSupply(k.mint)).value.amount));
  const keeperBal0 = await bal(keeperKey.publicKey);

  keeper = makeKeeper(repo);
  for (const t of ["discover", "collect", "buyback", "payout", "index", "trades"] as const) await keeper.runTask(t);
  noErrors(keeper, "discover", "collect", "buyback", "payout", "index", "trades");

  const rows = await many("SELECT symbol, name, active, locked, graduated, vault_graduated, quote_kind, quote_decimals, has_milestones, team_size, bonding_reserve_bps, graduated_creator_bps, buyback_bps, reserve_bps, loyalty_mode FROM coins ORDER BY symbol");
  assert.deepEqual(rows.map((r) => [r.symbol, r.active, r.locked, r.vault_graduated, r.quote_kind, r.has_milestones, r.team_size, r.bonding_reserve_bps, r.graduated_creator_bps, r.buyback_bps, r.reserve_bps, r.loyalty_mode]), [
    ["KCUS", true, true, false, 2, false, 2, 0, 5000, 4000, 0, 1],
    ["KSOL", true, true, false, 0, true, 3, 2000, 3000, 3000, 2000, 1],
    ["KUSD", true, true, false, 1, true, 3, 2000, 3000, 3000, 2000, 1],
  ]);
  for (const k of coins()) {
    const key = k.mint.toBase58();
    const v = await vaultOf(k.mint);
    // collect: booked under the bonding split, in the coin's own quote
    assert.ok(v.totalCollected > 0n, `${k.name}: fees collected`);
    const ev = await many("SELECT data FROM vault_events WHERE mint = $1 AND kind = 'collect' ORDER BY id", [key]);
    assert.ok(ev.length >= 1 && ev.every((e) => e.data.phase === 0 && e.data.quoteMint === k.quote.mint.toBase58()), `${k.name}: collected in phase 0, quote ${k.quote.mint.toBase58()}`);
    const first = ev[0]!.data;
    const fresh = BigInt(first.amount) + BigInt(first.dust);
    const expect = splitFees(fresh, { platformFeeBps: 100, split: v.splits[0], teamBps: v.team.map((t) => t.bps), reserveCumBps: 0 });
    assert.deepEqual([BigInt(first.toPlatform), BigInt(first.toBuyback), BigInt(first.toHolders), BigInt(first.toCreator), BigInt(first.toReserve), BigInt(first.dust)], [expect.platform, expect.buyback, expect.holders, expect.creator, expect.reserve, expect.dust], `${k.name}: the SDK's splitFees is the program's allocate`);
    if (k.name === "S") assert.ok(v.totalCollected >= SOL(2), "the direct transfer was booked");
    // buyback: bought on the curve with the quote, burned
    assert.ok(v.totalBuybackSpent > 0n && v.totalTokensBurned > 0n, `${k.name}: bought back and burned`);
    assert.equal(BigInt((await conn.getTokenSupply(k.mint)).value.amount), supply0.get(k.name)! - v.totalTokensBurned, `${k.name}: the supply shrank by exactly what was burned`);
    assert.equal(await tokenBal(tokenAta(k.mint, v.inbox)), 0n, "nothing bought stays on the inbox");
    // team payouts
    const paid = await many("SELECT (data->>'index')::int AS idx, data->>'wallet' AS wallet, lamports::text AS amount FROM vault_events WHERE mint = $1 AND kind = 'pay_creator' ORDER BY 1", [key]);
    const members = await many("SELECT idx, wallet, bps, owed::text AS owed, total_paid::text AS paid, has_quote_account FROM team_members WHERE mint = $1 ORDER BY idx", [key]);
    assert.equal(members.length, v.team.length);
    if (k.name === "S") {
      assert.deepEqual(paid.map((p) => p.idx), [0, 1, 2], "all three members were paid in SOL");
      for (const [i, t] of team.entries()) assert.equal(await bal(t.publicKey), BigInt(paid[i]!.amount), `member ${i} received its share`);
      const [p0, p1, p2] = paid.map((p) => BigInt(p.amount)) as [bigint, bigint, bigint];
      const near = (a: bigint, b: bigint) => (a > b ? a - b : b - a) <= 100n;
      assert.ok(near(p0 * 3n, p1 * 5n) && near(p0 * 2n, p2 * 5n), `team payouts ${p0} / ${p1} / ${p2} are 50 / 30 / 20 (each credit is rounded down)`);
      assert.equal(await bal(treasury), v.totalPlatformPaid);
    } else {
      const expected = k.name === "U" ? [0, 1] : [0];
      assert.deepEqual(paid.map((p) => p.idx), expected, `${k.name}: only members with a quote token account were paid`);
      for (const i of expected) assert.equal(await tokenBal(tokenAta(k.quote.mint, team[i]!.publicKey, TOKEN_PROGRAM_ID)) > 0n, true);
      const unpaid = v.team.findIndex((_t, i) => !expected.includes(i));
      assert.ok(v.team[unpaid]!.owed > 0n, "the member without an account is still owed");
      assert.equal(await conn.getAccountInfo(tokenAta(k.quote.mint, v.team[unpaid]!.wallet, TOKEN_PROGRAM_ID)), null, "the keeper did not create the account");
      assert.deepEqual(members.map((m) => m.has_quote_account), k.name === "U" ? [true, true, false] : [true, false]);
      assert.ok((await tokenBal(tokenAta(k.quote.mint, treasury, TOKEN_PROGRAM_ID))) === v.totalPlatformPaid && v.totalPlatformPaid > 0n, "platform fee paid in the quote token");
    }
    assert.equal(members.reduce((a, m) => a + BigInt(m.paid), 0n), v.totalTeamPaid);
    note(`${k.name}: collected ${v.totalCollected}, buyback spent ${v.totalBuybackSpent} for ${v.totalTokensBurned} burned, team paid ${v.totalTeamPaid} (quote units)`);
  }
  // the custom pair's pump.fun account rents came out of the launcher's prepayment, not the keeper's pocket
  const vc = await vaultOf(mintC.publicKey);
  assert.ok(vc.rentPrepaidLamports < 12_000_000n, "the prepayment refunded the cranker");
  note(`keeper spent ${Number(keeperBal0 - (await bal(keeperKey.publicKey))) / 1e9} SOL on this pass (fees, and pump.fun's one-time rents for the SOL and USDC coins)`);

  // trades: every curve trade so far, once, with the vault's own buys flagged
  for (const k of coins()) {
    const key = k.mint.toBase58();
    const t = await many("SELECT side, trader, token_amount::text AS tokens, quote_amount::text AS quote, price::text AS price, venue, is_vault, fee_creator::text AS fee_creator FROM trades WHERE mint = $1 ORDER BY slot, event_index", [key]);
    const by = (who: PublicKey, side: string) => t.filter((x) => x.trader === who.toBase58() && x.side === side).length;
    assert.deepEqual([by(alice.publicKey, "buy"), by(alice.publicKey, "sell"), by(bob.publicKey, "buy"), by(bob.publicKey, "sell")], [1, 1, 1, 1], `${k.name}: both wallets' buys and sells are indexed`);
    const own = t.filter((x) => x.is_vault);
    assert.ok(own.length >= 1 && own.every((x) => x.trader === inboxPda(programId, k.mint).toBase58() && x.side === "buy"), `${k.name}: the vault's buyback${k.name === "C" ? "" : " and dev buy"} are flagged`);
    assert.ok(t.every((x) => x.venue === "curve" && Number(x.price) > 0 && BigInt(x.tokens) > 0n && BigInt(x.quote) > 0n));
    assert.ok(t.filter((x) => !x.is_vault).every((x) => BigInt(x.fee_creator) > 0n), "creator fees are copied from pump.fun's events");
    const last = t[t.length - 1]!;
    const m = await getCoinMarket(conn, k.mint);
    assert.equal(BigInt(last.price.replace(".", "")), (m.price!.num * 10n ** 18n) / m.price!.den, `${k.name}: the last indexed price is the curve's spot price`);
  }
  const total = (await one("SELECT count(*)::int AS n FROM trades")).n;
  await keeper.runTask("trades");
  assert.equal((await one("SELECT count(*)::int AS n FROM trades")).n, total, "indexing again adds nothing");
  await db.query("DELETE FROM trade_cursors");
  await keeper.runTask("trades");
  assert.equal((await one("SELECT count(*)::int AS n FROM trades")).n, total, "a full backfill from the first transaction adds nothing either");
});

test("F2: sampling periods at secret slots, loyalty-weighted epochs published with their inputs, claims in each quote", async () => {
  const k0 = makeKeeper(repo);
  await k0.runTask("discover");
  // one period: committed, sampled at its secret slots, revealed. carol buys in the middle of it.
  let carolBought = false;
  await runUntil(k0, ["sampling"], async () => {
    const v = await vaultOf(mintS.publicKey);
    const slot = BigInt(await conn.getSlot("confirmed"));
    if (!carolBought && v.samplePeriodOpen && slot > v.samplePeriodStartSlot + (v.samplePeriodSlots * 3n) / 4n) {
      carolBought = true;
      for (const k of coins()) await buy(carol, k.mint, (plans[k.name]!.seed * 30n) / 100n);
    }
    return (await Promise.all(coins().map((k) => vaultOf(k.mint)))).every((x) => x.samplePeriodsRevealed >= 1n);
  }, 120_000, "one revealed sampling period on every coin");
  assert.ok(carolBought);
  for (const k of coins()) {
    const key = k.mint.toBase58();
    const periods = await many("SELECT idx::int AS idx, status, seed, commitment FROM sample_periods WHERE mint = $1 ORDER BY idx", [key]);
    assert.deepEqual(periods.slice(0, 2).map((p) => [p.idx, p.status]), [[1, "revealed"], [2, "open"]]);
    assert.ok(periods[0]!.seed && !periods[1]!.seed, "a seed is public only once its period is revealed");
    const samples = await many("SELECT id, i, target_slot::bigint AS target, actual_slot::bigint AS actual, late, wallets FROM samples WHERE mint = $1 AND period_idx = 1 ORDER BY i", [key]);
    assert.ok(samples.length >= 3 && samples.every((s) => BigInt(s.actual) >= BigInt(s.target) && !s.late), `${k.name}: ${samples.length} samples, each at or after its target slot`);
  }

  // more fees so every holder bucket is above its minimum, then one loyalty epoch per coin
  for (const k of coins()) await buy(bob, k.mint, (plans[k.name]!.seed * 10n) / 100n);
  await k0.runTask("collect");
  await k0.runTask("rewards");
  noErrors(k0, "collect", "rewards");
  const stakes = new Map<string, { carol: number; alice: number }>();
  for (const k of coins()) {
    const key = k.mint.toBase58();
    const v = await vaultOf(k.mint);
    const epoch = (await getRewardEpoch(conn, k.mint, 0, { programId }))!;
    assert.ok(epoch, `${k.name}: epoch 0 exists on-chain`);
    assert.deepEqual([epoch.asset, epoch.weighting, v.nextEpoch], [0, 1, 1n]);
    const row = await one("SELECT status, merkle_root, total_lamports::text AS total, weighting, commitment FROM reward_epochs WHERE mint = $1 AND asset = 0 AND epoch_id = 0", [key]);
    assert.deepEqual([row.status, row.merkle_root, BigInt(row.total), row.weighting, row.commitment], ["posted", toHex(epoch.merkleRoot), epoch.totalAmount, 1, toHex(epoch.commitment)]);
    // the published file: its hash is on chain, and anyone can recompute the epoch from it
    const file = (await k0.files(`/epoch-files/${key}/0/0.json`))!;
    assert.ok(file && typeof file.body === "string");
    assert.equal(toHex(epochFileCommitment(file.body as string)), toHex(epoch.commitment), "the on-chain commitment is the hash of the published file");
    const fetchSample = async (s: { path: string }) => (await k0.files(s.path))!.body as Uint8Array;
    const verdict = await verifyEpochFile(file.body as string, { fetchSample, onChain: { commitment: epoch.commitment, merkleRoot: epoch.merkleRoot } });
    assert.deepEqual(verdict, { ok: true, problems: [] }, `${k.name}: the epoch recomputes from its published inputs`);
    const tampered = JSON.parse(file.body as string);
    tampered.leaves[0].amount = (BigInt(tampered.leaves[0].amount) + 1n).toString();
    assert.equal((await verifyEpochFile(JSON.stringify(tampered), { fetchSample })).ok, false, "a changed file does not verify");
    assert.equal(await k0.files(`/epoch-files/${key}/0/9.json`), null);

    const parsed = JSON.parse(file.body as string);
    const w = new Map<string, { avg: bigint; floor: bigint; weight: bigint }>(parsed.weights.map((x: any) => [x.wallet, { avg: BigInt(x.avg), floor: BigInt(x.floor), weight: BigInt(x.weight) }]));
    const [wa, wb, wc] = [alice, bob, carol].map((p) => w.get(p.publicKey.toBase58()));
    assert.ok(wa && wb, "the two early holders are weighted");
    // alice held through every sample: floor = what she held throughout, and the boost applies in full
    assert.ok(wa.floor > 0n && wa.floor <= wa.avg && wa.weight === wa.avg * 10_000n + wa.floor * BigInt(v.loyaltyBoostBps));
    // carol bought late in the period: she is in at most the last samples, so her floor is zero and her average is a fraction of her balance
    const carolHolds = await tokenBal(tokenAta(k.mint, carol.publicKey));
    const aliceHolds = await tokenBal(tokenAta(k.mint, alice.publicKey));
    if (wc) {
      assert.equal(wc.floor, 0n, "no loyalty boost for coins bought during the period");
      assert.ok(wc.avg < carolHolds, "her average is below what she holds now");
      assert.ok(wc.weight * aliceHolds < wa.weight * carolHolds, "per coin held, the late buyer weighs less than the holder who was there throughout");
    }
    const perCoin = (weight: bigint, holds: bigint) => Number((weight * 1000n) / (holds * 10_000n)) / 1000;
    stakes.set(k.name, { carol: wc ? perCoin(wc.weight, carolHolds) : 0, alice: perCoin(wa.weight, aliceHolds) });
    assert.ok(!w.has(inboxPda(programId, k.mint).toBase58()) && parsed.excludedOwners.includes(inboxPda(programId, k.mint).toBase58()), "the vault's own inbox is never a holder");
    const claims = await many("SELECT leaf_index, holder, amount_lamports::text AS amount, proof, weight::text AS weight, avg_balance::text AS avg, floor_balance::text AS floor FROM reward_claims WHERE mint = $1 AND asset = 0 AND epoch_id = 0 ORDER BY leaf_index", [key]);
    assert.equal(claims.length, epoch.numLeaves);
    assert.equal(claims.reduce((a, c) => a + BigInt(c.amount), 0n), epoch.totalAmount);
    for (const c of claims) {
      assert.ok(verifyRewardProof(c.proof.map(fromHex), epoch.merkleRoot, leafHash(epoch.address, { index: c.leaf_index, holder: new PublicKey(c.holder), amount: BigInt(c.amount) })), "stored proofs verify against the on-chain root");
      assert.equal(BigInt(c.weight), w.get(c.holder)!.weight);
    }
  }
  note(`weight per coin held now (1 = held through every sample, no boost): ${[...stakes].map(([n, s]) => `${n} alice ${s.alice} carol ${s.carol}`).join("; ")}`);

  // claims after the challenge delay: SOL to the wallet, tokens to the holder's own quote account
  const epochS = (await getRewardEpoch(conn, mintS.publicKey, 0, { programId }))!;
  const balances = new Map<string, bigint>();
  for (const k of coins()) {
    for (const c of await many("SELECT holder, amount_lamports::text AS amount FROM reward_claims WHERE mint = $1 AND asset = 0 AND epoch_id = 0", [k.mint.toBase58()])) {
      const h = new PublicKey(c.holder);
      balances.set(`${k.name}:${c.holder}`, k.quote.kind === 0 ? await bal(h) : await tokenBal(tokenAta(k.quote.mint, h, k.quote.tokenProgram)));
    }
  }
  if ((await chainTime()) < Number(epochS.claimStart) - 1) {
    await k0.runTask("claims");
    assert.equal((await getRewardEpoch(conn, mintS.publicKey, 0, { programId }))!.claimedCount, 0, "no claim during the challenge delay");
  }
  const latest = Math.max(...(await Promise.all(coins().map(async (k) => Number((await getRewardEpoch(conn, k.mint, 0, { programId }))!.claimStart)))));
  await waitUntilChainTime(latest + 1);
  await k0.runTask("claims");
  noErrors(k0, "claims");
  for (const k of coins()) {
    const e = (await getRewardEpoch(conn, k.mint, 0, { programId }))!;
    assert.deepEqual([e.claimedCount, e.claimedAmount], [e.numLeaves, e.totalAmount], `${k.name}: every leaf was claimed`);
    for (const c of await many("SELECT holder, amount_lamports::text AS amount FROM reward_claims WHERE mint = $1 AND asset = 0 AND epoch_id = 0", [k.mint.toBase58()])) {
      const h = new PublicKey(c.holder);
      const now = k.quote.kind === 0 ? await bal(h) : await tokenBal(tokenAta(k.quote.mint, h, k.quote.tokenProgram));
      assert.equal(now - balances.get(`${k.name}:${c.holder}`)!, BigInt(c.amount), `${k.name}: ${c.holder} was paid exactly its leaf in the coin's quote`);
    }
    assert.equal((await vaultOf(k.mint)).totalRewardsClaimed, e.totalAmount);
  }
  await k0.runTask("claims");
  await k0.runTask("index");
  for (const k of coins()) {
    const r = await one("SELECT claimed_count, claimed_lamports::text AS claimed, num_leaves, total_lamports::text AS total FROM reward_epochs WHERE mint = $1 AND asset = 0 AND epoch_id = 0", [k.mint.toBase58()]);
    assert.deepEqual([r.claimed_count, r.claimed], [r.num_leaves, r.total], "claims are indexed once");
  }
});

test("F4: a burn milestone is armed, watched and fired by the keeper; its share of the reserve goes to buyback and burn", async () => {
  const k1 = makeKeeper(repo);
  await k1.runTask("discover");
  const two = coins().slice(0, 2);
  const pre = new Map<string, { before: Awaited<ReturnType<typeof vaultOf>>; threshold: bigint; share: number }>();
  for (const k of two) {
    const before = await vaultOf(k.mint);
    const ms0 = (await getMilestones(conn, k.mint, { programId }))!;
    assert.ok(before.reserveAmount > 0n && before.reserveCumBps === 0, `${k.name}: the reserve has been filling`);
    assert.ok((await getMarketCap(conn, k.mint))!.marketCapFixedSupply < ms0.items[0]!.threshold, `${k.name}: still below its first milestone`);
    pre.set(k.name, { before, threshold: ms0.items[0]!.threshold, share: ms0.items[0]!.reserveReleaseBps });
  }
  // below the threshold the keeper sends nothing and arms nothing
  await k1.runTask("milestones");
  noErrors(k1, "milestones");
  for (const k of two) assert.equal((await getMilestones(conn, k.mint, { programId }))!.windowOpen, false, "a reading below the threshold arms nothing");
  assert.equal((await one("SELECT count(*)::int AS n FROM keeper_runs WHERE task = 'observe_market'")).n, 0);
  // buyers push the price x 1e9 coins over each threshold
  for (const k of two) {
    const { threshold } = pre.get(k.name)!;
    let reading = (await getMarketCap(conn, k.mint))!.marketCapFixedSupply;
    for (let i = 0; i < 12 && reading < (threshold * 104n) / 100n; i++) {
      await buy(whale, k.mint, (plans[k.name]!.seed * 8n) / 100n);
      reading = (await getMarketCap(conn, k.mint))!.marketCapFixedSupply;
    }
    assert.ok(reading >= threshold, `${k.name}: reading ${reading} is over ${threshold}`);
  }
  // the keeper arms a window on each coin, sends readings through it and fires. (On the test build an interval is 2 s,
  // so a window that misses too many intervals is disarmed as unwatched and simply armed again.)
  const t0 = Date.now();
  await runUntil(k1, ["milestones"], async () => (await Promise.all(two.map((k) => getMilestones(conn, k.mint, { programId })))).every((m) => m!.next >= 1), 240_000, "both burn milestones fired");
  await k1.runTask("index");
  // both vaults as they stand right after firing, before any later pass of the keeper touches them
  const post = new Map<string, Awaited<ReturnType<typeof vaultOf>>>();
  for (const k of two) post.set(k.name, await vaultOf(k.mint));
  for (const k of two) {
    const key = k.mint.toBase58();
    const { before, share } = pre.get(k.name)!;
    const ms = (await getMilestones(conn, k.mint, { programId }))!;
    const fired = (await one("SELECT data FROM vault_events WHERE mint = $1 AND event_name = 'MilestoneFired'", [key])).data;
    const after = post.get(k.name)!;
    assert.deepEqual([ms.items[0]!.fired, ms.next, after.reserveCumBps, fired.index], [true, 1, share, 0]);
    assert.ok(ms.items[0]!.goodAtFire >= ms.needGood && ms.items[0]!.badAtFire <= ms.maxBad, `${ms.items[0]!.goodAtFire} good and ${ms.items[0]!.badAtFire} bad intervals`);
    const released = BigInt(fired.reserveReleased);
    assert.equal(released, before.reserveAmount - (before.totalReserveBooked * BigInt(10_000 - share)) / 10_000n, `${k.name}: the milestone released its share of everything set aside so far`);
    assert.equal(after.reserveAmount, (after.totalReserveBooked * BigInt(10_000 - share)) / 10_000n, "the reserve keeps exactly the share not yet released");
    assert.equal(after.totalReserveReleased - before.totalReserveReleased, released);
    assert.equal(after.buybackAmount - before.buybackAmount, released, "what was released is in the buyback bucket");
    assert.ok(released > 0n);
    note(`${k.name}: milestone 1 confirmed and fired within ${((Date.now() - t0) / 1000).toFixed(1)} s with ${ms.items[0]!.goodAtFire}/${ms.intervals} good intervals; ${released} released from the burn reserve`);
    const armed = (await one("SELECT count(*)::int AS n FROM vault_events WHERE mint = $1 AND event_name = 'MilestoneArmed'", [key])).n;
    const disarmed = await many("SELECT data->>'reason' AS reason FROM vault_events WHERE mint = $1 AND event_name = 'MilestoneDisarmed'", [key]);
    if (armed > 1) note(`${k.name}: the window was armed ${armed} times (disarmed: ${disarmed.map((d) => ["below", "unwatched", "expired"][Number(d.reason)]).join(", ")})`);
    assert.ok(disarmed.every((d) => d.reason !== "0"), "no reading was below the threshold");
    // from now on that share of every reserve fee goes straight to buybacks
    await buy(bob, k.mint, (plans[k.name]!.seed * 5n) / 100n);
    await k1.runTask("collect");
    await k1.runTask("index");
    const last = (await one("SELECT data FROM vault_events WHERE mint = $1 AND kind = 'collect' ORDER BY id DESC LIMIT 1", [key])).data;
    const reserveShare = BigInt(last.toReserve) + BigInt(last.reserveToBuyback);
    assert.ok(reserveShare > 0n && BigInt(last.reserveToBuyback) === (reserveShare * BigInt(share)) / 10_000n, `${k.name}: ${share / 100}% of a later reserve fee went straight to buybacks`);
    // the burn itself is the normal buyback, in steps
    const v = await vaultOf(k.mint);
    await waitUntilChainTime(Number(v.lastBuybackTs + v.buybackMinIntervalSecs) + 1);
    await k1.runTask("buyback");
    noErrors(k1, "buyback", "collect", "index");
    assert.ok((await vaultOf(k.mint)).totalTokensBurned > v.totalTokensBurned, `${k.name}: released reserve was spent on a buyback and burned`);
    const row = await one("SELECT status, fire_signature, reserve_released::text AS released, good_at_fire FROM milestones WHERE mint = $1 AND idx = 0", [key]);
    assert.deepEqual([row.status, BigInt(row.released), row.good_at_fire], ["fired", released, ms.items[0]!.goodAtFire]);
    assert.ok(row.fire_signature);
    assert.deepEqual((await many("SELECT status FROM milestones WHERE mint = $1 ORDER BY idx", [key])).map((r) => r.status), ["fired", "waiting"]);
  }
});

test("F1: graduation. The keeper's latching collect books curve fees under the bonding split; after migration PumpSwap fees use the graduated split", async () => {
  const k2 = makeKeeper(repo);
  await k2.runTask("discover");
  for (const k of coins()) {
    const key = k.mint.toBase58();
    // the whale completes the curve through the trading builder
    let crossing = null;
    for (let i = 0; i < 30; i++) {
      const p = (await getCurveProgress(conn, k.mint))!;
      if (p.complete) break;
      const amount = (plans[k.name]!.seed * 80n) / 100n;
      const state = await getTradeState(conn, k.mint, whale.publicKey);
      const q = quoteBuy(state, amount);
      const r = await buy(whale, k.mint, amount, 500);
      if (q.crossesGraduation) crossing = r;
    }
    assert.ok(crossing, `${k.name}: the completing buy was quoted as crossing graduation`);
    let m = await getCoinMarket(conn, k.mint, { programId });
    assert.deepEqual([m.curve!.complete, m.pool, m.venue, (await getGraduationStatus(conn, k.mint)).status], [true, null, "migrating", "migrating"]);
    await assert.rejects(buildBuyTransaction({ connection: conn, user: alice.publicKey, mint: k.mint, quoteIn: plans[k.name]!.seed / 100n }), /migration/);
    const v0 = await vaultOf(k.mint);
    assert.equal(v0.graduated, false);
    // anyone may run pump.fun's migration from the pop-up; when that happens before the keeper's collect, the latch still books under the bonding split
    if (k.name === "C") {
      await assert.rejects(buildMigrateTransaction({ connection: conn, user: whale.publicKey, mint: mintS.publicKey }), /not waiting/);
      const mig = await buildMigrateTransaction({ connection: conn, user: whale.publicKey, mint: k.mint });
      await sendSigned(mig.transaction, [whale]);
      assert.equal((await getGraduationStatus(conn, k.mint)).status, "pool");
      assert.equal((await vaultOf(k.mint)).graduated, false, "the pool is open and the vault has not latched yet");
    }

    // discover: the latching collect first (bonding split), then pump.fun's migration
    await k2.runTask("discover");
    noErrors(k2, "discover");
    const v1 = await vaultOf(k.mint);
    m = await getCoinMarket(conn, k.mint, { programId });
    assert.deepEqual([v1.graduated, v1.graduatedAt > 0n, m.venue, m.graduated, m.pool!.address.toBase58()], [true, true, "pool", true, canonicalPoolPda(k.mint, k.quote.mint).toBase58()]);
    assert.ok(m.pool!.coinCreator!.equals(v1.inbox), "the pool pays its creator fees to the vault's inbox");
    assert.deepEqual(v1.splitInForce, v1.splits[1]);
    await k2.runTask("index");
    const grad = await one("SELECT data FROM vault_events WHERE mint = $1 AND kind = 'graduated'", [key]);
    assert.ok(grad && grad.data.via === 0 && BigInt(grad.data.bookedUnderBondingSplit) > 0n, `${k.name}: latched by the collect, with curve fees booked under the bonding split`);
    const latching = (await one("SELECT data FROM vault_events WHERE mint = $1 AND kind = 'collect' AND (data->>'curveComplete')::boolean ORDER BY id LIMIT 1", [key])).data;
    assert.deepEqual([latching.phase, BigInt(latching.amount)], [0, BigInt(grad.data.bookedUnderBondingSplit)]);
    const coinRow = await one("SELECT graduated, vault_graduated, curve_complete, buyback_bps, holders_bps, creator_bps, reserve_bps FROM coins WHERE mint = $1", [key]);
    assert.deepEqual([coinRow.graduated, coinRow.vault_graduated, coinRow.curve_complete, coinRow.buyback_bps, coinRow.holders_bps, coinRow.creator_bps, coinRow.reserve_bps], [true, true, true, v1.splits[1].buybackBps, v1.splits[1].holdersBps, v1.splits[1].creatorBps, v1.splits[1].reserveBps]);

    // pool trades through the same builders: two wallets, buys and sells
    const st = await getTradeState(conn, k.mint, alice.publicKey);
    const amount = (plans[k.name]!.seed * 20n) / 100n;
    const q = quoteBuy(st, amount);
    assert.deepEqual([q.venue, q.slippageBps, q.fees.lpBps > 0n], ["pool", 100, true]);
    const a = await buy(alice, k.mint, amount);
    assert.ok(a.got >= q.minTokensOut && a.got * 10_000n >= q.tokensOut * 9_990n && a.got * 10_000n <= q.tokensOut * 10_010n, `${k.name}: pool buy delivered ${a.got} against a quote of ${q.tokensOut}`);
    await buy(bob, k.mint, amount, 300);
    const sq = quoteSell(await getTradeState(conn, k.mint, bob.publicKey), a.got / 2n);
    const s = await sell(bob, k.mint, a.got / 2n, k.quote);
    assert.ok(s.got >= sq.minQuoteOut - 20_000n && s.got * 10_000n <= sq.quoteOut * 10_010n, `${k.name}: pool sale paid ${s.got} against a quote of ${sq.quoteOut}`);
    await sell(alice, k.mint, a.got / 4n, k.quote, 200);

    // collect_amm: booked under the graduated split
    await k2.runTask("collect");
    await k2.runTask("index");
    noErrors(k2, "collect", "index");
    const amm = (await one("SELECT data FROM vault_events WHERE mint = $1 AND kind = 'collect' AND (data->>'viaAmmCpi')::boolean ORDER BY id DESC LIMIT 1", [key]))?.data;
    assert.ok(amm, `${k.name}: collect_amm booked PumpSwap creator fees`);
    const v2 = await vaultOf(k.mint);
    const expect = splitFees(BigInt(amm.amount) + BigInt(amm.dust), { platformFeeBps: 100, split: v2.splits[1], teamBps: v2.team.map((t) => t.bps), reserveCumBps: v1.reserveCumBps });
    assert.deepEqual([amm.phase, BigInt(amm.toBuyback), BigInt(amm.toHolders), BigInt(amm.toCreator), BigInt(amm.toReserve), BigInt(amm.reserveToBuyback)], [1, expect.buyback, expect.holders, expect.creator, expect.reserve, expect.reserveToBuyback], `${k.name}: pool fees were split by the graduated split`);
    // buyback on the pool, in the coin's quote
    await waitUntilChainTime(Number(v2.lastBuybackTs + v2.buybackMinIntervalSecs) + 1);
    await k2.runTask("buyback");
    await k2.runTask("index");
    noErrors(k2, "buyback");
    const onAmm = await one("SELECT lamports::text AS spent, tokens_burned::text AS burned FROM vault_events WHERE mint = $1 AND kind = 'buyback_burn' AND (data->>'onAmm')::boolean ORDER BY id DESC LIMIT 1", [key]);
    assert.ok(onAmm && BigInt(onAmm.burned) > 0n, `${k.name}: bought back on the pool and burned`);
    note(`${k.name}: graduated; ${grad.data.bookedUnderBondingSplit} booked under the bonding split at the latch; pool fees ${amm.amount} booked under the graduated split; pool buyback ${onAmm.spent} burned ${onAmm.burned}`);
  }
});

test("F5: a dev-lock milestone after graduation releases locked dev tokens to eligible holders, who are paid by claim", async () => {
  const k3 = makeKeeper(repo);
  await k3.runTask("discover");
  const two = coins().slice(0, 2);
  const pre = new Map<string, { v0: Awaited<ReturnType<typeof vaultOf>>; threshold: bigint; dave: Keypair }>();
  for (const k of two) {
    const v0 = await vaultOf(k.mint);
    const item = (await getMilestones(conn, k.mint, { programId }))!.items[1]!;
    assert.deepEqual([item.devReleaseBps, item.fired, v0.devDistPendingTokens, v0.graduated], [2500, false, 0n, true]);
    assert.ok((await getMarketCap(conn, k.mint))!.marketCapFixedSupply < item.threshold, `${k.name}: still below its dev-lock milestone`);
    // dave will buy once the window is open: he must get nothing from this tranche
    const dave = Keypair.generate();
    await airdrop(dave.publicKey, 50);
    if (k.quote.kind !== 0) await mintQuote(k.quote.mint, dave.publicKey, plans[k.name]!.seed);
    pre.set(k.name, { v0, threshold: item.threshold, dave });
  }
  // fresh samples before any window opens: the weights come from before it
  await runUntil(k3, ["sampling"], async () => (await Promise.all(two.map((k) => vaultOf(k.mint)))).every((v, i) => v.samplePeriodsRevealed >= pre.get(two[i]!.name)!.v0.samplePeriodsRevealed + 1n), 180_000, "another revealed sampling period on both coins");
  for (const k of two) {
    const { threshold } = pre.get(k.name)!;
    let reading = (await getMarketCap(conn, k.mint))!.marketCapFixedSupply;
    for (let i = 0; i < 30 && reading < (threshold * 104n) / 100n; i++) {
      await buy(whale, k.mint, plans[k.name]!.seed / 4n, 500);
      reading = (await getMarketCap(conn, k.mint))!.marketCapFixedSupply;
    }
    assert.ok(reading >= threshold, `${k.name}: pool reading ${reading} is over ${threshold}`);
  }
  const bought = new Set<string>();
  await runUntil(k3, ["milestones"], async () => {
    const all = await Promise.all(two.map((k) => getMilestones(conn, k.mint, { programId })));
    for (const [i, k] of two.entries()) {
      if (all[i]!.windowOpen && !bought.has(k.name)) {
        bought.add(k.name);
        await buy(pre.get(k.name)!.dave, k.mint, plans[k.name]!.seed / 10n, 500);
      }
    }
    return all.every((m) => m!.next >= 2);
  }, 240_000, "both dev-lock milestones fired");
  assert.equal(bought.size, 2);

  // each fired milestone released a quarter of the dev lock; nothing has moved yet
  const fired = new Map<string, { tranche: bigint; lockBefore: bigint; windowStartSlot: bigint }>();
  for (const k of two) {
    const ms = (await getMilestones(conn, k.mint, { programId }))!;
    const v1 = await vaultOf(k.mint);
    const tranche = (v1.devLockedTokens * 2500n) / 10_000n;
    assert.deepEqual([ms.items[1]!.fired, ms.items[1]!.devPendingTokens, v1.devDistPendingTokens], [true, tranche, tranche]);
    fired.set(k.name, { tranche, lockBefore: await tokenBal(devLockPda(programId, k.mint)), windowStartSlot: ms.items[1]!.windowStartSlotAtFire });
  }
  // the keeper posts one token epoch per fired milestone, from samples taken before its window opened
  await k3.runTask("rewards");
  noErrors(k3, "rewards");
  const held = new Map<string, bigint>();
  let latestClaimStart = 0;
  for (const k of two) {
    const key = k.mint.toBase58();
    const { dave } = pre.get(k.name)!;
    const { tranche, windowStartSlot } = fired.get(k.name)!;
    const v1 = await vaultOf(k.mint);
    const epoch = (await getRewardEpoch(conn, k.mint, 0, { programId, asset: 1 }))!;
    assert.ok(epoch, `${k.name}: dev-token epoch 0 exists`);
    assert.deepEqual([epoch.asset, epoch.milestoneIndex, epoch.totalAmount, epoch.minLeafAmount], [1, 1, tranche, tranche / 10_000n]);
    const v2 = await vaultOf(k.mint);
    assert.deepEqual([v2.devDistPendingTokens, v2.devDistReservedTokens, (await getMilestones(conn, k.mint, { programId }))!.items[1]!.devPendingTokens], [0n, tranche, 0n]);
    const file = (await k3.files(`/epoch-files/${key}/1/0.json`))!.body as string;
    const fetchSample = async (s: { path: string }) => (await k3.files(s.path))!.body as Uint8Array;
    assert.deepEqual(await verifyEpochFile(file, { fetchSample, onChain: { commitment: epoch.commitment, merkleRoot: epoch.merkleRoot } }), { ok: true, problems: [] }, `${k.name}: the token epoch recomputes from its published inputs`);
    const parsed = JSON.parse(file);
    assert.ok(parsed.samples.length >= 1 && parsed.samples.every((s: any) => BigInt(s.slot) < windowStartSlot), "only samples from before the window opened");
    const claims = await many("SELECT leaf_index, holder, amount_lamports::text AS amount FROM reward_claims WHERE mint = $1 AND asset = 1 AND epoch_id = 0 ORDER BY leaf_index", [key]);
    assert.equal(claims.reduce((a, c) => a + BigInt(c.amount), 0n), tranche, "the whole tranche is handed out");
    const holders = claims.map((c) => c.holder);
    assert.ok(holders.includes(alice.publicKey.toBase58()) && holders.includes(bob.publicKey.toBase58()), "holders from before the window are paid");
    assert.ok(!holders.includes(dave.publicKey.toBase58()), "a wallet that bought after the window opened gets nothing");
    assert.ok(!holders.includes(v1.inbox.toBase58()) && !holders.includes(canonicalPoolPda(k.mint, k.quote.mint).toBase58()), "neither the vault nor the pool is a holder");

    for (const c of claims) held.set(`${k.name}:${c.holder}`, await tokenBal(tokenAta(k.mint, new PublicKey(c.holder))));
    latestClaimStart = Math.max(latestClaimStart, Number(epoch.claimStart));
  }
  const keeperBal = await bal(keeperKey.publicKey);
  await waitUntilChainTime(latestClaimStart + 1);
  await k3.runTask("claims");
  noErrors(k3, "claims");
  assert.ok(keeperBal - (await bal(keeperKey.publicKey)) < 400_000n, "the keeper paid network fees only, never a holder's account rent");
  await k3.runTask("index");
  for (const k of two) {
    const key = k.mint.toBase58();
    const { v0 } = pre.get(k.name)!;
    const { tranche, lockBefore } = fired.get(k.name)!;
    const claims = await many("SELECT leaf_index, holder, amount_lamports::text AS amount FROM reward_claims WHERE mint = $1 AND asset = 1 AND epoch_id = 0 ORDER BY leaf_index", [key]);
    const done = (await getRewardEpoch(conn, k.mint, 0, { programId, asset: 1 }))!;
    assert.deepEqual([done.claimedCount, done.claimedAmount], [claims.length, tranche]);
    for (const c of claims) assert.equal((await tokenBal(tokenAta(k.mint, new PublicKey(c.holder)))) - held.get(`${k.name}:${c.holder}`)!, BigInt(c.amount), `${k.name}: ${c.holder} received its dev tokens`);
    assert.equal(lockBefore - (await tokenBal(devLockPda(programId, k.mint))), tranche, "the tokens came out of the dev lock");
    const v3 = await vaultOf(k.mint);
    assert.deepEqual([v3.devDistReservedTokens, v3.devDistClaimedTokens, v3.devReleasedTokens], [0n, tranche, v0.devReleasedTokens], "claimed by holders; nothing went to the creator");
    assert.equal((await one("SELECT count(*)::int AS n FROM vault_events WHERE mint = $1 AND kind = 'dev_claim'", [key])).n, claims.length);
    const mrow = await one("SELECT status, dev_tokens_released::text AS released, dev_pending_tokens::text AS pending FROM milestones WHERE mint = $1 AND idx = 1", [key]);
    assert.deepEqual([mrow.status, BigInt(mrow.released)], ["fired", tranche]);
    note(`${k.name}: milestone 2 fired; ${tranche} dev tokens (25% of the lock) paid to ${claims.length} holders by claim`);
  }
});

test("F8 after graduation: trades on the curve and on PumpSwap are all indexed once; chart, top holders and market cap read back", async () => {
  const k4 = makeKeeper(repo);
  await k4.runTask("discover");
  await k4.runTask("trades");
  noErrors(k4, "trades");
  for (const k of coins()) {
    const key = k.mint.toBase58();
    const venues = Object.fromEntries((await many("SELECT venue, count(*)::int AS n FROM trades WHERE mint = $1 GROUP BY venue", [key])).map((r) => [r.venue, r.n]));
    assert.ok(venues.curve >= 6 && venues.pool >= 4 && venues["curve-completion"] >= 1, `${k.name}: ${JSON.stringify(venues)}`);
    const pool = await many("SELECT side, trader, is_vault, fee_lp::text AS lp, fee_creator::text AS creator FROM trades WHERE mint = $1 AND venue = 'pool' ORDER BY slot, event_index", [key]);
    const by = (who: PublicKey, side: string) => pool.filter((x) => x.trader === who.toBase58() && x.side === side).length;
    assert.ok(by(alice.publicKey, "buy") >= 1 && by(alice.publicKey, "sell") >= 1 && by(bob.publicKey, "buy") >= 1 && by(bob.publicKey, "sell") >= 1, `${k.name}: both wallets' pool buys and sells are indexed`);
    assert.ok(pool.some((x) => x.is_vault && x.side === "buy"), "the vault's pool buyback is flagged");
    assert.ok(pool.filter((x) => !x.is_vault).every((x) => BigInt(x.lp) > 0n && BigInt(x.creator) > 0n));
    // the newest pool trade's price is close to the pool's spot price now (reserves after the trade; fee buckets make it approximate)
    const last = await one("SELECT price::float8 AS price, market_cap_after::text AS cap FROM trades WHERE mint = $1 AND venue = 'pool' ORDER BY slot DESC, event_index DESC LIMIT 1", [key]);
    const m = await getCoinMarket(conn, k.mint);
    const spot = Number((m.price!.num * 10n ** 18n) / m.price!.den) / 1e12;
    assert.ok(Math.abs(last.price / spot - 1) < 0.02, `${k.name}: last indexed price ${last.price} vs spot ${spot}`);
    const candles = await many("SELECT bucket_start, open::float8 AS open, high::float8 AS high, low::float8 AS low, close::float8 AS close, trades FROM candles_1m WHERE mint = $1 ORDER BY bucket_start", [key]);
    assert.ok(candles.length >= 1 && candles.every((c) => c.low <= c.open && c.low <= c.close && c.high >= c.open && c.high >= c.close && c.trades >= 1));
    assert.equal(candles.reduce((a, c) => a + c.trades, 0), (await one("SELECT count(*)::int AS n FROM trades WHERE mint = $1 AND side <> 'boost'", [key])).n);

    // the recent-trades feed straight from the chain agrees with the index
    const recent = await fetchRecentTrades(conn, { mint: k.mint, pool: canonicalPoolPda(k.mint, k.quote.mint), quoteMint: k.quote.mint }, { venue: "pool", limit: 400 });
    assert.ok(recent.trades.length >= 3 && recent.newest, `${k.name}: ${recent.trades.length} pool trades read from the chain`);
    const indexed = new Map((await many("SELECT signature, event_index, side, token_amount::text AS tokens, quote_amount::text AS quote FROM trades WHERE mint = $1 AND venue = 'pool'", [key])).map((t) => [`${t.signature}:${t.event_index}`, t]));
    for (const t of recent.trades) {
      const row = indexed.get(`${t.signature}:${t.eventIndex}`);
      assert.ok(row && row.side === t.side && row.tokens === t.tokenAmount.toString() && row.quote === t.quoteAmount.toString(), `${k.name}: a trade read from the chain is in the index with the same amounts`);
      assert.ok(t.quoteMint.equals(k.quote.mint) && t.venue === "pool");
    }

    const top = await getTopHolders(conn, k.mint, { programId });
    const labels = top.excluded.map((x) => x.label);
    assert.ok(labels.includes("pool"), "the pool's vault is labelled, not listed as a holder");
    if (k.name !== "C") assert.ok(labels.includes("dev-lock"), "the dev lock is labelled, not listed as a holder");
    const v = await vaultOf(k.mint);
    const hidden = [v.inbox.toBase58(), canonicalPoolPda(k.mint, k.quote.mint).toBase58(), v.address.toBase58()];
    assert.ok(top.holders.every((h) => !hidden.includes(h.owner.toBase58()) && !h.tokenAccount.equals(devLockPda(programId, k.mint))));
    assert.ok(top.holders.length >= 3 && top.holders.every((h, i) => i === 0 || h.amount <= top.holders[i - 1]!.amount) && top.holders.some((h) => h.owner.equals(whale.publicKey)));
    assert.equal(top.supply, m.supply);
    const cap = (await getMarketCap(conn, k.mint))!;
    assert.deepEqual([cap.venue, cap.unit, cap.marketCap < cap.marketCapFixedSupply], ["pool", k.name === "S" ? "SOL" : k.name === "U" ? "USDC" : "token", true], "burns lower the live-supply market cap, not the fixed-supply reading");
    assert.deepEqual([(await getCurveProgress(conn, k.mint))!.progressBps, (await getGraduationStatus(conn, k.mint)).status], [10_000, "pool"]);
  }
  const total = (await one("SELECT count(*)::int AS n FROM trades")).n;
  await db.query("DELETE FROM trade_cursors");
  await k4.runTask("trades");
  assert.equal((await one("SELECT count(*)::int AS n FROM trades")).n, total, "a full backfill of both venues adds nothing");
  // events are idempotent too
  await k4.runTask("index");
  const events = (await one("SELECT count(*)::int AS n FROM vault_events")).n;
  await db.query("UPDATE coins SET last_indexed_signature = NULL");
  await k4.runTask("index");
  assert.equal((await one("SELECT count(*)::int AS n FROM vault_events")).n, events, "re-reading the whole history adds nothing");
  for (const k of coins()) {
    const v = await vaultOf(k.mint);
    const sums = await one(
      `SELECT coalesce(sum(lamports) FILTER (WHERE kind = 'collect'), 0)::text AS collected, coalesce(sum(lamports) FILTER (WHERE kind = 'buyback_burn'), 0)::text AS spent,
              coalesce(sum(tokens_burned) FILTER (WHERE kind = 'buyback_burn'), 0)::text AS burned, coalesce(sum(lamports) FILTER (WHERE kind = 'pay_creator'), 0)::text AS team
       FROM vault_events WHERE mint = $1`,
      [k.mint.toBase58()],
    );
    assert.deepEqual([BigInt(sums.collected), BigInt(sums.spent), BigInt(sums.burned), BigInt(sums.team)], [v.totalCollected, v.totalBuybackSpent, v.totalTokensBurned, v.totalTeamPaid], `${k.name}: indexed amounts equal the vault's own lifetime counters`);
  }
});

test("F7 with another pump.fun coin as the quote: launch priced in the graduated SOL coin, trades and fees in that coin", async () => {
  const mintD = Keypair.generate();
  const q = { kind: "custom" as const, mint: mintS.publicKey, creatorFeeBps: 50 };
  const plan = await buildLaunchTransaction({
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    mint: mintD.publicKey,
    name: "Keeper E2E Paired",
    symbol: "KPAIR",
    uri: "https://example.invalid/d.json",
    mayhemMode: false,
    quote: q,
    creatorPayoutWallet: creatorWallet,
    rules: { bonding: { buybackBurnBps: 5000, holderRewardsBps: 0, creatorPayoutBps: 5000 }, locked: true },
    lookupTables: [lookupTable],
  });
  note(`pump.fun-coin pair launch: ${plan.transactions.map((t) => `${t.label} ${t.bytes} bytes`).join(" + ")}; seed ${plan.seed} units of the quote coin, accepted range ${plan.seedRange.min} to ${plan.seedRange.max}`);
  assert.deepEqual([plan.quote.kind, plan.quote.tokenProgram.toBase58(), plan.binding, plan.creatorFee!.sentBps, plan.seedRange.min < plan.seed && plan.seed < plan.seedRange.max], [3, TOKEN_2022_PROGRAM_ID.toBase58(), "activate", 50, true]);
  for (const t of plan.transactions) await sendSigned(t.transaction, [launcher, mintD]);
  const v0 = await vaultOf(mintD.publicKey);
  assert.deepEqual([v0.active, v0.quote.kind, v0.quote.mint.toBase58(), v0.pumpCreatorFeeBpsAtLaunch, v0.rentPrepaidLamports], [true, 3, mintS.publicKey.toBase58(), 50, 12_000_000n]);
  assert.ok(v0.seed >= plan.seedRange.min && v0.seed <= plan.seedRange.max, "the seed pump.fun computed is inside the range the launcher signed");
  const cap = (await getMarketCap(conn, mintD.publicKey))!;
  assert.deepEqual([cap.unit, cap.quoteMint.toBase58(), cap.quoteDecimals], ["token", mintS.publicKey.toBase58(), 6]);

  // alice and bob hold the quote coin: they trade the new coin with it, directly
  const quoteCoin: QuoteRef = { kind: 3, mint: mintS.publicKey, tokenProgram: TOKEN_2022_PROGRAM_ID };
  const spend = v0.seed / 20n;
  const aliceS = tokenAta(mintS.publicKey, alice.publicKey);
  const before = await tokenBal(aliceS);
  assert.ok(before > spend * 2n, "alice holds enough of the quote coin");
  const a = await buy(alice, mintD.publicKey, spend);
  assert.deepEqual([a.venue, a.quote.fees.creatorBps, a.got], ["curve", 50n, a.quote.tokensOut]);
  assert.equal(before - (await tokenBal(aliceS)), spend, "she paid in the quote coin");
  const bobS = await tokenBal(tokenAta(mintS.publicKey, bob.publicKey));
  const b = await buy(bob, mintD.publicKey, bobS < spend ? bobS / 2n : spend, 200);
  const sold = await sell(bob, mintD.publicKey, b.got / 2n, quoteCoin);
  assert.equal(sold.got, sold.quote.quoteOut, "the sale paid the quoted amount of the quote coin");
  await assert.rejects(buildBuyTransaction({ connection: conn, user: carol.publicKey, mint: mintD.publicKey, quoteIn: 10n ** 18n }), /priced in/);

  // the keeper serves it like any other coin: fees, buyback and team pay are all in the quote coin
  await sendLegacy([createTokenAccountInstruction({ payer: whale.publicKey, owner: creatorWallet, tokenMint: mintS.publicKey, tokenProgram: TOKEN_2022_PROGRAM_ID }), createTokenAccountInstruction({ payer: whale.publicKey, owner: treasury, tokenMint: mintS.publicKey, tokenProgram: TOKEN_2022_PROGRAM_ID })], [whale]);
  const k5 = makeKeeper(repo);
  for (const t of ["discover", "collect", "buyback", "payout", "index", "trades"] as const) await k5.runTask(t);
  noErrors(k5, "discover", "collect", "buyback", "payout", "index", "trades");
  const v1 = await vaultOf(mintD.publicKey);
  const key = mintD.publicKey.toBase58();
  assert.ok(v1.totalCollected > 0n && v1.totalBuybackSpent > 0n && v1.totalTokensBurned > 0n && v1.totalTeamPaid > 0n, `collected ${v1.totalCollected}, bought back ${v1.totalBuybackSpent}, team ${v1.totalTeamPaid}`);
  assert.equal(await tokenBal(tokenAta(mintS.publicKey, creatorWallet)), v1.totalTeamPaid, "the team was paid in the quote coin");
  assert.equal(await tokenBal(tokenAta(mintS.publicKey, treasury)), v1.totalPlatformPaid);
  const row = await one("SELECT quote_kind, quote_mint, quote_decimals, symbol FROM coins WHERE mint = $1", [key]);
  assert.deepEqual([row.quote_kind, row.quote_mint, row.quote_decimals, row.symbol], [3, mintS.publicKey.toBase58(), 6, "KPAIR"]);
  const t = await many("SELECT side, trader, is_vault FROM trades WHERE mint = $1 ORDER BY slot, event_index", [key]);
  assert.deepEqual(t.filter((x) => !x.is_vault).map((x) => x.side), ["buy", "buy", "sell"]);
  assert.ok(t.some((x) => x.is_vault), "the vault's own buyback is indexed and flagged");
  // the new coin's inbox now holds the quote coin, and it must never be paid that coin's holder rewards
  assert.ok((await tokenBal(tokenAta(mintS.publicKey, v1.inbox))) > 0n);
  note(`pump.fun-coin pair: collected ${v1.totalCollected}, bought back and burned for ${v1.totalBuybackSpent}, team paid ${v1.totalTeamPaid} (units of the quote coin); rent prepayment left ${v1.rentPrepaidLamports} lamports`);
});

test("version 1 behaviours kept: atomic launch with the lookup table, one-snapshot rewards, recovery after a crash, an abandoned and an expired epoch", async () => {
  const mintP = Keypair.generate();
  const mint = mintP.publicKey;
  const key = mint.toBase58();
  const plan = await buildLaunchTransaction({
    connection: conn,
    programId,
    launcher: launcher.publicKey,
    mint,
    name: "Keeper E2E Plain",
    symbol: "KPLN",
    uri: "https://example.invalid/p.json",
    mayhemMode: false,
    rules: { bonding: { buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000 }, locked: true },
    creatorPayoutWallet: creatorWallet,
    buyback: { maxSpend: SOL(0.2), minIntervalSeconds: 10, maxSlippageBps: 500 },
    devBuy: { solAmount: "0.3", slippageBps: 500, cliffSeconds: 3600, vestSeconds: 86_400 },
    lookupTables: [lookupTable],
  });
  // a plain SOL coin with a dev buy is still one atomic transaction with the platform lookup table
  assert.deepEqual([plan.transactions.length, plan.atomic, plan.transactions[0]!.label, plan.binding], [1, true, "launch", "dev-buy"]);
  assert.ok(plan.transactions[0]!.bytes <= 1232);
  note(`plain SOL launch with a dev buy: one transaction, ${plan.transactions[0]!.bytes} bytes`);
  await sendSigned(plan.transactions[0]!.transaction, [launcher, mintP]);
  const v0 = await vaultOf(mint);
  assert.deepEqual([v0.active, v0.locked, v0.devBuyDone, v0.loyaltyMode, v0.minEligibleBalance, v0.hasMilestones, v0.devHasShares, v0.devCreatorPortionTokens], [true, true, true, 0, 0n, false, false, v0.devLockedTokens]);
  assert.deepEqual(v0.splits[0], v0.splits[1], "one split given, the same in both phases");
  assert.deepEqual(v0.team.map((t) => [t.wallet.toBase58(), t.bps]), [[creatorWallet.toBase58(), 10_000]], "no team given: the creator payout wallet is the whole team");
  assert.equal(await bal(v0.inbox), INBOX_RESERVE_LAMPORTS, "the dev-buy deposit was spent; only the rent reserve is left");
  await buy(alice, mint, SOL(6));
  await buy(bob, mint, SOL(3));

  // crash injection: the process "dies" after post_rewards_epoch lands and before the database hears about it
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
  // loyalty-weighted coins are kept from posting here (they would need far more samples), so only this coin's epoch is in play
  const only = { minWindowSamples: 100_000, rewardsClaimWindowSecs: 12 };
  const k = makeKeeper(flaky, only);
  for (const t of ["discover", "collect", "buyback", "payout", "rewards"] as const) await k.runTask(t);
  noErrors(k, "discover", "collect", "buyback", "payout", "rewards");
  assert.equal(crashed, true, "the injected crash happened");
  const epoch = (await getRewardEpoch(conn, mint, 0, { programId }))!;
  assert.ok(epoch, "epoch 0 exists on-chain");
  assert.deepEqual([epoch.weighting, epoch.asset], [0, 0]);
  const row = await one("SELECT status, merkle_root, total_lamports::text AS total, weighting FROM reward_epochs WHERE mint = $1 AND asset = 0 AND epoch_id = 0", [key]);
  assert.deepEqual([row.status, row.merkle_root, BigInt(row.total), row.weighting], ["pending", toHex(epoch.merkleRoot), epoch.totalAmount, 0], "after the crash the database still says pending");
  const v1 = await vaultOf(mint);
  assert.ok(epoch.totalAmount * 2n <= epoch.totalAmount + v1.rewardsAmount, "at most half of the holder bucket");
  // one snapshot, taken when the epoch was cut, published like any other epoch's inputs
  const file = (await k.files(`/epoch-files/${key}/0/0.json`))!.body as string;
  const parsed = JSON.parse(file);
  assert.deepEqual([parsed.loyaltyMode, parsed.window, parsed.lookback, parsed.periods], [0, ["cut-0-0"], ["cut-0-0"], []]);
  assert.deepEqual(await verifyEpochFile(file, { fetchSample: async (s) => (await k.files(s.path))!.body as Uint8Array, onChain: { commitment: epoch.commitment, merkleRoot: epoch.merkleRoot } }), { ok: true, problems: [] });
  const claims = await many("SELECT leaf_index, holder, amount_lamports::text AS amount, proof FROM reward_claims WHERE mint = $1 AND asset = 0 AND epoch_id = 0 ORDER BY leaf_index", [key]);
  // exactly the two buyers, largest first: not the curve, the inbox or the dev lock (which hold far more)
  assert.deepEqual(claims.map((c) => c.holder), [alice.publicKey.toBase58(), bob.publicKey.toBase58()]);
  assert.ok(BigInt(claims[0]!.amount) > BigInt(claims[1]!.amount) && claims.every((c) => BigInt(c.amount) >= epoch.minLeafAmount));
  assert.equal((await bal(creatorWallet)) > 0n && (await vaultOf(mint)).totalTeamPaid === (await bal(creatorWallet)), true, "the single team member was paid in SOL");

  // recovery: the pending epoch is confirmed from the chain, not posted again
  const k2 = makeKeeper(repo, only);
  await k2.runTask("discover");
  await k2.runTask("rewards");
  noErrors(k2, "rewards");
  const e = await one("SELECT status, extract(epoch FROM claim_start)::bigint AS claim_start, extract(epoch FROM expires_at)::bigint AS expires_at FROM reward_epochs WHERE mint = $1 AND asset = 0 AND epoch_id = 0", [key]);
  assert.deepEqual([e.status, BigInt(e.claim_start), BigInt(e.expires_at)], ["posted", epoch.claimStart, epoch.expiresAt], "confirmed from the chain");
  assert.equal((await vaultOf(mint)).nextEpoch, 1n, "no second epoch was posted for the same snapshot");
  assert.equal((await one("SELECT count(*)::int AS n FROM reward_accruals WHERE mint = $1 AND staged_epoch_id IS NOT NULL", [key])).n, 0, "staged accruals were applied");
  const before = await Promise.all(claims.map((c) => bal(new PublicKey(c.holder))));
  await waitUntilChainTime(Number(epoch.claimStart) + 1);
  await k2.runTask("claims");
  noErrors(k2, "claims");
  for (const [i, c] of claims.entries()) assert.equal((await bal(new PublicKey(c.holder))) - before[i]!, BigInt(c.amount), `holder ${i} was paid exactly its leaf`);
  await k2.runTask("claims");
  assert.equal((await getRewardEpoch(conn, mint, 0, { programId }))!.claimedAmount, epoch.totalAmount, "a second crank pays nobody twice");

  // a post that was written to the database and never reached the chain (10 minutes ago) is abandoned
  const v2 = await vaultOf(mint);
  const fake = v2.nextEpoch.toString();
  await db.query(
    `INSERT INTO reward_epochs (mint, asset, epoch_id, epoch_address, merkle_root, total_lamports, num_leaves, claim_window_secs, snapshot_slot, status, created_at)
     VALUES ($1, 0, $2, 'E', $3, 1000000, 1, 12, 1, 'pending', now() - interval '10 minutes')`,
    [key, fake, "ab".repeat(32)],
  );
  await db.query("INSERT INTO reward_claims (mint, asset, epoch_id, leaf_index, holder, amount_lamports, proof) VALUES ($1, 0, $2, 0, $3, 1000000, '{}')", [key, fake, alice.publicKey.toBase58()]);
  await db.query("INSERT INTO reward_accruals (mint, holder, lamports, staged_lamports, staged_epoch_id) VALUES ($1, 'ghost', 0, 5, $2)", [key, fake]);
  // keep the keeper from posting a real epoch in this pass, so only the reconciliation is observed
  const idle = makeKeeper(repo, { ...only, minRewardsEpochLamports: 10n ** 15n });
  await idle.runTask("discover");
  await waitUntilChainTime(Number(epoch.expiresAt) + 1);
  await idle.runTask("rewards");
  noErrors(idle, "rewards");
  assert.equal((await one("SELECT status FROM reward_epochs WHERE mint = $1 AND asset = 0 AND epoch_id = $2", [key, fake])).status, "abandoned");
  assert.equal((await one("SELECT count(*)::int AS n FROM reward_claims WHERE mint = $1 AND asset = 0 AND epoch_id = $2", [key, fake])).n, 0);
  assert.equal((await one("SELECT count(*)::int AS n FROM reward_accruals WHERE holder = 'ghost'")).n, 0);
  // epoch 0 is past its window: closed on-chain, rent back to the key that posted it, marked in the database
  assert.equal(await getRewardEpoch(conn, mint, 0, { programId }), null, "epoch 0 was closed on-chain");
  assert.equal((await one("SELECT status FROM reward_epochs WHERE mint = $1 AND asset = 0 AND epoch_id = 0", [key])).status, "expired");
  assert.equal((await vaultOf(mint)).rewardsReservedAmount, 0n);

  // the next real epoch reuses the abandoned id without a conflict
  await buy(bob, mint, SOL(8));
  const real = makeKeeper(repo, only);
  for (const t of ["discover", "collect", "rewards"] as const) await real.runTask(t);
  noErrors(real, "discover", "collect", "rewards");
  assert.equal((await one("SELECT status FROM reward_epochs WHERE mint = $1 AND asset = 0 AND epoch_id = $2", [key, fake])).status, "posted");
  assert.ok(await getRewardEpoch(conn, mint, v2.nextEpoch, { programId }));
});

test("loop: start, healthy, graceful stop; no keeper transaction failed; the keeper key gained nothing", async () => {
  const k = makeKeeper(repo);
  k.start();
  await sleep(4000);
  assert.ok(k.status.discover.runs >= 1);
  assert.ok(Date.now() - k.lastLoopAt < 60_000);
  assert.equal(await k.stop(120_000), true, "stopped cleanly after the task in flight");
  assert.equal(k.isStopping, true);
  const errors = await many("SELECT task, mint, error FROM keeper_runs WHERE status = 'error' AND error NOT LIKE '%injected crash%'");
  assert.equal((await one("SELECT count(*)::int AS n FROM keeper_runs WHERE status = 'error'")).n, 1, "only the injected crash");
  assert.deepEqual(errors, [], "no keeper transaction failed in the whole run");
  const end = await bal(keeperKey.publicKey);
  assert.ok(end < SOL(5), "the keeper only ever paid fees and rent; no fee income or user funds landed on it");
  note(`keeper spent ${(Number(SOL(5) - end) / 1e9).toFixed(6)} SOL on fees and rent over the run`);
  assert.equal(await bal(inboxPda(programId, mintS.publicKey)) >= INBOX_RESERVE_LAMPORTS, true);
});
