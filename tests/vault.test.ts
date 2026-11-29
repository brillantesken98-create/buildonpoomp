// Integration tests for bop_vault against a local solana-test-validator that
// has pump.fun's programs and state cloned from mainnet (scripts/test-vault.sh).
// Every transaction here goes to 127.0.0.1 only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import * as anchor from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import { PUMP_SDK, OnlinePumpSdk, canonicalPumpPoolPda, getBuyTokenAmountFromSolAmount } from "@pump-fun/pump-sdk";
import { OFFLINE_PUMP_AMM_PROGRAM, OnlinePumpAmmSdk, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";
import {
  INBOX_RESERVE,
  MIN_BUYBACK_SPEND,
  PROGRAM_ID,
  PUMP_ACCUMULATOR_RENT,
  PUMP_AMM_PROGRAM_ID,
  PUMP_FEE_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  WSOL,
  airdrop,
  ata,
  bal,
  buildTree,
  chainTime,
  collectAccounts,
  curveBuybackPlan,
  curveReserves,
  decodeCurve,
  fetchPumpFees,
  min,
  simulate,
  sleep,
  devLockPda,
  epochPda,
  expectFail,
  inboxPda,
  loadKeypair,
  localConnection,
  makeProgram,
  minOutFloor,
  mustSend,
  parseEvents,
  platformPda,
  programDataPda,
  pumpBuyAccounts,
  send,
  sendV0WithLookupTable,
  tokenBalance,
  vaultPda,
  waitUntilChainTime,
  NO_TOKEN_QUOTE,
  SOL_SEED,
  asRemaining,
  impactCapCenti,
  capCreatorShare,
  V3_ARGS_OFF,
  v1Rules,
  type RewardLeaf,
} from "./helpers";

const conn = localConnection();
const admin = loadKeypair("bop-admin"); // program upgrade authority + platform admin
const program = makeProgram(conn, admin);
const m = program.methods as any;
const acc = program.account as any;

const launcher = Keypair.generate();
const trader = Keypair.generate();
const cranker = Keypair.generate();
const attacker = Keypair.generate();
const rewardsAuthority = Keypair.generate();
const guardian = Keypair.generate(); // independent veto key for rewards epochs
const tablePayer = Keypair.generate(); // pays for lookup tables so P&L checks stay clean
const creatorWallet = Keypair.generate();
const treasury = Keypair.generate().publicKey; // per-run stand-in, not a real treasury
const holders = [Keypair.generate(), Keypair.generate(), Keypair.generate()];

const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
const bn = (n: bigint | number) => new BN(n.toString());
const big = (b: any) => BigInt(b.toString());

const DEV_CLIFF = 8;
const DEV_VESTING = 150;
// The tests run against the `short-timelocks` build (scripts/test-vault.sh):
// these mirror programs/vault/src/constants.rs for that feature.
const MIN_CLAIM_WINDOW = 5; // MIN_CLAIM_WINDOW_SECS (production: 3 days)
const CLAIM_DELAY = 6; // REWARDS_CLAIM_DELAY_SECS (production: 24 h)
const AUTHORITY_TIMELOCK = 8; // REWARDS_AUTHORITY_TIMELOCK_SECS (production: 48 h)
const BUYBACK_INTERVAL = 10;

const updatePlatformIx = (a: any, signer: PublicKey) =>
  m
    .updatePlatform({ newAdmin: null, treasury: null, rewardsAuthority: null, platformFeeBps: null, minClaimWindowSecs: null, allowedQuoteKinds: null, ...a })
    .accountsPartial({ admin: signer, platform: platformPda() })
    .instruction();

/** Version 1's rules expressed in the version 2 shape (helpers.v1Rules). */
function rules(o: Partial<Record<string, any>> = {}) {
  return v1Rules({
    creatorWallet: creatorWallet.publicKey,
    buybackBps: 5000,
    holdersBps: 3000,
    creatorBps: 2000,
    buybackMaxSpend: bn(SOL(1)),
    buybackMinIntervalSecs: bn(10),
    buybackMaxSlippageBps: 500,
    lock: false,
    ...o,
  });
}
/** The one team member of a version 1 style vault is its creator wallet. */
const teamOf = (r: any) => asRemaining([r.creatorWallet]);
const SEED = bn(SOL_SEED);
const NO_COMMITMENT = Array(32).fill(0);

async function initVaultIx(mint: PublicKey, args: any, signer = launcher.publicKey): Promise<TransactionInstruction> {
  return m
    .initVault(args)
    .accountsPartial({
      launcher: signer,
      mint,
      platform: platformPda(),
      vault: vaultPda(mint),
      inbox: inboxPda(mint),
      bondingCurve: bondingCurvePdaOf(mint),
      milestones: null,
      quoteMint: WSOL,
      ...NO_TOKEN_QUOTE,
      systemProgram: SystemProgram.programId,
    })
    .remainingAccounts(teamOf(args.rules))
    .instruction();
}

function createV2Ix(mint: PublicKey, user: PublicKey, over: Record<string, any> = {}) {
  return PUMP_SDK.createV2Instruction({
    mint,
    name: "Vault Test Coin",
    symbol: "VTEST",
    uri: "https://example.invalid/vault-test.json",
    creator: inboxPda(mint),
    user,
    mayhemMode: false,
    ...over,
  });
}

/**
 * init_vault args; maxPlatformFeeBps defaults to the highest fee the tests set
 * (500). Version 3's three arguments are 0 here, which is what makes this
 * whole file the "a launch that asks for nothing new is the version 2 launch"
 * proof.
 */
const vaultArgs = (o: Partial<Record<string, any>> = {}) => ({
  rules: rules(),
  maxPlatformFeeBps: 500,
  quoteKind: 0,
  devBuyAmount: bn(0),
  devCliffSecs: bn(0),
  devVestingSecs: bn(0),
  milestones: [],
  milestoneConfirmSecs: bn(0),
  ...V3_ARGS_OFF,
  ...o,
});

const activateIx = (mint: PublicKey) =>
  m
    .activate(SEED, SEED)
    .accountsPartial({ vault: vaultPda(mint), inbox: inboxPda(mint), mint, bondingCurve: bondingCurvePdaOf(mint), quoteMint: WSOL, quoteBondingCurve: null, authority: null })
    .instruction();
const bondingCurvePdaOf = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), mint.toBuffer()], PUMP_PROGRAM_ID)[0];
const closeUnboundIx = (mint: PublicKey, authority: PublicKey) =>
  m
    .closeUnboundVault()
    .accountsPartial({
      authority,
      vault: vaultPda(mint),
      inbox: inboxPda(mint),
      mint,
      bondingCurve: bondingCurvePdaOf(mint),
      quoteMint: WSOL,
      quoteBondingCurve: null,
      milestones: null,
      inboxQuoteAccount: null,
      authorityQuoteAccount: null,
      quoteTokenProgram: null,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

/** The program's view of a curve buyback right now. */
async function planFor(mint: PublicKey) {
  const info = await conn.getAccountInfo(bondingCurvePdaOf(mint), "confirmed");
  return curveBuybackPlan(conn, cranker.publicKey, decodeCurve(info!.data), await fetchVault(mint));
}
const tokenAmountOf = (data: Buffer | undefined) => (data && data.length >= 72 ? data.readBigUInt64LE(64) : 0n);
const eventOf = (logs: string[] | undefined, name: string): any =>
  parseEvents(program, logs ?? []).find((e) => e.name.toLowerCase() === name.toLowerCase());

async function devBuyIx(mint: PublicKey, minOut: bigint, authority = launcher.publicKey) {
  return m
    .devBuy(bn(minOut), bn(0), SEED, SEED)
    .accountsPartial({
      ...(await pumpBuyAccounts(mint)),
      authority,
      devLockTokenAccount: devLockPda(mint),
      quoteBondingCurve: null,
      milestones: null,
    })
    .instruction();
}

async function buybackIx(mint: PublicKey, spend: bigint, minOut: bigint, over: Record<string, PublicKey> = {}) {
  return m
    .buybackAndBurn(bn(spend), bn(minOut))
    .accountsPartial({ ...(await pumpBuyAccounts(mint)), cranker: cranker.publicKey, ...over })
    .instruction();
}

async function collectIx(mint: PublicKey, over: Record<string, PublicKey> = {}) {
  return m
    .collect()
    .accountsPartial({ ...(await collectAccounts(mint, cranker.publicKey)), ...over })
    .instruction();
}

const syncIx = (mint: PublicKey) =>
  m.sync().accountsPartial({ vault: vaultPda(mint), inbox: inboxPda(mint), bondingCurve: bondingCurvePdaOf(mint), inboxQuoteAccount: null }).instruction();

async function traderBuyV3(mint: PublicKey, lamports: bigint) {
  await mustSend(
    conn,
    "trader buy_exact_quote_in_v3",
    [
      createAssociatedTokenAccountIdempotentInstruction(
        trader.publicKey,
        ata(mint, trader.publicKey),
        trader.publicKey,
        mint,
        TOKEN_2022_PROGRAM_ID,
      ),
      await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
        user: trader.publicKey,
        mint,
        spendableQuoteIn: bn(lamports),
        minTokensOut: new BN(1),
      }),
    ],
    [trader],
  );
}

async function traderBuyV2(mint: PublicKey, lamports: bigint) {
  const sdk = new OnlinePumpSdk(conn);
  const global = await sdk.fetchGlobal();
  const feeConfig = await sdk.fetchFeeConfig();
  const { bondingCurveAccountInfo, bondingCurve, associatedUserAccountInfo } = await sdk.fetchBuyState(
    mint,
    trader.publicKey,
    TOKEN_2022_PROGRAM_ID,
  );
  const supply = new BN((await conn.getTokenSupply(mint, "confirmed")).value.amount);
  const quoteAmount = bn(lamports);
  const amount = getBuyTokenAmountFromSolAmount({
    global,
    feeConfig,
    mintSupply: supply,
    bondingCurve,
    amount: quoteAmount,
    quoteMint: WSOL,
  });
  const ixs = await PUMP_SDK.buyV2Instructions({
    global,
    bondingCurveAccountInfo,
    bondingCurve,
    associatedUserAccountInfo,
    mint,
    user: trader.publicKey,
    amount,
    quoteAmount,
    slippage: 5,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
  });
  await mustSend(conn, "trader buy_v2", ixs, [trader]);
}

const fetchVault = (mint: PublicKey) => acc.vault.fetch(vaultPda(mint));

/** What `allocate` must book for `fresh` new lamports. */
function expectedSplit(fresh: bigint, v: any) {
  const platform = (fresh * BigInt(v.platformFeeBps)) / 10_000n;
  const rest = fresh - platform;
  const buyback = (rest * BigInt(v.splits[0].buybackBps)) / 10_000n;
  const holdersPart = (rest * BigInt(v.splits[0].holdersBps)) / 10_000n;
  const creator = (rest * BigInt(v.splits[0].creatorBps)) / 10_000n;
  return { platform, buyback, holders: holdersPart, creator, dust: fresh - platform - buyback - holdersPart - creator };
}

function accounted(v: any): bigint {
  return (
    big(v.buybackAmount) +
    big(v.rewardsAmount) +
    big(v.rewardsReservedAmount) +
    (v.teamOwed as any[]).reduce((a, x) => a + big(x), 0n) +
    big(v.platformAmount) +
    big(v.devBuyPendingAmount) +
    big(v.reserveAmount)
  );
}

/** The invariant every instruction must keep. */
async function assertSolvent(mint: PublicKey) {
  const v = await fetchVault(mint);
  const have = await bal(conn, inboxPda(mint));
  assert.ok(have >= INBOX_RESERVE + accounted(v), `inbox ${have} < reserve + accounted ${INBOX_RESERVE + accounted(v)}`);
}

// coins used across the tests
const mintA = Keypair.generate(); // main coin: unlocked at first, dev buy with lock
const mintB = Keypair.generate(); // locked at init, dev buy cancelled; the "other mint" in abuse cases
let devBuyTsA = 0;
let devLockedA = 0n;
let mintGKey: PublicKey | null = null; // the graduated coin, reused by the governance test

before(async () => {
  for (const k of [launcher, cranker, attacker, rewardsAuthority, guardian, tablePayer, creatorWallet, ...holders]) {
    await airdrop(conn, k.publicKey, 50);
  }
  await airdrop(conn, attacker.publicKey, 200);
  await airdrop(conn, trader.publicKey, 500);
  const info = await conn.getAccountInfo(PROGRAM_ID);
  assert.ok(info?.executable, `bop_vault is not deployed at ${PROGRAM_ID.toBase58()}: run scripts/test-vault.sh`);
});

test("initialize_platform: only the upgrade authority, fee capped", async () => {
  const args = {
    admin: admin.publicKey,
    guardian: guardian.publicKey,
    treasury,
    rewardsAuthority: rewardsAuthority.publicKey,
    platformFeeBps: 100,
    minClaimWindowSecs: bn(MIN_CLAIM_WINDOW),
  };
  const ix = (a: any, signer: PublicKey) =>
    m
      .initializePlatform(a)
      .accountsPartial({
        upgradeAuthority: signer,
        platform: platformPda(),
        program: PROGRAM_ID,
        programData: programDataPda(),
        systemProgram: SystemProgram.programId,
      })
      .instruction();

  await expectFail(conn, "init by stranger", [await ix({ ...args, admin: attacker.publicKey }, attacker.publicKey)], [attacker], /NotUpgradeAuthority/);
  await expectFail(conn, "fee above cap", [await ix({ ...args, platformFeeBps: 1001 }, admin.publicKey)], [admin], /PlatformFeeTooHigh/);
  await expectFail(conn, "guardian = admin", [await ix({ ...args, guardian: admin.publicKey }, admin.publicKey)], [admin], /InvalidAddress/);
  await expectFail(conn, "guardian = rewards authority", [await ix({ ...args, guardian: rewardsAuthority.publicKey }, admin.publicKey)], [admin], /InvalidAddress/);
  await expectFail(conn, "claim window below the hard floor", [await ix({ ...args, minClaimWindowSecs: bn(MIN_CLAIM_WINDOW - 1) }, admin.publicKey)], [admin], /ClaimWindowTooShort/);
  const r = await mustSend(conn, "initialize_platform", [await ix(args, admin.publicKey)], [admin]);
  assert.ok(r.logs!.some((l) => /TEST BUILD with short time locks/.test(l)), "the tests must run against the short-timelocks build");
  assert.ok(parseEvents(program, r.logs!).some((e) => e.name.toLowerCase() === "platforminitialized"));
  const p = await acc.platform.fetch(platformPda());
  assert.equal(p.platformFeeBps, 100);
  assert.equal(p.treasury.toBase58(), treasury.toBase58());
  assert.equal(p.guardian.toBase58(), guardian.publicKey.toBase58());
  assert.equal(p.pendingAdmin.toBase58(), PublicKey.default.toBase58());
  await expectFail(conn, "second init", [await ix(args, admin.publicKey)], [admin], /already in use/);
});

test("update_platform: admin only, fee stays within the cap, claim window has a hard floor", async () => {
  const ix = updatePlatformIx;
  await expectFail(conn, "update by stranger", [await ix({ treasury: attacker.publicKey }, attacker.publicKey)], [attacker], /NotPlatformAdmin/);
  await expectFail(conn, "fee above cap", [await ix({ platformFeeBps: 1001 }, admin.publicKey)], [admin], /PlatformFeeTooHigh/);
  await expectFail(conn, "claim window of 1 second", [await ix({ minClaimWindowSecs: bn(1) }, admin.publicKey)], [admin], /ClaimWindowTooShort/);
  await expectFail(conn, "claim window one below the hard floor", [await ix({ minClaimWindowSecs: bn(MIN_CLAIM_WINDOW - 1) }, admin.publicKey)], [admin], /ClaimWindowTooShort/);
  await mustSend(conn, "update_platform", [await ix({ platformFeeBps: 200 }, admin.publicKey)], [admin]);
  const p = await acc.platform.fetch(platformPda());
  assert.equal(p.platformFeeBps, 200);
  assert.equal(p.treasury.toBase58(), treasury.toBase58());
  assert.equal(p.admin.toBase58(), admin.publicKey.toBase58());
});

test("init_vault: split must sum to 10000, mint must sign, bad params rejected", async () => {
  const mint = mintA.publicKey;
  const base = vaultArgs({ maxPlatformFeeBps: 200, devBuyAmount: bn(SOL(0.5)), devCliffSecs: bn(DEV_CLIFF), devVestingSecs: bn(DEV_VESTING) });
  // creator-chosen buyback limits must leave the bucket spendable
  await expectFail(conn, "per-call max of 1 lamport", [await initVaultIx(mint, { ...base, rules: rules({ buybackMaxSpend: bn(1) }) })], [launcher, mintA], /InvalidBuybackParams/);
  await expectFail(conn, "per-call max just below the floor", [await initVaultIx(mint, { ...base, rules: rules({ buybackMaxSpend: bn(SOL(0.01) - 1n) }) })], [launcher, mintA], /InvalidBuybackParams/);
  await expectFail(conn, "interval of 30 days", [await initVaultIx(mint, { ...base, rules: rules({ buybackMinIntervalSecs: bn(30 * 86400) }) })], [launcher, mintA], /InvalidBuybackParams/);
  await expectFail(conn, "interval one second above a day", [await initVaultIx(mint, { ...base, rules: rules({ buybackMinIntervalSecs: bn(86401) }) })], [launcher, mintA], /InvalidBuybackParams/);
  await expectFail(conn, "slippage 0", [await initVaultIx(mint, { ...base, rules: rules({ buybackMaxSlippageBps: 0 }) })], [launcher, mintA], /InvalidBuybackParams/);
  await expectFail(conn, "slippage below the floor", [await initVaultIx(mint, { ...base, rules: rules({ buybackMaxSlippageBps: 49 }) })], [launcher, mintA], /InvalidBuybackParams/);
  // the launcher saw 200 bps; a fee that is higher when the transaction lands must not be locked in
  await expectFail(conn, "platform fee above what the launcher accepted", [await initVaultIx(mint, { ...base, maxPlatformFeeBps: 199 })], [launcher, mintA], /PlatformFeeAboveExpected/);
  await expectFail(
    conn,
    "admin raises the fee in front of init_vault",
    [await updatePlatformIx({ platformFeeBps: 1000 }, admin.publicKey), await initVaultIx(mint, base)],
    [admin, launcher, mintA],
    /PlatformFeeAboveExpected/,
  );
  assert.equal((await acc.platform.fetch(platformPda())).platformFeeBps, 200, "the failed transaction changed nothing");
  await expectFail(
    conn,
    "bps sum 9999",
    [await initVaultIx(mint, { ...base, rules: rules({ creatorBps: 1999 }) })],
    [launcher, mintA],
    /InvalidSplit/,
  );
  await expectFail(
    conn,
    "bps sum 10001",
    [await initVaultIx(mint, { ...base, rules: rules({ buybackBps: 5001 }) })],
    [launcher, mintA],
    /InvalidSplit/,
  );
  await expectFail(
    conn,
    "slippage above cap",
    [await initVaultIx(mint, { ...base, rules: rules({ buybackMaxSlippageBps: 1001 }) })],
    [launcher, mintA],
    /InvalidBuybackParams/,
  );
  await expectFail(
    conn,
    "interval below floor",
    [await initVaultIx(mint, { ...base, rules: rules({ buybackMinIntervalSecs: bn(1) }) })],
    [launcher, mintA],
    /InvalidBuybackParams/,
  );
  await expectFail(
    conn,
    "negative cliff",
    [await initVaultIx(mint, { ...base, devCliffSecs: bn(-1) })],
    [launcher, mintA],
    /InvalidDevLockParams/,
  );
  // somebody who does not hold the mint key cannot create the vault for it
  const squat = await initVaultIx(mint, { ...base, rules: rules({ creatorWallet: attacker.publicKey }) }, attacker.publicKey);
  squat.keys = squat.keys.map((k) => (k.pubkey.equals(mint) ? { ...k, isSigner: false } : k));
  await expectFail(conn, "vault squatting without the mint signature", [squat], [attacker], /AccountNotSigner|Signature verification|signer/i);
});

test("launch coin A: init_vault + pump create_v2 (creator = inbox PDA), then the locked dev buy", async () => {
  const mint = mintA.publicKey;
  const inbox = inboxPda(mint);
  const launcherBefore = await bal(conn, launcher.publicKey);
  const args = vaultArgs({ maxPlatformFeeBps: 200, devBuyAmount: bn(SOL(0.5)), devCliffSecs: bn(DEV_CLIFF), devVestingSecs: bn(DEV_VESTING) });
  const r = await mustSend(
    conn,
    "init_vault + create_v2",
    [await initVaultIx(mint, args), await createV2Ix(mint, launcher.publicKey)],
    [launcher, mintA],
  );
  assert.ok(parseEvents(program, r.logs!).some((e) => e.name.toLowerCase() === "vaultinitialized"));
  let v = await fetchVault(mint);
  assert.equal(v.platformFeeBps, 200, "platform fee snapshot");
  assert.equal(v.authority.toBase58(), launcher.publicKey.toBase58());
  assert.equal(v.locked, false);
  assert.equal(big(v.devBuyPendingAmount), SOL(0.5));
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + SOL(0.5), "inbox = rent reserve + dev-buy deposit");
  const inboxInfo = await conn.getAccountInfo(inbox);
  assert.equal(inboxInfo!.owner.toBase58(), SystemProgram.programId.toBase58());
  assert.equal(inboxInfo!.data.length, 0);
  const bc = PUMP_SDK.decodeBondingCurve((await conn.getAccountInfo((await pumpBuyAccounts(mint)).bondingCurve))!);
  assert.equal(bc.creator.toBase58(), inbox.toBase58(), "pump creator is the inbox PDA");
  console.log(`      curve quote_mint field: ${(await curveReserves(conn, (await pumpBuyAccounts(mint)).bondingCurve)).quoteMint}`);

  // nothing is booked or paid before the vault has been bound to the coin
  assert.equal(v.active, false);
  await expectFail(conn, "sync before activation", [await syncIx(mint)], [cranker], /VaultNotActive/);
  await expectFail(
    conn,
    "pay_creator before activation",
    [await m.payTeamMember(0, false).accountsPartial({ vault: vaultPda(mint), inbox, memberWallet: creatorWallet.publicKey, systemProgram: SystemProgram.programId, payer: null, inboxQuoteAccount: null, quoteMint: null, memberTokenAccount: null, quoteTokenProgram: null, associatedTokenProgram: null }).instruction()],
    [cranker],
    /VaultNotActive/,
  );
  // a vault whose coin passes the check cannot be closed by its authority
  await expectFail(conn, "close a bindable vault", [await closeUnboundIx(mint, launcher.publicKey)], [launcher], /VaultBindable/);
  const act = await mustSend(conn, "activate (permissionless)", [await activateIx(mint)], [cranker]);
  assert.ok(eventOf(act.logs, "vaultactivated"), "VaultActivated event");
  v = await fetchVault(mint);
  assert.equal(v.active, true);
  await expectFail(conn, "activate twice", [await activateIx(mint)], [cranker], /VaultAlreadyActive/);
  await expectFail(conn, "close an active vault", [await closeUnboundIx(mint, launcher.publicKey)], [launcher], /VaultAlreadyActive/);

  // the deposit is not fee income: syncing right now must book nothing
  await mustSend(conn, "sync", [await syncIx(mint)], [cranker]);
  v = await fetchVault(mint);
  assert.equal(big(v.totalCollected), 0n);

  await expectFail(conn, "dev_buy by stranger", [await devBuyIx(mint, 1n, attacker.publicKey)], [attacker], /NotVaultAuthority/);
  const d = await mustSend(conn, "dev_buy", [await devBuyIx(mint, 1n)], [launcher], 800_000);
  console.log(`      dev_buy compute units: ${d.cu}`);
  const ev = parseEvents(program, d.logs!).find((e) => e.name.toLowerCase() === "devbuyexecuted");
  assert.ok(ev, "DevBuyExecuted event");
  v = await fetchVault(mint);
  devLockedA = big(v.devLockedTokens);
  devBuyTsA = Number(v.devLockStartTs.toString());
  assert.ok(devLockedA > 0n);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), devLockedA, "tokens sit in the lock account");
  assert.equal(await tokenBalance(conn, ata(mint, inbox)), 0n);
  assert.equal(big(v.devBuyPendingAmount), 0n);
  assert.equal(v.devBuyDone, true);
  assert.equal(await bal(conn, inbox), INBOX_RESERVE, "inbox back to exactly its reserve: deposit settled, buckets untouched");
  assert.equal(accounted(v), 0n);
  // launcher paid: fees, rents and exactly the buy; the volume-accumulator rent came from the launcher, not from fees
  assert.ok(launcherBefore - (await bal(conn, launcher.publicKey)) >= SOL(0.5));

  await expectFail(conn, "second dev_buy", [await devBuyIx(mint, 1n)], [launcher], /already in use|DevBuyAlreadyDone/);
  await expectFail(
    conn,
    "release before cliff",
    [createAtaIx(cranker.publicKey, mint, creatorWallet.publicKey), await releaseIx(mint, ata(mint, creatorWallet.publicKey))],
    [cranker],
    /NothingVested/,
  );
});

async function releaseIx(mint: PublicKey, dest: PublicKey) {
  return m
    .releaseDevTokens()
    .accountsPartial({
      vault: vaultPda(mint),
      inbox: inboxPda(mint),
      mint,
      devLockTokenAccount: devLockPda(mint),
      creatorTokenAccount: dest,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    })
    .instruction();
}
const createAtaIx = (payer: PublicKey, mint: PublicKey, owner: PublicKey) =>
  createAssociatedTokenAccountIdempotentInstruction(payer, ata(mint, owner), owner, mint, TOKEN_2022_PROGRAM_ID);

test("launch coin B: rules locked at init, dev buy cancelled and refunded", async () => {
  const mint = mintB.publicKey;
  const args = vaultArgs({ maxPlatformFeeBps: 200, rules: rules({ lock: true }), devBuyAmount: bn(SOL(0.1)) });
  await mustSend(conn, "init_vault + create_v2 (B)", [await initVaultIx(mint, args), await createV2Ix(mint, launcher.publicKey)], [launcher, mintB]);
  const v = await fetchVault(mint);
  assert.equal(v.locked, true);

  const updateIx = (signer: PublicKey, r: any) => m.updateRules(r).accountsPartial({ authority: signer, vault: vaultPda(mint) }).remainingAccounts(teamOf(r)).instruction();
  await expectFail(conn, "update_rules on a vault locked at init", [await updateIx(launcher.publicKey, rules({ creatorBps: 2000 }))], [launcher], /RulesLocked/);

  const cancelIx = (signer: PublicKey) =>
    m.cancelDevBuy().accountsPartial({ authority: signer, vault: vaultPda(mint), inbox: inboxPda(mint), systemProgram: SystemProgram.programId, inboxQuoteAccount: null, authorityQuoteAccount: null, quoteMint: null, quoteTokenProgram: null }).instruction();
  await expectFail(conn, "cancel by stranger", [await cancelIx(attacker.publicKey)], [attacker], /NotVaultAuthority/);
  const before = await bal(conn, launcher.publicKey);
  await mustSend(conn, "cancel_dev_buy", [await cancelIx(launcher.publicKey)], [launcher]);
  const after = await bal(conn, launcher.publicKey);
  assert.ok(after - before > SOL(0.1) - 20_000n, "deposit refunded (minus the tx fee)");
  assert.equal(await bal(conn, inboxPda(mint)), INBOX_RESERVE);
  await expectFail(conn, "cancel twice", [await cancelIx(launcher.publicKey)], [launcher], /DevBuyAlreadyDone/);
  await expectFail(conn, "dev_buy after cancel", [await devBuyIx(mint, 1n)], [launcher], /DevBuyAlreadyDone/);
});

test("collect: pump sweep + collect via CPI, split by bps, dust carried over", async () => {
  const mint = mintA.publicKey;
  const inbox = inboxPda(mint);
  // raise the platform fee: the existing vault must keep its 200 bps snapshot
  await mustSend(
    conn,
    "raise platform fee to 500",
    [await updatePlatformIx({ platformFeeBps: 500 }, admin.publicKey)],
    [admin],
  );
  await traderBuyV3(mint, SOL(2)); // creator fee stays on the curve until swept
  await traderBuyV2(mint, SOL(1)); // creator fee goes to pump's creator vault
  const before = await bal(conn, inbox);
  const r = await mustSend(conn, "collect", [await collectIx(mint)], [cranker]);
  console.log(`      collect compute units: ${r.cu}`);
  const fresh = (await bal(conn, inbox)) - before;
  assert.ok(fresh > 0n, "creator fees arrived on the inbox");
  const v = await fetchVault(mint);
  assert.equal(v.platformFeeBps, 200, "snapshot unaffected by the platform raising its fee");
  const exp = expectedSplit(fresh, v);
  assert.equal(big(v.platformAmount), exp.platform);
  assert.equal(big(v.buybackAmount), exp.buyback);
  assert.equal(big(v.rewardsAmount), exp.holders);
  assert.equal(big(v.teamOwed[0]), exp.creator);
  assert.equal(big(v.totalCollected), fresh - exp.dust);
  const ev: any = parseEvents(program, r.logs!).find((e) => e.name.toLowerCase() === "feescollected");
  assert.ok(ev, "FeesCollected event");
  assert.equal(big(ev.data.dust), exp.dust);
  assert.equal(ev.data.viaPumpCpi, true);
  assert.equal(ev.data.viaAmmCpi, false);
  assert.equal(ev.data.curveComplete, false);
  console.log(`      collected ${fresh} lamports -> platform ${exp.platform}, buyback ${exp.buyback}, holders ${exp.holders}, creator ${exp.creator}, dust ${exp.dust}`);
  await assertSolvent(mint);

  // nothing new: a second collect books nothing (only the carried dust is re-examined)
  await mustSend(conn, "collect again", [await collectIx(mint)], [cranker]);
  const v2 = await fetchVault(mint);
  const again = expectedSplit(exp.dust, v2);
  assert.equal(big(v2.totalCollected), fresh - exp.dust + (exp.dust - again.dust));
});

test("sync: lamports sent straight to the inbox are booked by balance, with dust", async () => {
  const mint = mintA.publicKey;
  const inbox = inboxPda(mint);
  const v0 = await fetchVault(mint);
  const unbooked0 = (await bal(conn, inbox)) - INBOX_RESERVE - accounted(v0);
  const gift = SOL(2) + 3n;
  await mustSend(conn, "donate + sync", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inbox, lamports: gift }), await syncIx(mint)], [trader]);
  const v1 = await fetchVault(mint);
  const exp = expectedSplit(unbooked0 + gift, v0);
  assert.equal(big(v1.platformAmount) - big(v0.platformAmount), exp.platform);
  assert.equal(big(v1.buybackAmount) - big(v0.buybackAmount), exp.buyback);
  assert.equal(big(v1.rewardsAmount) - big(v0.rewardsAmount), exp.holders);
  assert.equal(big(v1.teamOwed[0]) - big(v0.teamOwed[0]), exp.creator);
  assert.equal((await bal(conn, inbox)) - INBOX_RESERVE - accounted(v1), exp.dust, "only rounding dust is left unbooked");
  assert.ok(exp.dust < 4n);
  await assertSolvent(mint);
});

test("abuse: accounts of another mint are rejected", async () => {
  const a = mintA.publicKey;
  const b = mintB.publicKey;
  await expectFail(conn, "collect: vault A with inbox B", [await collectIx(a, { inbox: inboxPda(b) })], [cranker], /ConstraintSeeds/);
  await expectFail(conn, "collect: vault A with mint B", [await collectIx(a, { mint: b })], [cranker], /WrongMint/);
  await expectFail(
    conn,
    "collect: vault A with curve B",
    [await collectIx(a, { bondingCurve: (await collectAccounts(b, cranker.publicKey)).bondingCurve })],
    [cranker],
    /ConstraintSeeds/,
  );
  await expectFail(conn, "sync: vault A with inbox B", [await m.sync().accountsPartial({ vault: vaultPda(a), inbox: inboxPda(b), bondingCurve: bondingCurvePdaOf(a), inboxQuoteAccount: null }).instruction()], [cranker], /ConstraintSeeds/);
  const floor = (await planFor(a)).floor(SOL(0.01));
  await expectFail(
    conn,
    "buyback: vault A with mint B",
    [await buybackIx(a, SOL(0.01), floor, { mint: b, inboxTokenAccount: ata(b, inboxPda(a)) })],
    [cranker],
    /WrongMint/,
  );
  await expectFail(
    conn,
    "buyback: vault A with curve B",
    [await buybackIx(a, SOL(0.01), floor, { bondingCurve: (await pumpBuyAccounts(b)).bondingCurve })],
    [cranker],
    /ConstraintSeeds/,
  );
  await expectFail(
    conn,
    "buyback: a fake pump program",
    [await buybackIx(a, SOL(0.01), floor, { pumpProgram: TOKEN_PROGRAM_ID })],
    [cranker],
    /ConstraintAddress/,
  );
  await expectFail(
    conn,
    "pay_creator: vault A paying out of inbox B",
    [await m.payTeamMember(0, false).accountsPartial({ vault: vaultPda(a), inbox: inboxPda(b), memberWallet: creatorWallet.publicKey, systemProgram: SystemProgram.programId, payer: null, inboxQuoteAccount: null, quoteMint: null, memberTokenAccount: null, quoteTokenProgram: null, associatedTokenProgram: null }).instruction()],
    [cranker],
    /ConstraintSeeds/,
  );
});

test("update_rules: authority only, valid split only; locking is final", async () => {
  const mint = mintA.publicKey;
  const ix = (signer: PublicKey, r: any) => m.updateRules(r).accountsPartial({ authority: signer, vault: vaultPda(mint) }).remainingAccounts(teamOf(r)).instruction();
  await expectFail(conn, "update by stranger", [await ix(attacker.publicKey, rules({ creatorWallet: attacker.publicKey }))], [attacker], /NotVaultAuthority/);
  await expectFail(conn, "bad split", [await ix(launcher.publicKey, rules({ holdersBps: 2999 }))], [launcher], /InvalidSplit/);
  const r = await mustSend(conn, "update_rules", [await ix(launcher.publicKey, rules({ buybackBps: 4000, holdersBps: 4000, creatorBps: 2000 }))], [launcher]);
  assert.ok(parseEvents(program, r.logs!).some((e) => e.name.toLowerCase() === "rulesupdated"));
  let v = await fetchVault(mint);
  assert.equal(v.splits[0].buybackBps, 4000);
  assert.equal(v.splits[0].holdersBps, 4000);
  assert.equal(v.locked, false);
  assert.equal(v.platformFeeBps, 200, "update_rules cannot touch the platform fee snapshot");
  // Locked with a slippage tolerance (50 bps) far BELOW pump's trade fee: the
  // buyback tests below prove the bucket stays spendable.
  await mustSend(conn, "update_rules + lock", [await ix(launcher.publicKey, rules({ lock: true, buybackMaxSlippageBps: 50 }))], [launcher]);
  v = await fetchVault(mint);
  assert.equal(v.locked, true);
  assert.equal(v.splits[0].buybackBps, 5000);
  assert.equal(v.buybackMaxSlippageBps, 50);
  await expectFail(conn, "change after lock", [await ix(launcher.publicKey, rules({ creatorWallet: attacker.publicKey }))], [launcher], /RulesLocked/);
  await expectFail(conn, "unlock after lock", [await ix(launcher.publicKey, rules({ lock: false }))], [launcher], /RulesLocked/);
});

test("pay_creator / pay_platform: only to the stored wallet and the treasury", async () => {
  const mint = mintA.publicKey;
  const base = { vault: vaultPda(mint), inbox: inboxPda(mint), systemProgram: SystemProgram.programId };
  const payCreator = (to: PublicKey) => m.payTeamMember(0, false).accountsPartial({ ...base, memberWallet: to, payer: null, inboxQuoteAccount: null, quoteMint: null, memberTokenAccount: null, quoteTokenProgram: null, associatedTokenProgram: null }).instruction();
  const payPlatform = (to: PublicKey) => m.payPlatform().accountsPartial({ ...base, platform: platformPda(), treasury: to, inboxQuoteAccount: null, quoteMint: null, treasuryTokenAccount: null, quoteTokenProgram: null }).instruction();
  const v0 = await fetchVault(mint);
  assert.ok(big(v0.teamOwed[0]) > 0n && big(v0.platformAmount) > 0n);

  await expectFail(conn, "pay_creator to attacker", [await payCreator(attacker.publicKey)], [attacker], /WrongRecipient/);
  await expectFail(conn, "pay_platform to attacker", [await payPlatform(attacker.publicKey)], [attacker], /WrongRecipient/);
  await expectFail(conn, "pay_platform to the creator", [await payPlatform(creatorWallet.publicKey)], [attacker], /WrongRecipient/);

  const c0 = await bal(conn, creatorWallet.publicKey);
  const r1 = await mustSend(conn, "pay_creator", [await payCreator(creatorWallet.publicKey)], [cranker]);
  assert.equal((await bal(conn, creatorWallet.publicKey)) - c0, big(v0.teamOwed[0]));
  assert.ok(parseEvents(program, r1.logs!).some((e) => e.name.toLowerCase() === "teammemberpaid"));

  const t0 = await bal(conn, treasury);
  const r2 = await mustSend(conn, "pay_platform", [await payPlatform(treasury)], [cranker]);
  assert.equal((await bal(conn, treasury)) - t0, big(v0.platformAmount));
  assert.ok(parseEvents(program, r2.logs!).some((e) => e.name.toLowerCase() === "platformpaid"));

  const v1 = await fetchVault(mint);
  assert.equal(big(v1.teamOwed[0]), 0n);
  assert.equal(big(v1.platformAmount), 0n);
  assert.equal(big(v1.totalTeamPaid), big(v0.teamOwed[0]));
  assert.equal(big(v1.buybackAmount), big(v0.buybackAmount), "other buckets untouched");
  assert.equal(big(v1.rewardsAmount), big(v0.rewardsAmount));
  await expectFail(conn, "pay_creator with empty bucket", [await payCreator(creatorWallet.publicKey)], [cranker], /NothingToPay/);
  await assertSolvent(mint);
});

test("dev lock: nothing before the cliff, linear after it, only to the creator wallet", async () => {
  const mint = mintA.publicKey;
  await mustSend(conn, "create ATAs", [createAtaIx(cranker.publicKey, mint, creatorWallet.publicKey), createAtaIx(cranker.publicKey, mint, attacker.publicKey)], [cranker]);
  await waitUntilChainTime(conn, devBuyTsA + DEV_CLIFF + 4);
  await expectFail(conn, "release to attacker's token account", [await releaseIx(mint, ata(mint, attacker.publicKey))], [attacker], /WrongRecipient/);
  const r = await mustSend(conn, "release_dev_tokens (partial)", [await releaseIx(mint, ata(mint, creatorWallet.publicKey))], [cranker]);
  const ev: any = parseEvents(program, r.logs!).find((e) => e.name.toLowerCase() === "devtokensreleased");
  assert.ok(ev);
  const got = await tokenBalance(conn, ata(mint, creatorWallet.publicKey));
  const t = (await conn.getBlockTime(r.slot!))!;
  console.log(`      released ${got} of ${devLockedA} dev tokens ${t - devBuyTsA}s after the buy (cliff ${DEV_CLIFF}s, vesting ${DEV_VESTING}s)`);
  assert.ok(got > 0n && got < devLockedA, "partial release");
  // linear: within one second of slack either side of the block time we observed
  const at = (secs: number) => (devLockedA * BigInt(Math.max(0, Math.min(DEV_VESTING, secs)))) / BigInt(DEV_VESTING);
  const elapsed = t - devBuyTsA - DEV_CLIFF;
  assert.ok(got >= at(elapsed - 1) && got <= at(elapsed + 1), `released ${got} is off the linear schedule at ${elapsed}s`);
  const v = await fetchVault(mint);
  assert.equal(big(v.devReleasedTokens), got);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), devLockedA - got);
});

test("buyback_and_burn: limits hold against a hostile cranker (dust included), then buys and burns", async () => {
  const mint = mintA.publicKey;
  const inbox = inboxPda(mint);
  const pa = await pumpBuyAccounts(mint);
  const v0 = await fetchVault(mint);
  const bucket = big(v0.buybackAmount);
  assert.ok(bucket > SOL(0.9) && bucket < SOL(1), `test setup: bucket ${bucket}`);
  assert.equal(v0.buybackMaxSlippageBps, 50, "vault A is locked with a slippage tolerance below pump's fee");
  const res = await curveReserves(conn, pa.bondingCurve);
  const plan = await planFor(mint);
  console.log(
    `      pump fee at this market cap: lp ${plan.fees.lp} + protocol ${plan.fees.protocol} + creator ${plan.fees.creator} bps -> impact cap ${plan.capBps} bps = ${plan.impactCap} lamports per call (virtual quote reserves ${res.virtualQuote})`,
  );
  assert.ok(plan.fees.total > 50n, "pump's trade fee is above the vault's slippage tolerance: the old fee-free floor would have been unreachable");
  assert.ok(plan.capBps > 0n && plan.capBps * 2n <= plan.fees.nonLp, "impact cap is at most half of pump's non-LP fee");
  assert.equal(plan.allowed, plan.impactCap, "test setup: the impact cap is the binding limit");
  const spend = plan.allowed;
  const floor = plan.floor(spend);
  const feeFreeQuote = plan.feeFreeQuote(spend);

  await expectFail(conn, "100% slippage (min_tokens_out = 1)", [await buybackIx(mint, spend, 1n)], [cranker], /SlippageTooLoose/);
  await expectFail(conn, "min_tokens_out = 0", [await buybackIx(mint, spend, 0n)], [cranker], /SlippageTooLoose/);
  await expectFail(conn, "one token below the floor", [await buybackIx(mint, spend, floor - 1n)], [cranker], /SlippageTooLoose/);
  await expectFail(conn, "zero spend", [await buybackIx(mint, 0n, 1n)], [cranker], /ZeroSpend/);
  await expectFail(conn, "spend above the per-call max", [await buybackIx(mint, SOL(1) + 1n, 1n)], [cranker], /SpendAboveMax/);
  await expectFail(conn, "spend above the bucket", [await buybackIx(mint, bucket + 1n, 1n)], [cranker], /SpendAboveBucket/);
  assert.ok(SOL(0.5) > plan.impactCap);
  await expectFail(conn, "spend above the impact cap", [await buybackIx(mint, SOL(0.5), plan.floor(SOL(0.5)))], [cranker], /SpendAboveImpactCap/);
  await expectFail(conn, "one lamport above the impact cap", [await buybackIx(mint, plan.impactCap + 1n, plan.floor(plan.impactCap + 1n))], [cranker], /SpendAboveImpactCap/);
  // min_tokens_out is really forwarded to pump: asking for the fee-free quote cannot be met
  await expectFail(conn, "unreachable min_tokens_out", [await buybackIx(mint, spend, feeFreeQuote)], [cranker], /Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P failed/);
  await expectFail(conn, "a fake fee program", [await buybackIx(mint, spend, floor, { pumpFeeProgram: TOKEN_PROGRAM_ID })], [cranker], /ConstraintAddress/);
  await expectFail(conn, "PumpSwap's fee config instead of pump's", [await buybackIx(mint, spend, floor, { pumpFeeConfig: PublicKey.findProgramAddressSync([Buffer.from("fee_config"), PUMP_AMM_PROGRAM_ID.toBuffer()], PUMP_FEE_PROGRAM_ID)[0] })], [cranker], /Program pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ failed/);

  // REGRESSION (dust griefing): a dust buyback must not be able to consume the interval
  const lastBefore = big((await fetchVault(mint)).lastBuybackTs);
  await expectFail(conn, "dust buyback (5000 lamports)", [await buybackIx(mint, 5_000n, plan.floor(5_000n) || 1n)], [cranker], /SpendBelowMinimum/);
  await expectFail(conn, "dust buyback (0.001 SOL)", [await buybackIx(mint, MIN_BUYBACK_SPEND, plan.floor(MIN_BUYBACK_SPEND))], [cranker], /SpendBelowMinimum/);
  await expectFail(conn, "one lamport below the minimum fill", [await buybackIx(mint, plan.minSpend - 1n, plan.floor(plan.minSpend - 1n))], [cranker], /SpendBelowMinimum/);
  assert.equal(big((await fetchVault(mint)).lastBuybackTs), lastBefore, "rejected dust did not touch last_buyback_ts");

  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const inbox0 = await bal(conn, inbox);
  const cr0 = await bal(conn, cranker.publicKey);
  const r = await mustSend(conn, "buyback_and_burn", [await buybackIx(mint, spend, floor)], [cranker], 800_000);
  console.log(`      buyback_and_burn compute units: ${r.cu}`);
  const ev: any = eventOf(r.logs, "buybackburned");
  assert.ok(ev, "BuybackBurned event");
  const burned = big(ev.data.tokensBurned);
  const spent = inbox0 - (await bal(conn, inbox));
  const supply1 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  assert.ok(burned >= floor, "received at least min_tokens_out");
  assert.ok(burned < feeFreeQuote, "pump took its fee");
  assert.equal(supply0 - supply1, burned, "mint supply fell by exactly what was bought");
  assert.equal(await tokenBalance(conn, ata(mint, inbox)), 0n, "nothing kept");
  assert.equal(spent, spend, "inbox paid exactly the spend");
  assert.equal(big(ev.data.rentPaidByCranker), 0n, "no rent: the inbox's pump volume accumulator already existed");
  assert.equal(cr0 - (await bal(conn, cranker.publicKey)), 5_000n, "the cranker got its whole cushion back and paid only the transaction fee");
  const v1 = await fetchVault(mint);
  assert.equal(bucket - big(v1.buybackAmount), spent, "bucket debited by what left the inbox");
  assert.equal(big(v1.totalTokensBurned), burned);
  assert.equal(big(v1.rewardsAmount), big(v0.rewardsAmount), "other buckets untouched");
  console.log(
    `      slippage 50 bps < pump fee ${plan.fees.total} bps: spent ${spent} lamports, burned ${burned} tokens (fee-aware floor ${floor}, fee-free quote ${feeFreeQuote}, old floor would have been ${(feeFreeQuote * 9950n) / 10_000n})`,
  );
  assert.ok(burned < (feeFreeQuote * 9950n) / 10_000n, "the old fee-free floor at 50 bps was indeed unreachable for this vault");
  await assertSolvent(mint);

  const plan2 = await planFor(mint);
  await expectFail(conn, "buyback again before the interval", [await buybackIx(mint, plan2.allowed, plan2.floor(plan2.allowed))], [cranker], /BuybackTooSoon/);
  await waitUntilChainTime(conn, Number(v1.lastBuybackTs.toString()) + BUYBACK_INTERVAL);
  // a spend at the minimum fill (90% of what is allowed) is accepted
  const spend2 = plan2.minSpend;
  await mustSend(conn, "buyback after the interval", [await buybackIx(mint, spend2, plan2.floor(spend2))], [cranker], 800_000);
  const v2 = await fetchVault(mint);
  assert.equal(big(v1.buybackAmount) - big(v2.buybackAmount), spend2);
  await assertSolvent(mint);
});

/** Attacker's token account and pump volume accumulator exist before the P&L is measured. */
async function attackerSetupCurve(mint: PublicKey) {
  await mustSend(
    conn,
    "attacker setup (token account + volume accumulator)",
    [
      createAtaIx(attacker.publicKey, mint, attacker.publicKey),
      await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: attacker.publicKey, mint, spendableQuoteIn: bn(SOL(0.01)), minTokensOut: new BN(1) }),
    ],
    [attacker],
  );
}

/**
 * One transaction: attacker buys `size` on the curve, cranks the vault's
 * buyback at the manipulated price with the lowest min_tokens_out the program
 * accepts, and sells everything it bought. Returns the attacker's lamport P&L.
 */
async function sandwichCurve(mint: PublicKey, size: bigint) {
  const curveKey = bondingCurvePdaOf(mint);
  const attackerAta = ata(mint, attacker.publicKey);
  const buyIx = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: attacker.publicKey, mint, spendableQuoteIn: bn(size), minTokensOut: new BN(1) });
  const held = await tokenBalance(conn, attackerAta);
  const sim = await simulate(conn, [buyIx], attacker.publicKey, [curveKey, attackerAta]);
  assert.equal(sim.err, null, `simulated attacker buy failed: ${sim.logs.slice(-5).join("\n")}`);
  const got = tokenAmountOf(sim.accounts[1]?.data) - held;
  assert.ok(got > 0n);
  // what the program will compute once the attacker's buy has moved the curve
  const plan = await curveBuybackPlan(conn, attacker.publicKey, decodeCurve(sim.accounts[0]!.data), await fetchVault(mint));
  const spend = plan.allowed;
  const crank = await m
    .buybackAndBurn(bn(spend), bn(plan.floor(spend)))
    .accountsPartial({ ...(await pumpBuyAccounts(mint)), cranker: attacker.publicKey })
    .instruction();
  const sellIx = await PUMP_SDK.getSellV3InstructionRaw({ user: attacker.publicKey, mint, amount: bn(got), quoteAmount: new BN(1) });
  // control: the same round trip without the vault's buy in the middle
  const control = await simulate(conn, [buyIx, sellIx], attacker.publicKey, [attacker.publicKey]);
  assert.equal(control.err, null, `control round trip failed: ${control.logs.slice(-5).join("\n")}`);
  const before = await bal(conn, attacker.publicKey);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const r = await sendV0WithLookupTable(conn, [buyIx, crank, sellIx], attacker, [attacker], 1_400_000, tablePayer);
  assert.ok(r.ok, `sandwich transaction failed: ${r.error}\n${(r.logs ?? []).slice(-25).join("\n")}`);
  const pnl = (await bal(conn, attacker.publicKey)) - before;
  const controlPnl = control.accounts[0]!.lamports - before;
  const ev: any = eventOf(r.logs, "buybackburned");
  assert.ok(ev, "the vault's buyback ran inside the sandwich");
  assert.equal(big(ev.data.quoteSpent), spend);
  assert.equal(supply0 - BigInt((await conn.getTokenSupply(mint)).value.amount), big(ev.data.tokensBurned));
  return { pnl, controlPnl, spend, burned: big(ev.data.tokensBurned), plan };
}

test("ADVERSARIAL: buy -> buyback crank -> sell in one transaction loses money on the bonding curve", async () => {
  const mint = mintA.publicKey;
  // refill the bucket so the impact cap stays the binding limit
  await mustSend(conn, "donate + sync", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inboxPda(mint), lamports: Number(SOL(3)) }), await syncIx(mint)], [trader]);
  await attackerSetupCurve(mint);
  for (const size of [SOL(1), SOL(10), SOL(40)]) {
    await waitUntilChainTime(conn, Number((await fetchVault(mint)).lastBuybackTs.toString()) + BUYBACK_INTERVAL);
    const s = await sandwichCurve(mint, size);
    console.log(
      `      curve sandwich, attacker size ${Number(size) / 1e9} SOL: vault spent ${s.spend} (cap ${s.plan.capBps} bps, pump fee ${s.plan.fees.total} bps), attacker P&L ${s.pnl} lamports (same round trip without the crank: ${s.controlPnl}; gained from the crank: ${s.pnl - s.controlPnl})`,
    );
    assert.ok(s.pnl < -5_000n, `attacker must lose more than the transaction fee, got ${s.pnl}`);
    await assertSolvent(mint);
  }
});

test("raise_buyback_slippage: the one knob left on a locked vault, and it only goes up", async () => {
  const mint = mintA.publicKey;
  const ix = (signer: PublicKey, bps: number) => m.raiseBuybackSlippage(bps).accountsPartial({ authority: signer, vault: vaultPda(mint) }).instruction();
  const v0 = await fetchVault(mint);
  assert.equal(v0.locked, true);
  assert.equal(v0.buybackMaxSlippageBps, 50);
  await expectFail(conn, "raise by a stranger", [await ix(attacker.publicKey, 100)], [attacker], /NotVaultAuthority/);
  await expectFail(conn, "lower", [await ix(launcher.publicKey, 49)], [launcher], /SlippageNotRaised/);
  await expectFail(conn, "same value", [await ix(launcher.publicKey, 50)], [launcher], /SlippageNotRaised/);
  await expectFail(conn, "above the hard cap", [await ix(launcher.publicKey, 1001)], [launcher], /InvalidBuybackParams/);
  await mustSend(conn, "raise_buyback_slippage", [await ix(launcher.publicKey, 120)], [launcher]);
  const v1 = await fetchVault(mint);
  assert.equal(v1.buybackMaxSlippageBps, 120);
  assert.equal(v1.locked, true);
  assert.equal(v1.splits[0].buybackBps, v0.splits[0].buybackBps, "nothing else changed");
  assert.equal(v1.creatorWallet.toBase58(), v0.creatorWallet.toBase58());
  await expectFail(conn, "lower again after raising", [await ix(launcher.publicKey, 100)], [launcher], /SlippageNotRaised/);
});

test("holder rewards: merkle epochs, challenge delay, proofs, double claim, overdraw, expiry, minimum leaf", async () => {
  const mint = mintA.publicKey;
  const vault = vaultPda(mint);
  const inbox = inboxPda(mint);
  const v0 = await fetchVault(mint);
  const bucket = big(v0.rewardsAmount);
  assert.ok(bucket > SOL(0.5));
  const epochId = Number(v0.nextEpoch.toString());
  const epoch = epochPda(vault, epochId);
  const leaves: RewardLeaf[] = [
    { index: 0, holder: holders[0].publicKey, amount: SOL(0.01) },
    { index: 1, holder: holders[1].publicKey, amount: SOL(0.02) },
    { index: 2, holder: holders[2].publicKey, amount: SOL(0.03) },
  ];
  const total = SOL(0.06);
  const tree = buildTree(epoch, leaves);
  const WINDOW = 20;
  const postIx = (signer: PublicKey, ep: PublicKey, root: number[], tot: bigint, n: number, window: number) =>
    m
      .postRewardsEpoch(root, bn(tot), n, bn(window), NO_COMMITMENT, bn(0))
      .accountsPartial({ rewardsAuthority: signer, platform: platformPda(), vault, epoch: ep, systemProgram: SystemProgram.programId })
      .instruction();
  const claimIx = (ep: PublicKey, l: RewardLeaf, proof: number[][], over: Partial<{ holder: PublicKey; amount: bigint; vault: PublicKey; inbox: PublicKey }> = {}) =>
    m
      .claimReward(l.index, bn(over.amount ?? l.amount), proof)
      .accountsPartial({ vault: over.vault ?? vault, inbox: over.inbox ?? inbox, epoch: ep, holder: over.holder ?? l.holder, systemProgram: SystemProgram.programId })
      .instruction();
  const expireIx = (ep: PublicKey, payer: PublicKey) => m.expireRewardsEpoch().accountsPartial({ vault, epoch: ep, payer }).instruction();
  const cancelIx = (ep: PublicKey, signer: PublicKey, payer: PublicKey) =>
    m.cancelRewardsEpoch().accountsPartial({ guardian: signer, platform: platformPda(), vault, epoch: ep, payer }).instruction();

  await expectFail(conn, "root posted by a stranger", [await postIx(attacker.publicKey, epoch, tree.root, total, 3, WINDOW)], [attacker], /NotRewardsAuthority/);
  await expectFail(conn, "epoch above the bucket", [await postIx(rewardsAuthority.publicKey, epoch, tree.root, bucket + 1n, 3, WINDOW)], [rewardsAuthority], /EpochAboveBucket/);
  await expectFail(conn, "epoch for the whole bucket (above the 50% cap)", [await postIx(rewardsAuthority.publicKey, epoch, tree.root, bucket, 3, WINDOW)], [rewardsAuthority], /EpochAboveCap/);
  await expectFail(conn, "epoch one lamport above the cap", [await postIx(rewardsAuthority.publicKey, epoch, tree.root, bucket / 2n + 1n, 3, WINDOW)], [rewardsAuthority], /EpochAboveCap/);
  await expectFail(conn, "claim window below the minimum", [await postIx(rewardsAuthority.publicKey, epoch, tree.root, total, 3, MIN_CLAIM_WINDOW - 1)], [rewardsAuthority], /ClaimWindowTooShort/);
  await expectFail(conn, "zero leaves", [await postIx(rewardsAuthority.publicKey, epoch, tree.root, total, 0, WINDOW)], [rewardsAuthority], /InvalidEpochParams/);

  const authBefore = await bal(conn, rewardsAuthority.publicKey);
  const post = await mustSend(conn, "post_rewards_epoch", [await postIx(rewardsAuthority.publicKey, epoch, tree.root, total, 3, WINDOW)], [rewardsAuthority]);
  assert.ok(eventOf(post.logs, "rewardsepochposted"));
  let v = await fetchVault(mint);
  assert.equal(big(v.rewardsAmount), bucket - total);
  assert.equal(big(v.rewardsReservedAmount), total);
  const e0 = await acc.rewardEpoch.fetch(epoch);
  const claimStart = Number(e0.claimStart.toString());
  const expiresAt = Number(e0.expiresAt.toString());
  assert.equal(claimStart - Number(e0.postedAt.toString()), CLAIM_DELAY, "claims open only after the challenge delay");
  assert.equal(expiresAt - claimStart, WINDOW, "the claim window starts when claims open");
  assert.equal(big(e0.minLeafAmount), INBOX_RESERVE, "minimum leaf = rent-exempt minimum of an empty account");

  // challenge delay: nothing can be claimed yet, and no second epoch can be stacked on top
  await expectFail(conn, "claim during the challenge delay", [await claimIx(epoch, leaves[0], tree.proof(0))], [cranker], /ClaimNotOpen/);
  await expectFail(conn, "second epoch during the delay", [await postIx(rewardsAuthority.publicKey, epochPda(vault, epochId + 1), tree.root, total, 3, WINDOW)], [rewardsAuthority], /EpochTooSoon/);
  await waitUntilChainTime(conn, claimStart);

  // claim for holder 0, submitted by an unrelated cranker: the money goes to the holder
  const h0 = await bal(conn, holders[0].publicKey);
  const crankerBefore = await bal(conn, cranker.publicKey);
  const c = await mustSend(conn, "claim_reward (holder 0, cranked)", [await claimIx(epoch, leaves[0], tree.proof(0))], [cranker]);
  assert.equal((await bal(conn, holders[0].publicKey)) - h0, leaves[0].amount);
  assert.ok((await bal(conn, cranker.publicKey)) < crankerBefore, "cranker only paid the fee");
  assert.ok(eventOf(c.logs, "rewardclaimed"));

  await expectFail(conn, "double claim", [await claimIx(epoch, leaves[0], tree.proof(0))], [cranker], /AlreadyClaimed/);
  await expectFail(conn, "holder 1's leaf paid to the attacker", [await claimIx(epoch, leaves[1], tree.proof(1), { holder: attacker.publicKey })], [attacker], /InvalidProof/);
  await expectFail(conn, "inflated amount", [await claimIx(epoch, leaves[1], tree.proof(1), { amount: SOL(0.05) })], [attacker], /InvalidProof/);
  await expectFail(conn, "wrong proof", [await claimIx(epoch, leaves[1], tree.proof(2))], [attacker], /InvalidProof/);
  await expectFail(conn, "index out of range", [await claimIx(epoch, { ...leaves[1], index: 3 }, tree.proof(1))], [attacker], /InvalidLeafIndex/);
  await expectFail(
    conn,
    "epoch of vault A claimed against vault B",
    [await claimIx(epoch, leaves[1], tree.proof(1), { vault: vaultPda(mintB.publicKey), inbox: inboxPda(mintB.publicKey) })],
    [attacker],
    /ConstraintSeeds|WrongMint/,
  );
  await expectFail(conn, "expire before the window ends", [await expireIx(epoch, rewardsAuthority.publicKey)], [cranker], /EpochNotExpired/);

  // a second epoch whose leaves add up to more than its total can never overdraw
  const epoch2 = epochPda(vault, epochId + 1);
  const bad: RewardLeaf[] = [
    { index: 0, holder: holders[0].publicKey, amount: SOL(0.015) },
    { index: 1, holder: holders[1].publicKey, amount: SOL(0.015) },
  ];
  const tree2 = buildTree(epoch2, bad);
  const post2 = await mustSend(conn, "post epoch 2 (total below the leaf sum)", [await postIx(rewardsAuthority.publicKey, epoch2, tree2.root, SOL(0.02), 2, 3600)], [rewardsAuthority]);
  const post2At = (await conn.getBlockTime(post2.slot!))!;
  await waitUntilChainTime(conn, post2At + CLAIM_DELAY);
  await mustSend(conn, "epoch 2 claim #1", [await claimIx(epoch2, bad[0], tree2.proof(0))], [cranker]);
  await expectFail(conn, "epoch 2 claim #2 would overdraw", [await claimIx(epoch2, bad[1], tree2.proof(1))], [cranker], /EpochOverdrawn/);
  await expectFail(conn, "epoch 1 proof replayed on epoch 2", [await claimIx(epoch2, leaves[1], tree.proof(1))], [cranker], /InvalidProof/);

  // holder 1 claims for themselves
  const h1 = await bal(conn, holders[1].publicKey);
  await mustSend(conn, "claim_reward (holder 1)", [await claimIx(epoch, leaves[1], tree.proof(1))], [cranker]);
  assert.equal((await bal(conn, holders[1].publicKey)) - h1, leaves[1].amount);
  v = await fetchVault(mint);
  assert.equal(big(v.rewardsReservedAmount), total - SOL(0.03) + SOL(0.02) - SOL(0.015));
  await assertSolvent(mint);

  // expiry: holder 2 never claimed
  await waitUntilChainTime(conn, expiresAt + 1);
  await expectFail(conn, "claim after expiry", [await claimIx(epoch, leaves[2], tree.proof(2))], [cranker], /EpochExpired/);
  await expectFail(conn, "expiry rent to the wrong payer", [await expireIx(epoch, attacker.publicKey)], [attacker], /WrongRecipient/);
  const beforeExpire = await fetchVault(mint);
  const authMid = await bal(conn, rewardsAuthority.publicKey);
  const x = await mustSend(conn, "expire_rewards_epoch", [await expireIx(epoch, rewardsAuthority.publicKey)], [cranker]);
  assert.ok(eventOf(x.logs, "rewardsepochexpired"));
  const afterExpire = await fetchVault(mint);
  assert.equal(big(afterExpire.rewardsAmount) - big(beforeExpire.rewardsAmount), leaves[2].amount, "unclaimed rolls back to the bucket");
  assert.equal(big(beforeExpire.rewardsReservedAmount) - big(afterExpire.rewardsReservedAmount), leaves[2].amount);
  assert.equal(await conn.getAccountInfo(epoch), null, "epoch account closed");
  assert.ok((await bal(conn, rewardsAuthority.publicKey)) > authMid, "epoch rent returned to its payer");
  assert.ok(authBefore > 0n);
  assert.equal(big(afterExpire.totalRewardsClaimed), SOL(0.03) + SOL(0.015));
  await assertSolvent(mint);

  // ---- REGRESSION: a rogue / compromised rewards authority cannot drain the bucket ----
  const vr0 = await fetchVault(mint);
  const rBucket = big(vr0.rewardsAmount);
  const rogueId = Number(vr0.nextEpoch.toString());
  const rogueEpoch = epochPda(vault, rogueId);
  const rogueLeaf: RewardLeaf = { index: 0, holder: attacker.publicKey, amount: rBucket / 2n };
  const rogueTree = buildTree(rogueEpoch, [rogueLeaf]);
  const a0 = await bal(conn, attacker.publicKey);
  await expectFail(
    conn,
    "rogue root: post for the whole bucket + claim in one transaction",
    [await postIx(rewardsAuthority.publicKey, rogueEpoch, rogueTree.root, rBucket, 1, MIN_CLAIM_WINDOW), await claimIx(rogueEpoch, { ...rogueLeaf, amount: rBucket }, rogueTree.proof(0))],
    [rewardsAuthority],
    /EpochAboveCap/,
  );
  await expectFail(
    conn,
    "rogue root: post at the cap + claim in one transaction",
    [await postIx(rewardsAuthority.publicKey, rogueEpoch, rogueTree.root, rogueLeaf.amount, 1, MIN_CLAIM_WINDOW), await claimIx(rogueEpoch, rogueLeaf, rogueTree.proof(0))],
    [rewardsAuthority],
    /ClaimNotOpen/,
  );
  // posted alone it is only a reservation; the guardian removes it during the delay
  await mustSend(conn, "rogue root posted", [await postIx(rewardsAuthority.publicKey, rogueEpoch, rogueTree.root, rogueLeaf.amount, 1, MIN_CLAIM_WINDOW)], [rewardsAuthority]);
  await expectFail(conn, "rogue claim right after posting", [await claimIx(rogueEpoch, rogueLeaf, rogueTree.proof(0))], [attacker], /ClaimNotOpen/);
  await expectFail(conn, "rogue authority stacks another epoch", [await postIx(rewardsAuthority.publicKey, epochPda(vault, rogueId + 1), rogueTree.root, 1_000_000n, 1, MIN_CLAIM_WINDOW)], [rewardsAuthority], /EpochTooSoon/);
  await expectFail(conn, "cancel by a stranger", [await cancelIx(rogueEpoch, attacker.publicKey, rewardsAuthority.publicKey)], [attacker], /NotGuardian/);
  await expectFail(conn, "cancel by the admin", [await cancelIx(rogueEpoch, admin.publicKey, rewardsAuthority.publicKey)], [admin], /NotGuardian/);
  await expectFail(conn, "cancel by the rewards authority", [await cancelIx(rogueEpoch, rewardsAuthority.publicKey, rewardsAuthority.publicKey)], [rewardsAuthority], /NotGuardian/);
  const cx = await mustSend(conn, "guardian cancels the epoch", [await cancelIx(rogueEpoch, guardian.publicKey, rewardsAuthority.publicKey)], [guardian]);
  assert.ok(eventOf(cx.logs, "rewardsepochcancelled"));
  const vr1 = await fetchVault(mint);
  assert.equal(big(vr1.rewardsAmount), rBucket, "the whole reservation is back in the holder bucket");
  assert.equal(big(vr1.rewardsReservedAmount), big(vr0.rewardsReservedAmount));
  assert.equal(await conn.getAccountInfo(rogueEpoch), null, "cancelled epoch closed");
  await expectFail(conn, "claim on the cancelled epoch", [await claimIx(rogueEpoch, rogueLeaf, rogueTree.proof(0))], [attacker], /AccountNotInitialized|not initialized/i);
  assert.ok((await bal(conn, attacker.publicKey)) <= a0, "the attacker received nothing");
  // the admin cannot hand the rewards authority to itself on the spot either
  await mustSend(conn, "admin proposes the attacker as rewards authority", [await updatePlatformIx({ rewardsAuthority: attacker.publicKey }, admin.publicKey)], [admin]);
  let p = await acc.platform.fetch(platformPda());
  assert.equal(p.rewardsAuthority.toBase58(), rewardsAuthority.publicKey.toBase58(), "still the old authority");
  assert.equal(p.pendingRewardsAuthority.toBase58(), attacker.publicKey.toBase58());
  const applyIx = () => m.applyRewardsAuthority().accountsPartial({ platform: platformPda() }).instruction();
  await expectFail(conn, "apply before the time lock", [await applyIx()], [attacker], /TimelockNotElapsed/);
  await expectFail(conn, "proposed authority posts a root", [await postIx(attacker.publicKey, epochPda(vault, rogueId + 1), rogueTree.root, 1_000_000n, 1, MIN_CLAIM_WINDOW)], [attacker], /NotRewardsAuthority/);
  const vetoIx = (signer: PublicKey) => m.vetoRewardsAuthority().accountsPartial({ guardian: signer, platform: platformPda() }).instruction();
  await expectFail(conn, "veto by the admin", [await vetoIx(admin.publicKey)], [admin], /NotGuardian/);
  await mustSend(conn, "guardian vetoes the change", [await vetoIx(guardian.publicKey)], [guardian]);
  p = await acc.platform.fetch(platformPda());
  assert.equal(p.pendingRewardsAuthority.toBase58(), PublicKey.default.toBase58());
  await sleep((AUTHORITY_TIMELOCK + 2) * 1000);
  await expectFail(conn, "apply after a veto, time lock elapsed", [await applyIx()], [attacker], /NoPendingRewardsAuthority/);
  assert.equal((await acc.platform.fetch(platformPda())).rewardsAuthority.toBase58(), rewardsAuthority.publicKey.toBase58());

  // ---- minimum leaf: sub-rent leaves are rejected up front, a rent-minimum leaf reaches an empty wallet ----
  const emptyWallet = Keypair.generate().publicKey;
  assert.equal(await bal(conn, emptyWallet), 0n);
  const vs0 = await fetchVault(mint);
  const smallId = Number(vs0.nextEpoch.toString());
  const smallEpoch = epochPda(vault, smallId);
  const small: RewardLeaf[] = [
    { index: 0, holder: emptyWallet, amount: INBOX_RESERVE },
    { index: 1, holder: holders[0].publicKey, amount: INBOX_RESERVE - 1n },
  ];
  const smallTree = buildTree(smallEpoch, small);
  const sp = await mustSend(conn, "post epoch with a sub-rent leaf", [await postIx(rewardsAuthority.publicKey, smallEpoch, smallTree.root, INBOX_RESERVE * 2n - 1n, 2, MIN_CLAIM_WINDOW)], [rewardsAuthority]);
  await waitUntilChainTime(conn, (await conn.getBlockTime(sp.slot!))! + CLAIM_DELAY);
  await expectFail(conn, "claim of a leaf below the rent-exempt minimum", [await claimIx(smallEpoch, small[1], smallTree.proof(1))], [cranker], /LeafBelowMinimum/);
  await mustSend(conn, "claim of a rent-minimum leaf to a wallet with 0 lamports", [await claimIx(smallEpoch, small[0], smallTree.proof(0))], [cranker]);
  assert.equal(await bal(conn, emptyWallet), INBOX_RESERVE, "the empty wallet was paid");
  await assertSolvent(mint);
});

test("atomic launch: init_vault + create_v2 + dev_buy in ONE v0 transaction", async () => {
  const mintC = Keypair.generate();
  const mint = mintC.publicKey;
  const args = vaultArgs({ rules: rules({ lock: true }), devBuyAmount: bn(SOL(0.3)), devCliffSecs: bn(3600), devVestingSecs: bn(86400) });
  const r = await sendV0WithLookupTable(
    conn,
    [await initVaultIx(mint, args), await createV2Ix(mint, launcher.publicKey), await devBuyIx(mint, 1n)],
    launcher,
    [launcher, mintC],
    1_000_000,
  );
  assert.ok(r.ok, `atomic launch failed: ${r.error}\n${(r.logs ?? []).slice(-20).join("\n")}`);
  console.log(`      atomic launch: ${r.txBytes} bytes, ${r.cu} compute units`);
  const v = await fetchVault(mint);
  assert.equal(v.active, true, "dev_buy bound the vault to the coin in the launch transaction");
  assert.ok(eventOf(r.logs, "vaultactivated"));
  const res = await curveReserves(conn, (await pumpBuyAccounts(mint)).bondingCurve);
  assert.equal(res.createdAtSlot, BigInt(r.slot!), "dev buy happened in the coin's creation slot");
  assert.ok(big(v.devLockedTokens) > 0n);
  assert.equal(await tokenBalance(conn, devLockPda(mint)), big(v.devLockedTokens));
  assert.equal(await bal(conn, inboxPda(mint)), INBOX_RESERVE);
  await mustSend(conn, "create creator ATA", [createAtaIx(cranker.publicKey, mint, creatorWallet.publicKey)], [cranker]);
  await expectFail(conn, "release during a 1h cliff", [await releaseIx(mint, ata(mint, creatorWallet.publicKey))], [cranker], /NothingVested/);
});

test("first buyback of a coin without a dev buy: spend == bucket works, pump's rent is paid by the cranker", async () => {
  const mint = mintB.publicKey;
  const inbox = inboxPda(mint);
  await traderBuyV3(mint, SOL(3));
  // collect binds vault B to its coin on first use
  assert.equal((await fetchVault(mint)).active, false);
  const cr = await mustSend(conn, "donate + collect (B)", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inbox, lamports: Number(SOL(0.1)) }), await collectIx(mint)], [trader, cranker]);
  assert.ok(eventOf(cr.logs, "vaultactivated"), "collect activated the vault");
  const v0 = await fetchVault(mint);
  assert.equal(v0.active, true);
  assert.equal(v0.platformFeeBps, 200);
  const plan = await planFor(mint);
  const bucket = big(v0.buybackAmount);
  assert.equal(plan.allowed, bucket, "test setup: the bucket is the binding limit");
  assert.equal(await conn.getAccountInfo((await pumpBuyAccounts(mint)).userVolumeAccumulator), null, "the inbox has never traded: pump will charge accumulator rent");
  const spend = bucket; // the WHOLE bucket, on the inbox's first trade
  const i0 = await bal(conn, inbox);
  const c0 = await bal(conn, cranker.publicKey);
  const r = await mustSend(conn, "first buyback (B), spend == bucket", [await buybackIx(mint, spend, plan.floor(spend))], [cranker], 800_000);
  const spent = i0 - (await bal(conn, inbox));
  const v1 = await fetchVault(mint);
  const ev: any = eventOf(r.logs, "buybackburned");
  const ataRent = BigInt(await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(ata(mint, inbox)))!.data.length));
  console.log(`      first buyback: inbox paid ${spent} for a ${spend} buy; cranker paid pump's rent of ${ev.data.rentPaidByCranker} lamports`);
  assert.equal(spent, spend, "the inbox paid exactly the spend");
  assert.equal(big(v1.buybackAmount), 0n, "the whole bucket was spent");
  assert.equal(big(ev.data.rentPaidByCranker), PUMP_ACCUMULATOR_RENT, "pump's user_volume_accumulator rent");
  assert.equal(c0 - (await bal(conn, cranker.publicKey)), PUMP_ACCUMULATOR_RENT + ataRent + 5_000n, "cranker paid: pump's rent, the inbox token account, the fee; cushion returned");
  await assertSolvent(mint);
  // an empty bucket cannot be cranked at all
  await waitUntilChainTime(conn, Number(v1.lastBuybackTs.toString()) + BUYBACK_INTERVAL);
  await expectFail(conn, "buyback with an empty bucket", [await buybackIx(mint, 1_000n, 1n)], [cranker], /BucketBelowMinimum/);
});

test("coins the vault cannot serve: wrong creator, mayhem, holder-reward, never created", async () => {
  // (1) the launcher shows locked rules but makes ITSELF the pump creator
  const m1 = Keypair.generate();
  await mustSend(
    conn,
    "init_vault + create_v2 with creator = launcher",
    [await initVaultIx(m1.publicKey, vaultArgs({ rules: rules({ lock: true, buybackBps: 10000, holdersBps: 0, creatorBps: 0 }), devBuyAmount: bn(SOL(0.2)) })), await createV2Ix(m1.publicKey, launcher.publicKey, { creator: launcher.publicKey })],
    [launcher, m1],
  );
  await traderBuyV3(m1.publicKey, SOL(1));
  assert.equal((await fetchVault(m1.publicKey)).active, false);
  await expectFail(conn, "activate: creator is not the inbox", [await activateIx(m1.publicKey)], [cranker], /CreatorNotInbox/);
  await expectFail(conn, "collect: creator is not the inbox", [await collectIx(m1.publicKey)], [cranker], /CreatorNotInbox/);
  await expectFail(conn, "dev_buy: creator is not the inbox", [await devBuyIx(m1.publicKey, 1n)], [launcher], /CreatorNotInbox/);
  const p1 = await pumpBuyAccounts(m1.publicKey);
  await expectFail(conn, "buyback: creator is not the inbox", [await buybackIx(m1.publicKey, SOL(0.01), 1n)], [cranker], /CreatorNotInbox/);
  await expectFail(conn, "sync: vault not active", [await syncIx(m1.publicKey)], [cranker], /VaultNotActive/);
  assert.equal((await fetchVault(m1.publicKey)).active, false, "still not active: an interface listing active vaults never shows it");
  await expectFail(conn, "close by a stranger", [await closeUnboundIx(m1.publicKey, attacker.publicKey)], [attacker], /NotVaultAuthority/);
  const l0 = await bal(conn, launcher.publicKey);
  const cl = await mustSend(conn, "close_unbound_vault", [await closeUnboundIx(m1.publicKey, launcher.publicKey)], [launcher]);
  assert.ok(eventOf(cl.logs, "vaultclosed"));
  assert.ok((await bal(conn, launcher.publicKey)) - l0 > SOL(0.2) + INBOX_RESERVE - 10_000n, "deposit, inbox reserve and vault rent returned");
  assert.equal(await conn.getAccountInfo(vaultPda(m1.publicKey)), null, "vault account closed");
  assert.equal(await bal(conn, inboxPda(m1.publicKey)), 0n);
  void p1;

  // (2) mayhem-mode coin with the inbox as creator
  const m2 = Keypair.generate();
  const r2 = await send(conn, [await initVaultIx(m2.publicKey, vaultArgs()), await createV2Ix(m2.publicKey, launcher.publicKey, { mayhemMode: true })], [launcher, m2], 800_000);
  if (r2.ok) {
    await expectFail(conn, "activate a mayhem coin", [await activateIx(m2.publicKey)], [cranker], /UnsupportedCoinType/);
    await expectFail(conn, "collect on a mayhem coin", [await collectIx(m2.publicKey)], [cranker], /UnsupportedCoinType/);
    await mustSend(conn, "close the mayhem coin's vault", [await closeUnboundIx(m2.publicKey, launcher.publicKey)], [launcher]);
    console.log("      mayhem-mode coin: created on the test bed, activation refused, vault closed");
  } else {
    console.log(`      NOT TESTED: a mayhem-mode coin could not be created on this test bed (${(r2.logs ?? []).filter((l) => /Error|failed/.test(l)).slice(-2).join(" | ")})`);
  }

  // (3) pump holder-reward coin: pump makes its own PDA the creator
  const m3 = Keypair.generate();
  const r3 = await send(conn, [await initVaultIx(m3.publicKey, vaultArgs()), await createV2Ix(m3.publicKey, launcher.publicKey, { holderReward: true })], [launcher, m3], 800_000);
  if (r3.ok) {
    const c3 = PUMP_SDK.decodeBondingCurve((await conn.getAccountInfo(bondingCurvePdaOf(m3.publicKey)))!);
    console.log(`      holder-reward coin: created; curve.creator ${c3.creator.equals(inboxPda(m3.publicKey)) ? "is" : "is NOT"} the inbox, is_holder_reward ${(c3 as any).isHolderReward}`);
    await expectFail(conn, "activate a holder-reward coin", [await activateIx(m3.publicKey)], [cranker], /CreatorNotInbox|UnsupportedCoinType/);
    await mustSend(conn, "close the holder-reward coin's vault", [await closeUnboundIx(m3.publicKey, launcher.publicKey)], [launcher]);
  } else {
    console.log(`      NOT TESTED: a holder-reward coin could not be created on this test bed (${(r3.logs ?? []).filter((l) => /Error|failed/.test(l)).slice(-2).join(" | ")})`);
  }

  // (4) vault for a coin that was never created
  const m4 = Keypair.generate();
  await mustSend(conn, "init_vault only", [await initVaultIx(m4.publicKey, vaultArgs({ devBuyAmount: bn(SOL(0.05)) }))], [launcher, m4]);
  await expectFail(conn, "activate without a coin", [await activateIx(m4.publicKey)], [cranker], /InvalidBondingCurve/);
  const l4 = await bal(conn, launcher.publicKey);
  await mustSend(conn, "close the vault of a coin that never launched", [await closeUnboundIx(m4.publicKey, launcher.publicKey)], [launcher]);
  assert.ok((await bal(conn, launcher.publicKey)) - l4 > SOL(0.05), "deposit recovered");
});

test("graduation: the vault never completes the curve; collect_amm pulls PumpSwap fees; pool buyback and its sandwich; wrapped-SOL fees", async () => {
  const mintG = Keypair.generate();
  const mint = mintG.publicKey;
  const inbox = inboxPda(mint);
  const args = vaultArgs({ rules: rules({ lock: true }) });
  await mustSend(conn, "launch G", [await initVaultIx(mint, args), await createV2Ix(mint, launcher.publicKey)], [launcher, mintG]);
  const pa = await pumpBuyAccounts(mint);
  const toComplete = async () => {
    const c = await curveReserves(conn, pa.bondingCurve);
    return (c.virtualQuote * c.realToken) / (c.virtualToken - c.realToken);
  };
  // bring the curve to within ~0.1 SOL of completion without completing it
  for (let i = 0; i < 8 && (await toComplete()) > SOL(31); i++) await traderBuyV3(mint, SOL(30));
  await traderBuyV3(mint, (await toComplete()) - SOL(0.05));
  if ((await toComplete()) > SOL(0.2)) await traderBuyV3(mint, (await toComplete()) - SOL(0.1));
  assert.equal((await curveReserves(conn, pa.bondingCurve)).complete, false, "test setup: curve not complete yet");
  await mustSend(conn, "donate + collect (G)", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inbox, lamports: Number(SOL(1)) }), await collectIx(mint)], [trader, cranker]);
  const planEnd = await planFor(mint);
  console.log(`      curve needs ${planEnd.toComplete} more lamports to complete; impact cap ${planEnd.impactCap}, bucket ${planEnd.bucket}`);
  assert.equal(planEnd.allowed, planEnd.toComplete - 1n, "test setup: what the curve has left is the binding limit");
  assert.ok(planEnd.toComplete <= planEnd.impactCap && planEnd.toComplete <= planEnd.bucket);
  // REGRESSION: a buyback sized to (or past) what the curve has left is refused
  await expectFail(conn, "buyback that would complete the curve", [await buybackIx(mint, planEnd.toComplete, planEnd.floor(planEnd.toComplete))], [cranker], /SpendWouldCompleteCurve/);
  await expectFail(conn, "buyback past the remaining curve", [await buybackIx(mint, planEnd.impactCap, planEnd.floor(planEnd.impactCap))], [cranker], /SpendWouldCompleteCurve/);
  const nearEnd = await mustSend(conn, "buyback just below completion", [await buybackIx(mint, planEnd.allowed, planEnd.floor(planEnd.allowed))], [cranker], 800_000);
  assert.ok(eventOf(nearEnd.logs, "buybackburned"));
  assert.equal((await curveReserves(conn, pa.bondingCurve)).complete, false, "the vault's buy did not complete the curve");
  await assertSolvent(mint);

  await traderBuyV3(mint, SOL(2)); // an outside trader completes the curve
  assert.equal((await curveReserves(conn, pa.bondingCurve)).complete, true, "curve completed");
  const cc = await mustSend(conn, "collect curve fees (G)", [await collectIx(mint)], [cranker]);
  assert.equal(eventOf(cc.logs, "feescollected").data.curveComplete, true, "collect reports that the curve is complete");
  const v0 = await fetchVault(mint);
  assert.ok(big(v0.buybackAmount) > SOL(0.05));
  await waitUntilChainTime(conn, Number(v0.lastBuybackTs.toString()) + BUYBACK_INTERVAL);
  await expectFail(conn, "buyback on a completed curve", [await buybackIx(mint, SOL(0.01), 1_000_000n)], [cranker], /CurveComplete/);

  const sdk = new OnlinePumpSdk(conn);
  const global = await sdk.fetchGlobal();
  await mustSend(
    conn,
    "migrate_v2",
    [await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint, user: cranker.publicKey, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID })],
    [cranker],
    1_000_000,
  );
  const poolKey = canonicalPumpPoolPda(mint);
  const amm = new OnlinePumpAmmSdk(conn);
  const pool = await amm.fetchPool(poolKey);
  assert.equal(pool.coinCreator.toBase58(), inbox.toBase58(), "pool.coin_creator is the inbox PDA");
  for (const v2 of [true, false]) {
    const state = await amm.swapSolanaState(poolKey, trader.publicKey);
    await mustSend(conn, `PumpSwap buy (v2=${v2})`, await PUMP_AMM_SDK.buyQuoteInput(state, bn(SOL(5)), 5, { v2 }), [trader]);
  }

  // ---- creator fees after graduation ------------------------------------------
  // `collect` alone does not reach the pool and says so; `collect_amm` does the whole route.
  const vp0 = await fetchVault(mint);
  const plain = await mustSend(conn, "plain collect on a graduated coin", [await collectIx(mint)], [cranker]);
  const plainEv = eventOf(plain.logs, "feescollected");
  assert.equal(plainEv.data.curveComplete, true);
  assert.equal(plainEv.data.viaAmmCpi, false);
  const vp1 = await fetchVault(mint);
  const sweepKeys = (await amm.sweepCreatorFeeInstruction(poolKey, cranker.publicKey)).keys.map((x) => x.pubkey);
  const transferKeys = (await amm.transferCreatorFeesToPumpV2Instruction(cranker.publicKey, inbox, WSOL)).keys.map((x) => x.pubkey);
  const ca = await collectAccounts(mint, cranker.publicKey);
  const collectAmmAccounts = {
    cranker: cranker.publicKey,
    vault: vaultPda(mint),
    inbox,
    quoteMint: WSOL,
    pool: poolKey,
    poolQuoteTokenAccount: sweepKeys[5],
    ammGlobalConfig: sweepKeys[1],
    coinCreatorVaultAuthority: sweepKeys[6],
    coinCreatorVaultAta: sweepKeys[7],
    creatorVault: transferKeys[8],
    creatorVaultQuoteAccount: transferKeys[9],
    inboxQuoteAccount: ata(WSOL, inbox, TOKEN_PROGRAM_ID),
    ammEventAuthority: sweepKeys[10],
    ammProgram: PUMP_AMM_PROGRAM_ID,
    pumpEventAuthority: ca.pumpEventAuthority,
    pumpProgram: PUMP_PROGRAM_ID,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ca.associatedTokenProgram,
    systemProgram: SystemProgram.programId,
  };
  assert.equal(ca.creatorVault.toBase58(), transferKeys[8].toBase58(), "pump creator vault of the inbox");
  const collectAmmIx = (over: Record<string, PublicKey> = {}) => m.collectAmm().accountsPartial({ ...collectAmmAccounts, ...over }).instruction();
  await expectFail(conn, "collect_amm on a pool that is not the canonical one", [await collectAmmIx({ pool: pa.bondingCurve })], [cranker], /InvalidPool/);
  await expectFail(conn, "collect_amm with a fake AMM program", [await collectAmmIx({ ammProgram: TOKEN_PROGRAM_ID })], [cranker], /ConstraintAddress/);
  await expectFail(conn, "collect_amm for vault G with inbox A", [await collectAmmIx({ inbox: inboxPda(mintA.publicKey) })], [cranker], /ConstraintSeeds/);
  const i0 = await bal(conn, inbox);
  const r = await mustSend(conn, "collect_amm", [await collectAmmIx()], [cranker], 800_000);
  const gain = (await bal(conn, inbox)) - i0;
  assert.ok(gain > 0n, "AMM creator fees arrived on the inbox as native lamports");
  const ammEv = eventOf(r.logs, "feescollected");
  assert.equal(ammEv.data.viaAmmCpi, true);
  const v1 = await fetchVault(mint);
  const unbookedBefore = i0 - INBOX_RESERVE - accounted(vp1);
  const exp = expectedSplit(unbookedBefore + gain, vp1);
  assert.equal(big(v1.buybackAmount) - big(vp1.buybackAmount), exp.buyback);
  assert.equal(big(v1.rewardsAmount) - big(vp1.rewardsAmount), exp.holders);
  assert.equal(big(v1.teamOwed[0]) - big(vp1.teamOwed[0]), exp.creator);
  assert.equal(big(v1.platformAmount) - big(vp1.platformAmount), exp.platform);
  const plainBooked = big(vp1.totalCollected) - big(vp0.totalCollected);
  console.log(`      after graduation: plain collect booked ${plainBooked} lamports, collect_amm booked ${gain} from PumpSwap in ${r.cu} compute units`);
  assert.ok(gain > plainBooked * 10n, "the pool, not the curve, is where the fees are after graduation");
  // nothing new: a second collect_amm still succeeds
  await mustSend(conn, "collect_amm again (nothing to sweep)", [await collectAmmIx()], [cranker], 800_000);

  // ---- buyback on the canonical PumpSwap pool --------------------------------
  const PUMP_AMM = PUMP_AMM_PROGRAM_ID;
  const state = await amm.swapSolanaState(poolKey, inbox);
  const sdkIxs = await PUMP_AMM_SDK.buyExactQuoteInV2Instructions(state, new BN(1), new BN(1));
  const k = sdkIxs.find((ix) => ix.programId.equals(PUMP_AMM))!.keys.map((x) => x.pubkey);
  assert.equal(k[0].toBase58(), poolKey.toBase58());
  const inboxWsol = ata(WSOL, inbox, TOKEN_PROGRAM_ID);
  const ammAccounts = {
    cranker: cranker.publicKey,
    vault: vaultPda(mint),
    inbox,
    mint,
    inboxTokenAccount: ata(mint, inbox),
    inboxQuoteAccount: inboxWsol,
    quoteMint: WSOL,
    pool: poolKey,
    poolBaseTokenAccount: k[7],
    poolQuoteTokenAccount: k[8],
    ammGlobalConfig: k[2],
    userVolumeAccumulator: k[12],
    ammFeeConfig: k[13],
    pumpFeeProgram: PUMP_FEE_PROGRAM_ID,
    buybackFeeRecipient: k[14],
    ammEventAuthority: k[15],
    ammProgram: PUMP_AMM,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    systemProgram: SystemProgram.programId,
  };
  const ammBuybackIx = (spend: bigint, minOut: bigint, over: Record<string, PublicKey> = {}) =>
    m.buybackAndBurnAmm(bn(spend), bn(minOut)).accountsPartial({ ...ammAccounts, ...over }).instruction();
  const virtualQuoteOf = (d: Buffer) => (d.length >= 261 ? (d.readBigInt64LE(253) << 64n) + d.readBigUInt64LE(245) : 0n);
  /** The program's view of a pool buyback for given reserves. */
  const poolPlan = async (baseRes: bigint, quoteRes: bigint) => {
    const vv = await fetchVault(mint);
    const supply = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
    const fees = await fetchPumpFees(conn, cranker.publicKey, PUMP_AMM, (quoteRes * supply) / baseRes);
    const capCenti = impactCapCenti(fees, capCreatorShare(vv), 25n);
    const capBps = capCenti / 100n;
    const impactCap = (quoteRes * capCenti) / 1_000_000n;
    const allowed = min(big(vv.buybackAmount), big(vv.buybackMaxSpend), impactCap);
    const r = { virtualToken: baseRes, virtualQuote: quoteRes };
    return { fees, capBps, impactCap, allowed, minSpend: (allowed * 9_000n) / 10_000n, floor: (s: bigint) => minOutFloor(r, s, fees.total, BigInt(vv.buybackMaxSlippageBps)) };
  };
  const poolPlanNow = async () => {
    const d = (await conn.getAccountInfo(poolKey))!.data;
    return poolPlan(await tokenBalance(conn, k[7]), (await tokenBalance(conn, k[8])) + virtualQuoteOf(d));
  };
  // fill the bucket so the caps, not the bucket, are what stops the abuse cases
  await mustSend(conn, "donate + sync (G)", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inbox, lamports: Number(SOL(4)) }), await syncIx(mint)], [trader]);
  const vb0 = await fetchVault(mint);
  const pp = await poolPlanNow();
  console.log(`      pool fee at this market cap: lp ${pp.fees.lp} + protocol ${pp.fees.protocol} + creator ${pp.fees.creator} bps -> impact cap ${pp.capBps} bps = ${pp.impactCap} lamports per call`);
  assert.ok(pp.capBps > 0n && pp.capBps * 2n <= pp.fees.nonLp, "pool impact cap is at most half of the non-LP fee");
  assert.equal(pp.allowed, pp.impactCap, "test setup: the impact cap is the binding limit");
  assert.ok(big(vb0.buybackAmount) > SOL(0.5) && SOL(0.5) > pp.impactCap);
  const aSpend = pp.allowed;
  const aFloor = pp.floor(aSpend);
  await expectFail(conn, "AMM buyback with 100% slippage", [await ammBuybackIx(aSpend, 1n)], [cranker], /SlippageTooLoose/);
  await expectFail(conn, "AMM buyback one token below the floor", [await ammBuybackIx(aSpend, aFloor - 1n)], [cranker], /SlippageTooLoose/);
  await expectFail(conn, "AMM buyback above the impact cap", [await ammBuybackIx(SOL(0.5), pp.floor(SOL(0.5)))], [cranker], /SpendAboveImpactCap/);
  await expectFail(conn, "AMM buyback above the per-call max", [await ammBuybackIx(SOL(1) + 1n, 1n)], [cranker], /SpendAboveMax/);
  await expectFail(conn, "AMM dust buyback", [await ammBuybackIx(5_000n, pp.floor(5_000n) || 1n)], [cranker], /SpendBelowMinimum/);
  await expectFail(conn, "AMM buyback one lamport below the minimum fill", [await ammBuybackIx(pp.minSpend - 1n, pp.floor(pp.minSpend - 1n))], [cranker], /SpendBelowMinimum/);
  await expectFail(conn, "AMM buyback on a pool that is not the canonical one", [await ammBuybackIx(aSpend, aFloor, { pool: pa.bondingCurve })], [cranker], /InvalidPool/);
  await expectFail(
    conn,
    "AMM buyback with a substituted pool token account",
    [await ammBuybackIx(aSpend, aFloor, { poolBaseTokenAccount: ata(mint, trader.publicKey) })],
    [cranker],
    /InvalidPool/,
  );
  await expectFail(conn, "AMM buyback with a fake AMM program", [await ammBuybackIx(aSpend, aFloor, { ammProgram: TOKEN_PROGRAM_ID })], [cranker], /ConstraintAddress/);
  await expectFail(conn, "AMM buyback with a fake fee program", [await ammBuybackIx(aSpend, aFloor, { pumpFeeProgram: TOKEN_PROGRAM_ID })], [cranker], /ConstraintAddress/);
  await expectFail(conn, "AMM buyback for vault G with mint A", [await ammBuybackIx(aSpend, aFloor, { mint: mintA.publicKey, inboxTokenAccount: ata(mintA.publicKey, inbox) })], [cranker], /WrongMint/);

  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const ib0 = await bal(conn, inbox);
  const ab = await mustSend(conn, "buyback_and_burn_amm", [await ammBuybackIx(aSpend, aFloor)], [cranker], 1_000_000);
  const abEv: any = eventOf(ab.logs, "buybackburned");
  assert.ok(abEv && abEv.data.onAmm === true, "BuybackBurned event with on_amm");
  const burned = big(abEv.data.tokensBurned);
  const aSpent = ib0 - (await bal(conn, inbox));
  const vb1 = await fetchVault(mint);
  assert.ok(burned >= aFloor);
  assert.equal(supply0 - BigInt((await conn.getTokenSupply(mint)).value.amount), burned, "supply fell by what was bought on the pool");
  assert.equal(await tokenBalance(conn, ata(mint, inbox)), 0n);
  assert.equal(await conn.getAccountInfo(inboxWsol), null, "wrapped-SOL account closed again");
  assert.equal(aSpent, aSpend, "the inbox paid exactly the spend, first pool trade included");
  assert.equal(big(vb0.buybackAmount) - big(vb1.buybackAmount), aSpend, "bucket debited by exactly the spend");
  assert.equal(big(vb1.rewardsAmount), big(vb0.rewardsAmount));
  console.log(`      AMM buyback: spent ${aSpent} lamports, PumpSwap first-trade rent of ${abEv.data.rentPaidByCranker} paid by the cranker, burned ${burned} tokens (floor ${aFloor}), ${ab.cu} compute units`);
  assert.ok(big(abEv.data.rentPaidByCranker) > 0n, "PumpSwap charged its volume accumulator rent on the inbox's first pool trade");
  await assertSolvent(mint);
  const pp2 = await poolPlanNow();
  await expectFail(conn, "AMM buyback before the interval", [await ammBuybackIx(pp2.allowed, pp2.floor(pp2.allowed))], [cranker], /BuybackTooSoon/);
  await waitUntilChainTime(conn, Number(vb1.lastBuybackTs.toString()) + BUYBACK_INTERVAL);
  const ib1 = await bal(conn, inbox);
  const ab2 = await mustSend(conn, "buyback_and_burn_amm (second)", [await ammBuybackIx(pp2.allowed, pp2.floor(pp2.allowed))], [cranker], 1_000_000);
  assert.equal(ib1 - (await bal(conn, inbox)), pp2.allowed, "second AMM buyback costs exactly the spend");
  assert.equal(big(eventOf(ab2.logs, "buybackburned").data.rentPaidByCranker), 0n);
  await assertSolvent(mint);

  // ---- ADVERSARIAL: buy -> crank -> sell on the pool in one transaction ---------
  const attackerAta = ata(mint, attacker.publicKey);
  const attackerWsol = ata(WSOL, attacker.publicKey, TOKEN_PROGRAM_ID);
  {
    // setup outside the measurement: token account + PumpSwap volume accumulator
    const st = await amm.swapSolanaState(poolKey, attacker.publicKey);
    await mustSend(conn, "attacker setup on the pool", await PUMP_AMM_SDK.buyQuoteInput(st, bn(SOL(0.01)), 5, { v2: true }), [attacker]);
  }
  for (const size of [SOL(2), SOL(25)]) {
    await waitUntilChainTime(conn, Number((await fetchVault(mint)).lastBuybackTs.toString()) + BUYBACK_INTERVAL);
    const st = await amm.swapSolanaState(poolKey, attacker.publicKey);
    const buyIxs = await PUMP_AMM_SDK.buyQuoteInput(st, bn(size), 50, { v2: true });
    const held = await tokenBalance(conn, attackerAta);
    const sim = await simulate(conn, buyIxs, attacker.publicKey, [k[7], k[8], poolKey, attackerAta]);
    assert.equal(sim.err, null, `simulated attacker pool buy failed: ${sim.logs.slice(-5).join("\n")}`);
    const got = tokenAmountOf(sim.accounts[3]?.data) - held;
    assert.ok(got > 0n);
    const planS = await poolPlan(tokenAmountOf(sim.accounts[0]!.data), tokenAmountOf(sim.accounts[1]!.data) + virtualQuoteOf(sim.accounts[2]!.data));
    const spendS = planS.allowed;
    const crank = await ammBuybackIx(spendS, planS.floor(spendS), { cranker: attacker.publicKey });
    const sellIxs = await PUMP_AMM_SDK.sellBaseInput(st, bn(got), 50, { v2: true });
    const worth = async () => (await bal(conn, attacker.publicKey)) + ((await conn.getAccountInfo(attackerWsol)) ? await bal(conn, attackerWsol) : 0n);
    const before = await worth();
    const rs = await sendV0WithLookupTable(conn, [...buyIxs, crank, ...sellIxs], attacker, [attacker], 1_400_000, tablePayer);
    assert.ok(rs.ok, `pool sandwich transaction failed: ${rs.error}\n${(rs.logs ?? []).slice(-25).join("\n")}`);
    const pnl = (await worth()) - before;
    const evS: any = eventOf(rs.logs, "buybackburned");
    assert.ok(evS && evS.data.onAmm === true, "the vault's pool buyback ran inside the sandwich");
    assert.equal(big(evS.data.quoteSpent), spendS);
    assert.equal(await tokenBalance(conn, attackerAta), held, "the attacker sold everything it bought");
    console.log(
      `      pool sandwich, attacker size ${Number(size) / 1e9} SOL: vault spent ${spendS} (cap ${planS.capBps} bps; pump fee lp ${planS.fees.lp} + protocol ${planS.fees.protocol} + creator ${planS.fees.creator} bps), attacker P&L ${pnl} lamports`,
    );
    assert.ok(pnl < -5_000n, `attacker must lose more than the transaction fee, got ${pnl}`);
    // even an attacker that owned ALL the pool's liquidity (and so got every LP fee back) loses
    const lpRebate = (2n * size * planS.fees.lp) / 10_000n;
    assert.ok(pnl + lpRebate < 0n, `attacker loses even with the whole LP fee refunded (P&L ${pnl}, LP fees paid at most ${lpRebate})`);
    await assertSolvent(mint);
  }

  // ---- creator fees collected as wrapped SOL (PumpSwap collect_coin_creator_fee) ----
  const st = await amm.swapSolanaState(poolKey, trader.publicKey);
  await mustSend(conn, "PumpSwap buy (v1)", await PUMP_AMM_SDK.buyQuoteInput(st, bn(SOL(5)), 5, { v2: false }), [trader]);
  const collectWsolIx = await OFFLINE_PUMP_AMM_PROGRAM.methods
    .collectCoinCreatorFee()
    .accountsPartial({ coinCreator: inbox, coinCreatorTokenAccount: inboxWsol, quoteMint: WSOL, quoteTokenProgram: TOKEN_PROGRAM_ID })
    .instruction();
  await mustSend(
    conn,
    "AMM sweep + collect_coin_creator_fee (wrapped SOL to the inbox's token account)",
    [
      await amm.sweepCreatorFeeInstruction(poolKey, cranker.publicKey),
      createAssociatedTokenAccountIdempotentInstruction(cranker.publicKey, inboxWsol, inbox, WSOL, TOKEN_PROGRAM_ID),
      collectWsolIx,
    ],
    [cranker],
  );
  const wsol = await tokenBalance(conn, inboxWsol);
  assert.ok(wsol > 0n, "wrapped SOL waiting in the inbox's token account");
  const unwrapIx = (account: PublicKey) =>
    m.unwrapQuote().accountsPartial({ vault: vaultPda(mint), inbox, inboxQuoteAccount: account, quoteTokenProgram: TOKEN_PROGRAM_ID, bondingCurve: bondingCurvePdaOf(mint) }).instruction();
  await mustSend(conn, "attacker wraps", [createAssociatedTokenAccountIdempotentInstruction(attacker.publicKey, ata(WSOL, attacker.publicKey, TOKEN_PROGRAM_ID), attacker.publicKey, WSOL, TOKEN_PROGRAM_ID)], [attacker]);
  await expectFail(conn, "unwrap_quote on somebody else's account", [await unwrapIx(ata(WSOL, attacker.publicKey, TOKEN_PROGRAM_ID))], [attacker], /ConstraintTokenOwner/);
  const vu0 = await fetchVault(mint);
  const iu0 = await bal(conn, inbox);
  await mustSend(conn, "unwrap_quote", [await unwrapIx(inboxWsol)], [cranker]);
  const iu1 = await bal(conn, inbox);
  const vu1 = await fetchVault(mint);
  assert.ok(iu1 - iu0 >= wsol, "inbox received the unwrapped SOL");
  const expU = expectedSplit(iu1 - INBOX_RESERVE - accounted(vu0), vu0);
  assert.equal(big(vu1.buybackAmount) - big(vu0.buybackAmount), expU.buyback);
  assert.equal(big(vu1.teamOwed[0]) - big(vu0.teamOwed[0]), expU.creator);
  assert.equal(big(vu1.rewardsAmount) - big(vu0.rewardsAmount), expU.holders);
  assert.equal(await conn.getAccountInfo(inboxWsol), null);
  console.log(`      unwrap_quote: ${wsol} wrapped lamports of AMM creator fees booked into the buckets`);

  // the other buckets still pay out after graduation
  await mustSend(conn, "pay_creator (G)", [await m.payTeamMember(0, false).accountsPartial({ vault: vaultPda(mint), inbox, memberWallet: creatorWallet.publicKey, systemProgram: SystemProgram.programId, payer: null, inboxQuoteAccount: null, quoteMint: null, memberTokenAccount: null, quoteTokenProgram: null, associatedTokenProgram: null }).instruction()], [cranker]);
  await assertSolvent(mint);
  mintGKey = mint;
});

test("platform governance: treasury, claim window, time-locked rewards authority, guardian hand-over, two-step admin", async () => {
  const ix = updatePlatformIx;
  const fetchP = () => acc.platform.fetch(platformPda());

  // treasury: takes effect at once, and pay_platform follows it
  const newTreasury = Keypair.generate().publicKey;
  await expectFail(conn, "treasury = default key", [await ix({ treasury: PublicKey.default }, admin.publicKey)], [admin], /InvalidAddress/);
  await mustSend(conn, "change treasury", [await ix({ treasury: newTreasury }, admin.publicKey)], [admin]);
  assert.equal((await fetchP()).treasury.toBase58(), newTreasury.toBase58());
  const mint = mintGKey!;
  const base = { vault: vaultPda(mint), inbox: inboxPda(mint), systemProgram: SystemProgram.programId, platform: platformPda() };
  const owed = big((await fetchVault(mint)).platformAmount);
  assert.ok(owed > 0n);
  await expectFail(conn, "pay_platform to the old treasury", [await m.payPlatform().accountsPartial({ ...base, treasury, inboxQuoteAccount: null, quoteMint: null, treasuryTokenAccount: null, quoteTokenProgram: null }).instruction()], [cranker], /WrongRecipient/);
  await mustSend(conn, "pay_platform to the new treasury", [await m.payPlatform().accountsPartial({ ...base, treasury: newTreasury, inboxQuoteAccount: null, quoteMint: null, treasuryTokenAccount: null, quoteTokenProgram: null }).instruction()], [cranker]);
  assert.equal(await bal(conn, newTreasury), owed);

  // minimum claim window: movable above the hard floor only
  await expectFail(conn, "claim window below the hard floor", [await ix({ minClaimWindowSecs: bn(MIN_CLAIM_WINDOW - 1) }, admin.publicKey)], [admin], /ClaimWindowTooShort/);
  await expectFail(conn, "claim window above a year", [await ix({ minClaimWindowSecs: bn(366 * 86400) }, admin.publicKey)], [admin], /InvalidEpochParams/);
  await mustSend(conn, "raise the minimum claim window", [await ix({ minClaimWindowSecs: bn(60) }, admin.publicKey)], [admin]);
  assert.equal(Number((await fetchP()).minClaimWindowSecs.toString()), 60);
  const vaultA = vaultPda(mintA.publicKey);
  const postIx = async (signer: PublicKey, window: number) => {
    const id = Number((await fetchVault(mintA.publicKey)).nextEpoch.toString());
    const ep = epochPda(vaultA, id);
    const leaf: RewardLeaf = { index: 0, holder: holders[0].publicKey, amount: 1_000_000n };
    return m
      .postRewardsEpoch(buildTree(ep, [leaf]).root, bn(1_000_000n), 1, bn(window), NO_COMMITMENT, bn(0))
      .accountsPartial({ rewardsAuthority: signer, platform: platformPda(), vault: vaultA, epoch: ep, systemProgram: SystemProgram.programId })
      .instruction();
  };
  await expectFail(conn, "epoch with a window below the new platform minimum", [await postIx(rewardsAuthority.publicKey, 59)], [rewardsAuthority], /ClaimWindowTooShort/);

  // rewards authority: propose -> time lock -> apply
  const newRewards = Keypair.generate();
  await airdrop(conn, newRewards.publicKey, 5);
  await expectFail(conn, "propose the guardian as rewards authority", [await ix({ rewardsAuthority: guardian.publicKey }, admin.publicKey)], [admin], /InvalidAddress/);
  const prop = await mustSend(conn, "propose a new rewards authority", [await ix({ rewardsAuthority: newRewards.publicKey }, admin.publicKey)], [admin]);
  let p = await fetchP();
  const proposedAt = (await conn.getBlockTime(prop.slot!))!;
  assert.equal(p.rewardsAuthority.toBase58(), rewardsAuthority.publicKey.toBase58(), "not replaced yet");
  assert.equal(p.pendingRewardsAuthority.toBase58(), newRewards.publicKey.toBase58());
  assert.equal(Number(p.rewardsAuthorityEffectiveAt.toString()), proposedAt + AUTHORITY_TIMELOCK);
  const applyIx = () => m.applyRewardsAuthority().accountsPartial({ platform: platformPda() }).instruction();
  await expectFail(conn, "apply before the time lock", [await applyIx()], [cranker], /TimelockNotElapsed/);
  await expectFail(conn, "pending authority posts", [await postIx(newRewards.publicKey, 60)], [newRewards], /NotRewardsAuthority/);
  await waitUntilChainTime(conn, proposedAt + AUTHORITY_TIMELOCK);
  await mustSend(conn, "apply_rewards_authority (permissionless)", [await applyIx()], [cranker]);
  p = await fetchP();
  assert.equal(p.rewardsAuthority.toBase58(), newRewards.publicKey.toBase58());
  assert.equal(p.pendingRewardsAuthority.toBase58(), PublicKey.default.toBase58());
  await expectFail(conn, "old rewards authority posts", [await postIx(rewardsAuthority.publicKey, 60)], [rewardsAuthority], /NotRewardsAuthority/);
  await mustSend(conn, "new rewards authority posts", [await postIx(newRewards.publicKey, 60)], [newRewards]);

  // guardian: only the guardian hands the role over, and the new key must sign
  const newGuardian = Keypair.generate();
  const setGuardianIx = (signer: PublicKey, to: PublicKey) => m.setGuardian().accountsPartial({ guardian: signer, newGuardian: to, platform: platformPda() }).instruction();
  await expectFail(conn, "admin replaces the guardian", [await setGuardianIx(admin.publicKey, newGuardian.publicKey)], [admin, newGuardian], /NotGuardian/);
  await expectFail(conn, "guardian role handed to the admin", [await setGuardianIx(guardian.publicKey, admin.publicKey)], [guardian, admin], /InvalidAddress/);
  await expectFail(conn, "guardian role handed to the rewards authority", [await setGuardianIx(guardian.publicKey, newRewards.publicKey)], [guardian, newRewards], /InvalidAddress/);
  await mustSend(conn, "set_guardian", [await setGuardianIx(guardian.publicKey, newGuardian.publicKey)], [guardian, newGuardian]);
  assert.equal((await fetchP()).guardian.toBase58(), newGuardian.publicKey.toBase58());
  await expectFail(conn, "old guardian acts", [await setGuardianIx(guardian.publicKey, guardian.publicKey)], [guardian], /NotGuardian/);

  // admin: two steps
  const newAdmin = Keypair.generate();
  await airdrop(conn, newAdmin.publicKey, 5);
  const acceptIx = (signer: PublicKey) => m.acceptAdmin().accountsPartial({ pendingAdmin: signer, platform: platformPda() }).instruction();
  await expectFail(conn, "accept with no transfer pending", [await acceptIx(attacker.publicKey)], [attacker], /NotPendingAdmin/);
  await mustSend(conn, "propose a new admin", [await ix({ newAdmin: newAdmin.publicKey }, admin.publicKey)], [admin]);
  p = await fetchP();
  assert.equal(p.admin.toBase58(), admin.publicKey.toBase58(), "the admin does not change until the new key accepts");
  assert.equal(p.pendingAdmin.toBase58(), newAdmin.publicKey.toBase58());
  await expectFail(conn, "accept by somebody else", [await acceptIx(attacker.publicKey)], [attacker], /NotPendingAdmin/);
  await expectFail(conn, "pending admin acts as admin", [await ix({ platformFeeBps: 0 }, newAdmin.publicKey)], [newAdmin], /NotPlatformAdmin/);
  // a typo can be corrected: the current admin is still in charge and withdraws the proposal
  await mustSend(conn, "withdraw the proposal", [await ix({ newAdmin: PublicKey.default }, admin.publicKey)], [admin]);
  await expectFail(conn, "accept a withdrawn proposal", [await acceptIx(newAdmin.publicKey)], [newAdmin], /NotPendingAdmin/);
  await mustSend(conn, "propose again", [await ix({ newAdmin: newAdmin.publicKey }, admin.publicKey)], [admin]);
  await mustSend(conn, "accept_admin", [await acceptIx(newAdmin.publicKey)], [newAdmin]);
  p = await fetchP();
  assert.equal(p.admin.toBase58(), newAdmin.publicKey.toBase58());
  assert.equal(p.pendingAdmin.toBase58(), PublicKey.default.toBase58());
  await expectFail(conn, "old admin acts", [await ix({ platformFeeBps: 0 }, admin.publicKey)], [admin], /NotPlatformAdmin/);
  await mustSend(conn, "new admin acts", [await ix({ platformFeeBps: 150 }, newAdmin.publicKey)], [newAdmin]);
  assert.equal((await fetchP()).platformFeeBps, 150);
  assert.equal((await fetchVault(mintA.publicKey)).platformFeeBps, 200, "existing vaults keep their snapshot");
});

test("dev lock: fully released once the schedule ends", async () => {
  const mint = mintA.publicKey;
  await waitUntilChainTime(conn, devBuyTsA + DEV_CLIFF + DEV_VESTING + 1);
  await mustSend(conn, "release_dev_tokens (final)", [await releaseIx(mint, ata(mint, creatorWallet.publicKey))], [cranker]);
  assert.equal(await tokenBalance(conn, ata(mint, creatorWallet.publicKey)), devLockedA, "creator received every locked token");
  assert.equal(await tokenBalance(conn, devLockPda(mint)), 0n);
  const v = await fetchVault(mint);
  assert.equal(big(v.devReleasedTokens), devLockedA);
  await expectFail(conn, "release when nothing is left", [await releaseIx(mint, ata(mint, creatorWallet.publicKey))], [cranker], /NothingVested/);
});
