import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  DEFAULT_CURVE_SLIPPAGE_BPS,
  DEFAULT_POOL_SLIPPAGE_BPS,
  USDC_MINT,
  WSOL_MINT,
  curveProgressOf,
  explainTradeError,
  graduationStatusOf,
  marketCapOf,
  parseTradeEvents,
  quoteBuy,
  resolveSlippageBps,
  tradePrice,
  type CoinMarket,
  type TradeState,
} from "../src/index.js";

const mint = Keypair.generate().publicKey;
const curve = { address: PublicKey.default, virtualToken: 1_073_000_000_000_000n, virtualQuote: 30_000_000_000n, realToken: 793_100_000_000_000n, realQuote: 0n, complete: false, creator: PublicKey.default, isMayhemMode: false, isCashbackCoin: false, isHolderReward: false, quoteMint: WSOL_MINT, creatorFeeBps: 0n, seed: 30_000_000_000n, migrated: false };
const market = (over: Partial<CoinMarket> = {}): CoinMarket => ({
  mint,
  slot: 1,
  curve,
  pool: null,
  quoteMint: WSOL_MINT,
  quoteTokenProgram: TOKEN_PROGRAM_ID,
  quoteDecimals: 9,
  supply: 1_000_000_000_000_000n,
  decimals: 6,
  graduated: false,
  venue: "curve",
  price: { num: curve.virtualQuote, den: curve.virtualToken },
  priceQuotePerToken: (curve.virtualQuote * 1_000_000n) / curve.virtualToken,
  marketCapFixedSupply: (curve.virtualQuote * 1_000_000_000_000_000n) / curve.virtualToken,
  marketCapLiveSupply: (curve.virtualQuote * 1_000_000_000_000_000n) / curve.virtualToken,
  unsupportedReason: null,
  ...over,
});

test("slippage: defaults per venue, the allowed range", () => {
  assert.deepEqual([resolveSlippageBps("curve"), resolveSlippageBps("pool"), resolveSlippageBps("curve", 10), resolveSlippageBps("pool", 2500)], [DEFAULT_CURVE_SLIPPAGE_BPS, DEFAULT_POOL_SLIPPAGE_BPS, 10, 2500]);
  assert.deepEqual([DEFAULT_CURVE_SLIPPAGE_BPS, DEFAULT_POOL_SLIPPAGE_BPS], [300, 100]);
  for (const bad of [9, 2501, 0, -1, 1.5, Number.NaN]) assert.throws(() => resolveSlippageBps("curve", bad), /10 to 2500/);
});

test("curve progress, market cap and graduation status read from one market", () => {
  const initial = 793_100_000_000_000n;
  const fresh = curveProgressOf(market(), initial)!;
  assert.deepEqual([fresh.progressBps, fresh.complete, fresh.tokensSold, fresh.tokensLeft], [0, false, 0n, initial]);
  assert.equal(fresh.quoteToComplete, (curve.virtualQuote * curve.realToken) / (curve.virtualToken - curve.realToken));
  // a quarter of what the curve sells has been sold
  const sold = initial / 4n;
  const k = curve.virtualQuote * curve.virtualToken;
  const vt = curve.virtualToken - sold;
  const later = { ...curve, virtualToken: vt, virtualQuote: k / vt, realToken: initial - sold, realQuote: k / vt - curve.virtualQuote };
  const p = curveProgressOf(market({ curve: later }), initial)!;
  assert.deepEqual([p.progressBps, p.tokensSold, p.quoteRaised], [2500, sold, later.realQuote]);
  assert.ok(p.quoteToComplete < fresh.quoteToComplete);
  const done = curveProgressOf(market({ curve: { ...curve, complete: true, virtualToken: 0n, realToken: 0n }, venue: "migrating", price: null }), initial)!;
  assert.deepEqual([done.progressBps, done.complete, done.quoteToComplete], [10_000, true, 0n]);
  assert.equal(curveProgressOf(market({ curve: null, quoteMint: null, venue: null }), initial), null);

  const cap = marketCapOf(market())!;
  assert.deepEqual([cap.unit, cap.quoteDecimals, cap.venue, cap.marketCapFixedSupply], ["SOL", 9, "curve", 27_958_993_476n]);
  // burns lower the live-supply figure, never the fixed-supply reading milestones use
  const burned = marketCapOf(market({ supply: 900_000_000_000_000n, marketCapLiveSupply: (curve.virtualQuote * 900_000_000_000_000n) / curve.virtualToken }))!;
  assert.ok(burned.marketCap < burned.marketCapFixedSupply && burned.marketCapFixedSupply === cap.marketCapFixedSupply);
  assert.equal(marketCapOf(market({ quoteMint: USDC_MINT, quoteDecimals: 6 }))!.unit, "USDC");
  assert.equal(marketCapOf(market({ quoteMint: Keypair.generate().publicKey, quoteDecimals: 8 }))!.unit, "token", "a custom pair is never shown as SOL or dollars");
  assert.equal(marketCapOf(market({ venue: "migrating", price: null })), null);

  assert.deepEqual(graduationStatusOf(market()), { status: "curve", curveComplete: false, pool: null, quoteMint: WSOL_MINT });
  assert.equal(graduationStatusOf(market({ venue: "migrating", curve: { ...curve, complete: true } })).status, "migrating");
  assert.equal(graduationStatusOf(market({ venue: null, curve: null })).status, "none");
});

test("quotes refuse what cannot be traded, in plain words", () => {
  const state = (m: CoinMarket): TradeState => ({ mint, user: null, market: m, venue: m.venue, quoteMint: m.quoteMint, quoteTokenProgram: m.quoteTokenProgram, quoteDecimals: m.quoteDecimals, quoteIsSol: true, fees: null, buysDisabled: false, sellsDisabled: false, internal: { global: null, feeConfig: null, bondingCurve: null, curveBaseTokenBalance: null, mintSupply: null, swap: null } });
  assert.throws(() => quoteBuy(state(market({ venue: null, curve: null })), 1n), /does not exist/);
  assert.throws(() => quoteBuy(state(market({ venue: "migrating", price: null })), 1n), /migration/);
  assert.throws(() => quoteBuy({ ...state(market()), fees: { protocolBps: 95n, creatorBps: 30n, lpBps: 0n, totalBps: 125n } }, 0n), /more than 0/);
  assert.throws(() => quoteBuy({ ...state(market()), fees: { protocolBps: 95n, creatorBps: 30n, lpBps: 0n, totalBps: 125n } }, 1n, 5000), /10 to 2500/);
  assert.match(explainTradeError('{"InstructionError":[2,{"Custom":6002}]}'), /slippage/);
  assert.match(explainTradeError("Program log: AnchorError ... Error Code: BondingCurveComplete"), /completed/);
  assert.match(explainTradeError("Error Code: DisabledBuy"), /paused buying/);
  assert.match(explainTradeError("Transfer: insufficient lamports 1, need 2"), /does not hold enough/);
  assert.match(explainTradeError("something else"), /would fail/);
});

test("tradePrice: quote units per whole coin with twelve decimals; parseTradeEvents ignores what is not a trade", () => {
  assert.equal(tradePrice({ priceNum: 30_000_000_000n, priceDen: 1_073_000_000_000_000n }), "27.958993476234");
  assert.equal(tradePrice({ priceNum: 1n, priceDen: 3n }), "333333.333333333333");
  assert.equal(tradePrice({ priceNum: 5n, priceDen: 0n }), "0");
  assert.deepEqual(parseTradeEvents(null, "sig", { mint }), []);
  const failed = { slot: 1, blockTime: 1, meta: { err: { InstructionError: [0, "Custom"] }, innerInstructions: [] }, transaction: { message: {} } } as never;
  assert.deepEqual(parseTradeEvents(failed, "sig", { mint }), [], "a failed transaction traded nothing");
});
