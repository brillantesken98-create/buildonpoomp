// F3: team payout split. V2 spec 8.1. Local validator only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { airdrop, bal, expectFail, inboxPda, mustSend, vaultPda } from "./helpers";
import { Q_SOL, SOL, assertSolvent, big, collectIx, conn, cranker, eventOf, fetchVault, initVaultIx, launch, launcher, payTeamIx, setupPlatform, split, traderBuyCurve, updateRulesIx } from "./v2-helpers";

before(setupPlatform);
const members = Array.from({ length: 8 }, () => Keypair.generate());
const BPS = [3000, 2000, 1500, 1000, 1000, 500, 500, 500];
const team = () => members.map((k, i) => ({ wallet: k.publicKey, bps: BPS[i] }));
const splits: any = [split(2000, 3000, 5000), split(1000, 1000, 8000)];

test("team list rules at init: 1..8 members, shares sum to 10000, no duplicate, no executable, not the inbox", async () => {
  const kp = Keypair.generate();
  const bad = async (label: string, t: { wallet: PublicKey; bps: number }[], pattern = /InvalidTeam/) =>
    expectFail(conn, label, [await initVaultIx(kp.publicKey, { rules: { team: t, splits } })], [launcher, kp], pattern);
  await bad("no member", []);
  await bad("nine members", [...team(), { wallet: Keypair.generate().publicKey, bps: 0 }].map((x, i) => (i === 0 ? { ...x, bps: 3000 } : x)));
  await bad("shares sum to 9999", team().map((x, i) => (i === 0 ? { ...x, bps: 2999 } : x)));
  await bad("duplicate wallet", [{ wallet: members[0].publicKey, bps: 5000 }, { wallet: members[0].publicKey, bps: 5000 }]);
  await bad("executable wallet", [{ wallet: TOKEN_PROGRAM_ID, bps: 10_000 }]);
  await bad("the inbox as a member", [{ wallet: inboxPda(kp.publicKey), bps: 10_000 }]);
  await bad("the vault as a member", [{ wallet: vaultPda(kp.publicKey), bps: 10_000 }]);
  await bad("the zero key", [{ wallet: PublicKey.default, bps: 10_000 }]);
});

test("8 members: credited per member when fees are booked, paid per member; one failed payout does not block another; substitution refused", async () => {
  const { mint } = await launch({ rules: { team: team(), splits } });
  await traderBuyCurve(mint, Q_SOL, SOL(5));
  const before = await bal(conn, inboxPda(mint));
  const r = await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  const fresh = (await bal(conn, inboxPda(mint))) - before + 0n;
  const ev = eventOf(r.logs, "feescollected");
  let v = await fetchVault(mint);
  const rest = fresh - (fresh * BigInt(v.platformFeeBps)) / 10_000n;
  const creatorShare = (rest * 5000n) / 10_000n; // bonding split
  let sum = 0n;
  for (let i = 0; i < 8; i++) {
    const credit = (creatorShare * BigInt(BPS[i])) / 10_000n;
    assert.equal(big(v.teamOwed[i]), credit, `member ${i} credit`);
    sum += credit;
  }
  assert.equal(big(ev.data.toCreator), sum, "FeesCollected.to_creator is the booked sum");
  assert.ok(sum <= creatorShare && creatorShare - sum < 8n, "rounding loses under one unit per member and is not booked");
  assert.equal(ev.data.phase, 0);
  await assertSolvent(mint, Q_SOL);

  // substitution: the owed amount of slot 3 can only go to the wallet stored in slot 3
  const thief = Keypair.generate();
  await expectFail(conn, "pay slot 3 to another wallet", [await payTeamIx(mint, Q_SOL, 3, thief.publicKey)], [cranker], /WrongRecipient/);
  await expectFail(conn, "pay slot 3 to member 2's wallet", [await payTeamIx(mint, Q_SOL, 3, members[2].publicKey)], [cranker], /WrongRecipient/);
  await expectFail(conn, "slot 8 does not exist", [await payTeamIx(mint, Q_SOL, 8, members[0].publicKey)], [cranker], /InvalidTeam/);
  // the authority cannot redirect money already credited: changing the wallet of a slot that is owed is refused
  const swapped = team().map((x, i) => (i === 3 ? { ...x, wallet: thief.publicKey } : x));
  await expectFail(conn, "update_rules replacing an owed slot's wallet", [await updateRulesIx(mint, launcher.publicKey, { team: swapped, splits })], [launcher], /TeamSlotOwed/);
  await expectFail(conn, "update_rules removing owed slots", [await updateRulesIx(mint, launcher.publicKey, { team: [{ wallet: members[0].publicKey, bps: 10_000 }], splits })], [launcher], /TeamSlotOwed/);
  await expectFail(conn, "update_rules reordering wallets", [await updateRulesIx(mint, launcher.publicKey, { team: team().map((x, i) => (i === 0 ? { ...x, wallet: members[1].publicKey } : i === 1 ? { ...x, wallet: members[0].publicKey } : x)), splits })], [launcher], /TeamSlotOwed/);

  // members 5..7 were never funded and are owed less than the rent-exempt minimum: their payout fails, the amount stays owed
  assert.ok(big(v.teamOwed[7]) < 890_880n, `test setup: member 7 is owed ${v.teamOwed[7]}`);
  const fail = await conn.simulateTransaction; // (silence unused warnings in strict mode)
  void fail;
  await expectFail(conn, "payout below rent to a never-funded wallet", [await payTeamIx(mint, Q_SOL, 7, members[7].publicKey)], [cranker], /insufficient funds for rent|InsufficientFundsForRent/i);
  assert.equal(big((await fetchVault(mint)).teamOwed[7]), big(v.teamOwed[7]), "still owed");
  // ...and that does not block member 0
  await airdrop(conn, members[0].publicKey, 1);
  const b0 = await bal(conn, members[0].publicKey);
  const pay = await mustSend(conn, "pay_team_member(0)", [await payTeamIx(mint, Q_SOL, 0, members[0].publicKey)], [cranker]);
  assert.equal((await bal(conn, members[0].publicKey)) - b0, big(v.teamOwed[0]));
  const pe = eventOf(pay.logs, "teammemberpaid");
  assert.equal(pe.data.index, 0);
  assert.equal(big(pe.data.amount), big(v.teamOwed[0]));
  const v2 = await fetchVault(mint);
  assert.equal(big(v2.teamOwed[0]), 0n);
  assert.equal(big(v2.teamOwed[1]), big(v.teamOwed[1]), "other members untouched");
  assert.equal(big(v2.totalTeamPaid), big(v.teamOwed[0]));
  await expectFail(conn, "pay twice", [await payTeamIx(mint, Q_SOL, 0, members[0].publicKey)], [cranker], /NothingToPay/);
  await assertSolvent(mint, Q_SOL);

  // a paid-out slot may change wallet; shares may change freely for future fees
  const newcomer = Keypair.generate();
  const changed = team().map((x, i) => (i === 0 ? { wallet: newcomer.publicKey, bps: 1000 } : i === 1 ? { ...x, bps: 4000 } : x));
  const up = await mustSend(conn, "update_rules: slot 0 (paid) gets a new wallet, shares change", [await updateRulesIx(mint, launcher.publicKey, { team: changed, splits })], [launcher]);
  assert.equal(eventOf(up.logs, "rulesupdated").data.team[0].wallet.toBase58(), newcomer.publicKey.toBase58());
  await traderBuyCurve(mint, Q_SOL, SOL(2));
  const v3a = await fetchVault(mint);
  const i0 = await bal(conn, inboxPda(mint));
  await mustSend(conn, "collect again", [await collectIx(mint, Q_SOL)], [cranker]);
  const v3 = await fetchVault(mint);
  const fresh2 = (await bal(conn, inboxPda(mint))) - i0 + (i0 - 890_880n - (await import("./v2-helpers")).accounted(v3a));
  const c2 = ((fresh2 - (fresh2 * BigInt(v3.platformFeeBps)) / 10_000n) * 5000n) / 10_000n;
  assert.equal(big(v3.teamOwed[0]), (c2 * 1000n) / 10_000n, "new shares apply to fees booked afterwards");
  assert.equal(big(v3.teamOwed[1]) - big(v.teamOwed[1]), (c2 * 4000n) / 10_000n);

  // locked: the list can never change
  await mustSend(conn, "lock", [await updateRulesIx(mint, launcher.publicKey, { team: changed, splits, lock: true })], [launcher]);
  await expectFail(conn, "team change after lock", [await updateRulesIx(mint, launcher.publicKey, { team: changed.map((x, i) => (i === 2 ? { ...x, bps: x.bps } : x)), splits })], [launcher], /RulesLocked/);
  // payouts still work on a locked vault, to the stored wallet only
  await airdrop(conn, members[1].publicKey, 1);
  await mustSend(conn, "pay_team_member(1) on a locked vault", [await payTeamIx(mint, Q_SOL, 1, members[1].publicKey)], [cranker]);
  void SystemProgram;
});

test("1 member at 100% and a 0% creator share: the team is paid nothing", async () => {
  const solo = Keypair.generate();
  const { mint } = await launch({ rules: { team: [{ wallet: solo.publicKey, bps: 10_000 }], splits: [split(6000, 4000, 0), split(6000, 4000, 0)] } });
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  await mustSend(conn, "collect", [await collectIx(mint, Q_SOL)], [cranker]);
  const v = await fetchVault(mint);
  assert.equal(big(v.teamOwed[0]), 0n);
  assert.ok(big(v.buybackAmount) > 0n);
  await expectFail(conn, "nothing to pay", [await payTeamIx(mint, Q_SOL, 0, solo.publicKey)], [cranker], /NothingToPay/);
});
