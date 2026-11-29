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
  assert.equal(json.instructions.length, 42);
  assert.deepEqual([json.accounts.length, json.events.length, json.errors.length], [4, 35, 103]);
  assert.deepEqual(sdk.VAULT_EVENT_NAMES.length, 35);
  // Version 3 appends error codes and never renumbers: 6000 to 6100 are version 2's.
  assert.deepEqual(
    json.errors.slice(-3).map((e: { code: number; name: string }) => [e.code, e.name]),
    [
      [6100, "DevEpochAboveTranche"],
      [6101, "DevBuyCompletesCurve"],
      [6102, "CurveFeesNotSwept"],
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
