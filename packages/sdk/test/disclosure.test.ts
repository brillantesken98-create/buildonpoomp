// F2: the disclosure panel's codes. What this file holds on to:
//   - a "cannot change" code is never emitted where the program does not make
//     it true: an unlocked vault, a hold that has not ended, an open held share
//     (review R3);
//   - the keeper's row is computed, never assumed (review R2);
//   - every instruction a platform role can sign has a clause (review R4);
//   - the round files are called public only when one is published (R10).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import * as sdk from "../src/index.js";
import type { Disclosure, DisclosureHeldShare, DisclosureInput, DisclosurePlatform, DisclosureVault, FactCode, KeyRole } from "../src/index.js";

const key = () => Keypair.generate().publicKey;
const NOW = 1_800_000_000;
const DAY = 86_400;
const PROGRAM = key();
const MINT = key();

const split = (buybackBps: number, holdersBps: number, creatorBps: number, reserveBps = 0) => ({ buybackBps, holdersBps, creatorBps, reserveBps });
const S = split(5_000, 3_000, 2_000);

function vault(over: Partial<DisclosureVault> = {}): DisclosureVault {
  return {
    mint: MINT,
    inbox: sdk.inboxPda(PROGRAM, MINT),
    authority: key(),
    creatorWallet: key(),
    locked: false,
    active: true,
    detachedAt: 0n,
    graduated: false,
    graduatedAt: 0n,
    quote: { kind: sdk.QUOTE_SOL, mint: sdk.WSOL_MINT, tokenProgram: key() } as DisclosureVault["quote"],
    quoteDecimals: 9,
    seed: 30_000_000_000n,
    pumpCreatorFeeBpsAtLaunch: 0,
    platformFeeBps: 100,
    splits: [S, S],
    team: [{ wallet: key(), bps: 10_000, owed: 0n }],
    buybackMaxSpend: 250_000_000n,
    buybackMinIntervalSecs: 60n,
    buybackMaxSlippageBps: 300,
    loyaltyMode: 0,
    reserveDeadlineTs: 0n,
    rewardsAmount: 0n,
    devBuyPendingAmount: 0n,
    devBuyDone: false,
    devCliffSecs: 0n,
    devVestingSecs: 0n,
    devLockStartTs: 0n,
    devLockedTokens: 0n,
    devReleasedTokens: 0n,
    devHasShares: false,
    devHolderAllocTokens: 0n,
    hasMilestones: false,
    rewardsStallSecs: 0,
    rewardsDueSince: 0n,
    sniperWindowSlots: 0,
    devVestStart: 0,
    trialSecs: 0,
    trialState: 0,
    trialEndTs: 0n,
    trialEscrowAmount: 0n,
    heldExpired: 0,
    ...over,
  };
}
function platform(over: Partial<DisclosurePlatform> = {}): DisclosurePlatform {
  return {
    admin: key(),
    pendingAdmin: PublicKey.default,
    guardian: key(),
    treasury: key(),
    rewardsAuthority: key(),
    pendingRewardsAuthority: PublicKey.default,
    rewardsAuthorityEffectiveAt: 0n,
    platformFeeBps: 100,
    minClaimWindowSecs: 259_200n,
    allowedQuoteKinds: 0b1111,
    ...over,
  };
}
function input(over: Partial<DisclosureInput> = {}): DisclosureInput {
  return {
    programId: PROGRAM,
    vault: vault(),
    platform: platform(),
    milestones: null,
    heldShares: [],
    upgradeAuthority: key().toBase58(),
    keyKinds: {},
    keeper: null,
    cluster: "devnet",
    preview: true,
    slot: 1234,
    now: NOW,
    ...over,
  };
}
const build = (over: Partial<DisclosureInput> = {}) => sdk.buildDisclosure(input(over));
const codes = (d: Disclosure) => d.facts.map((f) => f.code);
const fact = (d: Disclosure, code: FactCode) => d.facts.find((f) => f.code === code);
const has = (d: Disclosure, code: FactCode) => codes(d).includes(code);
const inGroup = (d: Disclosure, group: sdk.FactGroup) => d.facts.filter((f) => f.group === group).map((f) => f.code);
const keyRow = (d: Disclosure, role: KeyRole, teamIndex: number | null = null) => d.keys.find((k) => k.role === role && k.teamIndex === teamIndex);

/** A team whose slot `slot` is a held share in the given status, plus one plain wallet. */
function heldTeam(status: "open" | "claimed" | "expired", slot = 1, deadlineTs = BigInt(NOW + 60 * DAY)) {
  const address = sdk.heldSharePda(PROGRAM, MINT, slot);
  const claimedWallet = key();
  const team = [0, 1, 2].slice(0, slot + 1).map((n) => ({ wallet: n === slot ? (status === "claimed" ? claimedWallet : address) : key(), bps: n === slot ? 4_000 : 6_000 / slot, owed: 0n }));
  const share: DisclosureHeldShare = {
    address,
    slot,
    status: sdk.HELD_STATUS[status],
    deadlineTs,
    wallet: status === "claimed" ? claimedWallet : PublicKey.default,
    open: status === "open",
    claimed: status === "claimed",
    expired: status === "expired",
  };
  return { team, share, heldExpired: status === "expired" ? 1 << slot : 0 };
}

// ---- the matrix -----------------------------------------------------------------------

test("an unbound vault says it is not bound and claims nothing else is in force", () => {
  const d = build({ vault: vault({ active: false, locked: true, devBuyPendingAmount: 5n, rewardsStallSecs: 30 * DAY, sniperWindowSlots: 10, hasMilestones: true }) });
  assert.equal(d.state, "unbound");
  assert.deepEqual(inGroup(d, "enforced"), ["not_bound"]);
  assert.deepEqual(inGroup(d, "creator_can"), []);
  assert.ok(!has(d, "cranks_open") && !has(d, "fees_to_vault") && !has(d, "pump_sets_fee") && !has(d, "early_rule_operator"));
  // the things that are true whatever the vault's state stay
  for (const c of ["upgradeable", "admin_powers", "guardian_powers", "not_audited", "preview_network", "pump_owns_market", "no_rights"] as const) assert.ok(has(d, c), c);
  // the keys are named even for an unbound vault
  assert.ok(keyRow(d, "admin") && keyRow(d, "launcher") && keyRow(d, "team", 0));

  // a hold on a vault that is not bound has not started (growth plan 9.4)
  const hold = build({ vault: vault({ active: false, trialSecs: 7 * DAY, trialState: 0 }) });
  assert.deepEqual(inGroup(hold, "enforced"), ["not_bound", "trial_not_started"]);
  assert.deepEqual(fact(hold, "trial_not_started")!.values, { secs: 7 * DAY });
});

test("active and unlocked: the open codes, and never a locked one", () => {
  const d = build();
  assert.equal(d.state, "active");
  assert.equal(d.locked, false);
  assert.deepEqual(inGroup(d, "enforced"), ["fees_to_vault", "payout_recipients_fixed", "platform_fee_fixed", "buyback_limits", "dev_lock_none", "stall_off"]);
  assert.deepEqual(inGroup(d, "creator_can"), ["split_open", "team_open"]);
  assert.deepEqual(fact(d, "split_open")!.values, {
    curveBuybackBps: 5_000, curveHoldersBps: 3_000, curveCreatorBps: 2_000, curveReserveBps: 0,
    poolBuybackBps: 5_000, poolHoldersBps: 3_000, poolCreatorBps: 2_000, poolReserveBps: 0,
  });
  assert.deepEqual(fact(d, "platform_fee_fixed")!.values, { bps: 100 });
  assert.deepEqual(fact(d, "buyback_limits")!.values, { maxSpend: "250000000", minIntervalSecs: 60, maxSlippageBps: 300, quoteKind: 0, quoteDecimals: 9 });
  assert.equal(fact(d, "fees_to_vault")!.values.inbox, sdk.inboxPda(PROGRAM, MINT).toBase58());
  assert.deepEqual(inGroup(d, "pumpfun"), ["pump_sets_fee", "pump_owns_market", "not_pump_holder_rewards"]);
  assert.deepEqual(inGroup(d, "rights"), ["no_rights", "rewards_not_promised"]);
});

test("active and locked: the locked codes, and never an open one", () => {
  const d = build({ vault: vault({ locked: true }) });
  assert.equal(d.locked, true);
  assert.deepEqual(inGroup(d, "enforced").slice(0, 4), ["fees_to_vault", "split_locked", "team_locked", "payout_recipients_fixed"]);
  assert.deepEqual(inGroup(d, "creator_can"), []);
  assert.equal(fact(d, "split_locked")!.values.holdForfeited, false);
  assert.equal(fact(d, "split_locked")!.values.heldExpiredSlots, null);
  assert.deepEqual(fact(d, "team_locked")!.values, { members: 1, heldExpiredSlots: null });
});

test("detached: the vault says pump.fun stopped feeding it and stops saying fees arrive", () => {
  const d = build({ vault: vault({ locked: true, detachedAt: BigInt(NOW - 100) }) });
  assert.equal(d.state, "detached");
  assert.ok(!has(d, "fees_to_vault") && !has(d, "pump_sets_fee"));
  assert.deepEqual(fact(d, "detached"), { group: "pumpfun", code: "detached", values: { at: NOW - 100 } });
  // what it already holds is still paid out under the same rules
  assert.ok(has(d, "split_locked") && has(d, "cranks_open"));
});

test("a custom pair prints pump.fun's fee rate line, a SOL or USDC coin does not", () => {
  const custom = build({ vault: vault({ quote: { kind: sdk.QUOTE_CONTROL, mint: key(), tokenProgram: key() } as DisclosureVault["quote"], quoteDecimals: 6, pumpCreatorFeeBpsAtLaunch: 30 }) });
  assert.deepEqual(fact(custom, "pump_fee_rate_custom_pair")!.values, { bpsAtLaunch: 30 });
  assert.equal(fact(custom, "buyback_limits")!.values.quoteKind, sdk.QUOTE_CONTROL);
  for (const kind of [sdk.QUOTE_SOL, sdk.QUOTE_USDC]) {
    assert.ok(!has(build({ vault: vault({ quote: { kind, mint: key(), tokenProgram: key() } as DisclosureVault["quote"] }) }), "pump_fee_rate_custom_pair"));
  }
});

test("milestones, the reserve and its deadline", () => {
  const none = build();
  assert.ok(!has(none, "milestones_fixed") && !has(none, "readings_cranked") && !has(none, "reserve_deadline") && !has(none, "reserve_deadline_open"));

  const R = split(4_000, 3_000, 2_000, 1_000);
  const open = build({ vault: vault({ hasMilestones: true, splits: [R, R], reserveDeadlineTs: BigInt(NOW + 90 * DAY) }), milestones: { count: 3 } });
  assert.deepEqual(fact(open, "milestones_fixed")!.values, { count: 3 });
  assert.equal(fact(open, "readings_cranked")!.group, "needs_crank");
  assert.deepEqual(fact(open, "reserve_deadline")!.values, { ts: NOW + 90 * DAY });
  assert.deepEqual(fact(open, "reserve_deadline_open")!.values, { ts: NOW + 90 * DAY });

  const locked = build({ vault: vault({ locked: true, hasMilestones: true, splits: [R, R], reserveDeadlineTs: BigInt(NOW + 90 * DAY) }), milestones: { count: 3 } });
  assert.ok(has(locked, "reserve_deadline") && !has(locked, "reserve_deadline_open"));

  // a reserve share with no deadline yet: nothing is promised, and the creator can still set one
  const noDeadline = build({ vault: vault({ splits: [R, R] }) });
  assert.ok(!has(noDeadline, "reserve_deadline"));
  assert.deepEqual(fact(noDeadline, "reserve_deadline_open")!.values, { ts: null });
});

test("two different splits print the second-split line, two equal ones do not", () => {
  assert.ok(!has(build(), "second_split"));
  const d = build({ vault: vault({ splits: [S, split(6_000, 2_000, 2_000)], graduated: true }) });
  assert.deepEqual(fact(d, "second_split")!.values, { graduated: true });
});

test("the dev lock: none, a deposit waiting, a lock, holder shares, the clock from graduation", () => {
  assert.ok(has(build(), "dev_lock_none"));

  const waiting = build({ vault: vault({ devBuyPendingAmount: 1_000_000_000n, devCliffSecs: 100n, devVestingSecs: 200n }) });
  assert.deepEqual(fact(waiting, "dev_buy_pending")!.values, { amount: "1000000000", quoteKind: 0, quoteDecimals: 9 });
  assert.deepEqual(fact(waiting, "dev_schedule_fixed")!.values, { cliffSecs: 100, vestingSecs: 200 });
  assert.ok(!has(waiting, "dev_lock") && !has(waiting, "dev_lock_none"));

  const lock = vault({ devBuyDone: true, devLockedTokens: 20_000_000_000_000n, devReleasedTokens: 5n, devCliffSecs: 100n, devVestingSecs: 200n, devLockStartTs: BigInt(NOW - 50) });
  const locked = build({ vault: lock });
  // 2e13 of 1e15 is 2% of the supply
  assert.deepEqual(fact(locked, "dev_lock")!.values, { tokens: "20000000000000", supplyBps: 200, released: "5" });
  assert.ok(!has(locked, "dev_holder_share") && !has(locked, "vest_from_graduation") && !has(locked, "dev_lock_none"));

  const shares = build({ vault: { ...lock, devHasShares: true, devHolderAllocTokens: 5_000_000_000_000n, hasMilestones: true }, milestones: { count: 2 } });
  assert.deepEqual(fact(shares, "dev_holder_share")!.values, { tokens: "5000000000000", bps: 2_500 });
  // the allocation is a sum of rounded-down shares: one base unit short of 10% still reads as 10%
  const short = build({ vault: { ...lock, devLockedTokens: 3_520_918_711_317n, devHasShares: true, devHolderAllocTokens: 352_091_871_131n, hasMilestones: true }, milestones: { count: 1 } });
  assert.equal(fact(short, "dev_holder_share")!.values.bps, 1_000);

  const grad = build({ vault: { ...lock, devVestStart: sdk.DEV_VEST_START.graduation } });
  assert.deepEqual(fact(grad, "vest_from_graduation")!.values, { graduated: false, startedAt: null });
  const gradDone = build({ vault: { ...lock, devVestStart: sdk.DEV_VEST_START.graduation, graduated: true, graduatedAt: BigInt(NOW - 9) } });
  assert.deepEqual(fact(gradDone, "vest_from_graduation")!.values, { graduated: true, startedAt: NOW - 9 });
});

test("loyalty weighting prints the secret sampling line", () => {
  assert.ok(!has(build(), "sampling_secret"));
  assert.equal(fact(build({ vault: vault({ loyaltyMode: 1 }) }), "sampling_secret")!.group, "needs_operator");
});

test("the stall rule: off, on with its limits, the dev burn line, and what the creator can still do", () => {
  const off = build();
  assert.ok(has(off, "stall_off") && !has(off, "stall_on") && !has(off, "stall_open") && !has(off, "stall_dev_burn"));

  // on, with nothing due yet: the floor is printed, no release time
  const on = build({ vault: vault({ rewardsStallSecs: 30 * DAY }) });
  assert.deepEqual(fact(on, "stall_on"), {
    group: "enforced", code: "stall_on",
    values: { secs: 30 * DAY, floor: sdk.REWARDS_STALL_FLOOR_LAMPORTS.toString(), quoteKind: 0, quoteDecimals: 9, dueSince: null, releaseAt: null },
  });
  assert.deepEqual(fact(on, "stall_open"), { group: "creator_can", code: "stall_open", values: { secs: 30 * DAY } });
  assert.ok(!has(on, "stall_off") && !has(on, "stall_dev_burn"));

  // due, and above the floor: the release time is `rewardsDueSince` plus the period, nothing else
  const due = build({ vault: vault({ locked: true, rewardsStallSecs: 30 * DAY, rewardsDueSince: BigInt(NOW - DAY), rewardsAmount: 60_000_000n }) });
  assert.equal(fact(due, "stall_on")!.values.dueSince, NOW - DAY);
  assert.equal(fact(due, "stall_on")!.values.releaseAt, NOW + 29 * DAY);
  assert.ok(!has(due, "stall_open"), "a locked vault's stall rule cannot be changed");
  // under the floor the clock does not run at all
  const crumbs = build({ vault: vault({ rewardsStallSecs: 30 * DAY, rewardsDueSince: BigInt(NOW - DAY), rewardsAmount: 49_999_999n }) });
  assert.equal(fact(crumbs, "stall_on")!.values.releaseAt, null);
  // a token quote's floor comes from the seed
  const usdc = build({ vault: vault({ rewardsStallSecs: 30 * DAY, quote: { kind: sdk.QUOTE_USDC, mint: sdk.USDC_MINT, tokenProgram: key() } as DisclosureVault["quote"], quoteDecimals: 6, seed: 6_000_000n }) });
  assert.equal(fact(usdc, "stall_on")!.values.floor, "10000");

  // with dev shares the same rule burns a fired tranche nobody shared out
  const dev = build({ vault: vault({ rewardsStallSecs: 30 * DAY, devHasShares: true, devBuyDone: true, devLockedTokens: 100n, devHolderAllocTokens: 25n, hasMilestones: true }), milestones: { count: 1 } });
  assert.deepEqual(fact(dev, "stall_dev_burn")!.values, { secs: 30 * DAY });

  // no holder share and no dev shares: there is nothing that could stall, so neither line
  const noRewards = build({ vault: vault({ splits: [split(8_000, 0, 2_000), split(8_000, 0, 2_000)] }) });
  assert.ok(!has(noRewards, "stall_off") && !has(noRewards, "stall_on") && !has(noRewards, "reward_lists_trusted") && !has(noRewards, "rewards_not_promised") && !has(noRewards, "not_pump_holder_rewards"));
});

test("the early rule: the number is enforced, applying it needs our operator", () => {
  assert.ok(!has(build(), "early_rule") && !has(build(), "early_rule_operator"));
  const d = build({ vault: vault({ sniperWindowSlots: 10 }) });
  assert.deepEqual(fact(d, "early_rule"), { group: "enforced", code: "early_rule", values: { slots: 10 } });
  assert.deepEqual(fact(d, "early_rule_operator"), { group: "needs_operator", code: "early_rule_operator", values: { slots: 10 } });
});

test("the upgrade key: set, none, and could not be read", () => {
  const authority = key().toBase58();
  const set = build({ upgradeAuthority: authority, keyKinds: { [authority]: "wallet" } });
  assert.deepEqual(fact(set, "upgradeable")!.values, { authority, authorityKnown: true });
  assert.deepEqual(keyRow(set, "upgrade_authority"), { role: "upgrade_authority", address: authority, kind: "wallet", sameAs: [], effectiveAt: null, teamIndex: null, teamBps: null, held: null });

  const none = build({ upgradeAuthority: null });
  assert.ok(has(none, "immutable") && !has(none, "upgradeable"));
  assert.deepEqual(keyRow(none, "upgrade_authority")!.address, null);
  assert.equal(keyRow(none, "upgrade_authority")!.kind, "none");

  // unreadable is never presented as immutable
  const unknown = build({ upgradeAuthority: undefined });
  assert.ok(!has(unknown, "immutable"));
  assert.deepEqual(fact(unknown, "upgradeable")!.values, { authority: null, authorityKnown: false });
  assert.equal(keyRow(unknown, "upgrade_authority"), undefined);
});

test("a pending rewards key is shown with the time it can take effect, a pending admin gets a row", () => {
  assert.ok(!has(build(), "rewards_key_pending"));
  assert.equal(keyRow(build(), "pending_rewards_authority"), undefined);
  assert.equal(keyRow(build(), "pending_admin"), undefined);

  const next = key();
  const nextAdmin = key();
  const d = build({ platform: platform({ pendingRewardsAuthority: next, rewardsAuthorityEffectiveAt: BigInt(NOW + 2 * DAY), pendingAdmin: nextAdmin }) });
  assert.deepEqual(fact(d, "rewards_key_pending")!.values, { address: next.toBase58(), effectiveAt: NOW + 2 * DAY });
  assert.equal(keyRow(d, "pending_rewards_authority")!.effectiveAt, NOW + 2 * DAY);
  assert.equal(keyRow(d, "pending_rewards_authority")!.address, next.toBase58());
  assert.equal(keyRow(d, "pending_admin")!.address, nextAdmin.toBase58());
});

test("key rows: kinds from the classification, and one address holding several roles is said so", () => {
  const one = key();
  const p = platform({ admin: one, treasury: one });
  const team = [{ wallet: one, bps: 4_000, owed: 0n }, { wallet: key(), bps: 6_000, owed: 0n }];
  const d = build({
    platform: p,
    vault: vault({ authority: one, team }),
    upgradeAuthority: one.toBase58(),
    keyKinds: { [one.toBase58()]: "program_account", [p.guardian.toBase58()]: "wallet", [team[1]!.wallet.toBase58()]: "program" },
  });
  assert.deepEqual(keyRow(d, "admin")!.sameAs, ["upgrade_authority", "treasury", "launcher", "team"]);
  assert.deepEqual(keyRow(d, "upgrade_authority")!.sameAs, ["admin", "treasury", "launcher", "team"]);
  assert.deepEqual(keyRow(d, "team", 0)!.sameAs, ["upgrade_authority", "admin", "treasury", "launcher"]);
  assert.deepEqual(keyRow(d, "guardian")!.sameAs, []);
  assert.equal(keyRow(d, "admin")!.kind, "program_account");
  assert.equal(keyRow(d, "guardian")!.kind, "wallet");
  assert.equal(keyRow(d, "team", 1)!.kind, "program");
  // an address nobody classified reads as "no account on chain", never as a wallet
  assert.equal(keyRow(d, "rewards_authority")!.kind, "missing");
  assert.deepEqual([keyRow(d, "team", 0)!.teamBps, keyRow(d, "team", 1)!.teamBps], [4_000, 6_000]);
  assert.deepEqual(d.keys.map((k) => k.role), ["upgrade_authority", "admin", "guardian", "rewards_authority", "treasury", "launcher", "creator_wallet", "team", "team"]);
});

// ---- R3: nothing "permanent" while something can still move --------------------------

test("a hold that has not ended replaces the locked-split sentence, and a forfeit states the final result", () => {
  const end = BigInt(NOW + 5 * DAY);
  const commitBy = NOW + 5 * DAY + sdk.TRIAL_COMMIT_WINDOW_SECS;
  const running = build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.running, trialEndTs: end, trialEscrowAmount: 777n }) });
  for (const c of sdk.PERMANENT_CODES) assert.ok(!has(running, c), `${c} while a hold runs`);
  assert.equal(fact(running, "split_locked_except_hold")!.values.endTs, NOW + 5 * DAY);
  assert.equal(fact(running, "split_locked_except_hold")!.values.commitByTs, commitBy);
  assert.equal(fact(running, "split_locked_except_hold")!.values.curveCreatorBps, 2_000);
  assert.deepEqual(fact(running, "trial_running")!.values, { secs: 7 * DAY, endTs: NOW + 5 * DAY, commitByTs: commitBy, held: "777" });

  // the hold ended and the creator has not collected yet: still not permanent
  const window = build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.running, trialEndTs: BigInt(NOW - DAY) }) });
  assert.ok(has(window, "trial_commit_window") && has(window, "split_locked_except_hold"));
  for (const c of sdk.PERMANENT_CODES) assert.ok(!has(window, c));

  // past the collect window but nobody has settled it: the chain still says "running"
  const stale = build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.running, trialEndTs: BigInt(NOW - 30 * DAY) }) });
  assert.equal(fact(stale, "trial_forfeited")!.values.settled, false);
  assert.equal(fact(stale, "trial_forfeited")!.values.reason, "lapsed");
  for (const c of sdk.PERMANENT_CODES) assert.ok(!has(stale, c));

  // collected: the plain sentences are true again
  const collected = build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.collected, trialEndTs: BigInt(NOW - DAY) }) });
  assert.ok(has(collected, "trial_committed") && has(collected, "split_locked") && has(collected, "team_locked") && has(collected, "payout_recipients_fixed"));
  assert.equal(fact(collected, "split_locked")!.values.holdForfeited, false);

  // forfeited either way: the split sentence says where the creator share now goes
  for (const [state, reason] of [[sdk.TRIAL_STATE.walked, "walked"], [sdk.TRIAL_STATE.lapsed, "lapsed"]] as const) {
    const d = build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: state, trialEndTs: BigInt(NOW - 30 * DAY) }) });
    assert.equal(fact(d, "split_locked")!.values.holdForfeited, true);
    assert.deepEqual([fact(d, "trial_forfeited")!.values.reason, fact(d, "trial_forfeited")!.values.settled], [reason, true]);
    assert.ok(!has(d, "split_locked_except_hold"));
  }

  // an unlocked vault with a hold: open codes only, and still no payout sentence
  const unlocked = build({ vault: vault({ trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.running, trialEndTs: end }) });
  assert.ok(has(unlocked, "split_open") && has(unlocked, "trial_running"));
  assert.ok(!has(unlocked, "split_locked_except_hold") && !has(unlocked, "payout_recipients_fixed"));
});

test("an open held share replaces the locked-team sentence, and a claim or an expiry states the final result", () => {
  const open = heldTeam("open");
  const d = build({ vault: vault({ locked: true, team: open.team }), heldShares: [open.share] });
  for (const c of sdk.PERMANENT_CODES) assert.ok(!has(d, c), `${c} while a held share is open`);
  assert.deepEqual(fact(d, "team_locked_except_held"), {
    group: "enforced", code: "team_locked_except_held",
    values: { slot: 1, bps: 4_000, deadlineTs: NOW + 60 * DAY, members: 2 },
  });
  // held shares are never listed under "enforced"
  assert.deepEqual(fact(d, "held_share_open"), { group: "needs_operator", code: "held_share_open", values: { slot: 1, bps: 4_000, deadlineTs: NOW + 60 * DAY } });
  assert.equal(keyRow(d, "team", 1)!.held, "open");
  assert.equal(keyRow(d, "team", 0)!.held, null);
  assert.ok(!has(d, "split_locked_except_hold"), "that sentence is about a hold, and there is none");

  // the deadline has passed but nobody sent expire_held_share: it is still open on chain
  const late = heldTeam("open", 1, BigInt(NOW - DAY));
  const lateD = build({ vault: vault({ locked: true, team: late.team }), heldShares: [late.share] });
  assert.ok(has(lateD, "held_share_open") && !has(lateD, "team_locked"));

  const claimed = heldTeam("claimed");
  const c = build({ vault: vault({ locked: true, team: claimed.team }), heldShares: [claimed.share] });
  assert.ok(has(c, "split_locked") && has(c, "team_locked") && has(c, "payout_recipients_fixed"));
  assert.equal(fact(c, "held_share_claimed")!.values.wallet, claimed.team[1]!.wallet.toBase58());
  assert.equal(fact(c, "held_share_claimed")!.group, "needs_operator");
  assert.equal(keyRow(c, "team", 1)!.held, "claimed");

  const expired = heldTeam("expired");
  const e = build({ vault: vault({ locked: true, team: expired.team, heldExpired: expired.heldExpired }), heldShares: [expired.share] });
  assert.equal(fact(e, "team_locked")!.values.heldExpiredSlots, "1");
  assert.equal(fact(e, "split_locked")!.values.heldExpiredSlots, "1");
  assert.equal(fact(e, "held_share_expired")!.group, "needs_operator");
  assert.equal(keyRow(e, "team", 1)!.held, "expired");
  // the vault's own bit is enough: the HeldShare account may have been closed since
  const closed = build({ vault: vault({ locked: true, team: expired.team, heldExpired: expired.heldExpired }), heldShares: [] });
  assert.deepEqual(fact(closed, "held_share_expired")!.values, { slot: 1, bps: 4_000, deadlineTs: null });

  // unlocked: the creator can change the team, but not a held slot
  const u = build({ vault: vault({ team: open.team }), heldShares: [open.share] });
  assert.equal(fact(u, "team_open")!.values.fixedSlots, "1");
  assert.ok(!has(u, "team_locked_except_held") && !has(u, "payout_recipients_fixed"));

  // a HeldShare that was registered and then left off the team says nothing about the slot
  const stray = build({ vault: vault({ locked: true }), heldShares: [{ ...open.share, slot: 0, address: sdk.heldSharePda(PROGRAM, MINT, 0) }] });
  assert.ok(has(stray, "team_locked") && !has(stray, "held_share_open"));
  assert.equal(keyRow(stray, "team", 0)!.held, null);
});

test("rule: across every combination, a permanent code needs a locked vault with nothing pending, and open codes need an unlocked one", () => {
  const holds: Partial<DisclosureVault>[] = [
    {},
    { trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.off },
    { trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.running, trialEndTs: BigInt(NOW + DAY) },
    { trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.running, trialEndTs: BigInt(NOW - DAY) },
    { trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.running, trialEndTs: BigInt(NOW - 60 * DAY) },
    { trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.collected, trialEndTs: BigInt(NOW - DAY) },
    { trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.walked, trialEndTs: BigInt(NOW - DAY) },
    { trialSecs: 7 * DAY, trialState: sdk.TRIAL_STATE.lapsed, trialEndTs: BigInt(NOW - DAY) },
  ];
  const helds = [null, "open", "claimed", "expired"] as const;
  let seen = 0;
  for (const active of [true, false]) for (const locked of [true, false]) for (const detached of [false, true]) for (const hold of holds) for (const held of helds) {
    const h = held ? heldTeam(held) : null;
    const v = vault({ active, locked, detachedAt: detached && active ? 5n : 0n, ...hold, ...(h ? { team: h.team, heldExpired: h.heldExpired } : {}) });
    const d = build({ vault: v, heldShares: h ? [h.share] : [] });
    const cs = codes(d);
    const label = JSON.stringify({ active, locked, detached, trialState: v.trialState, trialSecs: v.trialSecs, held });
    const holdPending = v.trialSecs > 0 && (v.trialState === 0 || v.trialState === 1);
    const pending = holdPending || held === "open";
    const permanent = cs.filter((c) => sdk.PERMANENT_CODES.includes(c));
    const lockedCodes = cs.filter((c) => /_locked/.test(c));
    const openCodes = cs.filter((c) => /_open$/.test(c) && !c.startsWith("held_share") && c !== "cranks_open");
    if (pending) assert.deepEqual(permanent, [], `a permanent code while something is pending: ${label}`);
    if (!locked) assert.deepEqual(lockedCodes, [], `a locked code on an unlocked vault: ${label}`);
    if (locked) assert.deepEqual(openCodes, [], `an open code on a locked vault: ${label}`);
    if (!active) assert.deepEqual([...lockedCodes, ...openCodes, ...permanent], [], `a rule code on an unbound vault: ${label}`);
    if (active && locked && !pending) assert.deepEqual(permanent, ["split_locked", "team_locked", "payout_recipients_fixed"], label);
    if (active && locked && holdPending) assert.ok(cs.includes("split_locked_except_hold"), label);
    if (active && locked && held === "open") assert.ok(cs.includes("team_locked_except_held"), label);
    // held shares are never in the "enforced" group
    assert.ok(!d.facts.some((f) => f.code.startsWith("held_share") && f.group !== "needs_operator"), label);
    assert.equal(d.locked, locked);
    seen++;
  }
  assert.equal(seen, 2 * 2 * 2 * holds.length * helds.length);
});

// ---- R2: the keeper row is computed ---------------------------------------------------

test("keeper: the same key as the rewards key, a wallet with no role, and a wallet that holds another role", () => {
  const p = platform();
  const rewards = p.rewardsAuthority.toBase58();

  // not known (a chain-only read): no row, no claim either way
  const unknown = build({ platform: p });
  assert.equal(keyRow(unknown, "keeper"), undefined);
  assert.ok(has(unknown, "keeper_unknown") && !has(unknown, "keeper_signs_rewards") && !has(unknown, "keeper_no_role"));

  // case 1: our keeper sends with the rewards key
  const same = build({ platform: p, keeper: { address: rewards, lastOkAt: NOW - 30 }, keyKinds: { [rewards]: "wallet" } });
  assert.deepEqual(fact(same, "keeper_signs_rewards"), { group: "needs_operator", code: "keeper_signs_rewards", values: { address: rewards } });
  assert.ok(!has(same, "keeper_no_role"), "a keeper that signs with the rewards key holds a role");
  assert.deepEqual(keyRow(same, "keeper"), { role: "keeper", address: rewards, kind: "wallet", sameAs: ["rewards_authority"], effectiveAt: null, teamIndex: null, teamBps: null, held: null });
  assert.deepEqual(keyRow(same, "rewards_authority")!.sameAs, ["keeper"]);

  // case 2: a separate fee wallet
  const feeWallet = key().toBase58();
  const other = build({ platform: p, keeper: { address: feeWallet, lastOkAt: NOW - 30 } });
  assert.deepEqual(fact(other, "keeper_no_role"), { group: "needs_operator", code: "keeper_no_role", values: { address: feeWallet } });
  assert.ok(!has(other, "keeper_signs_rewards"));
  assert.deepEqual(keyRow(other, "keeper")!.sameAs, []);

  // a fee wallet that is the admin, the guardian, the upgrade key or a pending key holds a role: never "no role"
  const upgrade = key().toBase58();
  const pending = key();
  const p2 = platform({ pendingRewardsAuthority: pending, pendingAdmin: key() });
  for (const [address, role] of [
    [p2.admin.toBase58(), "admin"],
    [p2.guardian.toBase58(), "guardian"],
    [upgrade, "upgrade_authority"],
    [pending.toBase58(), "pending_rewards_authority"],
    [p2.pendingAdmin.toBase58(), "pending_admin"],
  ] as const) {
    const d = build({ platform: p2, upgradeAuthority: upgrade, keeper: { address, lastOkAt: NOW } });
    assert.ok(!has(d, "keeper_no_role") && !has(d, "keeper_signs_rewards"), role);
    assert.deepEqual(keyRow(d, "keeper")!.sameAs, [role]);
  }
});

test("keeper heartbeat: seen, silent after the threshold, and unknown without a time", () => {
  const address = key().toBase58();
  assert.deepEqual(fact(build({ keeper: { address, lastOkAt: NOW - 60 } }), "keeper_seen"), { group: "needs_crank", code: "keeper_seen", values: { lastOkAt: NOW - 60 } });
  assert.ok(has(build({ keeper: { address, lastOkAt: NOW - sdk.KEEPER_SILENT_SECS } }), "keeper_seen"), "exactly at the threshold is still seen");
  assert.deepEqual(fact(build({ keeper: { address, lastOkAt: NOW - sdk.KEEPER_SILENT_SECS - 1 } }), "keeper_silent")!.values, { lastOkAt: NOW - sdk.KEEPER_SILENT_SECS - 1 });
  assert.ok(has(build({ keeper: { address, lastOkAt: NOW - 100 }, keeperSilentSecs: 50 }), "keeper_silent"));
  const never = build({ keeper: { address, lastOkAt: null } });
  assert.ok(has(never, "keeper_unknown") && has(never, "keeper_no_role"), "a wallet is known even when no task has finished yet");
  // exactly one heartbeat fact, always
  for (const d of [build(), never, build({ keeper: { address: null, lastOkAt: NOW } })]) assert.equal(codes(d).filter((c) => c === "keeper_seen" || c === "keeper_silent" || c === "keeper_unknown").length, 1);
});

// ---- R10: the round files -------------------------------------------------------------

test("reward files are called public only when the latest round's file is published", () => {
  const pub = build({ rewardFilesPublished: true });
  assert.ok(has(pub, "reward_files_public") && !has(pub, "reward_files_not_published"));
  for (const v of [false, null, undefined]) {
    const d = build({ rewardFilesPublished: v });
    assert.ok(has(d, "reward_files_not_published") && !has(d, "reward_files_public"), String(v));
  }
  // no holder rewards at all: neither line
  const none = build({ rewardFilesPublished: true, vault: vault({ splits: [split(8_000, 0, 2_000), split(8_000, 0, 2_000)] }) });
  assert.ok(!has(none, "reward_files_public") && !has(none, "reward_files_not_published"));
  // an unbound vault promises nothing about rounds
  assert.ok(!has(build({ rewardFilesPublished: true, vault: vault({ active: false }) }), "reward_files_public"));
});

test("reward limits carry the program's own numbers", () => {
  assert.deepEqual(fact(build(), "reward_limits")!.values, { claimDelaySecs: sdk.REWARDS_CLAIM_DELAY_SECS, maxBucketBps: 5_000, minClaimWindowSecs: 259_200 });
  assert.equal(fact(build(), "admin_powers")!.values.maxPlatformFeeBps, sdk.MAX_PLATFORM_FEE_BPS);
  assert.equal(fact(build(), "guardian_powers")!.values.rewardsKeyTimelockSecs, sdk.REWARDS_AUTHORITY_TIMELOCK_SECS);
});

test("the audit and network lines", () => {
  assert.ok(has(build(), "not_audited") && has(build(), "preview_network"));
  assert.deepEqual(fact(build({ cluster: "localnet" }), "preview_network")!.values, { cluster: "localnet" });
  // the caller says whether the money is test money; the cluster's name decides nothing
  assert.ok(!has(build({ preview: false }), "preview_network"));
  assert.ok(has(build({ cluster: "mainnet", preview: true }), "preview_network"));
  assert.ok(!has(build({ audited: true }), "not_audited"));
});

// ---- the code lists -------------------------------------------------------------------

test("the code lists are complete, and every code can be produced", () => {
  assert.equal(new Set(sdk.FACT_CODES).size, sdk.FACT_CODES.length);
  assert.equal(new Set(sdk.KEY_ROLES).size, sdk.KEY_ROLES.length);
  // the lists against the union types: a code missing from either side fails to compile here
  const allCodes: Record<FactCode, true> = Object.fromEntries(sdk.FACT_CODES.map((c) => [c, true])) as Record<FactCode, true>;
  const allRoles: Record<KeyRole, true> = Object.fromEntries(sdk.KEY_ROLES.map((c) => [c, true])) as Record<KeyRole, true>;
  // and against the source text of the unions, which a cast cannot fool
  const src = fs.readFileSync(new URL("../src/disclosure.ts", import.meta.url), "utf8");
  const union = (name: string) => [...src.slice(src.indexOf(`export type ${name} =`), src.indexOf(";", src.indexOf(`export type ${name} =`))).matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]!);
  assert.deepEqual([...sdk.FACT_CODES].sort(), union("FactCode").sort());
  assert.deepEqual([...sdk.KEY_ROLES].sort(), union("KeyRole").sort());
  assert.deepEqual([...sdk.FACT_GROUPS].sort(), union("FactGroup").sort());
  assert.equal(Object.keys(allCodes).length, sdk.FACT_CODES.length);
  assert.equal(Object.keys(allRoles).length, sdk.KEY_ROLES.length);
  for (const c of [...sdk.PERMANENT_CODES, ...sdk.OFFCHAIN_CODES]) assert.ok(sdk.FACT_CODES.includes(c), c);

  // every code is reachable: a code no input can produce would be a sentence nobody can check
  const open = heldTeam("open");
  const claimed = heldTeam("claimed");
  const expired = heldTeam("expired");
  const R = split(4_000, 3_000, 2_000, 1_000);
  const lock = { devBuyDone: true, devLockedTokens: 100n, devHolderAllocTokens: 25n, devHasShares: true, hasMilestones: true, devVestStart: 1 };
  const rewards = key();
  const many: Disclosure[] = [
    build(),
    build({ vault: vault({ active: false, trialSecs: 7 * DAY }) }),
    build({ vault: vault({ locked: true, detachedAt: 9n }), upgradeAuthority: null, rewardFilesPublished: true }),
    build({ vault: vault({ ...lock, splits: [R, split(5_000, 2_000, 2_000, 1_000)], reserveDeadlineTs: 99n, rewardsStallSecs: 30 * DAY, sniperWindowSlots: 10, loyaltyMode: 1 }), milestones: { count: 2 } }),
    build({ vault: vault({ devBuyPendingAmount: 5n, quote: { kind: sdk.QUOTE_PUMP_COIN, mint: key(), tokenProgram: key() } as DisclosureVault["quote"] }) }),
    build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: 1, trialEndTs: BigInt(NOW + 5) }) }),
    build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: 1, trialEndTs: BigInt(NOW - 5) }) }),
    build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: 2 }) }),
    build({ vault: vault({ locked: true, trialSecs: 7 * DAY, trialState: 3 }) }),
    build({ vault: vault({ locked: true, team: open.team }), heldShares: [open.share] }),
    build({ vault: vault({ locked: true, team: claimed.team }), heldShares: [claimed.share] }),
    build({ vault: vault({ locked: true, team: expired.team, heldExpired: expired.heldExpired }), heldShares: [expired.share] }),
    build({ platform: platform({ rewardsAuthority: rewards, pendingRewardsAuthority: key(), pendingAdmin: key() }), keeper: { address: rewards.toBase58(), lastOkAt: NOW } }),
    build({ keeper: { address: key().toBase58(), lastOkAt: NOW - 10 * DAY } }),
  ];
  const produced = new Set(many.flatMap(codes));
  assert.deepEqual(sdk.FACT_CODES.filter((c) => !produced.has(c)), []);
  const roles = new Set(many.flatMap((d) => d.keys.map((k) => k.role)));
  assert.deepEqual(sdk.KEY_ROLES.filter((r) => !roles.has(r)), []);

  // the JSON is stable: plain values only, no bigint, no key objects, and it survives a round trip
  for (const d of many) {
    assert.equal(d.schema, 1);
    for (const f of d.facts) {
      assert.ok(sdk.FACT_GROUPS.includes(f.group));
      for (const [k, v] of Object.entries(f.values)) assert.ok(v === null || ["string", "number", "boolean"].includes(typeof v), `${f.code}.${k}`);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
    // one group per code, always
    for (const c of codes(d)) assert.equal(new Set(d.facts.filter((f) => f.code === c).map((f) => f.group)).size, 1, c);
  }
  // a code always lands in the same group, whatever the coin
  const groupOf = new Map<FactCode, string>();
  for (const f of many.flatMap((d) => d.facts)) {
    assert.equal(groupOf.get(f.code) ?? f.group, f.group, f.code);
    groupOf.set(f.code, f.group);
  }
});

test("buildDisclosure is pure: the same input twice gives the same panel, and the input is not touched", () => {
  const i = input({ vault: vault({ locked: true }), keeper: { address: key().toBase58(), lastOkAt: NOW } });
  const frozen = JSON.stringify(i, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
  assert.deepEqual(sdk.buildDisclosure(i), sdk.buildDisclosure(i));
  assert.equal(JSON.stringify(i, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)), frozen);
  assert.equal(sdk.buildDisclosure(i).readAt, NOW);
  assert.equal(sdk.buildDisclosure(i).programId, PROGRAM.toBase58());
  assert.equal(sdk.buildDisclosure(i).mint, MINT.toBase58());
});

// ---- R4: every platform-role instruction has a clause ---------------------------------

interface IdlAccount { name: string; signer?: boolean; relations?: string[]; accounts?: IdlAccount[] }
const idl = JSON.parse(fs.readFileSync(new URL("../idl/bop_vault.json", import.meta.url), "utf8")) as { instructions: { name: string; accounts: IdlAccount[] }[] };
const flat = (accounts: IdlAccount[]): IdlAccount[] => accounts.flatMap((a) => (a.accounts ? flat(a.accounts) : [a]));
const signersOf = (name: string) => flat(idl.instructions.find((ix) => ix.name === name)!.accounts).filter((a) => a.signer);

test("every IDL instruction with a platform-role signer has a clause, and nothing else is in the table", () => {
  // A platform role signs when (a) the signer is tied to the platform account
  // (`has_one`), (b) it is the upgrade authority, or (c) the instruction reads
  // the platform account and takes a signer the handler checks itself.
  const NOT_A_ROLE: Record<string, string> = {
    init_vault: "the launcher and the coin's mint keypair sign; the platform account is only read for the fee",
  };
  const expected = new Set<string>();
  for (const ix of idl.instructions) {
    const accounts = flat(ix.accounts);
    const signers = accounts.filter((a) => a.signer);
    const tied = signers.some((a) => a.relations?.includes("platform") || a.name === "upgrade_authority");
    const readsPlatform = accounts.some((a) => a.name === "platform");
    if (tied || (readsPlatform && signers.length > 0 && !(ix.name in NOT_A_ROLE))) expected.add(ix.name);
  }
  assert.deepEqual(Object.keys(sdk.ROLE_INSTRUCTIONS).sort(), [...expected].sort());
  for (const name of Object.keys(NOT_A_ROLE)) assert.ok(idl.instructions.some((ix) => ix.name === name), `${name} left the IDL: drop it from NOT_A_ROLE`);

  // each mapped role really is the signer the IDL names
  const SIGNER_NAME: Record<string, string> = { upgrade_authority: "upgrade_authority", admin: "admin", pending_admin: "pending_admin", guardian: "guardian", rewards_authority: "rewards_authority" };
  for (const [name, clauses] of Object.entries(sdk.ROLE_INSTRUCTIONS)) {
    assert.ok(clauses.length > 0, name);
    const signers = signersOf(name).map((a) => a.name);
    for (const c of clauses) {
      assert.ok(sdk.PLATFORM_ROLES.includes(c.role), `${name}: ${c.role}`);
      // `abandon_samples` takes one signer the handler checks against two roles
      if (name === "abandon_samples") assert.deepEqual(signers, ["signer"]);
      else assert.ok(signers.includes(SIGNER_NAME[c.role]!), `${name} is not signed by ${c.role} (signers: ${signers.join(", ")})`);
    }
  }
  // and the other way round: a signer named after a platform role is never outside the table
  for (const ix of idl.instructions) {
    if (ix.name in sdk.ROLE_INSTRUCTIONS) continue;
    for (const a of flat(ix.accounts)) if (a.signer) assert.ok(!(a.name in SIGNER_NAME), `${ix.name} is signed by ${a.name} and has no clause`);
  }
});

test("the handlers behind the table check the roles the table names", () => {
  // `abandon_samples` is the one instruction whose roles the IDL cannot show.
  const rust = fs.readFileSync(new URL("../../../programs/vault/src/h_milestones.rs", import.meta.url), "utf8");
  const at = rust.indexOf("pub fn abandon_samples");
  assert.ok(at > 0);
  const body = rust.slice(at, rust.indexOf("\npub fn ", at + 10) > 0 ? rust.indexOf("\npub fn ", at + 10) : undefined);
  assert.match(body, /guardian/);
  assert.match(body, /rewards_authority/);
  assert.deepEqual(sdk.ROLE_INSTRUCTIONS.abandon_samples!.map((c) => c.role), ["guardian", "rewards_authority"]);
});

test("version 3 adds no platform power, and the clause lists per role are whole", () => {
  const V3 = ["release_stalled_rewards", "burn_stalled_dev_tokens", "commit_trial", "walk_away", "settle_trial", "register_held_share", "claim_held_share", "expire_held_share", "close_held_share"];
  for (const name of V3) {
    assert.ok(idl.instructions.some((ix) => ix.name === name), `${name} is in the IDL`);
    assert.ok(!(name in sdk.ROLE_INSTRUCTIONS), `${name} must not need a platform key`);
    for (const a of signersOf(name)) assert.ok(!a.relations?.includes("platform"), `${name}: ${a.name}`);
  }

  assert.deepEqual(sdk.roleClauses("upgrade_authority"), ["replace_program", "initialize_platform"]);
  // the admin's list names the minimum claim window and the allowed quote kinds (growth plan 9.4)
  assert.deepEqual(sdk.roleClauses("admin"), ["set_platform_fee", "set_treasury", "set_min_claim_window", "set_allowed_quote_kinds", "propose_admin", "propose_rewards_authority"]);
  assert.deepEqual(sdk.roleClauses("pending_admin"), ["accept_admin"]);
  assert.deepEqual(sdk.roleClauses("guardian"), ["veto_rewards_authority", "replace_guardian", "cancel_reward_round", "cancel_dev_round", "abandon_samples_any_time"]);
  assert.deepEqual(sdk.roleClauses("rewards_authority"), ["abandon_samples_late", "post_reward_round", "post_dev_round", "commit_samples", "reveal_samples", "roll_samples"]);
  // no clause is shared between two roles, so a sentence can never be printed under the wrong key
  const all = sdk.PLATFORM_ROLES.flatMap((r) => sdk.roleClauses(r));
  assert.equal(new Set(all).size, all.length);

  // every field `update_platform` can set has an admin clause
  const types = (JSON.parse(fs.readFileSync(new URL("../idl/bop_vault.json", import.meta.url), "utf8")) as { types: { name: string; type: { fields?: { name: string }[] } }[] }).types;
  const fields = types.find((t) => t.name === "UpdatePlatformArgs")!.type.fields!.map((f) => f.name).sort();
  assert.deepEqual(fields, ["allowed_quote_kinds", "min_claim_window_secs", "new_admin", "platform_fee_bps", "rewards_authority", "treasury"]);
  assert.equal(sdk.ROLE_INSTRUCTIONS.update_platform!.length, fields.length);
});

test("the launcher's list is every instruction the vault's authority signs", () => {
  const expected = idl.instructions.filter((ix) => flat(ix.accounts).some((a) => a.signer && a.name === "authority" && a.relations?.includes("vault"))).map((ix) => ix.name);
  assert.deepEqual([...sdk.LAUNCHER_INSTRUCTIONS].sort(), expected.sort());
});

// ---- reading the chain ----------------------------------------------------------------

function programData(authority: PublicKey | null, slot: bigint, tail = 16): Uint8Array {
  const out = new Uint8Array(45 + tail);
  const view = new DataView(out.buffer);
  view.setUint32(0, 3, true);
  view.setBigUint64(4, slot, true);
  if (authority) {
    out[12] = 1;
    out.set(authority.toBytes(), 13);
  }
  return out;
}

test("decodeProgramData: authority set, authority none, and bytes that are something else", () => {
  const authority = key();
  const set = sdk.decodeProgramData(programData(authority, 123_456_789_012n));
  assert.equal(set!.authority!.toBase58(), authority.toBase58());
  assert.equal(set!.lastDeployedSlot, 123_456_789_012n);
  assert.deepEqual(sdk.decodeProgramData(programData(null, 7n)), { authority: null, lastDeployedSlot: 7n });
  // a view into a larger buffer decodes the same
  const padded = new Uint8Array(100);
  padded.set(programData(authority, 9n, 0), 20);
  assert.equal(sdk.decodeProgramData(padded.subarray(20, 65))!.authority!.toBase58(), authority.toBase58());

  const program = new Uint8Array(36);
  new DataView(program.buffer).setUint32(0, 2, true); // variant 2 is the Program account, not ProgramData
  assert.equal(sdk.decodeProgramData(program), undefined);
  assert.equal(sdk.decodeProgramData(new Uint8Array(4)), undefined);
  const badTag = programData(authority, 1n);
  badTag[12] = 2;
  assert.equal(sdk.decodeProgramData(badTag), undefined);
  assert.equal(sdk.decodeProgramData(programData(authority, 1n).subarray(0, 30)), undefined, "an authority cut short is not read");
});

test("getProgramUpgradeAuthority: reads the ProgramData address, and unreadable is undefined, never null", async () => {
  const authority = key();
  const asked: string[] = [];
  const conn = (info: unknown) => ({ getAccountInfo: async (k: PublicKey) => (asked.push(k.toBase58()), info) }) as never;
  const ok = await sdk.getProgramUpgradeAuthority(conn({ owner: sdk.BPF_UPGRADEABLE_LOADER_ID, data: programData(authority, 55n), executable: false }), PROGRAM);
  assert.equal(ok!.authority!.toBase58(), authority.toBase58());
  assert.equal(ok!.lastDeployedSlot, 55n);
  assert.deepEqual(asked, [sdk.programDataPda(PROGRAM).toBase58()]);
  assert.deepEqual(await sdk.getProgramUpgradeAuthority(conn({ owner: sdk.BPF_UPGRADEABLE_LOADER_ID, data: programData(null, 1n) }), PROGRAM), { authority: null, lastDeployedSlot: 1n });
  assert.equal(await sdk.getProgramUpgradeAuthority(conn(null), PROGRAM), undefined);
  // an account at that address owned by someone else proves nothing
  assert.equal(await sdk.getProgramUpgradeAuthority(conn({ owner: SystemProgram.programId, data: programData(null, 1n) }), PROGRAM), undefined);
});

test("classifyKeys: wallet, program, program account and missing, one batched read", async () => {
  const [wallet, prog, owned, missing] = [key(), key(), key(), key()];
  const table = new Map<string, unknown>([
    [wallet.toBase58(), { owner: SystemProgram.programId, executable: false, data: new Uint8Array(0) }],
    [prog.toBase58(), { owner: sdk.BPF_UPGRADEABLE_LOADER_ID, executable: true, data: new Uint8Array(36) }],
    [owned.toBase58(), { owner: key(), executable: false, data: new Uint8Array(8) }],
  ]);
  let calls = 0;
  const conn = { getMultipleAccountsInfo: async (keys: PublicKey[]) => (calls++, keys.map((k) => table.get(k.toBase58()) ?? null)) } as never;
  const kinds = await sdk.classifyKeys(conn, [wallet, prog, owned, missing, wallet]);
  assert.deepEqual(kinds, { [wallet.toBase58()]: "wallet", [prog.toBase58()]: "program", [owned.toBase58()]: "program_account", [missing.toBase58()]: "missing" });
  assert.equal(calls, 1);
  assert.deepEqual(await sdk.classifyKeys(conn, []), {});
  // more than one RPC page
  calls = 0;
  const lots = Array.from({ length: 205 }, key);
  assert.equal(Object.keys(await sdk.classifyKeys(conn, lots)).length, 205);
  assert.equal(calls, 3);
});

// ---- comparing two reads --------------------------------------------------------------

test("diffDisclosure ignores the read time, the slot and what only the database knows, and reports a changed split", () => {
  const v = vault();
  const p = platform();
  const base = { vault: v, platform: p, upgradeAuthority: key().toBase58() };
  const site = build({ ...base, keeper: { address: p.rewardsAuthority.toBase58(), lastOkAt: NOW - 5 }, rewardFilesPublished: true, slot: 10, now: NOW });
  const chain = build({ ...base, keeper: null, rewardFilesPublished: null, slot: 99, now: NOW + 40 });
  assert.notDeepEqual(site.facts, chain.facts);
  assert.deepEqual(sdk.diffDisclosure(site, chain), []);
  assert.deepEqual(sdk.diffDisclosure(chain, site), []);

  // a changed split is one line
  const changed = build({ ...base, vault: { ...v, splits: [split(6_000, 2_000, 2_000), S] } });
  const diff = sdk.diffDisclosure(site, changed);
  assert.deepEqual(diff.map((d) => d.code).sort(), ["fact:second_split", "fact:split_open"]);
  const line = diff.find((d) => d.code === "fact:split_open")!;
  assert.equal((line.a as sdk.Fact).values.curveBuybackBps, 5_000);
  assert.equal((line.b as sdk.Fact).values.curveBuybackBps, 6_000);
  assert.equal(diff.find((d) => d.code === "fact:second_split")!.a, undefined);

  // locking the rules
  const locked = build({ ...base, vault: { ...v, locked: true } });
  const lockDiff = sdk.diffDisclosure(site, locked).map((d) => d.code).sort();
  assert.deepEqual(lockDiff, ["fact:split_locked", "fact:split_open", "fact:team_locked", "fact:team_open", "locked"]);

  // a rotated key, a detached vault
  const rotated = build({ ...base, platform: { ...p, admin: key() } });
  assert.deepEqual(sdk.diffDisclosure(site, rotated).map((d) => d.code), ["key:admin"]);
  const detached = build({ ...base, vault: { ...v, detachedAt: 5n } });
  assert.ok(sdk.diffDisclosure(site, detached).some((d) => d.code === "state"));

  // per-slot lines are told apart
  const open = heldTeam("open");
  const a = build({ ...base, vault: { ...v, locked: true, team: open.team }, heldShares: [open.share] });
  const b = build({ ...base, vault: { ...v, locked: true, team: open.team }, heldShares: [{ ...open.share, deadlineTs: open.share.deadlineTs + 1n }] });
  assert.deepEqual(sdk.diffDisclosure(a, b).map((d) => d.code).sort(), ["fact:held_share_open#1", "fact:team_locked_except_held#1"]);
  const teamChange = build({ ...base, vault: { ...v, team: [{ wallet: key(), bps: 10_000, owed: 0n }] } });
  assert.deepEqual(sdk.diffDisclosure(site, teamChange).map((d) => d.code), ["key:team#0"]);
});

test("getDisclosure is null for a mint with no vault", async () => {
  // `fetchNullable` asks for one account; nothing answers for this mint
  const conn = {
    getAccountInfo: async () => null,
    getAccountInfoAndContext: async () => ({ context: { slot: 1 }, value: null }),
    getSlot: async () => 77,
  } as never;
  assert.equal(await sdk.getDisclosure(conn, { programId: PROGRAM, mint: key(), cluster: "localnet", preview: true }), null);
});
