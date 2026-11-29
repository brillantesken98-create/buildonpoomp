// The trade tab's rules (lib/trade.ts): amounts, slippage limits held against the SDK's own constants, the states of a
// trade, every text shown when nothing can be signed, every refusal, and the arithmetic of the quote box and receipt.
//   npm test   (with no NEXT_PUBLIC_* in the environment)
import { before, test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILT_MAX_AGE_MS, BUTTON, CONNECT_TEXT, CROSSES, FATE_UNKNOWN, LANDED_FAILED, MIGRATE_TEXT, MOVED, NEVER_LANDED, SLIPPAGE, SLIPPAGE_PRESETS_BPS, SLIPPAGE_RULE, STAGE_TEXT, TRADE_ENABLED, UNAVAILABLE,
  accountsLine, ackSentence, balanceProblem, builtIsFresh, busy, canCheck, canEdit, customPairNote, defaultSlippageBps, explainRefusal, explainTradeFailure, feeLines, feeSummary, feeTotal,
  firstSlotFee, firstSlotLines, liveUnavailable, minOut, needsAck, parseSlippage, parseUnits, receiptLines, receiptOf, signed, simulatedLine, slippagePercent, staticUnavailable, step, tradeKey,
  unitsExact, unitsShort, unitsShortUp, unitsToText, venueLine, pairMismatch, type QuoteFigures, type Status, type TradeEvent,
} from "../lib/trade";
import { CRANK_OFF, FIRST_SLOT, PAUSED, TRADE_SENTENCE, UPSTREAM, WAITING, upstreamNote } from "../lib/copy/p0";
import { NO_UPSTREAM, capOff, firstSlotShown, pumpPaused, upstreamFlagged, usdcOffered, type PumpGate } from "../lib/platform-shared";

// @bop/sdk is ESM only and this package's tests run as CommonJS, so it is loaded with import() (as lib/chain does).
let sdk: typeof import("@bop/sdk");
before(async () => { sdk = await import("@bop/sdk"); });
const B = (n: number | string) => BigInt(n);

test("the switch: with no chain configured trading is off", () => {
  assert.equal(TRADE_ENABLED, false);
  assert.equal(staticUnavailable({}), "off");
});

test("amounts: plain decimals only, exact to the token's smallest unit", () => {
  assert.deepEqual(parseUnits("0.5", 9, "SOL"), { ok: true, units: B(500_000_000) });
  assert.deepEqual(parseUnits(" 12 ", 6, "USDC"), { ok: true, units: B(12_000_000) });
  assert.deepEqual(parseUnits(".000000001", 9, "SOL"), { ok: true, units: B(1) });
  assert.deepEqual(parseUnits("1.230000000000", 6, "USDC"), { ok: true, units: B(1_230_000) }, "zeros past the last decimal place are not digits");
  // a figure a float cannot hold exactly
  assert.deepEqual(parseUnits("123456789.123456789", 9, "SOL"), { ok: true, units: B("123456789123456789") });
  for (const bad of ["", " ", "abc", "-1", "+1", "1e3", "1,5", "1.", "0x10", "1 2", "1.2.3"]) {
    assert.deepEqual(parseUnits(bad, 9, "SOL"), { ok: false, error: "Type an amount, like 0.5." }, bad);
  }
  for (const zero of ["0", "0.0", ".0"]) assert.deepEqual(parseUnits(zero, 9, "SOL"), { ok: false, error: "Type an amount, like 0.5." }, zero);
  assert.deepEqual(parseUnits("0.0000001", 6, "USDC"), { ok: false, error: "USDC has 6 decimal places. Use fewer digits after the point." });
  assert.deepEqual(parseUnits("1.0000000001", 9, "SOL"), { ok: false, error: "SOL has 9 decimal places. Use fewer digits after the point." });
});

test("amounts: printing is exact, and a short figure is cut down, never rounded up", () => {
  assert.equal(unitsToText(B(1_500_000_000), 9), "1.5");
  assert.equal(unitsToText(B(1), 9), "0.000000001");
  assert.equal(unitsToText(B(0), 6), "0");
  assert.equal(unitsToText(B("17234567123456"), 6), "17234567.123456");
  assert.equal(unitsExact(B("17234567123456"), 6), "17,234,567.123456");
  assert.equal(unitsExact(B(-2_039_280), 9), "-0.00203928");
  assert.equal(signed(B(5), 0), "+5");
  assert.equal(signed(B(-1_500_000), 6), "-1.5");
  assert.equal(signed(B(0), 6), "+0");
  // "use all" writes a balance back into the field, and the field reads it back to the same units
  for (const units of [B(1), B(999_999), B("793100000000000"), B("123456789012")]) assert.deepEqual(parseUnits(unitsToText(units, 6), 6, "X"), { ok: true, units });
  assert.equal(unitsShort(B("17234567999999"), 6), "17,234,567.99", "1,000 and up: two digits, cut");
  assert.equal(unitsShort(B(1_999_999_999), 9), "1.9999", "1 and up: four digits, cut");
  assert.equal(unitsShort(B(12_345_678), 9), "0.01234", "below 1: the first four digits that are not zero");
  assert.equal(unitsShort(B(1), 9), "0.000000001");
  assert.equal(unitsShort(B(500_000_000), 9), "0.5");
  assert.equal(unitsShort(B(0), 9), "0");
  // A most ("up to X less") is cut UP: cut down it would understate.
  assert.equal(unitsShortUp(B(1_999_990_000), 9), "2");
  assert.equal(unitsShortUp(B(123_456_789), 9), "0.1235");
  assert.equal(unitsShortUp(B(15_000_000), 9), "0.015", "nothing cut, nothing added");
  assert.equal(unitsShortUp(B("17234567990001"), 6), "17,234,568");
  assert.equal(unitsShortUp(B(1), 9), "0.000000001");
  assert.equal(unitsShortUp(B(0), 9), "0");
  for (const v of [B(1), B(999), B(123_456_789), B(1_999_999_999), B("987654321987654321")]) {
    const up = Number(unitsShortUp(v, 9).replace(/,/g, ""));
    const down = Number(unitsShort(v, 9).replace(/,/g, ""));
    assert.ok(up >= down && up >= Number(v) / 1e9 - 1e-12, `${v}: ${up} is not below the figure`);
  }
});

test("slippage: the page's limits are the SDK's, to the basis point", () => {
  assert.deepEqual(SLIPPAGE, { minBps: sdk.MIN_TRADE_SLIPPAGE_BPS, maxBps: sdk.MAX_TRADE_SLIPPAGE_BPS, highBps: sdk.HIGH_TRADE_SLIPPAGE_BPS, curveBps: sdk.DEFAULT_CURVE_SLIPPAGE_BPS, poolBps: sdk.DEFAULT_POOL_SLIPPAGE_BPS });
  assert.deepEqual([defaultSlippageBps("curve"), defaultSlippageBps("pool"), defaultSlippageBps("migrating"), defaultSlippageBps(null)], [300, 100, 300, 300]);
  for (const v of ["curve", "pool", null] as const) assert.equal(defaultSlippageBps(v), sdk.resolveSlippageBps(v), `default on ${v}`);
  assert.deepEqual([...SLIPPAGE_PRESETS_BPS], [100, 300, 500]);
  for (const p of SLIPPAGE_PRESETS_BPS) assert.equal(needsAck(p), false, "no preset needs the box");
});

test("slippage: a typed percent is accepted from 0.1 to 25 and refused outside, exactly where the SDK refuses", () => {
  assert.deepEqual(parseSlippage("0.1"), { ok: true, bps: 10 });
  assert.deepEqual(parseSlippage("25"), { ok: true, bps: 2500 });
  assert.deepEqual(parseSlippage("25.00"), { ok: true, bps: 2500 });
  assert.deepEqual(parseSlippage(" 2.5% "), { ok: true, bps: 250 });
  assert.deepEqual(parseSlippage(".5"), { ok: true, bps: 50 });
  assert.deepEqual(parseSlippage("10"), { ok: true, bps: 1000 });
  assert.deepEqual(parseSlippage("10.01"), { ok: true, bps: 1001 });
  const range = { ok: false, error: "Type a percent from 0.1 to 25, like 2.5." };
  for (const bad of ["0.09", "0", "25.01", "26", "50", "100", "", "abc", "-1", "1e1", "99999", "1,5"]) assert.deepEqual(parseSlippage(bad), range, bad);
  assert.deepEqual(parseSlippage("1.234"), { ok: false, error: "Use at most two digits after the point." });
  // every accepted value is one the SDK builds with, and the first value past each edge is one it throws on
  for (const text of ["0.1", "1", "3", "5", "10", "10.01", "24.99", "25"]) {
    const p = parseSlippage(text);
    assert.ok(p.ok);
    assert.equal(sdk.resolveSlippageBps("curve", p.bps), p.bps);
  }
  assert.throws(() => sdk.resolveSlippageBps("curve", sdk.MIN_TRADE_SLIPPAGE_BPS - 1));
  assert.throws(() => sdk.resolveSlippageBps("curve", sdk.MAX_TRADE_SLIPPAGE_BPS + 1));
});

test("slippage: above 10% needs the box, at 10% it does not, and the sentence names the amount and the unit", () => {
  assert.equal(needsAck(sdk.HIGH_TRADE_SLIPPAGE_BPS), false);
  assert.equal(needsAck(sdk.HIGH_TRADE_SLIPPAGE_BPS + 1), true);
  assert.equal(needsAck(sdk.MAX_TRADE_SLIPPAGE_BPS), true);
  assert.equal(ackSentence("0.06", "SOL"), "You accept receiving up to 0.06 SOL less than quoted. On a thin market a bot can take most of that.");
  assert.equal(SLIPPAGE_RULE, "The trade fails instead of filling if the price moves past this limit. A failed trade costs only the network fee.");
  assert.equal(slippagePercent(300), "3%");
  assert.equal(slippagePercent(1001), "10.01%");
  assert.equal(slippagePercent(10), "0.1%");
});

test("quote arithmetic: the least a trade may deliver is out x (10000 - bps) / 10000, rounded down, never 0", () => {
  assert.equal(minOut(B(1_000_000), 300), B(970_000));
  assert.equal(minOut(B(1_000_001), 300), B(970_000), "rounded down");
  assert.equal(minOut(B("34612903225806"), 100), B("34266774193547"));
  assert.equal(minOut(B(1_000_000), 10), B(999_000));
  assert.equal(minOut(B(1_000_000), 2500), B(750_000));
  assert.equal(minOut(B(1), 2500), B(1), "a floor of 0 would accept anything");
  for (const [out, bps] of [[B(123_456_789), 137], [B("999999999999999"), 2500], [B(7), 10]] as const) {
    const least = minOut(out, bps);
    assert.ok(least <= out && least * B(10_000) <= out * B(10_000 - bps) + B(10_000));
  }
});

const figures = (over: Partial<QuoteFigures> = {}): QuoteFigures => ({
  side: "buy", slippageBps: 300, pay: B(500_000_000), receive: B("17234567123456"), least: B("16717530109752"),
  feeProtocol: B(4_690_618), feeCreator: B(1_481_247), feeLp: B(0), feeBlock0: B(0), protocolBps: B(95), creatorBps: B(30), lpBps: B(0),
  priceImpactBps: 345.67, worstCase: B(15_000_000), crossesGraduation: false, ...over,
});

test("quote arithmetic: the fee line is the sum of the parts, in the unit, and says this site adds none", () => {
  const q = figures();
  assert.equal(feeTotal(q), B(6_171_865));
  assert.equal(feeSummary(q, "SOL", 9), "Fees: about 0.006171 SOL, inside what you pay. This site adds no fee.");
  assert.equal(feeSummary(figures({ side: "sell" }), "SOL", 9), "Fees: about 0.006171 SOL, already taken off what you receive. This site adds no fee.");
  assert.deepEqual(feeLines(q, "SOL", 9, "curve"), [
    "pump.fun's fee: about 0.00469 SOL (0.95%)",
    "Creator fee: about 0.001481 SOL (0.3%). It goes to this coin's vault.",
    "Slippage limit: 3%. The trade fails instead of filling below the At least amount.",
    "How far this trade moves the price: 3.46%",
    "Fee amounts are estimates from the rates in force. The amounts you pay and receive come from pump.fun's own math.",
  ]);
  // Regression: on a coin whose creator fees pump.fun has redirected, the tab still said the fee feeds the vault.
  assert.equal(feeLines(q, "SOL", 9, "curve", true)[1], "Creator fee: about 0.001481 SOL (0.3%). pump.fun has redirected it: it no longer goes to this coin's vault.");
  assert.equal(feeLines(q, "SOL", 9, "curve", false)[1], feeLines(q, "SOL", 9, "curve")[1]);
  const pool = feeLines(figures({ feeLp: B(1_000_000), lpBps: B(20) }), "USDC", 6, "pool");
  assert.equal(pool.length, 6);
  assert.equal(pool[2], "Liquidity fee: about 1 USDC (0.2%)");
  assert.equal(feeTotal(figures({ feeLp: B(1_000_000) })), B(7_171_865));
});

// P0.4: since the SDK adds pump.fun's first-slot rate to the protocol rate before it quotes, the fee is INSIDE every
// figure the quote shows, and each quote reports the amount it charged. The tab prints that amount and says where it
// sits; it never adds an estimate on top, which is what it did while the quote did not carry the fee.
test("quote box extras: pump.fun's first-slot fee, curve completion, account rent, the simulation", () => {
  assert.equal(firstSlotFee(figures()), null, "not in scope: no figure and no line");
  assert.deepEqual(firstSlotLines(figures(), "SOL", 9), []);
  const taxed = figures({ feeBlock0: B(23_809_523), feeProtocol: B(28_500_141) });
  assert.equal(firstSlotFee(taxed), B(23_809_523));
  assert.deepEqual(firstSlotLines(taxed, "SOL", 9), [
    "First slot fee (pump.fun): about 0.02381 SOL, part of pump.fun's fee above.",
    "pump.fun adds this fee to trades in the slot a coin is created. It goes to pump.fun, not to this coin's vault. The vault's locked dev buy does not pay it.",
    "The amounts above already include it. This coin was created in this slot; after it nobody pays the fee.",
  ]);
  // Printed cut UP: a fee shown smaller than it is would understate what the trade costs.
  assert.match(firstSlotLines(figures({ feeBlock0: B(1) }), "SOL", 9)[0], /about 0\.000000001 SOL/);
  // In the fee pop-up the three lines sit straight under pump.fun's own fee, which this fee is part of.
  const help = feeLines(taxed, "SOL", 9, "curve");
  assert.match(help[0], /^pump\.fun's fee: about 0\.0285 SOL/);
  assert.deepEqual(help.slice(1, 4), firstSlotLines(taxed, "SOL", 9));
  assert.match(help[4], /^Creator fee:/);
  assert.equal(feeLines(figures(), "SOL", 9, "curve").length, help.length - 3);
  assert.equal(CROSSES, "This purchase finishes the bonding curve. Part of it is filled at the price of the pool that opens next.");
  assert.equal(accountsLine(0), null);
  assert.equal(accountsLine(1), "Creates 1 token account for this wallet, about 0.002 SOL each, paid once.");
  assert.equal(accountsLine(2), "Creates 2 token accounts for this wallet, about 0.002 SOL each, paid once.");
  assert.equal(simulatedLine({ sol: B(-503_949_280), coin: B("17234567123456"), quote: B(-503_949_280) }, "BRICK", "SOL", 9, true),
    "Simulated just now: +17,234,567.123456 BRICK and -0.50394928 SOL for this wallet, network fee and any account rent included.");
  assert.equal(simulatedLine({ sol: B(-5_000), coin: B(-1_000_000), quote: B(2_500_000) }, "BRICK", "USDC", 6, false),
    "Simulated just now: -1 BRICK, +2.5 USDC and -0.000005 SOL (network fee and any account rent) for this wallet.");
});

test("receipt: what the wallet holds now and how each balance changed, from two reads of the chain", () => {
  const before = { sol: B(2_000_000_000), coin: B(0), quote: B(2_000_000_000) };
  const after = { sol: B(1_496_050_720), coin: B("17234567123456"), quote: B(1_496_050_720) };
  const r = receiptOf(before, after);
  assert.deepEqual(r, { coin: B("17234567123456"), quote: B(1_496_050_720), coinChange: B("17234567123456"), quoteChange: B(-503_949_280) });
  assert.deepEqual(receiptLines(r, "BRICK", "SOL", 9), ["This wallet now holds 17,234,567.123456 BRICK and 1.49605072 SOL.", "Change: +17,234,567.123456 BRICK, -0.50394928 SOL."]);
  const sold = receiptOf({ sol: B(1), coin: B(5_000_000), quote: B(0) }, { sol: B(1), coin: B(0), quote: B(2_500_000) });
  assert.deepEqual(receiptLines(sold, "BRICK", "USDC", 6), ["This wallet now holds 0 BRICK and 2.5 USDC.", "Change: -5 BRICK, +2.5 USDC."]);
});

const walk = (from: Status, ...events: TradeEvent["type"][]) => events.reduce<Status>((s, type) => step(s, type === "stage" ? { type, stage: "send" } : ({ type } as TradeEvent)), from);

test("states: read, quote, check, sign, send, confirm, done", () => {
  assert.equal(walk("idle", "read"), "reading");
  assert.equal(walk("idle", "read", "read-ok"), "quoted");
  assert.equal(walk("idle", "read-ok"), "quoted");
  assert.equal(walk("idle", "read", "read-failed"), "idle");
  assert.equal(walk("quoted", "check"), "checking");
  assert.equal(walk("quoted", "check", "built"), "ready");
  assert.equal(walk("quoted", "check", "refused"), "failed");
  assert.equal(walk("ready", "sign"), "signing");
  assert.equal(step("signing", { type: "stage", stage: "send" }), "sending");
  assert.equal(step("sending", { type: "stage", stage: "confirm" }), "confirming");
  assert.equal(walk("confirming", "landed"), "done");
  assert.equal(walk("signing", "failed"), "failed", "the wallet said no");
  assert.equal(walk("confirming", "failed"), "failed");
  assert.equal(walk("confirming", "lost"), "unknown");
  assert.equal(walk("done", "check"), "checking", "another trade after a finished one");
  assert.equal(walk("failed", "check"), "checking");
  assert.equal(walk("ready", "check"), "checking", "a stale build is built again");
  // a later read never moves a trade that is under way
  for (const s of ["quoted", "checking", "ready", "signing", "sending", "confirming", "done", "failed", "unknown"] as const) assert.equal(walk(s, "read-ok"), s);
  // the wallet cannot be opened before a check
  for (const s of ["idle", "reading", "quoted", "checking", "done", "failed"] as const) assert.equal(walk(s, "sign"), s, `${s} does not sign`);
  for (const s of ["idle", "reading"] as const) assert.equal(walk(s, "check"), s, "nothing to check before the market is read");
});

test("states: any edit drops a built trade back to a quote; an edit while the wallet or the network has it does nothing", () => {
  assert.equal(walk("ready", "edit"), "quoted");
  assert.equal(walk("ready", "edit", "sign"), "quoted", "the dropped build cannot be signed");
  assert.equal(walk("checking", "edit", "built"), "quoted", "a build that finishes after an edit is not ready");
  assert.equal(walk("done", "edit"), "quoted");
  assert.equal(walk("failed", "edit"), "quoted");
  for (const s of ["signing", "sending", "confirming"] as const) assert.equal(walk(s, "edit"), s);
  assert.equal(walk("idle", "edit"), "idle");
  assert.deepEqual((["idle", "quoted", "checking", "ready", "signing", "sending", "confirming", "done", "failed", "unknown"] as const).map(canEdit), [true, true, true, true, false, false, false, true, true, false]);
  assert.deepEqual((["quoted", "checking", "ready", "signing", "sending", "confirming", "done", "failed", "unknown"] as const).map(busy), [false, true, false, true, true, true, false, false, false]);
});

test("states: a trade whose fate is not known blocks every new trade until the network settles it", () => {
  for (const type of ["edit", "check", "built", "refused", "sign", "stage", "lost", "read", "read-ok", "read-failed", "still-unknown"] as const) assert.equal(walk("unknown", type), "unknown", type);
  assert.equal(canCheck("unknown"), false);
  assert.equal(canEdit("unknown"), false);
  assert.equal(walk("unknown", "landed"), "done");
  assert.equal(walk("unknown", "failed"), "failed");
  assert.equal(walk("unknown", "gone"), "failed");
  assert.deepEqual((["idle", "reading", "quoted", "checking", "ready", "signing", "sending", "confirming", "done", "failed", "unknown"] as const).filter(canCheck), ["quoted", "done", "failed"]);
  assert.equal(BUTTON.unknown, "check again");
  assert.equal(FATE_UNKNOWN, "We do not know yet if this trade went through.");
});

test("a built trade is signed as it is only when it is the trade on screen and under 45 seconds old", () => {
  const key = tradeKey("buy", B(500_000_000), 300, "Wallet1");
  const built = { key, at: 1_000_000 };
  assert.equal(BUILT_MAX_AGE_MS, 45_000);
  assert.equal(builtIsFresh(built, key, 1_000_000 + 44_999), true);
  assert.equal(builtIsFresh(built, key, 1_000_000 + 45_000), false);
  assert.equal(builtIsFresh(built, key, 999_999), false, "a clock that went backwards is not fresh");
  assert.equal(builtIsFresh(built, tradeKey("buy", B(500_000_001), 300, "Wallet1"), 1_000_001), false, "another amount");
  assert.equal(builtIsFresh(built, tradeKey("sell", B(500_000_000), 300, "Wallet1"), 1_000_001), false, "the other side");
  assert.equal(builtIsFresh(built, tradeKey("buy", B(500_000_000), 301, "Wallet1"), 1_000_001), false, "another limit");
  assert.equal(builtIsFresh(built, tradeKey("buy", B(500_000_000), 300, "Wallet2"), 1_000_001), false, "another wallet");
  assert.equal(MOVED, "The market moved while this trade waited. These are the new figures. Nothing was signed. Press again to sign.");
});

test("when nothing can be signed, each state picks its own text", () => {
  assert.equal(staticUnavailable({ isExample: true }, true), "example");
  assert.equal(staticUnavailable({ isExample: true, noCoin: true }, false), "example", "the example coin says so first, whatever the build");
  assert.equal(staticUnavailable({}, false), "off");
  assert.equal(staticUnavailable({ noCoin: true }, false), "off");
  assert.equal(staticUnavailable({ noCoin: true }, true), "no-coin");
  assert.equal(staticUnavailable({}, true), null);
  assert.equal(liveUnavailable(null), null, "nothing is claimed before the market was asked");
  assert.equal(liveUnavailable({ error: true, venue: null }), "unread");
  assert.equal(liveUnavailable({ error: false, venue: "migrating" }), "migrating");
  assert.equal(liveUnavailable({ error: false, venue: null }), "not-found");
  assert.equal(liveUnavailable({ error: false, venue: "curve" }), null);
  assert.equal(liveUnavailable({ error: false, venue: "pool" }), null);
  // P0: a cluster whose pump.fun is not the one this build was made for outranks every other reason, because then no
  // figure on the tab can be trusted. Only a read that said so counts: `paused` false or absent changes nothing.
  assert.equal(liveUnavailable({ error: false, venue: "curve", paused: true }), "paused");
  assert.equal(liveUnavailable({ error: true, venue: null, paused: true }), "paused");
  assert.equal(liveUnavailable({ error: false, venue: "curve", paused: false }), null);
  assert.equal(liveUnavailable({ error: false, venue: "curve", mismatch: true, paused: true }), "paused");
  assert.deepEqual(UNAVAILABLE, {
    example: "Example coin: it does not exist on any chain, so there is nothing to trade.",
    off: "Trading is not switched on in this preview. Nothing here can be signed.",
    "no-coin": "No coin was created here, so there is nothing to trade.",
    unread: "The market could not be read just now. Nothing was built or signed.",
    migrating: "The bonding curve is complete and the PumpSwap pool is not open yet. No trade is possible until pump.fun's migration runs.",
    "not-found": "This coin could not be found on pump.fun on this network.",
    mismatch: "The chain and this site's records disagree about what this coin trades in, so no figure here could be trusted. Nothing was built or signed.",
    paused: "Paused. pump.fun's program on this network does not match what this site was built for, so nothing is sent until it does.",
  });
  assert.equal(CONNECT_TEXT, "Connect a wallet to trade. Until then this tab only reads the chain.");
  assert.equal(MIGRATE_TEXT, "Anyone can send it. It costs the sender about 0.025 SOL of pump.fun's account rents.");
  assert.equal(venueLine("curve", 1234), "On the bonding curve, 12.3% of the curve sold");
  assert.equal(venueLine("curve", null), "On the bonding curve");
  assert.equal(venueLine("pool", null), "On PumpSwap");
  assert.equal(customPairNote("Abc"), "This coin trades in another pump.fun coin (Abc). This site can only trade it with that coin; paying in SOL is not built.");
});

test("refusal: not enough balance, on each side and on a token pair", () => {
  const sol = { decimals: 9, name: "SOL", quoteIsSol: true };
  assert.equal(balanceProblem({ side: "buy", have: B(500_000_000), need: B(500_000_000), ...sol }), null, "exactly enough passes here; the simulation then answers for the fees");
  assert.equal(balanceProblem({ side: "buy", have: B(499_999_999), need: B(500_000_000), ...sol }), "This wallet holds 0.499999999 SOL. The buy needs 0.5. Nothing was signed.");
  assert.equal(balanceProblem({ side: "buy", have: B(0), need: B(5_000_000), decimals: 6, name: "USDC", quoteIsSol: false }), "This wallet holds 0 USDC. The buy needs 5. This coin trades in USDC, not SOL. Nothing was signed.");
  assert.equal(balanceProblem({ side: "sell", have: B(1_000_000), need: B(2_500_000), decimals: 6, name: "BRICK", quoteIsSol: true }), "This wallet holds 1 BRICK. The sale needs 2.5. Nothing was signed.");
  assert.equal(balanceProblem({ side: "sell", have: B(1_000_000), need: B(2_500_000), decimals: 6, name: "BRICK", quoteIsSol: false }), "This wallet holds 1 BRICK. The sale needs 2.5. Nothing was signed.", "a sale never talks about the pair");
});

test("refusal: every reason the SDK gives is said in plain words and ends by saying what did not happen", () => {
  const cases: [string, string][] = [
    ["the amount is too small to buy anything", "That amount is too small to trade. Nothing was signed."],
    ["the amount is too small to sell for anything", "That amount is too small to trade. Nothing was signed."],
    ["the amount to pay must be more than 0", "That amount is too small to trade. Nothing was signed."],
    ["pump.fun has paused buying on PumpSwap. Selling still works.", "pump.fun has paused buying on PumpSwap. Selling still works. Nothing was signed."],
    ["pump.fun has paused selling on PumpSwap.", "pump.fun has paused selling on PumpSwap. Nothing was signed."],
    ["the bonding curve is complete and the PumpSwap pool is not open yet: no trade is possible until pump.fun's migration runs (anyone can send it: buildMigrateTransaction)", `${UNAVAILABLE.migrating} Nothing was signed.`],
    ["this coin is priced in EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: the wallet holds 0 of it and the buy needs 5000000", "The wallet does not hold enough to make this trade. Nothing was signed."],
    ["the wallet holds 0 base units of this coin and the sale needs 1000000", "The wallet does not hold enough to make this trade. Nothing was signed."],
    ["a slippage above 1000 bps needs acknowledgeHighSlippage: true (show the user the worst-case loss first)", "A slippage limit above 10% has to be accepted in the slippage pop-up first. Nothing was signed."],
    ["slippage must be 10 to 2500 basis points", "The slippage limit must be 0.1% to 25%. Nothing was signed."],
    ["this coin does not exist on pump.fun", `${UNAVAILABLE["not-found"]} Nothing was signed.`],
    ["the market could not be read", UNAVAILABLE.unread],
    ["pump.fun's accounts for this coin could not be read", UNAVAILABLE.unread],
    ["the trade transaction is 1300 bytes, over the 1232-byte limit", "This trade does not fit in one transaction. Nothing was signed."],
    ["something nobody expected", "The trade could not be built. Nothing was signed."],
  ];
  for (const [raw, want] of cases) assert.deepEqual(explainRefusal(raw), { reason: want }, raw);
  for (const [, want] of cases) assert.match(want, /(Nothing was (signed|built or signed)\.)$/);
});

// P0.6: the SDK reads the failing PROGRAM out of the logs and only then looks the number up in that program's own
// table, so these fixtures are shaped like real simulation logs (the error object the RPC returns, the Anchor line and
// the runtime's "Program <id> failed" line). A bare number or a bare error name is deliberately NOT recognised: the
// same number means different things on the two programs, and a stranger program in the transaction must never be able
// to put a sentence on the page.
test("refusal: a failed simulation, through the SDK's own explainer, for each pump.fun error it knows", () => {
  const CURVE = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
  const POOL = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
  /** A failure the way a validator logs one: the RPC error object, the Anchor line, then the runtime's failed line. */
  const failed = (program: string, code: number, name: string, index = 2) =>
    [
      `{"InstructionError":[${index},{"Custom":${code}}]}`,
      `Program ${program} invoke [1]`,
      "Program log: Instruction: Buy",
      `Program log: AnchorError occurred. Error Code: ${name}. Error Number: ${code}.`,
      `Program ${program} consumed 31337 of 400000 compute units`,
      `Program ${program} failed: custom program error: 0x${code.toString(16)}`,
    ].join("\n");
  const sim = (logs: string, venue?: "curve" | "pool") => explainRefusal(sdk.explainTradeError(logs, venue)).reason;
  const SLIPPED = "The price moved past your slippage setting. Nothing was traded.";
  for (const [program, code, name] of [
    [CURVE, 6002, "TooMuchSolRequired"],
    [CURVE, 6003, "TooLittleSolReceived"],
    [CURVE, 6042, "BuySlippageBelowMinTokensOut"],
    [POOL, 6004, "ExceededSlippage"],
    [POOL, 6040, "BuySlippageBelowMinBaseAmountOut"],
  ] as [string, number, string][]) {
    assert.equal(sim(failed(program, code, name)), SLIPPED, name);
  }
  assert.equal(sim(failed(CURVE, 6005, "BondingCurveComplete")), "The bonding curve has just completed. Trading continues on PumpSwap once pump.fun's migration has run. Nothing was signed.");
  assert.equal(sim(failed(POOL, 6020, "DisabledBuy")), "pump.fun has paused buying on PumpSwap. Selling still works. Nothing was signed.");
  assert.equal(sim(failed(POOL, 6021, "DisabledSell")), "pump.fun has paused selling on PumpSwap. Nothing was signed.");
  assert.equal(sim(failed(CURVE, 6040, "BuyNotEnoughSolToCoverRent")), "The wallet does not hold enough to make this trade and pay its fees. Nothing was signed.");
  assert.equal(sim("Transfer: insufficient lamports 100, need 200"), "The wallet does not hold enough to make this trade and pay its fees. Nothing was signed.");
  assert.equal(sim("some other failure"), "The trade would fail right now. Nothing was signed.");
  // One number, two programs, two different sentences: 6021 is DisabledSell on PumpSwap and NotEnoughTokensToBuy on
  // the curve, and 6040 is a slippage refusal on PumpSwap but a short wallet on the curve.
  assert.equal(sim(failed(CURVE, 6021, "NotEnoughTokensToBuy")), "The trade could not be built. Nothing was signed.");
  assert.notEqual(sim(failed(CURVE, 6040, "BuyNotEnoughSolToCoverRent")), SLIPPED);
  // A number with no program named at all (the RPC error object on its own) is read as the venue that was traded.
  assert.equal(sim('{"InstructionError":[2,{"Custom":6040}]}', "pool"), SLIPPED);
  assert.equal(sim('{"InstructionError":[2,{"Custom":6040}]}', "curve"), "The wallet does not hold enough to make this trade and pay its fees. Nothing was signed.");
  // A stranger program's failure line is never read as pump.fun's (logs only, no RPC error object to fall back on).
  const strangerLogs = failed("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", 6002, "Whatever").split("\n").slice(1).join("\n");
  assert.equal(sim(strangerLogs), "The trade would fail right now. Nothing was signed.");
  // the builder's own message carries the simulation's tail in brackets: it is kept apart from the sentence
  const withTail = explainRefusal('The price moved past your slippage setting. Nothing was traded. (simulation: {"InstructionError":[3,{"Custom":6042}]}; Program log: a | b | c)');
  assert.equal(withTail.reason, "The price moved past your slippage setting. Nothing was traded.");
  assert.match(withTail.detail ?? "", /^simulation: \{"InstructionError"/);
});

test("refusal: after sending, the two endings that are certain say what it cost", () => {
  assert.equal(LANDED_FAILED, "The trade reached the chain and failed there. Only the network fee was spent.");
  assert.equal(NEVER_LANDED, "The trade was not put in a block in time. It can no longer land, and nothing left your wallet.");
  assert.equal(STAGE_TEXT.signing, "Check your wallet.");
  assert.equal(BUTTON.quoted, "check this trade");
  assert.equal(BUTTON.ready, "sign in wallet");
});

// U10: the SDK reads pump.fun's logs and says which CLASS of failure a trade met; the site owns the sentence for each
// class. One sentence per class, each distinct, each saying what did not happen, and no class left without one: a
// class the SDK adds later must fail here rather than reach a page as a blank or as the SDK's own wording.
test("P0.6: one sentence per class of trade failure, and every one says what did not happen", async () => {
  const classes = Object.keys(sdk.TRADE_FAILURE_SENTENCES).sort();
  assert.deepEqual(Object.keys(TRADE_SENTENCE).sort(), classes, "the site has a sentence for exactly the SDK's classes");
  assert.ok(classes.length >= 9);
  const said = classes.map((c) => explainTradeFailure(c as keyof typeof TRADE_SENTENCE));
  assert.equal(new Set(said).size, said.length, "no two classes share a sentence");
  for (const [i, line] of said.entries()) {
    assert.match(line, /(Nothing was (traded|sent|signed)\.|Try a smaller amount\.|Try again in a moment\.)$/, classes[i]);
    assert.ok(!/0x[0-9a-f]|AnchorError|custom program error|Program [1-9A-HJ-NP-Za-km-z]{20}/.test(line), `${classes[i]}: no log text`);
  }
  // The wording of the two classes a trade tab shows most, exactly as the spec writes them.
  assert.equal(explainTradeFailure("slippage"), "The price moved past your slippage setting. Nothing was traded.");
  assert.equal(explainTradeFailure("paused-buy"), "pump.fun has paused buying on PumpSwap. Selling still works. Nothing was signed.");
  // Classified from the real logs, keyed on the program that refused: the same number, two programs, two sentences.
  const failed = (program: string, code: number) => `{"InstructionError":[2,{"Custom":${code}}]}\nProgram ${program} invoke [1]\nProgram ${program} failed: custom program error: 0x${code.toString(16)}`;
  const POOL = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
  const CURVE = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
  assert.equal(explainTradeFailure(sdk.tradeFailureOf(failed(POOL, 6040), "pool")), explainTradeFailure("slippage"));
  assert.notEqual(explainTradeFailure(sdk.tradeFailureOf(failed(CURVE, 6040), "curve")), explainTradeFailure("slippage"));
  assert.equal(explainTradeFailure(sdk.tradeFailureOf("nothing a program said", "curve")), explainTradeFailure("unknown"));
});

// The capability gates (9.1). Each is read live from the cluster this site points at; "not measured" (null) gates
// nothing, and only a reading of false ever hides or stops anything.
test("P0.12b: the capability gates, and the one reading that pauses the site", () => {
  const gate = (over: Partial<PumpGate> = {}): PumpGate => ({ ok: true, caps: { usdc: true, block0Tax: true, createdAtSlot: true }, problems: [], upstreamChanged: false, ...over });
  const caps = (over: Partial<PumpGate["caps"]>) => gate({ caps: { usdc: true, block0Tax: true, createdAtSlot: true, ...over } });
  assert.deepEqual([capOff(false), capOff(true), capOff(null)], [true, false, false]);
  // USDC: hidden only when a read said this cluster's pump.fun does not list the mint this build pins.
  assert.equal(usdcOffered(caps({ usdc: false })), false);
  assert.deepEqual([usdcOffered(caps({ usdc: true })), usdcOffered(caps({ usdc: null })), usdcOffered(null)], [true, true, true]);
  // The first-slot fee row: the quote's own answer for this trade, and never on a cluster that has no such field.
  assert.equal(firstSlotShown(caps({ block0Tax: false }), true), false);
  assert.deepEqual([firstSlotShown(gate(), true), firstSlotShown(gate(), false), firstSlotShown(null, true), firstSlotShown(caps({ block0Tax: null }), true)], [true, false, true, true]);
  // Paused: ok false and nothing else. A read that has not happened or did not finish (null) never pauses the site,
  // and a warning (a longer account, a changed setting) never does either.
  assert.equal(pumpPaused(gate({ ok: false })), true);
  assert.deepEqual([pumpPaused(gate()), pumpPaused(null), pumpPaused(gate({ upstreamChanged: true })), pumpPaused(caps({ usdc: false, block0Tax: false }))], [false, false, false, false]);
  // The keeper's flags only ever add a chip and a note.
  assert.equal(upstreamFlagged(NO_UPSTREAM), false);
  assert.equal(upstreamNote(NO_UPSTREAM), null);
  assert.equal(upstreamNote(null), null);
  for (const flags of [{ changed: true, configChanged: false, checkedAt: null }, { changed: false, configChanged: true, checkedAt: null }, { changed: true, configChanged: true, checkedAt: null }]) {
    assert.equal(upstreamFlagged(flags), true);
    assert.match(upstreamNote(flags) ?? "", /^pump\.fun changed (its program|a setting) recently\. We are rechecking every step\. If something fails, nothing is sent\.$/);
  }
  assert.equal(upstreamNote({ changed: false, configChanged: true }), UPSTREAM.settings);
  assert.equal(UPSTREAM.chip, "pump.fun update: recheck running");
});

test("copy: no dash, no price talk, no advice in anything the tab can print", () => {
  const all = [
    ...Object.values(UNAVAILABLE), ...Object.values(BUTTON), ...Object.values(STAGE_TEXT), CONNECT_TEXT, MIGRATE_TEXT, MOVED, CROSSES, FATE_UNKNOWN, LANDED_FAILED, NEVER_LANDED, SLIPPAGE_RULE,
    ackSentence("1", "SOL"), customPairNote("x"), venueLine("curve", 5000), venueLine("pool", null), ...feeLines(figures(), "SOL", 9, "pool"), feeSummary(figures(), "SOL", 9),
    ...firstSlotLines(figures({ feeBlock0: B(1) }), "SOL", 9), ...Object.values(TRADE_SENTENCE), ...Object.values(FIRST_SLOT).map((v) => (typeof v === "function" ? v("1 SOL") : v)),
    ...Object.values(WAITING), ...Object.values(UPSTREAM), PAUSED, CRANK_OFF,
    accountsLine(2) ?? "", simulatedLine({ sol: B(1), coin: B(1), quote: B(1) }, "X", "SOL", 9, true), ...receiptLines(receiptOf({ sol: B(0), coin: B(0), quote: B(0) }, { sol: B(1), coin: B(1), quote: B(1) }), "X", "SOL", 9),
    balanceProblem({ side: "buy", have: B(0), need: B(1), decimals: 9, name: "SOL", quoteIsSol: true }) ?? "", explainRefusal("x").reason, parseSlippage("x").ok ? "" : "Type a percent from 0.1 to 25, like 2.5.",
  ];
  for (const line of all) {
    assert.doesNotMatch(line, /[–—]/, line);
    assert.doesNotMatch(line, /\b(profit|moon|pump it|ape|cheap|bargain|undervalued|guarantee|worth|\$|usd\b|dollar)/i, line);
    assert.doesNotMatch(line, /\b(should|recommend|good time|best)\b/i, line);
  }
});

// Regression: the tab parsed and printed every amount with the decimals of the keeper's row and never held them against
// the chain read it already had. A row that disagreed (0 decimals on a USDC coin not yet bound) made the amount signed
// a different one from the amount shown.
test("when the chain and this site's record disagree about what a coin trades in, nothing is quoted or built", () => {
  assert.equal(pairMismatch({ quoteDecimals: 9, quoteIsSol: true }, { decimals: 9, isSol: true }), false);
  assert.equal(pairMismatch({ quoteDecimals: 6, quoteIsSol: false }, { decimals: 6, isSol: false }), false);
  assert.equal(pairMismatch({ quoteDecimals: 6, quoteIsSol: false }, { decimals: 0, isSol: false }), true, "an unbound USDC row holds 0 decimals");
  assert.equal(pairMismatch({ quoteDecimals: 6, quoteIsSol: false }, { decimals: 9, isSol: true }), true);
  assert.equal(pairMismatch({ quoteDecimals: null, quoteIsSol: true }, { decimals: 9, isSol: true }), true, "decimals the chain did not give are not assumed");
  assert.equal(liveUnavailable({ error: false, venue: "curve", mismatch: true }), "mismatch");
  assert.equal(liveUnavailable({ error: false, venue: "curve", mismatch: false }), null);
  assert.equal(liveUnavailable({ error: false, venue: "migrating", mismatch: true }), "migrating");
  assert.match(UNAVAILABLE.mismatch, /Nothing was built or signed\.$/);
});
