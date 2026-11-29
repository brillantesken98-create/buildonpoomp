import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BN from "bn.js";
import { type Connection, Keypair, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import { BorshCoder } from "@coral-xyz/anchor";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { FEE_CONFIG_CURRENT_SIZE } from "@pump-fun/pump-sdk";
import {
  DEFAULT_CURVE_SLIPPAGE_BPS,
  DEFAULT_POOL_SLIPPAGE_BPS,
  PUMP_AMM_ERRORS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_ERRORS,
  PUMP_FIELDS,
  PUMP_PROGRAM_ID,
  TRADE_FAILURE_SENTENCES,
  USDC_MINT,
  VAULT_ERRORS,
  WSOL_MINT,
  bondingCurvePda,
  canonicalPoolPda,
  classifyTradeError,
  curveProgressOf,
  decodePumpError,
  explainTradeError,
  getTradeState,
  graduationStatusOf,
  inboxPda,
  marketCapOf,
  parseTradeEvents,
  pumpFeeConfigPda,
  pumpGlobalPda,
  quoteBuy,
  resolveSlippageBps,
  tradeFailureOf,
  tradePrice,
  type CoinMarket,
  type TradeFailure,
  type TradeState,
} from "../src/index.js";
import { PUMP_AMM_EVENT_IDL, PUMP_EVENT_IDL } from "../src/pump-events.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sdkDir = path.resolve(here, "..");
const spike = path.resolve(here, "../../../scripts/spike");

const mint = Keypair.generate().publicKey;
const curve = {
  address: PublicKey.default,
  virtualToken: 1_073_000_000_000_000n,
  virtualQuote: 30_000_000_000n,
  realToken: 793_100_000_000_000n,
  realQuote: 0n,
  complete: false,
  creator: PublicKey.default,
  isMayhemMode: false,
  isCashbackCoin: false,
  isHolderReward: false,
  quoteMint: WSOL_MINT,
  creatorFeeBps: 0n,
  seed: 30_000_000_000n,
  creatorFeeWaiting: 0n,
  protocolFeesWaiting: 0n,
  createdAtSlot: 0n,
  migrated: false,
};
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

const quoteOnlyState = (m: CoinMarket): TradeState => ({
  mint,
  user: null,
  market: m,
  venue: m.venue,
  quoteMint: m.quoteMint,
  quoteTokenProgram: m.quoteTokenProgram,
  quoteDecimals: m.quoteDecimals,
  quoteIsSol: true,
  fees: null,
  buysDisabled: false,
  sellsDisabled: false,
  block0: null,
  internal: { global: null, feeConfig: null, bondingCurve: null, curveBaseTokenBalance: null, mintSupply: null, swap: null },
});

test("quotes refuse what cannot be traded, in plain words", () => {
  const state = quoteOnlyState;
  assert.throws(() => quoteBuy(state(market({ venue: null, curve: null })), 1n), /does not exist/);
  assert.throws(() => quoteBuy(state(market({ venue: "migrating", price: null })), 1n), /migration/);
  assert.throws(() => quoteBuy({ ...state(market()), fees: { protocolBps: 95n, creatorBps: 30n, lpBps: 0n, totalBps: 125n } }, 0n), /more than 0/);
  assert.throws(() => quoteBuy({ ...state(market()), fees: { protocolBps: 95n, creatorBps: 30n, lpBps: 0n, totalBps: 125n } }, 1n, 5000), /10 to 2500/);
});

// ---- U4 (P0.6): the failing PROGRAM decides what a number means -------------
const hex = (code: number) => `0x${code.toString(16)}`;
/** The shape a node really logs: the program's own frame, then the failure line. */
const failureLog = (programId: PublicKey, code: number, name?: string) =>
  [
    `Program ${programId.toBase58()} invoke [1]`,
    ...(name ? [`Program log: AnchorError occurred. Error Code: ${name}. Error Number: ${code}. Error Message: something.`] : []),
    `Program ${programId.toBase58()} consumed 12345 of 400000 compute units`,
    `Program ${programId.toBase58()} failed: custom program error: ${hex(code)}`,
  ].join("\n");

test("decodePumpError reads the program out of the logs, then that program's own table", () => {
  // the same number, one program apart
  const curveSide = decodePumpError(failureLog(PUMP_PROGRAM_ID, 6002, "TooMuchSolRequired"));
  assert.deepEqual(curveSide, { program: "pump", code: 6002, name: "TooMuchSolRequired" });
  const poolSide = decodePumpError(failureLog(PUMP_AMM_PROGRAM_ID, 6002));
  assert.deepEqual(poolSide, { program: "pumpswap", code: 6002, name: "ZeroQuoteAmount" });
  assert.equal(classifyTradeError(curveSide, "curve"), "slippage");
  assert.equal(classifyTradeError(poolSide, "pool"), "unknown", "6002 on PumpSwap is not a slippage failure");

  // every row of the P0.6 table, by program
  const rows: [PublicKey, number, "curve" | "pool", TradeFailure, string][] = [
    [PUMP_PROGRAM_ID, 6002, "curve", "slippage", "TooMuchSolRequired"],
    [PUMP_PROGRAM_ID, 6003, "curve", "slippage", "TooLittleSolReceived"],
    [PUMP_PROGRAM_ID, 6042, "curve", "slippage", "BuySlippageBelowMinTokensOut"],
    [PUMP_PROGRAM_ID, 6005, "curve", "curve-complete", "BondingCurveComplete"],
    [PUMP_PROGRAM_ID, 6081, "curve", "curve-complete", "BondingCurveAlreadyMigrated"],
    [PUMP_PROGRAM_ID, 6040, "curve", "wallet-short", "BuyNotEnoughSolToCoverRent"],
    [PUMP_PROGRAM_ID, 6041, "curve", "wallet-short", "BuyNotEnoughSolToCoverFees"],
    [PUMP_PROGRAM_ID, 6021, "curve", "amount-too-big", "NotEnoughTokensToBuy"],
    [PUMP_PROGRAM_ID, 6094, "curve", "coin-type", "CashbackCoinNotSupported"],
    [PUMP_PROGRAM_ID, 6113, "curve", "first-slot-route", "MultiHopBlock0TaxLegRequired"],
    [PUMP_AMM_PROGRAM_ID, 6004, "pool", "slippage", "ExceededSlippage"],
    [PUMP_AMM_PROGRAM_ID, 6040, "pool", "slippage", "BuySlippageBelowMinBaseAmountOut"],
    [PUMP_AMM_PROGRAM_ID, 6020, "pool", "paused-buy", "DisabledBuy"],
    [PUMP_AMM_PROGRAM_ID, 6021, "pool", "paused-sell", "DisabledSell"],
    [PUMP_AMM_PROGRAM_ID, 6079, "pool", "coin-type", "CashbackCoinNotSupported"],
  ];
  for (const [programId, code, venue, failure, name] of rows) {
    const e = decodePumpError(failureLog(programId, code, name));
    assert.equal(e.name, name, `${programId.toBase58()} ${code}`);
    assert.equal(e.code, code);
    assert.equal(classifyTradeError(e, venue), failure, `${name} (${code})`);
    assert.equal(explainTradeError(failureLog(programId, code, name), venue), TRADE_FAILURE_SENTENCES[failure]);
  }
  // the names this file maps are the names the vendored IDLs really use
  for (const [, code, , , name] of rows) {
    const table = rows.find((r) => r[1] === code && r[4] === name)![0].equals(PUMP_PROGRAM_ID) ? PUMP_ERRORS : PUMP_AMM_ERRORS;
    assert.equal(table[code], name);
  }
  // 6040 is a balance problem on the curve and a slippage failure on the pool
  assert.notEqual(classifyTradeError(decodePumpError(failureLog(PUMP_PROGRAM_ID, 6040)), "curve"), classifyTradeError(decodePumpError(failureLog(PUMP_AMM_PROGRAM_ID, 6040)), "pool"));

  // bare digits in an unrelated log line are not an error code
  assert.deepEqual(decodePumpError("Program log: bought 6002 coins for 6005 lamports"), { program: "other", code: null, name: null });
  assert.equal(tradeFailureOf("Program log: bought 6002 coins for 6005 lamports"), "unknown");
  assert.equal(explainTradeError("Program log: bought 6002 coins"), TRADE_FAILURE_SENTENCES.unknown);
  // another program's failure is not read as pump.fun's
  const stranger = Keypair.generate().publicKey;
  assert.deepEqual(decodePumpError(failureLog(stranger, 6042)), { program: "other", code: null, name: null });
  assert.equal(tradeFailureOf(failureLog(stranger, 6042), "curve"), "unknown", "a hostile program in the same transaction cannot pick our sentence");

  // the RPC error object on its own carries a number but no program: it is read as the venue's
  const json = '{"InstructionError":[2,{"Custom":6042}]}';
  assert.deepEqual(decodePumpError(json), { program: "other", code: 6042, name: null });
  assert.equal(tradeFailureOf(json, "curve"), "slippage");
  assert.equal(tradeFailureOf(json, "pool"), "unknown", "6042 on PumpSwap is OnlyPumpPoolsMayhemMode");
  // a program frame always wins over the bare number
  assert.equal(decodePumpError(`${json}\n${failureLog(PUMP_AMM_PROGRAM_ID, 6020, "DisabledBuy")}`).program, "pumpswap");

  // the system and token programs say a wallet is short in words, not in a code
  assert.equal(tradeFailureOf("Transfer: insufficient lamports 1, need 2"), "wallet-short");
  assert.equal(tradeFailureOf("Program log: Error: insufficient funds"), "wallet-short");
  assert.equal(explainTradeError("Transfer: insufficient lamports 1, need 2"), TRADE_FAILURE_SENTENCES["wallet-short"]);

  // the innermost frame is the real reason: the vault's crank failing inside PumpSwap
  const vaultProgramId = Keypair.generate().publicKey;
  const chain = [failureLog(PUMP_AMM_PROGRAM_ID, 6020, "DisabledBuy"), `Program ${vaultProgramId.toBase58()} failed: custom program error: ${hex(6020)}`].join("\n");
  assert.deepEqual(decodePumpError(chain, { vaultProgramId }), { program: "pumpswap", code: 6020, name: "DisabledBuy" });
  // the vault's own errors are named from its IDL and are never a trade sentence
  const own = decodePumpError(failureLog(vaultProgramId, 6101), { vaultProgramId });
  assert.deepEqual(own, { program: "vault", code: 6101, name: "DevBuyCompletesCurve" });
  assert.equal(classifyTradeError(own, "curve"), "unknown");
  assert.equal(VAULT_ERRORS[6102], "CurveFeesNotSwept");
  // without the program id the vault is just another program
  assert.equal(decodePumpError(failureLog(vaultProgramId, 6101)).program, "other");

  // one sentence per class, and none of them promises a price, a time or an outcome
  const classes: TradeFailure[] = ["slippage", "curve-complete", "wallet-short", "paused-buy", "paused-sell", "coin-type", "first-slot-route", "amount-too-big", "unknown"];
  assert.deepEqual(Object.keys(TRADE_FAILURE_SENTENCES).sort(), [...classes].sort());
  for (const c of classes) {
    const sentence = TRADE_FAILURE_SENTENCES[c];
    assert.ok(sentence.length > 20 && /[.]$/.test(sentence), c);
    assert.doesNotMatch(sentence, /[–—]|\bwill\b|\bguarantee/i, `${c} promises something`);
  }
  assert.equal(new Set(Object.values(TRADE_FAILURE_SENTENCES)).size, classes.length, "every class has its own sentence");
});

// ---- U9 (P0.5): the fee tier follows pump.fun's fixed supply ----------------
const FEE_CONFIG_KEY = "8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt";
const GLOBAL_KEY = "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf";
const accountFile = (key: string) => path.join(spike, `fixtures/mainnet/accounts/${key}.json`);
const fixture = (key: string) => {
  const j = JSON.parse(fs.readFileSync(accountFile(key), "utf8"));
  return { data: Buffer.from(j.account.data[0], "base64"), owner: new PublicKey(j.account.owner), lamports: j.account.lamports, executable: false, rentEpoch: 0 };
};
const haveFixtures = () => fs.existsSync(accountFile(GLOBAL_KEY)) && fs.existsSync(accountFile(FEE_CONFIG_KEY));
/** A coder over a vendored official IDL: a fixture account encoded exactly as pump.fun's program would write it. */
const vendoredCoder = (file: string, names: string[]) => {
  const idl = JSON.parse(fs.readFileSync(path.join(sdkDir, "idl/pump", file), "utf8"));
  return new BorshCoder({
    address: idl.address,
    metadata: { name: idl.metadata.name, version: "0.0.0", spec: "0.1.0" },
    instructions: [],
    accounts: idl.accounts.filter((a: { name: string }) => names.includes(a.name)),
    events: [],
    types: idl.types.filter((t: { name: string }) => names.includes(t.name) || ["Fees", "FeeTier"].includes(t.name)),
  });
};

test("the fee tier of a curve whose supply was burned is the tier at pump.fun's fixed supply", async (t) => {
  if (!haveFixtures()) return t.skip("mainnet snapshot not present");
  const programId = Keypair.generate().publicKey;
  const coin = Keypair.generate().publicKey;
  const inbox = inboxPda(programId, coin);
  const curveKey = bondingCurvePda(coin);
  const FRESH = { virtualToken: 1_073_000_000_000_000n, virtualQuote: 30_000_000_000n, realToken: 793_100_000_000_000n, supply: 1_000_000_000_000_000n };
  // 30 SOL of virtual reserves over 1073e12 coins x a fixed 1e15 supply = 27.96 SOL
  const fixedCap = (FRESH.virtualQuote * FRESH.supply) / FRESH.virtualToken;
  const burnedSupply = 900_000_000_000_000n;
  const liveCap = (FRESH.virtualQuote * burnedSupply) / FRESH.virtualToken;
  const threshold = 27_000_000_000n;
  assert.ok(liveCap < threshold && threshold <= fixedCap, "the two supplies land in different tiers");

  const fees = (lp: number, protocol: number, creator: number) => ({ lp_fee_bps: new BN(lp), protocol_fee_bps: new BN(protocol), creator_fee_bps: new BN(creator) });
  const feeCoder = vendoredCoder("pump_fees.json", ["FeeConfig"]);
  const real = feeCoder.accounts.decode("FeeConfig", fixture(FEE_CONFIG_KEY).data) as Record<string, unknown>;
  const encoded = await feeCoder.accounts.encode("FeeConfig", {
    bump: real.bump,
    admin: real.admin,
    flat_fees: fees(0, 95, 30),
    fee_tiers: [
      { market_cap_lamports_threshold: new BN(0), fees: fees(0, 95, 30) },
      { market_cap_lamports_threshold: new BN(threshold.toString()), fees: fees(0, 40, 30) },
    ],
    stable_fee_tiers: real.stable_fee_tiers,
    exotic_flat_fees: real.exotic_flat_fees,
  });
  const twoTier = Buffer.concat([encoded, Buffer.alloc(FEE_CONFIG_CURRENT_SIZE - encoded.length)]);

  const curveData = Buffer.from(
    await vendoredCoder("pump.json", ["BondingCurve"]).accounts.encode("BondingCurve", {
      virtual_token_reserves: new BN(FRESH.virtualToken.toString()),
      virtual_quote_reserves: new BN(FRESH.virtualQuote.toString()),
      real_token_reserves: new BN(FRESH.realToken.toString()),
      real_quote_reserves: new BN(0),
      token_total_supply: new BN(FRESH.supply.toString()),
      complete: false,
      creator: inbox,
      is_mayhem_mode: false,
      is_cashback_coin: false,
      quote_mint: PublicKey.default,
      creator_fee_bps: new BN(0),
      can_edit_creator_fee: false,
      is_holder_reward: false,
      creator_fee: new BN(0),
      protocol_fees: new BN(0),
      depth: 0,
      initial_virtual_quote_reserves: new BN(FRESH.virtualQuote.toString()),
      created_at_slot: new BN(1_000),
      tax_exempt_creator: inbox,
    }),
  );
  const mintData = Buffer.alloc(82);
  mintData.writeUInt32LE(1, 0);
  mintData.writeBigUInt64LE(burnedSupply, 36);
  mintData[44] = 6;
  mintData[45] = 1;
  const ata = Buffer.alloc(165);
  ata.writeBigUInt64LE(FRESH.supply, 64);

  const owned = (data: Buffer, owner: PublicKey) => ({ data, owner, lamports: 1, executable: false, rentEpoch: 0 });
  const rows = new Map<string, ReturnType<typeof owned>>([
    [pumpGlobalPda().toBase58(), owned(fixture(GLOBAL_KEY).data, PUMP_PROGRAM_ID)],
    [pumpFeeConfigPda(PUMP_PROGRAM_ID).toBase58(), owned(twoTier, fixture(FEE_CONFIG_KEY).owner)],
    [curveKey.toBase58(), owned(curveData, PUMP_PROGRAM_ID)],
    [coin.toBase58(), owned(mintData, TOKEN_2022_PROGRAM_ID)],
    [getAssociatedTokenAddressSync(coin, curveKey, true, TOKEN_2022_PROGRAM_ID).toBase58(), owned(ata, TOKEN_2022_PROGRAM_ID)],
  ]);
  const get = (k: PublicKey) => rows.get(k.toBase58()) ?? null;
  const conn = {
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => ({ context: { slot: 9_000 }, value: keys.map(get) }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map(get),
    getSlot: async () => 9_000,
  } as unknown as Connection;

  const state = await getTradeState(conn, coin, Keypair.generate().publicKey);
  assert.equal(state.market.supply, burnedSupply, "the coin really has been burned down");
  assert.deepEqual(state.fees, { protocolBps: 40n, creatorBps: 30n, lpBps: 0n, totalBps: 70n }, "the tier at the fixed 1e15 supply, not the live one");
});

// ---- P0.10: the vendored IDLs decode the events, including the new fields ----
test("the event definitions in src/pump-events.ts are the vendored IDLs', byte for byte", () => {
  const read = (file: string) => JSON.parse(fs.readFileSync(path.join(sdkDir, "idl/pump", file), "utf8"));
  const pump = read("pump.json");
  const amm = read("pump_amm.json");
  const names = (list: { name: string }[]) => list.map((x) => x.name).sort();
  assert.deepEqual(names(PUMP_EVENT_IDL.events as unknown as { name: string }[]), ["PostCompleteBuyEvent", "TradeEvent"]);
  assert.deepEqual(names(PUMP_AMM_EVENT_IDL.events as unknown as { name: string }[]), ["BoostBuyAndBurnEvent", "BuyEvent", "SellEvent"]);
  for (const [part, idl] of [
    [PUMP_EVENT_IDL, pump],
    [PUMP_AMM_EVENT_IDL, amm],
  ] as const) {
    for (const event of part.events as unknown as { name: string; discriminator: number[] }[]) {
      assert.deepEqual(event, idl.events.find((e: { name: string }) => e.name === event.name), `${event.name} event entry`);
    }
    for (const type of part.types as unknown as { name: string }[]) {
      assert.deepEqual(type, idl.types.find((t: { name: string }) => t.name === type.name), `${type.name} type definition`);
    }
  }
  // the types the events refer to are all there, so Anchor can build a coder from them
  const defined = new Set((PUMP_EVENT_IDL.types as unknown as { name: string }[]).map((t) => t.name));
  assert.ok(defined.has("Shareholder"), "TradeEvent has a vec of Shareholder");
});

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58 = (bytes: Uint8Array): string => {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out || "1";
};
const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

/** Anchor's self-CPI event instruction, as a node reports it inside a transaction. */
async function eventIx(file: string, names: string[], event: string, values: Record<string, unknown>, truncate = 0) {
  const idl = JSON.parse(fs.readFileSync(path.join(sdkDir, "idl/pump", file), "utf8"));
  const type = idl.types.find((t: { name: string }) => t.name === event);
  const filled: Record<string, unknown> = {};
  for (const f of type.type.fields as { name: string; type: unknown }[]) {
    if (f.name in values) filled[f.name] = values[f.name];
    else if (f.type === "bool") filled[f.name] = false;
    else if (f.type === "pubkey") filled[f.name] = PublicKey.default;
    else if (f.type === "string") filled[f.name] = "";
    else if (typeof f.type === "object" && f.type !== null && "vec" in (f.type as object)) filled[f.name] = [];
    else filled[f.name] = new BN(0);
  }
  const coder = vendoredCoder(file, names);
  const body = Buffer.from(await coder.types.encode(event, filled));
  const discriminator = Buffer.from((idl.events.find((e: { name: string }) => e.name === event) as { discriminator: number[] }).discriminator);
  const data = Buffer.concat([Buffer.from(EVENT_IX_TAG), discriminator, truncate ? body.subarray(0, body.length - truncate) : body]);
  return { programIdIndex: file === "pump.json" ? 0 : 1, data: base58(data) };
}

const fakeTx = (instructions: { programIdIndex: number; data: string }[]) =>
  ({
    slot: 7,
    blockTime: 1_764_000_000,
    meta: { err: null, innerInstructions: [{ index: 0, instructions }], loadedAddresses: undefined },
    transaction: { message: { getAccountKeys: () => ({ get: (i: number) => [PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID][i] }) } },
  }) as unknown as VersionedTransactionResponse;

test("parseTradeEvents reports the first-slot fee, the buyback slice and a real boost price", async () => {
  const trader = Keypair.generate().publicKey;
  const pool = canonicalPoolPda(mint, WSOL_MINT);
  const tradeIx = await eventIx("pump.json", ["TradeEvent", "Shareholder"], "TradeEvent", {
    mint,
    user: trader,
    is_buy: true,
    token_amount: new BN(77),
    quote_amount: new BN(500),
    fee: new BN(30),
    creator_fee: new BN(9),
    buyback_fee: new BN(11),
    block0_fee: new BN(16),
    virtual_quote_reserves: new BN(31),
    virtual_token_reserves: new BN(41),
  });
  const [row] = parseTradeEvents(fakeTx([tradeIx]), "sig", { mint });
  assert.ok(row);
  assert.deepEqual(
    [row.venue, row.side, row.tokenAmount, row.quoteAmount, row.feeProtocol, row.feeCreator, row.feeBlock0, row.feeBuyback, row.priceNum, row.priceDen],
    ["curve", "buy", 77n, 539n, 30n, 9n, 16n, 11n, 31n, 41n],
  );
  assert.ok(row.trader?.equals(trader) && row.quoteMint.equals(WSOL_MINT));
  assert.deepEqual([row.slot, row.blockTime, row.eventIndex, row.signature], [7, 1_764_000_000, 0, "sig"]);
  assert.ok(row.feeBlock0 < row.feeProtocol, "the first-slot fee is part of the protocol fee pump.fun charged");

  // another coin's event in the same transaction is not this coin's trade
  const other = await eventIx("pump.json", ["TradeEvent", "Shareholder"], "TradeEvent", { mint: Keypair.generate().publicKey, user: trader, is_buy: true, token_amount: new BN(1) });
  assert.deepEqual(parseTradeEvents(fakeTx([other]), "sig", { mint }), []);

  // a sell: the fees come off what the trader receives
  const sellIx = await eventIx("pump.json", ["TradeEvent", "Shareholder"], "TradeEvent", { mint, user: trader, is_buy: false, token_amount: new BN(5), quote_amount: new BN(500), fee: new BN(30), creator_fee: new BN(9), block0_fee: new BN(16), virtual_quote_reserves: new BN(2), virtual_token_reserves: new BN(4) });
  const sell = parseTradeEvents(fakeTx([sellIx]), "sig", { mint })[0]!;
  assert.deepEqual([sell.side, sell.quoteAmount, sell.feeBlock0], ["sell", 461n, 16n]);

  // the curve-completing part of a buy
  const postIx = await eventIx("pump.json", ["PostCompleteBuyEvent"], "PostCompleteBuyEvent", { mint, user: trader, base_out: new BN(12), quote_in: new BN(34), fee: new BN(10), creator_fee: new BN(2), buyback_fee: new BN(1), block0_fee: new BN(7), pool_quote_reserves_after: new BN(90), pool_base_reserves_after: new BN(30) });
  const post = parseTradeEvents(fakeTx([postIx]), "sig", { mint })[0]!;
  assert.deepEqual([post.venue, post.side, post.tokenAmount, post.quoteAmount, post.feeBlock0, post.feeBuyback, post.priceNum, post.priceDen], ["curve-completion", "buy", 12n, 34n, 7n, 1n, 90n, 30n]);
  assert.equal(post.marketCapAfter, (90n * 1_000_000_000_000_000n) / 30n);

  // pool trades: the buyback slice is reported, the first-slot fee never applies there
  const buyIx = await eventIx("pump_amm.json", ["BuyEvent"], "BuyEvent", { pool, user: trader, base_amount_out: new BN(10), user_quote_amount_in: new BN(20), protocol_fee: new BN(2), coin_creator_fee: new BN(3), lp_fee: new BN(1), buyback_fee: new BN(4), pool_quote_token_reserves: new BN(900), pool_base_token_reserves: new BN(500), quote_amount_in_with_lp_fee: new BN(19), virtual_quote_reserves: new BN(5) });
  const buy = parseTradeEvents(fakeTx([buyIx]), "sig", { mint, pool })[0]!;
  assert.deepEqual([buy.venue, buy.side, buy.tokenAmount, buy.quoteAmount, buy.feeProtocol, buy.feeCreator, buy.feeLp, buy.feeBuyback, buy.feeBlock0], ["pool", "buy", 10n, 20n, 2n, 3n, 1n, 4n, 0n]);
  assert.deepEqual([buy.priceNum, buy.priceDen], [900n + 5n + 19n, 500n - 10n]);
  assert.deepEqual(parseTradeEvents(fakeTx([buyIx]), "sig", { mint }), [], "without the pool a pool trade is not read");
  // buy_exact_quote_in_v2 writes what the wallet paid into quote_amount_in and the
  // after-fee amount into user_quote_amount_in (measured, tests/p0-quotes.test.ts E6):
  // the row is what the wallet paid either way.
  const exactIx = await eventIx("pump_amm.json", ["BuyEvent"], "BuyEvent", { pool, user: trader, base_amount_out: new BN(10), quote_amount_in: new BN(26), user_quote_amount_in: new BN(20), protocol_fee: new BN(2), coin_creator_fee: new BN(3), lp_fee: new BN(1), buyback_fee: new BN(4), pool_quote_token_reserves: new BN(900), pool_base_token_reserves: new BN(500), quote_amount_in_with_lp_fee: new BN(19), virtual_quote_reserves: new BN(5) });
  assert.equal(parseTradeEvents(fakeTx([exactIx]), "sig", { mint, pool })[0]!.quoteAmount, 26n);
  const v2Ix = await eventIx("pump_amm.json", ["BuyEvent"], "BuyEvent", { pool, user: trader, base_amount_out: new BN(10), quote_amount_in: new BN(14), user_quote_amount_in: new BN(20), protocol_fee: new BN(2), coin_creator_fee: new BN(3), lp_fee: new BN(1), buyback_fee: new BN(4), pool_quote_token_reserves: new BN(900), pool_base_token_reserves: new BN(500), quote_amount_in_with_lp_fee: new BN(19), virtual_quote_reserves: new BN(5) });
  assert.equal(parseTradeEvents(fakeTx([v2Ix]), "sig", { mint, pool })[0]!.quoteAmount, 20n);

  const sellPoolIx = await eventIx("pump_amm.json", ["SellEvent"], "SellEvent", { pool, user: trader, base_amount_in: new BN(10), user_quote_amount_out: new BN(18), protocol_fee: new BN(2), coin_creator_fee: new BN(3), lp_fee: new BN(1), buyback_fee: new BN(4), pool_quote_token_reserves: new BN(900), pool_base_token_reserves: new BN(500), quote_amount_out_without_lp_fee: new BN(19), virtual_quote_reserves: new BN(-5) });
  const sellPool = parseTradeEvents(fakeTx([sellPoolIx]), "sig", { mint, pool })[0]!;
  assert.deepEqual([sellPool.side, sellPool.tokenAmount, sellPool.quoteAmount, sellPool.feeBuyback], ["sell", 10n, 18n, 4n]);
  assert.deepEqual([sellPool.priceNum, sellPool.priceDen], [900n - 5n - 19n, 500n + 10n], "a negative virtual reserve is signed");

  // P0.10: a boost row carries a price now, from the reserves after the burn
  const boostIx = await eventIx("pump_amm.json", ["BoostBuyAndBurnEvent"], "BoostBuyAndBurnEvent", { pool, base_amount_burned: new BN(5), quote_amount_in_used: new BN(90), real_quote_reserves_after: new BN(1_000), base_reserves_after: new BN(2_000), virtual_quote_reserves: new BN(-7) });
  const boost = parseTradeEvents(fakeTx([boostIx]), "sig", { mint, pool })[0]!;
  assert.deepEqual([boost.venue, boost.side, boost.trader, boost.tokenAmount, boost.quoteAmount], ["pool", "boost", null, 5n, 90n]);
  assert.deepEqual([boost.priceNum, boost.priceDen], [993n, 2_000n], "real reserves after plus the signed virtual part");
  assert.equal(boost.marketCapAfter, (993n * 1_000_000_000_000_000n) / 2_000n);
  assert.ok(boost.marketCapAfter > 0n, "a boost row is no longer written with a zero price");

  // several events in one transaction keep their position
  const rows = parseTradeEvents(fakeTx([tradeIx, buyIx, boostIx]), "sig", { mint, pool });
  assert.deepEqual(rows.map((r) => r.eventIndex), [0, 1, 2]);

  // an event one field shorter than this layout (a field removed upstream):
  // the row is read by pump.fun's own older decoder instead of being dropped
  const shortIx = await eventIx("pump.json", ["TradeEvent", "Shareholder"], "TradeEvent", { mint, user: trader, is_buy: true, token_amount: new BN(77), quote_amount: new BN(500), fee: new BN(30), creator_fee: new BN(9), virtual_quote_reserves: new BN(31), virtual_token_reserves: new BN(41) }, 8);
  const fallback = parseTradeEvents(fakeTx([shortIx]), "sig", { mint });
  assert.equal(fallback.length, 1, "the trade is not dropped");
  assert.deepEqual([fallback[0]!.tokenAmount, fallback[0]!.quoteAmount, fallback[0]!.feeBlock0], [77n, 539n, 0n], "the older decoder cannot see the first-slot fee and says 0");

  // nothing is read out of a failed transaction, or out of what is not an event
  assert.deepEqual(parseTradeEvents(null, "sig", { mint }), []);
  const failed = { slot: 1, blockTime: 1, meta: { err: { InstructionError: [0, "Custom"] }, innerInstructions: [] }, transaction: { message: {} } } as never;
  assert.deepEqual(parseTradeEvents(failed, "sig", { mint }), [], "a failed transaction traded nothing");
  assert.deepEqual(parseTradeEvents(fakeTx([{ programIdIndex: 0, data: base58(Buffer.alloc(40, 3)) }]), "sig", { mint }), []);
  assert.deepEqual(parseTradeEvents(fakeTx([{ programIdIndex: 0, data: "not base58 ~~~" }]), "sig", { mint }), []);
});

test("tradePrice: quote units per whole coin with twelve decimals", () => {
  assert.equal(tradePrice({ priceNum: 30_000_000_000n, priceDen: 1_073_000_000_000_000n }), "27.958993476234");
  assert.equal(tradePrice({ priceNum: 1n, priceDen: 3n }), "333333.333333333333");
  assert.equal(tradePrice({ priceNum: 5n, priceDen: 0n }), "0");
});

test("the field offsets this file leans on come from the vendored IDL", () => {
  assert.equal(PUMP_FIELDS.global.block0_tax_bps.offset, 1096);
  assert.equal(PUMP_FIELDS.bondingCurve.created_at_slot.offset, 166);
});
