import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  MAX_ESTIMATE_LAMPORTS, NO_CHAIN, UNKNOWN, aboutSol, createBlock0Reader, estimateLamports, estimateLine, parseFirstBlockFee, parseLamports, parseTestReading, readingLine, readingShort, testReadingAllowed,
  type FirstBlockFee,
} from "../lib/block0";
import { EMPTY_VALUES, amountUnits, parseAmount, toInput, unitsAmount, validate, type LaunchInput } from "../lib/launch";
import { DEV_BUY } from "../lib/copy/p0";

const WALLET = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";

// @bop/sdk is ESM only and this package's tests run as CommonJS, so it is loaded with import() (as lib/chain does).
let sdk: typeof import("@bop/sdk");
before(async () => { sdk = await import("@bop/sdk"); });
const PUMP_PROGRAM = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");

const GLOBAL = "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf";
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const globalWith = (bps: bigint) => {
  const d = new Uint8Array(1104);
  d.set(u64(bps), 1096);
  return d;
};
/** A stand-in for an RPC: answers getAccountInfo with these bytes, and counts the calls. */
const rpc = (data: Uint8Array | null, owner: PublicKey = PUMP_PROGRAM) => {
  const seen: string[] = [];
  return { seen, getAccountInfo: async (key: PublicKey) => { seen.push(key.toBase58()); return data ? { data: Buffer.from(data), owner, lamports: 1, executable: false } : null; } };
};
const quiet = { onError: () => {} };

// ---- the reader's three states ------------------------------------------------------------------------------

test("reader: a rate of 0 read from pump.fun's Global is ok and 0, not unknown", async () => {
  const chain = rpc(globalWith(0n));
  const read = createBlock0Reader({ read: () => sdk.getBlock0Tax(chain), ...quiet });
  assert.deepEqual(await read(), { state: "ok", bps: 0 });
  assert.deepEqual(chain.seen, [GLOBAL], "one read, of pump.fun's Global account");
});

test("reader: a rate above 0 is reported as read", async () => {
  assert.deepEqual(await createBlock0Reader({ read: () => sdk.getBlock0Tax(rpc(globalWith(500n))), ...quiet })(), { state: "ok", bps: 500 });
  assert.deepEqual(await createBlock0Reader({ read: () => sdk.getBlock0Tax(rpc(globalWith(10_000n))), ...quiet })(), { state: "ok", bps: 10_000 });
  assert.deepEqual(await createBlock0Reader({ read: async () => ({ bps: 125 }), ...quiet })(), { state: "ok", bps: 125 });
});

test("reader: unknown when the account is missing, is not pump.fun's, holds nonsense, the RPC throws, or it does not answer in time", async () => {
  const why: string[] = [];
  const onError = (e: unknown) => why.push(e instanceof Error ? e.message : String(e));
  const cases: [string, () => Promise<{ bps: bigint | number }>, RegExp][] = [
    ["no account", () => sdk.getBlock0Tax(rpc(null)), /not found/],
    ["wrong owner", () => sdk.getBlock0Tax(rpc(globalWith(500n), Keypair.generate().publicKey)), /not owned/],
    ["a rate the program cannot store", () => sdk.getBlock0Tax(rpc(globalWith(20_000n))), /above 10000/],
    ["the RPC is down", async () => { throw new Error("fetch failed"); }, /fetch failed/],
    ["a negative rate", async () => ({ bps: -1 }), /not possible/],
    ["a rate that is not a whole number", async () => ({ bps: 2.5 }), /not possible/],
    ["a rate above the cap", async () => ({ bps: 10_001n }), /not possible/],
    ["no answer", () => new Promise(() => {}), /no answer in 20 ms/],
  ];
  for (const [name, read, reason] of cases) {
    why.length = 0;
    assert.deepEqual(await createBlock0Reader({ read, timeoutMs: 20, onError })(), { state: "unknown" }, name);
    assert.match(why[0] ?? "", reason, name);
  }
});

test("reader: an answer is reused briefly, a failure more briefly, and calls made together share one read", async () => {
  let clock = 0;
  let calls = 0;
  let next: () => Promise<{ bps: number }> = async () => ({ bps: 0 });
  const read = createBlock0Reader({ read: () => { calls++; return next(); }, freshMs: 10_000, retryMs: 3_000, now: () => clock, ...quiet });

  assert.deepEqual(await Promise.all([read(), read(), read()]), [{ state: "ok", bps: 0 }, { state: "ok", bps: 0 }, { state: "ok", bps: 0 }]);
  assert.equal(calls, 1, "three callers, one read");
  clock = 9_999;
  await read();
  assert.equal(calls, 1, "still fresh");

  next = async () => ({ bps: 500 });
  clock = 10_000;
  assert.deepEqual(await read(), { state: "ok", bps: 500 }, "pump.fun changed the rate: the next read after the window sees it");
  assert.equal(calls, 2);

  next = async () => { throw new Error("down"); };
  clock = 20_000;
  assert.deepEqual(await read(), { state: "unknown" }, "a failed read is never covered up with the last rate");
  clock = 22_999;
  assert.deepEqual(await read(), { state: "unknown" });
  assert.equal(calls, 3, "a failure is not retried by every caller at once");
  next = async () => ({ bps: 500 });
  clock = 23_000;
  assert.deepEqual(await read(), { state: "ok", bps: 500 });
  assert.equal(calls, 4);
});

// ---- the test-only override ---------------------------------------------------------------------------------

test("parseTestReading: off unless allowed, and only 'unknown' or whole basis points from 0 to 10000", () => {
  assert.equal(parseTestReading(undefined, true), null);
  assert.equal(parseTestReading("", true), null);
  assert.deepEqual(parseTestReading("0", true), { state: "ok", bps: 0 });
  assert.deepEqual(parseTestReading(" 500 ", true), { state: "ok", bps: 500 });
  assert.deepEqual(parseTestReading("10000", true), { state: "ok", bps: 10_000 });
  assert.deepEqual(parseTestReading("unknown", true), { state: "unknown" });
  for (const bad of ["10001", "-1", "5.5", "5%", "1e3", "0x10", "true", "UNKNOWN", "500 bps"]) assert.equal(parseTestReading(bad, true), null, bad);
  for (const any of ["0", "500", "unknown"]) assert.equal(parseTestReading(any, false), null, `ignored on a public cluster: ${any}`);
});

test("testReadingAllowed: only a request made to this machine by this machine, on a build with no cluster or localnet", () => {
  const from = (h: Record<string, string>) => new Headers(h);
  // What `next start` on this machine sees: a local Host, and the forwarded headers Next.js itself adds.
  for (const host of ["localhost:3351", "127.0.0.1:3351", "[::1]:3351", "localhost"]) {
    assert.equal(testReadingAllowed(null, from({ host })), true, host);
    assert.equal(testReadingAllowed("localnet", from({ host, "x-forwarded-host": host, "x-forwarded-for": "::1" })), true, host);
  }
  assert.equal(testReadingAllowed(null, from({ host: "localhost:3351", "x-forwarded-for": "::ffff:127.0.0.1" })), true);
  assert.equal(testReadingAllowed(null, from({ host: "localhost:3351", "x-forwarded-for": "127.0.0.1, ::1" })), true);

  // A public cluster never listens, whoever asks.
  for (const cluster of ["devnet", "mainnet-beta", "testnet", ""]) assert.equal(testReadingAllowed(cluster, from({ host: "localhost:3351" })), false, cluster);
  // A deployed preview: reached under its own name, or through a proxy that passes a local Host on.
  const refused: Record<string, string>[] = [
    {},
    { host: "" },
    { host: "buildonpoomp.fun" },
    { host: "preview.example.com:443" },
    { host: "localhost.example.com" },
    { host: "127.0.0.1.example.com" },
    { host: "192.168.1.20:3351" },
    { host: "0.0.0.0:3351" },
    { host: "localhost:3351", "x-forwarded-host": "buildonpoomp.fun" },
    { host: "localhost:3351", "x-forwarded-host": "localhost:3351, buildonpoomp.fun" },
    { host: "localhost:3351", "x-forwarded-for": "203.0.113.9" },
    { host: "localhost:3351", "x-forwarded-for": "203.0.113.9, 127.0.0.1" },
    { host: "localhost:3351", "x-forwarded-for": "" },
    { host: "localhost:3351", forwarded: "for=203.0.113.9;host=buildonpoomp.fun" },
    { host: "localhost:3351", forwarded: "for=127.0.0.1" },
    { host: "not a host" },
  ];
  for (const h of refused) assert.equal(testReadingAllowed(null, from(h)), false, JSON.stringify(h));
  // And a refusal means the variable is not read at all.
  assert.equal(parseTestReading("500", testReadingAllowed(null, from({ host: "buildonpoomp.fun" }))), null);
});

// ---- formatting ---------------------------------------------------------------------------------------------

const ok = (bps: number, percent: string, extra: Partial<Extract<FirstBlockFee, { state: "ok" }>> = {}): FirstBlockFee => ({ state: "ok", bps, percent, simulated: false, estimate: null, ...extra });

test("parseLamports and estimateLamports: whole lamports above 0 only", () => {
  assert.equal(parseLamports(null), null);
  assert.equal(parseLamports("500000000"), 500_000_000n);
  assert.equal(parseLamports(MAX_ESTIMATE_LAMPORTS.toString()), MAX_ESTIMATE_LAMPORTS);
  for (const bad of ["", "0", "-5", "1.5", "1e9", " 5", "5 ", "0x5", (MAX_ESTIMATE_LAMPORTS + 1n).toString(), "9".repeat(20)]) assert.equal(parseLamports(bad), null, JSON.stringify(bad));
  assert.equal(estimateLamports(0.5), "500000000");
  assert.equal(estimateLamports(0.000000001), "1");
  assert.equal(estimateLamports(1.1), "1100000000", "no floating-point tail");
  for (const bad of [0, -1, NaN, Infinity, 0.0000000001, 1e10]) assert.equal(estimateLamports(bad), null, String(bad));
});

test("parseFirstBlockFee: the route's two answers, and unknown for anything else", () => {
  assert.deepEqual(parseFirstBlockFee({ state: "unknown" }), UNKNOWN);
  assert.deepEqual(parseFirstBlockFee({ state: "none" }), NO_CHAIN);
  assert.deepEqual(parseFirstBlockFee({ state: "none", bps: 500, percent: "5" }), NO_CHAIN, "no chain carries no rate");
  assert.deepEqual(parseFirstBlockFee({ state: "ok", bps: 0, percent: "0", simulated: false, estimate: null }), ok(0, "0"));
  assert.deepEqual(parseFirstBlockFee({ state: "ok", bps: 125, percent: "1.25", simulated: true, estimate: { lamports: "500000000", extraLamports: "6172840" } }), ok(125, "1.25", { simulated: true, estimate: { lamports: "500000000", extraLamports: "6172840" } }));
  assert.deepEqual(parseFirstBlockFee({ state: "ok", bps: 500, percent: "5", estimate: { lamports: 5, extraLamports: "1" } }), ok(500, "5"), "a malformed estimate is dropped, the rate stays");
  const bad: unknown[] = [
    null, undefined, "ok", 5, [], {}, { error: "x" },
    { state: "ok" }, { state: "ok", bps: "500", percent: "5" }, { state: "ok", bps: 500 }, { state: "ok", bps: 5.5, percent: "0.05" },
    { state: "ok", bps: -1, percent: "0" }, { state: "ok", bps: 10_001, percent: "100.01" },
    { state: "ok", bps: 500, percent: "0" }, { state: "ok", bps: 0, percent: "5" }, { state: "ok", bps: 500, percent: "<b>5</b>" },
  ];
  for (const json of bad) assert.deepEqual(parseFirstBlockFee(json), UNKNOWN, JSON.stringify(json));
});

test("aboutSol: three figures that matter, never a made-up zero", () => {
  assert.equal(aboutSol("23809524"), "0.0238");
  assert.equal(aboutSol(23_308_641n), "0.0233");
  assert.equal(aboutSol(1_000_000_000), "1");
  assert.equal(aboutSol("1234567890123"), "1,230");
  assert.equal(aboutSol(1), "0.000000001");
  assert.equal(aboutSol(0), "0");
  assert.equal(aboutSol("nope"), "0");
});

test("the reading in words: each state says only what was read", () => {
  assert.equal(readingShort({ state: "idle" }), "Reading");
  assert.equal(readingShort({ state: "loading" }), "Reading");
  assert.equal(readingShort(UNKNOWN), "Not read");
  assert.equal(readingShort(NO_CHAIN), "No chain");
  assert.equal(readingLine(NO_CHAIN), "This preview is not connected to a chain, so it shows no rate.", "no read was tried, so none is said to have failed");
  assert.doesNotMatch(readingLine(NO_CHAIN) + readingShort(NO_CHAIN), /could not|right now|reads/i);
  assert.equal(readingShort(ok(0, "0")), "0%");
  assert.equal(readingShort(ok(125, "1.25")), "1.25%");

  assert.equal(readingLine({ state: "idle" }), "");
  assert.equal(readingLine({ state: "loading" }), "Reading the rate now.");
  assert.equal(readingLine(UNKNOWN), "This site could not read the rate right now.");
  assert.equal(readingLine(ok(0, "0")), "Right now it reads 0%, so the fee takes nothing. pump.fun has said it will switch it on. We do not know when, or at what rate.");
  assert.equal(readingLine(ok(500, "5")), "Right now it reads 5%.");
  assert.equal(readingLine(ok(500, "5", { simulated: true })), "This is a test reading, not one from a chain: 5%.");
  // No state prints a digit that was not read, and none uses a dash.
  for (const view of [{ state: "idle" }, { state: "loading" }, UNKNOWN, NO_CHAIN] as const) assert.doesNotMatch(readingLine(view) + readingShort(view), /\d/);
  for (const view of [UNKNOWN, ok(0, "0"), ok(500, "5")]) assert.doesNotMatch(readingLine(view), /[–—]/);
});

test("estimateLine: only for a rate above 0 and only for the amount now typed", () => {
  const estimate = { lamports: "500000000", extraLamports: "23809524" };
  assert.equal(estimateLine(ok(500, "5", { estimate }), "500000000", "0.5"), "Estimate: a 0.5 SOL buy from a normal wallet in that block would pay up to about 0.0238 SOL extra.");
  assert.equal(estimateLine(ok(500, "5", { estimate }), "600000000", "0.6"), "", "the answer on screen is for an older amount");
  assert.equal(estimateLine(ok(500, "5", { estimate }), null, "0.5"), "", "no amount typed");
  assert.equal(estimateLine(ok(500, "5"), "500000000", "0.5"), "", "no estimate came back");
  assert.equal(estimateLine(ok(0, "0", { estimate }), "500000000", "0.5"), "", "a rate of 0 costs nothing");
  assert.equal(estimateLine(UNKNOWN, "500000000", "0.5"), "", "no rate, no estimate");
  assert.equal(estimateLine(NO_CHAIN, "500000000", "0.5"), "", "no chain, no estimate");
  assert.equal(estimateLine({ state: "loading" }, "500000000", "0.5"), "");
});

// ---- the SDK's block0 module, as the server route uses it --------------------------------------------------------

test("@bop/sdk's block0 exports: the addresses are pump.fun's, the vault's dev buy is exempt, and the estimate sits just above the measured buy", () => {
  assert.ok(sdk.PUMP_PROGRAM_ID.equals(PUMP_PROGRAM));
  const program = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  assert.equal(sdk.block0AppliesAtLaunch({ programId: program, mint, user: sdk.inboxPda(program, mint) }), false, "the vault's locked dev buy is exempt");
  assert.equal(sdk.block0AppliesAtLaunch({ programId: program, mint, user: Keypair.generate().publicKey }), true, "a wallet, the launcher's own included, is not");
  // The route's estimate: other fee rates left at 0, so it sits a little above the measured 23,308,641 (95 + 30 bps), never below.
  const upper = sdk.block0BuyFees({ block0Bps: 500n, protocolBps: 0n, lamports: 500_000_000n }).extraLamports;
  const measured = sdk.block0BuyFees({ block0Bps: 500n, protocolBps: 95n, creatorBps: 30n, lamports: 500_000_000n }).extraLamports;
  assert.equal(measured, 23_308_641n);
  assert.equal(upper, 23_809_524n);
  for (const lamports of [1n, 999n, 10_000_000n, 500_000_000n, 85_000_000_000n]) {
    for (const block0Bps of [1n, 50n, 500n, 10_000n]) {
      const hi = sdk.block0BuyFees({ block0Bps, protocolBps: 0n, lamports }).extraLamports;
      const lo = sdk.block0BuyFees({ block0Bps, protocolBps: 95n, creatorBps: 30n, lamports }).extraLamports;
      assert.ok(hi >= lo, `upper estimate at ${lamports} lamports, ${block0Bps} bps`);
    }
  }
  assert.equal(sdk.block0BuyFees({ block0Bps: 0n, protocolBps: 0n, lamports: 500_000_000n }).extraLamports, 0n);
  assert.equal(sdk.describeBlock0(125n).percent, "1.25");
  assert.equal(sdk.decodeBlock0TaxBps(globalWith(321n)), 321n);
});

// ---- P0.3: the dev buy's upper bound ------------------------------------------------------------------------------
// pump.fun's buy_exact_quote_in_v3 no longer refuses a buy larger than the curve has left: it finishes the curve and
// migrates the coin inside the same transaction. The vault program refuses that (DevBuyCompletesCurve), so a launch
// with too large a dev buy reverts as a whole. The form holds the amount under that point, before any wallet opens.
// The fresh curve's reserves are the ones recorded from pump.fun's own Global on the local mainnet snapshot
// (scripts/spike/results/07-quote-state.json), so this test moves with that fixture instead of a typed-in figure.
test("P0.3: the launch form refuses a dev buy that would finish the bonding curve, and prints a figure it takes back", () => {
  const recorded = JSON.parse(readFileSync("../../scripts/spike/results/07-quote-state.json", "utf8")) as { global: Record<string, string> };
  const fresh = {
    initialVirtualToken: BigInt(recorded.global.initialVirtualTokenReserves),
    initialRealToken: BigInt(recorded.global.initialRealTokenReserves),
    seed: BigInt(recorded.global.initialVirtualSolReserves),
  };
  assert.ok(fresh.initialVirtualToken > 0n && fresh.initialRealToken > 0n && fresh.seed > 0n, "the recorded fresh curve was read");
  // The whole trade fee of a fresh curve: pump.fun's protocol rate plus its creator rate, with no liquidity fee.
  const cap = sdk.maxDevBuy(fresh, BigInt(recorded.global.feeBasisPoints) + BigInt(recorded.global.creatorFeeBasisPoints));
  assert.ok(cap > 0n);

  const input = (devSol: string, pair: "sol" | "usdc" = "sol"): LaunchInput => toInput({
    ...EMPTY_VALUES, name: "brick", symbol: "BRICK", payoutWallet: WALLET, pair, devBuyOn: true, devSol, cliffDays: "30", vestDays: "180",
  });
  const devSolError = (devSol: string, max: bigint | null, pair: "sol" | "usdc" = "sol") => validate(input(devSol, pair), { devBuyMaxUnits: max }).devSol;

  // Exactly the cap passes; one lamport more does not. The sentence names the most the form can send.
  const atCap = unitsAmount(cap, 9);
  assert.equal(devSolError(atCap, cap), undefined, `${atCap} SOL is the cap`);
  assert.equal(devSolError(unitsAmount(cap + 1n, 9), cap), DEV_BUY.tooBig(atCap, "SOL"));
  assert.match(devSolError("1000000", cap) ?? "", /^A dev buy this large would finish the bonding curve in the launch itself\. The most this form can send is [\d.]+ SOL\.$/);
  // The figure it prints is one the form takes back: no grouping commas, no rounding up past the cap.
  assert.doesNotMatch(atCap, /,/);
  assert.equal(parseAmount(atCap), Number(atCap));
  assert.ok(amountUnits(parseAmount(atCap), 9)! <= cap, "the printed figure is not above the cap");
  assert.equal(devSolError(atCap, cap), undefined);

  // A USDC coin's dev buy is in USDC, so the cap is printed with its 6 decimal places and its own unit.
  assert.equal(devSolError("1000000", 50_000_000n, "usdc"), DEV_BUY.tooBig("50", "USDC"));
  assert.equal(devSolError("50", 50_000_000n, "usdc"), undefined);
  assert.equal(devSolError("50.000001", 50_000_000n, "usdc"), DEV_BUY.tooBig("50", "USDC"));

  // With no cap in hand (the chain was not read) the form checks everything else and says nothing about the bound:
  // the SDK refuses the launch when it is priced, before any wallet opens.
  for (const none of [null, undefined]) assert.equal(devSolError("1000000", none as null), undefined);
  // The bound is only about the dev buy: it never speaks for a launch without one.
  assert.equal(validate(toInput({ ...EMPTY_VALUES, name: "brick", symbol: "BRICK", payoutWallet: WALLET }), { devBuyMaxUnits: 1n }).devSol, undefined);

  // unitsAmount: exact, cut down, no grouping. amountUnits: null for anything it cannot turn into units exactly.
  assert.deepEqual([unitsAmount(0n, 9), unitsAmount(1n, 9), unitsAmount(1_500_000_000n, 9), unitsAmount(84_000_000_000_000n, 9)], ["0", "0.000000001", "1.5", "84000"]);
  assert.equal(unitsAmount(50_000_000n, 6), "50");
  assert.deepEqual([amountUnits(1.5, 9), amountUnits(0, 9), amountUnits(Number.NaN, 9), amountUnits(-1, 9), amountUnits(1e300, 9)], [1_500_000_000n, 0n, null, null, null]);
});
