// The launch form's six extras (the pair, a second split after graduation, loyalty weighting, a team, burn
// milestones, dev-lock milestones) and the version 3 rules that sit beside them (the early window, the stall rule,
// "hold my fee share first", the lock clock from graduation, team shares held for a claim link): what is typed, what
// it parses to, every rule, and the one mapping onto what @bop/sdk's launch builder takes. No React and no chain library here, so every rule and the mapping have tests.
// This file imports nothing from lib/launch.ts (that file imports this one).
import type { Split } from "@/components/FeeSplitter";
import { base58Decode } from "./base58";
import { EARLY, GRAD, HELD, HOLD, STALL } from "./copy/form";

// ---- limits -------------------------------------------------------------------------------------------------------
// Mirrors of @bop/sdk's constants (packages/sdk/src/constants.ts), kept as plain numbers so the form does not load
// the chain libraries to check a field. test/launch-extras.test.ts fails if one drifts from the SDK's.
export const EXTRA_LIMITS = {
  bps: 10_000,
  maxTeam: 8,
  maxMilestones: 8,
  maxDevReleaseBps: 2_500,
  /** Seconds: 1 to 30 days. */
  minLookbackSecs: 86_400,
  maxLookbackSecs: 2_592_000,
  /** Coin base units (6 decimals): 10,000 and 1,000,000 coins. */
  minEligibleFloor: "10000000000",
  minEligibleCeil: "1000000000000",
  /** Seconds: the program takes a deadline 7 to 730 days away. */
  minDeadlineSecs: 7 * 86_400,
  maxDeadlineSecs: 730 * 86_400,
  /** Seconds: how long readings must hold. A multiple of `intervalSecs`. */
  intervalSecs: 300,
  minConfirmSecs: 3_600,
  minConfirmSecsDev: 21_600,
  maxConfirmSecs: 604_800,
  /** Token quotes: the most one buyback spends is never below seed / this. */
  seedMaxSpendDivisor: 3_000,
  /** Seconds: a hold lasts 3 to 90 days, and the creator then has 14 days to collect. */
  minTrialSecs: 3 * 86_400,
  maxTrialSecs: 90 * 86_400,
  trialCommitSecs: 14 * 86_400,
  /** Seconds: with the lock clock starting at graduation, cliff plus vesting is at least 7 days. */
  minGradVestSecs: 7 * 86_400,
  /** Seconds: a held share's claim deadline is 30 to 730 days away when the share is registered. */
  minHeldSecs: 30 * 86_400,
  maxHeldSecs: 730 * 86_400,
  /** Slots: the longest early window the program stores. */
  maxSniperSlots: 150,
  /** Seconds: a stall period is 14 to 365 days. */
  minStallSecs: 14 * 86_400,
  maxStallSecs: 365 * 86_400,
} as const;
const DAY = 86_400;
const HOUR = 3_600;
const COIN = 1_000_000;
/**
 * What the form accepts, in the units it asks for. The deadline keeps one day of room inside the program's 7 to 730
 * days (the SDK itself wants 300 seconds each side): pricing, signing and a retried second transaction all happen
 * after the deadline is fixed.
 */
export const FORM_LIMITS = {
  boostPct: { min: 0, max: EXTRA_LIMITS.bps / 100 },
  lookbackDays: { min: EXTRA_LIMITS.minLookbackSecs / DAY, max: EXTRA_LIMITS.maxLookbackSecs / DAY },
  eligibleCoins: { min: Number(EXTRA_LIMITS.minEligibleFloor) / COIN, max: Number(EXTRA_LIMITS.minEligibleCeil) / COIN },
  deadlineDays: { min: EXTRA_LIMITS.minDeadlineSecs / DAY + 1, max: EXTRA_LIMITS.maxDeadlineSecs / DAY - 1 },
  confirmHours: { min: EXTRA_LIMITS.minConfirmSecs / HOUR, minDev: EXTRA_LIMITS.minConfirmSecsDev / HOUR, max: EXTRA_LIMITS.maxConfirmSecs / HOUR },
  devReleasePct: { min: 1, max: EXTRA_LIMITS.maxDevReleaseBps / 100 },
  /** A reading is typed in whole SOL or USDC; this keeps it far inside what a number holds exactly. */
  capMax: 1_000_000_000,
  /** "Hold my fee share first": the program's own range, in days. `commitDays` is how long the creator then has to collect. */
  trialDays: { min: EXTRA_LIMITS.minTrialSecs / DAY, max: EXTRA_LIMITS.maxTrialSecs / DAY },
  commitDays: EXTRA_LIMITS.trialCommitSecs / DAY,
  /** The lock clock from graduation: the vesting (the cliff sits inside it) is at least this many days. */
  gradVestDays: { min: EXTRA_LIMITS.minGradVestSecs / DAY },
  /**
   * A claim link's deadline. The program takes 30 to 730 days counted from the moment the share is registered; the
   * form keeps a day of room each side, as the burn deadline does: the deadline is fixed when the launch is priced
   * and the launch lands later.
   */
  claimDays: { min: EXTRA_LIMITS.minHeldSecs / DAY + 1, max: EXTRA_LIMITS.maxHeldSecs / DAY - 1 },
  /** The early windows the form offers, in slots. The program stores any number up to `maxSniperSlots`. */
  earlySlots: [1, 10, 50, 150],
  /** The one stall period the site sends when the rule is on. */
  stallDays: 30,
  /** The most team shares one launch may hold for a claim link. A site limit: the launch has to stay small enough to send. */
  maxHeld: 2,
} as const;
const ZERO_KEY = "11111111111111111111111111111111";

export type Pair = "sol" | "usdc";
export const PAIR_UNIT: Record<Pair, string> = { sol: "SOL", usdc: "USDC" };
export const PAIR_DECIMALS: Record<Pair, number> = { sol: 9, usdc: 6 };

// ---- what is typed ------------------------------------------------------------------------------------------------
/** `to`: "wallet" (the default) names a wallet now; "link" holds the share in the vault for a claim link and names nobody. */
export type TeamRow = { to?: "wallet" | "link"; wallet: string; pct: string };
export type MilestoneRow = { cap: string; releasePct: string };
export type ExtrasValues = {
  pair: Pair;
  gradOn: boolean; gradSplit: Split;
  loyaltyOn: boolean; loyaltyBoostPct: string; loyaltyLookbackDays: string;
  /** Shared by loyalty weighting and dev-lock milestones: one number in the vault. */
  minEligibleCoins: string;
  teamOn: boolean; team: TeamRow[];
  burnOn: boolean; reservePct: string; reserveDeadlineDays: string; burnMilestones: MilestoneRow[];
  devMsOn: boolean; devMilestones: MilestoneRow[];
  /** Shared by both milestone lists: the vault keeps one table with one confirmation time. */
  confirmHours: string;
  /** Shared by every team row that is held for a claim link: days from launch until an unclaimed share goes to buy and burn. */
  claimDays: string;
  /** F3: coins bought in the first `earlySlots` slots never count for holder rewards. */
  earlyOn: boolean; earlySlots: string;
  /** F1: the stall rule. When on, the site sends FORM_LIMITS.stallDays. */
  stallOn: boolean;
  /** F5: "hold my fee share first". */
  trialOn: boolean; trialDays: string;
  /** F6: when the dev lock's clock starts. */
  vestFrom: "buy" | "graduation";
};
/** The site's starting values. Everything is off: a launch that never opens the extras step is the launch it always was. */
export function extrasDefaults(split: Split): ExtrasValues {
  return {
    pair: "sol",
    gradOn: false, gradSplit: split,
    loyaltyOn: false, loyaltyBoostPct: "50", loyaltyLookbackDays: "7",
    minEligibleCoins: String(FORM_LIMITS.eligibleCoins.min),
    teamOn: false, team: [{ wallet: "", pct: "100" }],
    burnOn: false, reservePct: "10", reserveDeadlineDays: "90", burnMilestones: [],
    devMsOn: false, devMilestones: [],
    confirmHours: "6",
    claimDays: "90",
    earlyOn: false, earlySlots: "10",
    stallOn: false,
    trialOn: false, trialDays: "14",
    vestFrom: "buy",
  };
}

// ---- what it parses to --------------------------------------------------------------------------------------------
/** `cap` is whole SOL or USDC; NaN when the text is not a number. `releaseBps` likewise. */
export type Milestone = { cap: number; releaseBps: number };
/** Each option is null while it is off (or cannot be used), so nothing about it is checked or sent. */
export type LaunchExtras = {
  pair: Pair;
  gradSplit: Split | null;
  loyalty: { boostBps: number; lookbackDays: number } | null;
  /** Whole coins. Set exactly when loyalty weighting or dev-lock milestones are on. */
  minEligibleCoins: number | null;
  /** A row with `held` waits for a claim link: it names no wallet (`wallet` is ""). */
  team: TeamMember[] | null;
  burn: { reserveBps: number; deadlineDays: number; milestones: Milestone[] } | null;
  devMilestones: Milestone[] | null;
  /** Set exactly when there is at least one list of milestones. */
  confirmHours: number | null;
  /** Whole days. Set exactly when at least one team row is held for a claim link. */
  claimDays: number | null;
  early: { windowSlots: number } | null;
  /** Whole days. Null while the stall rule is off. */
  stallDays: number | null;
  trial: { days: number } | null;
  /** True when the dev lock's clock starts at graduation. Never true without a dev buy. */
  vestFromGraduation: boolean;
};
export type TeamMember = { wallet: string; bps: number; held?: true };
export const NO_EXTRAS: LaunchExtras = { pair: "sol", gradSplit: null, loyalty: null, minEligibleCoins: null, team: null, burn: null, devMilestones: null, confirmHours: null, claimDays: null, early: null, stallDays: null, trial: null, vestFromGraduation: false };

/** A whole number ("12") or NaN. No signs, points, exponents or commas. */
export function parseWhole(text: string): number {
  const t = text.trim();
  return /^\d{1,15}$/.test(t) ? Number(t) : NaN;
}
/** A percent with up to two decimals ("33.33") as basis points, or NaN. */
export function parsePercentBps(text: string): number {
  const t = text.trim();
  return /^\d{1,3}(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : NaN;
}
const wholePercentBps = (text: string) => parseWhole(text) * 100;

export type OptionId = "pair" | "grad" | "loyalty" | "team" | "burn" | "devms";
export const OPTION_IDS: readonly OptionId[] = ["pair", "grad", "loyalty", "team", "burn", "devms"];
type Base = { split: Split; devBuyOn: boolean };

/** The two splits a launch sends: the form's split, and the second one when "after graduation" is on. */
export const splitsSent = (v: Pick<ExtrasValues, "gradOn" | "gradSplit"> & { split: Split }): [Split, Split] => [v.split, v.gradOn ? v.gradSplit : v.split];

/**
 * Why an option cannot be used with the rest of the form as it stands, in the few words its row shows, or null.
 * An option that is switched on and blocked is not sent: the launch never carries a combination the program refuses.
 */
export function blocked(option: OptionId, v: ExtrasValues & Base): string | null {
  const sent = splitsSent(v);
  if (option === "loyalty" && sent.every((s) => s.holderRewardsBps === 0)) return "needs a holder share";
  if (option === "team" && sent.every((s) => s.creatorPayoutBps === 0)) return "creator share is 0%";
  if (option === "burn" && sent.some((s) => s.buybackBurnBps === 0)) return "needs a buyback share";
  if (option === "devms" && !v.devBuyOn) return "needs a dev buy";
  return null;
}
/** True when the option is switched on and can be used: exactly the options a launch sends. */
export function isOn(option: OptionId, v: ExtrasValues & Base): boolean {
  if (option === "pair") return v.pair !== "sol";
  const on = option === "grad" ? v.gradOn : option === "loyalty" ? v.loyaltyOn : option === "team" ? v.teamOn : option === "burn" ? v.burnOn : v.devMsOn;
  return on && blocked(option, v) === null;
}
export const extrasOn = (v: ExtrasValues & Base): OptionId[] => OPTION_IDS.filter((id) => isOn(id, v));

/**
 * The version 3 rules that have no row of their own among the six: "hold my fee share first", the lock clock from
 * graduation, the early window (all three behind "more rules") and the stall rule (in the loyalty pop-up).
 */
export type MoreId = "hold" | "clock" | "early" | "stall";
export const MORE_IDS: readonly MoreId[] = ["hold", "clock", "early", "stall"];
/** Why one of them cannot be used with the rest of the form as it stands, or null. A rule that is on and blocked is not sent. */
export function moreBlocked(id: MoreId, v: ExtrasValues & Base): string | null {
  const sent = splitsSent(v);
  // A hold starts when the vault is bound. With dev-lock milestones only the creator can bind it, and the program refuses the pair.
  if (id === "hold") return sent.every((s) => s.creatorPayoutBps === 0) ? HOLD.noShare : isOn("devms", v) ? HOLD.noDevShares : null;
  if (id === "clock") return v.devBuyOn ? null : GRAD.needsBuy;
  // Nothing would be left out of anything: the coin pays no holder rewards and releases no dev tokens to holders.
  if (id === "early") return sent.every((s) => s.holderRewardsBps === 0) && !isOn("devms", v) ? EARLY.needsHolders : null;
  return sent.every((s) => s.holderRewardsBps === 0) ? EARLY.needsHolders : null;
}
export function moreIsOn(id: MoreId, v: ExtrasValues & Base): boolean {
  const on = id === "hold" ? v.trialOn : id === "clock" ? v.vestFrom === "graduation" : id === "early" ? v.earlyOn : v.stallOn;
  return on && moreBlocked(id, v) === null;
}
export const moreOn = (v: ExtrasValues & Base): MoreId[] => MORE_IDS.filter((id) => moreIsOn(id, v));

const milestones = (rows: MilestoneRow[]): Milestone[] => rows.map((r) => ({ cap: parseWhole(r.cap), releaseBps: wholePercentBps(r.releasePct) }));

export function parseExtras(v: ExtrasValues & Base): LaunchExtras {
  const loyalty = isOn("loyalty", v);
  const burn = isOn("burn", v);
  const dev = isOn("devms", v);
  const team = isOn("team", v);
  return {
    pair: v.pair,
    gradSplit: isOn("grad", v) ? v.gradSplit : null,
    loyalty: loyalty ? { boostBps: wholePercentBps(v.loyaltyBoostPct), lookbackDays: parseWhole(v.loyaltyLookbackDays) } : null,
    minEligibleCoins: loyalty || dev ? parseWhole(v.minEligibleCoins) : null,
    team: team ? v.team.map((t): TeamMember => (t.to === "link" ? { wallet: "", bps: parsePercentBps(t.pct), held: true } : { wallet: t.wallet.trim(), bps: parsePercentBps(t.pct) })) : null,
    burn: burn ? { reserveBps: wholePercentBps(v.reservePct), deadlineDays: parseWhole(v.reserveDeadlineDays), milestones: milestones(v.burnMilestones) } : null,
    devMilestones: dev ? milestones(v.devMilestones) : null,
    confirmHours: burn || dev ? parseWhole(v.confirmHours) : null,
    claimDays: team && v.team.some((t) => t.to === "link") ? parseWhole(v.claimDays) : null,
    early: moreIsOn("early", v) ? { windowSlots: parseWhole(v.earlySlots) } : null,
    stallDays: moreIsOn("stall", v) ? FORM_LIMITS.stallDays : null,
    trial: moreIsOn("hold", v) ? { days: parseWhole(v.trialDays) } : null,
    vestFromGraduation: moreIsOn("clock", v),
  };
}
/** The team rows that are held for a claim link, each with its slot (its place in the team, from 0). */
export const heldRows = (x: Pick<LaunchExtras, "team">): { slot: number; bps: number }[] => (x.team ?? []).flatMap((t, slot) => (t.held ? [{ slot, bps: t.bps }] : []));

// ---- what the chain says (read by lib/chain/launch.ts when the extras step opens) ---------------------------------
/** All in the pair's smallest units. `launchCap` and `gradCap` are readings: the price times 1,000,000,000 coins. */
export type PairFacts = { decimals: number; seed: bigint; launchCap: bigint; gradCap: bigint; firstThresholdMin: bigint; devThresholdMin: bigint };
/** `usdc` is null when USDC launches are switched off on this platform, or pump.fun does not list USDC on this cluster. */
export type LaunchFacts = { sol: PairFacts; usdc: PairFacts | null };
/** The smallest whole-unit reading that is at least `units`. */
export function wholeAtLeast(units: bigint, decimals: number): number {
  const one = tenTo(decimals);
  return Number((units + one - BigInt(1)) / one);
}
// Not `**`: a build for older browsers turns that into Math.pow, which throws on a bigint.
const tenTo = (decimals: number) => BigInt(`1${"0".repeat(decimals)}`);
const unitsOf = (whole: number, decimals: number) => BigInt(whole) * tenTo(decimals);

// ---- rules --------------------------------------------------------------------------------------------------------
export type ExtrasKey = "pair" | "gradSplit" | "loyaltyBoost" | "loyaltyLookback" | "minEligible" | "team" | "claimDays" | "reservePct" | "reserveDeadline" | "burnMilestones" | "devMilestones" | "confirmHours" | "trialDays" | "earlySlots" | "stall";
/** `stall` is a switch with no figure to get wrong: it is a key so a launch link can say it set it, and never carries a message. */
export const EXTRAS_KEYS: readonly ExtrasKey[] = ["pair", "gradSplit", "loyaltyBoost", "loyaltyLookback", "minEligible", "stall", "team", "claimDays", "reservePct", "reserveDeadline", "burnMilestones", "devMilestones", "confirmHours", "trialDays", "earlySlots"];
export type ExtrasErrors = Partial<Record<ExtrasKey, string>>;

const num = (n: number) => n.toLocaleString("en-US");
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const inRange = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

export function addressProblem(address: string): string | null {
  if (!address) return "paste a Solana address";
  if (/\s/.test(address)) return "take the spaces out of the address";
  const size = base58Decode(address)?.length ?? null;
  if (size !== 32 || address.length < 32 || address.length > 44) return "that is not a Solana address";
  if (address === ZERO_KEY) return "that address belongs to nobody. Use a wallet";
  return null;
}

/**
 * Where in a list a message belongs: the row it names ("Wallet 3", "Milestone 2", counted from 1 in the words, from 0
 * here) and which of the row's two fields ("a": the wallet or the reading, "b": the share). Null for a message about
 * the list as a whole (a sum, a count). Every row message of this file starts with the row's name, and a test holds
 * each one to that.
 */
export type Spot = { row: number; part: "a" | "b" };
export function spotOf(message: string | null | undefined): Spot | null {
  const found = message ? /^(?:Wallet|Milestone) (\d+)\b/.exec(message) : null;
  if (!found || !message) return null;
  return { row: Number(found[1]) - 1, part: /type a share|whole percent/.test(message) ? "b" : "a" };
}

/** One message for the team, or undefined. The first failing row is named. */
export function teamError(team: TeamMember[]): string | undefined {
  if (team.length < 1 || team.length > EXTRA_LIMITS.maxTeam) return `A team is 1 to ${EXTRA_LIMITS.maxTeam} wallets.`;
  if (team.filter((t) => t.held).length > FORM_LIMITS.maxHeld) return HELD.tooMany(FORM_LIMITS.maxHeld);
  for (const [i, t] of team.entries()) {
    // A share held for a claim link names no wallet: there is no address to check and none to repeat.
    const problem = t.held ? null : addressProblem(t.wallet);
    if (problem) return `Wallet ${i + 1}: ${problem}.`;
    if (!t.held && team.findIndex((o) => !o.held && o.wallet === t.wallet) !== i) return `Wallet ${i + 1} is in the list twice. Each wallet gets one share.`;
    if (!inRange(t.bps, 0, EXTRA_LIMITS.bps)) return `Wallet ${i + 1}: type a share from 0 to 100, with up to two decimals, like 33.33.`;
  }
  const sum = team.reduce((a, t) => a + t.bps, 0);
  if (sum !== EXTRA_LIMITS.bps) return `The shares add up to ${pct(sum)}. They must add up to 100%.`;
  return undefined;
}

function rowsError(rows: Milestone[], what: "burn" | "dev", unit: string): string | undefined {
  if (rows.length === 0) return what === "burn" ? "Add at least one milestone. Money set aside needs something to release it." : "Add at least one milestone, or turn this off.";
  for (const [i, r] of rows.entries()) {
    if (!inRange(r.cap, 1, FORM_LIMITS.capMax)) return `Milestone ${i + 1}: type the reading in whole ${unit}, like ${what === "burn" ? "100" : "1000"}.`;
    if (rows.findIndex((o) => o.cap === r.cap) !== i) return `Milestone ${i + 1} has the same reading as another one. Give each its own.`;
    if (what === "burn" && !inRange(r.releaseBps / 100, 1, 100)) return `Milestone ${i + 1}: type a whole percent from 1 to 100.`;
    if (what === "dev" && !inRange(r.releaseBps / 100, FORM_LIMITS.devReleasePct.min, FORM_LIMITS.devReleasePct.max)) return `Milestone ${i + 1}: type a whole percent from ${FORM_LIMITS.devReleasePct.min} to ${FORM_LIMITS.devReleasePct.max}. One milestone can release at most ${FORM_LIMITS.devReleasePct.max}% of the dev tokens.`;
  }
  const sum = rows.reduce((a, r) => a + r.releaseBps, 0);
  if (what === "burn" && sum !== EXTRA_LIMITS.bps) return `The milestones release ${pct(sum)} of what is set aside. They must release exactly 100%.`;
  if (what === "dev" && sum > EXTRA_LIMITS.bps) return `The milestones release ${pct(sum)} of the dev tokens. That cannot be more than 100%.`;
  return undefined;
}

/**
 * Every rule of the extras. `base` is the rest of the form the rules lean on; `facts` is what the chain said (the
 * floors, and whether USDC can be used), when it has been read. One message per field; an empty object passes.
 * Only options that are on are checked: an option that is off sends nothing.
 */
export function validateExtras(x: LaunchExtras, base: { split: Split }, facts?: LaunchFacts | null): ExtrasErrors {
  const errors: ExtrasErrors = {};
  const unit = PAIR_UNIT[x.pair];
  if (x.pair !== "sol" && x.pair !== "usdc") errors.pair = "Choose SOL or USDC.";
  else if (x.pair === "usdc" && facts && !facts.usdc) errors.pair = "USDC is switched off here. Choose SOL.";
  const pair = facts ? facts[x.pair] : null;

  if (x.gradSplit) {
    const parts = [x.gradSplit.buybackBurnBps, x.gradSplit.holderRewardsBps, x.gradSplit.creatorPayoutBps];
    const sum = parts.reduce((a, b) => a + b, 0);
    if (parts.some((p) => !inRange(p, 0, EXTRA_LIMITS.bps))) errors.gradSplit = "Each share must be between 0% and 100%.";
    else if (sum !== EXTRA_LIMITS.bps) errors.gradSplit = `The three shares after graduation must add up to 100%. They add up to ${pct(sum)}.`;
  }
  if (x.loyalty) {
    if (!inRange(x.loyalty.boostBps / 100, FORM_LIMITS.boostPct.min, FORM_LIMITS.boostPct.max)) errors.loyaltyBoost = `Type a whole percent from ${FORM_LIMITS.boostPct.min} to ${FORM_LIMITS.boostPct.max}.`;
    if (!inRange(x.loyalty.lookbackDays, FORM_LIMITS.lookbackDays.min, FORM_LIMITS.lookbackDays.max)) errors.loyaltyLookback = `Type whole days from ${FORM_LIMITS.lookbackDays.min} to ${FORM_LIMITS.lookbackDays.max}.`;
  }
  if (x.minEligibleCoins !== null && !inRange(x.minEligibleCoins, FORM_LIMITS.eligibleCoins.min, FORM_LIMITS.eligibleCoins.max)) {
    errors.minEligible = `Type a whole number of coins from ${num(FORM_LIMITS.eligibleCoins.min)} to ${num(FORM_LIMITS.eligibleCoins.max)}.`;
  }
  if (x.team) {
    const team = teamError(x.team);
    if (team) errors.team = team;
  }
  if (x.claimDays !== null && !inRange(x.claimDays, FORM_LIMITS.claimDays.min, FORM_LIMITS.claimDays.max)) errors.claimDays = HELD.daysError(FORM_LIMITS.claimDays.min, FORM_LIMITS.claimDays.max);
  if (x.trial && !inRange(x.trial.days, FORM_LIMITS.trialDays.min, FORM_LIMITS.trialDays.max)) errors.trialDays = HOLD.daysError(FORM_LIMITS.trialDays.min, FORM_LIMITS.trialDays.max);
  if (x.early && !(FORM_LIMITS.earlySlots as readonly number[]).includes(x.early.windowSlots)) errors.earlySlots = `Choose one of the windows: ${FORM_LIMITS.earlySlots.join(", ")} slots.`;
  if (x.burn) {
    const sent = [base.split, x.gradSplit ?? base.split];
    const least = Math.min(...sent.map((s) => s.buybackBurnBps));
    const where = !x.gradSplit ? "" : sent[1].buybackBurnBps <= sent[0].buybackBurnBps ? " after graduation" : " while on the bonding curve";
    if (!inRange(x.burn.reserveBps / 100, 1, 100)) errors.reservePct = "Type a whole percent, 1 or more, like 10.";
    else if (x.burn.reserveBps > least) errors.reservePct = `Only ${pct(least)} goes to buyback and burn${where}, so at most ${pct(least)} can be set aside.`;
    if (!inRange(x.burn.deadlineDays, FORM_LIMITS.deadlineDays.min, FORM_LIMITS.deadlineDays.max)) errors.reserveDeadline = `Type whole days from ${FORM_LIMITS.deadlineDays.min} to ${FORM_LIMITS.deadlineDays.max}.`;
    const rows = rowsError(x.burn.milestones, "burn", unit);
    if (rows) errors.burnMilestones = rows;
  }
  if (x.devMilestones) {
    const rows = rowsError(x.devMilestones, "dev", unit);
    if (rows) errors.devMilestones = rows;
  }
  // The vault keeps one table: rows of the two lists with the same reading are one milestone.
  const key: ExtrasKey = x.burn ? "burnMilestones" : "devMilestones";
  const caps = new Set([...(x.burn?.milestones ?? []), ...(x.devMilestones ?? [])].map((m) => m.cap).filter((c) => Number.isFinite(c)));
  if (!errors[key] && caps.size > EXTRA_LIMITS.maxMilestones) errors[key] = `A coin has at most ${EXTRA_LIMITS.maxMilestones} milestones, counting burn and dev-lock ones with different readings. This has ${caps.size}.`;
  if (pair) {
    const first = wholeAtLeast(pair.firstThresholdMin, pair.decimals);
    const dev = wholeAtLeast(pair.devThresholdMin, pair.decimals);
    const low = (rows: Milestone[], min: number) => rows.findIndex((m) => Number.isFinite(m.cap) && m.cap < min);
    if (x.burn && !errors.burnMilestones) {
      const i = low(x.burn.milestones, first);
      if (i >= 0) errors.burnMilestones = `Milestone ${i + 1}: the lowest reading allowed is ${num(first)} ${unit}, about 2.15 times the launch reading.`;
    }
    if (x.devMilestones && !errors.devMilestones) {
      const i = low(x.devMilestones, dev);
      if (i >= 0) errors.devMilestones = `Milestone ${i + 1}: dev tokens are only released after graduation. The lowest reading allowed is ${num(dev)} ${unit}, one and a half times the reading at graduation.`;
    }
  }
  if (x.confirmHours !== null) {
    const min = x.devMilestones ? FORM_LIMITS.confirmHours.minDev : FORM_LIMITS.confirmHours.min;
    if (!inRange(x.confirmHours, min, FORM_LIMITS.confirmHours.max)) {
      errors.confirmHours = `Type whole hours from ${min} to ${FORM_LIMITS.confirmHours.max}.${x.devMilestones && inRange(x.confirmHours, FORM_LIMITS.confirmHours.min, min - 1) ? ` A milestone that releases dev tokens needs at least ${min}.` : ""}`;
    }
  }
  return errors;
}

// ---- the one mapping onto the SDK's launch builder ----------------------------------------------------------------
/** With the lock clock starting at graduation the vesting (the cliff sits inside it) has a floor. The message for the vesting field, or undefined. */
export const gradVestError = (x: Pick<LaunchExtras, "vestFromGraduation">, vestDays: number): string | undefined =>
  x.vestFromGraduation && Number.isInteger(vestDays) && vestDays < FORM_LIMITS.gradVestDays.min ? GRAD.tooShort(FORM_LIMITS.gradVestDays.min) : undefined;

/** A vault split as the SDK's launch builder takes it. */
export type SplitOut = { buybackBurnBps: number; holderRewardsBps: number; creatorPayoutBps: number; burnReserveBps: number };
/** The burn reserve is carved out of buyback and burn, in both splits. */
export const splitOut = (s: Split, reserveBps = 0): SplitOut => ({ buybackBurnBps: s.buybackBurnBps - reserveBps, holderRewardsBps: s.holderRewardsBps, creatorPayoutBps: s.creatorPayoutBps, burnReserveBps: reserveBps });

/**
 * The share a launch sets aside, as the vault will hold it, or 0: nothing while the option is off or its figure does
 * not pass yet (not a whole percent, or more than buyback and burn has in either split). For drawing the split.
 */
export function reserveShown(x: Pick<LaunchExtras, "burn" | "gradSplit">, split: Split): number {
  const bps = x.burn?.reserveBps ?? 0;
  const least = Math.min(split.buybackBurnBps, (x.gradSplit ?? split).buybackBurnBps);
  return Number.isInteger(bps) && bps > 0 && bps % 100 === 0 && bps <= least ? bps : 0;
}

export type MilestoneOut = { threshold: bigint; burnReserveReleaseBps: number; devReleaseBps: number };
/**
 * The vault's one milestone table: both lists merged by reading, lowest first. `decimals` is the pair's.
 * A row that is still being typed (no reading or no share yet) is left out: the review draws this table while the
 * form is half filled, and the rules above refuse such a row before anything is built.
 */
export function mergeMilestones(burn: Milestone[], dev: Milestone[], decimals: number): MilestoneOut[] {
  const byCap = new Map<number, { burn: number; dev: number }>();
  const at = (cap: number) => byCap.get(cap) ?? byCap.set(cap, { burn: 0, dev: 0 }).get(cap)!;
  const whole = (m: Milestone) => Number.isSafeInteger(m.cap) && m.cap > 0 && Number.isInteger(m.releaseBps);
  for (const m of burn.filter(whole)) at(m.cap).burn += m.releaseBps;
  for (const m of dev.filter(whole)) at(m.cap).dev += m.releaseBps;
  return [...byCap.entries()].sort(([a], [b]) => a - b).map(([cap, r]) => ({ threshold: unitsOf(cap, decimals), burnReserveReleaseBps: r.burn, devReleaseBps: r.dev }));
}

export type TestLimits = { intervalSecs: number; minConfirmSecs: number; minConfirmSecsDev: number; maxConfirmSecs: number };
/** What `toSdkParams` needs from the launch form. lib/launch.ts's LaunchInput has exactly this shape. */
export type MappedInput = {
  name: string; symbol: string; split: Split; locked: boolean; payoutWallet: string;
  /** `amount` is a decimal in the pair's unit: SOL for a SOL coin, USDC for a USDC coin. */
  devBuy: { amount: number; cliffDays: number; vestDays: number } | null;
  extras: LaunchExtras;
};
export type MapContext = {
  /** The site's three buyback limits (lib/launch.ts BUYBACK_LIMITS) and the dev buy's slippage tolerance. */
  buyback: { maxSpendLamports: number; minIntervalSeconds: number; maxSlippageBps: number };
  devBuySlippageBps: number;
  /** Unix seconds, fixed once when the launch is priced. Required when the launch sets a share aside. */
  reserveDeadlineTs?: number | null;
  /** Only for a TEST build of the vault program, and only from the end-to-end test. Never set for a real launch. */
  testLimits?: TestLimits;
  /**
   * Required when a team row is held for a claim link: the deadline (unix seconds) and one claim key per held row, in
   * team order, as addresses. Both are fixed once, when the launch is priced. The keys are made in this browser just
   * before that and live in memory only; this mapping only ever sees their public halves.
   */
  held?: { deadlineTs: number; claimKeys: readonly string[] } | null;
};
/** The SDK's BuildLaunchParams without the connection, the program and the tables, and with addresses still as text. */
export type SdkParams = {
  launcher: string; mint: string; uri: string; name: string; symbol: string; mayhemMode: false;
  quote: { kind: Pair };
  rules: { bonding: SplitOut; graduated: SplitOut; rewardsStallSeconds?: number; locked: boolean };
  creatorPayoutWallet: string;
  buyback: { maxSpend?: bigint; minIntervalSeconds: number; maxSlippageBps: number };
  devBuy: { solAmount?: number; amount?: bigint; slippageBps: number; cliffSeconds: number; vestSeconds: number; vestStart?: "graduation" } | undefined;
  team?: ({ wallet: string; bps: number } | { held: { claimKey: string; deadline: number }; bps: number })[];
  earlyRule?: { windowSlots: number };
  trial?: { seconds: number };
  loyalty?: { boostBps: number; lookbackSeconds: number };
  minEligibleBalance?: bigint;
  milestones?: { confirmSeconds: number; items: MilestoneOut[]; testLimits?: TestLimits };
  reserveDeadline?: number;
};

/**
 * The launch as @bop/sdk's buildLaunchTransaction takes it. Used for pricing, for the stand-in that measures a dev
 * buy's rent, for the launch that is signed and for finishing a half-done one, so all four build the same vault.
 * With every extra off this is the launch the form always sent: the same keys with the same values.
 */
export function toSdkParams(input: MappedInput, launcher: string, mint: string, uri: string, ctx: MapContext): SdkParams {
  const { extras: x, devBuy: dev } = input;
  const usdc = x.pair === "usdc";
  const reserveBps = x.burn?.reserveBps ?? 0;
  const params: SdkParams = {
    launcher, mint, uri,
    name: input.name, symbol: input.symbol,
    mayhemMode: false, // the vault refuses mayhem-mode coins, so the site never offers it
    quote: { kind: x.pair },
    // The vault keeps two splits (on the bonding curve, after graduation). One split is sent as both unless the
    // second was asked for. A burn reserve comes out of buyback and burn in both.
    rules: { bonding: splitOut(input.split, reserveBps), graduated: splitOut(x.gradSplit ?? input.split, reserveBps), ...(x.stallDays !== null ? { rewardsStallSeconds: x.stallDays * DAY } : {}), locked: input.locked },
    creatorPayoutWallet: input.payoutWallet,
    // The site sets these itself and the review shows them. On a USDC coin the most one buyback spends is left to
    // the SDK (the seed pump.fun gives the coin, divided by 3,000) and printed once the launch is priced.
    buyback: usdc
      ? { minIntervalSeconds: ctx.buyback.minIntervalSeconds, maxSlippageBps: ctx.buyback.maxSlippageBps }
      : { maxSpend: BigInt(ctx.buyback.maxSpendLamports), minIntervalSeconds: ctx.buyback.minIntervalSeconds, maxSlippageBps: ctx.buyback.maxSlippageBps },
    // The form counts vesting from launch with the cliff inside it; the program counts vesting after the cliff.
    devBuy: dev
      ? { ...(usdc ? { amount: BigInt(Math.round(dev.amount * 10 ** PAIR_DECIMALS.usdc)) } : { solAmount: dev.amount }), slippageBps: ctx.devBuySlippageBps, cliffSeconds: dev.cliffDays * DAY, vestSeconds: (dev.vestDays - dev.cliffDays) * DAY, ...(x.vestFromGraduation ? { vestStart: "graduation" as const } : {}) }
      : undefined,
  };
  if (x.team) {
    const held = x.team.filter((t) => t.held).length;
    if (held > 0 && (!ctx.held || ctx.held.claimKeys.length !== held || !ctx.held.deadlineTs)) throw new Error("a launch with a held share needs its claim keys and its deadline fixed before it is built");
    let next = 0;
    params.team = x.team.map((t) => (t.held ? { held: { claimKey: ctx.held!.claimKeys[next++], deadline: ctx.held!.deadlineTs }, bps: t.bps } : { wallet: t.wallet, bps: t.bps }));
  }
  if (x.early) params.earlyRule = { windowSlots: x.early.windowSlots };
  if (x.trial) params.trial = { seconds: x.trial.days * DAY };
  if (x.loyalty) params.loyalty = { boostBps: x.loyalty.boostBps, lookbackSeconds: x.loyalty.lookbackDays * DAY };
  if (x.minEligibleCoins !== null) params.minEligibleBalance = BigInt(x.minEligibleCoins) * BigInt(COIN);
  const items = mergeMilestones(x.burn?.milestones ?? [], x.devMilestones ?? [], PAIR_DECIMALS[x.pair]);
  if (items.length && x.confirmHours !== null) params.milestones = { confirmSeconds: x.confirmHours * HOUR, items, ...(ctx.testLimits ? { testLimits: ctx.testLimits } : {}) };
  if (x.burn) {
    if (!ctx.reserveDeadlineTs) throw new Error("a launch that sets a share aside needs its deadline fixed before it is built");
    params.reserveDeadline = ctx.reserveDeadlineTs;
  }
  return params;
}
/** The deadline of a burn reserve, fixed once: `days` whole days after `nowMs`. Null when nothing is set aside. */
export const reserveDeadlineAt = (x: LaunchExtras, nowMs: number): number | null => (x.burn ? Math.floor(nowMs / 1000) + x.burn.deadlineDays * DAY : null);
/** The claim deadline of every held share of a launch, fixed once: `claimDays` whole days after `nowMs`. Null when no share is held. */
export const heldDeadlineAt = (x: Pick<LaunchExtras, "claimDays">, nowMs: number): number | null => (x.claimDays !== null ? Math.floor(nowMs / 1000) + x.claimDays * DAY : null);

// ---- words --------------------------------------------------------------------------------------------------------
// Sentences the site prints about the extras (docs/V2_SPEC.md 10.4). Facts only, spelled right, no dashes.
const hours = (h: number) => `${num(h)} ${h === 1 ? "hour" : "hours"}`;
const dayCount = (d: number) => `${num(d)} ${d === 1 ? "day" : "days"}`;
const three = (s: Split) => [s.buybackBurnBps, s.holderRewardsBps, s.creatorPayoutBps].map((b) => b / 100).join(" / ");
const times = (cap: number, of: bigint, decimals: number): string | null => {
  if (of <= BigInt(0)) return null;
  const x = (cap * 10 ** decimals) / Number(of);
  return x.toLocaleString("en-US", { maximumFractionDigits: x >= 10 ? 0 : 1 });
};

/**
 * When the creator's part of a dev lock unlocks, exactly as the vault runs it: nothing before the cliff, then evenly
 * from the end of the cliff to the last day, both counted from the buy. `creatorBps` is that part's share of the dev
 * tokens (what dev-lock milestones do not release).
 */
export function creatorPart(creatorBps: number, cliffDays: number, vestDays: number, fromGraduation = false): string {
  if (fromGraduation) return GRAD.creatorPart(creatorBps, cliffDays, vestDays);
  const who = `The creator's ${pct(creatorBps)}`;
  if (cliffDays >= vestDays) return `${who} stays locked for ${dayCount(cliffDays)} after the buy, then unlocks all at once.`;
  if (cliffDays === 0) return `${who} unlocks for the creator evenly from the buy to day ${num(vestDays)} after it.`;
  return `${who} stays locked for the first ${dayCount(cliffDays)} after the buy, then unlocks for the creator evenly from day ${num(cliffDays)} to day ${num(vestDays)}.`;
}
/** The part of a dev buy that never unlocks by date. */
export const holderPart = (holderBps: number) => (holderBps >= EXTRA_LIMITS.bps ? "All of the dev tokens are released only at milestones, to eligible holders." : `The other ${pct(holderBps)} is released only at milestones, to eligible holders.`);
/** The share of the dev tokens that the dev-lock milestones release, from rows that are whole (the rows the vault's table gets). 0 when there are none. */
export const devHolderBps = (x: Pick<LaunchExtras, "devMilestones">): number => (x.devMilestones ?? []).reduce((a, m) => a + (Number.isSafeInteger(m.cap) && m.cap > 0 && Number.isInteger(m.releaseBps) && m.releaseBps > 0 ? m.releaseBps : 0), 0);

export const SAY = {
  pair: (pair: Pair) => `All fees, rewards, team payouts and buybacks of this coin are in ${PAIR_UNIT[pair]}.`,
  usdcAccount: "To receive a payout in USDC a wallet needs a USDC account. Creating it costs about 0.002 SOL once, paid by the wallet's owner.",
  mayhem: "Mayhem mode is not available.",
  usdcOff: "USDC is switched off here",
  pairUnchecked: "checked against the chain when launching is on",
  pairChanged: (unit: string, devAmount: string | null, hasMilestones: boolean) =>
    devAmount && hasMilestones ? `Your dev buy of ${devAmount} and your milestone figures are now read in ${unit}. Check them.`
      : devAmount ? `Your dev buy of ${devAmount} is now read in ${unit}. Check it.`
        : hasMilestones ? `Your milestone figures are now read in ${unit}. Check them.` : null,
  splitLocked: "Fees earned on the curve are split by the first column, even if they are collected later.",
  splitOpen: "The creator can still change both columns. A change applies to every fee not yet collected.",
  twoSplits: "Two splits: one while on the bonding curve, one after graduation to PumpSwap.",
  oneSplit: "The same split applies on the bonding curve and after graduation.",
  loyalty: (boostBps: number, lookbackDays: number, coins: number) =>
    `Holder rewards are weighted by time held. A wallet's weight is its average balance over the period plus up to ${pct(boostBps)} extra for coins it has held without a break for ${dayCount(lookbackDays)}. Wallets holding fewer than ${num(coins)} coins, and wallets owned by programs (multisigs, liquidity positions, lending), receive nothing.`,
  loyaltyTrust: "Weights are computed by the platform from public balance samples. The program cannot check them; it enforces a 24 hour delay and an independent veto before any payout.",
  teamOf: (curveBps: number, gradBps: number) => (curveBps === gradBps ? `of the creator share (${pct(curveBps)})` : `of the creator share (${pct(curveBps)} on the curve, ${pct(gradBps)} after graduation)`),
  teamLocked: "These percentages are permanent.",
  teamOpen: "The creator can change these percentages for future fees. Fees already credited cannot be taken back.",
  teamUsdc: "Each wallet needs its own USDC account before it can be paid.",
  /** `holderBps`: the share of the dev tokens that dev-lock milestones release (0 without them). Null when nothing unlocks to the payout wallet at all. */
  teamDevBuy: (holderBps = 0) => (holderBps >= EXTRA_LIMITS.bps ? null : holderBps > 0 ? "The creator's part of a locked dev buy still unlocks to the payout wallet, not to the team." : "A locked dev buy still unlocks to the payout wallet, not to the team."),
  teamProgram: "One of the team wallets is a program or one of this coin's own accounts. Use ordinary wallets.",
  payoutProgram: "The creator payout wallet is a program or one of this coin's own accounts. Use an ordinary wallet.",
  /** With a team, the payout wallet is paid from fees only as a member of it. */
  payoutNoFees: "This wallet receives no fees. The creator share goes to the team.",
  payoutInTeam: "This wallet is paid from fees only through its share of the team.",
  loyaltyLocked: "These settings are permanent.",
  loyaltyOpen: "The creator can still change the weighting, the period and the minimum balance for rounds not yet posted.",
  /** The minimum balance is one vault setting, shared by holder rewards and dev-token releases. */
  minOpen: "The creator can still change the minimum balance for releases not yet posted.",
  reserve: (reserveBps: number) => `${pct(reserveBps)} of fees are set aside. When a milestone is confirmed, its share of everything set aside so far, and of everything set aside later, is used to buy and burn the coin, in small steps.`,
  reserveDeadline: (date: string) => `Anything not released by ${date} is used to buy and burn the coin anyway.`,
  reserveOpen: (reserveBps: number, date: string) => `The creator can still change ${pct(reserveBps)} and can bring ${date} forward, with at least 7 days' notice.`,
  /** How every milestone of a coin is confirmed, said once. The rows under it then only name a reading and what it releases. */
  milestoneRule: (confirmHours: number) =>
    `A milestone is confirmed when cranked readings of the price x 1 billion coins stay at or above its reading across ${hours(confirmHours)} (at least 80% of 5-minute checks at or above, at most 10% below).`,
  /** One row of the vault's table: its reading. */
  milestoneAt: (cap: number, unit: string) => `${num(cap)} ${unit}`,
  /** What one row releases (0 for none), without its reading. */
  milestoneDoes: (burnBps: number, devBps: number) =>
    [burnBps > 0 ? `releases ${pct(burnBps)} of the burn reserve` : null, devBps > 0 ? `releases ${pct(devBps)} of the dev tokens to eligible holders` : null].filter(Boolean).join(", and "),
  /** "2.1 x the launch reading, 0.5 x the graduation reading", from the readings pump.fun gives a new coin. */
  multiples: (cap: number, facts: Pick<PairFacts, "launchCap" | "gradCap" | "decimals">) => {
    const a = times(cap, facts.launchCap, facts.decimals);
    const b = times(cap, facts.gradCap, facts.decimals);
    return a && b ? `${a} x the launch reading, ${b} x the graduation reading` : null;
  },
  readings: "Readings are sent by this site's keeper and by anyone who wants to. A reading can be faked for a moment; a milestone needs hours of them.",
  boost: "pump.fun holds a reserve for each graduated coin and may use it to buy and burn the coin. That can lift the price by up to about 40% and can trigger a burn milestone.",
  floorUnread: "The lowest reading allowed is read from pump.fun when launching is on.",
  /**
   * The dev lock with milestones, in one paragraph. `releases` is the vault's own table (lowest reading first, each
   * named by its reading, never by a number the visitor typed them in). `cliffDays` and `vestDays` are the form's:
   * both counted from the buy, the cliff inside the vesting.
   */
  devLock: (amount: string, unit: string, releases: { cap: number; bps: number }[], vestDays: number, cliffDays: number, fromGraduation = false) => {
    const rest = EXTRA_LIMITS.bps - releases.reduce((a, r) => a + r.bps, 0);
    const list = releases.map((r, i) => `${pct(r.bps)} ${i === 0 ? "of them are released to eligible holders when the milestone at" : "at"} ${num(r.cap)} ${unit}${i === 0 ? " is confirmed" : ""}`).join(", ");
    const tail = rest > 0 ? ` ${creatorPart(rest, cliffDays, vestDays, fromGraduation)}` : " Nothing is left to unlock for the creator.";
    return `The creator buys ${amount} ${unit} of the coin as the first trade. The tokens are locked. After the coin has graduated to PumpSwap, ${list}.${tail}`;
  },
  devWho: "Released tokens go to eligible holders in proportion to their weight. That includes every wallet the creator or early buyers control: whoever holds most of the coin outside the pool receives most of each release.",
  devExcluded: (coins: number) => `Wallets holding fewer than ${num(coins)} coins, wallets owned by programs, and shares smaller than 0.01% of a release receive nothing.`,
  devNever: "Tokens for a milestone that is never confirmed stay locked for ever.",
  devClaim: "Released tokens must be claimed inside the claim window of their release (at least 3 days). What is not claimed by then is burned.",
  devNeedsBuy: "Dev-lock milestones were switched off with the dev buy. They need one.",
  detach: "pump.fun can redirect any coin's creator fees to another wallet or to its own holder rewards programme. If it does, this vault stops earning.",
  // ---- version 3 ----
  /** F5, the owner's wording (PLAN 9.4). One destination: buy and burn. */
  trial: (days: number) =>
    `The creator's fee share is held until the creator collects it, ${dayCount(days)} at the earliest. If the creator walks away or does not collect within ${dayCount(FORM_LIMITS.commitDays)} after that, it goes to buy and burn and the rules lock. Collecting is one signature and promises nothing after it. The hold does not stop any wallet, the creator's included, from getting holder rewards.`,
  /** F7: what a held share is and is not. The same three sentences are printed on the coin's rules tab while the share is open. */
  identityLinkLocked: "If nobody claims in time it goes to buyback and burn, not to a team wallet. The creator keeps this link too and could claim it with any wallet. Nobody checks who claims.",
  /** F3: the rule, and who applies it. */
  early: (slots: number) => EARLY.rule(slots),
  earlyOff: EARLY.off,
  earlyTrust: EARLY.trust,
  /** F1: the stall rule with its limits. */
  stall: (days: number) => STALL.rule(days),
  /** F6: there is no deadline and no burn. */
  gradNever: GRAD.never,
} as const;

/** The few words a "more rules" control shows: why it cannot be used, or what it is set to, or null while it is off. */
export function moreState(id: MoreId, v: ExtrasValues & Base): string | null {
  const why = moreBlocked(id, v);
  if (why) return why;
  if (!moreIsOn(id, v)) return null;
  const n = (text: string) => (Number.isFinite(parseWhole(text)) ? parseWhole(text) : 0);
  return id === "hold" ? HOLD.state(n(v.trialDays)) : id === "clock" ? GRAD.state : id === "early" ? EARLY.state(n(v.earlySlots)) : STALL.state;
}

/** The few words each option's row shows at its right end. */
export function rowState(option: OptionId, v: ExtrasValues & Base): string {
  const why = option === "pair" ? null : blocked(option, v);
  if (why) return why;
  const x = parseExtras(v);
  const show = (n: number) => (Number.isFinite(n) ? num(n) : "?");
  if (option === "pair") return PAIR_UNIT[v.pair];
  if (option === "grad") return x.gradSplit ? `${three(x.gradSplit)} after` : "same as before";
  if (option === "loyalty") return `${x.loyalty ? `weighted, +${show(x.loyalty.boostBps / 100)}% for ${Number.isFinite(x.loyalty.lookbackDays) ? dayCount(x.loyalty.lookbackDays) : "? days"}` : "pro rata"}${x.stallDays !== null ? `, ${STALL.short}` : ""}`;
  if (option === "team") {
    if (!x.team) return "just you";
    const held = x.team.filter((t) => t.held).length;
    const wallets = x.team.length - held;
    return [wallets ? (wallets === 1 ? "1 wallet" : `${wallets} wallets`) : null, held ? HELD.state(held) : null].filter(Boolean).join(", ");
  }
  if (option === "burn") return x.burn ? `${show(x.burn.reserveBps / 100)}% aside, ${x.burn.milestones.length === 1 ? "1 milestone" : `${x.burn.milestones.length} milestones`}` : "off";
  if (!x.devMilestones) return "off";
  const total = x.devMilestones.reduce((a, m) => a + m.releaseBps, 0);
  return `${x.devMilestones.length === 1 ? "1 milestone" : `${x.devMilestones.length} milestones`}, ${show(total / 100)}% released`;
}

/** One checked fact per option that is on, for the preview's "what was checked" list. */
export function extrasFacts(input: MappedInput): string[] {
  const x = input.extras;
  const unit = PAIR_UNIT[x.pair];
  const out: string[] = [];
  if (x.pair === "usdc") out.push("The coin is set to be priced in USDC. Whether USDC is switched on here is checked against the chain when launching is on.");
  if (x.gradSplit) out.push(`The split after graduation adds up to 100%: ${three(x.gradSplit)}.`);
  if (x.loyalty && x.minEligibleCoins !== null) out.push(`Holder rewards weighted by time held: up to ${pct(x.loyalty.boostBps)} extra after ${dayCount(x.loyalty.lookbackDays)}, for wallets holding ${num(x.minEligibleCoins)} coins or more.`);
  if (x.team) out.push(`A team of ${x.team.length === 1 ? "1 share" : `${x.team.length} shares`} that add up to 100%.`);
  const held = heldRows(x);
  if (held.length && x.claimDays !== null) out.push(HELD.fact(held.length, x.claimDays));
  if (x.early) out.push(EARLY.fact(x.early.windowSlots));
  if (x.stallDays !== null) out.push(STALL.fact(x.stallDays));
  if (x.trial) out.push(HOLD.fact(x.trial.days));
  if (x.vestFromGraduation && input.devBuy) out.push(GRAD.fact(input.devBuy.vestDays));
  if (x.burn && x.confirmHours !== null) out.push(`${pct(x.burn.reserveBps)} of fees set aside, released by ${x.burn.milestones.length === 1 ? "1 milestone" : `${x.burn.milestones.length} milestones`} whose shares add up to 100%, readings in ${unit} held across ${hours(x.confirmHours)}, with a deadline ${dayCount(x.burn.deadlineDays)} after launch. The lowest reading allowed is checked against the chain when launching is on.`);
  if (x.devMilestones && x.minEligibleCoins !== null) out.push(`${x.devMilestones.length === 1 ? "1 dev-lock milestone" : `${x.devMilestones.length} dev-lock milestones`} releasing ${pct(x.devMilestones.reduce((a, m) => a + m.releaseBps, 0))} of the dev tokens to eligible holders holding ${num(x.minEligibleCoins)} coins or more. The lowest reading allowed is checked against the chain when launching is on.`);
  return out;
}

/**
 * Everything about the vault's rules that the review showed, as one string. The launch that is about to be signed
 * must produce the same string, or it is refused as changed since it was priced.
 *
 * A team row is a wallet or a held slot (a share that waits for a claim link): its claim key and its deadline are
 * part of the string, and so is each held slot's place in the team. The version 3 rules are in it too: the stall
 * period, the early window, where the lock clock starts and how long the creator's fee share is held. A plan that
 * carries none of them (an older SDK) reads as all of them off.
 */
export function rulesDigest(plan: {
  quote: { kind: number };
  rules: {
    creatorWallet: { toBase58(): string }; splits: readonly { buybackBps: number; holdersBps: number; creatorBps: number; reserveBps: number }[];
    team: readonly ({ wallet: { toBase58(): string }; bps: number } | { held: { claimKey: { toBase58(): string }; deadline: number }; bps: number })[]; buybackMaxSpend: bigint; buybackMinIntervalSecs: number; buybackMaxSlippageBps: number;
    loyaltyMode: number; loyaltyBoostBps: number; loyaltyLookbackSecs: number; minEligibleBalance: bigint; reserveDeadlineTs: number; rewardsStallSecs?: number; lock: boolean;
  };
  extras?: { sniperWindowSlots: number; devVestStart: number; trialSecs: number; heldSlots: readonly { slot: number; claimKey: { toBase58(): string }; deadline: number }[] };
  milestoneTable: readonly { threshold: bigint; reserveReleaseBps: number; devReleaseBps: number }[];
  milestoneConfirmSeconds: number;
}): string {
  const r = plan.rules;
  const e = plan.extras;
  return JSON.stringify([
    plan.quote.kind, r.creatorWallet.toBase58(), r.splits.map((s) => [s.buybackBps, s.holdersBps, s.creatorBps, s.reserveBps]), r.team.map((t) => ("held" in t ? ["held", t.held.claimKey.toBase58(), t.held.deadline, t.bps] : [t.wallet.toBase58(), t.bps])),
    r.buybackMaxSpend.toString(), r.buybackMinIntervalSecs, r.buybackMaxSlippageBps, r.loyaltyMode, r.loyaltyBoostBps, r.loyaltyLookbackSecs, r.minEligibleBalance.toString(), r.reserveDeadlineTs, r.lock,
    plan.milestoneTable.map((m) => [m.threshold.toString(), m.reserveReleaseBps, m.devReleaseBps]), plan.milestoneConfirmSeconds,
    r.rewardsStallSecs ?? 0, e?.sniperWindowSlots ?? 0, e?.devVestStart ?? 0, e?.trialSecs ?? 0, (e?.heldSlots ?? []).map((h) => [h.slot, h.claimKey.toBase58(), h.deadline]),
  ]);
}
