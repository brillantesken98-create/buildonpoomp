// WP13, F1 (growth plan section 6 and 11, design-f1-f2.md F1.6): a wallet with
// no role drives a coin's whole life with the SDK's `planCranks` alone.
//
// "No role" is meant literally: the stranger below is a fresh keypair that is
// not the launcher, not on the team, not the keeper, not a platform key. Every
// vault instruction in these tests that CAN be sent by anyone IS sent by it,
// built by `planCranks` and `buildCrankTransaction` and nothing else. What the
// test bed does around it is only what other people do in real life: the
// launcher launches, traders trade, the rewards key posts a round, pump.fun's
// admin (a local test key here) takes a coin over.
//
// After each crank the plan is read again and must no longer offer it.
//
// The SDK is imported from its SOURCE, not from packages/sdk/dist, so this
// file tests the planner as it is on disk whether or not dist was rebuilt.
//
// Test build: latch fallback 4 s, re-arm cooldown 2 s, hold collect window
// 8 s, stall period 20 s, held-share deadline 20 s, claim delay 6 s. The
// planner mirrors the PRODUCTION waits by default, so these tests pass the
// test build's as `timelocks`.
//
// NOT reached on a real chain here, because neither can be provoked on the
// test bed without breaking pump.fun's programs: `note_completion` /
// `latch_graduation` (they need pump.fun's sweep to fail on a complete curve)
// and the planner CHOOSING `collect_amm_fallback` (it needs PumpSwap to refuse
// `collect_amm`). Their rules are covered in packages/sdk/test/crank.test.ts,
// and the fallback's instructions are sent here as one transaction.
// `burn_stalled_dev_tokens` is not driven here either (its fixture is the
// graduated dev-milestone coin of tests/stall.test.ts).
//
// Local validator only: helpers.localConnection refuses anything else.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction } from "@solana/spl-token";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import {
  MIN_HELD_DEADLINE_SECS, MIN_REWARDS_STALL_SECS, MIN_TRIAL_SECS, PROGRAM_ID, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, TRIAL_COMMIT_WINDOW_SECS, TRIAL_STATE, WSOL,
  airdrop, bal, chainTime, epochPda, heldSharePda, inboxPda, mustSend, platformPda, sleep, tokenBalance, vaultPda, waitUntilChainTime,
} from "./helpers";
import {
  CLAIM_DELAY, CONFIRM_SECS, Q_SOL, Q_USDC, SOL, USD, Quote, assertSolvent, ata, big, bn, completeCurve, conn, cranker, createAta, curveOf, curvePlan, eventOf, fetchMs, fetchVault,
  launch, launcher, m, poolOf, poolPlan, pumpTakeover, rewardsAuthority, setupPlatform, split, trader, traderBuyCurve, traderSellCurveIx, treasuryKp,
} from "./v2-helpers";
import { fetchHeldShare, newClaimKey, registerHeldShareIx } from "./v3-helpers";
import * as sdk from "../packages/sdk/src/index.js";

type Action = sdk.CrankAction;
type Kind = sdk.CrankKind;

// A wallet nobody gave anything but SOL for fees.
const stranger = Keypair.generate();
const TEST_BUILD: sdk.CrankTimelocks = { latchFallbackSecs: 4, rearmCooldownSecs: 2, trialCommitWindowSecs: TRIAL_COMMIT_WINDOW_SECS };
const LOW = { minCollect: 1_000_000n, minPayout: 100_000n };
const log = (s: string) => console.log(`      ${s}`);
const amm = new OnlinePumpAmmSdk(conn);
// the SDK source resolves its own copy of web3.js: same classes, another module instance
const C = conn as any;
const ID = PROGRAM_ID as any;

let skips: string[] = [];
function plan(mint: PublicKey, o: Partial<sdk.PlanCranksOptions> = {}): Promise<Action[]> {
  skips = [];
  return sdk.planCranks(C, { programId: ID, mint: mint as any, cranker: stranger.publicKey as any, timelocks: TEST_BUILD, thresholds: LOW, onSkip: (k, r) => skips.push(`${k}: ${r}`), ...o });
}
const kinds = (a: Action[]): Kind[] => a.map((x) => x.kind);
const pick = (a: Action[], k: Kind): Action => {
  const found = a.find((x) => x.kind === k);
  assert.ok(found, `the plan offers ${k}; it offers [${kinds(a).join(", ")}]${skips.length ? `; skipped: ${skips.join(" | ")}` : ""}`);
  return found!;
};
const offers = (a: Action[], k: Kind) => a.some((x) => x.kind === k);

interface Sent {
  logs: string[];
  fee: bigint;
  /** What the stranger's balance went down by. */
  paid: bigint;
  cu: number;
}
/** Builds one planned action with the SDK, simulates it, signs it with the stranger alone and sends it. */
async function crank(a: Action): Promise<Sent> {
  // the planner must never return anything that needs another signer
  for (const ix of a.instructions) for (const k of ix.keys) if (k.isSigner) assert.equal(k.pubkey.toBase58(), stranger.publicKey.toBase58(), `${a.kind} asks for a signer other than the sender`);
  const tx = await sdk.buildCrankTransaction(C, { payer: stranger.publicKey as any, action: a });
  const sim = await sdk.simulateCrank(C, tx, stranger.publicKey as any, ID);
  assert.ok(sim.ok, `${a.kind} passes simulation: ${sim.error}`);
  const before = await bal(conn, stranger.publicKey);
  tx.sign([stranger as any]);
  const signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
  const bh = await conn.getLatestBlockhash("confirmed");
  await conn.confirmTransaction({ signature, ...bh }, "confirmed");
  let t = null;
  for (let i = 0; i < 20 && !t; i++) {
    t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!t) await sleep(200);
  }
  assert.ok(t, `${a.kind} landed`);
  assert.equal(t!.meta!.err, null, `${a.kind} succeeded on chain: ${JSON.stringify(t!.meta!.err)}\n${(t!.meta!.logMessages ?? []).slice(-12).join("\n")}`);
  const paid = before - (await bal(conn, stranger.publicKey));
  assert.equal(sim.payerDelta, -paid, `${a.kind}: the simulated cost is the real one`);
  return { logs: t!.meta!.logMessages ?? [], fee: BigInt(t!.meta!.fee), paid, cu: t!.meta!.computeUnitsConsumed ?? 0 };
}

/** The keeper's own buyback planning (apps/keeper/src/keeper.ts `buybackPlan`), call for call. */
async function keeperBuybackPlan(mint: PublicKey): Promise<sdk.BuybackPlan | null> {
  const v = (await sdk.getVaultState(C, mint as any, { programId: ID }))!;
  const mk = await sdk.getCoinMarket(C, mint as any, { programId: ID, quoteMint: v.quote.mint });
  const quoteMint = v.quote.mint;
  if (mk.venue === "curve" && mk.curve) {
    const fees = await sdk.fetchPumpFees(C, { configProgram: PUMP_PROGRAM_ID as any, marketCap: sdk.curveMarketCap(mk.curve), payer: cranker.publicKey as any, quoteMint });
    return sdk.curveBuybackPlan(mk.curve, fees, v);
  }
  if (mk.venue === "pool" && v.graduated && mk.pool && mk.pool.baseReserves > 0n && mk.pool.quoteReserves > 0n && mk.supply !== null) {
    const fees = await sdk.fetchPumpFees(C, { configProgram: PUMP_AMM_PROGRAM_ID as any, marketCap: sdk.poolMarketCap(mk.pool.baseReserves, mk.pool.quoteReserves, mk.supply), payer: cranker.publicKey as any, quoteMint });
    return sdk.poolBuybackPlan(mk.pool.baseReserves, mk.pool.quoteReserves, fees, v, mk.pool.creatorFeeBps);
  }
  return null;
}
/**
 * The planner's buyback against (a) the keeper's planning and (b) the tests'
 * own mirror of the program's limits. `r` is the random number both draw.
 */
async function checkBuybackBounds(mint: PublicKey, q: Quote, a: Action, r: number) {
  const keeper = await keeperBuybackPlan(mint);
  assert.ok(keeper, "the keeper has a venue too");
  const mirror = keeper!.venue === "curve" ? await curvePlan(mint, q) : await poolPlan(mint, q);
  assert.equal(a.detail.venue, keeper!.venue);
  assert.equal(BigInt(a.detail.allowed!), keeper!.allowed, "planner and keeper allow the same spend");
  assert.equal(BigInt(a.detail.minSpend!), keeper!.minSpend, "and the same 90% floor");
  assert.equal(BigInt(a.detail.allowed!), mirror.allowed, "which is what the program's own limits give");
  assert.equal(BigInt(a.detail.impactCapCentiBps!), mirror.capCenti);
  assert.equal(a.amount, sdk.chooseBuybackSpend(keeper!, () => r), "the same draw picks the same spend");
  assert.ok(a.amount! >= (keeper!.allowed * 9_000n) / 10_000n && a.amount! <= keeper!.allowed, "inside the band the program accepts");
  // the planner's default tolerance is the vault's own, so its min-out is exactly the program's floor
  const floor = mirror.floor(a.amount!);
  assert.equal(BigInt(a.detail.minTokensOut!), floor > 0n ? floor : 1n);
  // the keeper asks for a tighter fill (100 bps by default), never a looser one
  assert.ok(keeper!.minTokensOut(a.amount!, 100) >= BigInt(a.detail.minTokensOut!));
  assert.equal(a.lends, 10_000_000n, "the sender lends 0.01 SOL and gets it back in the same instruction");
}

/** One PumpSwap v2 buy by the trader (v2 pool trades leave the creator fee inside the pool). */
async function poolBuyV2(mint: PublicKey, amount: bigint) {
  const state = await amm.swapSolanaState(poolOf(mint, Q_SOL), trader.publicKey);
  return mustSend(conn, "PumpSwap v2 buy", await PUMP_AMM_SDK.buyQuoteInput(state, bn(amount), 5, { v2: true } as any), [trader]);
}
const poolFeesWaiting = async (mint: PublicKey) => {
  const d = (await conn.getAccountInfo(poolOf(mint, Q_SOL), "confirmed"))!.data;
  return d.length >= 287 ? d.readBigUInt64LE(279) : 0n;
};
const readingOf = (c: { virtualQuote: bigint; virtualToken: bigint }) => (c.virtualQuote * 1_000_000_000_000_000n) / c.virtualToken;

// ---- a local mirror of the keeper's epoch-file route ----------------------------------
const served = new Map<string, string>();
let server: http.Server;
let mirror = "";
before(async () => {
  await setupPlatform();
  await airdrop(conn, stranger.publicKey, 20);
  // a SOL payout under the rent floor cannot open an account: the treasury exists on any real cluster
  if ((await bal(conn, treasuryKp.publicKey)) === 0n) await airdrop(conn, treasuryKp.publicKey, 1);
  server = http.createServer((req, res) => {
    const body = served.get(req.url ?? "");
    if (body === undefined) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  mirror = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

test("a wallet with no role drives a SOL coin's whole life with planCranks alone", { timeout: 600_000 }, async () => {
  const w0 = Keypair.generate().publicKey;
  const w1 = Keypair.generate().publicKey;
  await airdrop(conn, w0, 1);
  await airdrop(conn, w1, 1);
  const T0 = SOL(60); // 2 x seed
  const { mint } = await launch({
    bind: "none",
    rules: {
      splits: [split(4_000, 3_000, 2_000, 1_000), split(3_000, 3_000, 3_000, 1_000)],
      team: [{ wallet: w0, bps: 7_000 }, { wallet: w1, bps: 3_000 }],
      reserveDeadlineTs: (await chainTime(conn)) + 3_000,
      buybackMaxSpend: SOL(1),
      buybackMinIntervalSecs: 10,
    },
    milestones: [{ threshold: T0, reserveReleaseBps: 5_000 }, { threshold: SOL(5_000), reserveReleaseBps: 5_000 }],
  });
  for (const k of [launcher.publicKey, w0, w1, rewardsAuthority.publicKey, treasuryKp.publicKey, cranker.publicKey]) assert.notEqual(stranger.publicKey.toBase58(), k.toBase58());

  // ---- 1. binding ---------------------------------------------------------------------
  let p = await plan(mint);
  assert.deepEqual(kinds(p), ["activate"], "an unbound vault enforces nothing: binding is the only thing to do");
  let r = await crank(pick(p, "activate"));
  assert.ok(eventOf(r.logs, "vaultactivated") ?? (await fetchVault(mint)).active);
  assert.equal((await fetchVault(mint)).active, true);
  assert.deepEqual(kinds(await plan(mint)), [], "bound, nothing earned yet: nothing to do");

  // ---- 2. collect on the curve --------------------------------------------------------
  await traderBuyCurve(mint, Q_SOL, SOL(8));
  p = await plan(mint);
  assert.deepEqual(kinds(p), ["collect"]);
  let a = pick(p, "collect");
  const waiting = await sdk.getPendingCreatorFees(C, ID, mint as any);
  assert.ok(a.amount! > 0n && a.amount! <= waiting.total && waiting.total - a.amount! < 12n, `the plan says what the collect will book (${a.amount} of ${waiting.total} waiting)`);
  r = await crank(a);
  let e = eventOf(r.logs, "feescollected");
  assert.equal(big(e.data.amount), a.amount, "it booked what the plan said");
  assert.equal(e.data.phase, 0);
  log(`collect: booked ${a.amount}, the stranger paid ${r.paid} (fee ${r.fee}), ${r.cu} compute units`);
  p = await plan(mint);
  assert.ok(!offers(p, "collect"), "collected: not offered again");

  // ---- 3. buy and burn on the curve; planner, keeper and program agree on the bounds ----
  a = pick(await plan(mint, { rand: () => 0.37 }), "buyback");
  await checkBuybackBounds(mint, Q_SOL, a, 0.37);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  r = await crank(a);
  const burned = big(eventOf(r.logs, "buybackburned").data.tokensBurned);
  assert.ok(burned > 0n);
  assert.equal(BigInt((await conn.getTokenSupply(mint)).value.amount), supply0 - burned);
  log(`curve buyback: spent ${a.amount} of ${a.detail.allowed} allowed, burned ${burned}; the stranger paid ${r.paid} (fee ${r.fee})`);
  p = await plan(mint);
  assert.ok(!offers(p, "buyback") && !offers(p, "buyback_amm"), "inside the vault's interval: not offered again");

  // ---- 4. payouts go to the wallets stored on chain, never to the sender -----------------
  let v = await fetchVault(mint);
  const owed = [big(v.teamOwed[0]), big(v.teamOwed[1])];
  const platformOwed = big(v.platformAmount);
  assert.ok(owed[0]! >= LOW.minPayout && owed[1]! >= LOW.minPayout && platformOwed >= LOW.minPayout, `amounts above the test threshold: ${owed} / ${platformOwed}`);
  assert.deepEqual(kinds(p), ["pay_team_member", "pay_team_member", "pay_platform"]);
  // under the default threshold (0.01 SOL) none of these is worth a transaction yet
  assert.ok(owed[1]! < 10_000_000n);
  assert.ok(!(await plan(mint, { thresholds: {} })).some((x) => x.kind === "pay_team_member" && x.detail.index === "1"));
  p = await plan(mint);
  for (const [i, w] of [w0, w1].entries()) {
    const pay = p.filter((x) => x.kind === "pay_team_member")[i]!;
    assert.equal(pay.detail.to, w.toBase58());
    assert.equal(pay.amount, owed[i]);
    const b0 = await bal(conn, w);
    r = await crank(pay);
    assert.equal((await bal(conn, w)) - b0, owed[i], "the member got exactly what was owed");
    assert.equal(r.paid, r.fee, "the sender paid the fee and nothing else");
  }
  const t0 = await bal(conn, treasuryKp.publicKey);
  r = await crank(pick(p, "pay_platform"));
  assert.equal((await bal(conn, treasuryKp.publicKey)) - t0, platformOwed);
  p = await plan(mint);
  assert.ok(!offers(p, "pay_team_member") && !offers(p, "pay_platform"), "everything paid");

  // ---- 5. the milestone: readings, then the fire ---------------------------------------
  assert.ok(!offers(await plan(mint), "observe_market"), "a reading below the threshold cannot open a window and is not offered");
  for (let i = 0; i < 10 && readingOf(await curveOf(mint)) < (T0 * 103n) / 100n; i++) await traderBuyCurve(mint, Q_SOL, SOL(6));
  assert.ok(readingOf(await curveOf(mint)) >= T0, "the price is above the first milestone");
  a = pick(await plan(mint, { kinds: ["observe_market", "fire_milestone"] }), "observe_market");
  assert.equal(a.alone, true);
  assert.equal(a.instructions.length, 1);
  assert.equal(a.detail.windowOpen, "false");
  r = await crank(a);
  assert.ok(eventOf(r.logs, "milestonearmed"), "the reading opened the window");
  // watch the whole window with planned readings only (sent without waiting for each to confirm)
  let readings = 0;
  const end = Date.now() + (CONFIRM_SECS + 20) * 1000;
  for (;;) {
    assert.ok(Date.now() < end, "the window confirmed in time");
    const w = await plan(mint, { kinds: ["observe_market", "fire_milestone"] });
    if (offers(w, "fire_milestone")) {
      assert.ok(!offers(w, "observe_market"), "a confirmed window waits for the fire, not for more readings");
      break;
    }
    const o = w.find((x) => x.kind === "observe_market");
    if (o) {
      const tx = await sdk.buildCrankTransaction(C, { payer: stranger.publicKey as any, action: o });
      tx.sign([stranger as any]);
      conn.sendRawTransaction(tx.serialize(), { skipPreflight: true }).catch(() => {});
      readings++;
    }
    await sleep(380);
  }
  await sleep(1_500);
  const msBefore = await fetchMs(mint);
  log(`milestone window: ${readings} planned readings, good ${msBefore.good} bad ${msBefore.bad} of ${msBefore.intervals}`);
  const vb = await fetchVault(mint);
  r = await crank(pick(await plan(mint, { kinds: ["fire_milestone"] }), "fire_milestone"));
  const fe = eventOf(r.logs, "milestonefired");
  assert.equal(fe.data.index, 0);
  v = await fetchVault(mint);
  assert.equal(v.reserveCumBps, 5_000);
  assert.equal(big(v.buybackAmount) - big(vb.buybackAmount), big(fe.data.reserveReleased), "the release went to the buyback bucket");
  p = await plan(mint, { kinds: ["observe_market", "fire_milestone"] });
  assert.deepEqual(kinds(p), [], "fired; the next threshold is far above the price, so no reading is offered");

  // ---- 6. the curve completes: the latching collect, then pump.fun's migration ------------
  await completeCurve(mint, Q_SOL, SOL(30));
  p = await plan(mint);
  assert.ok(offers(p, "collect") && offers(p, "migrate"), `collect and migrate are due: [${kinds(p).join(", ")}]`);
  assert.ok(!offers(p, "note_completion") && !offers(p, "latch_graduation"), "the fallback latch is never offered while collect simulates fine");
  assert.ok(!offers(p, "buyback") && !offers(p, "buyback_amm"), "between completion and migration there is nowhere to buy");
  assert.ok(kinds(p).indexOf("collect") < kinds(p).indexOf("migrate"));
  a = pick(p, "collect");
  assert.match(a.detail.why!, /latch/);
  r = await crank(a);
  assert.ok(eventOf(r.logs, "graduated"), "the collect set the latch");
  e = eventOf(r.logs, "feescollected");
  assert.equal(e.data.phase, 0, "the curve's last fees are booked under the bonding split");
  assert.equal(big(e.data.amount), a.amount);
  v = await fetchVault(mint);
  assert.equal(v.graduated, true);
  p = await plan(mint);
  assert.ok(!offers(p, "collect") && !offers(p, "note_completion") && !offers(p, "latch_graduation"));
  r = await crank(pick(p, "migrate"));
  assert.ok(await conn.getAccountInfo(poolOf(mint, Q_SOL), "confirmed"), "the pool exists");
  log(`migrate_v2 by a stranger: paid ${r.paid} (fee ${r.fee}), ${r.cu} compute units`);
  p = await plan(mint);
  assert.ok(!offers(p, "migrate"));
  assert.ok(!offers(p, "collect_amm"), "a pool nobody has traded on has nothing to collect");

  // ---- 7. the pool: collect_amm, and who pays the first sweep's rent ----------------------
  for (let i = 0; i < 6 && (await poolFeesWaiting(mint)) < 2_500_000n; i++) await poolBuyV2(mint, SOL(6));
  const inPool = await poolFeesWaiting(mint);
  assert.ok(inPool >= 2_500_000n, `creator fees are waiting in the pool: ${inPool}`);
  p = await plan(mint);
  a = pick(p, "collect_amm");
  assert.ok(!offers(p, "collect_amm_fallback"), "PumpSwap accepts the usual route: the documented one is not offered");
  assert.equal(a.detail.senderRent, "2039280", "the first sweep of the coin's life: the sender pays for pump.fun's creator vault account");
  // FeesCollected.amount leaves out the few units of rounding dust (under 12) that stay unbooked
  assert.ok(a.amount! + 12n > inPool, `the plan's amount (${a.amount}) covers what waits in the pool (${inPool})`);
  r = await crank(a);
  e = eventOf(r.logs, "feescollected");
  assert.equal(e.data.phase, 1);
  assert.equal(big(e.data.amount), a.amount);
  assert.equal(r.paid, r.fee + 2_039_280n, "exactly the rent the plan named, on top of the fee");
  assert.ok(!offers(await plan(mint), "collect_amm"));
  for (let i = 0; i < 6 && (await poolFeesWaiting(mint)) < 1_200_000n; i++) await poolBuyV2(mint, SOL(4));
  a = pick(await plan(mint), "collect_amm");
  assert.equal(a.detail.senderRent, undefined, "the account exists now: later sweeps cost the fee only");
  r = await crank(a);
  assert.equal(r.paid, r.fee);
  assert.equal(big(eventOf(r.logs, "feescollected").data.amount), a.amount);

  // ---- 7b. pump.fun's documented single-creator route, as ONE transaction ----------------
  for (let i = 0; i < 6 && (await poolFeesWaiting(mint)) < 1_200_000n; i++) await poolBuyV2(mint, SOL(4));
  const viaRoute = await poolFeesWaiting(mint);
  const dustBefore = (await sdk.getPendingCreatorFees(C, ID, mint as any)).unbookedOnInbox;
  const route = (await sdk.collectAmmFallbackInstructions({ connection: C, programId: ID }, { mint: mint as any, cranker: stranger.publicKey as any, quote: sdk.SOL_QUOTE })) as unknown as TransactionInstruction[];
  r = await crank({ kind: "collect_amm_fallback", instructions: route as any, computeUnits: 600_000, alone: false, lends: 0n, amount: null, detail: {} });
  e = eventOf(r.logs, "feescollected");
  assert.equal(e.data.phase, 1, "booked under the graduated split");
  assert.equal(big(e.data.amount) + big(e.data.dust), dustBefore + viaRoute + 2_039_280n, "the pool's bucket, plus the rent of the wrapped-SOL account the sender made and the vault kept");
  assert.equal(r.paid, r.fee + 2_039_280n);
  assert.equal(await poolFeesWaiting(mint), 0n);
  assert.equal(await conn.getAccountInfo(ata(WSOL, inboxPda(mint), TOKEN_PROGRAM_ID), "confirmed"), null, "the inbox's wrapped-SOL account is closed again");
  log(`documented route in one transaction: Pool.creator_fees ${viaRoute} booked, ${r.cu} compute units`);
  assert.ok(!offers(await plan(mint), "collect_amm"));

  // ---- 7c. wrapped SOL somebody sent to the vault's own token account ----------------------
  const inboxWsol = ata(WSOL, inboxPda(mint), TOKEN_PROGRAM_ID);
  await mustSend(
    conn,
    "a trader sends wrapped SOL to the inbox",
    [createAssociatedTokenAccountIdempotentInstruction(trader.publicKey, inboxWsol, inboxPda(mint), WSOL, TOKEN_PROGRAM_ID), SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inboxWsol, lamports: 3_000_000 }), createSyncNativeInstruction(inboxWsol)],
    [trader],
  );
  r = await crank(pick(await plan(mint), "unwrap_quote"));
  assert.ok(big(eventOf(r.logs, "feescollected").data.amount) >= 3_000_000n);
  assert.ok(!offers(await plan(mint), "unwrap_quote"));

  // ---- 8. buy and burn on the pool ---------------------------------------------------------
  await waitUntilChainTime(conn, Number(big((await fetchVault(mint)).lastBuybackTs)) + 11);
  p = await plan(mint, { rand: () => 0.81 });
  a = pick(p, "buyback_amm");
  assert.ok(!offers(p, "buyback"));
  await checkBuybackBounds(mint, Q_SOL, a, 0.81);
  r = await crank(a);
  assert.ok(big(eventOf(r.logs, "buybackburned").data.tokensBurned) > 0n);
  log(`pool buyback: spent ${a.amount} of ${a.detail.allowed} allowed; the stranger paid ${r.paid} (fee ${r.fee})`);
  assert.ok(!offers(await plan(mint), "buyback_amm"));

  // ---- 9. a reward round: claims from a published file, then the expiry --------------------
  v = await fetchVault(mint);
  const holders = [Keypair.generate().publicKey, Keypair.generate().publicKey, Keypair.generate().publicKey];
  const amounts = [1_200_000n, 1_000_000n, 900_000n];
  const total = amounts.reduce((s, x) => s + x, 0n);
  assert.ok(big(v.rewardsAmount) / 2n >= total, `the holder bucket (${v.rewardsAmount}) covers a round of ${total}`);
  const epochId = Number(v.nextEpoch);
  const epochKey = epochPda(vaultPda(mint), epochId);
  const leaves = holders.map((holder, index) => ({ index, holder: holder as any, amount: amounts[index]! }));
  const tree = sdk.buildRewardTree(epochKey as any, leaves);
  const file = { version: 1, programId: PROGRAM_ID.toBase58(), mint: mint.toBase58(), vault: vaultPda(mint).toBase58(), epoch: epochKey.toBase58(), epochId: String(epochId), asset: 0, bucket: v.rewardsAmount.toString(), leaves: leaves.map((l) => ({ index: l.index, holder: l.holder.toBase58(), amount: l.amount.toString() })), merkleRoot: sdk.toHex(tree.root) };
  const text = sdk.canonicalJson(file);
  const WINDOW = 14;
  await mustSend(
    conn,
    "post_rewards_epoch (the rewards key: the one thing a stranger cannot do)",
    [await m.postRewardsEpoch([...tree.root], bn(total), 3, bn(WINDOW), [...sdk.epochFileCommitment(text)], bn(0)).accountsPartial({ rewardsAuthority: rewardsAuthority.publicKey, platform: platformPda(), vault: vaultPda(mint), epoch: epochKey, systemProgram: SystemProgram.programId }).instruction()],
    [rewardsAuthority],
  );
  const onChain = (await sdk.getRewardEpoch(C, mint as any, epochId, { programId: ID }))!;
  assert.equal(Number(onChain.claimStart - onChain.postedAt), CLAIM_DELAY);
  const url = `/epoch-files/${mint.toBase58()}/0/${epochId}.json`;
  const files = sdk.httpEpochFiles(mirror);
  // no source, no claim; a source that does not have the file, no claim
  await waitUntilChainTime(conn, Number(onChain.claimStart) + 1);
  assert.ok(!offers(await plan(mint), "claim"));
  assert.ok(!offers(await plan(mint, { epochFiles: files }), "claim"));
  assert.ok(skips.some((s) => /no epoch file/.test(s)));
  // a lying mirror: one holder's amount raised. Refused before any proof is built.
  served.set(url, text.replace('"amount":"900000"', '"amount":"900001"'));
  assert.ok(!offers(await plan(mint, { epochFiles: files }), "claim"));
  assert.ok(skips.some((s) => /on-chain commitment/.test(s)), `the planner says why: ${skips.join(" | ")}`);
  // the real file, two leaves at a time
  served.set(url, text);
  p = await plan(mint, { epochFiles: files, thresholds: { ...LOW, maxClaims: 2 } });
  a = pick(p, "claim");
  assert.equal(p.filter((x) => x.kind === "claim").length, 1);
  assert.equal(a.instructions.length, 2);
  assert.equal(a.detail.leaves, "0,1");
  assert.equal(a.amount, amounts[0]! + amounts[1]!);
  r = await crank(a);
  assert.equal(await bal(conn, holders[0]!), amounts[0], "the money went to the holder in the leaf");
  assert.equal(await bal(conn, holders[1]!), amounts[1]);
  assert.equal(r.paid, r.fee, "claiming for others costs the sender the fee and pays it nothing");
  a = pick(await plan(mint, { epochFiles: files }), "claim");
  assert.equal(a.detail.leaves, "2", "claimed leaves are not offered again");
  // the third holder never claims: after the window anyone closes the round and the money returns to the bucket
  await waitUntilChainTime(conn, Number(onChain.expiresAt) + 1);
  p = await plan(mint, { epochFiles: files });
  assert.ok(!offers(p, "claim"), "an expired round pays no more claims");
  a = pick(p, "expire_epoch");
  assert.equal(a.amount, amounts[2]);
  const bucket0 = big((await fetchVault(mint)).rewardsAmount);
  r = await crank(a);
  assert.equal(big(eventOf(r.logs, "rewardsepochexpired").data.returnedAmount), amounts[2]);
  assert.equal(big((await fetchVault(mint)).rewardsAmount) - bucket0, amounts[2]);
  assert.equal(await sdk.getRewardEpoch(C, mint as any, epochId, { programId: ID }), null);
  assert.ok(!offers(await plan(mint, { epochFiles: files }), "expire_epoch"));

  // ---- 10. pump.fun takes the coin over: say so on chain, free the reserve ------------------
  assert.ok(big((await fetchVault(mint)).reserveAmount) > 0n);
  assert.ok(!offers(await plan(mint), "check_binding") && !offers(await plan(mint), "release_reserve"));
  await pumpTakeover(mint, { newCreator: Keypair.generate().publicKey });
  p = await plan(mint);
  r = await crank(pick(p, "check_binding"));
  assert.ok(eventOf(r.logs, "vaultdetached"));
  assert.ok(big((await fetchVault(mint)).detachedAt) > 0n);
  p = await plan(mint);
  assert.ok(!offers(p, "check_binding"));
  a = pick(p, "release_reserve");
  assert.equal(a.amount, big((await fetchVault(mint)).reserveAmount));
  r = await crank(a);
  assert.equal(big((await fetchVault(mint)).reserveAmount), 0n);
  assert.ok(!offers(await plan(mint), "release_reserve"));
  await assertSolvent(mint, Q_SOL);
  log(`the stranger ends ${Number(SOL(20) - (await bal(conn, stranger.publicKey))) / 1e9} SOL down over the coin's whole life: transaction fees and the one-off account rents pump.fun's programs charge whoever sends first; nothing came back to it`);
});

test("a hold nobody came back for: any wallet settles it once the collect window has passed", { timeout: 120_000 }, async () => {
  const { mint } = await launch({ bind: "none", trialSecs: MIN_TRIAL_SECS });
  let p = await plan(mint);
  assert.deepEqual(kinds(p), ["activate"]);
  const r = await crank(pick(p, "activate"));
  assert.ok(eventOf(r.logs, "trialstarted"), "the hold starts at binding");
  let v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.running);
  assert.ok(!offers(await plan(mint), "settle_trial"), "the hold is running: nothing to settle");
  await waitUntilChainTime(conn, Number(v.trialEndTs) + 1);
  assert.ok(!offers(await plan(mint), "settle_trial"), "the creator's collect window is open: still nothing");
  await waitUntilChainTime(conn, Number(v.trialEndTs) + TRIAL_COMMIT_WINDOW_SECS + 1);
  // the planner mirrors the production wait (14 days) unless it is told the build's own
  assert.ok(!offers(await plan(mint, { timelocks: {} }), "settle_trial"));
  p = await plan(mint);
  assert.deepEqual(kinds(p), ["settle_trial"]);
  await crank(pick(p, "settle_trial"));
  v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.lapsed);
  assert.equal(v.locked, true);
  assert.deepEqual(kinds(await plan(mint)), []);
});

test("an open claim link is never paid; past its deadline anyone expires it; a stalled holder bucket goes to buy and burn", { timeout: 300_000 }, async () => {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const h1 = heldSharePda(mint, 1);
  const w0 = Keypair.generate().publicKey;
  await airdrop(conn, w0, 1);
  const S = split(1_000, 8_000, 1_000);
  const deadline = (await chainTime(conn)) + MIN_HELD_DEADLINE_SECS + 40;
  await launch({
    mintKp,
    bind: "none",
    before: [await registerHeldShareIx(mint, 1, newClaimKey().publicKey, deadline, launcher.publicKey)],
    rules: { splits: [S, S], team: [{ wallet: w0, bps: 5_000 }, { wallet: h1, bps: 5_000 }], rewardsStallSecs: MIN_REWARDS_STALL_SECS },
  });
  await crank(pick(await plan(mint), "activate"));

  // fees, collected by the stranger, until the holder bucket is above the stall floor (0.05 SOL)
  for (let i = 0; i < 8 && big((await fetchVault(mint)).rewardsAmount) < 50_000_000n; i++) {
    await traderBuyCurve(mint, Q_SOL, SOL(20));
    const held = await tokenBalance(conn, ata(mint, trader.publicKey));
    await mustSend(conn, "the trader sells", [await traderSellCurveIx(mint, Q_SOL, held)], [trader]);
    await crank(pick(await plan(mint), "collect"));
  }
  let v = await fetchVault(mint);
  assert.ok(big(v.rewardsAmount) >= 50_000_000n, `holder bucket ${v.rewardsAmount}`);
  assert.ok(big(v.rewardsDueSince) > 0n, "the stall clock is running");
  assert.ok(big(v.teamOwed[1]) >= LOW.minPayout, "the held slot was credited like any other");

  // the held slot is owed money and is NOT offered; the ordinary slot is
  let p = await plan(mint);
  const pays = p.filter((x) => x.kind === "pay_team_member");
  assert.deepEqual(pays.map((x) => x.detail.index), ["0"], "an open claim link is never paid");
  assert.ok(!offers(p, "expire_held_share"), "the link is still open");
  assert.ok(!offers(p, "release_stalled_rewards") || (await chainTime(conn)) >= Number(v.rewardsDueSince) + MIN_REWARDS_STALL_SECS, "not before the stall period has run");
  const b0 = await bal(conn, w0);
  await crank(pays[0]!);
  assert.equal((await bal(conn, w0)) - b0, big(v.teamOwed[0]));

  // ---- the stall fallback ------------------------------------------------------------------
  await waitUntilChainTime(conn, Number(v.rewardsDueSince) + MIN_REWARDS_STALL_SECS + 1);
  v = await fetchVault(mint);
  let a = pick(await plan(mint), "release_stalled_rewards");
  assert.equal(a.amount, big(v.rewardsAmount));
  let r = await crank(a);
  const sr = eventOf(r.logs, "stalledrewardsreleased");
  assert.equal(big(sr.data.amount), a.amount);
  let after = await fetchVault(mint);
  assert.equal(big(after.rewardsAmount), 0n);
  assert.equal(big(after.buybackAmount) - big(v.buybackAmount), a.amount, "the whole bucket moved to buy and burn");
  assert.ok(!offers(await plan(mint), "release_stalled_rewards"));

  // ---- the claim link's deadline -----------------------------------------------------------
  await waitUntilChainTime(conn, deadline + 1);
  v = await fetchVault(mint);
  p = await plan(mint);
  a = pick(p, "expire_held_share");
  assert.equal(a.detail.slot, "1");
  assert.equal(a.amount, big(v.teamOwed[1]));
  assert.ok(!p.some((x) => x.kind === "pay_team_member" && x.detail.index === "1"));
  r = await crank(a);
  assert.equal(big(eventOf(r.logs, "heldshareexpired").data.moved), a.amount);
  after = await fetchVault(mint);
  assert.equal(after.heldExpired, 0b10);
  assert.equal(big(after.teamOwed[1]), 0n);
  assert.equal(big(after.buybackAmount) - big(v.buybackAmount), a.amount);
  assert.equal(((await fetchHeldShare(mint, 1)) as any).status, 3);
  p = await plan(mint);
  assert.ok(!offers(p, "expire_held_share") && !offers(p, "pay_team_member"));
  await assertSolvent(mint, Q_SOL);
});

test("vested dev tokens go to the creator wallet, sent by anyone, once that wallet has a coin account", { timeout: 120_000 }, async () => {
  const creator = Keypair.generate().publicKey;
  const { mint } = await launch({ devBuy: SOL(0.5), rules: { creatorWallet: creator } });
  const v = await fetchVault(mint);
  assert.equal(v.devBuyDone, true);
  const locked = big(v.devLockedTokens);
  assert.ok(locked > 0n);
  let p = await plan(mint);
  assert.ok(!offers(p, "release_dev_tokens"));
  assert.ok(skips.some((s) => /no coin account/.test(s)), "the planner says what is missing");
  await mustSend(conn, "the creator's coin account", [createAta(cranker.publicKey, mint, creator)], [cranker]);
  p = await plan(mint);
  const a = pick(p, "release_dev_tokens");
  assert.equal(a.amount, locked, "no cliff and no vesting: all of it");
  assert.equal(a.detail.to, creator.toBase58());
  const r = await crank(a);
  assert.equal(await tokenBalance(conn, ata(mint, creator)), locked);
  assert.equal(await tokenBalance(conn, ata(mint, stranger.publicKey)), 0n, "nothing for the sender");
  assert.equal(r.paid, r.fee);
  assert.ok(!offers(await plan(mint), "release_dev_tokens"));
});

test("a USDC coin: thresholds follow the seed, payouts wait for the member's token account, the buyback bounds agree", { timeout: 300_000 }, async () => {
  const w0 = Keypair.generate().publicKey;
  const { mint } = await launch({ quote: Q_USDC, bind: "none", rules: { team: [{ wallet: w0, bps: 10_000 }], buybackMaxSpend: USD(50) } });
  // default thresholds here: for a token quote both are seed / 3000
  const usdc = (o: Partial<sdk.PlanCranksOptions> = {}) => plan(mint, { thresholds: {}, ...o });
  let p = await usdc();
  assert.deepEqual(kinds(p), ["activate"]);
  await crank(pick(p, "activate"));
  const seed = big((await fetchVault(mint)).seed);
  const floor = seed / 3_000n;
  assert.ok(floor > 0n);
  await traderBuyCurve(mint, Q_USDC, USD(1_500));
  p = await usdc();
  let a = pick(p, "collect");
  assert.ok(a.amount! >= floor, `the collect is above seed / 3000 (${a.amount} against ${floor})`);
  let r = await crank(a);
  assert.equal(big(eventOf(r.logs, "feescollected").data.amount), a.amount);
  log(`USDC collect: booked ${a.amount}; the stranger paid ${r.paid} lamports (fee ${r.fee})`);
  let v = await fetchVault(mint);
  const owed = big(v.teamOwed[0]);

  // the buyback, in USDC units
  a = pick(await usdc({ rand: () => 0.5 }), "buyback");
  await checkBuybackBounds(mint, Q_USDC, a, 0.5);
  r = await crank(a);
  assert.ok(big(eventOf(r.logs, "buybackburned").data.tokensBurned) > 0n);

  // the member has no USDC account: a stranger never pays a third party's account rent
  p = await plan(mint, { thresholds: { minPayout: 1n, tokenQuoteDivisor: seed } });
  assert.ok(owed > 0n);
  assert.ok(!offers(p, "pay_team_member"), "not offered while the member has no token account");
  await mustSend(conn, "the member's USDC account", [createAta(cranker.publicKey, Q_USDC.mint, w0, Q_USDC.program)], [cranker]);
  p = await plan(mint, { thresholds: { minPayout: 1n, tokenQuoteDivisor: seed } });
  a = pick(p, "pay_team_member");
  assert.equal(a.amount, owed);
  r = await crank(a);
  assert.equal(await tokenBalance(conn, ata(Q_USDC.mint, w0, Q_USDC.program)), owed);
  assert.equal(r.paid, r.fee, "paid for in SOL fees only");
  assert.ok(!offers(await plan(mint, { thresholds: { minPayout: 1n, tokenQuoteDivisor: seed } }), "pay_team_member"));
  await assertSolvent(mint, Q_USDC);
});
