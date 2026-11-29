// F1 on SOL coins: the graduation latch when pump.fun's fee route is gone or
// stuck (V2 spec 4.2, 4.5). pump.fun's takeover instruction is run with the
// local key that replaces pump.fun's admin on the test bed. Local validator only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { WSOL, airdrop, bal, chainTime, expectFail, inboxPda, mustSend, sleep, waitUntilChainTime } from "./helpers";
import {
  Q_SOL, SOL, accounted, ammBuybackIx, assertSolvent, big, buybackIx, checkBindingIx, collectAmmIx, collectIx, completeCurve, conn, cranker, createAta, curveOf, curvePlan, eventOf, fetchVault, latchIx,
  launch, migrate, noteIx, payTeamIx, poolPlan, poolState, pumpTakeover, releaseReserveIx, setupPlatform, split, syncIx, traderBuyCurve, vaultHeld, defaultTeamWallet, getPumpAmmProgram, ammGlobalConfig,
} from "./v2-helpers";

before(setupPlatform);
const BONDING = split(5000, 2000, 1000, 2000);
const GRADUATED = split(2000, 2000, 6000, 0);
const rulesWithReserve = async () => ({ splits: [BONDING, GRADUATED] as any, reserveDeadlineTs: (await chainTime(conn)) + 5000 });
const ms = [{ threshold: SOL(600), reserveReleaseBps: 5000 }];

test("takeover before completion: pump.fun gives the coin another creator; the vault detaches, keeps paying out and releases its reserve", async () => {
  const { mint } = await launch({ rules: await rulesWithReserve(), milestones: ms });
  const inbox = inboxPda(mint);
  await traderBuyCurve(mint, Q_SOL, SOL(4));
  const c0 = await mustSend(conn, "collect while attached", [await collectIx(mint, Q_SOL)], [cranker]);
  assert.equal(eventOf(c0.logs, "feescollected").data.pumpCalled, true);
  let v = await fetchVault(mint);
  assert.equal(big(v.detachedAt), 0n);
  assert.ok(big(v.reserveAmount) > 0n && big(v.buybackAmount) > 0n);
  await mustSend(conn, "check_binding on an attached coin changes nothing", [await checkBindingIx(mint)], [cranker]);
  assert.equal(big((await fetchVault(mint)).detachedAt), 0n);
  await expectFail(conn, "release_reserve on an attached vault before the deadline", [await releaseReserveIx(mint)], [cranker], /ReserveNotReleasable/);

  await traderBuyCurve(mint, Q_SOL, SOL(2)); // fees pump.fun will pay out at the takeover
  const usurper = Keypair.generate();
  const i0 = await bal(conn, inbox);
  await pumpTakeover(mint, { newCreator: usurper.publicKey });
  assert.equal((await curveOf(mint)).creator.toBase58(), usurper.publicKey.toBase58(), "pump.fun now pays this coin's creator fees to someone else");
  console.log(`      pump.fun paid ${(await bal(conn, inbox)) - i0} lamports to the inbox at the takeover`);

  const cb = await mustSend(conn, "check_binding (permissionless)", [await checkBindingIx(mint)], [cranker]);
  const det = eventOf(cb.logs, "vaultdetached");
  assert.ok(det, "VaultDetached event");
  assert.equal(det.data.creatorNow.toBase58(), usurper.publicKey.toBase58());
  v = await fetchVault(mint);
  assert.ok(big(v.detachedAt) > 0n);
  // collect makes no pump.fun call any more and still books what is on the inbox
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const before = await fetchVault(mint);
  const unbooked = (await vaultHeld(mint, Q_SOL)) - accounted(before);
  const c1 = await mustSend(conn, "collect on a detached coin", [await collectIx(mint, Q_SOL)], [cranker]);
  const e1 = eventOf(c1.logs, "feescollected");
  assert.equal(e1.data.pumpCalled, false);
  assert.ok(!c1.logs!.some((l) => /Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke/.test(l)), "no pump.fun instruction was invoked");
  assert.ok(big(e1.data.amount) <= unbooked && unbooked - big(e1.data.amount) < 12n, "only what was already on the inbox is booked");
  assert.equal(big(e1.data.toReserve), 0n, "a detached vault books its reserve share straight into the buyback bucket");
  // the reserve is released at once, without milestones or deadline
  const vb = await fetchVault(mint);
  const rr = await mustSend(conn, "release_reserve on a detached vault", [await releaseReserveIx(mint)], [cranker]);
  assert.equal(eventOf(rr.logs, "reservereleased").data.reason, 255);
  v = await fetchVault(mint);
  assert.equal(big(v.reserveAmount), 0n);
  assert.equal(big(v.buybackAmount) - big(vb.buybackAmount), big(vb.reserveAmount));
  // every payout still works: buyback of the existing bucket, team, sync of a stray transfer
  const plan = await curvePlan(mint, Q_SOL);
  const bb = await mustSend(conn, "buyback_and_burn on a detached vault", [await buybackIx(mint, Q_SOL, plan.allowed, plan.floor(plan.allowed))], [cranker], 800_000);
  assert.ok(big(eventOf(bb.logs, "buybackburned").data.tokensBurned) > 0n);
  await airdrop(conn, defaultTeamWallet.publicKey, 1);
  await mustSend(conn, "pay_team_member on a detached vault", [await payTeamIx(mint, Q_SOL, 0, defaultTeamWallet.publicKey)], [cranker]);
  await mustSend(conn, "sync on a detached vault", [await syncIx(mint, Q_SOL)], [cranker]);
  await assertSolvent(mint, Q_SOL);
});

test("takeover after completion (conversion to a pump.fun holder rewards coin): latch_graduation works at once without any pump.fun call; the bucket is spent on the pool", async () => {
  const { mint } = await launch({ rules: { splits: [BONDING, GRADUATED] as any, reserveDeadlineTs: (await chainTime(conn)) + 5000 }, milestones: ms });
  const inbox = inboxPda(mint);
  await traderBuyCurve(mint, Q_SOL, SOL(10));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  await completeCurve(mint, Q_SOL, SOL(30));
  // pump.fun's sweep and collect work on a complete, unmigrated curve; here pump.fun takes the coin over first
  await pumpTakeover(mint, { isHolderReward: true });
  assert.equal((await curveOf(mint)).isHolderReward, true);
  const vb = await fetchVault(mint);
  assert.equal(vb.graduated, false);
  await expectFail(conn, "sync before the latch", [await syncIx(mint, Q_SOL)], [cranker], /GraduationNotLatched/);
  const unbooked = (await vaultHeld(mint, Q_SOL)) - accounted(vb);
  const l = await mustSend(conn, "latch_graduation (detached: no waiting period, no pump.fun call)", [await latchIx(mint, Q_SOL)], [cranker]);
  const g = eventOf(l.logs, "graduated");
  assert.equal(g.data.via, 1, "via the fallback");
  assert.ok(eventOf(l.logs, "vaultdetached"));
  const fe = eventOf(l.logs, "feescollected");
  assert.equal(fe.data.phase, 0, "what was on the inbox is booked under the bonding split");
  assert.ok(unbooked - big(fe.data.amount) < 12n);
  let v = await fetchVault(mint);
  assert.equal(v.graduated, true);
  assert.ok(big(v.detachedAt) > 0n);
  // collect still succeeds without touching pump.fun
  const c = await mustSend(conn, "collect after the takeover", [await collectIx(mint, Q_SOL)], [cranker]);
  assert.equal(eventOf(c.logs, "feescollected").data.pumpCalled, false);

  await migrate(mint, Q_SOL);
  const ps = await poolState(mint, Q_SOL);
  assert.notEqual(ps.p.coinCreator.toBase58(), inbox.toBase58(), "the pool does not pay the inbox either");
  const ca = await mustSend(conn, "collect_amm on a detached coin: no PumpSwap or pump.fun call", [await collectAmmIx(mint, Q_SOL)], [cranker]);
  assert.equal(eventOf(ca.logs, "feescollected").data.pumpCalled, false);
  assert.ok(!ca.logs!.some((x) => /Program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA invoke/.test(x)));
  // the existing buyback bucket is spent on the pool
  const amm = getPumpAmmProgram(conn);
  const gc: any = amm.coder.accounts.decode("globalConfig", (await conn.getAccountInfo(ammGlobalConfig()))!.data);
  const recipient = gc.buybackFeeRecipients.find((k: any) => !k.equals(PublicKey.default));
  await mustSend(conn, "fee recipient's wrapped-SOL account", [createAta(cranker.publicKey, WSOL, recipient, TOKEN_PROGRAM_ID)], [cranker]);
  const pp = await poolPlan(mint, Q_SOL);
  assert.ok(pp.allowed > 0n);
  const supply0 = BigInt((await conn.getTokenSupply(mint)).value.amount);
  const ab = await mustSend(conn, "buyback_and_burn_amm on a detached vault", [await ammBuybackIx(mint, Q_SOL, pp.allowed, pp.floor(pp.allowed))], [cranker], 800_000);
  assert.ok(big(eventOf(ab.logs, "buybackburned").data.tokensBurned) > 0n);
  assert.ok(BigInt((await conn.getTokenSupply(mint)).value.amount) < supply0);
  await mustSend(conn, "release_reserve", [await releaseReserveIx(mint)], [cranker]);
  await assertSolvent(mint, Q_SOL);
});

test("fallback on an attached coin: note_completion, the waiting period, then latch_graduation; curve fees collected afterwards fall under the graduated split (documented imprecision)", async () => {
  const { mint } = await launch({ rules: { splits: [split(5000, 3000, 2000), split(1000, 1000, 8000)] as any } });
  await traderBuyCurve(mint, Q_SOL, SOL(5));
  await completeCurve(mint, Q_SOL, SOL(30));
  await expectFail(conn, "latch on an attached coin without note_completion", [await latchIx(mint, Q_SOL)], [cranker], /CompletionNotNoted/);
  const n = await mustSend(conn, "note_completion", [await noteIx(mint)], [cranker]);
  const at = Number(eventOf(n.logs, "completionnoted").data.at);
  await expectFail(conn, "latch before the waiting period is over", [await latchIx(mint, Q_SOL)], [cranker], /LatchTooEarly/);
  await waitUntilChainTime(conn, at + 5); // LATCH_FALLBACK_SECS = 4 in the test build (1 hour in production)
  const l = await mustSend(conn, "latch_graduation after the wait", [await latchIx(mint, Q_SOL)], [cranker]);
  assert.equal(eventOf(l.logs, "graduated").data.via, 1);
  assert.equal(eventOf(l.logs, "vaultdetached"), undefined, "an attached coin is not marked detached");
  const v = await fetchVault(mint);
  assert.equal(v.graduated, true);
  assert.equal(big(v.detachedAt), 0n);
  // imprecision 2 of spec 4.3: the fees still on the curve are now booked under the graduated split
  const c = await mustSend(conn, "collect after a fallback latch", [await collectIx(mint, Q_SOL)], [cranker]);
  const e = eventOf(c.logs, "feescollected");
  assert.equal(e.data.pumpCalled, true);
  assert.equal(e.data.phase, 1);
  assert.ok(big(e.data.amount) > 0n);
  assert.equal(eventOf(c.logs, "graduated"), undefined, "the latch is set once");
  await assertSolvent(mint, Q_SOL);
  void sleep;
});
