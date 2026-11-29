// Shared set-up for the version 2 test files (everything except vault.test.ts).
// They run on one fresh validator (scripts/test-vault.sh, group "v2") and
// share one platform, initialised here with keys kept under .keys/.
// LOCAL VALIDATOR ONLY: helpers.localConnection refuses anything else.
import * as anchor from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  GLOBAL_PDA,
  OnlinePumpSdk,
  PUMP_SDK,
  canonicalPumpPoolPdaWithQuote,
  creatorVaultPda,
  getPumpAmmProgram,
  getPumpProgram,
} from "@pump-fun/pump-sdk";
import BN from "bn.js";
import fs from "node:fs";
import path from "node:path";
import { keccak_256 } from "@noble/hashes/sha3";
import {
  KEYS_DIR,
  PROGRAM_ID,
  PUMP_AMM_PROGRAM_ID,
  PUMP_FEE_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  SOL_SEED,
  USDC,
  WSOL,
  airdrop,
  asRemaining,
  bal,
  bondingCurveOf,
  devLockPda,
  fetchPumpFees,
  impactCapCenti,
  capCreatorShare,
  inboxPda,
  loadKeypair,
  localConnection,
  makeProgram,
  milestonesPda,
  min,
  minOutFloor,
  mustSend,
  parseEvents,
  platformPda,
  programDataPda,
  send,
  sleep,
  tokenBalance,
  vaultPda,
} from "./helpers";

export const conn = localConnection();
export const admin = loadKeypair("bop-admin");
export const program = makeProgram(conn, admin);
export const m = program.methods as any;
export const acc = program.account as any;
export const bn = (n: bigint | number) => new BN(n.toString());
export const big = (b: any) => BigInt(b.toString());
export const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
export const USD = (n: number) => BigInt(Math.round(n * 1e6));
export const ZERO32 = Array(32).fill(0);
export const DOGE = new PublicKey("DoGEV7LASBkQbibMc5k5vKnTZoMg423GpJ5QtJEGfm7R"); // quote-control fixture, SPL Token
export const eventOf = (logs: string[] | undefined, name: string): any =>
  parseEvents(program, logs ?? []).find((e) => e.name.toLowerCase() === name.toLowerCase());
export const eventsOf = (logs: string[] | undefined, name: string): any[] =>
  parseEvents(program, logs ?? []).filter((e) => e.name.toLowerCase() === name.toLowerCase());

/** A key kept under .keys/ so every version 2 test file sees the same platform roles. */
export function namedKey(name: string): Keypair {
  const file = path.join(KEYS_DIR, `${name}.json`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return loadKeypair(name);
}
export const rewardsAuthority = namedKey("test-v2-rewards");
export const guardian = namedKey("test-v2-guardian");
export const treasuryKp = namedKey("test-v2-treasury");
/** Local mint authority of the USDC and quote-control fixtures, and pump.fun's patched admin. */
export const pumpAdmin = loadKeypair("spike-payer");
export const cranker = Keypair.generate();
export const trader = Keypair.generate();
export const launcher = Keypair.generate();

export const CLAIM_DELAY = 6;
export const MIN_CLAIM_WINDOW = 5;
export const INTERVAL_SECS = 2;
export const CONFIRM_SECS = 24; // 12 intervals in the test build

/** Initialises the platform once (fee 100 bps, every quote kind on) and funds the shared wallets. */
export async function setupPlatform() {
  for (const k of [admin, cranker, launcher, rewardsAuthority, guardian, pumpAdmin]) {
    if ((await bal(conn, k.publicKey)) < SOL(50)) await airdrop(conn, k.publicKey, 100);
  }
  await airdrop(conn, trader.publicKey, 2000);
  if (!(await conn.getAccountInfo(platformPda()))) {
    await mustSend(
      conn,
      "initialize_platform",
      [
        await m
          .initializePlatform({
            admin: admin.publicKey,
            guardian: guardian.publicKey,
            treasury: treasuryKp.publicKey,
            rewardsAuthority: rewardsAuthority.publicKey,
            platformFeeBps: 100,
            minClaimWindowSecs: bn(MIN_CLAIM_WINDOW),
          })
          .accountsPartial({ upgradeAuthority: admin.publicKey, platform: platformPda(), program: PROGRAM_ID, programData: programDataPda(), systemProgram: SystemProgram.programId })
          .instruction(),
        await setKindsIx(0b1111),
      ],
      [admin],
    );
  }
}
export const setKindsIx = (kinds: number) =>
  m
    .updatePlatform({ newAdmin: null, treasury: null, rewardsAuthority: null, platformFeeBps: null, minClaimWindowSecs: null, allowedQuoteKinds: kinds })
    .accountsPartial({ admin: admin.publicKey, platform: platformPda() })
    .instruction();

// ---- quotes ------------------------------------------------------------------
export interface Quote {
  kind: number;
  mint: PublicKey;
  program: PublicKey;
}
export const Q_SOL: Quote = { kind: 0, mint: WSOL, program: TOKEN_PROGRAM_ID };
export const Q_USDC: Quote = { kind: 1, mint: USDC, program: TOKEN_PROGRAM_ID };
export const Q_DOGE: Quote = { kind: 2, mint: DOGE, program: TOKEN_PROGRAM_ID };
export const ata = (mint: PublicKey, owner: PublicKey, tokenProgram: PublicKey = TOKEN_2022_PROGRAM_ID) =>
  getAssociatedTokenAddressSync(mint, owner, true, tokenProgram);
export const createAta = (payer: PublicKey, mint: PublicKey, owner: PublicKey, tokenProgram: PublicKey = TOKEN_2022_PROGRAM_ID) =>
  createAssociatedTokenAccountIdempotentInstruction(payer, ata(mint, owner, tokenProgram), owner, mint, tokenProgram);
/** Mints test quote tokens (the fixtures' mint authority is the local key spike-payer). */
export async function mintQuote(q: Quote, to: PublicKey, amount: bigint) {
  await mustSend(conn, "mint test quote", [createAta(pumpAdmin.publicKey, q.mint, to, q.program), createMintToInstruction(q.mint, ata(q.mint, to, q.program), pumpAdmin.publicKey, amount, [], q.program)], [pumpAdmin]);
}
/** What the vault holds in its quote: lamports above the reserve, or the inbox quote account. */
export async function vaultHeld(mint: PublicKey, q: Quote): Promise<bigint> {
  return q.kind === 0 ? (await bal(conn, inboxPda(mint))) - 890_880n : tokenBalance(conn, ata(q.mint, inboxPda(mint), q.program));
}
export const fetchVault = (mint: PublicKey) => acc.vault.fetch(vaultPda(mint));
export const fetchMs = (mint: PublicKey) => acc.milestones.fetch(milestonesPda(mint));
export function accounted(v: any): bigint {
  return (
    big(v.buybackAmount) + big(v.rewardsAmount) + big(v.rewardsReservedAmount) + big(v.platformAmount) + big(v.devBuyPendingAmount) + big(v.reserveAmount) +
    (v.teamOwed as any[]).reduce((a, x) => a + big(x), 0n)
  );
}
export async function assertSolvent(mint: PublicKey, q: Quote) {
  const v = await fetchVault(mint);
  const have = await vaultHeld(mint, q);
  if (have < accounted(v)) throw new Error(`vault holds ${have} < accounted ${accounted(v)}`);
}

// ---- rules and launch ----------------------------------------------------------
export interface Split {
  buybackBps: number;
  holdersBps: number;
  creatorBps: number;
  reserveBps: number;
}
export const split = (buybackBps: number, holdersBps: number, creatorBps: number, reserveBps = 0): Split => ({ buybackBps, holdersBps, creatorBps, reserveBps });
export interface RulesOpt {
  creatorWallet?: PublicKey;
  splits?: [Split, Split];
  team?: { wallet: PublicKey; bps: number }[];
  buybackMaxSpend?: bigint;
  buybackMinIntervalSecs?: number;
  buybackMaxSlippageBps?: number;
  loyaltyMode?: number;
  loyaltyBoostBps?: number;
  loyaltyLookbackSecs?: number;
  minEligibleBalance?: bigint;
  reserveDeadlineTs?: number;
  /** F1: 0 = no stall fallback (the default). */
  rewardsStallSecs?: number;
  lock?: boolean;
}
export const defaultTeamWallet = Keypair.generate();
export function rulesOf(o: RulesOpt = {}) {
  const team = o.team ?? [{ wallet: defaultTeamWallet.publicKey, bps: 10_000 }];
  return {
    args: {
      creatorWallet: o.creatorWallet ?? defaultTeamWallet.publicKey,
      splits: o.splits ?? [split(5000, 3000, 2000), split(5000, 3000, 2000)],
      teamBps: team.map((t) => t.bps),
      buybackMaxSpend: bn(o.buybackMaxSpend ?? SOL(1)),
      buybackMinIntervalSecs: bn(o.buybackMinIntervalSecs ?? 10),
      buybackMaxSlippageBps: o.buybackMaxSlippageBps ?? 500,
      loyaltyMode: o.loyaltyMode ?? 0,
      loyaltyBoostBps: o.loyaltyBoostBps ?? 0,
      loyaltyLookbackSecs: bn(o.loyaltyLookbackSecs ?? 0),
      minEligibleBalance: bn(o.minEligibleBalance ?? 0n),
      reserveDeadlineTs: bn(o.reserveDeadlineTs ?? 0),
      // Version 3, off unless a test asks for it: with this at 0 the rule set
      // is the one version 2 sent.
      rewardsStallSecs: o.rewardsStallSecs ?? 0,
      lock: o.lock ?? false,
    },
    remaining: asRemaining(team.map((t) => t.wallet)),
  };
}
export const updateRulesIx = (mint: PublicKey, authority: PublicKey, o: RulesOpt) => {
  const r = rulesOf(o);
  return m.updateRules(r.args).accountsPartial({ authority, vault: vaultPda(mint) }).remainingAccounts(r.remaining).instruction();
};
export interface MilestoneOpt {
  threshold: bigint;
  reserveReleaseBps?: number;
  devReleaseBps?: number;
}
export interface LaunchOpt {
  quote?: Quote;
  rules?: RulesOpt;
  devBuy?: bigint;
  devCliffSecs?: number;
  devVestingSecs?: number;
  milestones?: MilestoneOpt[];
  confirmSecs?: number;
  launcher?: Keypair;
  /** pump.fun creator fee rate (custom pairs only). */
  creatorFeeBps?: number;
  /** "activate" (default without a dev buy), "devbuy" (default with one) or "none". */
  bind?: "activate" | "devbuy" | "none";
  seedRange?: [bigint, bigint];
  maxTokensOut?: bigint;
  // ---- version 3. All off by default, so every version 2 test sends the
  //      arguments version 2 sent, plus three zeros. ----
  /** F3: slots of the early-buy window (0 = no rule). */
  sniperWindowSlots?: number;
  /** F6: 0 = the dev lock's clock starts at the dev buy, 1 = at graduation. */
  devVestStart?: number;
  /** F5: seconds the creator's fee share is held (0 = no hold). */
  trialSecs?: number;
  /**
   * F7: instructions to run before init_vault in the same transaction, which
   * is where `register_held_share` goes (it must precede the vault and it
   * needs the same two signers).
   */
  before?: TransactionInstruction[];
  /**
   * The coin's mint keypair, when the test has to know the mint before the
   * launch (to derive a held share's address, say). A fresh one otherwise.
   */
  mintKp?: Keypair;
}
export function initVaultIx(mint: PublicKey, o: LaunchOpt = {}): Promise<TransactionInstruction> {
  const q = o.quote ?? Q_SOL;
  const who = (o.launcher ?? launcher).publicKey;
  const r = rulesOf(o.rules);
  const ms = o.milestones ?? [];
  return m
    .initVault({
      rules: r.args,
      maxPlatformFeeBps: 1000,
      quoteKind: q.kind,
      devBuyAmount: bn(o.devBuy ?? 0n),
      devCliffSecs: bn(o.devCliffSecs ?? 0),
      devVestingSecs: bn(o.devVestingSecs ?? 0),
      milestones: ms.map((x) => ({ threshold: bn(x.threshold), reserveReleaseBps: x.reserveReleaseBps ?? 0, devReleaseBps: x.devReleaseBps ?? 0 })),
      milestoneConfirmSecs: bn(ms.length ? (o.confirmSecs ?? CONFIRM_SECS) : 0),
      sniperWindowSlots: o.sniperWindowSlots ?? 0,
      devVestStart: o.devVestStart ?? 0,
      trialSecs: o.trialSecs ?? 0,
    })
    .accountsPartial({
      launcher: who,
      mint,
      platform: platformPda(),
      vault: vaultPda(mint),
      inbox: inboxPda(mint),
      bondingCurve: bondingCurveOf(mint),
      milestones: ms.length ? milestonesPda(mint) : null,
      quoteMint: q.mint,
      quoteTokenProgram: q.kind === 0 ? null : q.program,
      inboxQuoteAccount: q.kind === 0 ? null : ata(q.mint, inboxPda(mint), q.program),
      launcherQuoteAccount: q.kind === 0 || !o.devBuy ? null : ata(q.mint, who, q.program),
      associatedTokenProgram: q.kind === 0 ? null : ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .remainingAccounts(r.remaining)
    .instruction();
}
export function createV2Ix(mint: PublicKey, user: PublicKey, q: Quote = Q_SOL, over: Record<string, any> = {}) {
  return PUMP_SDK.createV2Instruction({
    mint,
    name: "Vault Test Coin",
    symbol: "VTEST",
    uri: "https://example.invalid/vault-test.json",
    creator: inboxPda(mint),
    user,
    mayhemMode: false,
    ...(q.kind === 0 ? {} : { quoteMint: q.mint, quoteTokenProgram: q.program }),
    ...over,
  } as any);
}
/** The seed pump.fun gives a new curve for this quote (read from a throwaway simulation is overkill: read it after create). */
export async function curveOf(mint: PublicKey) {
  const info = await conn.getAccountInfo(bondingCurveOf(mint), "confirmed");
  if (!info) throw new Error("no curve");
  const d = info.data;
  return {
    virtualToken: d.readBigUInt64LE(8),
    virtualQuote: d.readBigUInt64LE(16),
    realToken: d.readBigUInt64LE(24),
    realQuote: d.readBigUInt64LE(32),
    complete: d[48] !== 0,
    creator: new PublicKey(d.subarray(49, 81)),
    creatorFeeBps: d.length >= 123 ? d.readBigUInt64LE(115) : 0n,
    isHolderReward: d.length > 124 ? d[124] !== 0 : false,
    seed: d.length >= 150 ? d.readBigUInt64LE(142) : 0n,
  };
}
export const quoteCurveOf = (q: Quote) => (q.kind === 3 ? bondingCurveOf(q.mint) : null);
/**
 * activate. On a custom pair (kinds 2 and 3) the vault authority must sign:
 * `authority` defaults to the shared launcher there (add it to the signers)
 * and to nobody on SOL and USDC coins.
 */
export const activateIx = (mint: PublicKey, q: Quote, minSeed: bigint, maxSeed: bigint, authority: PublicKey | null | undefined = undefined) =>
  m
    .activate(bn(minSeed), bn(maxSeed))
    .accountsPartial({
      vault: vaultPda(mint), inbox: inboxPda(mint), mint, bondingCurve: bondingCurveOf(mint), quoteMint: q.mint, quoteBondingCurve: quoteCurveOf(q),
      authority: authority === undefined ? (q.kind >= 2 ? launcher.publicKey : null) : authority,
    })
    .instruction();

/** Accounts shared by dev_buy and buyback_and_burn, from the instruction pump's SDK builds. */
export async function curveBuyAccounts(mint: PublicKey, q: Quote) {
  const inbox = inboxPda(mint);
  const ix = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
    user: inbox,
    mint,
    spendableQuoteIn: new BN(1),
    minTokensOut: new BN(1),
    ...(q.kind === 0 ? {} : { quoteMint: q.mint, quoteTokenProgram: q.program }),
  } as any);
  const k = ix.keys.map((x) => x.pubkey);
  return {
    vault: vaultPda(mint),
    inbox,
    mint,
    inboxTokenAccount: ata(mint, inbox),
    pumpGlobal: k[0],
    quoteMint: q.mint,
    bondingCurve: k[5],
    associatedBaseBondingCurve: k[6],
    associatedQuoteBondingCurve: k[7],
    inboxQuoteAccount: k[10],
    userVolumeAccumulator: k[11],
    pumpFeeConfig: k[12],
    buybackFeeRecipient: k[13],
    pumpEventAuthority: k[15],
    pumpProgram: PUMP_PROGRAM_ID,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
    quoteTokenProgram: q.program,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };
}
/** Token quote: the wallet of pump.fun's buyback fee recipient whose quote account is `recipientAta` (read live). */
export async function feeRecipientWallet(q: Quote, recipientAta: PublicKey, venue: "curve" | "pool") {
  if (q.kind === 0) return [];
  let list: PublicKey[];
  if (venue === "curve") list = ((await new OnlinePumpSdk(conn).fetchGlobal()) as any).buybackFeeRecipients;
  else {
    const amm = getPumpAmmProgram(conn);
    const gc: any = amm.coder.accounts.decode("globalConfig", (await conn.getAccountInfo(ammGlobalConfig()))!.data);
    list = gc.buybackFeeRecipients;
  }
  const w = list.find((x) => ata(q.mint, x, q.program).equals(recipientAta));
  return w ? asRemaining([w]) : [];
}
export async function devBuyIx(mint: PublicKey, q: Quote, minOut: bigint, maxOut: bigint, minSeed: bigint, maxSeed: bigint, authority = launcher.publicKey, hasMs = false) {
  const a = await curveBuyAccounts(mint, q);
  return m
    .devBuy(bn(minOut), bn(maxOut), bn(minSeed), bn(maxSeed))
    .accountsPartial({ ...a, authority, devLockTokenAccount: devLockPda(mint), quoteBondingCurve: quoteCurveOf(q), milestones: hasMs ? milestonesPda(mint) : null })
    .remainingAccounts(await feeRecipientWallet(q, a.buybackFeeRecipient, "curve"))
    .instruction();
}
export async function buybackIx(mint: PublicKey, q: Quote, spend: bigint, minOut: bigint, who = cranker.publicKey, withRecipient = true) {
  const a = await curveBuyAccounts(mint, q);
  return m
    .buybackAndBurn(bn(spend), bn(minOut))
    .accountsPartial({ ...a, cranker: who, pumpFeeProgram: PUMP_FEE_PROGRAM_ID })
    .remainingAccounts(withRecipient ? await feeRecipientWallet(q, a.buybackFeeRecipient, "curve") : [])
    .instruction();
}
export async function collectIx(mint: PublicKey, q: Quote, who = cranker.publicKey) {
  const inbox = inboxPda(mint);
  const sweep = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: who, mint, creator: inbox, quoteMint: q.mint, ...(q.kind === 0 ? {} : { quoteTokenProgram: q.program }) } as any);
  const k = sweep.keys.map((x) => x.pubkey);
  return m
    .collect()
    .accountsPartial({
      cranker: who,
      vault: vaultPda(mint),
      inbox,
      mint,
      pumpGlobal: k[1],
      quoteMint: q.mint,
      quoteTokenProgram: q.program,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      bondingCurve: k[7],
      associatedQuoteBondingCurve: k[8],
      creatorVault: creatorVaultPda(inbox),
      creatorVaultQuoteAccount: ata(q.mint, creatorVaultPda(inbox), q.program),
      inboxQuoteAccount: ata(q.mint, inbox, q.program),
      pumpEventAuthority: k[11],
      pumpProgram: PUMP_PROGRAM_ID,
    })
    .instruction();
}
export const syncIx = (mint: PublicKey, q: Quote) =>
  m
    .sync()
    .accountsPartial({ vault: vaultPda(mint), inbox: inboxPda(mint), bondingCurve: bondingCurveOf(mint), inboxQuoteAccount: q.kind === 0 ? null : ata(q.mint, inboxPda(mint), q.program) })
    .instruction();
export const latchIx = (mint: PublicKey, q: Quote) =>
  m
    .latchGraduation()
    .accountsPartial({ vault: vaultPda(mint), inbox: inboxPda(mint), bondingCurve: bondingCurveOf(mint), inboxQuoteAccount: q.kind === 0 ? null : ata(q.mint, inboxPda(mint), q.program) })
    .instruction();
export const noteIx = (mint: PublicKey) => m.noteCompletion().accountsPartial({ vault: vaultPda(mint), bondingCurve: bondingCurveOf(mint) }).instruction();
export const checkBindingIx = (mint: PublicKey, pool: PublicKey | null = null) => m.checkBinding().accountsPartial({ vault: vaultPda(mint), bondingCurve: bondingCurveOf(mint), pool }).instruction();
export const releaseReserveIx = (mint: PublicKey) => m.releaseReserve().accountsPartial({ vault: vaultPda(mint) }).instruction();
export const fireIx = (mint: PublicKey) => m.fireMilestone().accountsPartial({ vault: vaultPda(mint), milestones: milestonesPda(mint) }).instruction();

export function payTeamIx(mint: PublicKey, q: Quote, index: number, wallet: PublicKey, createIfMissing = false, payer = cranker.publicKey) {
  const inbox = inboxPda(mint);
  const token = q.kind !== 0;
  return m
    .payTeamMember(index, createIfMissing)
    .accountsPartial({
      vault: vaultPda(mint),
      inbox,
      memberWallet: wallet,
      systemProgram: SystemProgram.programId,
      payer: token ? payer : null,
      inboxQuoteAccount: token ? ata(q.mint, inbox, q.program) : null,
      quoteMint: token ? q.mint : null,
      memberTokenAccount: token ? ata(q.mint, wallet, q.program) : null,
      quoteTokenProgram: token ? q.program : null,
      associatedTokenProgram: token ? ASSOCIATED_TOKEN_PROGRAM_ID : null,
    })
    .instruction();
}
export function payPlatformIx(mint: PublicKey, q: Quote) {
  const inbox = inboxPda(mint);
  const token = q.kind !== 0;
  return m
    .payPlatform()
    .accountsPartial({
      platform: platformPda(),
      vault: vaultPda(mint),
      inbox,
      treasury: treasuryKp.publicKey,
      systemProgram: SystemProgram.programId,
      inboxQuoteAccount: token ? ata(q.mint, inbox, q.program) : null,
      quoteMint: token ? q.mint : null,
      treasuryTokenAccount: token ? ata(q.mint, treasuryKp.publicKey, q.program) : null,
      quoteTokenProgram: token ? q.program : null,
    })
    .instruction();
}

/**
 * Launches a coin through the vault: init_vault, pump.fun create_v2, then the
 * binding (dev_buy or activate), as separate local transactions. Returns the
 * mint keypair and the seed pump.fun gave the curve.
 */
export async function launch(o: LaunchOpt = {}) {
  const q = o.quote ?? Q_SOL;
  const who = o.launcher ?? launcher;
  const mintKp = o.mintKp ?? Keypair.generate();
  const mint = mintKp.publicKey;
  if (q.kind !== 0 && o.devBuy) await mintQuote(q, who.publicKey, o.devBuy);
  // `before` holds register_held_share, which must run before the vault
  // exists and needs the same two signers, so it rides in this transaction.
  await mustSend(conn, "init_vault", [...(o.before ?? []), await initVaultIx(mint, o)], [who, mintKp], 800_000);
  const over: Record<string, any> = o.creatorFeeBps !== undefined ? { creatorFeeBps: new BN(o.creatorFeeBps) } : {};
  await mustSend(conn, "create_v2", [await createV2Ix(mint, who.publicKey, q, over)], [who, mintKp], 800_000);
  const seed = (await curveOf(mint)).seed;
  const [lo, hi] = o.seedRange ?? [seed, seed];
  const bind = o.bind ?? (o.devBuy ? "devbuy" : "activate");
  if (bind === "devbuy") await mustSend(conn, "dev_buy", [await devBuyIx(mint, q, 1n, o.maxTokensOut ?? 0n, lo, hi, who.publicKey, !!o.milestones?.length)], [who], 800_000);
  else if (bind === "activate") await mustSend(conn, "activate", [await activateIx(mint, q, lo, hi, q.kind >= 2 ? who.publicKey : null)], q.kind >= 2 ? [cranker, who] : [cranker]);
  return { mintKp, mint, seed, q };
}

// ---- trading as an ordinary wallet ---------------------------------------------
export async function traderBuyCurve(mint: PublicKey, q: Quote, amount: bigint, who = trader) {
  // USDC and the quote-control fixture can be minted locally; a pump.fun coin as quote must already be held
  if (q.kind === 1 || q.kind === 2) await mintQuote(q, who.publicKey, amount);
  const ix = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
    user: who.publicKey,
    mint,
    spendableQuoteIn: bn(amount),
    minTokensOut: new BN(1),
    ...(q.kind === 0 ? {} : { quoteMint: q.mint, quoteTokenProgram: q.program }),
  } as any);
  const pre: TransactionInstruction[] = [createAta(who.publicKey, mint, who.publicKey)];
  if (q.kind !== 0) {
    const w = await feeRecipientWallet(q, ix.keys[13].pubkey, "curve");
    if (w.length) pre.push(createAta(who.publicKey, q.mint, w[0].pubkey, q.program));
  }
  return mustSend(conn, "trader curve buy", [...pre, ix], [who]);
}
export async function traderSellCurveIx(mint: PublicKey, q: Quote, tokens: bigint, who = trader) {
  return PUMP_SDK.getSellV3InstructionRaw({ user: who.publicKey, mint, amount: bn(tokens), quoteAmount: new BN(1), ...(q.kind === 0 ? {} : { quoteMint: q.mint, quoteTokenProgram: q.program }) } as any);
}
/** Buys until the curve is complete. `step` in quote units. */
export async function completeCurve(mint: PublicKey, q: Quote, step: bigint) {
  for (let i = 0; i < 40 && !(await curveOf(mint)).complete; i++) await traderBuyCurve(mint, q, step);
  if (!(await curveOf(mint)).complete) throw new Error("curve did not complete");
}
export async function migrate(mint: PublicKey, q: Quote) {
  const global: any = await new OnlinePumpSdk(conn).fetchGlobal();
  await mustSend(
    conn,
    "migrate_v2",
    [await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint, user: cranker.publicKey, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: q.program, ...(q.kind === 0 ? {} : { quoteMint: q.mint }) } as any)],
    [cranker],
    1_000_000,
  );
}

// ---- PumpSwap --------------------------------------------------------------------
const ammPda = (seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, PUMP_AMM_PROGRAM_ID)[0];
export const ammGlobalConfig = () => ammPda([Buffer.from("global_config")]);
export const ammEventAuthority = () => ammPda([Buffer.from("__event_authority")]);
export const ammVolumeAcc = (u: PublicKey) => ammPda([Buffer.from("user_volume_accumulator"), u.toBuffer()]);
export const feeConfigOf = (configProgram: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("fee_config"), configProgram.toBuffer()], PUMP_FEE_PROGRAM_ID)[0];
export const poolOf = (mint: PublicKey, q: Quote) => canonicalPumpPoolPdaWithQuote(mint, q.mint);
export async function poolState(mint: PublicKey, q: Quote) {
  const amm = getPumpAmmProgram(conn);
  const key = poolOf(mint, q);
  const info = await conn.getAccountInfo(key, "confirmed");
  if (!info) throw new Error("no pool");
  const p: any = amm.coder.accounts.decode("pool", info.data);
  const base = await tokenBalance(conn, p.poolBaseTokenAccount);
  const quoteVault = await tokenBalance(conn, p.poolQuoteTokenAccount);
  const quote = quoteVault + BigInt(p.virtualQuoteReserves.toString());
  return { key, p, base, quote, quoteVault, reading: (quote * 1_000_000_000_000_000n) / base, creatorFeeBps: BigInt(p.creatorFeeBps.toString()) };
}
async function ammRecipient(q: Quote) {
  const amm = getPumpAmmProgram(conn);
  const gc: any = amm.coder.accounts.decode("globalConfig", (await conn.getAccountInfo(ammGlobalConfig()))!.data);
  return (gc.buybackFeeRecipients as PublicKey[]).find((k) => !k.equals(PublicKey.default))!;
}
async function ammSwapAccounts(mint: PublicKey, q: Quote, user: PublicKey) {
  const s = await poolState(mint, q);
  return {
    pool: s.key,
    user,
    globalConfig: ammGlobalConfig(),
    baseMint: mint,
    quoteMint: q.mint,
    userBaseTokenAccount: ata(mint, user),
    userQuoteTokenAccount: ata(q.mint, user, q.program),
    poolBaseTokenAccount: s.p.poolBaseTokenAccount,
    poolQuoteTokenAccount: s.p.poolQuoteTokenAccount,
    baseTokenProgram: TOKEN_2022_PROGRAM_ID,
    quoteTokenProgram: q.program,
    userVolumeAccumulator: ammVolumeAcc(user),
    feeConfig: feeConfigOf(PUMP_AMM_PROGRAM_ID),
    buybackFeeRecipient: ata(q.mint, await ammRecipient(q), q.program),
  };
}
/** Token-quote pools only (the tests use USDC and custom pairs on the pool; SOL pools are covered by vault.test.ts). */
export async function poolBuyIxs(mint: PublicKey, q: Quote, quoteIn: bigint, who = trader) {
  const amm = getPumpAmmProgram(conn);
  return [
    createAta(who.publicKey, mint, who.publicKey),
    createAta(who.publicKey, q.mint, await ammRecipient(q), q.program),
    await amm.methods.buyExactQuoteInV2(bn(quoteIn), new BN(1)).accountsPartial(await ammSwapAccounts(mint, q, who.publicKey)).instruction(),
  ];
}
export async function traderBuyPool(mint: PublicKey, q: Quote, quoteIn: bigint, who = trader) {
  await mintQuote(q, who.publicKey, quoteIn);
  return mustSend(conn, "trader pool buy", await poolBuyIxs(mint, q, quoteIn, who), [who]);
}
export async function poolSellIx(mint: PublicKey, q: Quote, tokens: bigint, who = trader) {
  const amm = getPumpAmmProgram(conn);
  return amm.methods.sellV2(bn(tokens), new BN(1)).accountsPartial(await ammSwapAccounts(mint, q, who.publicKey)).instruction();
}
export async function collectAmmIx(mint: PublicKey, q: Quote, who = cranker.publicKey) {
  const inbox = inboxPda(mint);
  const s = await poolState(mint, q);
  const auth = ammPda([Buffer.from("creator_vault"), inbox.toBuffer()]);
  return m
    .collectAmm()
    .accountsPartial({
      cranker: who,
      vault: vaultPda(mint),
      inbox,
      quoteMint: q.mint,
      pool: s.key,
      poolQuoteTokenAccount: s.p.poolQuoteTokenAccount,
      ammGlobalConfig: ammGlobalConfig(),
      coinCreatorVaultAuthority: auth,
      coinCreatorVaultAta: ata(q.mint, auth, q.program),
      creatorVault: creatorVaultPda(inbox),
      creatorVaultQuoteAccount: ata(q.mint, creatorVaultPda(inbox), q.program),
      inboxQuoteAccount: ata(q.mint, inbox, q.program),
      ammEventAuthority: ammEventAuthority(),
      ammProgram: PUMP_AMM_PROGRAM_ID,
      pumpEventAuthority: PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], PUMP_PROGRAM_ID)[0],
      pumpProgram: PUMP_PROGRAM_ID,
      quoteTokenProgram: q.program,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}
export async function ammBuybackIx(mint: PublicKey, q: Quote, spend: bigint, minOut: bigint, who = cranker.publicKey) {
  const inbox = inboxPda(mint);
  const a = await ammSwapAccounts(mint, q, inbox);
  return m
    .buybackAndBurnAmm(bn(spend), bn(minOut))
    .accountsPartial({
      cranker: who,
      vault: vaultPda(mint),
      inbox,
      mint,
      inboxTokenAccount: ata(mint, inbox),
      inboxQuoteAccount: ata(q.mint, inbox, q.program),
      quoteMint: q.mint,
      pool: a.pool,
      poolBaseTokenAccount: a.poolBaseTokenAccount,
      poolQuoteTokenAccount: a.poolQuoteTokenAccount,
      ammGlobalConfig: a.globalConfig,
      userVolumeAccumulator: a.userVolumeAccumulator,
      ammFeeConfig: a.feeConfig,
      pumpFeeProgram: PUMP_FEE_PROGRAM_ID,
      buybackFeeRecipient: a.buybackFeeRecipient,
      ammEventAuthority: ammEventAuthority(),
      ammProgram: PUMP_AMM_PROGRAM_ID,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      quoteTokenProgram: q.program,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .remainingAccounts(await feeRecipientWallet(q, a.buybackFeeRecipient, "pool"))
    .instruction();
}

// ---- buyback plans (mirror of the program's bounds) ------------------------------
export async function curvePlan(mint: PublicKey, q: Quote) {
  const c = await curveOf(mint);
  const v = await fetchVault(mint);
  const fees = await fetchPumpFees(conn, cranker.publicKey, PUMP_PROGRAM_ID, (c.virtualQuote * 1_000_000_000_000_000n) / c.virtualToken, q.mint);
  const capCenti = impactCapCenti(fees, capCreatorShare(v), 50n, c.creatorFeeBps);
  const impactCap = (c.virtualQuote * capCenti) / 1_000_000n;
  const toComplete = (c.virtualQuote * c.realToken) / (c.virtualToken - c.realToken);
  const seed = big(v.seed);
  const maxSpend = q.kind === 0 ? big(v.buybackMaxSpend) : big(v.buybackMaxSpend) > seed / 3000n ? big(v.buybackMaxSpend) : seed / 3000n;
  const allowed = min(big(v.buybackAmount), maxSpend, impactCap, toComplete - 1n);
  const hi = c.creatorFeeBps > fees.creator ? c.creatorFeeBps : fees.creator;
  const feeForFloor = fees.lp + fees.protocol + hi;
  return { c, fees, capCenti, impactCap, allowed, feeForFloor, floor: (s: bigint) => minOutFloor(c, s, feeForFloor, BigInt(v.buybackMaxSlippageBps)) };
}
export async function poolPlan(mint: PublicKey, q: Quote) {
  const s = await poolState(mint, q);
  const v = await fetchVault(mint);
  const supply = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
  const fees = await fetchPumpFees(conn, cranker.publicKey, PUMP_AMM_PROGRAM_ID, (s.quote * supply) / s.base, q.mint);
  const capCenti = impactCapCenti(fees, capCreatorShare(v), 25n, s.creatorFeeBps);
  const impactCap = (s.quote * capCenti) / 1_000_000n;
  const seed = big(v.seed);
  const maxSpend = q.kind === 0 ? big(v.buybackMaxSpend) : big(v.buybackMaxSpend) > seed / 3000n ? big(v.buybackMaxSpend) : seed / 3000n;
  const allowed = min(big(v.buybackAmount), maxSpend, impactCap);
  const hi = s.creatorFeeBps > fees.creator ? s.creatorFeeBps : fees.creator;
  const feeForFloor = fees.lp + fees.protocol + hi;
  return { s, fees, capCenti, impactCap, allowed, feeForFloor, floor: (x: bigint) => minOutFloor({ virtualToken: s.base, virtualQuote: s.quote }, x, feeForFloor, BigInt(v.buybackMaxSlippageBps)) };
}

// ---- milestones --------------------------------------------------------------------
export async function observeIx(mint: PublicKey, q: Quote) {
  const complete = (await curveOf(mint)).complete;
  let pool: any = { pool: null, poolBaseTokenAccount: null, poolQuoteTokenAccount: null };
  if (complete) {
    const key = poolOf(mint, q);
    const info = await conn.getAccountInfo(key, "confirmed");
    if (info) {
      const p: any = getPumpAmmProgram(conn).coder.accounts.decode("pool", info.data);
      pool = { pool: key, poolBaseTokenAccount: p.poolBaseTokenAccount, poolQuoteTokenAccount: p.poolQuoteTokenAccount };
    } else pool = { pool: key, poolBaseTokenAccount: key, poolQuoteTokenAccount: key };
  }
  return m
    .observeMarket()
    .accountsPartial({
      vault: vaultPda(mint),
      milestones: milestonesPda(mint),
      bondingCurve: bondingCurveOf(mint),
      instructions: new PublicKey("Sysvar1nstructions1111111111111111111111111"),
      ...pool,
    })
    .instruction();
}
let observeNonce = 0;
/** One reading, alone in its transaction (a compute budget instruction is allowed). */
export async function observe(mint: PublicKey, q: Quote, who = cranker) {
  return send(conn, [await observeIx(mint, q)], [who], 200_000 + (observeNonce++ % 50_000));
}
/**
 * Sends readings every `everyMs` for `forMs` without waiting for each to
 * confirm (every transaction gets a distinct compute limit so none is a
 * duplicate), then waits for the last ones to land.
 */
export async function observeFor(mint: PublicKey, q: Quote, forMs: number, everyMs = 450, who = cranker) {
  const ix = await observeIx(mint, q);
  const end = Date.now() + forMs;
  let sent = 0;
  while (Date.now() < end) {
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 + (observeNonce++ % 50_000) }), ix);
    tx.feePayer = who.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    tx.sign(who);
    conn.sendRawTransaction(tx.serialize(), { skipPreflight: true }).catch(() => {});
    sent++;
    await sleep(everyMs);
  }
  await sleep(1500);
  return sent;
}

// ---- merkle epochs -----------------------------------------------------------------
export const sampleCommitment = (seed: Buffer, vault: PublicKey, index: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(index);
  return [...keccak_256(Buffer.concat([seed, vault.toBuffer(), b]))];
};
export const samplesAccounts = (mint: PublicKey) => ({ rewardsAuthority: rewardsAuthority.publicKey, platform: platformPda(), vault: vaultPda(mint) });
/** Commits and reveals one sampling period (4 slots in the test build). */
export async function revealOnePeriod(mint: PublicKey) {
  const v = await fetchVault(mint);
  const seed = Buffer.alloc(32, 7);
  const index = big(v.samplePeriodIndex) + 1n;
  await mustSend(conn, "commit_samples", [await m.commitSamples(sampleCommitment(seed, vaultPda(mint), index), bn(4)).accountsPartial(samplesAccounts(mint)).instruction()], [rewardsAuthority]);
  await waitPeriodEnd(mint);
  await mustSend(conn, "reveal_samples", [await m.revealSamples([...seed]).accountsPartial(samplesAccounts(mint)).instruction()], [rewardsAuthority]);
}
/** Waits until the chain is `extra` slots past the end of the vault's open sampling period (x `periods`). */
export async function waitPeriodEnd(mint: PublicKey, periods = 1n) {
  const v = await fetchVault(mint);
  const end = big(v.samplePeriodStartSlot) + periods * big(v.samplePeriodSlots);
  while (BigInt(await conn.getSlot("confirmed")) < end + 1n) await sleep(300);
}
/** Sends instructions exactly as given (no compute budget prefix); throws with logs on failure. */
export async function sendPlain(label: string, ixs: TransactionInstruction[], signers: Keypair[]) {
  const tx = new Transaction().add(...ixs);
  try {
    const sig = await anchor.web3.sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
    return (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))!;
  } catch (e: any) {
    throw new Error(`${label} failed: ${e?.message ?? e}\n${(e?.logs ?? []).slice(-15).join("\n")}`);
  }
}
/** pump.fun's takeover (admin_cto), signed by the local key that replaces pump.fun's admin on the test bed. */
export async function pumpTakeover(mint: PublicKey, o: { newCreator?: PublicKey; isHolderReward?: boolean; creatorFeeBps?: number }) {
  const ixs = await new OnlinePumpSdk(conn).adminCtoInstructions(mint, {
    ...(o.newCreator ? { newCreator: o.newCreator } : {}),
    ...(o.isHolderReward ? { isHolderReward: true } : {}),
    ...(o.creatorFeeBps !== undefined ? { creatorFeeBps: new BN(o.creatorFeeBps) } : {}),
    adminSetCreatorAuthority: pumpAdmin.publicKey,
  } as any);
  return sendPlain("pump.fun admin_cto", ixs, [pumpAdmin]);
}
export { anchor, getPumpAmmProgram, getPumpProgram, GLOBAL_PDA };
