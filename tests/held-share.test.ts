// WP11, F7 (growth plan 4.5, design-f7-f9.md F7.6): a team share held in the
// vault until a one-off claim key points it at a wallet.
//
// The design file still calls this "identity"; the plan renamed every piece
// (`HeldShare`, seed ["held", mint, slot], `register/claim/expire/close_held_share`)
// and cut the attested path and the "fallback to holders" destination, so the
// cases below are F7.6's, translated, with the extra cases section 11 adds:
// a held slot cannot be swapped while the link is open or after it expires,
// the team cannot shrink below it, a share of another coin or of a slot the
// team does not name is refused, a claim to an account of ours is refused, a
// pre-funded address is never mistaken for a registered one, and a pre-funded
// vault address does not fool register or close.
//
// Test build: MIN_HELD_DEADLINE_SECS = 20 s.
// Local validator only: helpers.localConnection refuses anything else.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import {
  HELD_STATUS, MIN_HELD_DEADLINE_SECS, PUMP_PROGRAM_ID, airdrop, bal, chainTime, devLockPda, expectFail,
  heldSharePda, inboxPda, milestonesPda, mustSend, tokenBalance, vaultPda, waitUntilChainTime,
} from "./helpers";
import {
  Q_SOL, Q_USDC, SOL, USD, assertSolvent, ata, big, collectIx, conn, cranker, eventOf, fetchVault, initVaultIx,
  launch, launcher, m, payTeamIx, setupPlatform, split, traderBuyCurve, updateRulesIx,
} from "./v2-helpers";
import {
  claimHeldShareIx, closeHeldShareIx, expireHeldShareIx, fetchHeldShare, newClaimKey, registerHeldShareIx,
} from "./v3-helpers";

before(setupPlatform);

const S = split(4_000, 3_000, 3_000);
const SPLITS = [S, S] as [typeof S, typeof S];
const rows = (team: { wallet: PublicKey; bps: number }[]) => ({ splits: SPLITS, team });
/** expire_held_share with an explicitly chosen held_share account. */
const expireWith = (mint: PublicKey, slot: number, heldShare: PublicKey) =>
  m.expireHeldShare(slot).accountsPartial({ vault: vaultPda(mint), heldShare }).instruction();
/** claim_held_share with an explicitly chosen held_share account. */
const claimWith = (mint: PublicKey, slot: number, heldShare: PublicKey, claimKey: PublicKey, newWallet: PublicKey) =>
  m.claimHeldShare(slot).accountsPartial({ claimKey, vault: vaultPda(mint), heldShare, newWallet }).instruction();

test("F7: the slot is credited, cannot be paid or moved while the link is open, and pays the wallet the link chooses", async () => {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const h1 = heldSharePda(mint, 1);
  const key1 = newClaimKey();
  const far = (await chainTime(conn)) + 3_000;
  const w0 = Keypair.generate().publicKey;
  await airdrop(conn, w0, 1);
  const launched = await launch({
    mintKp,
    before: [await registerHeldShareIx(mint, 1, key1.publicKey, far, launcher.publicKey)],
    rules: rows([{ wallet: w0, bps: 4_000 }, { wallet: h1, bps: 6_000 }]),
  });
  assert.equal(launched.mint.toBase58(), mint.toBase58());
  const hs = await fetchHeldShare(mint, 1);
  assert.equal((hs as any).status, HELD_STATUS.open);
  assert.equal((hs as any).kind, 1, "kind 1 = claim link, the only kind version 3 has");
  assert.equal((hs as any).slot, 1);
  assert.equal((hs as any).vault.toBase58(), vaultPda(mint).toBase58());
  assert.equal((hs as any).mint.toBase58(), mint.toBase58());
  assert.equal((hs as any).payer.toBase58(), launcher.publicKey.toBase58());
  assert.equal((hs as any).wallet.toBase58(), PublicKey.default.toBase58(), "no wallet until the link is used");

  // ---- F7.6 case 1: fees credit the held slot like any other -----------------
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  let v = await fetchVault(mint);
  const owed1 = big(v.teamOwed[1]);
  assert.ok(big(v.teamOwed[0]) > 0n && owed1 > 0n, "both slots were credited");
  assert.equal(v.heldExpired, 0);
  // The held slot cannot be paid out; the ordinary slot is paid normally.
  await expectFail(conn, "pay_team_member on the held slot", [await payTeamIx(mint, Q_SOL, 1, h1)], [cranker], /HeldShareNotClaimed/);
  const b0 = await bal(conn, w0);
  await mustSend(conn, "pay_team_member on the ordinary slot", [await payTeamIx(mint, Q_SOL, 0, w0)], [cranker]);
  assert.ok((await bal(conn, w0)) > b0, "slot 0 is unaffected by its neighbour's open link");

  // ---- the share cannot be closed for its rent while the link is open -------
  await expectFail(conn, "close_held_share while the link is open", [await closeHeldShareIx(mint, 1, launcher.publicKey)], [launcher], /HeldShareNotClaimed/);
  await expectFail(conn, "close_held_share by somebody who did not pay", [await closeHeldShareIx(mint, 1, cranker.publicKey)], [cranker], /WrongRecipient/);

  // ---- section 11: the slot cannot be swapped or dropped while it is held ----
  const rules = (team: { wallet: PublicKey; bps: number }[]) => updateRulesIx(mint, launcher.publicKey, rows(team));
  await expectFail(conn, "the held slot pointed at another wallet", [await rules([{ wallet: w0, bps: 4_000 }, { wallet: Keypair.generate().publicKey, bps: 6_000 }])], [launcher], /HeldSlotFixed/);
  await expectFail(conn, "the team shrunk below the held slot", [await rules([{ wallet: w0, bps: 10_000 }])], [launcher], /HeldSlotFixed/);
  await expectFail(conn, "another slot pointed at a held share address", [await rules([{ wallet: heldSharePda(mint, 0), bps: 4_000 }, { wallet: h1, bps: 6_000 }])], [launcher], /HeldSlotFixed|InvalidTeamWallet/);
  await mustSend(conn, "the held slot's share resized", [await rules([{ wallet: w0, bps: 2_000 }, { wallet: h1, bps: 8_000 }])], [launcher]);
  assert.equal((await fetchVault(mint)).team[1].bps, 8_000, "only the bps may change");

  // ---- F7.6 cases 2, 3 and 10: who may claim, and what may be claimed to ----
  const wallet = Keypair.generate().publicKey;
  // A key that is not the link's, properly signed: the only thing that opens
  // this slot is the one random key the link carries.
  const stranger = newClaimKey();
  await expectFail(conn, "claim with another random key", [await claimHeldShareIx(mint, 1, stranger.publicKey, wallet)], [cranker, stranger], /WrongClaimKey/);
  // And the link's own key must really sign, not merely be named.
  await expectFail(conn, "claim naming the link's key without its signature", [await claimHeldShareIx(mint, 1, key1.publicKey, wallet)], [cranker], /AccountNotSigner|Signature verification|unknown signer|signer/i);
  const refuse = (label: string, to: PublicKey, pattern: RegExp) =>
    claimHeldShareIx(mint, 1, key1.publicKey, to).then((ix: TransactionInstruction) => expectFail(conn, label, [ix], [cranker, key1], pattern));
  await refuse("claim to a wallet already on the team", w0, /InvalidTeam/);
  await refuse("claim to the coin's inbox", inboxPda(mint), /InvalidTeam/);
  await refuse("claim to an executable account", PUMP_PROGRAM_ID, /InvalidTeam/);
  await refuse("claim to the vault itself", vaultPda(mint), /InvalidTeamWallet/);
  await refuse("claim to the coin's milestones address", milestonesPda(mint), /InvalidTeamWallet/);
  await refuse("claim to the coin's dev lock address", devLockPda(mint), /InvalidTeamWallet/);
  await refuse("claim to another slot's held share address", heldSharePda(mint, 0), /InvalidTeamWallet/);
  // A program-owned wallet of ours is refused outright, before any other rule.
  await refuse("claim to the held share account itself", h1, /InvalidTeamWallet/);

  const claimed = await mustSend(conn, "claim_held_share", [await claimHeldShareIx(mint, 1, key1.publicKey, wallet)], [cranker, key1]);
  const ev = eventOf(claimed.logs, "heldshareclaimed");
  assert.equal(ev.data.slot, 1);
  assert.equal(ev.data.wallet.toBase58(), wallet.toBase58());
  v = await fetchVault(mint);
  assert.equal(v.team[1].wallet.toBase58(), wallet.toBase58());
  const hs2 = await fetchHeldShare(mint, 1);
  assert.equal((hs2 as any).status, HELD_STATUS.claimed);
  assert.equal((hs2 as any).wallet.toBase58(), wallet.toBase58());
  assert.ok(big((hs2 as any).claimedAt) > 0n);
  // Once. (The slot no longer names the share, so that check answers first.)
  await expectFail(conn, "a second claim", [await claimHeldShareIx(mint, 1, key1.publicKey, Keypair.generate().publicKey)], [cranker, key1], /InvalidHeldShare|HeldShareNotOpen/);

  // ---- F7.6 case 2, second half: the claimed wallet is paid everything owed --
  const before = await bal(conn, wallet);
  await mustSend(conn, "pay_team_member after the claim", [await payTeamIx(mint, Q_SOL, 1, wallet)], [cranker]);
  assert.equal((await bal(conn, wallet)) - before, big(v.teamOwed[1]), "the wallet the link chose was paid the whole balance");
  assert.equal(big((await fetchVault(mint)).teamOwed[1]), 0n);
  await assertSolvent(mint, Q_SOL);
  // Later fees go to it directly, and the rent comes back.
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  await mustSend(conn, "collect after the claim", [await collectIx(mint, Q_SOL)], [cranker]);
  assert.ok(big((await fetchVault(mint)).teamOwed[1]) > 0n, "the claimed slot is credited like any other");
  const rent = BigInt((await conn.getAccountInfo(h1, "confirmed"))!.lamports);
  const l0 = await bal(conn, launcher.publicKey);
  await mustSend(conn, "close_held_share after the claim", [await closeHeldShareIx(mint, 1, launcher.publicKey)], [launcher]);
  assert.equal(await conn.getAccountInfo(h1, "confirmed"), null);
  assert.ok((await bal(conn, launcher.publicKey)) > l0 + rent - 100_000n, "the payer got the rent back");
  // Closing it does not unfreeze anything: the slot now holds a real wallet.
  await mustSend(conn, "pay_team_member once the share account is gone", [await payTeamIx(mint, Q_SOL, 1, wallet)], [cranker]);
  await assertSolvent(mint, Q_SOL);
});

test("F7: the deadline passes, the link dies and the share goes to buy and burn for good", async () => {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const h1 = heldSharePda(mint, 1);
  const key1 = newClaimKey();
  const now = await chainTime(conn);
  // The shortest deadline the program takes is measured when `register` runs,
  // a few seconds into the launch, so this leaves room for that and still
  // expires inside the test.
  const soon = now + MIN_HELD_DEADLINE_SECS + 15;
  const w0 = Keypair.generate().publicKey;
  await airdrop(conn, w0, 1);
  await launch({
    mintKp,
    before: [await registerHeldShareIx(mint, 1, key1.publicKey, soon, launcher.publicKey)],
    rules: rows([{ wallet: w0, bps: 4_000 }, { wallet: h1, bps: 6_000 }]),
  });
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  const vb = await fetchVault(mint);
  const owed = big(vb.teamOwed[1]);
  assert.ok(owed > 0n);

  // ---- F7.6 case 6: too early -----------------------------------------------
  await expectFail(conn, "expire_held_share before the deadline", [await expireHeldShareIx(mint, 1)], [cranker], /HeldShareNotExpired/);
  await waitUntilChainTime(conn, soon + 1);
  // The link is dead the moment the deadline passes, before anybody expires it.
  await expectFail(conn, "claim after the deadline", [await claimHeldShareIx(mint, 1, key1.publicKey, Keypair.generate().publicKey)], [cranker, key1], /HeldDeadlinePassed/);

  // ---- F7.6 case 4: the expiry ----------------------------------------------
  const exp = await mustSend(conn, "expire_held_share (permissionless)", [await expireHeldShareIx(mint, 1)], [cranker]);
  const ee = eventOf(exp.logs, "heldshareexpired");
  assert.equal(ee.data.slot, 1);
  assert.equal(big(ee.data.moved), owed);
  let v = await fetchVault(mint);
  assert.equal(big(v.teamOwed[1]), 0n);
  assert.equal(v.heldExpired, 1 << 1, "slot 1's bit is set");
  assert.equal(big(v.buybackAmount) - big(vb.buybackAmount), owed, "what the slot was owed went to buy and burn");
  assert.equal((await fetchHeldShare(mint, 1) as any).status, HELD_STATUS.expired);
  await assertSolvent(mint, Q_SOL);
  await expectFail(conn, "expire twice", [await expireHeldShareIx(mint, 1)], [cranker], /HeldShareNotOpen/);
  await expectFail(conn, "claim an expired share", [await claimHeldShareIx(mint, 1, key1.publicKey, Keypair.generate().publicKey)], [cranker, key1], /HeldShareNotOpen/);

  // ---- every later fee takes the same route, and the slot stays frozen ------
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const c = await mustSend(conn, "collect after the expiry", [await collectIx(mint, Q_SOL)], [cranker]);
  const fe = eventOf(c.logs, "feescollected");
  assert.ok(big(fe.data.creatorRedirected) > 0n, "the expired slot's share is reported as redirected");
  assert.ok(big(fe.data.toCreator) > 0n, "and the ordinary slot still gets its own");
  v = await fetchVault(mint);
  assert.equal(big(v.teamOwed[1]), 0n, "the expired slot is never credited again");
  await assertSolvent(mint, Q_SOL);
  // Section 11: the slot keeps its HeldShare key for good, even after expiry.
  await expectFail(
    conn,
    "the expired slot pointed at a wallet by update_rules",
    [await updateRulesIx(mint, launcher.publicKey, rows([{ wallet: w0, bps: 4_000 }, { wallet: Keypair.generate().publicKey, bps: 6_000 }]))],
    [launcher],
    /HeldSlotFixed/,
  );
  // The rent comes back, and the address can never be registered again: a
  // vault exists, so `register_held_share` refuses it.
  await mustSend(conn, "close_held_share after the expiry", [await closeHeldShareIx(mint, 1, launcher.publicKey)], [launcher]);
  assert.equal(await conn.getAccountInfo(h1, "confirmed"), null);
  await expectFail(
    conn,
    "register_held_share again once the vault exists",
    [await registerHeldShareIx(mint, 1, newClaimKey().publicKey, (await chainTime(conn)) + 3_000, launcher.publicKey)],
    [launcher, mintKp],
    /VaultAlreadyExists/,
  );
  // And the slot is still frozen with its bit set.
  assert.equal((await fetchVault(mint)).heldExpired, 1 << 1);
  await expectFail(conn, "pay_team_member on the expired slot", [await payTeamIx(mint, Q_SOL, 1, h1)], [cranker], /NothingToPay/);
});

test("F7: a share can only be registered before the coin exists, only by the mint, and lamports never stand in for registration", async () => {
  // ---- F7.6 case 8: an address that was never registered --------------------
  const kp = Keypair.generate();
  const mint = kp.publicKey;
  const h0 = heldSharePda(mint, 0);
  const opt = { rules: rows([{ wallet: h0, bps: 10_000 }]) };
  await expectFail(conn, "init_vault naming an unregistered held share", [await initVaultIx(mint, opt)], [launcher, kp], /InvalidHeldShare/);
  await mustSend(
    conn,
    "pre-fund the held share address",
    [SystemProgram.transfer({ fromPubkey: launcher.publicKey, toPubkey: h0, lamports: Number(SOL(0.01)) })],
    [launcher],
  );
  await expectFail(conn, "init_vault naming a pre-funded held share address", [await initVaultIx(mint, opt)], [launcher, kp], /InvalidHeldShare/);

  // ---- F7.6 case 7: the mint keypair must sign ------------------------------
  const kp2 = Keypair.generate();
  const far = (await chainTime(conn)) + 3_000;
  await expectFail(
    conn,
    "register_held_share without the mint signature",
    [await registerHeldShareIx(kp2.publicKey, 0, newClaimKey().publicKey, far, launcher.publicKey)],
    [launcher],
    /AccountNotSigner|Signature verification|signer/i,
  );
  await expectFail(
    conn,
    "register_held_share for a slot that cannot exist",
    [await registerHeldShareIx(kp2.publicKey, 8, newClaimKey().publicKey, far, launcher.publicKey)],
    [launcher, kp2],
    /InvalidHeldShare|ConstraintSeeds|out of range/,
  );

  // ---- section 11: a pre-funded vault address fools neither register nor close
  const ghost = Keypair.generate();
  await mustSend(
    conn,
    "pre-fund the vault address of a coin that will never launch",
    [SystemProgram.transfer({ fromPubkey: launcher.publicKey, toPubkey: vaultPda(ghost.publicKey), lamports: Number(SOL(0.02)) })],
    [launcher],
  );
  const reg = await mustSend(
    conn,
    "register_held_share with a pre-funded vault address",
    [await registerHeldShareIx(ghost.publicKey, 2, newClaimKey().publicKey, far, launcher.publicKey)],
    [launcher, ghost],
  );
  assert.ok(eventOf(reg.logs, "heldshareregistered"), "lamports on the vault address are not a vault");
  const gh = heldSharePda(ghost.publicKey, 2);
  await expectFail(conn, "close_held_share of an open share by a stranger", [await closeHeldShareIx(ghost.publicKey, 2, cranker.publicKey)], [cranker], /WrongRecipient/);
  const rent = BigInt((await conn.getAccountInfo(gh, "confirmed"))!.lamports);
  const l0 = await bal(conn, launcher.publicKey);
  await mustSend(conn, "close_held_share of an abandoned launch", [await closeHeldShareIx(ghost.publicKey, 2, launcher.publicKey)], [launcher]);
  assert.equal(await conn.getAccountInfo(gh, "confirmed"), null);
  assert.ok((await bal(conn, launcher.publicKey)) > l0 + rent - 100_000n, "the payer got the rent back although the vault address holds lamports");
});

test("F7: a share of another coin, or of a slot the team does not name, is refused by claim and expire", async () => {
  // Coin X names slot 0; slot 3 is registered but never put on the team.
  const kpX = Keypair.generate();
  const mintX = kpX.publicKey;
  const keyX = newClaimKey();
  const key3 = newClaimKey();
  const far = (await chainTime(conn)) + 3_000;
  await launch({
    mintKp: kpX,
    before: [
      await registerHeldShareIx(mintX, 0, keyX.publicKey, far, launcher.publicKey),
      await registerHeldShareIx(mintX, 3, key3.publicKey, far, launcher.publicKey),
    ],
    rules: rows([{ wallet: heldSharePda(mintX, 0), bps: 10_000 }]),
  });
  const vX = await fetchVault(mintX);
  assert.equal(vX.teamLen, 1);
  assert.equal((await fetchHeldShare(mintX, 3) as any).status, HELD_STATUS.open, "slot 3's share exists but is on no team");

  // A slot past the end of the team is refused by both, whatever the clock says.
  await expectFail(conn, "claim a slot the team does not name", [await claimHeldShareIx(mintX, 3, key3.publicKey, Keypair.generate().publicKey)], [cranker, key3], /InvalidHeldShare/);
  await expectFail(conn, "expire a slot the team does not name", [await expireHeldShareIx(mintX, 3)], [cranker], /InvalidHeldShare/);

  // A HeldShare of ANOTHER coin cannot be passed for this vault's slot: the
  // address is derived from the vault's own mint.
  const ghost = Keypair.generate();
  const keyG = newClaimKey();
  await mustSend(conn, "a share of another coin", [await registerHeldShareIx(ghost.publicKey, 0, keyG.publicKey, far, launcher.publicKey)], [launcher, ghost]);
  const foreign = heldSharePda(ghost.publicKey, 0);
  await expectFail(conn, "claim with another coin's held share", [await claimWith(mintX, 0, foreign, keyG.publicKey, Keypair.generate().publicKey)], [cranker, keyG], /ConstraintSeeds|InvalidHeldShare/);
  await expectFail(conn, "expire with another coin's held share", [await expireWith(mintX, 0, foreign)], [cranker], /ConstraintSeeds|InvalidHeldShare/);
  // Slot 3's own share cannot stand in for slot 0 either.
  await expectFail(conn, "claim slot 0 with slot 3's share", [await claimWith(mintX, 0, heldSharePda(mintX, 3), key3.publicKey, Keypair.generate().publicKey)], [cranker, key3], /ConstraintSeeds|InvalidHeldShare/);
  // The right share still works, so the refusals above are the rule.
  const wallet = Keypair.generate().publicKey;
  await mustSend(conn, "claim slot 0 with its own key", [await claimHeldShareIx(mintX, 0, keyX.publicKey, wallet)], [cranker, keyX]);
  assert.equal((await fetchVault(mintX)).team[0].wallet.toBase58(), wallet.toBase58());
  // Slot 3's share was never on a team, so the payer takes its rent back only
  // once the vault is gone; while the vault exists it stays open and shut.
  await expectFail(conn, "close an open share of a coin that did launch", [await closeHeldShareIx(mintX, 3, launcher.publicKey)], [launcher], /HeldShareNotClaimed/);
});

test("F7: USDC coin, held share claimed, paid with create_if_missing", async () => {
  const Q = Q_USDC;
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const h0 = heldSharePda(mint, 0);
  const key0 = newClaimKey();
  const far = (await chainTime(conn)) + 3_000;
  const w1 = Keypair.generate().publicKey;
  await launch({
    quote: Q,
    mintKp,
    before: [await registerHeldShareIx(mint, 0, key0.publicKey, far, launcher.publicKey)],
    rules: rows([{ wallet: h0, bps: 7_000 }, { wallet: w1, bps: 3_000 }]),
  });
  await traderBuyCurve(mint, Q, USD(800));
  await mustSend(conn, "collect (USDC)", [await collectIx(mint, Q)], [cranker]);
  const v = await fetchVault(mint);
  const owed = big(v.teamOwed[0]);
  assert.ok(owed > 0n, "the held slot was credited in USDC");
  await expectFail(conn, "pay_team_member on the held slot (USDC)", [await payTeamIx(mint, Q, 0, h0, true)], [cranker], /HeldShareNotClaimed/);

  const wallet = Keypair.generate();
  await mustSend(conn, "claim_held_share (USDC coin)", [await claimHeldShareIx(mint, 0, key0.publicKey, wallet.publicKey)], [cranker, key0]);
  assert.equal((await fetchVault(mint)).team[0].wallet.toBase58(), wallet.publicKey.toBase58());
  // The claimed wallet has no USDC account: the payer chooses to open one.
  await expectFail(conn, "pay without a token account and create_if_missing = false", [await payTeamIx(mint, Q, 0, wallet.publicKey, false)], [cranker], /RecipientAccountMissing/);
  await mustSend(conn, "pay_team_member with create_if_missing (USDC)", [await payTeamIx(mint, Q, 0, wallet.publicKey, true)], [cranker]);
  assert.equal(await tokenBalance(conn, ata(Q.mint, wallet.publicKey, Q.program)), owed);
  assert.equal(big((await fetchVault(mint)).teamOwed[0]), 0n);
  await assertSolvent(mint, Q);
});
