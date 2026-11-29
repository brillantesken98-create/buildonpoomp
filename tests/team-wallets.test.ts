// WP11, growth plan 4.5 and section 11: the team wallet rules of version 3,
// and the proof that a version 2 vault keeps working (R-COEX).
//
// Two halves:
//   1. Every address of OURS that is keyed by this coin is refused as a team
//      wallet, at init_vault and at update_rules, whether or not somebody has
//      pre-funded it (review S2: lamports never decide what exists).
//   2. Every OTHER program-owned wallet is still paid, exactly as in version 2
//      (review S11). `pay_team_member` refuses one thing only: a real, open
//      HeldShare of that same coin and that same slot.
//
// Local validator only: helpers.localConnection refuses anything else.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import {
  MIN_HELD_DEADLINE_SECS, PROGRAM_ID, airdrop, bal, chainTime, devLockPda, expectFail, heldSharePda, inboxPda,
  milestonesPda, mustSend, vaultPda,
} from "./helpers";
import {
  Q_SOL, SOL, assertSolvent, big, collectIx, conn, cranker, eventOf, fetchVault, initVaultIx, launch, launcher,
  payTeamIx, setupPlatform, split, traderBuyCurve, updateRulesIx,
} from "./v2-helpers";
import { newClaimKey, registerHeldShareIx } from "./v3-helpers";

before(setupPlatform);

const S = split(4_000, 3_000, 3_000);
const SPLITS = [S, S] as [typeof S, typeof S];
const team = (rows: { wallet: PublicKey; bps: number }[]) => ({ splits: SPLITS, team: rows });

/**
 * A HeldShare of ANOTHER coin: program-owned, holds a real HeldShare, and its
 * `mint` is not the coin under test. Registering needs no vault and no launch,
 * so this is the cheapest program-owned account of ours that exists.
 */
async function foreignHeldShare(): Promise<{ address: PublicKey; mint: PublicKey }> {
  const ghost = Keypair.generate();
  const deadline = (await chainTime(conn)) + MIN_HELD_DEADLINE_SECS + 600;
  await mustSend(
    conn,
    "register_held_share for a coin that never launches",
    [await registerHeldShareIx(ghost.publicKey, 0, newClaimKey().publicKey, deadline, launcher.publicKey)],
    [launcher, ghost],
  );
  return { address: heldSharePda(ghost.publicKey, 0), mint: ghost.publicKey };
}

test("init_vault refuses every address of ours that is keyed by this coin, pre-funded or not", async () => {
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const other = Keypair.generate().publicKey;
  const bad = (label: string, rows: { wallet: PublicKey; bps: number }[], pattern: RegExp) =>
    initVaultIx(mint, { rules: team(rows) }).then((ix) => expectFail(conn, label, [ix], [launcher, kp], pattern));

  // The milestones and dev lock addresses of this coin.
  await bad("the coin's milestones address", [{ wallet: milestonesPda(mint), bps: 10_000 }], /InvalidTeamWallet/);
  await bad("the coin's dev lock address", [{ wallet: devLockPda(mint), bps: 10_000 }], /InvalidTeamWallet/);
  // A HeldShare address of this coin at the WRONG index: slot 0 may only ever
  // hold H[0], so H[1] in slot 0 (and H[0] in slot 1) are refused outright,
  // before any question of registration.
  await bad(
    "another slot's held share address in slot 0",
    [{ wallet: heldSharePda(mint, 1), bps: 5_000 }, { wallet: other, bps: 5_000 }],
    /InvalidTeamWallet/,
  );
  await bad(
    "slot 0's held share address in slot 1",
    [{ wallet: other, bps: 5_000 }, { wallet: heldSharePda(mint, 0), bps: 5_000 }],
    /InvalidTeamWallet/,
  );
  await bad(
    "a held share address of a slot past the end of the team",
    [{ wallet: heldSharePda(mint, 7), bps: 10_000 }],
    /InvalidTeamWallet/,
  );

  // Lamports play no part (review S2): pre-funding the addresses changes nothing.
  await mustSend(
    conn,
    "pre-fund the milestones, dev lock and held share addresses",
    [milestonesPda(mint), devLockPda(mint), heldSharePda(mint, 1)].map((toPubkey) =>
      SystemProgram.transfer({ fromPubkey: launcher.publicKey, toPubkey, lamports: Number(SOL(0.01)) }),
    ),
    [launcher],
  );
  await bad("the pre-funded milestones address", [{ wallet: milestonesPda(mint), bps: 10_000 }], /InvalidTeamWallet/);
  await bad("the pre-funded dev lock address", [{ wallet: devLockPda(mint), bps: 10_000 }], /InvalidTeamWallet/);
  await bad(
    "the pre-funded held share address of another slot",
    [{ wallet: heldSharePda(mint, 1), bps: 5_000 }, { wallet: other, bps: 5_000 }],
    /InvalidTeamWallet/,
  );

  // The version 2 rules are unchanged: the coin's own inbox, vault and mint,
  // an executable account, and the same wallet twice.
  await bad("the coin's inbox", [{ wallet: inboxPda(mint), bps: 10_000 }], /InvalidTeam/);
  await bad("the coin's vault", [{ wallet: vaultPda(mint), bps: 10_000 }], /InvalidTeam/);
  await bad("the coin's mint", [{ wallet: mint, bps: 10_000 }], /InvalidTeam/);
  await bad("an executable account", [{ wallet: SystemProgram.programId, bps: 10_000 }], /InvalidTeam/);
  await bad("the same wallet twice", [{ wallet: other, bps: 5_000 }, { wallet: other, bps: 5_000 }], /InvalidTeam/);
});

test("update_rules refuses the same addresses on a vault that already runs", async () => {
  const { mint } = await launch({ rules: team([{ wallet: Keypair.generate().publicKey, bps: 10_000 }]) });
  const other = Keypair.generate().publicKey;
  const bad = (label: string, rows: { wallet: PublicKey; bps: number }[], pattern: RegExp) =>
    updateRulesIx(mint, launcher.publicKey, team(rows)).then((ix: TransactionInstruction) => expectFail(conn, label, [ix], [launcher], pattern));

  await bad("the coin's milestones address", [{ wallet: milestonesPda(mint), bps: 10_000 }], /InvalidTeamWallet/);
  await bad("the coin's dev lock address", [{ wallet: devLockPda(mint), bps: 10_000 }], /InvalidTeamWallet/);
  // A held slot cannot be introduced by update_rules at all, at any index
  // (HeldSlotFixed), and another slot's held address is refused outright.
  await bad("slot 0's held share address", [{ wallet: heldSharePda(mint, 0), bps: 10_000 }], /HeldSlotFixed/);
  await bad(
    "another slot's held share address",
    [{ wallet: other, bps: 5_000 }, { wallet: heldSharePda(mint, 0), bps: 5_000 }],
    /InvalidTeamWallet/,
  );
  // Pre-funding, again, changes nothing.
  await mustSend(
    conn,
    "pre-fund this coin's dev lock address",
    [SystemProgram.transfer({ fromPubkey: launcher.publicKey, toPubkey: devLockPda(mint), lamports: Number(SOL(0.01)) })],
    [launcher],
  );
  await bad("the pre-funded dev lock address", [{ wallet: devLockPda(mint), bps: 10_000 }], /InvalidTeamWallet/);
  // An ordinary wallet still goes through, so the refusals above are the rule
  // and not a broken instruction.
  await mustSend(conn, "update_rules with an ordinary wallet", [await updateRulesIx(mint, launcher.publicKey, team([{ wallet: other, bps: 10_000 }]))], [launcher]);
  assert.equal((await fetchVault(mint)).team[0].wallet.toBase58(), other.toBase58());
});

test("R-COEX: a version 2 style vault pays a program-owned team wallet", async () => {
  // Every version 3 argument is left at 0, so this is the launch version 2
  // sent, and the vault's own version 3 bytes say every feature is off.
  const ours = await foreignHeldShare();
  const { mint } = await launch({ rules: team([{ wallet: ours.address, bps: 6_000 }, { wallet: Keypair.generate().publicKey, bps: 4_000 }]) });
  const v0 = await fetchVault(mint);
  assert.equal(v0.rewardsStallSecs, 0);
  assert.equal(big(v0.rewardsDueSince), 0n);
  assert.equal(v0.sniperWindowSlots, 0);
  assert.equal(v0.devVestStart, 0);
  assert.equal(v0.trialSecs, 0);
  assert.equal(v0.trialState, 0);
  assert.equal(big(v0.trialEndTs), 0n);
  assert.equal(big(v0.trialEscrowAmount), 0n);
  assert.equal(v0.heldExpired, 0);
  assert.equal(v0.team[0].wallet.toBase58(), ours.address.toBase58(), "a program-owned wallet is accepted as in version 2");

  // The wallet really is one of ours, and really is a HeldShare.
  const info = (await conn.getAccountInfo(ours.address, "confirmed"))!;
  assert.equal(info.owner.toBase58(), PROGRAM_ID.toBase58(), "the team wallet is owned by bop_vault");
  assert.ok(!info.executable);

  await traderBuyCurve(mint, Q_SOL, SOL(2));
  const c = await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  assert.ok(big(eventOf(c.logs, "feescollected").data.toCreator) > 0n);
  const v = await fetchVault(mint);
  const owed = big(v.teamOwed[0]);
  assert.ok(owed > 0n, "the program-owned slot was credited");

  // And it is paid. `pay_team_member` refuses one thing only: a real, open
  // HeldShare of THIS coin and THIS slot. This one belongs to another coin.
  const before = await bal(conn, ours.address);
  await mustSend(conn, "pay_team_member to a program-owned wallet", [await payTeamIx(mint, Q_SOL, 0, ours.address)], [cranker]);
  assert.equal((await bal(conn, ours.address)) - before, owed, "the program-owned wallet was paid in full");
  assert.equal(big((await fetchVault(mint)).teamOwed[0]), 0n);
  await assertSolvent(mint, Q_SOL);

  // The ordinary slot is unaffected by its neighbour.
  const w1 = v.team[1].wallet as PublicKey;
  await airdrop(conn, w1, 1);
  await mustSend(conn, "pay_team_member to the ordinary slot", [await payTeamIx(mint, Q_SOL, 1, w1)], [cranker]);
  assert.equal(big((await fetchVault(mint)).teamOwed[1]), 0n);
  await assertSolvent(mint, Q_SOL);
});
