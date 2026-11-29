import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, PublicKey } from "@solana/web3.js";
import { AMM_GLOBAL_PDA, GLOBAL_PDA, PUMP_SDK, ammCreatorVaultPda, boostVaultAuthorityPda, canonicalPumpPoolPda, canonicalPumpPoolPdaWithQuote } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import * as sdk from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const repo = path.resolve(root, "../..");

test("generated IDL is the one in idl/ and declares what the client relies on", () => {
  const json = JSON.parse(fs.readFileSync(path.join(root, "idl/bop_vault.json"), "utf8"));
  assert.deepEqual(sdk.BOP_VAULT_IDL_JSON, json);
  // Version 3: 42 version 2 instructions plus the nine of PLAN 4.5; one new
  // account (HeldShare); ten new events; 21 appended errors.
  assert.equal(json.instructions.length, 51);
  assert.deepEqual([json.accounts.length, json.events.length, json.errors.length], [5, 45, 124]);
  assert.deepEqual(sdk.VAULT_EVENT_NAMES.length, 45);
  // Version 3 appends error codes and never renumbers: 6000 to 6102 are the
  // earlier builds', unchanged, and the v3 block runs 6103 to 6123.
  const errAt = (code: number) => json.errors.find((e: { code: number }) => e.code === code)?.name;
  assert.deepEqual([errAt(6100), errAt(6101), errAt(6102)], ["DevEpochAboveTranche", "DevBuyCompletesCurve", "CurveFeesNotSwept"]);
  assert.deepEqual(
    json.errors.slice(-3).map((e: { code: number; name: string }) => [e.code, e.name]),
    [
      [6121, "WrongClaimKey"],
      [6122, "HeldShareNotExpired"],
      [6123, "VaultAlreadyExists"],
    ],
  );
  const other = Keypair.generate().publicKey;
  assert.equal(sdk.bopVaultIdl(other).address, other.toBase58(), "program id comes from the caller, not from the IDL");
});

test("constants mirror programs/vault/src/constants.rs", (t) => {
  const file = path.join(repo, "programs/vault/src/constants.rs");
  if (!fs.existsSync(file)) return t.skip("program source not present");
  const src = fs.readFileSync(file, "utf8");
  const rust = (name: string, feature: "prod" | "any" = "any"): bigint => {
    const scope = feature === "prod" ? src.slice(src.indexOf('#[cfg(not(feature = "short-timelocks"))]'), src.indexOf('#[cfg(feature = "short-timelocks")]')) : src;
    const m = new RegExp(`pub const ${name}: \\w+ = ([^;]+);`).exec(scope);
    assert.ok(m, `constant ${name} not found`);
    return m[1]!.replace(/_/g, "").split("*").reduce((a, f) => a * BigInt(f.trim()), 1n);
  };
  const pairs: [string, bigint | number, ("prod" | "any")?][] = [
    ["BPS_DENOMINATOR", sdk.BPS_DENOMINATOR],
    ["MAX_PLATFORM_FEE_BPS", sdk.MAX_PLATFORM_FEE_BPS],
    ["MAX_BUYBACK_IMPACT_BPS", sdk.MAX_BUYBACK_IMPACT_BPS],
    ["MAX_AMM_BUYBACK_IMPACT_BPS", sdk.MAX_AMM_BUYBACK_IMPACT_BPS],
    ["IMPACT_CAP_FEE_DIVISOR", sdk.IMPACT_CAP_FEE_DIVISOR],
    ["MIN_BUYBACK_SLIPPAGE_BPS", sdk.MIN_BUYBACK_SLIPPAGE_BPS],
    ["MAX_BUYBACK_SLIPPAGE_BPS", sdk.MAX_BUYBACK_SLIPPAGE_BPS],
    ["MIN_BUYBACK_INTERVAL_SECS", sdk.MIN_BUYBACK_INTERVAL_SECS],
    ["MAX_BUYBACK_INTERVAL_SECS", sdk.MAX_BUYBACK_INTERVAL_SECS],
    ["MIN_BUYBACK_MAX_SPEND_LAMPORTS", sdk.MIN_BUYBACK_MAX_SPEND_LAMPORTS],
    ["MIN_BUYBACK_SPEND_LAMPORTS", sdk.MIN_BUYBACK_SPEND_LAMPORTS],
    ["MIN_BUYBACK_FILL_BPS", sdk.MIN_BUYBACK_FILL_BPS],
    ["MAX_DEV_LOCK_SECS", sdk.MAX_DEV_LOCK_SECS],
    ["MAX_REWARD_LEAVES", sdk.MAX_REWARD_LEAVES],
    ["MAX_PROOF_LEN", sdk.MAX_PROOF_LEN],
    ["MAX_CLAIM_WINDOW_SECS", sdk.MAX_CLAIM_WINDOW_SECS],
    ["MAX_EPOCH_BUCKET_BPS", sdk.MAX_EPOCH_BUCKET_BPS],
    ["RENT_CUSHION_LAMPORTS", sdk.RENT_CUSHION_LAMPORTS],
    ["MIN_CLAIM_WINDOW_SECS", sdk.MIN_CLAIM_WINDOW_SECS, "prod"],
    ["REWARDS_CLAIM_DELAY_SECS", sdk.REWARDS_CLAIM_DELAY_SECS, "prod"],
    ["REWARDS_AUTHORITY_TIMELOCK_SECS", sdk.REWARDS_AUTHORITY_TIMELOCK_SECS, "prod"],
    // version 2
    ["QUOTE_SOL", sdk.QUOTE_SOL],
    ["QUOTE_USDC", sdk.QUOTE_USDC],
    ["QUOTE_CONTROL", sdk.QUOTE_CONTROL],
    ["QUOTE_PUMP_COIN", sdk.QUOTE_PUMP_COIN],
    ["CUSTOM_PAIR_RENT_PREPAY_LAMPORTS", sdk.CUSTOM_PAIR_RENT_PREPAY_LAMPORTS],
    ["SEED_MAX_SPEND_DIVISOR", sdk.SEED_MAX_SPEND_DIVISOR],
    ["SEED_MIN_SPEND_DIVISOR", sdk.SEED_MIN_SPEND_DIVISOR],
    ["MAX_TEAM", sdk.MAX_TEAM],
    ["MAX_MILESTONES", sdk.MAX_MILESTONES],
    ["MAX_DEV_RELEASE_BPS", sdk.MAX_DEV_RELEASE_BPS],
    ["FIXED_SUPPLY", sdk.FIXED_SUPPLY],
    ["MAX_BAD_DIVISOR", sdk.MAX_BAD_DIVISOR],
    ["MIN_LOYALTY_LOOKBACK_SECS", sdk.MIN_LOYALTY_LOOKBACK_SECS],
    ["MAX_LOYALTY_LOOKBACK_SECS", sdk.MAX_LOYALTY_LOOKBACK_SECS],
    ["MIN_ELIGIBLE_BALANCE_FLOOR", sdk.MIN_ELIGIBLE_BALANCE_FLOOR],
    ["MIN_ELIGIBLE_BALANCE_CEIL", sdk.MIN_ELIGIBLE_BALANCE_CEIL],
    ["DEV_MIN_LEAF_DIVISOR", sdk.DEV_MIN_LEAF_DIVISOR],
    ["MAX_DEV_LEAVES", sdk.MAX_DEV_LEAVES],
    ["MAX_RESERVE_DEADLINE_SECS", sdk.MAX_RESERVE_DEADLINE_SECS],
    ["MAX_SAMPLE_PERIOD_SLOTS", sdk.MAX_SAMPLE_PERIOD_SLOTS],
    ["LATCH_FALLBACK_SECS", sdk.LATCH_FALLBACK_SECS, "prod"],
    ["INTERVAL_SECS", sdk.MILESTONE_INTERVAL_SECS, "prod"],
    ["PAIR_MIN_SLOTS", sdk.MILESTONE_PAIR_MIN_SLOTS, "prod"],
    ["REARM_COOLDOWN_SECS", sdk.MILESTONE_REARM_COOLDOWN_SECS, "prod"],
    ["MIN_CONFIRM_SECS", sdk.MIN_CONFIRM_SECS, "prod"],
    ["MIN_CONFIRM_SECS_DEV", sdk.MIN_CONFIRM_SECS_DEV, "prod"],
    ["MAX_SAMPLE_AGE_SLOTS", sdk.MAX_SAMPLE_AGE_SLOTS, "prod"],
    ["MIN_SAMPLE_PERIOD_SLOTS", sdk.MIN_SAMPLE_PERIOD_SLOTS, "prod"],
    ["MIN_RESERVE_DEADLINE_SECS", sdk.MIN_RESERVE_DEADLINE_SECS, "prod"],
  ];
  for (const [name, value, feature] of pairs) assert.equal(BigInt(value), rust(name, feature ?? "any"), name);
  assert.match(src, /WSOL_MINT: Pubkey = pubkey!\("So11111111111111111111111111111111111111112"\)/);
  assert.match(src, new RegExp(`USDC_MINT: Pubkey = pubkey!\\("${sdk.USDC_MINT.toBase58()}"\\)`));
  assert.equal(sdk.MAX_CONFIRM_SECS, 2016 * sdk.MILESTONE_INTERVAL_SECS);
});

test("PDAs: seeds match the program and pump.fun's own SDK", async () => {
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const find = (seeds: (Buffer | Uint8Array)[], p: PublicKey) => PublicKey.findProgramAddressSync(seeds, p)[0];
  assert.ok(sdk.platformPda(programId).equals(find([Buffer.from("platform")], programId)));
  assert.ok(sdk.vaultPda(programId, mint).equals(find([Buffer.from("vault"), mint.toBuffer()], programId)));
  assert.ok(sdk.inboxPda(programId, mint).equals(find([Buffer.from("inbox"), mint.toBuffer()], programId)));
  assert.ok(sdk.devLockPda(programId, mint).equals(find([Buffer.from("dev_lock"), mint.toBuffer()], programId)));
  const id = Buffer.alloc(8);
  id.writeBigUInt64LE(258n);
  const vault = sdk.vaultPda(programId, mint);
  assert.ok(sdk.epochPda(programId, vault, 258).equals(find([Buffer.from("epoch"), vault.toBuffer(), id], programId)));
  assert.ok(sdk.epochPda(programId, vault, 258n).equals(sdk.epochPda(programId, vault, 258)));
  assert.ok(!sdk.vaultPda(programId, mint).equals(sdk.vaultPda(Keypair.generate().publicKey, mint)), "PDAs depend on the program id passed in");
  // version 2
  assert.ok(sdk.milestonesPda(programId, mint).equals(find([Buffer.from("milestones"), mint.toBuffer()], programId)));
  assert.ok(sdk.devEpochPda(programId, vault, 258).equals(find([Buffer.from("dev_epoch"), vault.toBuffer(), id], programId)));
  assert.ok(!sdk.devEpochPda(programId, vault, 258).equals(sdk.epochPda(programId, vault, 258)), "a fee epoch and a dev-token epoch with the same id are different accounts");
  assert.ok(sdk.epochAddress(programId, mint, 258, 1).equals(sdk.devEpochPda(programId, vault, 258)) && sdk.epochAddress(programId, mint, 258).equals(sdk.epochPda(programId, vault, 258)));

  // pump.fun PDAs against the instructions pump's SDK builds
  const inbox = sdk.inboxPda(programId, mint);
  const buy = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: inbox, mint, spendableQuoteIn: new BN(1), minTokensOut: new BN(1) });
  assert.ok(buy.programId.equals(sdk.PUMP_PROGRAM_ID));
  assert.ok(buy.keys[5]!.pubkey.equals(sdk.bondingCurvePda(mint)));
  assert.ok(buy.keys[0]!.pubkey.equals(find([Buffer.from("global")], sdk.PUMP_PROGRAM_ID)), "pump Global");
  assert.ok(buy.keys[12]!.pubkey.equals(sdk.pumpFeeConfigPda(sdk.PUMP_PROGRAM_ID)), "curve fee config");
  assert.ok(canonicalPumpPoolPda(mint).equals(sdk.canonicalPoolPda(mint)), "canonical pool");
  assert.ok(canonicalPumpPoolPdaWithQuote(mint, sdk.USDC_MINT).equals(sdk.canonicalPoolPda(mint, sdk.USDC_MINT)), "canonical pool of a USDC coin");
  assert.ok(ammCreatorVaultPda(inbox).equals(sdk.ammCreatorVaultAuthorityPda(inbox)) && boostVaultAuthorityPda(mint).equals(sdk.boostVaultAuthorityPda(mint)) && GLOBAL_PDA.equals(sdk.pumpGlobalPda()) && AMM_GLOBAL_PDA.equals(sdk.ammGlobalConfigPda()));
  const a = await sdk.pumpBuyAccounts(programId, mint);
  assert.ok(a.inboxTokenAccount.equals(sdk.tokenAta(mint, inbox)));
  const c = await sdk.collectAccounts(programId, mint, Keypair.generate().publicKey);
  assert.ok(c.creatorVault.equals(sdk.pumpCreatorVaultPda(inbox)));
  assert.ok(c.bondingCurve.equals(a.bondingCurve));
  // any quote: the inbox's quote account, pump's creator vault account and the buyer account all follow the quote mint
  const u = await sdk.pumpBuyAccounts(programId, mint, sdk.USDC_QUOTE);
  assert.ok(u.quoteMint.equals(sdk.USDC_MINT) && u.inboxQuoteAccount.equals(sdk.tokenAta(sdk.USDC_MINT, inbox, sdk.USDC_QUOTE.tokenProgram)) && u.bondingCurve.equals(a.bondingCurve));
  const cu = await sdk.collectAccounts(programId, mint, Keypair.generate().publicKey, sdk.USDC_QUOTE);
  assert.ok(cu.inboxQuoteAccount.equals(u.inboxQuoteAccount) && cu.creatorVaultQuoteAccount.equals(sdk.tokenAta(sdk.USDC_MINT, sdk.pumpCreatorVaultPda(inbox), sdk.USDC_QUOTE.tokenProgram)));
});

test("decodeCurve / decodePool read the offsets the program reads", () => {
  const creator = Keypair.generate().publicKey;
  const d = Buffer.alloc(200);
  d.writeBigUInt64LE(111n, 8);
  d.writeBigUInt64LE(222n, 16);
  d.writeBigUInt64LE(33n, 24);
  d[48] = 1;
  creator.toBuffer().copy(d, 49);
  d[81] = 1;
  d[124] = 1;
  sdk.WSOL_MINT.toBuffer().copy(d, 83);
  const c = sdk.decodeCurve(PublicKey.default, d);
  assert.deepEqual([c.virtualToken, c.virtualQuote, c.realToken, c.complete, c.isMayhemMode, c.isCashbackCoin, c.isHolderReward], [111n, 222n, 33n, true, true, false, true]);
  assert.ok(c.creator.equals(creator) && c.quoteMint!.equals(sdk.WSOL_MINT));
  // version 2: a curve that stores the zero key, or predates the field, is a SOL curve
  assert.ok(sdk.decodeCurve(PublicKey.default, d.subarray(0, 81)).quoteMint.equals(sdk.WSOL_MINT));
  const z = Buffer.from(d);
  z.fill(0, 83, 115);
  assert.ok(sdk.decodeCurve(PublicKey.default, z).quoteMint.equals(sdk.WSOL_MINT));
  // version 2 fields: real quote reserves (32), the coin's own creator rate (115), the seed (142), and "migrated"
  d.writeBigUInt64LE(44n, 32);
  d.writeBigUInt64LE(80n, 115);
  d.writeBigUInt64LE(30_000_000_000n, 142);
  const c2 = sdk.decodeCurve(PublicKey.default, d);
  assert.deepEqual([c2.realQuote, c2.creatorFeeBps, c2.seed, c2.migrated], [44n, 80n, 30_000_000_000n, false]);
  const gone = Buffer.from(d);
  gone.fill(0, 8, 48);
  assert.equal(sdk.decodeCurve(PublicKey.default, gone).migrated, true, "complete with every reserve zeroed");
  assert.equal(sdk.unsupportedReason({ ...c2, isMayhemMode: false, isHolderReward: false }, creator, null, sdk.USDC_MINT), "the coin is not paired with the quote token this vault was created for");
  assert.throws(() => sdk.decodeCurve(PublicKey.default, d.subarray(0, 80)));
  assert.equal(sdk.unsupportedReason(c, creator, null), "mayhem-mode coins are not supported");
  assert.match(sdk.unsupportedReason(c, Keypair.generate().publicKey, null)!, /creator/);

  const p = Buffer.alloc(261);
  const base = Keypair.generate().publicKey;
  base.toBuffer().copy(p, 43);
  sdk.WSOL_MINT.toBuffer().copy(p, 75);
  p.writeBigUInt64LE(5n, 245);
  const pool = sdk.decodePool(PublicKey.default, p);
  assert.ok(pool.baseMint.equals(base) && pool.quoteMint.equals(sdk.WSOL_MINT));
  assert.equal(pool.virtualQuoteReserves, 5n);
  p.fill(0xff, 245, 261); // i128 -1
  assert.equal(sdk.decodePool(PublicKey.default, p).virtualQuoteReserves, -1n);
  assert.equal(pool.creatorFeeBps, 0n, "a pool that predates the field");
  const p2 = Buffer.alloc(287);
  p.copy(p2);
  p2.writeBigUInt64LE(100n, 261);
  assert.equal(sdk.decodePool(PublicKey.default, p2).creatorFeeBps, 100n);
  const m = Buffer.alloc(82);
  m.writeBigUInt64LE(999_000_000_000_000n, 36);
  m[44] = 6;
  assert.deepEqual(sdk.decodeMintSupply(m), { supply: 999_000_000_000_000n, decimals: 6 });
  const acct = Buffer.alloc(165);
  acct.writeBigUInt64LE(987n, 64);
  assert.equal(sdk.tokenAccountAmount(acct), 987n);
});

test("accounting helpers and the claimed bitmap", () => {
  const v = { buybackAmount: 1n, rewardsAmount: 2n, rewardsReservedAmount: 3n, teamOwedTotal: 4n, platformAmount: 5n, devBuyPendingAmount: 6n, reserveAmount: 7n, quote: sdk.SOL_QUOTE } as sdk.VaultState;
  assert.equal(sdk.accountedAmount(v), 28n);
  assert.equal(sdk.unbookedAmount(890_880n + 28n + 7n, v), 7n);
  assert.equal(sdk.unbookedAmount(10n, v), 0n);
  // a token quote: `held` is the inbox quote account's balance, with no rent reserve in it
  assert.equal(sdk.unbookedAmount(28n + 7n, { ...v, quote: sdk.USDC_QUOTE }), 7n);
  const e = { claimedBitmap: Uint8Array.from([0b0000_0101, 0b1000_0000]) };
  assert.deepEqual([0, 1, 2, 15, 14].map((i) => sdk.isRewardClaimed(e, i)), [true, false, true, true, false]);
  assert.equal(sdk.isRewardClaimed(e, 16), true, "out of range counts as claimed, like on-chain");
});

test("the client entry has no Node-only imports", () => {
  const dir = path.join(root, "src");
  const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length > 8);
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    assert.doesNotMatch(text, /from "node:|require\(|from "(fs|path|os|crypto|child_process|net|http|https|stream|util|worker_threads)"/, `${f} imports a Node-only module`);
    assert.doesNotMatch(text, /\bprocess\.(env|argv|cwd|exit)\b/, `${f} uses process`);
    assert.doesNotMatch(text, /mainnet-beta|api\.devnet|https?:\/\//, `${f} hard-codes an endpoint`);
  }
});

test("README.md documents every export of the entry (the website is built from it)", async () => {
  const ts = (await import("typescript")).default;
  const entry = path.join(root, "src/index.ts");
  const program = ts.createProgram([entry], { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, skipLibCheck: true, strict: true });
  const checker = program.getTypeChecker();
  const names = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(entry)!)!).map((s) => s.name);
  assert.ok(names.length > 350, `${names.length} exports`);
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  const missing = names.filter((n) => !new RegExp(`\\b${n}\\b`).test(readme));
  assert.deepEqual(missing, [], "exports the README does not mention");
});
// U6 (P0.7): the four "waiting" fee fields, and what a shorter legacy account says.
test("decodeCurve / decodePool read the fees waiting at pump.fun, and 0 on a shorter account", () => {
  const L = sdk.PUMP_LAYOUT;
  const curve = Buffer.alloc(L.bondingCurve.size);
  curve[L.bondingCurve.complete] = 0;
  Keypair.generate().publicKey.toBuffer().copy(curve, L.bondingCurve.creator);
  sdk.WSOL_MINT.toBuffer().copy(curve, L.bondingCurve.quoteMint);
  curve.writeBigUInt64LE(777n, L.bondingCurve.creatorFee);
  curve.writeBigUInt64LE(888n, L.bondingCurve.protocolFees);
  curve.writeBigUInt64LE(474_935_851n, L.bondingCurve.createdAtSlot);
  const c = sdk.decodeCurve(PublicKey.default, curve);
  assert.deepEqual([c.creatorFeeWaiting, c.protocolFeesWaiting, c.createdAtSlot], [777n, 888n, 474_935_851n]);
  // the sizes the account had before each upgrade: every field past the end reads as 0
  const short = sdk.decodeCurve(PublicKey.default, curve.subarray(0, 166));
  assert.deepEqual([short.creatorFeeWaiting, short.protocolFeesWaiting, short.createdAtSlot], [777n, 888n, 0n]);
  const older = sdk.decodeCurve(PublicKey.default, curve.subarray(0, 125));
  assert.deepEqual([older.creatorFeeWaiting, older.protocolFeesWaiting, older.createdAtSlot], [0n, 0n, 0n]);
  assert.equal(older.seed, curve.readBigUInt64LE(L.bondingCurve.seed), "fields before the end are still read");

  const pool = Buffer.alloc(L.pool.size);
  Keypair.generate().publicKey.toBuffer().copy(pool, L.pool.baseMint);
  sdk.WSOL_MINT.toBuffer().copy(pool, L.pool.quoteMint);
  pool.writeBigUInt64LE(555n, L.pool.creatorFees);
  pool.writeBigUInt64LE(666n, L.pool.protocolFees);
  const p = sdk.decodePool(PublicKey.default, pool);
  assert.deepEqual([p.creatorFeesWaiting, p.protocolFeesWaiting], [555n, 666n]);
  const shortPool = sdk.decodePool(PublicKey.default, pool.subarray(0, 269));
  assert.deepEqual([shortPool.creatorFeesWaiting, shortPool.protocolFeesWaiting], [0n, 0n]);
  assert.equal(sdk.decodePool(PublicKey.default, pool.subarray(0, 279)).protocolFeesWaiting, 666n);
});

// P0.7: the whole figure is the sum of five places, and a creator change only
// stops the two that pump.fun would pay somewhere else from now on.
test("pendingCreatorFeesFrom adds up the five places fees can sit", () => {
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const inbox = sdk.inboxPda(programId, mint);
  const vault = { inbox, mint, quote: sdk.SOL_QUOTE, buybackAmount: 0n, rewardsAmount: 0n, rewardsReservedAmount: 0n, platformAmount: 0n, devBuyPendingAmount: 0n, reserveAmount: 0n, teamOwedTotal: 0n } as sdk.VaultState;
  const curve = { creator: inbox, creatorFeeWaiting: 100n } as sdk.CurveState;
  const pool = { coinCreator: inbox, creatorFeesWaiting: 200n } as sdk.PoolState;
  const parts = {
    vault,
    curve,
    pool,
    pumpCreatorVaultLamports: sdk.INBOX_RESERVE_LAMPORTS + 300n,
    pumpCreatorVaultQuote: 0n,
    ammCreatorVaultQuote: 400n,
    held: sdk.INBOX_RESERVE_LAMPORTS + 500n,
  };
  const all = sdk.pendingCreatorFeesFrom(parts);
  assert.deepEqual(all, { onCurve: 100n, inPool: 200n, inPumpCreatorVault: 300n, inAmmCreatorVault: 400n, unbookedOnInbox: 500n, total: 1500n });
  // a creator change (pump.fun redirected the coin): the curve and the pool pay
  // someone else from now on, but what was already swept is still ours to collect
  const other = Keypair.generate().publicKey;
  const detached = sdk.pendingCreatorFeesFrom({ ...parts, curve: { ...curve, creator: other }, pool: { ...pool, coinCreator: other } });
  assert.deepEqual([detached.onCurve, detached.inPool, detached.inPumpCreatorVault, detached.inAmmCreatorVault, detached.total], [0n, 0n, 300n, 400n, 1200n]);
  // a lamport balance at or below the rent reserve is not a fee
  assert.equal(sdk.pendingCreatorFeesFrom({ ...parts, pumpCreatorVaultLamports: sdk.INBOX_RESERVE_LAMPORTS }).inPumpCreatorVault, 0n);
  assert.equal(sdk.pendingCreatorFeesFrom({ ...parts, pumpCreatorVaultLamports: 0n }).inPumpCreatorVault, 0n);
  // a token quote keeps its fees in token accounts, so no lamports are counted
  const usdc = { ...vault, quote: sdk.USDC_QUOTE } as sdk.VaultState;
  const token = sdk.pendingCreatorFeesFrom({ ...parts, vault: usdc, pumpCreatorVaultQuote: 700n, held: 500n });
  assert.deepEqual([token.inPumpCreatorVault, token.unbookedOnInbox, token.total], [700n, 500n, 1900n]);
});

// U8 (P0.9): no legacy pump.fun builder may enter the code base. These take a
// protocol fee recipient, and pump-sdk 4.3.1 still hardcodes the retired eight,
// so a trade built with one of them fails. `collectCoinCreatorFee` is NOT on
// the list: it is the documented single-creator route and the planner's
// fallback for a graduated coin.
test("no legacy pump.fun builder is referenced anywhere in the source", () => {
  const banned = ["buyInstruction", "sellInstruction", "getBuyInstructionRaw", "buyV2", "sellV2", "createV2AndBuy", "sweepProtocolFee", "CURRENT_FEE_RECIPIENTS"];
  assert.equal(banned.includes("collectCoinCreatorFee"), false, "collect_coin_creator_fee is the documented single-creator route and takes no fee recipient: it stays allowed");
  const roots = [path.join(root, "src"), path.join(repo, "apps/web/lib"), path.join(repo, "apps/web/components"), path.join(repo, "apps/keeper/src")];
  const files: string[] = [];
  for (const dir of roots) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir, { recursive: true }).map(String)) {
      // src/generated holds tables of upstream NAMES (pump_amm's own current
      // sell_v2 among them); only hand-written code can call a builder.
      if (/\.tsx?$/.test(f) && !f.startsWith("generated/")) files.push(path.join(dir, f));
    }
  }
  assert.ok(files.length > 20, `${files.length} files scanned`);
  const hits: string[] = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const name of banned) {
      // `sellV2Instructions` is PumpSwap's current v2 pool trade, not pump's retired `sell_v2`
      if (new RegExp(`\\b${name}\\b(?!Instructions)`).test(text)) hits.push(`${path.relative(repo, file)}: ${name}`);
    }
  }
  assert.deepEqual(hits, [], "legacy pump.fun builders take a retired protocol fee recipient");
});

// U11 (P0.12b): what the compatibility check says about a cluster that is
// older, newer or broken. A fake connection, no network.
const BPF_LOADER_2 = new PublicKey("BPFLoader2111111111111111111111111111111111");
const curveMint = Keypair.generate().publicKey;
const account = (data: Buffer, owner: PublicKey, over: { executable?: boolean; lamports?: number } = {}) => ({ data, owner, executable: over.executable ?? false, lamports: over.lamports ?? 1, rentEpoch: 0 });
const globalOf = (size: number, opts: { usdc?: boolean } = {}) => {
  const d = Buffer.alloc(size);
  const f = sdk.PUMP_FIELDS.global;
  if (size >= f.whitelisted_quote_mints.offset + 32 && opts.usdc !== false) sdk.USDC_MINT.toBuffer().copy(d, f.whitelisted_quote_mints.offset);
  if (size >= f.create_v2_enabled.offset + 1) d[f.create_v2_enabled.offset] = 1;
  return d;
};
const compatConn = (over: { global?: Buffer | null; feeConfig?: boolean; ammConfig?: boolean; curve?: Buffer | null; programs?: boolean } = {}) => {
  const rows = new Map<string, ReturnType<typeof account> | null>();
  const global = over.global === undefined ? globalOf(sdk.PUMP_LAYOUT.global.size) : over.global;
  if (global) rows.set(sdk.pumpGlobalPda().toBase58(), account(global, sdk.PUMP_PROGRAM_ID));
  if (over.feeConfig !== false) rows.set(sdk.pumpFeeConfigPda(sdk.PUMP_PROGRAM_ID).toBase58(), account(Buffer.alloc(120, 3), sdk.PUMP_FEE_PROGRAM_ID));
  if (over.ammConfig !== false) rows.set(sdk.ammGlobalConfigPda().toBase58(), account(Buffer.alloc(sdk.PUMP_LAYOUT.ammGlobalConfig.size), sdk.PUMP_AMM_PROGRAM_ID));
  if (over.programs !== false) {
    for (const id of [sdk.PUMP_PROGRAM_ID, sdk.PUMP_AMM_PROGRAM_ID, sdk.PUMP_FEE_PROGRAM_ID]) rows.set(id.toBase58(), account(Buffer.alloc(64, 9), BPF_LOADER_2, { executable: true }));
  }
  if (over.curve) rows.set(sdk.bondingCurvePda(curveMint).toBase58(), account(over.curve, sdk.PUMP_PROGRAM_ID));
  const asked: string[] = [];
  return {
    asked,
    conn: {
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        asked.push(...keys.map((k) => k.toBase58()));
        return keys.map((k) => rows.get(k.toBase58()) ?? null);
      },
      getGenesisHash: async () => "a-local-validator-genesis-hash",
    } as unknown as Parameters<typeof sdk.checkPumpCompat>[0],
  };
};
test("checkPumpCompat: an up-to-date cluster passes, and says which capabilities nobody measured", async () => {
  const { conn, asked } = compatConn();
  const r = await sdk.checkPumpCompat(conn);
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.equal(r.upstreamChanged, false);
  assert.deepEqual(r.caps, { block0Tax: true, createdAtSlot: null, v3Trades: null, sweeps: null, usdc: true });
  assert.equal(r.cluster.globalSize, sdk.PUMP_LAYOUT.global.size);
  assert.deepEqual([r.cluster.feeConfigFound, r.cluster.ammGlobalConfigFound], [true, true]);
  assert.equal(r.programs.length, 3);
  assert.deepEqual(r.programs.map((p) => [p.executable, p.lastDeploySlot, p.dataHash]), [[true, null, null], [true, null, null], [true, null, null]]);
  // WP00 was not approved, so no cluster is recorded and the report says so
  assert.match(r.warnings.join(" "), /no read-only survey of this cluster has been recorded/);
  assert.deepEqual(sdk.PUMP_CAPS, []);
  assert.equal(sdk.pumpCapsFor("a-local-validator-genesis-hash"), null);
  assert.match(r.configFingerprint!, /^[0-9a-f]{64}$/);
  assert.match(sdk.pumpCompatSummary(r), /passed with notes/);
  assert.ok(asked.includes(sdk.pumpGlobalPda().toBase58()));
  // nothing is sent: the fake connection has no other method
  const hashed = await sdk.checkPumpCompat(compatConn().conn, { hashPrograms: true });
  assert.ok(hashed.programs.every((p) => /^[0-9a-f]{64}$/.test(p.dataHash ?? "")), "with hashPrograms the executable is hashed");
});

test("checkPumpCompat: a longer account is a note, a shorter one turns a capability off, a missing piece pauses", async () => {
  // longer than this SDK knows: pump.fun added fields. A chip, never a pause.
  const longer = await sdk.checkPumpCompat(compatConn({ global: globalOf(1112) }).conn);
  assert.equal(longer.ok, true);
  assert.equal(longer.upstreamChanged, true);
  assert.match(longer.warnings.join(" "), /longer than the 1104 this SDK knows/);
  assert.equal(longer.caps.block0Tax, true);

  // the size pump.fun's devnet build had when this was written: the first-slot
  // fee field is not there, which turns the capability off and nothing else
  const shorter = await sdk.checkPumpCompat(compatConn({ global: globalOf(1088) }).conn);
  assert.equal(shorter.ok, true);
  assert.deepEqual(shorter.problems, []);
  assert.equal(shorter.caps.block0Tax, false);
  assert.equal(shorter.upstreamChanged, false);
  assert.match(shorter.warnings.join(" "), /1088 bytes on this cluster/);

  // one byte shorter than the launch path reads: that one does pause
  const tooShort = await sdk.checkPumpCompat(compatConn({ global: globalOf(1087) }).conn);
  assert.equal(tooShort.ok, false);
  assert.match(tooShort.problems.join(" "), /1087 bytes on this cluster and the launch path reads 1088/);

  // a curve of the size before pump.fun added the creation slot
  const old = await sdk.checkPumpCompat(compatConn({ curve: Buffer.alloc(166) }).conn, { mint: curveMint });
  assert.equal(old.caps.createdAtSlot, false);
  assert.equal(old.ok, true);
  assert.equal(old.cluster.curveSize, 166);
  const now = await sdk.checkPumpCompat(compatConn({ curve: Buffer.alloc(sdk.PUMP_LAYOUT.bondingCurve.size) }).conn, { mint: curveMint });
  assert.equal(now.caps.createdAtSlot, true);
  const grown = await sdk.checkPumpCompat(compatConn({ curve: Buffer.alloc(240) }).conn, { mint: curveMint });
  assert.equal(grown.upstreamChanged, true);
  assert.equal(grown.ok, true);

  // missing pieces: every one of these pauses launches and trades
  const noFeeConfig = await sdk.checkPumpCompat(compatConn({ feeConfig: false }).conn);
  assert.equal(noFeeConfig.ok, false);
  assert.match(noFeeConfig.problems.join(" "), /fee config/);
  assert.match(sdk.pumpCompatSummary(noFeeConfig), /^pump.fun compatibility check failed/);
  const noAmm = await sdk.checkPumpCompat(compatConn({ ammConfig: false }).conn);
  assert.equal(noAmm.ok, false);
  const noGlobal = await sdk.checkPumpCompat(compatConn({ global: null }).conn);
  assert.equal(noGlobal.ok, false);
  assert.deepEqual(noGlobal.caps, { block0Tax: null, createdAtSlot: null, v3Trades: null, sweeps: null, usdc: null });
  assert.equal(noGlobal.configFingerprint, null);
  const noPrograms = await sdk.checkPumpCompat(compatConn({ programs: false }).conn);
  assert.equal(noPrograms.ok, false);
  assert.equal(noPrograms.problems.length, 3);
  assert.match(noPrograms.problems.join(" "), /not deployed on this cluster/);

  // USDC is only offered where that cluster's Global lists the pinned mint
  const noUsdc = await sdk.checkPumpCompat(compatConn({ global: globalOf(sdk.PUMP_LAYOUT.global.size, { usdc: false }) }).conn);
  assert.equal(noUsdc.caps.usdc, false);
  assert.equal(noUsdc.ok, true);

  // the fingerprint follows the settings pump.fun can change without a deploy
  const base = globalOf(sdk.PUMP_LAYOUT.global.size);
  const taxed = Buffer.from(base);
  taxed.writeBigUInt64LE(500n, sdk.PUMP_FIELDS.global.block0_tax_bps.offset);
  const before = await sdk.checkPumpCompat(compatConn({ global: base }).conn);
  const after = await sdk.checkPumpCompat(compatConn({ global: taxed }).conn);
  assert.notEqual(before.configFingerprint, after.configFingerprint);
  assert.equal(after.ok, true);
});

test("the USDC capability is read at the right offset: the real mainnet Global lists the pinned mint", async (t) => {
  const file = path.join(repo, "scripts/spike/fixtures/mainnet/accounts/4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf.json");
  if (!fs.existsSync(file)) return t.skip("mainnet snapshot not present");
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  const data = Buffer.from(j.account.data[0], "base64");
  assert.equal(data.length, sdk.PUMP_LAYOUT.global.size);
  const rows = new Map<string, ReturnType<typeof account> | null>([
    [sdk.pumpGlobalPda().toBase58(), account(data, sdk.PUMP_PROGRAM_ID)],
    [sdk.pumpFeeConfigPda(sdk.PUMP_PROGRAM_ID).toBase58(), account(Buffer.alloc(4097, 3), sdk.PUMP_FEE_PROGRAM_ID)],
    [sdk.ammGlobalConfigPda().toBase58(), account(Buffer.alloc(sdk.PUMP_LAYOUT.ammGlobalConfig.size), sdk.PUMP_AMM_PROGRAM_ID)],
    ...[sdk.PUMP_PROGRAM_ID, sdk.PUMP_AMM_PROGRAM_ID, sdk.PUMP_FEE_PROGRAM_ID].map((id) => [id.toBase58(), account(Buffer.alloc(64, 9), BPF_LOADER_2, { executable: true })] as const),
  ]);
  const conn = {
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => rows.get(k.toBase58()) ?? null),
    getGenesisHash: async () => "mainnet-snapshot",
  } as unknown as Parameters<typeof sdk.checkPumpCompat>[0];
  const r = await sdk.checkPumpCompat(conn);
  assert.equal(r.ok, true);
  assert.equal(r.caps.usdc, true, "pump.fun's Global on the snapshot whitelists the USDC mint this SDK pins");
  assert.equal(r.caps.block0Tax, true);
  assert.equal(r.upstreamChanged, false);
});

test("the vault's own CPI list is the one the vendored IDLs record", () => {
  assert.deepEqual(
    [...sdk.VAULT_CPI_INSTRUCTIONS].sort(),
    ["buy_exact_quote_in_v2", "buy_exact_quote_in_v3", "collect_creator_fee_v2", "get_fees_with_quote_mint", "sweep_creator_fee", "sweep_creator_fee", "transfer_creator_fees_to_pump_v2"].sort(),
    "both programs have a sweep_creator_fee and both are called",
  );
});

// Wave 1 gate: the four version 3 args of PLAN 4.2 reach the wire. Nothing on
// chain here, so this checks the encoding only: build the instruction with a
// connection that is never read (both builders are local) and decode its data
// back through the program's own coder.
test("init_vault and update_rules carry the version 3 args, and every option off encodes as zero", async () => {
  const conn = {} as never;
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const split = { buybackBps: 5000, holdersBps: 3000, creatorBps: 2000, reserveBps: 0 };
  const rules: sdk.VaultRules = {
    creatorWallet: Keypair.generate().publicKey,
    splits: [split, split],
    team: [{ wallet: Keypair.generate().publicKey, bps: 10000 }],
    buybackMaxSpend: 1_000_000_000n,
    buybackMinIntervalSecs: 3600,
    buybackMaxSlippageBps: 300,
    loyaltyMode: 0,
    loyaltyBoostBps: 0,
    loyaltyLookbackSecs: 0,
    minEligibleBalance: 0n,
    reserveDeadlineTs: 0,
    lock: false,
  };
  const decode = (data: Buffer | Uint8Array) => {
    // Anchor's InstructionCoder interface declares only encode; the Borsh coder behind it decodes.
    const coder = sdk.getProgram(conn, programId).coder.instruction as unknown as { decode(d: Buffer): { name: string; data: unknown } | null };
    const d = coder.decode(Buffer.from(data));
    assert.ok(d, "the program's own coder decodes what its builder produced");
    return d.data as Record<string, unknown>;
  };
  const base = { launcher: Keypair.generate().publicKey, mint, quote: sdk.SOL_QUOTE, rules, maxPlatformFeeBps: 100, devBuyAmount: 0n, devCliffSecs: 0, devVestingSecs: 0, milestones: [], milestoneConfirmSecs: 0 };

  // Rule 8: with every new option left out, the three appended args and the
  // stall period are zero, which is the launch the form sends today.
  const off = decode((await sdk.initVaultInstruction({ connection: conn, programId }, base)).data).args as Record<string, unknown>;
  assert.deepEqual([off.sniperWindowSlots, off.devVestStart, off.trialSecs], [0, 0, 0]);
  assert.equal(String((off.rules as Record<string, unknown>).rewardsStallSecs), "0");

  // And when they are set, each one reaches the wire at its own field.
  const on = decode(
    (await sdk.initVaultInstruction({ connection: conn, programId }, { ...base, sniperWindowSlots: 150, devVestStart: 1, trialSecs: 1_209_600, rules: { ...rules, rewardsStallSecs: 2_592_000 } })).data,
  ).args as Record<string, unknown>;
  assert.deepEqual([on.sniperWindowSlots, on.devVestStart, on.trialSecs], [150, 1, 1_209_600]);
  assert.equal(String((on.rules as Record<string, unknown>).rewardsStallSecs), "2592000");

  const changed = decode((await sdk.updateRulesInstruction({ connection: conn, programId }, { mint, authority: Keypair.generate().publicKey, rules: { ...rules, rewardsStallSecs: 777_600 } })).data).args as Record<string, unknown>;
  assert.equal(String(changed.rewardsStallSecs), "777600");
});
