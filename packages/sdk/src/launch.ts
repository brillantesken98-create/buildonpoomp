// Launch = init_vault (bop_vault) + create_v2 (pump.fun, creator = the vault's
// inbox PDA) + the binding (the locked dev buy, or activate), as unsigned v0
// transactions for a wallet and the mint keypair to sign in the browser.
import { Buffer } from "buffer";
import BN from "bn.js";
import {
  AddressLookupTableProgram,
  type AddressLookupTableAccount,
  ComputeBudgetProgram,
  type Connection,
  Keypair,
  PublicKey,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { getAccountLenForMint, unpackMint } from "@solana/spl-token";
import { OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";
import { PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import {
  CUSTOM_PAIR_RENT_PREPAY_LAMPORTS,
  DEFAULT_BUYBACK_MAX_SLIPPAGE_BPS,
  DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS,
  DEFAULT_BUYBACK_MIN_INTERVAL_SECS,
  FIXED_SUPPLY,
  INBOX_RESERVE_LAMPORTS,
  MAX_RESERVE_DEADLINE_SECS,
  MAX_TRANSACTION_BYTES,
  MIN_ELIGIBLE_BALANCE_FLOOR,
  MIN_RESERVE_DEADLINE_SECS,
  DEV_VEST_START,
  PUMP_PROGRAM_ID,
  QUOTE_CONTROL,
  QUOTE_PUMP_COIN,
  RENT_CUSHION_LAMPORTS,
  SEED_MAX_SPEND_DIVISOR,
  USDC_MINT,
} from "./constants.js";
import { fetchPumpFees } from "./fees.js";
import {
  activateInstruction,
  devBuyInstruction,
  initVaultInstruction,
  isHeldTeamMember,
  registerHeldShareInstruction,
  type Ctx,
  type MilestoneArgsInput,
  type SplitInput,
  type TeamMemberInput,
  type VaultRules,
} from "./instructions.js";
import { PUMP_FIELDS } from "./generated/pump-layout.js";
import {
  coinTextProblemMessage,
  curveMarketCap,
  gradCapOf,
  maxBig,
  maxDevBuy,
  milestoneFloors,
  minOutFloor,
  solToLamports,
  validateCoinText,
  validateDevLock,
  validateEarlyRule,
  validateLoyalty,
  validateMilestones,
  validateRules,
  validateTeam,
  validateTrial,
} from "./math.js";
import { validateHeldShare } from "./held.js";
import { ammGlobalConfigPda, bondingCurvePda, heldSharePda, inboxPda, milestonesPda, pumpGlobalPda, vaultPda } from "./pda.js";
import { getProgram } from "./program.js";
import { pumpBuyAccounts } from "./pump.js";
import { SOL_QUOTE, USDC_QUOTE, isCustomQuote, isSolQuote, type QuoteRef } from "./quote.js";
import { getPlatformState, isQuoteKindAllowed } from "./state.js";

export interface LaunchSplit {
  /** Share of creator fees (after the platform fee) that buys the coin back and burns it. Basis points. */
  buybackBurnBps: number;
  /** Share paid to eligible holders. */
  holderRewardsBps: number;
  /** Share paid to the team (see `team`). */
  creatorPayoutBps: number;
  /** F4: share set aside for burn milestones. SOL and USDC coins with at least one milestone only. Default 0. The four sum to 10000. */
  burnReserveBps?: number;
}
export interface LaunchRules {
  /** F1: the split while the coin is on its bonding curve. */
  bonding: LaunchSplit;
  /** F1: the split after graduation to PumpSwap. Default: the same as `bonding`. */
  graduated?: LaunchSplit;
  /**
   * F1 (version 3): seconds the holder-reward bucket may sit unpaid before
   * anyone may move it to buy and burn. Leave out or 0 for no fallback, which
   * is the default. Otherwise 14 to 365 days. The creator may still change it
   * while the vault is unlocked, and every change restarts the clock.
   */
  rewardsStallSeconds?: number;
  /** True locks every rule forever in the launch transaction. */
  locked: boolean;
}
export interface LaunchBuybackLimits {
  /** Most one buyback may spend, in quote units. Default 0.25 SOL for a SOL coin (minimum 0.01 SOL), seed / 3000 for a token quote. */
  maxSpend?: bigint;
  /** Least pause between two buybacks. Default 60, range 10 to 86400. */
  minIntervalSeconds?: number;
  /** Tolerance below the fee-adjusted spot quote. Default 300, range 50 to 1000. Can only be raised once locked. */
  maxSlippageBps?: number;
}
export interface LaunchDevBuy {
  /** Quote units the launcher deposits for the dev buy (lamports, USDC units, ...). */
  amount?: bigint;
  /** SOL coins: the same as a decimal SOL amount ("0.5" or 0.5). Give one of `amount` / `solAmount`. */
  solAmount?: number | string;
  /** Tolerance of the dev buy against the fresh curve's quote, basis points. */
  slippageBps: number;
  /** Nothing vests to the creator before this many seconds after the buy. */
  cliffSeconds: number;
  /** After the cliff the creator portion releases linearly over this many seconds (0 = all at once when the cliff ends). */
  vestSeconds: number;
  /** Most coins the dev buy may take (base units); 0 or omitted = no maximum. */
  maxTokensOut?: bigint;
  /**
   * F6 (version 3): when the cliff and vesting clock starts. "buy" (the
   * default, and what version 2 did) is the dev buy; "graduation" is the
   * graduation latch, which needs cliff plus vesting of at least 7 days and
   * means nothing vests at all until the coin graduates. Immutable.
   */
  vestStart?: "buy" | "graduation";
}
/** F2. Leave `loyalty` out for one-snapshot rewards (version 1 behaviour). */
export interface LaunchLoyalty {
  /** Extra weight for coins held without a break through the lookback: 0 to 10000 bps (at most +100%). */
  boostBps: number;
  /** 86400 to 2592000 (1 to 30 days). */
  lookbackSeconds: number;
}
export interface LaunchMilestone {
  /** Price x 1,000,000,000 coins, in quote units (lamports for SOL, 1e-6 USDC for USDC). Strictly ascending; the first at least 2 x the seed. */
  threshold: bigint;
  /** F4: share of all burn-reserve fees released to buybacks when this milestone fires. Default 0. */
  burnReserveReleaseBps?: number;
  /** F5: share of the locked dev tokens released to eligible holders, at most 2500. Needs a dev buy and a threshold at least 1.5 x the graduation market cap. Default 0. */
  devReleaseBps?: number;
}
export interface LaunchMilestones {
  /** How long readings must hold: a multiple of 300 seconds, 3600 to 604800; at least 21600 when any milestone releases dev tokens. */
  confirmSeconds: number;
  /** 1 to 8. */
  items: LaunchMilestone[];
  /** Only for a TEST build of the program (cargo feature `short-timelocks`), whose confirmation times are seconds: replaces the production limits the builder checks `confirmSeconds` against. Never set it for a real launch. */
  testLimits?: { intervalSecs: number; minConfirmSecs: number; minConfirmSecsDev: number; maxConfirmSecs: number };
}
export type LaunchQuote =
  | { kind: "sol" }
  | { kind: "usdc" }
  | {
      /** F7: a quote-control mint or another pump.fun coin. */
      kind: "custom";
      mint: PublicKey;
      /** pump.fun's creator fee rate for the coin, inside pump.fun's live limits (`getCreatorFeeLimits`). Omit for pump.fun's minimum. Ignored (and the launch plan says so) while pump.fun has per-coin rates switched off. */
      creatorFeeBps?: number;
      /** How far the seed pump.fun computes may differ from the one quoted when building, in percent, 0 to 20. Default 0 for a quote-control mint (its seed is fixed), 10 for a pump.fun coin. */
      seedTolerancePercent?: number;
    };

export interface BuildLaunchParams {
  /** RPC connection to the cluster to launch on. */
  connection: Connection;
  /** bop_vault program id on that cluster. */
  programId: PublicKey;
  /** Wallet that pays, signs and becomes the vault authority. */
  launcher: PublicKey;
  /** Public key of the fresh mint keypair. The keypair must sign the first transaction. */
  mint: PublicKey;
  name: string;
  symbol: string;
  /** Metadata JSON URI. */
  uri: string;
  /** Must be false: the vault refuses mayhem-mode coins. */
  mayhemMode: boolean;
  /** F6 / F7. Default SOL. */
  quote?: LaunchQuote;
  rules: LaunchRules;
  /** Receives the vested (creator) part of the locked dev buy, and the creator share of fees when `team` is left out. */
  creatorPayoutWallet: PublicKey;
  /** F3: 1 to 8 wallets sharing the creator share, basis points summing to 10000. Default: `creatorPayoutWallet` alone. */
  team?: TeamMemberInput[];
  buyback?: LaunchBuybackLimits;
  devBuy?: LaunchDevBuy;
  loyalty?: LaunchLoyalty;
  /** Coin base units a wallet must hold to count for rewards and dev-token releases: 10,000 to 1,000,000 coins. Required (default 10,000 coins) with `loyalty` or a dev-token milestone; default none otherwise. */
  minEligibleBalance?: bigint;
  /** F4 / F5. SOL and USDC coins only. */
  milestones?: LaunchMilestones;
  /** F4: unix seconds after which the whole burn reserve goes to buybacks. Required with a burn reserve share: 7 to 730 days from now. */
  reserveDeadline?: number;
  /**
   * F3 (version 3): bar the coins bought in the first `windowSlots` slots
   * after the create from holder rewards (1 to 150; leave out for no rule).
   * The program only records the number: the rule is applied by whoever posts
   * the rounds, which is why every page that names it says so.
   */
  earlyRule?: { windowSlots: number };
  /**
   * F5 (version 3): hold the creator's fee share for this many seconds before
   * the creator may collect it (3 to 90 days; leave out for off). Afterwards
   * there are 14 days to collect; miss them and the share goes to buy and
   * burn and the rules lock. SOL and USDC coins without dev-token milestones
   * only, because on the others nobody but the creator could start the clock.
   * The clock starts when the vault is bound, which is in the launch itself.
   */
  trial?: { seconds: number };
  /** Default: the platform fee in force when the transaction is built, so a later raise makes the launch fail instead of applying. */
  maxPlatformFeeBps?: number;
  /** The platform's lookup table(s). They shorten the transaction so more launches fit in one. */
  lookupTables?: AddressLookupTableAccount[];
  /** Default: fetched from `connection`. */
  recentBlockhash?: string;
  /** Default 600000 for the launch. */
  computeUnitLimit?: number;
  /** Priority fee; none by default. */
  computeUnitPriceMicroLamports?: number;
}

export interface LaunchTransaction {
  /** "launch": everything in one. "init-vault" then "create": the two-transaction shape. */
  label: "launch" | "init-vault" | "create";
  /** Unsigned. */
  transaction: VersionedTransaction;
  /** Keys that must sign it, fee payer first. */
  signers: PublicKey[];
  bytes: number;
}
export interface LaunchPlan {
  /** Send in order; wait for each to confirm before sending the next. The last one always ends with the binding, so a coin is never created without a bound vault. */
  transactions: LaunchTransaction[];
  /** True when everything is one transaction. */
  atomic: boolean;
  mint: PublicKey;
  vault: PublicKey;
  inbox: PublicKey;
  bondingCurve: PublicKey;
  /** Null when the launch has no milestones. */
  milestones: PublicKey | null;
  quote: QuoteRef;
  quoteDecimals: number;
  /** The curve's starting virtual quote reserves as read when building, and the range the binding accepts. */
  seed: bigint;
  seedRange: { min: bigint; max: bigint };
  /** Reading (price x 1e9 coins, quote units) of a fresh curve and at graduation, for showing milestones as multiples. */
  launchMarketCap: bigint;
  graduationMarketCap: bigint;
  /** "dev-buy" or "activate": how the vault is bound in the launch. */
  binding: "dev-buy" | "activate";
  /** Fee the vault will snapshot, as read when building. */
  platformFeeBps: number;
  maxPlatformFeeBps: number;
  /** The rules exactly as sent (defaults filled in): show these before signing. */
  rules: VaultRules;
  /**
   * The version 3 options exactly as sent, so a review screen's digest can
   * cover them. 0 means off for each, and all three off is the launch
   * version 2 sent.
   */
  extras: {
    /** F3. */
    sniperWindowSlots: number;
    /** F6: 0 the dev buy, 1 the graduation latch. */
    devVestStart: number;
    /** F5, seconds. */
    trialSecs: number;
    /** F7: the team slots held for a claim link, and the address each one waits on. */
    heldSlots: { slot: number; heldShare: PublicKey; claimKey: PublicKey; deadline: number }[];
  };
  milestoneTable: MilestoneArgsInput[];
  milestoneConfirmSeconds: number;
  devBuy: { amount: bigint; minTokensOut: bigint; maxTokensOut: bigint; expectedTokensBeforeFees: bigint; /** The most this curve takes without completing (P0.3). */ maxAmount: bigint } | null;
  /** Custom pairs: the creator fee rate sent to pump.fun (null = none sent: pump.fun's schedule or minimum applies) and the limits read on chain. */
  creatorFee: { sentBps: number | null; limits: CreatorFeeLimits } | null;
  cost: LaunchCost;
  recentBlockhash: string;
  /** Null when the caller supplied the blockhash. */
  lastValidBlockHeight: number | null;
}

function compile(payer: PublicKey, blockhash: string, ixs: TransactionInstruction[], tables: AddressLookupTableAccount[]): { tx: VersionedTransaction; bytes: number } {
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(tables);
  const tx = new VersionedTransaction(msg);
  let bytes = Number.POSITIVE_INFINITY;
  try {
    bytes = tx.serialize().length;
  } catch {
    // too large to serialize at all
  }
  return { tx, bytes };
}

function budget(limit: number, price: number | undefined): TransactionInstruction[] {
  const out = [ComputeBudgetProgram.setComputeUnitLimit({ units: limit })];
  if (price && price > 0) out.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }));
  return out;
}

export interface UnsignedTransactionParams {
  connection: Connection;
  payer: PublicKey;
  instructions: TransactionInstruction[];
  lookupTables?: AddressLookupTableAccount[];
  recentBlockhash?: string;
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
}
/** Wraps instructions into an unsigned v0 transaction (for claims, rule changes, cranks sent from a wallet). */
export async function buildUnsignedTransaction(p: UnsignedTransactionParams): Promise<{ transaction: VersionedTransaction; bytes: number; recentBlockhash: string; lastValidBlockHeight: number | null }> {
  let blockhash = p.recentBlockhash;
  let lastValidBlockHeight: number | null = null;
  if (!blockhash) {
    const bh = await p.connection.getLatestBlockhash("confirmed");
    blockhash = bh.blockhash;
    lastValidBlockHeight = bh.lastValidBlockHeight;
  }
  const pre = p.computeUnitLimit ? budget(p.computeUnitLimit, p.computeUnitPriceMicroLamports) : [];
  const { tx, bytes } = compile(p.payer, blockhash, [...pre, ...p.instructions], p.lookupTables ?? []);
  if (bytes > MAX_TRANSACTION_BYTES) throw new Error(`transaction is ${bytes} bytes, over the ${MAX_TRANSACTION_BYTES}-byte limit`);
  return { transaction: tx, bytes, recentBlockhash: blockhash, lastValidBlockHeight };
}

// ---- pump.fun state a launch depends on -------------------------------------------------
export interface CreatorFeeLimits {
  /** pump.fun's gate for per-coin creator rates on the curve. Off: every curve pays the schedule rate and a launch must not send a rate. */
  configurable: boolean;
  /** Lowest and highest rate `create_v2` accepts while the gate is on (basis points). */
  minBps: number;
  maxBps: number;
  /** PumpSwap's separate gate and ceiling: whether the rate carries over to the pool. */
  poolConfigurable: boolean;
  poolMaxBps: number;
}
/** pump.fun's live limits for the creator fee rate of a custom pair (the only case pump.fun lets the launcher choose it). */
export async function getCreatorFeeLimits(connection: Connection): Promise<CreatorFeeLimits> {
  const [g, gc] = await connection.getMultipleAccountsInfo([pumpGlobalPda(), ammGlobalConfigPda()], "confirmed");
  if (!g) throw new Error("pump.fun's Global account was not found on this cluster");
  const global = PUMP_SDK.decodeGlobal(g);
  // min_configurable_creator_fee_bps (pump-sdk 4.3.1 does not decode it); 30 at
  // creation today. A cluster whose Global is shorter than the field reads 0.
  const minOffset = PUMP_FIELDS.global.min_configurable_creator_fee_bps.offset;
  const minRaw = g.data.length >= minOffset + 8 ? Number(g.data.readBigUInt64LE(minOffset)) : 0;
  const amm = gc ? PUMP_AMM_SDK.decodeGlobalConfig(gc) : null;
  return {
    configurable: global.creatorFeeConfigurable,
    minBps: Math.max(minRaw, 1),
    maxBps: Number(global.maxConfigurableCreatorFeeBps.toString()),
    poolConfigurable: amm?.creatorFeeConfigurable ?? false,
    poolMaxBps: amm ? Number(amm.maxConfigurableCreatorFeeBps.toString()) : 0,
  };
}

export interface ResolvedLaunchQuote {
  quote: QuoteRef;
  decimals: number;
  /** `initial_virtual_quote_reserves` a curve created now gets. For a pump.fun coin it moves with that coin's price. */
  seed: bigint;
  /** Virtual and real token reserves of a fresh curve (the same for every quote). */
  initialVirtualToken: bigint;
  initialRealToken: bigint;
  /** What pump.fun's `create_v2` needs for a pump.fun-coin quote. */
  pumpQuoteAccounts: unknown | null;
  /** A pump.fun coin as quote: whether that coin has graduated (a quote coin still on its curve may never let the new coin graduate). */
  quoteCoinGraduated: boolean | null;
}
/** What pump.fun will give a coin launched on this quote right now. Throws when pump.fun does not accept the quote. */
export async function resolveLaunchQuote(connection: Connection, choice: LaunchQuote = { kind: "sol" }): Promise<ResolvedLaunchQuote> {
  const sdk = new OnlinePumpSdk(connection);
  const global = await sdk.fetchGlobal();
  const base = { initialVirtualToken: BigInt(global.initialVirtualTokenReserves.toString()), initialRealToken: BigInt(global.initialRealTokenReserves.toString()) };
  if (choice.kind === "sol") return { ...base, quote: SOL_QUOTE, decimals: 9, seed: BigInt(global.initialVirtualSolReserves.toString()), pumpQuoteAccounts: null, quoteCoinGraduated: null };
  const mint = choice.kind === "usdc" ? USDC_MINT : choice.mint;
  const r = await sdk.resolveQuoteMint(mint);
  const seed = BigInt(r.initialVirtualQuoteReserves.toString());
  if (choice.kind === "usdc") {
    if (r.source !== "global") throw new Error("pump.fun does not list USDC as a quote on this cluster");
    return { ...base, quote: USDC_QUOTE, decimals: r.decimals, seed, pumpQuoteAccounts: null, quoteCoinGraduated: null };
  }
  if (r.source === "quoteControl") return { ...base, quote: { kind: QUOTE_CONTROL, mint, tokenProgram: r.quoteTokenProgram }, decimals: r.decimals, seed, pumpQuoteAccounts: null, quoteCoinGraduated: null };
  if (r.source === "pumpCoin" && r.pumpQuote) {
    if (r.pumpQuote.depth > 1) throw new Error("the quote coin is itself priced in another pump.fun coin: the vault refuses such a pair");
    return { ...base, quote: { kind: QUOTE_PUMP_COIN, mint, tokenProgram: r.quoteTokenProgram }, decimals: r.decimals, seed, pumpQuoteAccounts: r.pumpQuote.accounts, quoteCoinGraduated: !!r.pumpQuote.curve.pool };
  }
  throw new Error("this mint is SOL or USDC on pump.fun: choose that pair instead of a custom pair");
}

/**
 * `min_tokens_out` of a dev buy on a fresh curve, and the fee-free quote it is
 * derived from. `amount` in quote units.
 *
 * Throws above `maxDevBuy`: `buy_exact_quote_in_v3` spends the whole budget
 * and completes the curve past its end (pump.fun's synthetic migration), and
 * the vault program refuses a dev buy that would do that
 * (`DevBuyCompletesCurve`), so the launch would revert.
 */
export async function quoteDevBuy(
  connection: Connection,
  p: { amount: bigint; slippageBps: number; payer: PublicKey; quote?: ResolvedLaunchQuote; creatorFeeBps?: number },
): Promise<{ minTokensOut: bigint; expectedTokensBeforeFees: bigint; feeBps: bigint; maxAmount: bigint }> {
  const q = p.quote ?? (await resolveLaunchQuote(connection));
  const virtualToken = q.initialVirtualToken;
  const fees = await fetchPumpFees(connection, { configProgram: PUMP_PROGRAM_ID, marketCap: curveMarketCap({ virtualToken, virtualQuote: q.seed }), payer: p.payer, quoteMint: q.quote.mint });
  // a custom pair charges its own creator rate when that is higher than the schedule's
  const feeBps = fees.lpBps + fees.protocolBps + maxBig(fees.creatorBps, BigInt(p.creatorFeeBps ?? 0));
  const maxAmount = maxDevBuy(q, feeBps);
  if (p.amount > maxAmount) throw new Error(`a dev buy of ${p.amount} would complete the bonding curve in the launch itself: the most this coin's curve takes is ${maxAmount}`);
  const minOut = minOutFloor(virtualToken, q.seed, p.amount, feeBps, BigInt(p.slippageBps));
  return { minTokensOut: minOut > 0n ? minOut : 1n, expectedTokensBeforeFees: minOutFloor(virtualToken, q.seed, p.amount, 0n, 0n), feeBps, maxAmount };
}

const toSplit = (s: LaunchSplit): SplitInput => ({ buybackBps: s.buybackBurnBps, holdersBps: s.holderRewardsBps, creatorBps: s.creatorPayoutBps, reserveBps: s.burnReserveBps ?? 0 });

/**
 * Builds the launch. One transaction when it fits in 1232 bytes
 * (init_vault + pump.fun create_v2 + dev_buy or activate), otherwise two:
 * "init-vault", then "create" (create_v2 + the binding). Both are signed by
 * the launcher and the mint keypair. Nothing is sent.
 */
export async function buildLaunchTransaction(p: BuildLaunchParams): Promise<LaunchPlan> {
  const { connection, programId, launcher, mint } = p;
  const ctx: Ctx = { connection, programId };
  if (p.mayhemMode) throw new Error("mayhem-mode coins are not supported: the vault program refuses to bind to them, so the coin's rules could never take effect");
  if (!p.name.trim() || !p.symbol.trim() || !p.uri.trim()) throw new Error("name, symbol and uri are required");
  const text = validateCoinText({ name: p.name, symbol: p.symbol, uri: p.uri });
  if (text.length) throw new Error(`invalid launch: ${text.map(coinTextProblemMessage).join("; ")}`);
  if (p.creatorPayoutWallet.equals(PublicKey.default)) throw new Error("creatorPayoutWallet must be a real address");

  const choice = p.quote ?? { kind: "sol" as const };
  const splits: [SplitInput, SplitInput] = [toSplit(p.rules.bonding), toSplit(p.rules.graduated ?? p.rules.bonding)];
  const team = p.team ?? [{ wallet: p.creatorPayoutWallet, bps: 10_000 }];
  const items: MilestoneArgsInput[] = (p.milestones?.items ?? []).map((m) => ({ threshold: m.threshold, reserveReleaseBps: m.burnReserveReleaseBps ?? 0, devReleaseBps: m.devReleaseBps ?? 0 }));
  const devHasShares = items.some((m) => m.devReleaseBps > 0);
  const hasReserve = splits.some((s) => s.reserveBps > 0);
  const kindGuess = choice.kind === "sol" ? 0 : choice.kind === "usdc" ? 1 : 2;

  const devVestStart = p.devBuy?.vestStart === "graduation" ? DEV_VEST_START.graduation : DEV_VEST_START.buy;
  const sniperWindowSlots = p.earlyRule?.windowSlots ?? 0;
  const trialSecs = p.trial?.seconds ?? 0;

  const problems: string[] = [];
  let devAmount = 0n;
  if (p.devBuy) {
    if ((p.devBuy.amount === undefined) === (p.devBuy.solAmount === undefined)) problems.push("give exactly one of devBuy.amount and devBuy.solAmount");
    else if (p.devBuy.solAmount !== undefined && choice.kind !== "sol") problems.push("devBuy.solAmount is for SOL coins: give devBuy.amount in the quote token's units");
    else devAmount = p.devBuy.amount ?? solToLamports(p.devBuy.solAmount!);
    if (devAmount <= 0n) problems.push("a dev buy must be more than 0");
    if (!Number.isInteger(p.devBuy.slippageBps) || p.devBuy.slippageBps < 0 || p.devBuy.slippageBps >= 10_000) problems.push("dev buy slippage must be 0 to 9999 basis points");
    problems.push(...validateDevLock(p.devBuy.cliffSeconds, p.devBuy.vestSeconds, { vestStart: devVestStart, hasDevBuy: true }));
  } else if (devVestStart === DEV_VEST_START.graduation) problems.push("starting the dev lock's clock at graduation needs a dev buy");
  problems.push(...validateTeam(team.map((t) => (isHeldTeamMember(t) ? { held: true, bps: t.bps } : { wallet: t.wallet.toBase58(), bps: t.bps }))));
  problems.push(...validateEarlyRule({ windowSlots: sniperWindowSlots }));
  for (const [i, t] of team.entries()) {
    if (!isHeldTeamMember(t)) continue;
    problems.push(...validateHeldShare({ slot: i, claimKey: t.held.claimKey, deadline: t.held.deadline }, Math.floor(Date.now() / 1000)).map((m) => `team slot ${i + 1}: ${m}`));
  }
  const minEligibleBalance = p.minEligibleBalance ?? (p.loyalty || devHasShares ? MIN_ELIGIBLE_BALANCE_FLOOR : 0n);
  const loyalty = { loyaltyMode: p.loyalty ? 1 : 0, loyaltyBoostBps: p.loyalty?.boostBps ?? 0, loyaltyLookbackSecs: p.loyalty?.lookbackSeconds ?? 0, minEligibleBalance, devHasShares };
  problems.push(...validateLoyalty(loyalty));
  problems.push(...validateMilestones({ items, confirmSecs: p.milestones?.confirmSeconds ?? 0, quoteKind: kindGuess, hasDevBuy: !!p.devBuy, splits, limits: p.milestones?.testLimits }));
  const nowSecs = Math.floor(Date.now() / 1000);
  if (hasReserve) {
    if (!p.reserveDeadline) problems.push("a burn reserve needs reserveDeadline (7 to 730 days from now)");
    else if (p.reserveDeadline < nowSecs + MIN_RESERVE_DEADLINE_SECS + 300 || p.reserveDeadline > nowSecs + MAX_RESERVE_DEADLINE_SECS - 300) problems.push("reserveDeadline must be 7 to 730 days from now");
  } else if (p.reserveDeadline) problems.push("reserveDeadline is only for a launch with a burn reserve share");
  if (problems.length) throw new Error(`invalid launch: ${problems.join("; ")}`);

  const [platform, rq] = await Promise.all([getPlatformState(connection, { programId }), resolveLaunchQuote(connection, choice)]);
  if (!platform) throw new Error("the vault program's platform config does not exist on this cluster (wrong program id or RPC endpoint?)");
  const q = rq.quote;
  if (!isQuoteKindAllowed(platform, q.kind)) throw new Error("launches on this pair are switched off on this platform");
  const maxPlatformFeeBps = p.maxPlatformFeeBps ?? platform.platformFeeBps;
  if (platform.platformFeeBps > maxPlatformFeeBps) throw new Error(`the platform fee is ${platform.platformFeeBps} bps, above the ${maxPlatformFeeBps} bps this launch accepts`);

  const rules: VaultRules = {
    creatorWallet: p.creatorPayoutWallet,
    splits,
    team,
    buybackMaxSpend: p.buyback?.maxSpend ?? (isSolQuote(q) ? DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS : maxBig(rq.seed / SEED_MAX_SPEND_DIVISOR, 1n)),
    buybackMinIntervalSecs: p.buyback?.minIntervalSeconds ?? DEFAULT_BUYBACK_MIN_INTERVAL_SECS,
    buybackMaxSlippageBps: p.buyback?.maxSlippageBps ?? DEFAULT_BUYBACK_MAX_SLIPPAGE_BPS,
    loyaltyMode: loyalty.loyaltyMode,
    loyaltyBoostBps: loyalty.loyaltyBoostBps,
    loyaltyLookbackSecs: loyalty.loyaltyLookbackSecs,
    minEligibleBalance,
    reserveDeadlineTs: p.reserveDeadline ?? 0,
    rewardsStallSecs: p.rules.rewardsStallSeconds ?? 0,
    lock: p.rules.locked,
  };
  const late = validateRules({
    splits,
    quoteKind: q.kind,
    buybackMaxSpend: rules.buybackMaxSpend,
    buybackMinIntervalSecs: rules.buybackMinIntervalSecs,
    buybackMaxSlippageBps: rules.buybackMaxSlippageBps,
    rewardsStallSecs: rules.rewardsStallSecs,
  });
  late.push(...validateTrial({ seconds: trialSecs, quoteKind: q.kind, splits, devHasShares }));
  if (isCustomQuote(q) && items.length) late.push("milestones are not available on a custom pair");
  const launchCap = (rq.seed * FIXED_SUPPLY) / rq.initialVirtualToken;
  const gradCap = gradCapOf({ virtualToken: rq.initialVirtualToken, virtualQuote: rq.seed, realToken: rq.initialRealToken });
  if (items.length) {
    const floors = milestoneFloors(rq.seed, gradCap);
    if (items[0]!.threshold < floors.firstThresholdMin) late.push(`the first milestone must be at least ${floors.firstThresholdMin} (2 x the seed)`);
    for (const [i, m] of items.entries()) if (m.devReleaseBps > 0 && m.threshold * 2n < gradCap * 3n) late.push(`milestone ${i + 1} releases dev tokens, so it must be at least ${floors.devThresholdMin} (1.5 x the graduation market cap)`);
  }

  // F7: the creator fee rate, inside pump.fun's live limits
  let creatorFee: LaunchPlan["creatorFee"] = null;
  if (choice.kind === "custom") {
    const limits = await getCreatorFeeLimits(connection);
    let sentBps: number | null = null;
    if (limits.configurable && choice.creatorFeeBps !== undefined && choice.creatorFeeBps !== 0) {
      if (!Number.isInteger(choice.creatorFeeBps) || choice.creatorFeeBps < limits.minBps || choice.creatorFeeBps > limits.maxBps) late.push(`pump.fun accepts a creator fee rate of ${limits.minBps} to ${limits.maxBps} bps right now, got ${choice.creatorFeeBps}`);
      else sentBps = choice.creatorFeeBps;
    }
    creatorFee = { sentBps, limits };
  }
  if (late.length) throw new Error(`invalid launch: ${late.join("; ")}`);

  // seed range the binding accepts
  let seedRange = { min: rq.seed, max: rq.seed };
  if (choice.kind === "custom") {
    const tol = BigInt(choice.seedTolerancePercent ?? (q.kind === QUOTE_PUMP_COIN ? 10 : 0));
    if (tol < 0n || tol > 20n) throw new Error("invalid launch: seedTolerancePercent must be 0 to 20");
    const min = (rq.seed * (100n - tol)) / 100n;
    seedRange = { min: maxBig(min, 1n), max: (rq.seed * (100n + tol)) / 100n };
  }

  const inbox = inboxPda(programId, mint);
  // F7: every held slot is registered BEFORE init_vault and in the same
  // transaction. register_held_share refuses to run once the vault exists, so
  // this order is the only one that works, and init_vault reads each HeldShare
  // account to check the slot really was registered.
  const heldSlots: LaunchPlan["extras"]["heldSlots"] = [];
  const registerIxs: TransactionInstruction[] = [];
  for (const [slot, t] of team.entries()) {
    if (!isHeldTeamMember(t)) continue;
    heldSlots.push({ slot, heldShare: heldSharePda(programId, mint, slot), claimKey: t.held.claimKey, deadline: t.held.deadline });
    registerIxs.push(await registerHeldShareInstruction(ctx, { mint, slot, payer: launcher, claimKey: t.held.claimKey, deadlineTs: t.held.deadline }));
  }
  const initIx = await initVaultInstruction(ctx, {
    launcher,
    mint,
    quote: q,
    rules,
    maxPlatformFeeBps,
    devBuyAmount: devAmount,
    devCliffSecs: p.devBuy?.cliffSeconds ?? 0,
    devVestingSecs: p.devBuy?.vestSeconds ?? 0,
    milestones: items,
    milestoneConfirmSecs: p.milestones?.confirmSeconds ?? 0,
    sniperWindowSlots,
    devVestStart,
    trialSecs,
  });
  const createIx = await PUMP_SDK.createV2Instruction({
    mint,
    name: p.name,
    symbol: p.symbol,
    uri: p.uri,
    creator: inbox,
    user: launcher,
    mayhemMode: false,
    ...(isSolQuote(q) ? {} : { quoteMint: q.mint, quoteTokenProgram: q.tokenProgram }),
    ...(creatorFee?.sentBps ? { creatorFeeBps: new BN(creatorFee.sentBps) } : {}),
    ...(rq.pumpQuoteAccounts ? { pumpQuote: rq.pumpQuoteAccounts as never } : {}),
  });

  let devBuy: LaunchPlan["devBuy"] = null;
  let bindIx: TransactionInstruction;
  if (p.devBuy) {
    const quote = await quoteDevBuy(connection, { amount: devAmount, slippageBps: p.devBuy.slippageBps, payer: launcher, quote: rq, creatorFeeBps: creatorFee?.sentBps ?? 0 });
    devBuy = { amount: devAmount, minTokensOut: quote.minTokensOut, maxTokensOut: p.devBuy.maxTokensOut ?? 0n, expectedTokensBeforeFees: quote.expectedTokensBeforeFees, maxAmount: quote.maxAmount };
    bindIx = await devBuyInstruction(ctx, { mint, authority: launcher, quote: q, minTokensOut: quote.minTokensOut, maxTokensOut: devBuy.maxTokensOut, minSeed: seedRange.min, maxSeed: seedRange.max, hasMilestones: items.length > 0 });
  } else {
    bindIx = await activateInstruction(ctx, { mint, quote: q, minSeed: seedRange.min, maxSeed: seedRange.max, authority: isCustomQuote(q) ? launcher : undefined });
  }

  let blockhash = p.recentBlockhash;
  let lastValidBlockHeight: number | null = null;
  if (!blockhash) {
    const bh = await connection.getLatestBlockhash("confirmed");
    blockhash = bh.blockhash;
    lastValidBlockHeight = bh.lastValidBlockHeight;
  }
  const tables = p.lookupTables ?? [];
  const price = p.computeUnitPriceMicroLamports;
  // init_vault derives ten of our own addresses per call to check the team
  // list (eight HeldShare slots, the milestones account and the dev lock),
  // and each find_program_address searches for a canonical bump, so the cost
  // moves with the mint. WP07 measured 56k to 106k compute units with eight
  // team wallets; the launch's own ceiling stays well clear of that, and a
  // registration adds one account creation each.
  const cu = p.computeUnitLimit ?? Math.min(600_000 + registerIxs.length * 25_000, 1_400_000);
  // the second transaction of the split shape carries no registration
  const cuSecond = p.computeUnitLimit ?? 600_000;
  const base = {
    mint,
    vault: vaultPda(programId, mint),
    inbox,
    bondingCurve: bondingCurvePda(mint),
    milestones: items.length ? milestonesPda(programId, mint) : null,
    quote: q,
    quoteDecimals: rq.decimals,
    seed: rq.seed,
    seedRange,
    launchMarketCap: launchCap,
    graduationMarketCap: gradCap,
    binding: p.devBuy ? ("dev-buy" as const) : ("activate" as const),
    platformFeeBps: platform.platformFeeBps,
    maxPlatformFeeBps,
    rules,
    extras: { sniperWindowSlots, devVestStart, trialSecs, heldSlots },
    milestoneTable: items,
    milestoneConfirmSeconds: items.length ? p.milestones!.confirmSeconds : 0,
    devBuy,
    creatorFee,
    cost: await estimateLaunchCost(connection, { programId, quote: q, devBuyAmount: devAmount, milestones: items.length > 0, heldShares: heldSlots.length }),
    recentBlockhash: blockhash,
    lastValidBlockHeight,
  };

  // Transaction 1 in order: the registrations, init_vault, pump.fun's
  // create_v2, then the binding (the dev buy, or activate).
  const one = compile(launcher, blockhash, [...budget(cu, price), ...registerIxs, initIx, createIx, bindIx], tables);
  if (one.bytes <= MAX_TRANSACTION_BYTES) {
    return { ...base, transactions: [{ label: "launch", transaction: one.tx, signers: [launcher, mint], bytes: one.bytes }], atomic: true };
  }
  // A hold starts when the vault is bound, so the binding has to be in the
  // launch transaction: either the hold starts with the coin or the whole
  // thing reverts. No two-transaction shape for those.
  if (trialSecs > 0) {
    throw new Error(
      `a launch that holds the creator's fee share must fit in one transaction, so the hold starts in it (${one.bytes} bytes): shorten the name, symbol or uri, pass the platform lookup table, or drop a held team slot`,
    );
  }
  const first = compile(launcher, blockhash, [...budget(200_000 + registerIxs.length * 25_000, price), ...registerIxs, initIx], tables);
  const second = compile(launcher, blockhash, [...budget(cuSecond, price), createIx, bindIx], tables);
  if (first.bytes > MAX_TRANSACTION_BYTES || second.bytes > MAX_TRANSACTION_BYTES) {
    throw new Error(`launch does not fit even in two transactions (${first.bytes} and ${second.bytes} bytes): shorten the name, symbol or uri, or pass the platform lookup table`);
  }
  return {
    ...base,
    transactions: [
      { label: "init-vault", transaction: first.tx, signers: [launcher, mint], bytes: first.bytes },
      { label: "create", transaction: second.tx, signers: [launcher, mint], bytes: second.bytes },
    ],
    atomic: false,
  };
}

export interface LaunchCost {
  /** Everything below is lamports except `devBuyAmount`. */
  vaultRent: bigint;
  /** Rent of the milestones account (0 without milestones). */
  milestonesRent: bigint;
  /** F7: rent of the HeldShare accounts, one per team slot held for a claim link (0 without any). Comes back through `close_held_share` once each slot is claimed or expired. */
  heldShareRent: bigint;
  inboxReserve: bigint;
  /** Token quotes: rent of the inbox's quote token account. */
  inboxQuoteAccountRent: bigint;
  /** Custom pairs: 0.012 SOL kept on the inbox for pump.fun's account rents; cranks are refunded from it. */
  customPairRentPrepay: bigint;
  /** SOL coins with a dev buy: 0.01 SOL lent to the inbox during the buy and returned less pump.fun's rent. */
  refundableCushion: bigint;
  /** The dev-buy deposit, in QUOTE units (lamports only for a SOL coin). */
  devBuyAmount: bigint;
  /** Lamports the launch takes from the launcher, not counting network fees and pump.fun's own create costs. Includes the dev buy only for a SOL coin. */
  totalLamports: bigint;
  /** Quote tokens the launch takes (0 for a SOL coin). */
  totalQuoteTokens: bigint;
}
/**
 * Bytes a token account for `quote` takes: read from the mint's own account
 * (Token-2022 extensions included), with the plain SPL Token length as the
 * fallback when the mint cannot be read.
 */
async function quoteAccountLen(connection: Connection, quote: QuoteRef): Promise<number> {
  try {
    const info = await connection.getAccountInfo(quote.mint, "confirmed");
    if (!info) return 165;
    return getAccountLenForMint(unpackMint(quote.mint, info, info.owner));
  } catch {
    return 165;
  }
}

/** What a launch takes from the launcher's wallet, itemised, for any quote. */
export async function estimateLaunchCost(
  connection: Connection,
  p: { programId: PublicKey; quote?: QuoteRef; devBuyAmount?: bigint; milestones?: boolean; /** F7: how many team slots are held for a claim link. */ heldShares?: number },
): Promise<LaunchCost> {
  const q = p.quote ?? SOL_QUOTE;
  const program = getProgram(connection, p.programId);
  const rent = async (size: number) => BigInt(await connection.getMinimumBalanceForRentExemption(size));
  const vaultRent = await rent(program.account.vault.size);
  const milestonesRent = p.milestones ? await rent(program.account.milestones.size) : 0n;
  const held = p.heldShares ?? 0;
  const heldShareRent = held > 0 ? BigInt(held) * (await rent(program.account.heldShare.size)) : 0n;
  const token = !isSolQuote(q);
  // The inbox's quote token account is sized from the quote mint itself, so a
  // mint with extensions beyond the pump.fun coin's is costed right.
  const inboxQuoteAccountRent = token ? await rent(await quoteAccountLen(connection, q)) : 0n;
  const customPairRentPrepay = isCustomQuote(q) ? CUSTOM_PAIR_RENT_PREPAY_LAMPORTS : 0n;
  const devBuyAmount = p.devBuyAmount ?? 0n;
  const refundableCushion = devBuyAmount > 0n && !token ? RENT_CUSHION_LAMPORTS : 0n;
  const totalLamports = vaultRent + milestonesRent + heldShareRent + INBOX_RESERVE_LAMPORTS + inboxQuoteAccountRent + customPairRentPrepay + refundableCushion + (token ? 0n : devBuyAmount);
  return { vaultRent, milestonesRent, heldShareRent, inboxReserve: INBOX_RESERVE_LAMPORTS, inboxQuoteAccountRent, customPairRentPrepay, refundableCushion, devBuyAmount, totalLamports, totalQuoteTokens: token ? devBuyAmount : 0n };
}

/**
 * Addresses of a launch that are the same for every coin and launcher on one
 * quote: what the platform's address lookup table should hold so more launches
 * fit in one transaction. Found by building eight launches for throwaway keys
 * and keeping the accounts they share (nothing is sent). Call it once per quote
 * you offer (SOL, USDC) and put the union in the table.
 */
export async function getLaunchLookupAddresses(ctx: Ctx, quote: QuoteRef = SOL_QUOTE): Promise<PublicKey[]> {
  const sample = async () => {
    const mint = Keypair.generate().publicKey;
    const launcher = Keypair.generate().publicKey;
    const split = { buybackBps: 10_000, holdersBps: 0, creatorBps: 0, reserveBps: 0 };
    const init = await initVaultInstruction(ctx, {
      launcher,
      mint,
      quote,
      rules: { creatorWallet: launcher, splits: [split, split], team: [], buybackMaxSpend: DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS, buybackMinIntervalSecs: 60, buybackMaxSlippageBps: 300, loyaltyMode: 0, loyaltyBoostBps: 0, loyaltyLookbackSecs: 0, minEligibleBalance: 0n, reserveDeadlineTs: 0, lock: false },
      maxPlatformFeeBps: 0,
      devBuyAmount: 1n,
      devCliffSecs: 0,
      devVestingSecs: 0,
      milestones: [],
      milestoneConfirmSecs: 0,
    });
    const create = await PUMP_SDK.createV2Instruction({ mint, name: "x", symbol: "x", uri: "x", creator: inboxPda(ctx.programId, mint), user: launcher, mayhemMode: false, ...(isSolQuote(quote) ? {} : { quoteMint: quote.mint, quoteTokenProgram: quote.tokenProgram }) });
    const a = await pumpBuyAccounts(ctx.programId, mint, quote);
    const keys = new Map<string, PublicKey>();
    for (const ix of [init, create]) {
      keys.set(ix.programId.toBase58(), ix.programId);
      for (const k of ix.keys) if (!k.isSigner) keys.set(k.pubkey.toBase58(), k.pubkey);
    }
    for (const k of Object.values(a)) keys.set(k.toBase58(), k);
    keys.set(ComputeBudgetProgram.programId.toBase58(), ComputeBudgetProgram.programId);
    return keys;
  };
  // pump.fun's SDK picks its fee recipients at random from short lists (8 entries) on every build; eight samples keep
  // an address most launches do not use out of the list, so two calls give the same list.
  const [a, ...rest] = await Promise.all(Array.from({ length: 8 }, sample));
  return [...a!.entries()].filter(([k]) => rest.every((b) => b.has(k))).map(([, v]) => v);
}

/** Instructions that create a lookup table and fill it (20 addresses per instruction; send each in its own transaction, in order). */
export function lookupTableInstructions(p: { authority: PublicKey; payer: PublicKey; recentSlot: number; addresses: PublicKey[] }): { table: PublicKey; create: TransactionInstruction; extend: TransactionInstruction[] } {
  const [create, table] = AddressLookupTableProgram.createLookupTable({ authority: p.authority, payer: p.payer, recentSlot: p.recentSlot });
  const extend: TransactionInstruction[] = [];
  for (let i = 0; i < p.addresses.length; i += 20) {
    extend.push(AddressLookupTableProgram.extendLookupTable({ lookupTable: table, authority: p.authority, payer: p.payer, addresses: p.addresses.slice(i, i + 20) }));
  }
  return { table, create, extend };
}

/** The dev buy on its own, for a vault whose dev buy did not happen in the launch (only possible on a vault without dev-token milestones). */
export async function buildDevBuyTransaction(p: {
  connection: Connection;
  programId: PublicKey;
  mint: PublicKey;
  authority: PublicKey;
  quote?: QuoteRef;
  minTokensOut: bigint;
  maxTokensOut?: bigint;
  minSeed: bigint;
  maxSeed: bigint;
  lookupTables?: AddressLookupTableAccount[];
  recentBlockhash?: string;
  computeUnitPriceMicroLamports?: number;
}) {
  const ix = await devBuyInstruction({ connection: p.connection, programId: p.programId }, { mint: p.mint, authority: p.authority, quote: p.quote, minTokensOut: p.minTokensOut, maxTokensOut: p.maxTokensOut, minSeed: p.minSeed, maxSeed: p.maxSeed });
  return buildUnsignedTransaction({ connection: p.connection, payer: p.authority, instructions: [ix], lookupTables: p.lookupTables, recentBlockhash: p.recentBlockhash, computeUnitLimit: 400_000, computeUnitPriceMicroLamports: p.computeUnitPriceMicroLamports });
}

// re-exported so a caller can check the accounts a dev buy touches without importing pump.ts
export { pumpBuyAccounts };
