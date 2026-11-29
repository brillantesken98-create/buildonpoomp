// WP14, F2: the disclosure panel read from a real chain (design-f1-f2.md F2.6,
// growth plan 9.4 and section 11). `getDisclosure` is the reader a visitor's
// browser runs behind "check it against the chain", so what it returns here is
// what the fine print tab is checked against.
//
// The five cases of F2.6:
//   1. a coin with every extra on: the key rows are the platform's real keys,
//      and one address holding two roles is said so;
//   2. locking the rules turns the open codes into the locked ones;
//   3. a proposed rewards key shows with the time it can take effect, and the
//      guardian's veto removes it;
//   4. pump.fun's admin redirects the creator: the panel says detached;
//   5. an unbound vault says "not bound" and nothing else under "enforced".
// Plus review R3 on a real chain: while a held share is open or a hold has not
// ended, no "permanent" code is emitted, and afterwards the final result is.
//
// The reader is imported from the SDK's SOURCE, not from `@bop/sdk`: the
// package's `dist` is rebuilt only at a wave gate (plan section 12 rule 4), and
// this file must test the reader as it is written now.
//
// Test build: MIN_REWARDS_STALL_SECS = 20 s, MIN_TRIAL_SECS = 4 s,
// TRIAL_COMMIT_WINDOW_SECS = 8 s, REWARDS_AUTHORITY_TIMELOCK_SECS = 8 s.
// Local validator only: helpers.localConnection refuses anything else.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  MIN_HELD_DEADLINE_SECS, MIN_REWARDS_STALL_SECS, MIN_TRIAL_SECS, PROGRAM_ID, TRIAL_COMMIT_WINDOW_SECS, TRIAL_STATE,
  chainTime, heldSharePda, inboxPda, mustSend, platformPda, waitUntilChainTime,
} from "./helpers";
import {
  Q_SOL, SOL, acc, admin, big, checkBindingIx, conn, cranker, curveOf, defaultTeamWallet, fetchVault, guardian, launch,
  launcher, m, pumpTakeover, rewardsAuthority, setupPlatform, split, traderBuyCurve, treasuryKp, updateRulesIx,
  type RulesOpt,
} from "./v2-helpers";
import { claimHeldShareIx, newClaimKey, registerHeldShareIx, settleTrialIx } from "./v3-helpers";
import {
  PERMANENT_CODES, diffDisclosure, getDisclosure,
  type Disclosure, type FactCode, type FactGroup, type KeyRole,
} from "../packages/sdk/src/disclosure";

before(setupPlatform);

const AUTHORITY_TIMELOCK = 8;
/**
 * The SDK mirrors the PRODUCTION collect window (14 days); the program under
 * test is the short-timelocks build (8 seconds). The panel's `commitByTs` and
 * its hold phase come from the SDK's figure, so on this build they are checked
 * against that figure and against a clock passed in, never against the wall.
 */
const SDK_COMMIT_WINDOW = 14 * 24 * 60 * 60;

/** The panel as a browser would read it: chain only, nothing from a database. */
async function read(mint: PublicKey, now?: number): Promise<Disclosure> {
  // The SDK resolves its own copy of web3.js; keys and the connection cross by shape.
  const d = await getDisclosure(conn as never, {
    programId: PROGRAM_ID as never,
    mint: mint as never,
    cluster: "localnet",
    preview: true,
    now: now ?? (await chainTime(conn)),
  });
  assert.ok(d, "the coin has a vault");
  return d;
}
const codes = (d: Disclosure) => d.facts.map((f) => f.code);
const has = (d: Disclosure, code: FactCode) => codes(d).includes(code);
const fact = (d: Disclosure, code: FactCode) => d.facts.find((f) => f.code === code);
const inGroup = (d: Disclosure, group: FactGroup) => d.facts.filter((f) => f.group === group).map((f) => f.code);
const keyRow = (d: Disclosure, role: KeyRole, teamIndex: number | null = null) => d.keys.find((k) => k.role === role && k.teamIndex === teamIndex);
const noPermanent = (d: Disclosure, why: string) => assert.deepEqual(codes(d).filter((c) => PERMANENT_CODES.includes(c)), [], why);

const updatePlatformIx = (a: Record<string, unknown>) =>
  m
    .updatePlatform({ newAdmin: null, treasury: null, rewardsAuthority: null, platformFeeBps: null, minClaimWindowSecs: null, allowedQuoteKinds: null, ...a })
    .accountsPartial({ admin: admin.publicKey, platform: platformPda() })
    .instruction();
const vetoIx = () => m.vetoRewardsAuthority().accountsPartial({ guardian: guardian.publicKey, platform: platformPda() }).instruction();

// Whatever happens in case 3, the shared platform is left with no pending
// rewards key: the other files of this group post rounds with the current one.
after(async () => {
  const p = await acc.platform.fetch(platformPda());
  if (!p.pendingRewardsAuthority.equals(PublicKey.default)) await mustSend(conn, "veto (cleanup)", [await vetoIx()], [guardian]);
});

test("F2.6 case 1: every extra on. The key rows are the platform's real keys, shared addresses are said so, and each extra has its line", async () => {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const claim = newClaimKey();
  const t0 = await chainTime(conn);
  const deadline = t0 + MIN_HELD_DEADLINE_SECS + 3_000;
  const w0 = Keypair.generate().publicKey;
  const h1 = heldSharePda(mint, 1);
  const creatorWallet = Keypair.generate().publicKey;
  const rules: RulesOpt = {
    creatorWallet,
    splits: [split(4_000, 2_000, 2_000, 2_000), split(5_000, 2_000, 1_000, 2_000)],
    team: [{ wallet: w0, bps: 4_000 }, { wallet: h1, bps: 6_000 }],
    loyaltyMode: 1,
    loyaltyBoostBps: 5_000,
    loyaltyLookbackSecs: 86_400,
    minEligibleBalance: 10_000_000_000n,
    reserveDeadlineTs: t0 + 3_000,
    rewardsStallSecs: MIN_REWARDS_STALL_SECS,
  };
  await launch({
    mintKp,
    before: [await registerHeldShareIx(mint, 1, claim.publicKey, deadline, launcher.publicKey)],
    devBuy: SOL(0.1),
    devCliffSecs: 30,
    devVestingSecs: 600,
    devVestStart: 1,
    sniperWindowSlots: 10,
    rules,
    milestones: [{ threshold: SOL(700), reserveReleaseBps: 5_000, devReleaseBps: 1_000 }, { threshold: SOL(900), reserveReleaseBps: 5_000 }],
  });
  const v = await fetchVault(mint);
  const d = await read(mint);
  assert.equal(d.schema, 1);
  assert.equal(d.state, "active");
  assert.equal(d.locked, false);
  assert.equal(d.mint, mint.toBase58());
  assert.equal(d.programId, PROGRAM_ID.toBase58());
  assert.ok(d.slot !== null && d.slot > 0);

  // ---- the keys: the ones under .keys/, read back from the chain ----
  const A = admin.publicKey.toBase58();
  assert.equal(keyRow(d, "admin")!.address, A);
  assert.equal(keyRow(d, "upgrade_authority")!.address, A, "the test bed deploys with bop-admin as the upgrade authority");
  assert.equal(keyRow(d, "guardian")!.address, guardian.publicKey.toBase58());
  assert.equal(keyRow(d, "rewards_authority")!.address, rewardsAuthority.publicKey.toBase58());
  assert.equal(keyRow(d, "treasury")!.address, treasuryKp.publicKey.toBase58());
  assert.equal(keyRow(d, "launcher")!.address, launcher.publicKey.toBase58());
  assert.equal(keyRow(d, "creator_wallet")!.address, creatorWallet.toBase58());
  assert.equal(keyRow(d, "team", 0)!.address, w0.toBase58());
  assert.equal(keyRow(d, "team", 1)!.address, h1.toBase58());
  assert.deepEqual([keyRow(d, "team", 0)!.teamBps, keyRow(d, "team", 1)!.teamBps], [4_000, 6_000]);
  // one address, two roles: the panel says so on both rows
  assert.deepEqual(keyRow(d, "admin")!.sameAs, ["upgrade_authority"]);
  assert.deepEqual(keyRow(d, "upgrade_authority")!.sameAs, ["admin"]);
  assert.deepEqual(keyRow(d, "guardian")!.sameAs, []);
  assert.deepEqual(keyRow(d, "rewards_authority")!.sameAs, []);
  // what sits behind each address, as the chain has it
  assert.equal(keyRow(d, "admin")!.kind, "wallet");
  assert.equal(keyRow(d, "guardian")!.kind, "wallet");
  assert.equal(keyRow(d, "launcher")!.kind, "wallet");
  assert.equal(keyRow(d, "team", 0)!.kind, "missing", "a wallet nobody has funded has no account");
  assert.equal(keyRow(d, "team", 1)!.kind, "program_account", "a held slot's wallet is the HeldShare account");
  assert.equal(keyRow(d, "team", 1)!.held, "open");
  assert.equal(keyRow(d, "team", 0)!.held, null);
  // a chain read knows nothing about our keeper, and says so
  assert.equal(keyRow(d, "keeper"), undefined);
  assert.ok(has(d, "keeper_unknown") && !has(d, "keeper_no_role") && !has(d, "keeper_signs_rewards"));
  assert.equal(keyRow(d, "pending_admin"), undefined);
  assert.equal(keyRow(d, "pending_rewards_authority"), undefined);
  assert.deepEqual(fact(d, "upgradeable")!.values, { authority: A, authorityKnown: true });
  assert.ok(!has(d, "immutable"));

  // ---- each extra has its line, with the chain's own values ----
  assert.equal(fact(d, "fees_to_vault")!.values.inbox, inboxPda(mint).toBase58());
  assert.deepEqual(fact(d, "split_open")!.values, {
    curveBuybackBps: 4_000, curveHoldersBps: 2_000, curveCreatorBps: 2_000, curveReserveBps: 2_000,
    poolBuybackBps: 5_000, poolHoldersBps: 2_000, poolCreatorBps: 1_000, poolReserveBps: 2_000,
  });
  assert.ok(has(d, "second_split"));
  assert.deepEqual(fact(d, "platform_fee_fixed")!.values, { bps: v.platformFeeBps });
  assert.deepEqual(fact(d, "team_open")!.values, { members: 2, fixedSlots: "1" });
  assert.equal(fact(d, "dev_lock")!.values.tokens, big(v.devLockedTokens).toString());
  assert.deepEqual(fact(d, "dev_holder_share")!.values, { tokens: big(v.devHolderAllocTokens).toString(), bps: 1_000 });
  assert.deepEqual(fact(d, "dev_schedule_fixed")!.values, { cliffSecs: 30, vestingSecs: 600 });
  assert.deepEqual(fact(d, "vest_from_graduation")!.values, { graduated: false, startedAt: null });
  assert.deepEqual(fact(d, "milestones_fixed")!.values, { count: 2 });
  assert.deepEqual(fact(d, "reserve_deadline")!.values, { ts: t0 + 3_000 });
  assert.ok(has(d, "reserve_deadline_open"));
  assert.equal(fact(d, "stall_on")!.values.secs, MIN_REWARDS_STALL_SECS);
  assert.equal(fact(d, "stall_on")!.values.floor, "50000000");
  assert.deepEqual(fact(d, "stall_dev_burn")!.values, { secs: MIN_REWARDS_STALL_SECS });
  assert.deepEqual(fact(d, "stall_open")!.values, { secs: MIN_REWARDS_STALL_SECS });
  assert.deepEqual(fact(d, "early_rule"), { group: "enforced", code: "early_rule", values: { slots: 10 } });
  assert.equal(fact(d, "early_rule_operator")!.group, "needs_operator");
  assert.deepEqual(fact(d, "held_share_open"), { group: "needs_operator", code: "held_share_open", values: { slot: 1, bps: 6_000, deadlineTs: deadline } });
  for (const c of ["sampling_secret", "reward_lists_trusted", "reward_limits", "reward_files_not_published", "readings_cranked", "cranks_open", "pump_sets_fee", "pump_owns_market", "not_pump_holder_rewards", "no_rights", "rewards_not_promised", "not_audited", "preview_network", "admin_powers", "guardian_powers"] as const) {
    assert.ok(has(d, c), c);
  }
  assert.ok(!has(d, "reward_files_public"), "a chain read cannot know a file is published, so it never says so");
  assert.ok(!has(d, "dev_lock_none") && !has(d, "stall_off") && !has(d, "not_bound") && !has(d, "detached"));
  // unlocked: no locked code at all; a held share open: no "payouts go only to stored wallets" either
  assert.deepEqual(codes(d).filter((c) => /_locked/.test(c)), []);
  noPermanent(d, "unlocked, and a held share is open");

  // two reads of an unchanged coin agree, whatever the slot and the clock
  assert.deepEqual(diffDisclosure(d, await read(mint)), []);

  // ---- R3 on chain: lock the rules while the held share is still open ----
  await mustSend(conn, "update_rules (lock)", [await updateRulesIx(mint, launcher.publicKey, { ...rules, lock: true })], [launcher]);
  const lockedOpen = await read(mint);
  assert.equal(lockedOpen.locked, true);
  noPermanent(lockedOpen, "locked, but slot 1 is still waiting for its claim link");
  assert.deepEqual(fact(lockedOpen, "team_locked_except_held"), {
    group: "enforced", code: "team_locked_except_held", values: { slot: 1, bps: 6_000, deadlineTs: deadline, members: 2 },
  });
  assert.deepEqual(inGroup(lockedOpen, "creator_can"), [], "a locked vault leaves the creator nothing to change in the rules");
  assert.ok(diffDisclosure(d, lockedOpen).some((x) => x.code === "locked"));

  // ---- the link is used: the slot is set once, and the plain sentences are true ----
  const wallet = Keypair.generate().publicKey;
  await mustSend(conn, "claim_held_share", [await claimHeldShareIx(mint, 1, claim.publicKey, wallet)], [cranker, claim]);
  const claimed = await read(mint);
  for (const c of PERMANENT_CODES) assert.ok(has(claimed, c), `${c} once nothing is pending`);
  assert.ok(!has(claimed, "team_locked_except_held") && !has(claimed, "held_share_open"));
  assert.deepEqual(fact(claimed, "held_share_claimed")!.values, { slot: 1, bps: 6_000, deadlineTs: deadline, wallet: wallet.toBase58() });
  assert.equal(keyRow(claimed, "team", 1)!.address, wallet.toBase58());
  assert.equal(keyRow(claimed, "team", 1)!.held, "claimed");
  assert.deepEqual(fact(claimed, "team_locked")!.values, { members: 2, heldExpiredSlots: null });
});

test("F2.6 case 2: locking the rules turns split_open into split_locked", async () => {
  const { mint } = await launch();
  const open = await read(mint);
  assert.ok(has(open, "split_open") && has(open, "team_open") && !has(open, "split_locked") && !has(open, "team_locked"));
  assert.ok(has(open, "payout_recipients_fixed") && has(open, "dev_lock_none") && has(open, "stall_off"));
  assert.equal(keyRow(open, "team", 0)!.address, defaultTeamWallet.publicKey.toBase58());

  await mustSend(conn, "update_rules (lock)", [await updateRulesIx(mint, launcher.publicKey, { lock: true })], [launcher]);
  const locked = await read(mint);
  assert.equal(locked.locked, true);
  assert.deepEqual(inGroup(locked, "enforced").slice(0, 4), ["fees_to_vault", "split_locked", "team_locked", "payout_recipients_fixed"]);
  assert.ok(!has(locked, "split_open") && !has(locked, "team_open"));
  assert.equal(fact(locked, "split_locked")!.values.holdForfeited, false);
  assert.deepEqual(
    diffDisclosure(open, locked).map((x) => x.code).sort(),
    ["fact:split_locked", "fact:split_open", "fact:team_locked", "fact:team_open", "locked"],
    "the check against the chain reports exactly the lines that changed",
  );
});

test("F2.6 case 3: a proposed rewards key shows with the time it can take effect, and the guardian's veto removes it", async () => {
  const { mint } = await launch();
  const before = await read(mint);
  assert.ok(!has(before, "rewards_key_pending"));

  const next = Keypair.generate();
  const prop = await mustSend(conn, "propose a new rewards authority", [await updatePlatformIx({ rewardsAuthority: next.publicKey })], [admin]);
  const proposedAt = (await conn.getBlockTime(prop.slot!))!;
  const pending = await read(mint);
  assert.deepEqual(fact(pending, "rewards_key_pending"), {
    group: "needs_operator", code: "rewards_key_pending",
    values: { address: next.publicKey.toBase58(), effectiveAt: proposedAt + AUTHORITY_TIMELOCK },
  });
  const row = keyRow(pending, "pending_rewards_authority")!;
  assert.equal(row.address, next.publicKey.toBase58());
  assert.equal(row.effectiveAt, proposedAt + AUTHORITY_TIMELOCK);
  assert.equal(row.kind, "missing", "a key that has never been funded");
  // the key in force has not changed
  assert.equal(keyRow(pending, "rewards_authority")!.address, rewardsAuthority.publicKey.toBase58());
  assert.deepEqual(diffDisclosure(before, pending).map((x) => x.code).sort(), ["fact:rewards_key_pending", "key:pending_rewards_authority"]);

  await mustSend(conn, "veto_rewards_authority", [await vetoIx()], [guardian]);
  const vetoed = await read(mint);
  assert.ok(!has(vetoed, "rewards_key_pending"));
  assert.equal(keyRow(vetoed, "pending_rewards_authority"), undefined);
  assert.equal(keyRow(vetoed, "rewards_authority")!.address, rewardsAuthority.publicKey.toBase58());
  assert.deepEqual(diffDisclosure(before, vetoed), []);
});

test("F2.6 case 4: pump.fun's admin redirects the creator, check_binding runs, and the panel says detached", async () => {
  const { mint } = await launch({ rules: { lock: true } });
  await traderBuyCurve(mint, Q_SOL, SOL(1));
  const attached = await read(mint);
  assert.equal(attached.state, "active");
  assert.ok(has(attached, "fees_to_vault") && has(attached, "pump_sets_fee") && !has(attached, "detached"));

  const usurper = Keypair.generate();
  await pumpTakeover(mint, { newCreator: usurper.publicKey });
  assert.equal((await curveOf(mint)).creator.toBase58(), usurper.publicKey.toBase58());
  // The panel reads the vault, and the vault learns of it when anyone runs the
  // binding check: until then it still says "active" (growth plan 9.4, the
  // `pump_sets_fee` sentence ends "once the binding check has run").
  assert.equal((await read(mint)).state, "active");

  await mustSend(conn, "check_binding (permissionless)", [await checkBindingIx(mint)], [cranker]);
  const v = await fetchVault(mint);
  assert.ok(big(v.detachedAt) > 0n);
  const d = await read(mint);
  assert.equal(d.state, "detached");
  assert.deepEqual(fact(d, "detached"), { group: "pumpfun", code: "detached", values: { at: Number(big(v.detachedAt)) } });
  assert.ok(!has(d, "fees_to_vault") && !has(d, "pump_sets_fee"));
  // what the vault already holds is still paid out under the same locked rules
  assert.ok(has(d, "split_locked") && has(d, "team_locked") && has(d, "cranks_open"));
  assert.ok(diffDisclosure(attached, d).some((x) => x.code === "state"));
});

test("F2.6 case 5: an unbound vault says not bound, and nothing else is listed as enforced", async () => {
  const { mint } = await launch({ bind: "none", rules: { lock: true, rewardsStallSecs: MIN_REWARDS_STALL_SECS }, sniperWindowSlots: 10 });
  const d = await read(mint);
  assert.equal(d.state, "unbound");
  assert.deepEqual(inGroup(d, "enforced"), ["not_bound"]);
  assert.deepEqual(inGroup(d, "creator_can"), []);
  assert.ok(!has(d, "cranks_open") && !has(d, "fees_to_vault") && !has(d, "pump_sets_fee") && !has(d, "early_rule_operator"));
  assert.deepEqual(codes(d).filter((c) => /_locked/.test(c)), [], "locked means nothing before the vault is bound");
  // the keys and the standing warnings are there all the same
  assert.equal(keyRow(d, "admin")!.address, admin.publicKey.toBase58());
  assert.ok(has(d, "upgradeable") && has(d, "pump_owns_market") && has(d, "no_rights"));

  // with a hold set: it has not started, because it starts at binding
  const held = await launch({ bind: "none", trialSecs: MIN_TRIAL_SECS });
  const h = await read(held.mint);
  assert.deepEqual(inGroup(h, "enforced"), ["not_bound", "trial_not_started"]);
  assert.deepEqual(fact(h, "trial_not_started")!.values, { secs: MIN_TRIAL_SECS });

  // and a mint this program never saw has no panel at all
  const none = await getDisclosure(conn as never, { programId: PROGRAM_ID as never, mint: Keypair.generate().publicKey as never, cluster: "localnet", preview: true });
  assert.equal(none, null);
});

test("review R3 on chain: while a hold has not ended the split is not called permanent, and after a forfeit the final result is stated", async () => {
  const { mint } = await launch({ trialSecs: MIN_TRIAL_SECS, rules: { lock: true } });
  const v = await fetchVault(mint);
  assert.equal(v.trialState, TRIAL_STATE.running, "the hold starts at binding");
  const endTs = Number(big(v.trialEndTs));
  const commitBy = endTs + SDK_COMMIT_WINDOW;

  const running = await read(mint);
  noPermanent(running, "the hold can still end as a forfeit");
  const variant = fact(running, "split_locked_except_hold")!;
  assert.equal(variant.group, "enforced");
  assert.deepEqual([variant.values.endTs, variant.values.commitByTs, variant.values.curveCreatorBps], [endTs, commitBy, 2_000]);
  assert.ok(has(running, "trial_running") || has(running, "trial_commit_window"));
  assert.ok(!has(running, "split_locked") && !has(running, "team_locked") && !has(running, "payout_recipients_fixed"));

  // the hold has ended and the creator has not collected: still not permanent
  const waiting = await read(mint, endTs + 1);
  noPermanent(waiting, "the creator can still collect or walk away");
  assert.ok(has(waiting, "trial_commit_window") && has(waiting, "split_locked_except_hold"));
  // past the collect window with nobody having settled it: the vault's byte
  // still says running, and the panel says forfeited, not yet settled
  const stale = await read(mint, commitBy + 1);
  noPermanent(stale, "lapsed but not settled: the chain still says running");
  assert.deepEqual([fact(stale, "trial_forfeited")!.values.reason, fact(stale, "trial_forfeited")!.values.settled], ["lapsed", false]);

  // nobody collects: after the collect window (8 seconds on this build) anyone settles it
  await waitUntilChainTime(conn, endTs + TRIAL_COMMIT_WINDOW_SECS + 1);

  await mustSend(conn, "settle_trial (permissionless)", [await settleTrialIx(mint)], [cranker]);
  assert.equal((await fetchVault(mint)).trialState, TRIAL_STATE.lapsed);
  const done = await read(mint);
  assert.deepEqual([fact(done, "trial_forfeited")!.values.reason, fact(done, "trial_forfeited")!.values.settled], ["lapsed", true]);
  assert.equal(fact(done, "split_locked")!.values.holdForfeited, true, "the locked-split line now says where the creator share goes");
  assert.ok(has(done, "team_locked") && has(done, "payout_recipients_fixed") && !has(done, "split_locked_except_hold"));
});
