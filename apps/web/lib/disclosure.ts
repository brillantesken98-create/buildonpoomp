// The fine print of a coin (F2): every sentence of the panel, and the two things that need no chain to work out:
// the panel a launch WILL have, built from the form before anyone signs (`fromForm`), and the example coin's panel.
//
// @bop/sdk's disclosure module returns codes and values, never words. The words are all here, one sentence per
// code, so the review before a launch and the coin's tab after it print the same lines. Pure: no React, no database
// and no chain library (the SDK is imported for its types only), so every line has a test (test/disclosure.test.ts)
// and test/copy-rules.test.ts holds `ALL` to the house rules.
//
// Three rules the sentences keep:
//   1. A sentence that says "permanent" or "no way to change" belongs to a code the SDK emits only when that is true.
//      While a fee share is on hold or a team share waits for its claim link, the state-aware sentences are used.
//   2. Nothing is promised about a figure that was not read: the platform fee prints "Fee to confirm", a date that
//      is not fixed yet prints as a number of days.
//   3. "Not affiliated with pump.fun" and "devnet preview" are part of the panel, not decoration around it.
import type { PublicKey } from "@solana/web3.js";
import type { Disclosure, DisclosureInput, Fact, FactCode, FactGroup, FactValue, KeyKind, KeyRole, KeyRow, PlatformRole, RoleClause } from "@bop/sdk";
import type { LaunchInput } from "./launch";
import { devHolderBps, mergeMilestones, splitOut, type TeamMember } from "./launch-extras";

export type { Disclosure, Fact, FactCode, FactGroup, KeyKind, KeyRole, KeyRow };

// ---- mirrors of @bop/sdk, kept as plain values so the review does not load the chain libraries ---------------------
// test/disclosure.test.ts holds every one of them to the SDK's own.
export const FACT_CODES: readonly FactCode[] = [
  "fees_to_vault", "not_bound", "detached",
  "split_locked", "split_locked_except_hold", "split_open", "second_split",
  "platform_fee_fixed", "payout_recipients_fixed", "buyback_limits",
  "team_locked", "team_locked_except_held", "team_open",
  "dev_lock", "dev_lock_none", "dev_buy_pending", "dev_schedule_fixed", "dev_holder_share", "vest_from_graduation",
  "milestones_fixed", "reserve_deadline", "reserve_deadline_open",
  "stall_on", "stall_dev_burn", "stall_open", "stall_off",
  "trial_not_started", "trial_running", "trial_commit_window", "trial_committed", "trial_forfeited",
  "held_share_open", "held_share_claimed", "held_share_expired",
  "early_rule", "early_rule_operator",
  "cranks_open", "keeper_seen", "keeper_silent", "keeper_unknown", "keeper_signs_rewards", "keeper_no_role",
  "reward_lists_trusted", "reward_limits", "reward_files_public", "reward_files_not_published", "sampling_secret", "readings_cranked",
  "upgradeable", "immutable", "admin_powers", "guardian_powers", "rewards_key_pending",
  "pump_sets_fee", "pump_owns_market", "pump_fee_rate_custom_pair", "not_pump_holder_rewards",
  "no_rights", "rewards_not_promised", "not_audited", "preview_network",
];
export const KEY_ROLES: readonly KeyRole[] = [
  "upgrade_authority", "admin", "pending_admin", "guardian", "rewards_authority", "pending_rewards_authority",
  "treasury", "launcher", "creator_wallet", "team", "keeper",
];
/** Facts a chain read cannot know (the keeper's heartbeat, whether round files are published). `fromForm` never emits them. */
export const OFFCHAIN_CODES: readonly FactCode[] = ["keeper_seen", "keeper_silent", "keeper_unknown", "keeper_signs_rewards", "keeper_no_role", "reward_files_public", "reward_files_not_published"];
/** What each platform key can sign, clause by clause, in the SDK's own order (`roleClauses`). */
export const ROLE_CLAUSES: Readonly<Record<PlatformRole, readonly RoleClause[]>> = {
  upgrade_authority: ["replace_program", "initialize_platform"],
  admin: ["set_platform_fee", "set_treasury", "set_min_claim_window", "set_allowed_quote_kinds", "propose_admin", "propose_rewards_authority"],
  pending_admin: ["accept_admin"],
  guardian: ["veto_rewards_authority", "replace_guardian", "cancel_reward_round", "cancel_dev_round", "abandon_samples_any_time"],
  rewards_authority: ["abandon_samples_late", "post_reward_round", "post_dev_round", "commit_samples", "reveal_samples", "roll_samples"],
};
export const MIRROR = {
  maxPlatformFeeBps: 1_000,
  maxBuybackSlippageBps: 1_000,
  rewardsClaimDelaySecs: 86_400,
  maxEpochBucketBps: 5_000,
  rewardsKeyTimelockSecs: 172_800,
  minReserveNoticeSecs: 7 * 86_400,
  trialCommitWindowSecs: 14 * 86_400,
  /** The holder bucket must hold this much (lamports, SOL coins) before the stall clock runs. */
  stallFloorLamports: "50000000",
} as const;

// ---- printing values ------------------------------------------------------------------------------------------------
const DAY = 86_400;
const num = (v: FactValue | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: FactValue | undefined): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const group3 = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
export const pctOf = (bps: number) => `${group3(bps / 100)}%`;
const plural = (n: number, one: string, many: string) => `${group3(n)} ${n === 1 ? one : many}`;
/** A length of time in the largest unit that divides it: whole days where it can, so a test build's seconds still print true. */
export function span(secs: number): string {
  if (secs >= DAY && secs % DAY === 0) return plural(secs / DAY, "day", "days");
  if (secs >= 3_600 && secs % 3_600 === 0) return plural(secs / 3_600, "hour", "hours");
  if (secs >= 60 && secs % 60 === 0) return plural(secs / 60, "minute", "minutes");
  return plural(secs, "second", "seconds");
}
/** A waiting time: whole hours up to two days ("24 hours", "48 hours"), else as `span` prints it. */
export const wait = (secs: number) => (secs >= 3_600 && secs <= 2 * DAY && secs % 3_600 === 0 ? plural(secs / 3_600, "hour", "hours") : span(secs));
/** "2027-01-31", UTC, from unix seconds. */
export const dateOf = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);
/** "2027-01-31 14:05 UTC", from unix seconds. */
export const stampOf = (unix: number) => `${new Date(unix * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
/** A base-unit amount (a decimal string) as a plain decimal, exact, with no trailing zeros. */
export function unitsOf(units: string, decimals: number): string {
  if (!/^\d+$/.test(units)) return "0";
  const padded = units.padStart(decimals + 1, "0");
  const whole = Number(padded.slice(0, padded.length - decimals)).toLocaleString("en-US");
  const frac = decimals > 0 ? padded.slice(-decimals).replace(/0+$/, "") : "";
  return frac ? `${whole}.${frac}` : whole;
}
const shortOf = (address: string) => `${address.slice(0, 4)}...${address.slice(-4)}`;
/** Slots are stored from 0 and printed from 1, like the team rows of the launch form. */
const slotNo = (slot: number) => slot + 1;
const slotList = (list: string | null): string | null => {
  if (!list) return null;
  const nums = list.split(",").map((s) => slotNo(Number(s))).filter((n) => Number.isInteger(n) && n > 0);
  if (nums.length === 0) return null;
  return nums.length === 1 ? `Slot ${nums[0]}` : `Slots ${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`;
};

/** What the sentences need to know beside a fact's own values. */
export type SayContext = {
  /** The coin's ticker, or null before it has one that may be printed. */
  symbol: string | null;
  /** What the coin is priced in: "SOL", "USDC", or a custom token's short address. */
  unit: string;
  /** True when this build offers the public steps as buttons (NEXT_PUBLIC_CRANK_ENABLED). */
  crank: boolean;
};

// ---- the fixed lines ------------------------------------------------------------------------------------------------
export const NOTICE = "Not affiliated with pump.fun";
export const PREVIEW = "devnet preview";
export const FEE_TO_CONFIRM = "Fee to confirm";

export const FINE = {
  title: "the fine print",
  /** poomp's notes: lowercase, in the hand class, hidden from screen readers. */
  note: "the boring bit. read it anyway.",
  rightsNote: "it is a coin with a brick on it. that is the whole deal.",
  example: "Example. This coin does not exist on any chain, so nothing here was read from one.",
  readAt: (slot: number, time: string) => `Read from the chain at slot ${group3(slot)}, ${time}.`,
  readByKeeper: (time: string) => `Read from the chain by our keeper. Put together at ${time}.`,
  unreadable: "The fine print could not be read just now. Nothing is printed here in place of a reading.",
  check: "Check it against the chain",
  checking: "Reading the chain from this browser.",
  checkHint: "Rereads every line from the chain in your own browser. Nothing is signed and no wallet is needed.",
  matches: (slot: number) => `Matches the chain as of slot ${group3(slot)}.`,
  differs: (n: number) => `${plural(n, "line differs", "lines differ")} from the chain right now. The chain is right. ${n === 1 ? "It is" : "They are"} listed here.`,
  checkFailed: "The chain could not be read. Nothing was checked.",
  noVault: "The chain has no vault for this coin. Nothing was checked.",
  pageSays: "This page",
  chainSays: "The chain",
  lineMissing: "No such line.",
  topLine: (what: string) => `The ${what} is not the same.`,
  keyLine: (name: string) => `Key: ${name}`,
  keysNote: "Each key is an address. What sits behind an address is read from the chain. Who holds it is not something a chain can say.",
  noKeys: "The platform's own keys are not listed here. They are read from the chain once a coin exists, and that coin's fine print tab lists them.",
  sameAs: (roles: string) => `The same address also holds: ${roles}.`,
  can: "Can",
  cannot: "Cannot",
  address: "Address",
  noAddress: "none",
  copyLabel: (name: string) => `Copy the address of ${name}`,
  explorer: "see it on the explorer",
  newTab: " (opens in a new tab)",
  json: "this list as JSON",
  reviewNote: "Worked out from this form. The coin's fine print tab prints the same lines once the launch is read back from the chain.",
  /** The link on a coin's first tab that opens this one. */
  link: "what is enforced and what is not",
  /** What GET /api/disclosure says when it has no panel to give. */
  apiBadMint: "mint must be a coin's mint address.",
  apiNone: "No fine print could be read for this mint. Either this site has no vault on record for it, or the read failed. Try again in a moment.",
  apiTooMany: "Too many requests. Wait a minute.",
} as const;

/** The JSON GET /api/disclosure answers with: the panel's codes and values, with the cluster and the fixed notice beside them. */
export type DisclosureEnvelope = { cluster: string; notice: typeof NOTICE; preview?: typeof PREVIEW; disclosure: Disclosure };
export const disclosureEnvelope = (cluster: string | null, disclosure: Disclosure): DisclosureEnvelope => {
  const on = cluster ?? "devnet";
  return { cluster: on, notice: NOTICE, ...(on === "mainnet-beta" ? {} : { preview: PREVIEW }), disclosure };
};
export const disclosureError = (cluster: string | null, error: string): { cluster: string; notice: typeof NOTICE; preview?: typeof PREVIEW; error: string } => {
  const on = cluster ?? "devnet";
  return { cluster: on, notice: NOTICE, ...(on === "mainnet-beta" ? {} : { preview: PREVIEW }), error };
};
/** Where the JSON of a coin's panel is served. A mint in a query string is public chain data. */
export const disclosurePath = (mint: string) => `/api/disclosure?mint=${encodeURIComponent(mint)}`;

export type GroupId = FactGroup | "keys";
export const GROUP_ORDER: readonly GroupId[] = ["enforced", "creator_can", "needs_crank", "needs_operator", "keys", "pumpfun", "rights"];
export const GROUP_TITLE: Record<GroupId, string> = {
  enforced: "Enforced by the vault program",
  creator_can: "What the creator can still change",
  needs_crank: "Needs someone to press the button",
  needs_operator: "Depends on us, and you are trusting it",
  keys: "Keys",
  pumpfun: "pump.fun's part",
  rights: "What this coin is not",
};
/** Lines a group carries that are not a fact of their own. */
export const GROUP_LINE = {
  enforcedWhileCode: "All of this holds while the program's code stays the same. See the upgrade key below.",
  /** The same, where no upgrade key is listed (before a launch, on the example coin, or when the key could not be read). */
  enforcedWhileCodeUnread: "All of this holds while the program's code stays the same.",
  creatorLocked: `Nothing in the rules. One setting remains: the creator can raise the buyback slippage limit, up to ${pctOf(MIRROR.maxBuybackSlippageBps)}, never lower it.`,
  creatorCanLock: "The creator can lock the rules at any time. Locking cannot be undone.",
  creatorUnbound: "Nothing is in force until the vault is bound to a coin.",
  creatorHold: "The creator can walk away from the held fees before collecting them. That sends them to buy and burn.",
  stallOperator: "Our operator decides between paying holders and letting it burn.",
} as const;

export const KIND_WORDS: Record<KeyKind, string> = {
  wallet: "a single key",
  program_account: "an account controlled by a program",
  program: "a program",
  missing: "no account on chain yet",
  none: "none",
};

/** One sentence per thing a platform key can sign. A new instruction with a platform signer needs a clause here before it can ship. */
export const CLAUSE_TEXT: Record<RoleClause, string> = {
  replace_program: "Replace the whole program.",
  initialize_platform: "Set up the platform account, once.",
  set_platform_fee: `Set the platform fee for coins launched from now on, never above ${pctOf(MIRROR.maxPlatformFeeBps)}.`,
  set_treasury: "Change the treasury address.",
  set_min_claim_window: "Set the shortest time a reward round stays open for claims, for rounds posted from then on.",
  set_allowed_quote_kinds: "Choose which kinds of pair new coins may launch with.",
  propose_admin: "Propose a new admin, who must accept.",
  propose_rewards_authority: `Propose a new rewards key. It waits ${wait(MIRROR.rewardsKeyTimelockSecs)} and the guardian can veto it.`,
  accept_admin: "Accept the admin role. Until then it holds no power.",
  veto_rewards_authority: "Veto a new rewards key before it takes effect.",
  replace_guardian: "Replace itself. The old and the new guardian both sign.",
  cancel_reward_round: "Cancel a holder reward round until the round expires. The money goes back to that coin's holder bucket.",
  cancel_dev_round: "Cancel a dev-token round until the round expires. The coins go back to waiting.",
  abandon_samples_any_time: "Abandon a sampling period at any time.",
  abandon_samples_late: "Abandon a sampling period, only after one extra period has passed.",
  post_reward_round: "Post the list for a holder reward round.",
  post_dev_round: "Post the list for a dev-token release.",
  commit_samples: "Commit to the moments balances are sampled at, before they happen.",
  reveal_samples: "Reveal those moments when the period ends.",
  roll_samples: "Start the next sampling period.",
};

const clauses = (role: PlatformRole) => ROLE_CLAUSES[role].map((c) => CLAUSE_TEXT[c]);
export type KeyText = {
  /** `row` is given for the rows whose name or lines depend on it (team, launcher, keeper, pending rewards key). */
  name: (row?: Pick<KeyRow, "teamIndex">) => string;
  can: (row?: Pick<KeyRow, "teamBps" | "held" | "effectiveAt" | "sameAs">, d?: Pick<Disclosure, "locked">) => string[];
  cannot: string | null;
};
export const KEY_TEXT: Record<KeyRole, KeyText> = {
  upgrade_authority: { name: () => "Upgrade key", can: () => clauses("upgrade_authority"), cannot: "Nothing is out of its reach." },
  admin: { name: () => "Admin", can: () => clauses("admin"), cannot: "Change any existing coin's rules or fee. Move any coin's money." },
  pending_admin: { name: () => "Proposed admin", can: () => clauses("pending_admin"), cannot: "Do anything before it accepts." },
  guardian: { name: () => "Guardian", can: () => clauses("guardian"), cannot: "Move money anywhere. Change fees." },
  rewards_authority: { name: () => "Rewards key", can: () => clauses("rewards_authority"), cannot: "Pay itself directly. Touch the buyback, team or platform buckets." },
  pending_rewards_authority: {
    name: () => "Proposed rewards key",
    can: (row) => [row?.effectiveAt ? `Becomes the rewards key from ${stampOf(row.effectiveAt)}, unless the guardian vetoes it.` : "Becomes the rewards key after the waiting time, unless the guardian vetoes it."],
    cannot: "Do anything before then.",
  },
  treasury: { name: () => "Treasury", can: () => ["Only an address. The platform fee is paid to it. It signs nothing."], cannot: null },
  launcher: {
    name: () => "Launcher",
    can: (_row, d) => (d?.locked
      ? ["Raise the buyback slippage limit.", "Collect the held fees or walk away from them, on a coin with a hold."]
      : ["Change this coin's rules until it locks them.", "Collect the held fees or walk away from them, on a coin with a hold."]),
    cannot: "Take money out of the vault. Change the dev lock schedule or the milestone table.",
  },
  creator_wallet: { name: () => "Creator wallet", can: () => ["Receives vested dev coins. It signs nothing."], cannot: null },
  team: {
    name: (row) => (typeof row?.teamIndex === "number" ? `Team, slot ${slotNo(row.teamIndex)}` : "Team"),
    can: (row) => {
      const share = typeof row?.teamBps === "number" ? pctOf(row.teamBps) : "a share";
      if (row?.held === "open") return [`Held for a claim link: ${share} of the creator share. It pays nobody until it is claimed.`];
      if (row?.held === "expired") return [`Its claim link ran out. Its ${share} of the creator share goes to buy and burn.`];
      if (row?.held === "claimed") return [`Receives ${share} of the creator share. It was set by a claim link. Nobody checked who claimed.`];
      return [`Receives ${share} of the creator share. It signs nothing.`];
    },
    cannot: null,
  },
  keeper: {
    name: () => "Our keeper",
    can: (row) => {
      const roles = (row?.sameAs ?? []).filter((r) => r !== "keeper");
      if (roles.includes("rewards_authority")) return ["Our keeper signs with the rewards key. It posts reward rounds and the holder samples. Everything else it sends, anyone could send."];
      if (roles.some((r) => r === "upgrade_authority" || r === "admin" || r === "pending_admin" || r === "guardian" || r === "pending_rewards_authority")) return ["Our keeper's fee wallet is also one of the keys above. Read that key's lines."];
      return ["Our keeper's fee wallet holds no role. The rewards key is held by the same operator."];
    },
    cannot: null,
  },
};

// ---- one sentence per code ------------------------------------------------------------------------------------------
type Say = (v: Record<string, FactValue>, ctx: SayContext) => string;
const UNITS: Record<number, string> = { 0: "SOL", 1: "USDC" };
const unitFor = (v: Record<string, FactValue>, ctx: SayContext) => UNITS[num(v.quoteKind) ?? -1] ?? ctx.unit;
const decimalsFor = (v: Record<string, FactValue>) => num(v.quoteDecimals) ?? 9;

export const SAY_DISCLOSURE: Record<FactCode, Say> = {
  // group 1: enforced by the vault program
  fees_to_vault: () => "pump.fun pays this coin's creator fees to the vault's address. No person holds a key to that address.",
  not_bound: () => "This vault is not bound to a coin. Nothing on this page is in force.",
  split_locked: (v) => {
    const expired = slotList(text(v.heldExpiredSlots));
    const tail = [
      v.holdForfeited === true ? "The held fees were forfeited, so the creator share goes to buy and burn." : null,
      expired ? `${expired} ran out unclaimed, so that part of the creator share goes to buy and burn.` : null,
    ].filter(Boolean).join(" ");
    return `The split is locked. The program has no way to change it, for the creator or for us.${tail ? ` ${tail}` : ""}`;
  },
  split_locked_except_hold: () => "The split is locked. One thing can still move: if the held fees are forfeited, the creator share goes to buy and burn.",
  second_split: () => "Fees earned on the bonding curve use the first split, fees earned after graduation use the second.",
  platform_fee_fixed: (v) => (num(v.bps) === null ? `Platform fee: ${FEE_TO_CONFIRM}` : `The platform fee for this coin was fixed at launch: ${pctOf(num(v.bps)!)}.`),
  payout_recipients_fixed: () => "Payouts go only to the wallets stored in the vault. Whoever sends the transaction cannot choose where money goes.",
  buyback_limits: (v, ctx) => {
    const max = text(v.maxSpend);
    const most = max ? `${unitsOf(max, decimalsFor(v))} ${unitFor(v, ctx)}` : `an amount of ${unitFor(v, ctx)} read from pump.fun when the launch is made`;
    return `One buyback can spend at most ${most}, no sooner than ${span(num(v.minIntervalSecs) ?? 0)} after the last, and must refuse a fill worse than ${pctOf(num(v.maxSlippageBps) ?? 0)} below the quoted amount.`;
  },
  team_locked: (v) => {
    const expired = slotList(text(v.heldExpiredSlots));
    return `The team list and its percentages are permanent.${expired ? ` ${expired} was held for a claim link that nobody used in time. That share goes to buy and burn.` : ""}`;
  },
  team_locked_except_held: (v) => {
    const at = num(v.deadlineTs);
    const days = num(v.days);
    const when = at !== null ? `after ${dateOf(at)}` : days !== null ? `${span(days * DAY)} after launch` : "at its deadline";
    return `The team list is locked. Slot ${slotNo(num(v.slot) ?? 0)} is held for a claim link and will be set once, or go to buy and burn ${when}.`;
  },
  dev_lock: (v, ctx) => {
    const tokens = text(v.tokens);
    const bps = num(v.supplyBps);
    if (!tokens || bps === null) return "The coins the dev buy gets sit in a lock only the program can open.";
    return `${unitsOf(tokens, 6)} ${ctx.symbol ?? "coins"} from the dev buy, ${pctOf(bps)} of the supply, sit in a lock only the program can open.`;
  },
  dev_lock_none: () => "There is no locked dev buy on this coin.",
  dev_buy_pending: (v, ctx) => `A dev buy deposit of ${unitsOf(text(v.amount) ?? "0", decimalsFor(v))} ${unitFor(v, ctx)} is waiting in the vault. It has not bought anything yet.`,
  dev_schedule_fixed: (v) => `The cliff of ${span(num(v.cliffSecs) ?? 0)} and the vesting time of ${span(num(v.vestingSecs) ?? 0)} after it were fixed at launch and cannot be changed, locked or not.`,
  dev_holder_share: (v) => `${pctOf(num(v.bps) ?? 0)} of the locked coins can only ever go to eligible holders through milestones, or be burned. The creator cannot receive them.`,
  vest_from_graduation: (v) => {
    const at = num(v.startedAt);
    return v.graduated === true && at !== null
      ? `The dev lock's clock started when the coin graduated, on ${dateOf(at)}.`
      : "The dev lock's clock starts when the coin graduates, not at the dev buy. If the coin never graduates, these tokens stay locked for good.";
  },
  milestones_fixed: (v) => (num(v.count) === null ? "The milestone table was fixed at launch and cannot be changed." : `The milestone table, ${plural(num(v.count)!, "row", "rows")}, was fixed at launch and cannot be changed.`),
  reserve_deadline: (v) => {
    const at = num(v.ts);
    const days = num(v.days);
    const by = at !== null ? `by ${dateOf(at)}` : days !== null ? `within ${span(days * DAY)} of launch` : "by its deadline";
    return `Anything set aside and not released ${by} is used to buy and burn the coin anyway.`;
  },
  stall_on: (v, ctx) => {
    const floor = text(v.floor);
    const least = floor ? `at least ${unitsOf(floor, decimalsFor(v))} ${unitFor(v, ctx)} of rewards are` : "more than a small floor of rewards is";
    return `If ${least} waiting and our rewards key posts no real round for ${span(num(v.secs) ?? 0)}, anyone can send the waiting amount to buy and burn. It covers a keeper that has stopped, not one that posts bad rounds.`;
  },
  stall_dev_burn: (v) => `Holder coins from a reached milestone that are not handed out within ${span(num(v.secs) ?? 0)} are burned by the same rule.`,
  stall_off: () => "This vault has no fallback for stopped reward rounds. Waiting rewards stay in the vault until a round is posted.",
  trial_not_started: () => "The hold has not started. It starts when the vault is bound.",
  trial_running: (v) => {
    const end = num(v.endTs);
    const by = num(v.commitByTs);
    const until = end !== null ? `until ${stampOf(end)} at the earliest` : `for ${span(num(v.secs) ?? 0)} from launch at the earliest`;
    const collect = by !== null ? `by ${stampOf(by)}` : `within ${span(MIRROR.trialCommitWindowSecs)} after that`;
    return `The creator's fee share is held ${until}. If the creator walks away or does not collect it ${collect}, it goes to buy and burn and the rules lock. Collecting is one signature and promises nothing after it.`;
  },
  trial_commit_window: (v) => {
    const by = num(v.commitByTs);
    return `The hold is over and the creator has not collected the held fees yet. If the creator walks away or does not collect them${by !== null ? ` by ${stampOf(by)}` : " in time"}, they go to buy and burn and the rules lock.`;
  },
  trial_committed: () => "The creator collected the held fees. The hold is over. Collecting promised nothing after it.",
  trial_forfeited: (v) => {
    if (v.settled !== true) return "The creator did not collect the held fees in time. Anyone can now settle the hold. That sends them to buy and burn, and the creator share goes to buy and burn from then on.";
    return v.reason === "walked"
      ? "The creator walked away from the held fees. They went to buy and burn, and the creator share goes to buy and burn from now on."
      : "The creator did not collect the held fees in time. They went to buy and burn, and the creator share goes to buy and burn from now on.";
  },
  early_rule: (v) => `The window of ${plural(num(v.slots) ?? 0, "slot", "slots")} is stored in the vault and cannot change.`,

  // group 2: what the creator can still change
  split_open: () => "The creator can still change both splits, the team list and the buyback limits. A change applies to every fee not yet collected.",
  team_open: (v) => {
    const fixed = slotList(text(v.fixedSlots));
    return `The creator can change the team percentages for future fees. Fees already credited cannot be taken back.${fixed ? ` ${fixed} cannot be pointed at another wallet by the creator: a claim link holds it, or held it.` : ""}`;
  },
  reserve_deadline_open: (v) => {
    const at = num(v.ts);
    return at !== null
      ? `The creator can bring ${dateOf(at)} forward with at least ${span(MIRROR.minReserveNoticeSecs)}' notice, and can change the share set aside.`
      : `The creator can change the share set aside and its deadline, with at least ${span(MIRROR.minReserveNoticeSecs)}' notice.`;
  },
  stall_open: (v) => `The creator can change or remove the ${span(num(v.secs) ?? 0)} fallback.`,

  // group 3: needs someone to press the button
  cranks_open: () => "Collecting fees, buying back, burning, paying the team and sending reward claims happen only when a transaction asks for them. Any wallet can send those transactions. Our keeper sends them on a timer.",
  keeper_seen: (v) => `Our keeper last checked in at ${stampOf(num(v.lastOkAt) ?? 0)}.`,
  keeper_silent: (v, ctx) => `Our keeper has not checked in since ${stampOf(num(v.lastOkAt) ?? 0)}. ${ctx.crank ? "The vault tab has the buttons." : "Any wallet can send the steps with the SDK."}`,
  keeper_unknown: () => "We could not read when our keeper last ran.",
  readings_cranked: () => "Milestone readings are sent by our keeper and by anyone who wants to. A reading can be faked for a moment. A milestone needs a whole window of them.",

  // group 4: depends on somebody, and you are trusting it
  reward_lists_trusted: () => "Who gets how much of the holder rewards is worked out off chain and posted by one key of ours, the rewards key. The program cannot check that list against real balances.",
  reward_limits: (v) => {
    const delay = wait(num(v.claimDelaySecs) ?? MIRROR.rewardsClaimDelaySecs);
    return `What the program does enforce: one round per ${delay}, at most ${pctOf(num(v.maxBucketBps) ?? MIRROR.maxEpochBucketBps)} of the waiting rewards per round, no claims for ${delay} after a round is posted, and a second key, the guardian, can cancel a round until it expires.`;
  },
  reward_files_public: () => "Every round's inputs are published so anyone can recompute it.",
  reward_files_not_published: () => "Round files are not published on this build.",
  sampling_secret: () => "On this coin, rewards are weighted by time held. The moments balances are sampled are kept secret by us until each period ends, then revealed.",
  early_rule_operator: () => "Leaving early coins out of each round is done by our rewards key. The program cannot check it. The round files show the working.",
  held_share_open: (v) => {
    const at = num(v.deadlineTs);
    const days = num(v.days);
    const until = at !== null ? ` until ${dateOf(at)}` : days !== null ? ` for ${span(days * DAY)} from launch` : "";
    return `Slot ${slotNo(num(v.slot) ?? 0)}, ${pctOf(num(v.bps) ?? 0)} of the creator share, is held for a claim link${until}. If nobody claims in time it goes to buyback and burn, not to a team wallet. The creator keeps this link too and could claim it with any wallet. Nobody checks who claims.`;
  },
  held_share_claimed: (v) => `Slot ${slotNo(num(v.slot) ?? 0)}, ${pctOf(num(v.bps) ?? 0)} of the creator share, was held for a claim link and was claimed${text(v.wallet) ? ` by ${shortOf(text(v.wallet)!)}` : ""}. Nobody checked who claimed.`,
  held_share_expired: (v) => `Slot ${slotNo(num(v.slot) ?? 0)}, ${pctOf(num(v.bps) ?? 0)} of the creator share, was held for a claim link that nobody used in time. It goes to buyback and burn.`,
  keeper_signs_rewards: () => "Our keeper signs with the rewards key. It posts reward rounds and the holder samples. Everything else it sends, anyone could send.",
  keeper_no_role: () => "Our keeper's fee wallet holds no role. The rewards key is held by the same operator.",
  upgradeable: (v) => (v.authorityKnown === false
    ? "The program's upgrade key could not be read here, so treat the program as replaceable. New code could change anything on this page. This is the largest trust on the list."
    : "The program can be replaced by whoever holds its upgrade key. New code could change anything on this page. This is the largest trust on the list."),
  immutable: () => "The program has no upgrade key. Its code cannot be replaced.",
  admin_powers: (v) => `Our admin key can set the platform fee for coins launched from now on, never above ${pctOf(num(v.maxPlatformFeeBps) ?? MIRROR.maxPlatformFeeBps)}. It cannot change this coin's rules or fee, and cannot move its money.`,
  guardian_powers: (v) => `Our guardian key can cancel a reward round until the round expires, and can veto a new rewards key in the ${wait(num(v.rewardsKeyTimelockSecs) ?? MIRROR.rewardsKeyTimelockSecs)} before it takes effect. It cannot move money.`,
  rewards_key_pending: (v) => `A change of the rewards key is pending and can take effect from ${stampOf(num(v.effectiveAt) ?? 0)}. The guardian can veto it.`,
  not_audited: () => "No audit has been done.",
  preview_network: () => "This is a devnet preview. The money here is test money.",

  // group 5: pump.fun's part
  pump_sets_fee: () => "pump.fun sets the creator fee and can change it or send it somewhere else. If that happens the vault stops being fed, and this page says so once the binding check has run.",
  detached: (v) => `pump.fun no longer pays this coin's creator fees to this vault, seen ${dateOf(num(v.at) ?? 0)}. The vault keeps paying out what it already holds.`,
  pump_owns_market: () => "The supply, the bonding curve, the pool and all trading are pump.fun's. This site cannot change them.",
  pump_fee_rate_custom_pair: (v, ctx) => {
    const bps = num(v.bpsAtLaunch) ?? 0;
    const rate = bps > 0 ? `pump.fun recorded a creator fee rate of ${pctOf(bps)} for it at launch, and can change it.` : "Its creator fee follows pump.fun's own schedule, which pump.fun can change.";
    return `This coin is priced in ${ctx.unit}, not in SOL or USDC. ${rate} Whoever controls ${ctx.unit} can move this coin's price and market cap at will.`;
  },
  not_pump_holder_rewards: () => "These rewards come from this coin's vault and have to be claimed here. This is not pump.fun's holder rewards coin type. If pump.fun converts the coin to that type, the vault stops being fed and this page says so.",

  // group 6: what this coin is not
  no_rights: () => "Holding this coin gives no ownership, no vote and no claim on the vault, the creator or us.",
  rewards_not_promised: () => "Holder rewards exist only while trading produces creator fees, and only for eligible holders. They can be zero.",
};

// ---- the panel as lines ---------------------------------------------------------------------------------------------
/** `key` is the name `diffDisclosure` gives the line (`fact:<code>`, with `#<slot>` for a per-slot fact), or a fixed line's own name. */
export type PanelLine = { key: string; code: FactCode | null; text: string };
export type PanelGroup = { id: GroupId; title: string; lines: PanelLine[] };
export type PanelKey = { key: string; role: KeyRole; name: string; address: string | null; kind: string; sameAs: string | null; can: string[]; cannot: string | null };
export type Panel = { groups: PanelGroup[]; keys: PanelKey[] };

export const factKey = (f: Pick<Fact, "code" | "values">) => `fact:${f.code}${typeof f.values.slot === "number" ? `#${f.values.slot}` : ""}`;
export const keyRowKey = (k: Pick<KeyRow, "role" | "teamIndex">) => `key:${k.role}${k.teamIndex === null ? "" : `#${k.teamIndex}`}`;
export const sayFact = (f: Fact, ctx: SayContext): string => SAY_DISCLOSURE[f.code](f.values, ctx);

export function keyView(k: KeyRow, d: Pick<Disclosure, "locked">): PanelKey {
  const t = KEY_TEXT[k.role];
  const others = k.sameAs.filter((r) => r !== k.role);
  return {
    key: keyRowKey(k), role: k.role, name: t.name(k), address: k.address, kind: KIND_WORDS[k.kind],
    sameAs: others.length ? FINE.sameAs(others.map((r) => KEY_TEXT[r].name().toLowerCase()).join(", ")) : null,
    can: t.can(k, d), cannot: t.cannot,
  };
}

/** Every group of the panel, in order, each with its lines. Every group is always present, so a reader sees which are empty. */
export function panelView(d: Disclosure, ctx: SayContext): Panel {
  const codes = new Set(d.facts.map((f) => f.code));
  const fixed = (key: string, line: string): PanelLine => ({ key, code: null, text: line });
  const groups = GROUP_ORDER.map((id): PanelGroup => {
    const lines: PanelLine[] = [];
    if (id === "enforced" && codes.has("upgradeable") && d.state !== "unbound") lines.push(fixed("note:while-code", d.keys.some((k) => k.role === "upgrade_authority") ? GROUP_LINE.enforcedWhileCode : GROUP_LINE.enforcedWhileCodeUnread));
    for (const f of d.facts) {
      if (f.group !== id) continue;
      lines.push({ key: factKey(f), code: f.code, text: sayFact(f, ctx) });
      // the stall rule's last line follows whichever of its two facts comes last
      if ((f.code === "stall_on" && !codes.has("stall_dev_burn")) || f.code === "stall_dev_burn") lines.push(fixed("note:stall-operator", GROUP_LINE.stallOperator));
    }
    if (id === "creator_can") {
      if (d.state === "unbound") lines.push(fixed("note:creator-unbound", GROUP_LINE.creatorUnbound));
      else if (d.locked) lines.unshift(fixed("note:creator-locked", GROUP_LINE.creatorLocked));
      else lines.push(fixed("note:creator-can-lock", GROUP_LINE.creatorCanLock));
      if (codes.has("trial_running") || codes.has("trial_commit_window")) lines.push(fixed("note:creator-hold", GROUP_LINE.creatorHold));
    }
    if (id === "pumpfun") lines.push(fixed("note:notice", `${NOTICE}.`));
    return { id, title: GROUP_TITLE[id], lines };
  });
  return { groups, keys: d.keys.map((k) => keyView(k, d)) };
}

/** A line of a chain check, in words: what this page printed and what the chain says, for one name of `diffDisclosure`. */
export function differenceView(code: string, page: Disclosure, chain: Disclosure, ctx: SayContext): { label: string; page: string; chain: string } {
  const lineOf = (d: Disclosure): string | null => {
    const fact = d.facts.find((f) => factKey(f) === code);
    if (fact) return sayFact(fact, ctx);
    const row = d.keys.find((k) => keyRowKey(k) === code);
    if (row) {
      const k = keyView(row, d);
      return [k.address ?? FINE.noAddress, k.kind, k.sameAs, ...k.can].filter(Boolean).join(" ");
    }
    if (code === "state") return d.state;
    if (code === "locked") return d.locked ? "locked" : "not locked";
    if (code === "cluster" || code === "programId" || code === "mint") return String(d[code]);
    return null;
  };
  const fact = [...page.facts, ...chain.facts].find((f) => factKey(f) === code);
  const row = [...page.keys, ...chain.keys].find((k) => keyRowKey(k) === code);
  const label = fact ? GROUP_TITLE[fact.group] : row ? FINE.keyLine(KEY_TEXT[row.role].name(row)) : FINE.topLine(code === "programId" ? "program" : code);
  return { label, page: lineOf(page) ?? FINE.lineMissing, chain: lineOf(chain) ?? FINE.lineMissing };
}

// ---- before the launch: the panel this form makes -------------------------------------------------------------------
export type FormFacts = {
  /** The platform fee as read from the chain when the launch was priced, or null when nothing was read: "Fee to confirm". */
  platformFeeBps: number | null;
  /** The connected wallet that will launch, or null. */
  launcher: string | null;
  /** The cluster's name, printed and never interpreted. */
  cluster: string;
  /** True when the money on this cluster is test money. */
  preview: boolean;
  /** Unix seconds; only stamps the result. */
  now: number;
};
const QUOTE_KIND = { sol: 0, usdc: 1 } as const;
const QUOTE_DECIMALS = { sol: 9, usdc: 6 } as const;

/**
 * The panel a launch of this form will have the moment its vault is bound, as the SDK's `buildDisclosure` would give
 * it for that vault: the same codes in the same order. A value that only the chain can give (the vault's address,
 * the platform's keys, the coins a dev buy gets, a deadline fixed when the launch is priced) is null, and its
 * sentence then says so in days or says nothing about it. The keeper's facts and the round files are left out: they
 * are not the form's to state. test/disclosure.test.ts holds this to `buildDisclosure`, form by form.
 */
export function fromForm(input: Pick<LaunchInput, "split" | "locked" | "payoutWallet" | "devBuy" | "extras">, facts: FormFacts): Disclosure {
  const x = input.extras;
  const out: Fact[] = [];
  const say = (group: FactGroup, code: FactCode, values: Record<string, FactValue> = {}) => out.push({ group, code, values });
  const reserveBps = x.burn?.reserveBps ?? 0;
  const curve = splitOut(input.split, reserveBps);
  const pool = splitOut(x.gradSplit ?? input.split, reserveBps);
  const splitValues = {
    curveBuybackBps: curve.buybackBurnBps, curveHoldersBps: curve.holderRewardsBps, curveCreatorBps: curve.creatorPayoutBps, curveReserveBps: curve.burnReserveBps,
    poolBuybackBps: pool.buybackBurnBps, poolHoldersBps: pool.holderRewardsBps, poolCreatorBps: pool.creatorPayoutBps, poolReserveBps: pool.burnReserveBps,
  };
  const quoteKind = QUOTE_KIND[x.pair];
  const quoteDecimals = QUOTE_DECIMALS[x.pair];
  const team: TeamMember[] = x.team ?? [{ wallet: input.payoutWallet, bps: 10_000 }];
  const openSlots = team.flatMap((t, slot) => (t.held ? [slot] : []));
  const holdPending = x.trial !== null;
  const unsettled = holdPending || openSlots.length > 0;
  const devHolder = input.devBuy ? devHolderBps(x) : 0;
  const devHasShares = devHolder > 0;
  const hasHolderShare = curve.holderRewardsBps > 0 || pool.holderRewardsBps > 0;
  const hasRewards = hasHolderShare || devHasShares;
  const milestones = mergeMilestones(x.burn?.milestones ?? [], input.devBuy ? (x.devMilestones ?? []) : [], quoteDecimals);
  const list = (slots: number[]) => (slots.length ? slots.join(",") : null);

  // group 1
  say("enforced", "fees_to_vault", { inbox: null });
  if (input.locked) {
    if (!unsettled) {
      say("enforced", "split_locked", { ...splitValues, holdForfeited: false, heldExpiredSlots: null });
      say("enforced", "team_locked", { members: team.length, heldExpiredSlots: null });
    } else {
      if (holdPending) say("enforced", "split_locked_except_hold", { ...splitValues, endTs: null, commitByTs: null });
      for (const slot of openSlots) say("enforced", "team_locked_except_held", { slot, bps: team[slot].bps, deadlineTs: null, members: team.length, days: x.claimDays });
    }
  }
  if (!unsettled) say("enforced", "payout_recipients_fixed");
  if (curve.buybackBurnBps !== pool.buybackBurnBps || curve.holderRewardsBps !== pool.holderRewardsBps || curve.creatorPayoutBps !== pool.creatorPayoutBps) say("enforced", "second_split", { graduated: false });
  say("enforced", "platform_fee_fixed", { bps: facts.platformFeeBps });
  // the site's own three limits (lib/launch.ts BUYBACK_LIMITS); a USDC coin's first limit is read from pump.fun at pricing
  say("enforced", "buyback_limits", { maxSpend: x.pair === "sol" ? "250000000" : null, minIntervalSecs: 60, maxSlippageBps: 300, quoteKind, quoteDecimals });
  if (x.trial) say("enforced", "trial_running", { secs: x.trial.days * DAY, endTs: null, commitByTs: null, held: "0" });
  if (input.devBuy) {
    say("enforced", "dev_lock", { tokens: null, supplyBps: null, released: "0" });
    if (devHasShares) say("enforced", "dev_holder_share", { tokens: null, bps: devHolder });
    say("enforced", "dev_schedule_fixed", { cliffSecs: input.devBuy.cliffDays * DAY, vestingSecs: (input.devBuy.vestDays - input.devBuy.cliffDays) * DAY });
    if (x.vestFromGraduation) say("enforced", "vest_from_graduation", { graduated: false, startedAt: null });
  } else {
    say("enforced", "dev_lock_none");
  }
  if (milestones.length > 0 && x.confirmHours !== null) say("enforced", "milestones_fixed", { count: milestones.length });
  if (x.burn) say("enforced", "reserve_deadline", { ts: null, days: x.burn.deadlineDays });
  if (x.stallDays !== null) {
    say("enforced", "stall_on", { secs: x.stallDays * DAY, floor: x.pair === "sol" ? MIRROR.stallFloorLamports : null, quoteKind, quoteDecimals, dueSince: null, releaseAt: null });
    if (devHasShares) say("enforced", "stall_dev_burn", { secs: x.stallDays * DAY });
  } else if (hasRewards) {
    say("enforced", "stall_off");
  }
  if (x.early) say("enforced", "early_rule", { slots: x.early.windowSlots });

  // group 2
  if (!input.locked) {
    say("creator_can", "split_open", splitValues);
    say("creator_can", "team_open", { members: team.length, fixedSlots: list(openSlots) });
    if (x.burn) say("creator_can", "reserve_deadline_open", { ts: null });
    if (x.stallDays !== null) say("creator_can", "stall_open", { secs: x.stallDays * DAY });
  }

  // group 3 (the keeper's heartbeat is not the form's to state)
  say("needs_crank", "cranks_open");
  if (milestones.length > 0 && x.confirmHours !== null) say("needs_crank", "readings_cranked");

  // group 4
  if (hasRewards) {
    say("needs_operator", "reward_lists_trusted", { rewardsAuthority: null });
    say("needs_operator", "reward_limits", { claimDelaySecs: MIRROR.rewardsClaimDelaySecs, maxBucketBps: MIRROR.maxEpochBucketBps, minClaimWindowSecs: null });
    if (x.loyalty) say("needs_operator", "sampling_secret");
  }
  if (x.early) say("needs_operator", "early_rule_operator", { slots: x.early.windowSlots });
  for (const slot of openSlots) say("needs_operator", "held_share_open", { slot, bps: team[slot].bps, deadlineTs: null, days: x.claimDays });
  // Not read before a launch, and never called immutable without having been seen to be.
  say("needs_operator", "upgradeable", { authority: null, authorityKnown: false });
  say("needs_operator", "admin_powers", { maxPlatformFeeBps: MIRROR.maxPlatformFeeBps, platformFeeBps: facts.platformFeeBps, minClaimWindowSecs: null, allowedQuoteKinds: null });
  say("needs_operator", "guardian_powers", { rewardsKeyTimelockSecs: MIRROR.rewardsKeyTimelockSecs });
  say("needs_operator", "not_audited");
  if (facts.preview) say("needs_operator", "preview_network", { cluster: facts.cluster });

  // group 5
  say("pumpfun", "pump_sets_fee");
  say("pumpfun", "pump_owns_market");
  if (hasHolderShare) say("pumpfun", "not_pump_holder_rewards");

  // group 6
  say("rights", "no_rights");
  if (hasRewards) say("rights", "rewards_not_promised");

  // The keys the form knows. The platform's own keys are read from the chain once the coin exists.
  const row = (role: KeyRole, address: string | null, extra: Partial<KeyRow> = {}): KeyRow => ({ role, address, kind: address ? "wallet" : "none", sameAs: [], effectiveAt: null, teamIndex: null, teamBps: null, held: null, ...extra });
  const keys: KeyRow[] = [];
  if (facts.launcher) keys.push(row("launcher", facts.launcher));
  if (input.payoutWallet) keys.push(row("creator_wallet", input.payoutWallet));
  for (const [slot, t] of team.entries()) keys.push(row("team", t.held ? null : t.wallet || null, { teamIndex: slot, teamBps: t.bps, held: t.held ? "open" : null }));
  for (const k of keys) {
    if (!k.address) continue;
    const others = new Set(keys.filter((o) => o !== k && o.address === k.address && o.role !== k.role).map((o) => o.role));
    k.sameAs = KEY_ROLES.filter((r) => others.has(r));
  }
  return { schema: 1, cluster: facts.cluster, programId: "", mint: "", slot: null, readAt: Math.floor(facts.now), state: "active", locked: input.locked, facts: out, keys };
}

// ---- after the launch: the keeper's rows as the SDK's input -------------------------------------------------------
/** `T` with every address as base58 text. The SDK's `buildDisclosure` reads an address either way. */
export type Plain<T> = T extends PublicKey ? string : T extends bigint | string | number | boolean | null | undefined ? T : { [K in keyof T]: Plain<T[K]> };
export type PlainDisclosureInput = Plain<DisclosureInput>;

type Stamp = Date | null;
/** The columns of `coins` the panel reads (packages/db: 0001, 0003, 0005). NUMERIC and BIGINT arrive as text. */
export type CoinDisclosureRow = {
  mint: string; inbox: string; launcher: string; creator_wallet: string; locked: boolean; active: boolean;
  detached_at: Stamp; vault_graduated: boolean; graduated_at: Stamp;
  quote_mint: string; quote_token_program: string; quote_kind: number; quote_decimals: number; seed: string; pump_creator_fee_bps_at_launch: number;
  platform_fee_bps: number; buyback_bps: number; holders_bps: number; creator_bps: number; reserve_bps: number;
  bonding_buyback_bps: number | null; bonding_holders_bps: number | null; bonding_creator_bps: number | null; bonding_reserve_bps: number | null;
  graduated_buyback_bps: number | null; graduated_holders_bps: number | null; graduated_creator_bps: number | null; graduated_reserve_bps: number | null;
  buyback_max_spend_lamports: string; buyback_min_interval_secs: string; buyback_max_slippage_bps: number;
  loyalty_mode: number; reserve_deadline: Stamp; rewards_lamports: string;
  dev_buy_pending_lamports: string; dev_buy_done: boolean; dev_cliff_secs: string; dev_vesting_secs: string; dev_lock_start: Stamp;
  dev_locked_tokens: string; dev_released_tokens: string; dev_has_shares: boolean; dev_holder_alloc_tokens: string; has_milestones: boolean;
  rewards_stall_secs: string | number; rewards_due_since: Stamp; sniper_window_slots: number; dev_vest_start: number;
  trial_secs: number; trial_state: number; trial_end: Stamp; trial_escrow_lamports: string; held_expired: number;
};
export type TeamDisclosureRow = { wallet: string; bps: number; owed: string };
export type HeldDisclosureRow = { idx: number; address: string; status: "open" | "claimed" | "expired"; deadline: Date; wallet: string | null };
export type PlatformDisclosureRow = {
  admin: string; pending_admin: string | null; guardian: string; rewards_authority: string; pending_rewards_authority: string | null; rewards_authority_effective_at: Stamp;
  treasury: string; platform_fee_bps: number; min_claim_window_secs: string; allowed_quote_kinds: number;
  upgrade_authority: string | null; upgrade_authority_known: boolean; key_kinds: Record<string, string> | null;
};
export type DisclosureRows = {
  programId: string;
  coin: CoinDisclosureRow; team: TeamDisclosureRow[]; milestoneCount: number; held: HeldDisclosureRow[]; platform: PlatformDisclosureRow;
  /** The keeper's fee wallet and when any of its tasks last finished well (`keeper_heartbeat`); null when there is no row. */
  keeper: { address: string | null; lastOkAt: Date | null } | null;
  /** True when the coin's latest reward round has a row in `epoch_files`. */
  rewardFilesPublished: boolean;
  /** Kinds read for the coin's own addresses (launcher, creator wallet, team), which `platform_state` does not keep. */
  coinKeyKinds: Record<string, KeyKind>;
  cluster: string; preview: boolean;
  /** Unix seconds. */
  now: number;
};
/** The all-zero address: how the program writes "none". */
export const NO_ADDRESS = "11111111111111111111111111111111";
const HELD_STATUS = { open: 0, claimed: 2, expired: 3 } as const;
const KINDS: readonly string[] = ["wallet", "program_account", "program", "missing", "none"];

/**
 * The keeper's rows for one coin as the input of the SDK's `buildDisclosure`: column for column what the keeper
 * wrote from the vault, the platform account and the held shares, so the panel built from the database is the panel
 * a chain read builds, as of the keeper's last pass. Pure. Throws nothing: the caller has already refused a missing row.
 */
export function inputFromRows(r: DisclosureRows): PlainDisclosureInput {
  const c = r.coin;
  const big = (v: string | number | null | undefined) => BigInt(v ?? 0);
  const unix = (d: Stamp) => (d ? BigInt(Math.floor(d.getTime() / 1000)) : BigInt(0));
  const inForce = { buybackBps: c.buyback_bps, holdersBps: c.holders_bps, creatorBps: c.creator_bps, reserveBps: c.reserve_bps };
  // a row written before version 2 keeps one split: it is both
  const phase = (buyback: number | null, holders: number | null, creator: number | null, reserve: number | null) =>
    (buyback === null || holders === null || creator === null ? inForce : { buybackBps: buyback, holdersBps: holders, creatorBps: creator, reserveBps: reserve ?? 0 });
  const p = r.platform;
  const keyKinds: Record<string, KeyKind> = { ...r.coinKeyKinds };
  for (const [address, kind] of Object.entries(p.key_kinds ?? {})) if (KINDS.includes(kind)) keyKinds[address] = kind as KeyKind;
  return {
    programId: r.programId,
    vault: {
      mint: c.mint, inbox: c.inbox, authority: c.launcher, creatorWallet: c.creator_wallet, locked: c.locked, active: c.active,
      detachedAt: unix(c.detached_at), graduated: c.vault_graduated, graduatedAt: unix(c.graduated_at),
      quote: { kind: Number(c.quote_kind) as PlainDisclosureInput["vault"]["quote"]["kind"], mint: c.quote_mint, tokenProgram: c.quote_token_program },
      quoteDecimals: Number(c.quote_decimals), seed: big(c.seed), pumpCreatorFeeBpsAtLaunch: Number(c.pump_creator_fee_bps_at_launch),
      platformFeeBps: Number(c.platform_fee_bps),
      splits: [phase(c.bonding_buyback_bps, c.bonding_holders_bps, c.bonding_creator_bps, c.bonding_reserve_bps), phase(c.graduated_buyback_bps, c.graduated_holders_bps, c.graduated_creator_bps, c.graduated_reserve_bps)],
      team: r.team.map((t) => ({ wallet: t.wallet, bps: Number(t.bps), owed: big(t.owed) })),
      buybackMaxSpend: big(c.buyback_max_spend_lamports), buybackMinIntervalSecs: big(c.buyback_min_interval_secs), buybackMaxSlippageBps: Number(c.buyback_max_slippage_bps),
      loyaltyMode: Number(c.loyalty_mode), reserveDeadlineTs: unix(c.reserve_deadline), rewardsAmount: big(c.rewards_lamports),
      devBuyPendingAmount: big(c.dev_buy_pending_lamports), devBuyDone: c.dev_buy_done, devCliffSecs: big(c.dev_cliff_secs), devVestingSecs: big(c.dev_vesting_secs), devLockStartTs: unix(c.dev_lock_start),
      devLockedTokens: big(c.dev_locked_tokens), devReleasedTokens: big(c.dev_released_tokens), devHasShares: c.dev_has_shares, devHolderAllocTokens: big(c.dev_holder_alloc_tokens),
      hasMilestones: c.has_milestones,
      rewardsStallSecs: Number(c.rewards_stall_secs), rewardsDueSince: unix(c.rewards_due_since), sniperWindowSlots: Number(c.sniper_window_slots), devVestStart: Number(c.dev_vest_start),
      trialSecs: Number(c.trial_secs), trialState: Number(c.trial_state), trialEndTs: unix(c.trial_end), trialEscrowAmount: big(c.trial_escrow_lamports), heldExpired: Number(c.held_expired),
    },
    platform: {
      admin: p.admin, pendingAdmin: p.pending_admin ?? NO_ADDRESS, guardian: p.guardian, treasury: p.treasury,
      rewardsAuthority: p.rewards_authority, pendingRewardsAuthority: p.pending_rewards_authority ?? NO_ADDRESS, rewardsAuthorityEffectiveAt: unix(p.rewards_authority_effective_at),
      platformFeeBps: Number(p.platform_fee_bps), minClaimWindowSecs: big(p.min_claim_window_secs), allowedQuoteKinds: Number(p.allowed_quote_kinds),
    },
    milestones: c.has_milestones ? { count: r.milestoneCount } : null,
    heldShares: r.held.map((h) => ({
      address: h.address, slot: Number(h.idx), status: HELD_STATUS[h.status], deadlineTs: unix(h.deadline), wallet: h.wallet ?? NO_ADDRESS,
      open: h.status === "open", claimed: h.status === "claimed", expired: h.status === "expired",
    })),
    // null = immutable, undefined = the keeper could not read it: never called immutable unseen
    upgradeAuthority: p.upgrade_authority_known ? p.upgrade_authority : undefined,
    keyKinds,
    keeper: r.keeper ? { address: r.keeper.address, lastOkAt: r.keeper.lastOkAt ? Math.floor(r.keeper.lastOkAt.getTime() / 1000) : null } : null,
    rewardFilesPublished: r.rewardFilesPublished,
    cluster: r.cluster, preview: r.preview, slot: null, now: r.now,
  };
}
/** Every address of a coin's own key rows: the ones `platform_state.key_kinds` does not cover. */
export const coinAddresses = (coin: Pick<CoinDisclosureRow, "launcher" | "creator_wallet">, team: Pick<TeamDisclosureRow, "wallet">[], keeper: string | null): string[] =>
  [...new Set([coin.launcher, coin.creator_wallet, ...team.map((t) => t.wallet), ...(keeper ? [keeper] : [])])];

// ---- the example coin -----------------------------------------------------------------------------------------------
const EXAMPLE_LAUNCHER = "ExampLeLauncher11111111111111111111111111111";
/**
 * The example coin's panel (lib/platform-shared.ts EXAMPLE_COIN): a locked 60 / 25 / 15 coin with a locked dev buy.
 * Made up like the rest of that coin and printed under FINE.example. Its platform fee was never read: Fee to confirm.
 * No platform key is listed, because none was read.
 */
export const EXAMPLE_DISCLOSURE: Disclosure = {
  ...fromForm(
    {
      split: { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500 }, locked: true, payoutWallet: EXAMPLE_LAUNCHER,
      devBuy: { amount: 1, cliffDays: 30, vestDays: 180 },
      extras: { pair: "sol", gradSplit: null, loyalty: null, minEligibleCoins: null, team: null, burn: null, devMilestones: null, confirmHours: null, claimDays: null, early: null, stallDays: null, trial: null, vestFromGraduation: false },
    },
    { platformFeeBps: null, launcher: EXAMPLE_LAUNCHER, cluster: "devnet", preview: true, now: Date.parse("2026-11-28T09:00:00Z") / 1000 },
  ),
  mint: "ExampLe1111111111111111111111111111111111pump",
};

// ---- every sentence this file can print, for test/copy-rules.test.ts --------------------------------------------------
const SAMPLE_CTX: SayContext[] = [{ symbol: "BRICK", unit: "SOL", crank: true }, { symbol: null, unit: "Ab12...Yz89", crank: false }];
const T = 1_800_000_000;
/** Values that reach every branch of every sentence. test/disclosure.test.ts fails when a code has no sample here. */
export const SAMPLES: Record<FactCode, Record<string, FactValue>[]> = {
  fees_to_vault: [{}], not_bound: [{}], detached: [{ at: T }],
  split_locked: [{ holdForfeited: false, heldExpiredSlots: null }, { holdForfeited: true, heldExpiredSlots: "1" }, { holdForfeited: false, heldExpiredSlots: "0,2,3" }],
  split_locked_except_hold: [{ endTs: T, commitByTs: T + 14 * DAY }], split_open: [{}], second_split: [{ graduated: false }],
  platform_fee_fixed: [{ bps: 100 }, { bps: null }], payout_recipients_fixed: [{}],
  buyback_limits: [{ maxSpend: "250000000", minIntervalSecs: 60, maxSlippageBps: 300, quoteKind: 0, quoteDecimals: 9 }, { maxSpend: null, minIntervalSecs: 60, maxSlippageBps: 300, quoteKind: 1, quoteDecimals: 6 }, { maxSpend: "12500000", minIntervalSecs: 1, maxSlippageBps: 250, quoteKind: 2, quoteDecimals: 6 }],
  team_locked: [{ members: 1, heldExpiredSlots: null }, { members: 3, heldExpiredSlots: "1" }],
  team_locked_except_held: [{ slot: 1, bps: 2500, deadlineTs: T, members: 2 }, { slot: 0, bps: 2500, deadlineTs: null, members: 2, days: 90 }, { slot: 0, bps: 2500, deadlineTs: null, members: 2 }],
  team_open: [{ members: 1, fixedSlots: null }, { members: 3, fixedSlots: "0,2" }],
  dev_lock: [{ tokens: "20000000000000", supplyBps: 200, released: "0" }, { tokens: null, supplyBps: null, released: "0" }],
  dev_lock_none: [{}], dev_buy_pending: [{ amount: "500000000", quoteKind: 0, quoteDecimals: 9 }],
  dev_schedule_fixed: [{ cliffSecs: 30 * DAY, vestingSecs: 150 * DAY }, { cliffSecs: 0, vestingSecs: 90 }], dev_holder_share: [{ tokens: "5000000000000", bps: 2500 }],
  vest_from_graduation: [{ graduated: false, startedAt: null }, { graduated: true, startedAt: T }],
  milestones_fixed: [{ count: 1 }, { count: 4 }, { count: null }],
  reserve_deadline: [{ ts: T }, { ts: null, days: 90 }, { ts: null }], reserve_deadline_open: [{ ts: T }, { ts: null }],
  stall_on: [{ secs: 30 * DAY, floor: "50000000", quoteKind: 0, quoteDecimals: 9, dueSince: null, releaseAt: null }, { secs: 30 * DAY, floor: null, quoteKind: 1, quoteDecimals: 6 }],
  stall_dev_burn: [{ secs: 30 * DAY }], stall_open: [{ secs: 30 * DAY }], stall_off: [{}],
  trial_not_started: [{ secs: 14 * DAY }],
  trial_running: [{ secs: 14 * DAY, endTs: T, commitByTs: T + 14 * DAY, held: "0" }, { secs: 14 * DAY, endTs: null, commitByTs: null, held: "0" }],
  trial_commit_window: [{ secs: 14 * DAY, endTs: T, commitByTs: T + 14 * DAY, held: "1" }, { secs: 14 * DAY, endTs: T, commitByTs: null }],
  trial_committed: [{ secs: 14 * DAY }],
  trial_forfeited: [{ reason: "walked", settled: true }, { reason: "lapsed", settled: true }, { reason: "lapsed", settled: false }],
  held_share_open: [{ slot: 1, bps: 2500, deadlineTs: T }, { slot: 1, bps: 2500, deadlineTs: null, days: 90 }, { slot: 1, bps: 2500, deadlineTs: null }],
  held_share_claimed: [{ slot: 1, bps: 2500, deadlineTs: T, wallet: "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW" }, { slot: 1, bps: 2500, deadlineTs: null }],
  held_share_expired: [{ slot: 1, bps: 2500, deadlineTs: T }],
  early_rule: [{ slots: 1 }, { slots: 50 }], early_rule_operator: [{ slots: 50 }],
  cranks_open: [{}], keeper_seen: [{ lastOkAt: T }], keeper_silent: [{ lastOkAt: T }], keeper_unknown: [{}], keeper_signs_rewards: [{ address: "x" }], keeper_no_role: [{ address: "x" }],
  reward_lists_trusted: [{}], reward_limits: [{ claimDelaySecs: 86_400, maxBucketBps: 5000, minClaimWindowSecs: 259_200 }, { claimDelaySecs: 6, maxBucketBps: 5000 }],
  reward_files_public: [{}], reward_files_not_published: [{}], sampling_secret: [{}], readings_cranked: [{}],
  upgradeable: [{ authority: "x", authorityKnown: true }, { authority: null, authorityKnown: false }], immutable: [{}],
  admin_powers: [{ maxPlatformFeeBps: 1000 }], guardian_powers: [{ rewardsKeyTimelockSecs: 172_800 }], rewards_key_pending: [{ address: "x", effectiveAt: T }],
  pump_sets_fee: [{}], pump_owns_market: [{}], pump_fee_rate_custom_pair: [{ bpsAtLaunch: 30 }, { bpsAtLaunch: 0 }], not_pump_holder_rewards: [{}],
  no_rights: [{}], rewards_not_promised: [{}], not_audited: [{}], preview_network: [{ cluster: "devnet" }],
};
const SAMPLE_ROWS: Parameters<KeyText["can"]>[0][] = [
  undefined,
  { teamBps: 2500, held: null, effectiveAt: null, sameAs: [] },
  { teamBps: 2500, held: "open", effectiveAt: T, sameAs: ["rewards_authority"] },
  { teamBps: 2500, held: "expired", effectiveAt: null, sameAs: ["admin"] },
  { teamBps: 2500, held: "claimed", effectiveAt: null, sameAs: ["launcher"] },
];
const fineLines = (): string[] => Object.values(FINE).flatMap((v): string[] => {
  if (typeof v === "string") return [v];
  const fn = v as (...args: never[]) => string;
  // templates of this deck take a slot or a count, a time, a name or a list of roles
  return [1, 3].flatMap((n) => [(fn as (a: unknown, b: unknown) => string)(n, "2027-01-31 14:05 UTC"), (fn as (a: unknown, b: unknown) => string)(n === 1 ? "split" : "launcher, creator wallet", "2027-01-31 14:05 UTC")]);
});
export const ALL: string[] = [...new Set([
  NOTICE, PREVIEW, FEE_TO_CONFIRM,
  ...fineLines(),
  ...Object.values(GROUP_TITLE), ...Object.values(GROUP_LINE), ...Object.values(KIND_WORDS), ...Object.values(CLAUSE_TEXT),
  ...KEY_ROLES.flatMap((role) => [KEY_TEXT[role].name(), KEY_TEXT[role].name({ teamIndex: 2 }), ...(KEY_TEXT[role].cannot ? [KEY_TEXT[role].cannot] : []), ...SAMPLE_ROWS.flatMap((row) => [...KEY_TEXT[role].can(row, { locked: true }), ...KEY_TEXT[role].can(row, { locked: false })])]),
  ...FACT_CODES.flatMap((code) => SAMPLES[code].flatMap((values) => SAMPLE_CTX.map((ctx) => SAY_DISCLOSURE[code](values, ctx)))),
  ...SAMPLE_CTX.flatMap((ctx) => panelView(EXAMPLE_DISCLOSURE, ctx).groups.flatMap((g) => g.lines.map((l) => l.text))),
])];
