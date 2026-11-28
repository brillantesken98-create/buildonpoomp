import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, PublicKey } from "@solana/web3.js";
import { PUMP_SDK, canonicalPumpPoolPda } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import * as sdk from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const repo = path.resolve(root, "../..");

test("generated IDL is the one in idl/ and declares what the client relies on", () => {
  const json = JSON.parse(fs.readFileSync(path.join(root, "idl/bop_vault.json"), "utf8"));
  assert.deepEqual(sdk.BOP_VAULT_IDL_JSON, json);
  assert.equal(json.instructions.length, 26);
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
  ];
  for (const [name, value, feature] of pairs) assert.equal(BigInt(value), rust(name, feature ?? "any"), name);
  assert.match(src, /WSOL_MINT: Pubkey = pubkey!\("So11111111111111111111111111111111111111112"\)/);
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

  // pump.fun PDAs against the instructions pump's SDK builds
  const inbox = sdk.inboxPda(programId, mint);
  const buy = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: inbox, mint, spendableQuoteIn: new BN(1), minTokensOut: new BN(1) });
  assert.ok(buy.programId.equals(sdk.PUMP_PROGRAM_ID));
  assert.ok(buy.keys[5]!.pubkey.equals(sdk.bondingCurvePda(mint)));
  assert.ok(buy.keys[0]!.pubkey.equals(find([Buffer.from("global")], sdk.PUMP_PROGRAM_ID)), "pump Global");
  assert.ok(buy.keys[12]!.pubkey.equals(sdk.pumpFeeConfigPda(sdk.PUMP_PROGRAM_ID)), "curve fee config");
  assert.ok(canonicalPumpPoolPda(mint).equals(sdk.canonicalPoolPda(mint)), "canonical pool");
  const a = await sdk.pumpBuyAccounts(programId, mint);
  assert.ok(a.inboxTokenAccount.equals(sdk.tokenAta(mint, inbox)));
  const c = await sdk.collectAccounts(programId, mint, Keypair.generate().publicKey);
  assert.ok(c.creatorVault.equals(sdk.pumpCreatorVaultPda(inbox)));
  assert.ok(c.bondingCurve.equals(a.bondingCurve));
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
  assert.equal(sdk.decodeCurve(PublicKey.default, d.subarray(0, 81)).quoteMint, null);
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
  const acct = Buffer.alloc(165);
  acct.writeBigUInt64LE(987n, 64);
  assert.equal(sdk.tokenAccountAmount(acct), 987n);
});

test("accounting helpers and the claimed bitmap", () => {
  const v = { buybackLamports: 1n, rewardsLamports: 2n, rewardsReservedLamports: 3n, creatorLamports: 4n, platformLamports: 5n, devBuyPendingLamports: 6n } as sdk.VaultState;
  assert.equal(sdk.accountedLamports(v), 21n);
  assert.equal(sdk.unbookedLamports(890_880n + 21n + 7n, v), 7n);
  assert.equal(sdk.unbookedLamports(10n, v), 0n);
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
