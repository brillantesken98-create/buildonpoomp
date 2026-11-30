// The fine print's sentences and its two chain-free builders (lib/disclosure.ts), held to @bop/sdk:
//   - every code, key role and clause the SDK can emit has a sentence, and every sentence prints for every sample;
//   - the panel a form makes (`fromForm`) is the panel the SDK builds for the vault that form launches;
//   - the keeper's rows (`inputFromRows`) give the SDK's own panel back, address for address;
//   - no line says "permanent" or "no way to change" while a hold runs or a held share is open;
//   - the platform fee prints "Fee to confirm" when no fee was read, and the fixed notices are always there.
// Run from apps/web (as `npm test` does).
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { Disclosure, DisclosureHeldShare, DisclosureInput, DisclosureVault, Fact } from "@bop/sdk";
import {
  ALL, CLAUSE_TEXT, EXAMPLE_DISCLOSURE, FACT_CODES, FEE_TO_CONFIRM, FINE, GROUP_LINE, GROUP_ORDER, GROUP_TITLE, KEY_ROLES, KEY_TEXT, KIND_WORDS, MIRROR, NOTICE, NO_ADDRESS, OFFCHAIN_CODES, PREVIEW,
  ROLE_CLAUSES, SAMPLES, SAY_DISCLOSURE, coinAddresses, differenceView, disclosureEnvelope, disclosureError, disclosurePath, factKey, fromForm, inputFromRows, panelView, sayFact, span, unitsOf, wait,
  type CoinDisclosureRow, type DisclosureRows, type SayContext,
} from "../lib/disclosure";
import { BUYBACK_LIMITS, DEFAULT_SPLIT, EMPTY_VALUES, toInput, type FormValues, type LaunchInput } from "../lib/launch";
import { toSdkParams, type SdkParams } from "../lib/launch-extras";

// @bop/sdk is ESM only and this package's tests run as CommonJS, so it is loaded with import() (as lib/chain does).
let sdk: typeof import("@bop/sdk");
before(async () => { sdk = await import("@bop/sdk"); });

const key = () => Keypair.generate().publicKey;
const NOW = 1_800_000_000;
const DAY = 86_400;
const big = (n: number | string) => BigInt(n);
const WALLET = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const OTHER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const CTX: SayContext = { symbol: "BRICK", unit: "SOL", crank: true };
const PROGRAM = key();
const MINT = key();
const linesOf = (d: Disclosure, ctx: SayContext = CTX) => panelView(d, ctx).groups.flatMap((g) => g.lines.map((l) => l.text));
const BAD = /undefined|NaN|\bnull\b|\[object |Invalid Date|1970-01-01/;

// ---- the mirrors -----------------------------------------------------------------------------------------------------
test("the code lists, the clause table and the figures are the SDK's own", () => {
  assert.deepEqual(FACT_CODES, sdk.FACT_CODES);
  assert.deepEqual(KEY_ROLES, sdk.KEY_ROLES);
  assert.deepEqual(OFFCHAIN_CODES, sdk.OFFCHAIN_CODES);
  assert.deepEqual(GROUP_ORDER.filter((g) => g !== "keys"), sdk.FACT_GROUPS);
  assert.deepEqual(Object.keys(ROLE_CLAUSES), sdk.PLATFORM_ROLES);
  for (const role of sdk.PLATFORM_ROLES) assert.deepEqual(ROLE_CLAUSES[role], sdk.roleClauses(role), role);
  assert.equal(MIRROR.maxPlatformFeeBps, sdk.MAX_PLATFORM_FEE_BPS);
  assert.equal(MIRROR.maxBuybackSlippageBps, sdk.MAX_BUYBACK_SLIPPAGE_BPS);
  assert.equal(MIRROR.rewardsClaimDelaySecs, sdk.REWARDS_CLAIM_DELAY_SECS);
  assert.equal(big(MIRROR.maxEpochBucketBps), sdk.MAX_EPOCH_BUCKET_BPS);
  assert.equal(MIRROR.rewardsKeyTimelockSecs, sdk.REWARDS_AUTHORITY_TIMELOCK_SECS);
  assert.equal(MIRROR.minReserveNoticeSecs, sdk.MIN_RESERVE_DEADLINE_SECS);
  assert.equal(MIRROR.trialCommitWindowSecs, sdk.TRIAL_COMMIT_WINDOW_SECS);
  assert.equal(big(MIRROR.stallFloorLamports), sdk.REWARDS_STALL_FLOOR_LAMPORTS);
  assert.equal(NO_ADDRESS, PublicKey.default.toBase58());
});

test("every FactCode, every KeyRole, every KeyKind and every clause a platform key can sign has a sentence", () => {
  for (const code of sdk.FACT_CODES) {
    assert.equal(typeof SAY_DISCLOSURE[code], "function", `no sentence for ${code}`);
    assert.ok(SAMPLES[code]?.length > 0, `no sample values for ${code}`);
    for (const values of SAMPLES[code]) {
      for (const ctx of [CTX, { symbol: null, unit: "USDC", crank: false }]) {
        const line = SAY_DISCLOSURE[code](values, ctx);
        assert.ok(line.length > 20 && /[.]$|Fee to confirm$/.test(line), `${code}: "${line}"`);
        assert.doesNotMatch(line, BAD, code);
      }
    }
  }
  assert.deepEqual(Object.keys(SAY_DISCLOSURE).sort(), [...sdk.FACT_CODES].sort(), "no sentence for a code the SDK does not have");
  for (const role of sdk.KEY_ROLES) {
    const t = KEY_TEXT[role];
    assert.ok(t.name().length > 3, role);
    assert.ok(t.can(undefined, { locked: true }).length > 0 && t.can(undefined, { locked: false }).every((l) => l.length > 10), role);
  }
  for (const kind of ["wallet", "program_account", "program", "missing", "none"] as const) assert.ok(KIND_WORDS[kind].length > 3);
  assert.doesNotMatch(Object.values(KIND_WORDS).join(" "), /multisig/i, "the panel never says multisig: a chain cannot show that");
  // every instruction a platform role signs maps to a clause (the SDK's own test holds that table to the IDL), and every clause has words
  const clauses = new Set(Object.values(sdk.ROLE_INSTRUCTIONS).flat().map((c) => c.clause));
  clauses.add("replace_program");
  assert.deepEqual(Object.keys(CLAUSE_TEXT).sort(), [...clauses].sort());
  for (const [role, list] of Object.entries(ROLE_CLAUSES)) {
    const said = KEY_TEXT[role as keyof typeof ROLE_CLAUSES].can();
    for (const clause of list) assert.ok(said.includes(CLAUSE_TEXT[clause]), `${role} does not say ${clause}`);
  }
  // the limits the plan asks the key text to carry
  assert.match(CLAUSE_TEXT.cancel_reward_round, /until the round expires/);
  assert.match(CLAUSE_TEXT.abandon_samples_any_time, /at any time/);
  assert.match(CLAUSE_TEXT.replace_guardian, /Replace itself/);
  assert.match(KEY_TEXT.admin.can().join(" "), /shortest time a reward round stays open/);
  assert.match(KEY_TEXT.admin.can().join(" "), /kinds of pair/);
});

test("the keeper's row is computed from its roles, never assumed", () => {
  const can = (sameAs: Disclosure["keys"][number]["sameAs"]) => KEY_TEXT.keeper.can({ teamBps: null, held: null, effectiveAt: null, sameAs }).join(" ");
  assert.equal(can(["rewards_authority"]), "Our keeper signs with the rewards key. It posts reward rounds and the holder samples. Everything else it sends, anyone could send.");
  assert.equal(can([]), "Our keeper's fee wallet holds no role. The rewards key is held by the same operator.");
  assert.equal(can(["launcher"]), "Our keeper's fee wallet holds no role. The rewards key is held by the same operator.");
  assert.doesNotMatch(can(["admin"]), /holds no role/);
  assert.equal(SAY_DISCLOSURE.keeper_signs_rewards({}, CTX), can(["rewards_authority"]));
  assert.equal(SAY_DISCLOSURE.keeper_no_role({}, CTX), can([]));
});

test("the sentences the plan fixes are printed word for word", () => {
  const say = (code: keyof typeof SAY_DISCLOSURE, values: Fact["values"] = {}, ctx = CTX) => SAY_DISCLOSURE[code](values, ctx);
  assert.equal(GROUP_TITLE.enforced, "Enforced by the vault program");
  assert.equal(GROUP_LINE.enforcedWhileCode, "All of this holds while the program's code stays the same. See the upgrade key below.");
  assert.equal(say("split_locked_except_hold"), "The split is locked. One thing can still move: if the held fees are forfeited, the creator share goes to buy and burn.");
  assert.equal(say("team_locked_except_held", { slot: 1, deadlineTs: Date.UTC(2027, 0, 31) / 1000 }), "The team list is locked. Slot 2 is held for a claim link and will be set once, or go to buy and burn after 2027-01-31.");
  assert.equal(say("stall_on", { secs: 30 * DAY, floor: "50000000", quoteKind: 0, quoteDecimals: 9 }),
    "If at least 0.05 SOL of rewards are waiting and our rewards key posts no real round for 30 days, anyone can send the waiting amount to buy and burn. It covers a keeper that has stopped, not one that posts bad rounds.");
  assert.equal(say("stall_dev_burn", { secs: 30 * DAY }), "Holder coins from a reached milestone that are not handed out within 30 days are burned by the same rule.");
  assert.equal(GROUP_LINE.stallOperator, "Our operator decides between paying holders and letting it burn.");
  assert.equal(say("reward_files_public"), "Every round's inputs are published so anyone can recompute it.");
  assert.equal(say("reward_files_not_published"), "Round files are not published on this build.");
  assert.match(say("pump_sets_fee"), /this page says so once the binding check has run\.$/);
  const silent = { lastOkAt: Date.UTC(2027, 0, 31, 14, 5) / 1000 };
  assert.equal(say("keeper_silent", silent, { ...CTX, crank: true }), "Our keeper has not checked in since 2027-01-31 14:05 UTC. The vault tab has the buttons.");
  assert.equal(say("keeper_silent", silent, { ...CTX, crank: false }), "Our keeper has not checked in since 2027-01-31 14:05 UTC. Any wallet can send the steps with the SDK.");
  assert.equal(say("not_pump_holder_rewards"), "These rewards come from this coin's vault and have to be claimed here. This is not pump.fun's holder rewards coin type. If pump.fun converts the coin to that type, the vault stops being fed and this page says so.");
  assert.equal(say("early_rule", { slots: 50 }), "The window of 50 slots is stored in the vault and cannot change.");
  assert.equal(say("early_rule_operator", { slots: 50 }), "Leaving early coins out of each round is done by our rewards key. The program cannot check it. The round files show the working.");
  assert.equal(say("trial_not_started", { secs: 14 * DAY }), "The hold has not started. It starts when the vault is bound.");
  assert.match(say("held_share_open", { slot: 0, bps: 2500, deadlineTs: NOW }), /If nobody claims in time it goes to buyback and burn, not to a team wallet\. The creator keeps this link too and could claim it with any wallet\. Nobody checks who claims\.$/);
  assert.match(say("vest_from_graduation", { graduated: false, startedAt: null }), /If the coin never graduates, these tokens stay locked for good\.$/);
  assert.equal(say("preview_network"), "This is a devnet preview. The money here is test money.");
  assert.equal(say("not_audited"), "No audit has been done.");
  assert.equal(NOTICE, "Not affiliated with pump.fun");
  assert.equal(PREVIEW, "devnet preview");
});

test("the platform fee prints Fee to confirm when no fee was read, and the fee when one was", () => {
  assert.equal(FEE_TO_CONFIRM, "Fee to confirm");
  assert.equal(SAY_DISCLOSURE.platform_fee_fixed({ bps: null }, CTX), "Platform fee: Fee to confirm");
  assert.equal(SAY_DISCLOSURE.platform_fee_fixed({}, CTX), "Platform fee: Fee to confirm");
  assert.equal(SAY_DISCLOSURE.platform_fee_fixed({ bps: 100 }, CTX), "The platform fee for this coin was fixed at launch: 1%.");
  assert.equal(SAY_DISCLOSURE.platform_fee_fixed({ bps: 0 }, CTX), "The platform fee for this coin was fixed at launch: 0%.");
  const form = toInput({ ...EMPTY_VALUES, payoutWallet: WALLET });
  const facts = { launcher: WALLET, cluster: "devnet", preview: true, now: NOW };
  assert.ok(linesOf(fromForm(form, { ...facts, platformFeeBps: null })).includes("Platform fee: Fee to confirm"));
  assert.ok(linesOf(fromForm(form, { ...facts, platformFeeBps: 150 })).includes("The platform fee for this coin was fixed at launch: 1.5%."));
  assert.ok(linesOf(EXAMPLE_DISCLOSURE).includes("Platform fee: Fee to confirm"), "the example coin's fee was never read");
  assert.ok(!linesOf(EXAMPLE_DISCLOSURE).some((l) => /fixed at launch: \d/.test(l)));
});

// ---- the form's panel against the SDK's ------------------------------------------------------------------------------
/** The vault a launch of `params` leaves behind once it is bound, as the SDK's reader would hand it over. */
function launchedVault(params: SdkParams, platformFeeBps: number): { vault: DisclosureVault; heldShares: DisclosureHeldShare[]; milestoneCount: number } {
  const split = (s: SdkParams["rules"]["bonding"]) => ({ buybackBps: s.buybackBurnBps, holdersBps: s.holderRewardsBps, creatorBps: s.creatorPayoutBps, reserveBps: s.burnReserveBps });
  const usdc = params.quote.kind === "usdc";
  const heldShares: DisclosureHeldShare[] = [];
  const team = (params.team ?? [{ wallet: params.creatorPayoutWallet, bps: 10_000 }]).map((t, slot) => {
    if (!("held" in t)) return { wallet: new PublicKey(t.wallet), bps: t.bps, owed: big(0) };
    const address = key();
    heldShares.push({ address, slot, status: sdk.HELD_STATUS.open, deadlineTs: big(t.held.deadline), wallet: PublicKey.default, open: true, claimed: false, expired: false });
    return { wallet: address, bps: t.bps, owed: big(0) };
  });
  const items = params.milestones?.items ?? [];
  const devBps = items.reduce((a, m) => a + m.devReleaseBps, 0);
  const locked = big("20000000000000");
  const vault: DisclosureVault = {
    mint: MINT, inbox: sdk.inboxPda(PROGRAM, MINT), authority: new PublicKey(params.launcher), creatorWallet: new PublicKey(params.creatorPayoutWallet),
    locked: params.rules.locked, active: true, detachedAt: big(0), graduated: false, graduatedAt: big(0),
    quote: usdc ? sdk.USDC_QUOTE : sdk.SOL_QUOTE, quoteDecimals: usdc ? 6 : 9, seed: usdc ? big("30000000000") : big("30000000000"), pumpCreatorFeeBpsAtLaunch: 0,
    platformFeeBps, splits: [split(params.rules.bonding), split(params.rules.graduated)], team,
    buybackMaxSpend: params.buyback.maxSpend ?? big("10000000"), buybackMinIntervalSecs: big(params.buyback.minIntervalSeconds), buybackMaxSlippageBps: params.buyback.maxSlippageBps,
    loyaltyMode: params.loyalty ? 1 : 0, reserveDeadlineTs: big(params.reserveDeadline ?? 0), rewardsAmount: big(0),
    devBuyPendingAmount: big(0), devBuyDone: !!params.devBuy, devCliffSecs: big(params.devBuy?.cliffSeconds ?? 0), devVestingSecs: big(params.devBuy?.vestSeconds ?? 0), devLockStartTs: big(params.devBuy ? NOW : 0),
    devLockedTokens: params.devBuy ? locked : big(0), devReleasedTokens: big(0), devHasShares: !!params.devBuy && devBps > 0, devHolderAllocTokens: params.devBuy ? (locked * big(devBps)) / big(10_000) : big(0),
    hasMilestones: items.length > 0,
    rewardsStallSecs: params.rules.rewardsStallSeconds ?? 0, rewardsDueSince: big(0), sniperWindowSlots: params.earlyRule?.windowSlots ?? 0, devVestStart: params.devBuy?.vestStart === "graduation" ? 1 : 0,
    trialSecs: params.trial?.seconds ?? 0, trialState: params.trial ? sdk.TRIAL_STATE.running : sdk.TRIAL_STATE.off, trialEndTs: big(params.trial ? NOW + params.trial.seconds : 0), trialEscrowAmount: big(0), heldExpired: 0,
  };
  return { vault, heldShares, milestoneCount: items.length };
}
function platformOf() {
  return { admin: key(), pendingAdmin: PublicKey.default, guardian: key(), treasury: key(), rewardsAuthority: key(), pendingRewardsAuthority: PublicKey.default, rewardsAuthorityEffectiveAt: big(0), platformFeeBps: 100, minClaimWindowSecs: big(259_200), allowedQuoteKinds: 0b1111 };
}
/** The SDK's panel for the coin this form launches, on a program whose upgrade key was read. */
function launched(input: LaunchInput, feeBps = 100): Disclosure {
  const held = (input.extras.team ?? []).filter((t) => t.held).length;
  const params = toSdkParams(input, WALLET, MINT.toBase58(), "https://example.invalid/m/x.json", {
    buyback: BUYBACK_LIMITS, devBuySlippageBps: 500,
    reserveDeadlineTs: input.extras.burn ? NOW + input.extras.burn.deadlineDays * DAY : null,
    held: held ? { deadlineTs: NOW + (input.extras.claimDays ?? 0) * DAY, claimKeys: Array.from({ length: held }, () => key().toBase58()) } : null,
  });
  const { vault, heldShares, milestoneCount } = launchedVault(params, feeBps);
  const full: DisclosureInput = {
    programId: PROGRAM, vault, platform: platformOf(), milestones: milestoneCount ? { count: milestoneCount } : null, heldShares,
    upgradeAuthority: key().toBase58(), keyKinds: {}, keeper: null, cluster: "devnet", preview: true, slot: 1, now: NOW,
  };
  return sdk.buildDisclosure(full);
}
const FORMS: Record<string, FormValues> = {
  "the default form": { ...EMPTY_VALUES, name: "brick", symbol: "BRICK", payoutWallet: WALLET },
  "the default form, locked": { ...EMPTY_VALUES, name: "brick", symbol: "BRICK", payoutWallet: WALLET, locked: true },
  "no holder share": { ...EMPTY_VALUES, payoutWallet: WALLET, locked: true, split: { buybackBurnBps: 8500, holderRewardsBps: 0, creatorPayoutBps: 1500 } },
  "a hold, locked": { ...EMPTY_VALUES, payoutWallet: WALLET, locked: true, trialOn: true, trialDays: "14" },
  "a hold, unlocked": { ...EMPTY_VALUES, payoutWallet: WALLET, trialOn: true, trialDays: "30" },
  "a claim link, locked": { ...EMPTY_VALUES, payoutWallet: WALLET, locked: true, teamOn: true, team: [{ wallet: WALLET, pct: "75" }, { to: "link", wallet: "", pct: "25" }], claimDays: "90" },
  "a claim link and a hold, unlocked": { ...EMPTY_VALUES, payoutWallet: WALLET, trialOn: true, teamOn: true, team: [{ to: "link", wallet: "", pct: "40" }, { wallet: OTHER, pct: "60" }], claimDays: "30" },
  "a dev buy from graduation": { ...EMPTY_VALUES, payoutWallet: WALLET, locked: true, devBuyOn: true, devSol: "1", cliffDays: "30", vestDays: "180", vestFrom: "graduation" },
  "every extra on a USDC coin": {
    ...EMPTY_VALUES, payoutWallet: WALLET, split: DEFAULT_SPLIT, locked: true, pair: "usdc",
    gradOn: true, gradSplit: { buybackBurnBps: 5000, holderRewardsBps: 3500, creatorPayoutBps: 1500 },
    loyaltyOn: true, teamOn: true, team: [{ wallet: WALLET, pct: "50" }, { wallet: OTHER, pct: "50" }],
    burnOn: true, reservePct: "10", reserveDeadlineDays: "90", burnMilestones: [{ cap: "100", releasePct: "100" }],
    devBuyOn: true, devSol: "50", devMsOn: true, devMilestones: [{ cap: "700", releasePct: "25" }],
    earlyOn: true, earlySlots: "50", stallOn: true,
  },
  "the stall rule and the early rule on a SOL coin": { ...EMPTY_VALUES, payoutWallet: WALLET, earlyOn: true, earlySlots: "10", stallOn: true },
};
/** What the form states differently on purpose, because it has read nothing: it never says an upgrade key was seen. */
const FORM_SAYS_LESS: Record<string, string[]> = { upgradeable: ["authorityKnown"] };

test("fromForm: the panel a form makes is the panel the SDK builds for the coin that form launches", () => {
  for (const [name, values] of Object.entries(FORMS)) {
    const input = toInput(values);
    const mine = fromForm(input, { platformFeeBps: 100, launcher: WALLET, cluster: "devnet", preview: true, now: NOW });
    const theirs = launched(input);
    const chainFacts = theirs.facts.filter((f) => !sdk.OFFCHAIN_CODES.includes(f.code));
    assert.deepEqual(mine.facts.map((f) => `${f.group}/${factKey(f)}`), chainFacts.map((f) => `${f.group}/${factKey(f)}`), `${name}: the same lines in the same order`);
    assert.ok(mine.facts.every((f) => !sdk.OFFCHAIN_CODES.includes(f.code)), `${name}: the form states nothing about the keeper`);
    for (const [n, fact] of mine.facts.entries()) {
      const other = chainFacts[n].values;
      for (const [k, v] of Object.entries(fact.values)) {
        // null: only the chain can give it. `days`: the form's own way to say a date that is fixed at pricing.
        if (v === null || k === "days" || FORM_SAYS_LESS[fact.code]?.includes(k)) continue;
        assert.deepEqual(v, other[k], `${name}: ${fact.code}.${k}`);
      }
      for (const k of Object.keys(other)) assert.ok(k in fact.values, `${name}: ${fact.code} is missing ${k}`);
    }
    assert.equal(mine.state, theirs.state);
    assert.equal(mine.locked, theirs.locked);
    // both print, every line, with nothing unprinted
    for (const d of [mine, theirs]) for (const ctx of [CTX, { symbol: null, unit: "USDC", crank: false }]) for (const line of linesOf(d, ctx)) assert.doesNotMatch(line, BAD, `${name}: ${line}`);
    for (const k of panelView(theirs, CTX).keys) assert.doesNotMatch([k.name, k.kind, k.sameAs ?? "", ...k.can, k.cannot ?? ""].join(" "), BAD, `${name}: ${k.key}`);
  }
});

test("fromForm: the form's own team and wallets are the only keys it lists, and a held row names nobody", () => {
  const d = fromForm(toInput(FORMS["a claim link, locked"]), { platformFeeBps: null, launcher: WALLET, cluster: "devnet", preview: true, now: NOW });
  assert.deepEqual(d.keys.map((k) => [k.role, k.address, k.held]), [["launcher", WALLET, null], ["creator_wallet", WALLET, null], ["team", WALLET, null], ["team", null, "open"]]);
  assert.deepEqual(d.keys[0].sameAs, ["creator_wallet", "team"]);
  const view = panelView(d, CTX);
  assert.equal(view.keys[3].name, "Team, slot 2");
  assert.match(view.keys[3].can[0], /^Held for a claim link: 25% of the creator share\./);
  assert.ok(!d.keys.some((k) => ["admin", "guardian", "rewards_authority", "upgrade_authority", "keeper"].includes(k.role)), "no platform key is made up before a launch");
  assert.equal(fromForm(toInput({ ...EMPTY_VALUES, payoutWallet: WALLET }), { platformFeeBps: null, launcher: null, cluster: "devnet", preview: true, now: NOW }).keys.some((k) => k.role === "launcher"), false);
});

test("no line says permanent or no way to change while a hold runs or a held share is open", () => {
  const PERMANENT = /permanent|no way to change/i;
  const facts = { platformFeeBps: 100, launcher: WALLET, cluster: "devnet", preview: true, now: NOW };
  for (const name of ["a hold, locked", "a claim link, locked", "a hold, unlocked", "a claim link and a hold, unlocked"]) {
    const input = toInput(FORMS[name]);
    for (const d of [fromForm(input, facts), launched(input)]) for (const line of linesOf(d)) assert.doesNotMatch(line, PERMANENT, `${name}: ${line}`);
  }
  // an unlocked vault never prints them either, and a settled locked one does
  for (const line of linesOf(fromForm(toInput(FORMS["the default form"]), facts))) assert.doesNotMatch(line, PERMANENT);
  const lockedLines = linesOf(launched(toInput(FORMS["the default form, locked"])));
  assert.ok(lockedLines.some((l) => /no way to change/.test(l)) && lockedLines.some((l) => /permanent/.test(l)));
  // only the codes the SDK calls permanent may carry those words, whatever their values
  for (const code of sdk.FACT_CODES) {
    if (code === "split_locked" || code === "team_locked") continue;
    for (const values of SAMPLES[code]) assert.doesNotMatch(SAY_DISCLOSURE[code](values, CTX), PERMANENT, code);
  }
  // after a forfeit or an expiry the locked sentences state the final result
  assert.match(SAY_DISCLOSURE.split_locked({ holdForfeited: true, heldExpiredSlots: null }, CTX), /The held fees were forfeited, so the creator share goes to buy and burn\.$/);
  assert.match(SAY_DISCLOSURE.team_locked({ members: 2, heldExpiredSlots: "1" }, CTX), /Slot 2 was held for a claim link that nobody used in time\. That share goes to buy and burn\.$/);
});

// ---- the panel as lines ----------------------------------------------------------------------------------------------
test("panelView: all seven groups, in order, with the fixed lines where the plan puts them", () => {
  const d = launched(toInput(FORMS["every extra on a USDC coin"]));
  const view = panelView(d, { symbol: "BRICK", unit: "USDC", crank: false });
  assert.deepEqual(view.groups.map((g) => g.id), ["enforced", "creator_can", "needs_crank", "needs_operator", "keys", "pumpfun", "rights"]);
  const group = (id: string) => view.groups.find((g) => g.id === id)!.lines.map((l) => l.text);
  assert.equal(group("enforced")[0], GROUP_LINE.enforcedWhileCode, "an upgradeable program: said first, under the title");
  assert.equal(group("creator_can")[0], GROUP_LINE.creatorLocked);
  assert.equal(group("pumpfun").at(-1), "Not affiliated with pump.fun.");
  assert.ok(group("needs_operator").includes("This is a devnet preview. The money here is test money."));
  assert.ok(group("rights").includes("Holding this coin gives no ownership, no vote and no claim on the vault, the creator or us."));
  // the stall rule: its line, the dev coin line, then who decides
  const enforced = group("enforced");
  const at = enforced.findIndex((l) => l.startsWith("If at least"));
  assert.match(enforced[at + 1], /^Holder coins from a reached milestone/);
  assert.equal(enforced[at + 2], GROUP_LINE.stallOperator);
  assert.equal(enforced.filter((l) => l === GROUP_LINE.stallOperator).length, 1);
  // held shares never sit under "enforced" as a promise: their own lines are in the trust group
  const heldView = panelView(launched(toInput(FORMS["a claim link, locked"])), CTX);
  assert.ok(heldView.groups.find((g) => g.id === "needs_operator")!.lines.some((l) => l.code === "held_share_open"));
  assert.ok(!heldView.groups.find((g) => g.id === "enforced")!.lines.some((l) => l.code?.startsWith("held_share")));
  // unlocked: what can change, then that it can be locked; with a hold, that the creator can walk away
  const open = panelView(launched(toInput(FORMS["a hold, unlocked"])), CTX).groups.find((g) => g.id === "creator_can")!.lines.map((l) => l.text);
  assert.deepEqual(open.slice(-2), [GROUP_LINE.creatorCanLock, GROUP_LINE.creatorHold]);
  // an immutable program gets no "while the code stays the same" line; an unbound vault enforces nothing
  const base = toInput(FORMS["the default form, locked"]);
  const params = toSdkParams(base, WALLET, MINT.toBase58(), "x", { buyback: BUYBACK_LIMITS, devBuySlippageBps: 500 });
  const { vault } = launchedVault(params, 100);
  const built = (over: Partial<DisclosureInput>) => sdk.buildDisclosure({ programId: PROGRAM, vault, platform: platformOf(), milestones: null, heldShares: [], upgradeAuthority: null, keyKinds: {}, keeper: null, cluster: "devnet", preview: false, slot: 1, now: NOW, ...over });
  const immutable = panelView(built({}), CTX);
  assert.ok(!immutable.groups[0].lines.some((l) => l.key === "note:while-code"));
  // a form has read no upgrade key, so it points at no key row
  assert.equal(panelView(fromForm(base, { platformFeeBps: null, launcher: null, cluster: "devnet", preview: true, now: NOW }), CTX).groups[0].lines[0].text, GROUP_LINE.enforcedWhileCodeUnread);
  assert.equal(panelView(EXAMPLE_DISCLOSURE, CTX).groups[0].lines[0].text, GROUP_LINE.enforcedWhileCodeUnread);
  assert.ok(immutable.groups.find((g) => g.id === "needs_operator")!.lines.some((l) => l.text === "The program has no upgrade key. Its code cannot be replaced."));
  assert.ok(!linesOf(built({})).includes("This is a devnet preview. The money here is test money."), "preview is said only where the SDK says it");
  const unbound = panelView(built({ vault: { ...vault, active: false } }), CTX);
  assert.deepEqual(unbound.groups[0].lines.map((l) => l.text), ["This vault is not bound to a coin. Nothing on this page is in force."]);
  assert.deepEqual(unbound.groups[1].lines.map((l) => l.text), [GROUP_LINE.creatorUnbound]);
});

test("the example coin's panel is marked as an example and makes up no platform key and no fee", () => {
  assert.equal(EXAMPLE_DISCLOSURE.mint, "ExampLe1111111111111111111111111111111111pump");
  assert.match(FINE.example, /^Example\./);
  const view = panelView(EXAMPLE_DISCLOSURE, CTX);
  assert.ok(!view.keys.some((k) => k.role === "admin" || k.role === "guardian" || k.role === "rewards_authority" || k.role === "keeper"));
  assert.ok(view.groups.every((g) => g.id === "keys" || g.lines.length > 0));
  for (const line of linesOf(EXAMPLE_DISCLOSURE)) assert.doesNotMatch(line, BAD);
});

test("differenceView: a differing line is printed as the page had it and as the chain has it", () => {
  const page = launched(toInput(FORMS["the default form"]));
  const chain = launched(toInput(FORMS["the default form, locked"]));
  const diffs = sdk.diffDisclosure(page, chain).map((d) => d.code);
  assert.ok(diffs.includes("locked") && diffs.includes("fact:split_open") && diffs.includes("fact:split_locked"));
  for (const code of diffs) {
    const v = differenceView(code, page, chain, CTX);
    assert.ok(v.label.length > 3 && v.page.length > 0 && v.chain.length > 0, code);
    assert.doesNotMatch(`${v.label} ${v.page} ${v.chain}`, BAD, code);
  }
  assert.deepEqual(differenceView("locked", page, chain, CTX), { label: "The locked is not the same.", page: "not locked", chain: "locked" });
  assert.equal(differenceView("fact:split_open", page, chain, CTX).chain, FINE.lineMissing);
  assert.equal(differenceView("fact:split_locked", page, chain, CTX).page, FINE.lineMissing);
  assert.equal(differenceView("fact:split_locked", page, chain, CTX).label, GROUP_TITLE.enforced);
  assert.match(differenceView("key:launcher", page, chain, CTX).label, /^Key: Launcher$/);
});

// ---- the keeper's rows -----------------------------------------------------------------------------------------------
const stamp = (unix: bigint) => (unix === big(0) ? null : new Date(Number(unix) * 1000));
/** The `coins` row the keeper writes for a vault (apps/keeper/src/repo.ts upsertCoin), column for column. */
function coinRow(v: DisclosureVault): CoinDisclosureRow {
  const inForce = v.graduated ? v.splits[1] : v.splits[0];
  return {
    mint: v.mint.toBase58(), inbox: v.inbox.toBase58(), launcher: v.authority.toBase58(), creator_wallet: v.creatorWallet.toBase58(), locked: v.locked, active: v.active,
    detached_at: stamp(v.detachedAt), vault_graduated: v.graduated, graduated_at: stamp(v.graduatedAt),
    quote_mint: v.quote.mint.toBase58(), quote_token_program: v.quote.tokenProgram.toBase58(), quote_kind: v.quote.kind, quote_decimals: v.quoteDecimals, seed: v.seed.toString(), pump_creator_fee_bps_at_launch: v.pumpCreatorFeeBpsAtLaunch,
    platform_fee_bps: v.platformFeeBps, buyback_bps: inForce.buybackBps, holders_bps: inForce.holdersBps, creator_bps: inForce.creatorBps, reserve_bps: inForce.reserveBps,
    bonding_buyback_bps: v.splits[0].buybackBps, bonding_holders_bps: v.splits[0].holdersBps, bonding_creator_bps: v.splits[0].creatorBps, bonding_reserve_bps: v.splits[0].reserveBps,
    graduated_buyback_bps: v.splits[1].buybackBps, graduated_holders_bps: v.splits[1].holdersBps, graduated_creator_bps: v.splits[1].creatorBps, graduated_reserve_bps: v.splits[1].reserveBps,
    buyback_max_spend_lamports: v.buybackMaxSpend.toString(), buyback_min_interval_secs: v.buybackMinIntervalSecs.toString(), buyback_max_slippage_bps: v.buybackMaxSlippageBps,
    loyalty_mode: v.loyaltyMode, reserve_deadline: stamp(v.reserveDeadlineTs), rewards_lamports: v.rewardsAmount.toString(),
    dev_buy_pending_lamports: v.devBuyPendingAmount.toString(), dev_buy_done: v.devBuyDone, dev_cliff_secs: v.devCliffSecs.toString(), dev_vesting_secs: v.devVestingSecs.toString(), dev_lock_start: v.devBuyDone ? stamp(v.devLockStartTs) : null,
    dev_locked_tokens: v.devLockedTokens.toString(), dev_released_tokens: v.devReleasedTokens.toString(), dev_has_shares: v.devHasShares, dev_holder_alloc_tokens: v.devHolderAllocTokens.toString(), has_milestones: v.hasMilestones,
    rewards_stall_secs: String(v.rewardsStallSecs), rewards_due_since: stamp(v.rewardsDueSince), sniper_window_slots: v.sniperWindowSlots, dev_vest_start: v.devVestStart,
    trial_secs: v.trialSecs, trial_state: v.trialState, trial_end: stamp(v.trialEndTs), trial_escrow_lamports: v.trialEscrowAmount.toString(), held_expired: v.heldExpired,
  };
}

test("inputFromRows: the keeper's rows give the SDK's own panel back, for every form and with every address as text", () => {
  for (const [name, values] of Object.entries(FORMS)) {
    const input = toInput(values);
    const held = (input.extras.team ?? []).filter((t) => t.held).length;
    const params = toSdkParams(input, WALLET, MINT.toBase58(), "x", {
      buyback: BUYBACK_LIMITS, devBuySlippageBps: 500, reserveDeadlineTs: input.extras.burn ? NOW + 90 * DAY : null,
      held: held ? { deadlineTs: NOW + 90 * DAY, claimKeys: Array.from({ length: held }, () => key().toBase58()) } : null,
    });
    const { vault, heldShares, milestoneCount } = launchedVault(params, 100);
    const stateful: DisclosureVault = { ...vault, rewardsAmount: big("90000000"), rewardsDueSince: vault.rewardsStallSecs ? big(NOW - DAY) : big(0), trialEscrowAmount: vault.trialSecs ? big(1234) : big(0) };
    const platform = { ...platformOf(), pendingRewardsAuthority: key(), rewardsAuthorityEffectiveAt: big(NOW + 2 * DAY) };
    const upgrade = key().toBase58();
    const keeperWallet = platform.rewardsAuthority.toBase58();
    const kinds: Record<string, "wallet" | "program_account"> = {};
    for (const k of [platform.admin, platform.guardian, platform.rewardsAuthority, platform.pendingRewardsAuthority, platform.treasury]) kinds[k.toBase58()] = "wallet";
    kinds[upgrade] = "program_account";
    const coinKinds: Record<string, "wallet"> = { [stateful.authority.toBase58()]: "wallet", [stateful.creatorWallet.toBase58()]: "wallet" };
    const theirs = sdk.buildDisclosure({
      programId: PROGRAM, vault: stateful, platform, milestones: milestoneCount ? { count: milestoneCount } : null, heldShares, upgradeAuthority: upgrade,
      keyKinds: { ...kinds, ...coinKinds }, keeper: { address: keeperWallet, lastOkAt: NOW - 60 }, rewardFilesPublished: true, cluster: "localnet", preview: true, slot: null, now: NOW,
    });
    const rows: DisclosureRows = {
      programId: PROGRAM.toBase58(), coin: coinRow(stateful),
      team: stateful.team.map((t) => ({ wallet: t.wallet.toBase58(), bps: t.bps, owed: "0" })), milestoneCount,
      held: heldShares.map((h) => ({ idx: h.slot, address: h.address.toBase58(), status: "open" as const, deadline: new Date(Number(h.deadlineTs) * 1000), wallet: null })),
      platform: {
        admin: platform.admin.toBase58(), pending_admin: null, guardian: platform.guardian.toBase58(), rewards_authority: platform.rewardsAuthority.toBase58(),
        pending_rewards_authority: platform.pendingRewardsAuthority.toBase58(), rewards_authority_effective_at: new Date((NOW + 2 * DAY) * 1000), treasury: platform.treasury.toBase58(),
        platform_fee_bps: 100, min_claim_window_secs: "259200", allowed_quote_kinds: 0b1111, upgrade_authority: upgrade, upgrade_authority_known: true, key_kinds: { ...kinds, junk: "multisig" },
      },
      keeper: { address: keeperWallet, lastOkAt: new Date((NOW - 60) * 1000) }, rewardFilesPublished: true, coinKeyKinds: coinKinds, cluster: "localnet", preview: true, now: NOW,
    };
    const mine = sdk.buildDisclosure(inputFromRows(rows) as unknown as DisclosureInput);
    assert.deepEqual(mine, theirs, name);
    assert.deepEqual(sdk.diffDisclosure(mine, theirs), [], name);
    assert.ok(mine.facts.some((f) => f.code === "keeper_signs_rewards") && mine.facts.some((f) => f.code === "rewards_key_pending") && mine.keys.some((k) => k.role === "keeper"));
  }
});

test("inputFromRows: an unread upgrade key is never called immutable, a claimed and an expired share read as the chain's, and an old row keeps one split", () => {
  const input = toInput(FORMS["a claim link, locked"]);
  const params = toSdkParams(input, WALLET, MINT.toBase58(), "x", { buyback: BUYBACK_LIMITS, devBuySlippageBps: 500, held: { deadlineTs: NOW + 90 * DAY, claimKeys: [key().toBase58()] } });
  const { vault, heldShares } = launchedVault(params, 100);
  const platform = platformOf();
  const base = (over: Partial<DisclosureRows> = {}): DisclosureRows => ({
    programId: PROGRAM.toBase58(), coin: coinRow(vault), team: vault.team.map((t) => ({ wallet: t.wallet.toBase58(), bps: t.bps, owed: "0" })), milestoneCount: 0,
    held: heldShares.map((h) => ({ idx: h.slot, address: h.address.toBase58(), status: "open" as const, deadline: new Date(Number(h.deadlineTs) * 1000), wallet: null })),
    platform: {
      admin: platform.admin.toBase58(), pending_admin: null, guardian: platform.guardian.toBase58(), rewards_authority: platform.rewardsAuthority.toBase58(), pending_rewards_authority: null, rewards_authority_effective_at: null,
      treasury: platform.treasury.toBase58(), platform_fee_bps: 100, min_claim_window_secs: "259200", allowed_quote_kinds: 1, upgrade_authority: null, upgrade_authority_known: false, key_kinds: null,
    },
    keeper: null, rewardFilesPublished: false, coinKeyKinds: {}, cluster: "devnet", preview: true, now: NOW, ...over,
  });
  const build = (rows: DisclosureRows) => sdk.buildDisclosure(inputFromRows(rows) as unknown as DisclosureInput);
  const unread = build(base());
  assert.ok(unread.facts.some((f) => f.code === "upgradeable" && f.values.authorityKnown === false) && !unread.facts.some((f) => f.code === "immutable"));
  assert.ok(!unread.keys.some((k) => k.role === "upgrade_authority"));
  assert.ok(unread.facts.some((f) => f.code === "keeper_unknown") && unread.facts.some((f) => f.code === "reward_files_not_published"));
  assert.ok(unread.facts.some((f) => f.code === "team_locked_except_held"));
  const immutable = build(base({ platform: { ...base().platform, upgrade_authority_known: true } }));
  assert.ok(immutable.facts.some((f) => f.code === "immutable"));
  // claimed: the slot now names the wallet the link pointed it at
  const claimer = key().toBase58();
  const claimed = base();
  claimed.team[1] = { ...claimed.team[1], wallet: claimer };
  claimed.held[0] = { ...claimed.held[0], status: "claimed", wallet: claimer };
  const c = build(claimed);
  assert.ok(c.facts.some((f) => f.code === "held_share_claimed" && f.values.wallet === claimer) && c.facts.some((f) => f.code === "team_locked"));
  // expired: the vault's own bit says so
  const expired = base({ coin: { ...coinRow(vault), held_expired: 0b10 } });
  expired.held[0] = { ...expired.held[0], status: "expired" };
  const e = build(expired);
  assert.ok(e.facts.some((f) => f.code === "held_share_expired") && e.facts.some((f) => f.code === "team_locked" && f.values.heldExpiredSlots === "1"));
  assert.match(linesOf(e).join(" "), /Slot 2 was held for a claim link that nobody used in time/);
  // a row from before version 2 has no per-phase columns: the split in force is both
  const old = build(base({ coin: { ...coinRow(vault), bonding_buyback_bps: null, bonding_holders_bps: null, bonding_creator_bps: null, bonding_reserve_bps: null, graduated_buyback_bps: null, graduated_holders_bps: null, graduated_creator_bps: null, graduated_reserve_bps: null } }));
  assert.ok(!old.facts.some((f) => f.code === "second_split"));
  assert.deepEqual(coinAddresses({ launcher: "a", creator_wallet: "a" }, [{ wallet: "b" }, { wallet: "a" }], "k"), ["a", "b", "k"]);
  assert.deepEqual(coinAddresses({ launcher: "a", creator_wallet: "c" }, [], null), ["a", "c"]);
});

// ---- the JSON route's envelope and small printers --------------------------------------------------------------------
test("the JSON answer carries the cluster and the notice, and the preview label off mainnet", () => {
  const d = EXAMPLE_DISCLOSURE;
  assert.deepEqual(disclosureEnvelope("devnet", d), { cluster: "devnet", notice: "Not affiliated with pump.fun", preview: "devnet preview", disclosure: d });
  assert.deepEqual(disclosureEnvelope(null, d), { cluster: "devnet", notice: "Not affiliated with pump.fun", preview: "devnet preview", disclosure: d });
  assert.deepEqual(disclosureEnvelope("localnet", d).preview, "devnet preview");
  assert.deepEqual(Object.keys(disclosureEnvelope("mainnet-beta", d)), ["cluster", "notice", "disclosure"]);
  assert.deepEqual(disclosureError("devnet", FINE.apiNone), { cluster: "devnet", notice: "Not affiliated with pump.fun", preview: "devnet preview", error: FINE.apiNone });
  assert.deepEqual(disclosureError("mainnet-beta", "x"), { cluster: "mainnet-beta", notice: "Not affiliated with pump.fun", error: "x" });
  assert.equal(disclosurePath("abc"), "/api/disclosure?mint=abc");
  // nothing in a panel is a bigint or a key object: it is JSON as it stands
  const built = launched(toInput(FORMS["every extra on a USDC coin"]));
  assert.deepEqual(JSON.parse(JSON.stringify(built)), built);
});

test("printers: times in the largest whole unit, amounts exact", () => {
  assert.equal(span(86_400), "1 day");
  assert.equal(span(30 * DAY), "30 days");
  assert.equal(span(172_800), "2 days");
  assert.equal(span(90_000), "25 hours");
  assert.equal(span(60), "1 minute");
  assert.equal(span(6), "6 seconds");
  assert.equal(span(0), "0 seconds");
  assert.equal(wait(86_400), "24 hours");
  assert.equal(wait(172_800), "48 hours");
  assert.equal(wait(3 * DAY), "3 days");
  assert.equal(wait(6), "6 seconds");
  assert.match(SAY_DISCLOSURE.reward_limits({ claimDelaySecs: 86_400, maxBucketBps: 5000 }, CTX), /one round per 24 hours, at most 50% of the waiting rewards per round, no claims for 24 hours after a round is posted/);
  assert.equal(unitsOf("250000000", 9), "0.25");
  assert.equal(unitsOf("50000000", 9), "0.05");
  assert.equal(unitsOf("1234567890123", 6), "1,234,567.890123");
  assert.equal(unitsOf("20000000000000", 6), "20,000,000");
  assert.equal(unitsOf("0", 9), "0");
  assert.equal(unitsOf("x", 9), "0");
});

test("ALL lists every sentence of the deck, each once", () => {
  assert.ok(ALL.length > 150 && new Set(ALL).size === ALL.length);
  for (const code of FACT_CODES) for (const values of SAMPLES[code]) assert.ok(ALL.includes(SAY_DISCLOSURE[code](values, CTX)), code);
  for (const line of [...Object.values(GROUP_TITLE), ...Object.values(GROUP_LINE), ...Object.values(CLAUSE_TEXT), FINE.title, FINE.note, FINE.rightsNote, FINE.check, FINE.checkFailed, FINE.unreadable, NOTICE, PREVIEW, FEE_TO_CONFIRM]) assert.ok(ALL.includes(line), line);
  // poomp's notes stay lowercase
  for (const note of [FINE.note, FINE.rightsNote]) assert.equal(note, note.toLowerCase());
  assert.equal(sayFact({ group: "rights", code: "no_rights", values: {} }, CTX), SAY_DISCLOSURE.no_rights({}, CTX));
});
