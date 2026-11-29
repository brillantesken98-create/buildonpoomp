// Binding and closing (V2 spec 5.2): regression tests for the review findings.
//  - a vault that shows locked rules but can never bind must not let its
//    launcher take the coin's creator fees, nor be made again with other rules;
//  - a vault that nobody bound before pump.fun migrated the coin must still bind;
//  - dev_buy checks its seed range even when the vault was bound earlier.
// SOL coins. Local validator only (helpers.localConnection refuses anything else).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";
import { INBOX_RESERVE, WSOL, bal, bondingCurveOf, chainTime, expectFail, inboxPda, milestonesPda, mustSend, vaultPda } from "./helpers";
import {
  Q_SOL, SOL, activateIx, big, collectIx, completeCurve, conn, cranker, createV2Ix, curveOf, devBuyIx, eventOf, fetchVault, initVaultIx, launch, launcher, m, migrate, setupPlatform, split, trader,
  traderBuyCurve,
} from "./v2-helpers";

before(setupPlatform);

const closeIx = (mint: PublicKey, withMs: boolean) =>
  m
    .closeUnboundVault()
    .accountsPartial({
      authority: launcher.publicKey, vault: vaultPda(mint), inbox: inboxPda(mint), mint, bondingCurve: bondingCurveOf(mint), quoteMint: Q_SOL.mint, quoteBondingCurve: null,
      milestones: withMs ? milestonesPda(mint) : null, inboxQuoteAccount: null, authorityQuoteAccount: null, quoteTokenProgram: null, systemProgram: SystemProgram.programId,
    })
    .instruction();
const lamportsOf = async (k: PublicKey) => BigInt((await conn.getAccountInfo(k, "confirmed"))?.lamports ?? 0);

test("a locked vault made unbindable on purpose: closing it returns the launcher's own money only (creator fees stay on the inbox), and no vault can be made again for the live coin", async () => {
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const inbox = inboxPda(mint);
  const DEPOSIT = SOL(0.5);
  // locked rules, 0% creator share; the first milestone sits 1 lamport under 2 x seed, so the vault can never bind
  const lockedRules = {
    rules: { splits: [split(5000, 3000, 0, 2000), split(5000, 3000, 0, 2000)] as any, reserveDeadlineTs: (await chainTime(conn)) + 3000, lock: true },
    devBuy: DEPOSIT,
    milestones: [{ threshold: SOL(60) - 1n, reserveReleaseBps: 5000 }],
  };
  await mustSend(conn, "init_vault (locked, 0% creator share)", [await initVaultIx(mint, lockedRules)], [launcher, kp]);
  await mustSend(conn, "create_v2", [await createV2Ix(mint, launcher.publicKey)], [launcher, kp], 800_000);
  let v = await fetchVault(mint);
  assert.equal(v.locked, true);
  assert.equal(v.active, false);
  await traderBuyCurve(mint, Q_SOL, SOL(20));
  const seed = (await curveOf(mint)).seed;
  await expectFail(conn, "activate", [await activateIx(mint, Q_SOL, seed, seed)], [cranker], /MilestoneBelowFloor/);
  await expectFail(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker], /MilestoneBelowFloor/);
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + DEPOSIT);

  // pump.fun's own permissionless sweep + collect pay the coin's creator (the inbox) directly
  const sweep = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint, creator: inbox, quoteMint: WSOL } as any);
  const coll = await new OnlinePumpSdk(conn).collectCoinCreatorFeeInstructions(inbox, cranker.publicKey);
  await mustSend(conn, "pump.fun sweep + collect creator fee (a stranger)", [sweep, ...coll], [cranker]);
  const fees = (await bal(conn, inbox)) - INBOX_RESERVE - DEPOSIT;
  assert.ok(fees > 0n, "creator fees reached the inbox");

  // ADVERSARIAL (review finding, reproduced before the fix): close the vault and take everything on the inbox
  const rents = (await lamportsOf(vaultPda(mint))) + (await lamportsOf(milestonesPda(mint)));
  const l0 = await bal(conn, launcher.publicKey);
  const cl = await mustSend(conn, "close_unbound_vault", [await closeIx(mint, true)], [launcher]);
  const got = (await bal(conn, launcher.publicKey)) - l0;
  const ev = eventOf(cl.logs, "vaultclosed");
  assert.equal(big(ev.data.refundedLamports), DEPOSIT, "exactly the dev-buy deposit is refunded");
  assert.equal(big(ev.data.leftLamports), INBOX_RESERVE + fees, "the fees and the rent reserve stay on the inbox");
  assert.equal(await bal(conn, inbox), INBOX_RESERVE + fees);
  assert.ok(got <= DEPOSIT + rents, `the launcher received ${got}: the deposit and the rents of the two closed accounts, not a lamport of the ${fees} lamports of fees`);
  assert.ok(got > DEPOSIT + rents - 100_000n, "minus the network fee only");
  console.log(`      creator fees pump.fun paid to the inbox: ${fees} lamports; launcher got back ${got} (deposit ${DEPOSIT} + account rents ${rents} - network fee)`);

  // ADVERSARIAL: make the vault again for the live coin with a 100% creator split
  const swapped = { rules: { splits: [split(0, 0, 10_000), split(0, 0, 10_000)] as any } };
  await expectFail(conn, "init_vault again for a coin pump.fun has already created", [await initVaultIx(mint, swapped)], [launcher, kp], /CoinAlreadyCreated/);
  assert.equal(await conn.getAccountInfo(vaultPda(mint)), null, "the coin has no vault any more, and never will");
  // later fees pump.fun pays the inbox stay there too: nothing can move them
  await traderBuyCurve(mint, Q_SOL, SOL(5));
  const sweep2 = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint, creator: inbox, quoteMint: WSOL } as any);
  await mustSend(conn, "pump.fun sweep + collect again", [sweep2, ...(await new OnlinePumpSdk(conn).collectCoinCreatorFeeInstructions(inbox, cranker.publicKey))], [cranker]);
  assert.ok((await bal(conn, inbox)) > INBOX_RESERVE + fees);

  // a coin that never had a vault cannot get one afterwards either
  const other = Keypair.generate();
  await mustSend(conn, "a coin created with the inbox as creator but no vault", [await createV2Ix(other.publicKey, trader.publicKey)], [trader, other], 800_000);
  await expectFail(conn, "init_vault after create_v2", [await initVaultIx(other.publicKey, {})], [launcher, other], /CoinAlreadyCreated/);
});

test("before pump.fun has created the coin a vault can be closed in full and made again", async () => {
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const inbox = inboxPda(mint);
  await mustSend(conn, "init_vault with a deposit", [await initVaultIx(mint, { devBuy: SOL(0.2) })], [launcher, kp]);
  await mustSend(conn, "someone sends SOL to the inbox", [SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: inbox, lamports: Number(SOL(0.1)) })], [trader]);
  const cl = await mustSend(conn, "close_unbound_vault (no coin yet)", [await closeIx(mint, false)], [launcher]);
  const ev = eventOf(cl.logs, "vaultclosed");
  assert.equal(big(ev.data.refundedLamports), INBOX_RESERVE + SOL(0.3), "no coin, no fees: everything on the inbox goes back");
  assert.equal(big(ev.data.leftLamports), 0n);
  assert.equal(await bal(conn, inbox), 0n);
  await mustSend(conn, "init_vault again (the coin still does not exist)", [await initVaultIx(mint, { rules: { lock: true } })], [launcher, kp]);
  await mustSend(conn, "create_v2", [await createV2Ix(mint, launcher.publicKey)], [launcher, kp], 800_000);
  await mustSend(conn, "activate", [await activateIx(mint, Q_SOL, SOL(30), SOL(30))], [cranker]);
  assert.equal((await fetchVault(mint)).active, true);
  await expectFail(conn, "close an active vault", [await closeIx(mint, false)], [launcher], /VaultAlreadyActive/);
});

test("a vault nobody bound before migrate_v2 still binds: the first collect after migration binds, latches and books the curve's creator fees; activate works too", async () => {
  const BONDING = split(5000, 3000, 2000);
  const GRADUATED = split(1000, 1000, 8000);
  // launched the version 1 way: init_vault + create_v2, no activate, no dev buy
  const a = await launch({ bind: "none", rules: { splits: [BONDING, GRADUATED] as any, lock: true } });
  const b = await launch({ bind: "none", rules: { lock: true } });
  for (const x of [a, b]) {
    await traderBuyCurve(x.mint, Q_SOL, SOL(5));
    await completeCurve(x.mint, Q_SOL, SOL(30));
    assert.equal((await fetchVault(x.mint)).active, false);
    await migrate(x.mint, Q_SOL); // permissionless: a stranger sends it before any collect
    const c = await curveOf(x.mint);
    assert.equal(c.complete, true);
    assert.equal(c.virtualToken, 0n, "pump.fun's migration zeroes the curve's reserves");
    assert.equal(c.virtualQuote, 0n);
    assert.equal(c.seed, SOL(30), "the seed survives migration");
  }

  // (a) lazy binding in collect
  await expectFail(conn, "close_unbound_vault on the migrated, bindable coin", [await closeIx(a.mint, false)], [launcher], /VaultBindable/);
  const r = await mustSend(conn, "collect after migration (binds, latches, books)", [await collectIx(a.mint, Q_SOL)], [cranker], 800_000);
  const act = eventOf(r.logs, "vaultactivated");
  assert.ok(act, "VaultActivated");
  assert.equal(big(act.data.seed), SOL(30));
  assert.equal(big(act.data.gradCap), 0n, "the graduation reading cannot be computed after migration and is stored as 0");
  const fc = eventOf(r.logs, "feescollected");
  assert.equal(fc.data.pumpCalled, true);
  assert.equal(fc.data.phase, 0, "curve fees are booked under the bonding split");
  assert.ok(big(fc.data.amount) > 0n, "the curve's creator fees were not stranded");
  const g = eventOf(r.logs, "graduated");
  assert.ok(g, "the same collect sets the graduation latch");
  assert.equal(big(g.data.bookedUnderBondingSplit), big(fc.data.amount));
  const v = await fetchVault(a.mint);
  assert.equal(v.active, true);
  assert.equal(v.graduated, true);
  assert.equal(big(v.seed), SOL(30));
  // the program splits the fresh amount (booked + the few units of rounding dust it leaves unbooked)
  const fresh = big(fc.data.amount) + big(fc.data.dust);
  const rest = fresh - (fresh * BigInt(v.platformFeeBps)) / 10_000n;
  assert.equal(big(v.buybackAmount), (rest * 5000n) / 10_000n);
  assert.equal(big(v.teamOwed[0]), (rest * 2000n) / 10_000n, "the bonding split's 20%, not the graduated split's 80%");
  console.log(`      bound after migration: ${fc.data.amount} lamports of curve creator fees booked under the bonding split`);
  await expectFail(conn, "close_unbound_vault once bound", [await closeIx(a.mint, false)], [launcher], /VaultAlreadyActive/);

  // (b) activate
  await expectFail(conn, "activate with a seed range that excludes the seed", [await activateIx(b.mint, Q_SOL, SOL(31), SOL(32))], [cranker], /SeedOutOfRange/);
  await mustSend(conn, "activate after migration", [await activateIx(b.mint, Q_SOL, SOL(30), SOL(30))], [cranker]);
  const vb = await fetchVault(b.mint);
  assert.equal(vb.active, true);
  assert.equal(big(vb.gradCap), 0n);
  const rb = await mustSend(conn, "collect", [await collectIx(b.mint, Q_SOL)], [cranker], 800_000);
  assert.ok(eventOf(rb.logs, "graduated"));
  assert.ok(big(eventOf(rb.logs, "feescollected").data.amount) > 0n);
});

test("dev_buy checks its seed range against the stored seed when the vault was bound earlier by activate", async () => {
  const { mint, seed } = await launch({ devBuy: SOL(0.1), bind: "activate" });
  assert.equal((await fetchVault(mint)).active, true);
  await expectFail(conn, "dev_buy with a range that excludes the bound seed", [await devBuyIx(mint, Q_SOL, 1n, 0n, seed + 1n, seed + 2n)], [launcher], /SeedOutOfRange/);
  const d = await mustSend(conn, "dev_buy inside the range", [await devBuyIx(mint, Q_SOL, 1n, 0n, seed, seed)], [launcher], 800_000);
  assert.ok(eventOf(d.logs, "devbuyexecuted"));
});
