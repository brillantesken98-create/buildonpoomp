// F8: trading helpers for the coin pop-up. No vault instruction is involved:
// an ordinary wallet trades straight against pump.fun's bonding curve or the
// coin's PumpSwap pool, with pump.fun's own SDKs building the instructions
// (buy_exact_quote_in_v3 / sell_v3 on the curve, buy_exact_quote_in_v2 /
// sell_v2 on the pool). The platform adds no fee and no instruction.
// Browser-safe: the connection is always a parameter and nothing signs or sends.
import { Buffer } from "buffer";
import BN from "bn.js";
import {
  type AddressLookupTableAccount,
  ComputeBudgetProgram,
  type Connection,
  PublicKey,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type VersionedTransactionResponse,
} from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import {
  PUMP_FEE_CONFIG_PDA,
  PUMP_SDK,
  computeFeesBps as curveFeesBps,
  getBuyV3TokenAmountFromQuoteAmount,
  getSellSolAmountFromTokenAmount,
  type BondingCurve,
  type FeeConfig,
  type Global,
} from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK, buyQuoteInput, computeFeesBps as poolFeesBps, sellBaseInput } from "@pump-fun/pump-swap-sdk";
import { decodeBlock0TaxBps, decodeCurveBlock0, withBlock0 } from "./block0.js";
import {
  BURN_ADDRESSES,
  CURVE_FEE_SUPPLY,
  DEFAULT_CURVE_SLIPPAGE_BPS,
  DEFAULT_POOL_SLIPPAGE_BPS,
  FIXED_SUPPLY,
  HIGH_TRADE_SLIPPAGE_BPS,
  MAX_TRANSACTION_BYTES,
  MAX_TRADE_SLIPPAGE_BPS,
  MIN_TRADE_SLIPPAGE_BPS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  USDC_MINT,
  WSOL_MINT,
} from "./constants.js";
import { explainTradeError } from "./errors.js";
import { PUMP_DISCRIMINATORS } from "./generated/pump-layout.js";
import { boostVaultAuthorityPda, bondingCurvePda, canonicalPoolPda, devLockPda, inboxPda, pumpGlobalPda, pumpPoolAuthorityPda, vaultPda } from "./pda.js";
import { decodePumpAmmEvent, decodePumpEvent, type DecodedPumpEvent } from "./pump-events.js";
import { tokenAta } from "./pump.js";
import { type CoinMarket, type Venue, getCoinMarket, tokenAccountAmount } from "./state.js";

const big = (b: { toString(): string }) => BigInt(b.toString());
const larger = (a: bigint, b: bigint) => (a > b ? a : b);
const bn = (n: bigint) => new BN(n.toString());
const BPS = 10_000n;

// ---- state ---------------------------------------------------------------------------
export interface TradeFees {
  /** Rates in force for the next trade, basis points. On the curve the liquidity fee is 0. */
  protocolBps: bigint;
  /** The creator rate actually charged: the coin's own rate on a custom pair while pump.fun's gate is on, pump.fun's schedule otherwise. Goes to the coin's vault. */
  creatorBps: bigint;
  lpBps: bigint;
  totalBps: bigint;
}
export interface TradeBlock0 {
  /** `Global.block0_tax_bps` as it stands right now; 0 means the fee is switched off. */
  bps: bigint;
  /** The slot the coin was created in: trades in it (or earlier) are the ones in scope. */
  createdAtSlot: bigint;
  /** The coin's `tax_exempt_creator`: on this platform the vault's inbox PDA, so only the locked dev buy is exempt. */
  exemptCreator: PublicKey;
  /** True when THIS state's quotes carry the fee: the rate is above 0, the read slot is in scope and the trader is not the exempt creator. */
  applies: boolean;
}
export interface TradeState {
  mint: PublicKey;
  /** The wallet the state was read for (its token accounts decide which create instructions a trade needs); null for a quote-only state. */
  user: PublicKey | null;
  market: CoinMarket;
  venue: Venue | null;
  quoteMint: PublicKey | null;
  quoteTokenProgram: PublicKey | null;
  quoteDecimals: number | null;
  /** True when the quote is SOL: the user pays and receives lamports. */
  quoteIsSol: boolean;
  fees: TradeFees | null;
  /** True when PumpSwap has buys or sells switched off (pool venue only). */
  buysDisabled: boolean;
  sellsDisabled: boolean;
  /**
   * pump.fun's first-slot fee for this coin (P0.4), or null on the pool venue
   * and on a curve too short to carry the fields. While `applies` is true the
   * rate is already inside `fees.protocolBps` and inside every quote.
   */
  block0: TradeBlock0 | null;
  /** pump.fun SDK objects the quote functions use. Opaque to callers. */
  internal: {
    global: Global | null;
    feeConfig: FeeConfig | null;
    bondingCurve: BondingCurve | null;
    curveBaseTokenBalance: BN | null;
    mintSupply: BN | null;
    swap: Awaited<ReturnType<OnlinePumpAmmSdk["swapSolanaState"]>> | null;
  };
}

export interface TradeStateOptions {
  /**
   * Quote as if the read slot were the coin's creation slot, without asking
   * the node for the slot: for a trade built into the launch transaction
   * itself, where the coin does not exist yet when the quote is made.
   */
  assumeCreationSlot?: boolean;
}

/**
 * Everything a quote and a trade need, read live: the venue, reserves, fee
 * rates in force and pump.fun's own config accounts. Pass `user` to build
 * transactions from it; leave it out for quotes only. When pump.fun's
 * first-slot fee is set and this trade is in scope for it, the rate is read
 * from the same bytes and carried into every quote made from this state.
 */
export async function getTradeState(connection: Connection, mint: PublicKey, user?: PublicKey, opts: TradeStateOptions = {}): Promise<TradeState> {
  const market = await getCoinMarket(connection, mint);
  const base: TradeState = {
    mint,
    user: user ?? null,
    market,
    venue: market.venue,
    quoteMint: market.quoteMint,
    quoteTokenProgram: market.quoteTokenProgram,
    quoteDecimals: market.quoteDecimals,
    quoteIsSol: !!market.quoteMint?.equals(WSOL_MINT),
    fees: null,
    buysDisabled: false,
    sellsDisabled: false,
    block0: null,
    internal: { global: null, feeConfig: null, bondingCurve: null, curveBaseTokenBalance: null, mintSupply: market.supply === null ? null : bn(market.supply), swap: null },
  };
  if (market.venue === "curve") {
    const curveKey = bondingCurvePda(mint);
    const [g, fc, c, cb] = await connection.getMultipleAccountsInfo([pumpGlobalPda(), PUMP_FEE_CONFIG_PDA, curveKey, tokenAta(mint, curveKey)], "confirmed");
    if (!g || !fc || !c) throw new Error("pump.fun's accounts for this coin could not be read");
    // P0.4: the first-slot fee is read from the SAME bytes, so there is no
    // extra round trip unless a rate is actually set.
    const bps = decodeBlock0TaxBps(g.data);
    const curveBlock0 = decodeCurveBlock0(c.data);
    if (curveBlock0) {
      let applies = false;
      if (bps > 0n) {
        // Pump's rule is `current_slot <= created_at_slot && user != tax_exempt_creator`.
        // With no wallet given the quote is for "some wallet", and every wallet
        // but the exempt creator pays, so the fee is shown rather than hidden.
        const currentSlot = opts.assumeCreationSlot ? curveBlock0.createdAtSlot : BigInt(await connection.getSlot("confirmed"));
        applies = currentSlot <= curveBlock0.createdAtSlot && !(user ?? PublicKey.default).equals(curveBlock0.taxExemptCreator);
      }
      base.block0 = { bps, createdAtSlot: curveBlock0.createdAtSlot, exemptCreator: curveBlock0.taxExemptCreator, applies };
    }
    // While the fee applies, pump.fun's own quote code does the arithmetic on
    // a fee config and Global whose protocol rate carries it.
    const taxed = withBlock0(PUMP_SDK.decodeFeeConfig(fc), PUMP_SDK.decodeGlobal(g), base.block0?.applies ? bps : 0n);
    const global = taxed.global;
    const feeConfig = taxed.feeConfig;
    const bondingCurve = PUMP_SDK.decodeBondingCurve(c);
    base.internal = { ...base.internal, global, feeConfig, bondingCurve, curveBaseTokenBalance: bn(cb ? tokenAccountAmount(cb.data) : 0n) };
    // P0.5: pump.fun keys a non-mayhem curve's tier on a fixed supply, not on
    // the live one, so our own buybacks' burns cannot move the tier.
    const f = curveFeesBps({ global, feeConfig, mintSupply: bn(CURVE_FEE_SUPPLY), virtualQuoteReserves: bondingCurve.virtualQuoteReserves, virtualTokenReserves: bondingCurve.virtualTokenReserves, quoteMint: bondingCurve.quoteMint, creatorFeeBps: bondingCurve.creatorFeeBps });
    const protocolBps = big(f.protocolFeeBps);
    const creatorBps = big(f.creatorFeeBps);
    base.fees = { protocolBps, creatorBps, lpBps: 0n, totalBps: protocolBps + creatorBps };
  } else if (market.venue === "pool" && market.pool) {
    const swap = await new OnlinePumpAmmSdk(connection).swapSolanaState(market.pool.address, user ?? PublicKey.default);
    base.internal.swap = swap;
    const f = poolFeesBps({
      globalConfig: swap.globalConfig,
      feeConfig: swap.feeConfig,
      creator: swap.pool.creator,
      baseMintSupply: bn(swap.baseMintAccount.supply),
      baseMint: swap.baseMint,
      baseReserve: swap.poolBaseAmount,
      quoteReserve: swap.poolQuoteAmount.add(swap.pool.virtualQuoteReserves),
      quoteMint: swap.pool.quoteMint,
      creatorFeeBps: swap.pool.creatorFeeBps,
    });
    const [lpBps, protocolBps, creatorBps] = [big(f.lpFeeBps), big(f.protocolFeeBps), big(f.creatorFeeBps)];
    base.fees = { protocolBps, creatorBps, lpBps, totalBps: lpBps + protocolBps + creatorBps };
    // PumpSwap GlobalConfig.disable_flags: bit 3 buy, bit 4 sell
    base.buysDisabled = (swap.globalConfig.disableFlags & 0b01000) !== 0;
    base.sellsDisabled = (swap.globalConfig.disableFlags & 0b10000) !== 0;
  }
  return base;
}

// ---- slippage -------------------------------------------------------------------------
/** The slippage a trade is built with: the caller's, or 300 bps on a curve and 100 bps on a pool. Throws outside 10 to 2500 bps. */
export function resolveSlippageBps(venue: Venue | null, slippageBps?: number): number {
  const s = slippageBps ?? (venue === "pool" ? DEFAULT_POOL_SLIPPAGE_BPS : DEFAULT_CURVE_SLIPPAGE_BPS);
  if (!Number.isInteger(s) || s < MIN_TRADE_SLIPPAGE_BPS || s > MAX_TRADE_SLIPPAGE_BPS) throw new Error(`slippage must be ${MIN_TRADE_SLIPPAGE_BPS} to ${MAX_TRADE_SLIPPAGE_BPS} basis points`);
  return s;
}

// ---- quotes ------------------------------------------------------------------------------
export interface TradeQuoteBase {
  venue: "curve" | "pool";
  quoteMint: PublicKey;
  quoteDecimals: number;
  slippageBps: number;
  /** Rates the quote was computed with. */
  fees: TradeFees;
  /**
   * Fee amounts in quote units (estimates from the rates; the trade itself is computed by pump.fun's SDK).
   * MEASURED (tests/p0-quotes.test.ts, test E4): these round down where the program rounds up, so each
   * reads what the program charged or one base unit under it. `tokensOut` and `quoteOut` were exact.
   */
  feeProtocol: bigint;
  feeCreator: bigint;
  feeLp: bigint;
  /** The part of `feeProtocol` that is pump.fun's first-slot fee: 0 unless this trade is in scope for it. It goes to pump.fun, not to the coin's vault. */
  feeBlock0: bigint;
  /** How far this trade moves the spot price, basis points. */
  priceImpactBps: number;
  /** Spot price before and after, as fractions (quote units per coin base unit). */
  priceBefore: { num: bigint; den: bigint };
  priceAfter: { num: bigint; den: bigint };
  /** Slot the reserves were read at. */
  slot: number;
}
export interface BuyQuote extends TradeQuoteBase {
  side: "buy";
  /** What the wallet pays at most, fees included, in quote units. */
  quoteIn: bigint;
  /** Coins (base units) at the current reserves. */
  tokensOut: bigint;
  /** The least the trade may deliver: `tokensOut` less the slippage. The transaction fails below it. */
  minTokensOut: bigint;
  /** Quote value of the gap between `tokensOut` and `minTokensOut`: what the slippage setting can cost. */
  worstCaseLossQuote: bigint;
  /** Curve only: this purchase finishes the bonding curve; part of it is filled at the price of the pool that opens next. */
  crossesGraduation: boolean;
}
export interface SellQuote extends TradeQuoteBase {
  side: "sell";
  tokensIn: bigint;
  /** Quote units the wallet receives at the current reserves, after fees. */
  quoteOut: bigint;
  minQuoteOut: bigint;
  worstCaseLossQuote: bigint;
}

function requireTradable(s: TradeState): asserts s is TradeState & { fees: TradeFees; quoteMint: PublicKey; quoteDecimals: number } {
  if (s.venue === null) throw new Error("this coin does not exist on pump.fun");
  if (s.venue === "migrating") throw new Error("the bonding curve is complete and the PumpSwap pool is not open yet: no trade is possible until pump.fun's migration runs (anyone can send it: buildMigrateTransaction)");
  if (!s.fees || !s.quoteMint || s.quoteDecimals === null || !s.market.price) throw new Error("the market could not be read");
}
const impactBps = (before: { num: bigint; den: bigint }, after: { num: bigint; den: bigint }): number => {
  if (before.num === 0n || after.den === 0n) return 0;
  const ratio = (after.num * before.den * 1_000_000n) / (after.den * before.num);
  return Math.abs(Number(ratio - 1_000_000n)) / 100;
};

/** A buy of `quoteIn` quote units (lamports for a SOL coin) at the state's reserves, pump.fun's fees included. */
export function quoteBuy(state: TradeState, quoteIn: bigint, slippageBps?: number): BuyQuote {
  requireTradable(state);
  if (quoteIn <= 0n) throw new Error("the amount to pay must be more than 0");
  const slip = resolveSlippageBps(state.venue, slippageBps);
  const f = state.fees;
  const before = state.market.price!;
  const net = (quoteIn * BPS) / (BPS + f.totalBps);
  const feeOf = (bps: bigint) => (net * bps) / BPS;
  const block0Bps = state.block0?.applies ? state.block0.bps : 0n;
  let tokensOut: bigint;
  let after: { num: bigint; den: bigint };
  let crossesGraduation = false;
  if (state.venue === "curve") {
    const { global, feeConfig, bondingCurve, curveBaseTokenBalance, mintSupply } = state.internal;
    tokensOut = big(getBuyV3TokenAmountFromQuoteAmount({ global: global!, feeConfig: feeConfig!, mintSupply: mintSupply ?? bondingCurve!.tokenTotalSupply, bondingCurve: bondingCurve!, amount: bn(quoteIn), curveBaseTokenBalance: curveBaseTokenBalance! }));
    const c = state.market.curve!;
    const toComplete = (c.virtualQuote * c.realToken) / (c.virtualToken - c.realToken);
    crossesGraduation = net >= toComplete;
    const used = crossesGraduation ? toComplete : net;
    const out = crossesGraduation ? c.realToken : tokensOut;
    after = { num: c.virtualQuote + used, den: c.virtualToken - out > 0n ? c.virtualToken - out : 1n };
  } else {
    const sw = state.internal.swap!;
    if (state.buysDisabled) throw new Error("pump.fun has paused buying on PumpSwap. Selling still works.");
    const r = buyQuoteInput({
      quote: bn(quoteIn),
      slippage: slip / 100,
      tradeV2: true,
      baseReserve: sw.poolBaseAmount,
      quoteReserve: sw.poolQuoteAmount,
      virtualQuoteReserves: sw.pool.virtualQuoteReserves,
      baseMintAccount: sw.baseMintAccount,
      baseMint: sw.baseMint,
      coinCreator: sw.pool.coinCreator,
      creator: sw.pool.creator,
      feeConfig: sw.feeConfig,
      globalConfig: sw.globalConfig,
      quoteMint: sw.pool.quoteMint,
      isMayhemMode: sw.pool.isMayhemMode,
      creatorFeeBps: sw.pool.creatorFeeBps,
      quoteTransferFee: sw.quoteTransferFee,
    });
    tokensOut = big(r.base);
    const p = state.market.pool!;
    after = { num: p.quoteReserves + net + feeOf(f.lpBps), den: p.baseReserves - tokensOut > 0n ? p.baseReserves - tokensOut : 1n };
  }
  if (tokensOut <= 0n) throw new Error("the amount is too small to buy anything");
  const minTokensOut = (tokensOut * (BPS - BigInt(slip))) / BPS;
  return {
    side: "buy",
    venue: state.venue as "curve" | "pool",
    quoteMint: state.quoteMint,
    quoteDecimals: state.quoteDecimals,
    slippageBps: slip,
    fees: f,
    feeProtocol: feeOf(f.protocolBps),
    feeCreator: feeOf(f.creatorBps),
    feeLp: feeOf(f.lpBps),
    feeBlock0: feeOf(block0Bps),
    priceImpactBps: impactBps(before, after),
    priceBefore: before,
    priceAfter: after,
    slot: state.market.slot,
    quoteIn,
    tokensOut,
    minTokensOut: minTokensOut > 0n ? minTokensOut : 1n,
    worstCaseLossQuote: (quoteIn * BigInt(slip)) / BPS,
    crossesGraduation,
  };
}

/** A sale of `tokensIn` coin base units at the state's reserves, pump.fun's fees taken off. */
export function quoteSell(state: TradeState, tokensIn: bigint, slippageBps?: number): SellQuote {
  requireTradable(state);
  if (tokensIn <= 0n) throw new Error("the amount to sell must be more than 0");
  const slip = resolveSlippageBps(state.venue, slippageBps);
  const f = state.fees;
  const before = state.market.price!;
  let quoteOut: bigint;
  let gross: bigint;
  let after: { num: bigint; den: bigint };
  if (state.venue === "curve") {
    const { global, feeConfig, bondingCurve, mintSupply } = state.internal;
    const c = state.market.curve!;
    quoteOut = big(getSellSolAmountFromTokenAmount({ global: global!, feeConfig: feeConfig!, mintSupply: mintSupply ?? bondingCurve!.tokenTotalSupply, bondingCurve: bondingCurve!, amount: bn(tokensIn) }));
    gross = (tokensIn * c.virtualQuote) / (c.virtualToken + tokensIn);
    after = { num: c.virtualQuote - gross > 0n ? c.virtualQuote - gross : 1n, den: c.virtualToken + tokensIn };
  } else {
    const sw = state.internal.swap!;
    if (state.sellsDisabled) throw new Error("pump.fun has paused selling on PumpSwap.");
    const r = sellBaseInput({
      base: bn(tokensIn),
      slippage: slip / 100,
      baseReserve: sw.poolBaseAmount,
      quoteReserve: sw.poolQuoteAmount,
      virtualQuoteReserves: sw.pool.virtualQuoteReserves,
      feeBucketsTotal: sw.pool.protocolFees.add(sw.pool.creatorFees),
      baseMintAccount: sw.baseMintAccount,
      baseMint: sw.baseMint,
      coinCreator: sw.pool.coinCreator,
      creator: sw.pool.creator,
      feeConfig: sw.feeConfig,
      globalConfig: sw.globalConfig,
      quoteMint: sw.pool.quoteMint,
      isMayhemMode: sw.pool.isMayhemMode,
      creatorFeeBps: sw.pool.creatorFeeBps,
      quoteTransferFee: sw.quoteTransferFee,
    });
    quoteOut = big(r.uiQuote);
    gross = big(r.internalQuoteAmountOut);
    const p = state.market.pool!;
    const leaves = gross - (gross * f.lpBps) / BPS;
    after = { num: p.quoteReserves - leaves > 0n ? p.quoteReserves - leaves : 1n, den: p.baseReserves + tokensIn };
  }
  if (quoteOut <= 0n) throw new Error("the amount is too small to sell for anything");
  const feeOf = (bps: bigint) => (gross * bps) / BPS;
  const block0Bps = state.block0?.applies ? state.block0.bps : 0n;
  const minQuoteOut = (quoteOut * (BPS - BigInt(slip))) / BPS;
  return {
    side: "sell",
    venue: state.venue as "curve" | "pool",
    quoteMint: state.quoteMint,
    quoteDecimals: state.quoteDecimals,
    slippageBps: slip,
    fees: f,
    feeProtocol: feeOf(f.protocolBps),
    feeCreator: feeOf(f.creatorBps),
    feeLp: feeOf(f.lpBps),
    feeBlock0: feeOf(block0Bps),
    priceImpactBps: impactBps(before, after),
    priceBefore: before,
    priceAfter: after,
    slot: state.market.slot,
    tokensIn,
    quoteOut,
    minQuoteOut: minQuoteOut > 0n ? minQuoteOut : 1n,
    worstCaseLossQuote: quoteOut - minQuoteOut,
  };
}

// ---- transactions ---------------------------------------------------------------------------
export interface BuildTradeParams {
  connection: Connection;
  /** The wallet that trades, pays the fee and signs. */
  user: PublicKey;
  mint: PublicKey;
  /** Basis points, 10 to 2500. Default 300 on a bonding curve, 100 on a pool. */
  slippageBps?: number;
  /** Required above 1000 bps: the pop-up must first show `worstCaseLossQuote`. */
  acknowledgeHighSlippage?: boolean;
  /** Priority fee; none by default. */
  computeUnitPriceMicroLamports?: number;
  /** Default 400000. */
  computeUnitLimit?: number;
  lookupTables?: AddressLookupTableAccount[];
  /** Default: fetched from `connection`. */
  recentBlockhash?: string;
  /** Default true: the transaction is simulated and returned only when the simulation succeeds. False skips it (the minimum-out still protects the trade). */
  simulate?: boolean;
}
export interface BuiltTrade<Q> {
  /** Unsigned v0 transaction. `user` is its only signer. */
  transaction: VersionedTransaction;
  quote: Q;
  venue: "curve" | "pool";
  bytes: number;
  recentBlockhash: string;
  /** Null when the caller supplied the blockhash. */
  lastValidBlockHeight: number | null;
  /** Idempotent "create token account" instructions in the transaction. Each costs the wallet about 0.002 SOL of rent, only when that account does not exist yet. A first trade also pays pump.fun's volume-accumulator rent (about 0.0018 SOL). */
  tokenAccountCreates: number;
  /** Compute units the simulation used; null when not simulated. */
  unitsConsumed: number | null;
}

// P0.6: `explainTradeError` moved to src/errors.ts, where the failing program
// is read from the logs before a number is looked up. Re-exported from the
// package entry; this file only uses it for its own simulation failures.
async function finish<Q>(p: BuildTradeParams, venue: "curve" | "pool", quote: Q, ixs: TransactionInstruction[]): Promise<BuiltTrade<Q>> {
  let blockhash = p.recentBlockhash;
  let lastValidBlockHeight: number | null = null;
  if (!blockhash) {
    const bh = await p.connection.getLatestBlockhash("confirmed");
    blockhash = bh.blockhash;
    lastValidBlockHeight = bh.lastValidBlockHeight;
  }
  const pre = [ComputeBudgetProgram.setComputeUnitLimit({ units: p.computeUnitLimit ?? 400_000 })];
  if (p.computeUnitPriceMicroLamports && p.computeUnitPriceMicroLamports > 0) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: p.computeUnitPriceMicroLamports }));
  const msg = new TransactionMessage({ payerKey: p.user, recentBlockhash: blockhash, instructions: [...pre, ...ixs] }).compileToV0Message(p.lookupTables ?? []);
  const tx = new VersionedTransaction(msg);
  const bytes = tx.serialize().length;
  if (bytes > MAX_TRANSACTION_BYTES) throw new Error(`the trade transaction is ${bytes} bytes, over the ${MAX_TRANSACTION_BYTES}-byte limit`);
  let unitsConsumed: number | null = null;
  if (p.simulate !== false) {
    const sim = await p.connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
    if (sim.value.err) {
      const logs = (sim.value.logs ?? []).join("\n");
      throw new Error(`${explainTradeError(`${JSON.stringify(sim.value.err)}\n${logs}`, venue)} (simulation: ${JSON.stringify(sim.value.err)}${logs ? `; ${(sim.value.logs ?? []).slice(-3).join(" | ")}` : ""})`);
    }
    unitsConsumed = sim.value.unitsConsumed ?? null;
  }
  return { transaction: tx, quote, venue, bytes, recentBlockhash: blockhash, lastValidBlockHeight, tokenAccountCreates: ixs.filter((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).length, unitsConsumed };
}

function checkSlippageAck(p: BuildTradeParams, slip: number) {
  if (slip > HIGH_TRADE_SLIPPAGE_BPS && !p.acknowledgeHighSlippage) throw new Error(`a slippage above ${HIGH_TRADE_SLIPPAGE_BPS} bps needs acknowledgeHighSlippage: true (show the user the worst-case loss first)`);
}

/** Idempotent creates for pump.fun's buyback fee recipient on a token quote: its quote token account must exist before a curve trade. */
async function recipientCreates(connection: Connection, state: TradeState, user: PublicKey, recipientAta: PublicKey): Promise<TransactionInstruction[]> {
  if (state.quoteIsSol || !state.quoteMint || !state.quoteTokenProgram || !state.internal.global) return [];
  const w = state.internal.global.buybackFeeRecipients.find((x) => !x.equals(PublicKey.default) && tokenAta(state.quoteMint!, x, state.quoteTokenProgram!).equals(recipientAta));
  if (!w) return [];
  if (await connection.getAccountInfo(recipientAta, "confirmed")) return [];
  return [createAssociatedTokenAccountIdempotentInstruction(user, recipientAta, w, state.quoteMint, state.quoteTokenProgram)];
}

/** The same on a pool: PumpSwap's v2 trades pay the buyback slice into the recipient's quote token account (account 14 of the instruction), which nobody creates for them. */
async function poolRecipientCreates(connection: Connection, state: TradeState, user: PublicKey, swapIxs: TransactionInstruction[]): Promise<TransactionInstruction[]> {
  const sw = state.internal.swap;
  if (state.quoteIsSol || !sw) return [];
  const recipientAta = swapIxs.find((ix) => ix.programId.equals(PUMP_AMM_PROGRAM_ID))?.keys[14]?.pubkey;
  if (!recipientAta) return [];
  const w = sw.globalConfig.buybackFeeRecipients.find((x) => !x.equals(PublicKey.default) && tokenAta(sw.pool.quoteMint, x, sw.quoteTokenProgram).equals(recipientAta));
  if (!w || (await connection.getAccountInfo(recipientAta, "confirmed"))) return [];
  return [createAssociatedTokenAccountIdempotentInstruction(user, recipientAta, w, sw.pool.quoteMint, sw.quoteTokenProgram)];
}

/**
 * A buy for an ordinary wallet: pays at most `quoteIn` quote units (lamports
 * for a SOL coin), fees included, and receives at least the quote's
 * `minTokensOut`. Creates the wallet's coin account when missing; on a SOL
 * pool wraps and unwraps SOL in the same transaction. On a non-SOL pair the
 * wallet must hold the quote token. Never touches the vault.
 */
export async function buildBuyTransaction(p: BuildTradeParams & { quoteIn: bigint; state?: TradeState }): Promise<BuiltTrade<BuyQuote>> {
  const state = p.state ?? (await getTradeState(p.connection, p.mint, p.user));
  const quote = quoteBuy(state, p.quoteIn, p.slippageBps);
  checkSlippageAck(p, quote.slippageBps);
  if (!state.quoteIsSol) {
    const acct = await p.connection.getAccountInfo(tokenAta(state.quoteMint!, p.user, state.quoteTokenProgram!), "confirmed");
    const have = acct ? tokenAccountAmount(acct.data) : 0n;
    if (have < p.quoteIn) throw new Error(`this coin is priced in ${state.quoteMint!.toBase58()}: the wallet holds ${have} of it and the buy needs ${p.quoteIn}`);
  }
  const ixs: TransactionInstruction[] = [];
  if (state.venue === "curve") {
    const q = state.quoteIsSol ? {} : { quoteMint: state.quoteMint!, quoteTokenProgram: state.quoteTokenProgram! };
    const buy = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: p.user, mint: p.mint, spendableQuoteIn: bn(p.quoteIn), minTokensOut: bn(quote.minTokensOut), ...q });
    ixs.push(createAssociatedTokenAccountIdempotentInstruction(p.user, tokenAta(p.mint, p.user), p.user, p.mint, TOKEN_2022_PROGRAM_ID));
    ixs.push(...(await recipientCreates(p.connection, state, p.user, buy.keys[13]!.pubkey)), buy);
  } else {
    const swap = await PUMP_AMM_SDK.buyExactQuoteInV2Instructions(state.internal.swap!, bn(p.quoteIn), bn(quote.minTokensOut));
    ixs.push(...(await poolRecipientCreates(p.connection, state, p.user, swap)), ...swap);
  }
  return finish(p, state.venue as "curve" | "pool", quote, ixs);
}

/**
 * A sale for an ordinary wallet: sells exactly `tokensIn` coin base units for
 * at least the quote's `minQuoteOut`. On a non-SOL pair it creates the
 * wallet's quote token account when missing (the wallet pays that rent once).
 */
export async function buildSellTransaction(p: BuildTradeParams & { tokensIn: bigint; state?: TradeState }): Promise<BuiltTrade<SellQuote>> {
  const state = p.state ?? (await getTradeState(p.connection, p.mint, p.user));
  const quote = quoteSell(state, p.tokensIn, p.slippageBps);
  checkSlippageAck(p, quote.slippageBps);
  const coin = await p.connection.getAccountInfo(tokenAta(p.mint, p.user), "confirmed");
  const have = coin ? tokenAccountAmount(coin.data) : 0n;
  if (have < p.tokensIn) throw new Error(`the wallet holds ${have} base units of this coin and the sale needs ${p.tokensIn}`);
  const ixs: TransactionInstruction[] = [];
  if (state.venue === "curve") {
    const q = state.quoteIsSol ? {} : { quoteMint: state.quoteMint!, quoteTokenProgram: state.quoteTokenProgram! };
    const sell = await PUMP_SDK.getSellV3InstructionRaw({ user: p.user, mint: p.mint, amount: bn(p.tokensIn), quoteAmount: bn(quote.minQuoteOut), ...q });
    if (!state.quoteIsSol) {
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(p.user, tokenAta(state.quoteMint!, p.user, state.quoteTokenProgram!), p.user, state.quoteMint!, state.quoteTokenProgram!));
      ixs.push(...(await recipientCreates(p.connection, state, p.user, sell.keys[13]!.pubkey)));
    }
    ixs.push(sell);
  } else {
    const swap = await PUMP_AMM_SDK.sellV2Instructions(state.internal.swap!, bn(p.tokensIn), bn(quote.minQuoteOut));
    ixs.push(...(await poolRecipientCreates(p.connection, state, p.user, swap)), ...swap);
  }
  return finish(p, state.venue as "curve" | "pool", quote, ixs);
}

/** pump.fun's permissionless `migrate_v2`, for a coin whose curve is complete and whose pool is not open yet. Costs the sender about 0.025 SOL of pump.fun's account rents. */
export async function buildMigrateTransaction(p: { connection: Connection; user: PublicKey; mint: PublicKey; recentBlockhash?: string; computeUnitPriceMicroLamports?: number }): Promise<{ transaction: VersionedTransaction; bytes: number; recentBlockhash: string; lastValidBlockHeight: number | null }> {
  const market = await getCoinMarket(p.connection, p.mint);
  if (market.venue !== "migrating" || !market.quoteMint || !market.quoteTokenProgram) throw new Error("this coin is not waiting for its migration");
  const g = await p.connection.getAccountInfo(pumpGlobalPda(), "confirmed");
  if (!g) throw new Error("pump.fun's Global account was not found on this cluster");
  const isSol = market.quoteMint.equals(WSOL_MINT);
  const ix = await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: PUMP_SDK.decodeGlobal(g).withdrawAuthority, mint: p.mint, user: p.user, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: market.quoteTokenProgram, ...(isSol ? {} : { quoteMint: market.quoteMint }) });
  let blockhash = p.recentBlockhash;
  let lastValidBlockHeight: number | null = null;
  if (!blockhash) {
    const bh = await p.connection.getLatestBlockhash("confirmed");
    blockhash = bh.blockhash;
    lastValidBlockHeight = bh.lastValidBlockHeight;
  }
  const pre = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 })];
  if (p.computeUnitPriceMicroLamports && p.computeUnitPriceMicroLamports > 0) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: p.computeUnitPriceMicroLamports }));
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: p.user, recentBlockhash: blockhash, instructions: [...pre, ix] }).compileToV0Message());
  return { transaction: tx, bytes: tx.serialize().length, recentBlockhash: blockhash, lastValidBlockHeight };
}

/** Instruction that creates a wallet's own token account for `tokenMint` (idempotent): what a holder or team member needs once before a payout in a quote token or a dev-token claim can reach them. About 0.002 SOL. */
export function createTokenAccountInstruction(p: { payer: PublicKey; owner: PublicKey; tokenMint: PublicKey; tokenProgram: PublicKey }): TransactionInstruction {
  return createAssociatedTokenAccountIdempotentInstruction(p.payer, tokenAta(p.tokenMint, p.owner, p.tokenProgram), p.owner, p.tokenMint, p.tokenProgram);
}

// ---- displays ----------------------------------------------------------------------------------
export interface CurveProgress {
  /** 0 to 10000: share of the coins the curve sells that have been sold. 10000 once complete. */
  progressBps: number;
  complete: boolean;
  /** Coins (base units) the curve has sold and still has for sale. */
  tokensSold: bigint;
  tokensLeft: bigint;
  /** Quote units (before fees) still needed to complete the curve; 0 once complete. */
  quoteToComplete: bigint;
  /** Quote units raised so far (the curve's real quote reserves). */
  quoteRaised: bigint;
  quoteMint: PublicKey;
  quoteDecimals: number | null;
}
/** Bonding-curve progress from a market read (`getCoinMarket`); null when the coin has no curve. `initialRealTokens` is pump.fun's Global value (793,100,000 coins today), read by `getCurveProgress`. */
export function curveProgressOf(market: CoinMarket, initialRealTokens: bigint): CurveProgress | null {
  const c = market.curve;
  if (!c || !market.quoteMint) return null;
  if (c.complete) return { progressBps: 10_000, complete: true, tokensSold: initialRealTokens, tokensLeft: 0n, quoteToComplete: 0n, quoteRaised: c.realQuote, quoteMint: market.quoteMint, quoteDecimals: market.quoteDecimals };
  const sold = initialRealTokens > c.realToken ? initialRealTokens - c.realToken : 0n;
  return {
    progressBps: initialRealTokens > 0n ? Number((sold * 10_000n) / initialRealTokens) : 0,
    complete: false,
    tokensSold: sold,
    tokensLeft: c.realToken,
    quoteToComplete: c.virtualToken > c.realToken ? (c.virtualQuote * c.realToken) / (c.virtualToken - c.realToken) : 0n,
    quoteRaised: c.realQuote,
    quoteMint: market.quoteMint,
    quoteDecimals: market.quoteDecimals,
  };
}
export async function getCurveProgress(connection: Connection, mint: PublicKey): Promise<CurveProgress | null> {
  const [market, g] = await Promise.all([getCoinMarket(connection, mint), connection.getAccountInfo(pumpGlobalPda(), "confirmed")]);
  if (!g) throw new Error("pump.fun's Global account was not found on this cluster");
  return curveProgressOf(market, big(PUMP_SDK.decodeGlobal(g).initialRealTokenReserves));
}

export interface MarketCap {
  /** The unit both figures are in. NEVER print them as dollars unless `unit` is "USDC". */
  quoteMint: PublicKey;
  quoteDecimals: number;
  /** "SOL", "USDC", or "token" (a custom pair: show the quote token's own symbol). */
  unit: "SOL" | "USDC" | "token";
  /** Price x the coin's live supply, in quote units. */
  marketCap: bigint;
  /** Price x a fixed 1,000,000,000 coins, in quote units: the figure milestones are measured in. */
  marketCapFixedSupply: bigint;
  /** Quote units per whole coin. */
  pricePerToken: bigint;
  venue: Venue;
  slot: number;
}
/** Market cap of a coin, stating the quote unit. Null when the coin does not exist or sits between curve completion and migration (no price). */
export function marketCapOf(market: CoinMarket): MarketCap | null {
  if (!market.price || !market.venue || !market.quoteMint || market.quoteDecimals === null || market.marketCapFixedSupply === null) return null;
  const unit = market.quoteMint.equals(WSOL_MINT) ? "SOL" : market.quoteMint.equals(USDC_MINT) ? "USDC" : "token";
  return {
    quoteMint: market.quoteMint,
    quoteDecimals: market.quoteDecimals,
    unit,
    marketCap: market.marketCapLiveSupply ?? market.marketCapFixedSupply,
    marketCapFixedSupply: market.marketCapFixedSupply,
    pricePerToken: market.priceQuotePerToken ?? 0n,
    venue: market.venue,
    slot: market.slot,
  };
}
export const getMarketCap = async (connection: Connection, mint: PublicKey): Promise<MarketCap | null> => marketCapOf(await getCoinMarket(connection, mint));

export interface GraduationStatus {
  /** "curve": trading on the bonding curve. "migrating": curve complete, pool not open, no trading. "pool": trading on PumpSwap. "none": no such coin. */
  status: Venue | "none";
  curveComplete: boolean;
  /** The canonical PumpSwap pool once it exists. */
  pool: PublicKey | null;
  quoteMint: PublicKey | null;
}
export function graduationStatusOf(market: CoinMarket): GraduationStatus {
  return { status: market.venue ?? "none", curveComplete: !!market.curve?.complete, pool: market.pool?.address ?? null, quoteMint: market.quoteMint };
}
export const getGraduationStatus = async (connection: Connection, mint: PublicKey): Promise<GraduationStatus> => graduationStatusOf(await getCoinMarket(connection, mint));

export type HolderLabel = "bonding-curve" | "pool" | "vault" | "dev-lock" | "burn" | "boost-vault";
export interface TopHolder {
  owner: PublicKey;
  tokenAccount: PublicKey;
  amount: bigint;
  /** Share of the coin's live supply, basis points. */
  shareBps: number;
}
export interface TopHolders {
  /** Wallets only, largest first: the curve, the pool's vaults, the vault's own accounts, its dev lock and burn addresses are left out. */
  holders: TopHolder[];
  /** What was left out, with a label, for a "where the rest is" line. */
  excluded: (TopHolder & { label: HolderLabel })[];
  supply: bigint;
  slot: number;
}
/**
 * The largest holders of a coin (from the RPC's 20 largest token accounts, so
 * at most 20 rows before exclusions). Pass `programId` to also label and leave
 * out the vault's inbox and dev lock.
 */
export async function getTopHolders(connection: Connection, mint: PublicKey, opts: { programId?: PublicKey; limit?: number } = {}): Promise<TopHolders> {
  const [largest, market] = await Promise.all([connection.getTokenLargestAccounts(mint, "confirmed"), getCoinMarket(connection, mint)]);
  const accounts = largest.value.filter((a) => BigInt(a.amount) > 0n);
  const infos = await connection.getMultipleAccountsInfo(accounts.map((a) => a.address), "confirmed");
  const supply = market.supply ?? 0n;
  const curve = bondingCurvePda(mint);
  const labels = new Map<string, HolderLabel>([[curve.toBase58(), "bonding-curve"], [pumpPoolAuthorityPda(mint).toBase58(), "pool"]]);
  const accountLabels = new Map<string, HolderLabel>();
  for (const b of BURN_ADDRESSES) labels.set(b, "burn");
  if (market.quoteMint) {
    const pool = canonicalPoolPda(mint, market.quoteMint);
    labels.set(pool.toBase58(), "pool");
    labels.set(boostVaultAuthorityPda(pool).toBase58(), "boost-vault");
  }
  if (market.pool) accountLabels.set(market.pool.poolBaseTokenAccount.toBase58(), "pool");
  if (opts.programId) {
    labels.set(inboxPda(opts.programId, mint).toBase58(), "vault");
    labels.set(vaultPda(opts.programId, mint).toBase58(), "vault");
    accountLabels.set(devLockPda(opts.programId, mint).toBase58(), "dev-lock");
  }
  const holders: TopHolder[] = [];
  const excluded: TopHolders["excluded"] = [];
  accounts.forEach((a, i) => {
    const info = infos[i];
    if (!info || info.data.length < 72) return;
    const owner = new PublicKey(info.data.subarray(32, 64));
    const amount = BigInt(a.amount);
    const row: TopHolder = { owner, tokenAccount: a.address, amount, shareBps: supply > 0n ? Number((amount * 10_000n) / supply) : 0 };
    const label = accountLabels.get(a.address.toBase58()) ?? labels.get(owner.toBase58());
    if (label) excluded.push({ ...row, label });
    else holders.push(row);
  });
  return { holders: holders.slice(0, opts.limit ?? 20), excluded, supply, slot: largest.context.slot };
}

// ---- recent trades ----------------------------------------------------------------------------------
/**
 * One trade of a coin, as the keeper indexes it into the `trades` table and
 * as `parseTradeEvents` returns it. Amounts are bigint base units; every fee
 * figure is copied from pump.fun's event, never computed from a schedule.
 */
export interface TradeRecord {
  mint: PublicKey;
  signature: string;
  /** Position of the event among the pump.fun events of the transaction. */
  eventIndex: number;
  slot: number;
  /** Unix seconds; null when the node did not report a block time. */
  blockTime: number | null;
  /** "curve-completion": the part of a curve-completing buy that pump.fun fills at the future pool's price. */
  venue: "curve" | "curve-completion" | "pool";
  /** "boost": pump.fun bought and burned with the pool's boost vault; there is no trader. */
  side: "buy" | "sell" | "boost";
  trader: PublicKey | null;
  /** Coin base units bought or sold. */
  tokenAmount: bigint;
  /** Quote units the trader paid (buy) or received (sell), fees included. */
  quoteAmount: bigint;
  quoteMint: PublicKey;
  feeProtocol: bigint;
  feeCreator: bigint;
  feeLp: bigint;
  /**
   * pump.fun's first-slot fee on this trade (`block0_fee`), part of
   * `feeProtocol`. 0 on a pool trade, on a coin created before pump.fun added
   * the field, and on a row read by the fallback decoder.
   */
  feeBlock0: bigint;
  /**
   * pump.fun's buyback slice of this trade (`buyback_fee`): it buys and burns
   * on the coin's pool later. MEASURED (tests/p0-quotes.test.ts, test E6,
   * local validator, mainnet snapshot of 2026-11-28): it is INSIDE
   * `feeProtocol`, on the curve and on PumpSwap, half of it at the rate that
   * snapshot carries. A wallet pays the two or three fees and nothing on top,
   * so never add this to `feeProtocol`.
   */
  feeBuyback: bigint;
  /** Spot price after the trade as a fraction: quote units per coin base unit (reserves after the trade). */
  priceNum: bigint;
  priceDen: bigint;
  /** Price after the trade x 1,000,000,000 coins, in quote units. */
  marketCapAfter: bigint;
}
/** Price of a trade record in quote units per whole coin, as a decimal string with 12 digits after the point (for a NUMERIC column or a chart). */
export function tradePrice(t: Pick<TradeRecord, "priceNum" | "priceDen">, coinDecimals = 6): string {
  if (t.priceDen === 0n) return "0";
  const scaled = (t.priceNum * 10n ** BigInt(coinDecimals) * 10n ** 12n) / t.priceDen;
  const s = scaled.toString().padStart(13, "0");
  return `${s.slice(0, -12)}.${s.slice(-12)}`;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error("not base58");
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of s) {
    if (ch !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}
// Anchor emits an event as a self-CPI whose data is this tag, then the event's
// own 8-byte discriminator, then its Borsh body.
const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
const D = {
  trade: Uint8Array.from(PUMP_DISCRIMINATORS.pump.events.TradeEvent),
  postComplete: Uint8Array.from(PUMP_DISCRIMINATORS.pump.events.PostCompleteBuyEvent),
  buy: Uint8Array.from(PUMP_DISCRIMINATORS.pumpAmm.events.BuyEvent),
  sell: Uint8Array.from(PUMP_DISCRIMINATORS.pumpAmm.events.SellEvent),
  boost: Uint8Array.from(PUMP_DISCRIMINATORS.pumpAmm.events.BoostBuyAndBurnEvent),
};
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const fixedCap = (num: bigint, den: bigint) => (den > 0n ? (num * FIXED_SUPPLY) / den : 0n);

// ---- event fields ----------------------------------------------------------
// Rows are built from field NAMES, so the same builder serves the vendored-IDL
// decoder (snake_case, every field) and pump-sdk's older decoder (camelCase,
// without the fields its IDL predates, which then read as 0).
type EventFields = Readonly<Record<string, unknown>>;
const camel = (name: string) => name.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
const field = (d: EventFields, name: string): unknown => (name in d ? d[name] : d[camel(name)]);
const num = (d: EventFields, name: string): bigint => {
  const v = field(d, name);
  return v === undefined || v === null ? 0n : big(v as { toString(): string });
};
const pubkey = (d: EventFields, name: string): PublicKey | null => (field(d, name) as PublicKey | undefined) ?? null;
const isTrue = (d: EventFields, name: string): boolean => field(d, name) === true;
/** The curve stores the zero key for a SOL coin, and pump-sdk's decoder may leave the field out. */
const quoteMintOf = (d: EventFields, fallback: PublicKey): PublicKey => {
  const k = pubkey(d, "quote_mint");
  return !k || k.equals(PublicKey.default) ? fallback : k;
};

export interface ParseTradeFilter {
  /** The coin. */
  mint: PublicKey;
  /** Its canonical PumpSwap pool (`canonicalPoolPda(mint, quoteMint)`); needed to pick out pool trades. */
  pool?: PublicKey;
  /** The coin's quote mint, recorded on pool trades (the pool events do not carry it). Default wrapped SOL. */
  quoteMint?: PublicKey;
}
type RowCommon = Pick<TradeRecord, "mint" | "signature" | "slot" | "blockTime">;

/** A curve trade (`TradeEvent`). */
function curveRow(d: EventFields, common: RowCommon, eventIndex: number, filter: ParseTradeFilter): TradeRecord | null {
  if (!pubkey(d, "mint")?.equals(filter.mint)) return null;
  const quote = num(d, "quote_amount");
  const amount = quote > 0n ? quote : num(d, "sol_amount");
  // MEASURED (tests/p0-quotes.test.ts, test E6): `buyback_fee` and `block0_fee`
  // are both inside `fee`. A wallet's balance moves by exactly `quote_amount`
  // and these two fees, on SOL and on USDC, in the creation slot and after it,
  // so the buyback slice must not be added here.
  const fees = num(d, "fee") + num(d, "creator_fee");
  const vq = num(d, "virtual_quote_reserves") > 0n ? num(d, "virtual_quote_reserves") : num(d, "virtual_sol_reserves");
  const vt = num(d, "virtual_token_reserves");
  const isBuy = isTrue(d, "is_buy");
  return {
    ...common,
    eventIndex,
    venue: "curve",
    side: isBuy ? "buy" : "sell",
    trader: pubkey(d, "user"),
    tokenAmount: num(d, "token_amount"),
    quoteAmount: isBuy ? amount + fees : amount - fees,
    quoteMint: quoteMintOf(d, WSOL_MINT),
    feeProtocol: num(d, "fee"),
    feeCreator: num(d, "creator_fee"),
    feeLp: 0n,
    feeBlock0: num(d, "block0_fee"),
    feeBuyback: num(d, "buyback_fee"),
    priceNum: vq,
    priceDen: vt,
    marketCapAfter: fixedCap(vq, vt),
  };
}

/** The part of a curve-completing buy pump.fun fills at the new pool's price (`PostCompleteBuyEvent`). */
function completionRow(d: EventFields, common: RowCommon, eventIndex: number, filter: ParseTradeFilter): TradeRecord | null {
  if (!pubkey(d, "mint")?.equals(filter.mint)) return null;
  const priceNum = num(d, "pool_quote_reserves_after");
  const priceDen = num(d, "pool_base_reserves_after");
  return {
    ...common,
    eventIndex,
    venue: "curve-completion",
    side: "buy",
    trader: pubkey(d, "user"),
    tokenAmount: num(d, "base_out"),
    quoteAmount: num(d, "quote_in"),
    quoteMint: quoteMintOf(d, WSOL_MINT),
    feeProtocol: num(d, "fee"),
    feeCreator: num(d, "creator_fee"),
    feeLp: 0n,
    feeBlock0: num(d, "block0_fee"),
    feeBuyback: num(d, "buyback_fee"),
    priceNum,
    priceDen,
    marketCapAfter: fixedCap(priceNum, priceDen),
  };
}

/**
 * A pool trade (`BuyEvent` / `SellEvent`).
 *
 * MEASURED (tests/p0-quotes.test.ts, test E6): for a sale and for `buy_v2`
 * the `quoteAmount` below is the wallet's real balance change. For
 * `buy_exact_quote_in_v2` (the buy `buildBuyTransaction` sends) PumpSwap
 * writes what the wallet paid into `quote_amount_in` and the amount after the
 * three fees into `user_quote_amount_in`, the other way round from `buy_v2`,
 * so for that instruction this row is short by the lp, protocol and creator
 * fees. Not fixed here; the test keeps it visible as a "todo".
 */
function poolRow(d: EventFields, side: "buy" | "sell", common: RowCommon, eventIndex: number, filter: ParseTradeFilter): TradeRecord | null {
  if (!filter.pool || !pubkey(d, "pool")?.equals(filter.pool)) return null;
  const reserves = num(d, "pool_quote_token_reserves") + num(d, "virtual_quote_reserves");
  const priceNum = side === "buy" ? reserves + num(d, "quote_amount_in_with_lp_fee") : reserves - num(d, "quote_amount_out_without_lp_fee");
  const priceDen = side === "buy" ? num(d, "pool_base_token_reserves") - num(d, "base_amount_out") : num(d, "pool_base_token_reserves") + num(d, "base_amount_in");
  const positive = priceNum > 0n ? priceNum : 0n;
  return {
    ...common,
    eventIndex,
    venue: "pool",
    side,
    trader: pubkey(d, "user"),
    tokenAmount: side === "buy" ? num(d, "base_amount_out") : num(d, "base_amount_in"),
    // Measured (tests/p0-quotes.test.ts E6): `buy_v2` writes what the wallet paid
    // into `user_quote_amount_in`, `buy_exact_quote_in_v2` writes it into
    // `quote_amount_in` and the after-fee amount into `user_quote_amount_in`.
    // The larger of the two is what the wallet paid in both.
    quoteAmount: side === "buy" ? larger(num(d, "user_quote_amount_in"), num(d, "quote_amount_in")) : num(d, "user_quote_amount_out"),
    quoteMint: filter.quoteMint ?? WSOL_MINT,
    feeProtocol: num(d, "protocol_fee"),
    feeCreator: num(d, "coin_creator_fee"),
    feeLp: num(d, "lp_fee"),
    feeBlock0: 0n, // PumpSwap trades are never in scope for the first-slot fee
    feeBuyback: num(d, "buyback_fee"),
    priceNum: positive,
    priceDen,
    marketCapAfter: fixedCap(positive, priceDen),
  };
}

/** pump.fun buying and burning with the pool's boost vault (`BoostBuyAndBurnEvent`): no trader, and a real price. */
function boostRow(d: EventFields, common: RowCommon, eventIndex: number, filter: ParseTradeFilter): TradeRecord | null {
  if (!filter.pool || !pubkey(d, "pool")?.equals(filter.pool)) return null;
  // P0.10: the event carries the reserves after the burn, so the row no longer
  // has to be written with a zero price. `virtual_quote_reserves` is signed.
  const priceNum = num(d, "real_quote_reserves_after") + num(d, "virtual_quote_reserves");
  const priceDen = num(d, "base_reserves_after");
  const positive = priceNum > 0n ? priceNum : 0n;
  return {
    ...common,
    eventIndex,
    venue: "pool",
    side: "boost",
    trader: null,
    tokenAmount: num(d, "base_amount_burned"),
    quoteAmount: num(d, "quote_amount_in_used"),
    quoteMint: filter.quoteMint ?? WSOL_MINT,
    feeProtocol: 0n,
    feeCreator: 0n,
    feeLp: 0n,
    feeBlock0: 0n,
    feeBuyback: 0n,
    priceNum: positive,
    priceDen,
    marketCapAfter: fixedCap(positive, priceDen),
  };
}

/**
 * Every trade of `filter.mint` in a fetched transaction, decoded from pump.fun's
 * and PumpSwap's own events (they are emitted as inner instructions, so the
 * transaction must be fetched with its metadata). Failed transactions give [].
 *
 * Events are decoded against the vendored official IDLs. If one does not
 * decode (a field removed upstream, say), the row is read again with
 * @pump-fun/pump-sdk's older decoder, which does not know the newest fields
 * and reports them as 0, so an upgrade never silently drops a trade.
 */
export function parseTradeEvents(tx: VersionedTransactionResponse | null, signature: string, filter: ParseTradeFilter): TradeRecord[] {
  if (!tx || !tx.meta || tx.meta.err) return [];
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
  const out: TradeRecord[] = [];
  let index = 0;
  const common: RowCommon = { mint: filter.mint, signature, slot: tx.slot, blockTime: tx.blockTime ?? null };
  for (const group of tx.meta.innerInstructions ?? []) {
    for (const ix of group.instructions) {
      const program = keys.get(ix.programIdIndex);
      if (!program) continue;
      const isPump = program.equals(PUMP_PROGRAM_ID);
      const isAmm = program.equals(PUMP_AMM_PROGRAM_ID);
      if (!isPump && !isAmm) continue;
      let data: Uint8Array;
      try {
        data = base58Decode(ix.data);
      } catch {
        continue;
      }
      if (data.length < 16 || !eq(data.subarray(0, 8), EVENT_IX_TAG)) continue;
      const payload = data.subarray(8); // the event's own discriminator, then its body
      const d = payload.subarray(0, 8);
      const eventIndex = index++;
      let row: TradeRecord | null = null;
      let decoded: DecodedPumpEvent<string> | null = null;
      let failed = false;
      try {
        decoded = isPump ? decodePumpEvent(payload) : decodePumpAmmEvent(payload);
      } catch {
        failed = true; // a body shorter than this layout: try the older decoder below
      }
      if (decoded) {
        if (decoded.name === "TradeEvent") row = curveRow(decoded.data, common, eventIndex, filter);
        else if (decoded.name === "PostCompleteBuyEvent") row = completionRow(decoded.data, common, eventIndex, filter);
        else if (decoded.name === "BuyEvent") row = poolRow(decoded.data, "buy", common, eventIndex, filter);
        else if (decoded.name === "SellEvent") row = poolRow(decoded.data, "sell", common, eventIndex, filter);
        else if (decoded.name === "BoostBuyAndBurnEvent") row = boostRow(decoded.data, common, eventIndex, filter);
      } else if (failed) {
        const body = Buffer.from(payload.subarray(8));
        try {
          if (isPump && eq(d, D.trade)) row = curveRow(PUMP_SDK.decodeTradeEventBc(body) as unknown as EventFields, common, eventIndex, filter);
          else if (isPump && eq(d, D.postComplete)) row = completionRow(PUMP_SDK.decodePostCompleteBuyEvent(body) as unknown as EventFields, common, eventIndex, filter);
          else if (isAmm && eq(d, D.buy)) row = poolRow(PUMP_SDK.decodeBuyEventAmm(body) as unknown as EventFields, "buy", common, eventIndex, filter);
          else if (isAmm && eq(d, D.sell)) row = poolRow(PUMP_SDK.decodeSellEventAmm(body) as unknown as EventFields, "sell", common, eventIndex, filter);
        } catch {
          // an event layout neither decoder knows: skip it rather than guess
        }
      }
      if (row) out.push(row);
    }
  }
  return out;
}

export interface FetchTradesResult {
  /** Oldest first. */
  trades: TradeRecord[];
  /** Newest signature looked at: pass it as `until` next time. */
  newest: string | null;
}
/**
 * Recent trades straight from the chain, without the keeper's database: reads
 * the newest `limit` transactions of the coin's bonding curve (or, with
 * `pool`, of its PumpSwap pool) and decodes them. One RPC call per
 * transaction, so keep `limit` small in a browser; the indexed `trades` table
 * is the source for a chart.
 */
export async function fetchRecentTrades(connection: Connection, filter: ParseTradeFilter, opts: { venue?: "curve" | "pool"; limit?: number; until?: string } = {}): Promise<FetchTradesResult> {
  const address = opts.venue === "pool" ? filter.pool : bondingCurvePda(filter.mint);
  if (!address) throw new Error("pass filter.pool to read pool trades");
  const sigs = await connection.getSignaturesForAddress(address, { limit: opts.limit ?? 25, until: opts.until }, "confirmed");
  const trades: TradeRecord[] = [];
  for (const s of [...sigs].reverse()) {
    if (s.err) continue;
    const tx = await connection.getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    trades.push(...parseTradeEvents(tx, s.signature, filter));
  }
  return { trades, newest: sigs[0]?.signature ?? null };
}
