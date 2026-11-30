// Launch links: the launch form's values as a query string, and back. A link opens the form already filled in with a
// set of rules (split, lock, dev buy lock, extras). No React and no chain library here, so both directions have tests.
//
// What a link can never do, in either direction: name a wallet (the payout wallet, a team wallet), carry a picture, a
// description, a key (a held team share's claim key least of all) or a mint. The reader below has no code path that writes a wallet, so a crafted link cannot aim a
// payout anywhere: team rows arrive with their share and a blank wallet, and the form refuses them until one is typed.
// Every value a link sets is checked here for shape and range, and again by validate() like anything typed by hand.
// Keys this file does not list are dropped and never stored. That includes `ref`.
//
// lib/launch.ts imports this file and this file imports lib/launch.ts. Nothing from it is used while this module
// loads (only inside functions), so the order the two load in does not matter. Keep it that way.
import type { Split } from "@/components/FeeSplitter";
import type { CoinExtras } from "./coin-extras";
import { LIMITS, STEP_BPS, splitError, type FieldKey, type FormValues } from "./launch";
import { EXTRA_LIMITS, FORM_LIMITS, isOn, moreIsOn, parsePercentBps, type MilestoneRow } from "./launch-extras";
import type { Coin, Split4 } from "./platform-shared";

export const LINK_VERSION = 1;
/** A query string longer than this is not read at all: the form starts empty and says so. */
export const LINK_MAX_CHARS = 1024;
/** Long enough to show an over-limit error for a name, short enough to ignore junk. */
export const LINK_TEXT_CAP = 200;

export type Query = Record<string, string | string[] | undefined>;
/** Why a link was not read: longer than LINK_MAX_CHARS, or a version this form does not know. */
export type LinkProblem = "long" | "version";
export type LinkRead = {
  /** Only the fields the link set, each already checked for shape and range. Never a wallet. */
  values: Partial<FormValues>;
  /** The form fields the link set, in the form's reading order. The lock has no field: read `values.locked`. */
  touched: FieldKey[];
  problem: LinkProblem | null;
};

/** Every key a link may carry, in the order they are written. Anything else in a query string is ignored. */
/** Version 3 adds `vf` (the lock clock: "g" for graduation), `stall` ("1"), `trial` (days of the fee share hold) and `early` (slots of the early window). */
export const LINK_KEYS = ["v", "name", "symbol", "burn", "holders", "creator", "lock", "pair", "dev", "cliff", "vest", "vf", "g", "loy", "min", "stall", "team", "res", "bm", "dm", "conf", "trial", "early"] as const;
export type LinkKey = (typeof LINK_KEYS)[number];
type Parts = Partial<Record<LinkKey, string>>;

const DAY = 86_400;
const HOUR = 3_600;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
/** Whole number text inside a range, as a number, or null. No signs, points, exponents or commas. */
const whole = (text: string, min: number, max: number): number | null => {
  if (!/^\d{1,10}$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
};
/** A dev buy amount as the form takes it: a plain decimal above zero, at most 9 places. */
const amountOk = (text: string) => /^\d{1,12}(\.\d{1,9})?$/.test(text) && Number(text) > 0;

/** Three shares as basis points (what the splitter links with), or whole percents if they sum to 100. Only in the form's 5% steps. */
function readSplit(raw: string[]): Split | null {
  if (raw.length !== 3 || raw.some((r) => !/^\d{1,5}$/.test(r))) return null;
  let parts = raw.map(Number);
  if (parts.reduce((a, b) => a + b, 0) === 100) parts = parts.map((p) => p * 100);
  const split: Split = { buybackBurnBps: parts[0], holderRewardsBps: parts[1], creatorPayoutBps: parts[2] };
  return splitError(split) || parts.some((p) => p % STEP_BPS !== 0) ? null : split;
}
const splitOk = (s: Split) => !splitError(s) && [s.buybackBurnBps, s.holderRewardsBps, s.creatorPayoutBps].every((p) => p % STEP_BPS === 0);

/** "100:50,400:50" as milestone rows, or null. `maxPct` is the most one row may release. */
function readRows(text: string, maxPct: number): MilestoneRow[] | null {
  const rows = text.split(",");
  if (rows.length < 1 || rows.length > EXTRA_LIMITS.maxMilestones) return null;
  const out: MilestoneRow[] = [];
  for (const row of rows) {
    const [cap, pct, ...more] = row.split(":");
    const c = whole(cap ?? "", 1, FORM_LIMITS.capMax);
    const p = whole(pct ?? "", 1, maxPct);
    if (more.length || c === null || p === null) return null;
    out.push({ cap: String(c), releasePct: String(p) });
  }
  return out;
}
const writeRows = (rows: MilestoneRow[], maxPct: number): string | null => {
  const text = rows.map((r) => `${r.cap.trim()}:${r.releasePct.trim()}`).join(",");
  return readRows(text, maxPct) ? text : null;
};

/** "60.40" (whole percents that sum to 100) or "3333.3333.3334" (basis points that sum to 10,000) as share texts, or null. Digits and dots only: never an address. */
function readTeam(text: string): string[] | null {
  const parts = text.split(".");
  if (parts.length < 1 || parts.length > EXTRA_LIMITS.maxTeam || parts.some((p) => !/^\d{1,5}$/.test(p))) return null;
  const n = parts.map(Number);
  const sum = n.reduce((a, b) => a + b, 0);
  if (sum === 100) return n.map(String);
  if (sum === EXTRA_LIMITS.bps) return n.map((bps) => String(bps / 100));
  return null;
}

/**
 * Reads a query string as launch form values. Unknown keys are ignored, a key whose value is junk, negative or over a
 * limit is ignored on its own (that field keeps its default), and nothing here throws. A query longer than
 * LINK_MAX_CHARS, or one that names another link version, sets nothing at all.
 */
export function fromLaunchQuery(query: Query): LinkRead {
  const values: Partial<FormValues> = {};
  const touched: FieldKey[] = [];
  let size = 0;
  for (const [key, value] of Object.entries(query)) for (const v of Array.isArray(value) ? value : [value ?? ""]) size += key.length + v.length + 2;
  if (size > LINK_MAX_CHARS) return { values, touched, problem: "long" };
  const version = one(query.v);
  if (version && version !== String(LINK_VERSION)) return { values, touched, problem: "version" };

  const name = one(query.name);
  if (name) { values.name = name.slice(0, LINK_TEXT_CAP); touched.push("name"); }
  const symbol = one(query.symbol);
  if (symbol) { values.symbol = symbol.slice(0, LINK_TEXT_CAP); touched.push("symbol"); }

  const split = readSplit([one(query.burn), one(query.holders), one(query.creator)]);
  if (split) { values.split = split; touched.push("split"); }
  if (one(query.lock) === "1") values.locked = true;

  const dev = one(query.dev);
  if (amountOk(dev)) { values.devBuyOn = true; values.devSol = dev; touched.push("devSol"); }
  // The two day counts are kept even without an amount: a link made from a coin knows its lock, not what was spent.
  const vest = whole(one(query.vest), 1, LIMITS.days);
  const cliff = whole(one(query.cliff), 0, LIMITS.days);
  if (vest !== null && cliff !== null && cliff <= vest) {
    values.cliffDays = String(cliff);
    values.vestDays = String(vest);
    touched.push("cliffDays", "vestDays");
  }

  // The lock clock from graduation. Like the day counts it is kept without an amount; the form says what it still needs.
  if (one(query.vf) === "g") { values.vestFrom = "graduation"; if (!touched.includes("vestDays")) touched.push("vestDays"); }

  const pair = one(query.pair);
  if (pair === "usdc") { values.pair = "usdc"; touched.push("pair"); }

  const grad = readSplit(one(query.g).split("."));
  if (grad) { values.gradOn = true; values.gradSplit = grad; touched.push("gradSplit"); }

  const loy = one(query.loy).split(".");
  const boost = whole(loy[0] ?? "", FORM_LIMITS.boostPct.min, FORM_LIMITS.boostPct.max);
  const lookback = whole(loy[1] ?? "", FORM_LIMITS.lookbackDays.min, FORM_LIMITS.lookbackDays.max);
  if (loy.length === 2 && boost !== null && lookback !== null) {
    values.loyaltyOn = true;
    values.loyaltyBoostPct = String(boost);
    values.loyaltyLookbackDays = String(lookback);
    touched.push("loyaltyBoost", "loyaltyLookback");
  }
  const min = whole(one(query.min), FORM_LIMITS.eligibleCoins.min, FORM_LIMITS.eligibleCoins.max);
  if (min !== null) { values.minEligibleCoins = String(min); touched.push("minEligible"); }

  if (one(query.stall) === "1") { values.stallOn = true; touched.push("stall"); }

  // Shares only. A link never says which rows are held for a claim link, and can carry no key: every row arrives as a
  // wallet row with a blank wallet.
  const team = readTeam(one(query.team));
  if (team) { values.teamOn = true; values.team = team.map((pct) => ({ wallet: "", pct })); touched.push("team"); }

  const res = one(query.res).split(".");
  const reserve = whole(res[0] ?? "", 1, 100);
  const deadline = whole(res[1] ?? "", FORM_LIMITS.deadlineDays.min, FORM_LIMITS.deadlineDays.max);
  if (res.length === 2 && reserve !== null && deadline !== null) {
    values.burnOn = true;
    values.reservePct = String(reserve);
    values.reserveDeadlineDays = String(deadline);
    touched.push("reservePct", "reserveDeadline");
    // Burn milestones release what is set aside: without a share set aside they mean nothing, so they are not read.
    const rows = readRows(one(query.bm), 100);
    if (rows) { values.burnMilestones = rows; touched.push("burnMilestones"); }
  }
  // Dev-lock milestones need a dev buy. A link from a coin cannot carry the amount, so the option arrives switched on
  // and the form says what it still needs.
  const devRows = readRows(one(query.dm), FORM_LIMITS.devReleasePct.max);
  if (devRows) { values.devMsOn = true; values.devMilestones = devRows; touched.push("devMilestones"); }

  const conf = whole(one(query.conf), FORM_LIMITS.confirmHours.min, FORM_LIMITS.confirmHours.max);
  if (conf !== null) { values.confirmHours = String(conf); touched.push("confirmHours"); }

  const trial = whole(one(query.trial), FORM_LIMITS.trialDays.min, FORM_LIMITS.trialDays.max);
  if (trial !== null) { values.trialOn = true; values.trialDays = String(trial); touched.push("trialDays"); }
  const early = whole(one(query.early), 1, EXTRA_LIMITS.maxSniperSlots);
  if (early !== null && (FORM_LIMITS.earlySlots as readonly number[]).includes(early)) { values.earlyOn = true; values.earlySlots = String(early); touched.push("earlySlots"); }

  return { values, touched, problem: null };
}

const encode = (parts: Parts): string => {
  const out = new URLSearchParams();
  for (const key of LINK_KEYS) if (parts[key] !== undefined) out.set(key, parts[key]);
  return out.toString();
};
const three = (s: Split) => [s.buybackBurnBps, s.holderRewardsBps, s.creatorPayoutBps];
const wholeText = (text: string, min: number, max: number): string | null => {
  const n = whole(text.trim(), min, max);
  return n === null ? null : String(n);
};

/**
 * The form's values as a query string that fromLaunchQuery reads back to the same launch. Only what the launch would
 * send is written: an option that is off, or that the rest of the form blocks, is left out, and so is any figure that
 * would not pass the reader. The name and ticker are written only when `withText` is set. Never a wallet.
 */
export function toLaunchQuery(values: FormValues, opts: { withText?: boolean } = {}): string {
  const parts: Parts = { v: String(LINK_VERSION) };
  if (opts.withText) {
    if (values.name.trim()) parts.name = values.name.trim().slice(0, LINK_TEXT_CAP);
    if (values.symbol.trim()) parts.symbol = values.symbol.trim().slice(0, LINK_TEXT_CAP);
  }
  if (splitOk(values.split)) [parts.burn, parts.holders, parts.creator] = three(values.split).map(String);
  if (values.locked) parts.lock = "1";
  if (values.pair === "usdc") parts.pair = "usdc";
  if (values.devBuyOn) {
    const amount = values.devSol.trim();
    const vest = whole(values.vestDays.trim(), 1, LIMITS.days);
    const cliff = whole(values.cliffDays.trim(), 0, LIMITS.days);
    if (amountOk(amount)) parts.dev = amount;
    if (vest !== null && cliff !== null && cliff <= vest) { parts.cliff = String(cliff); parts.vest = String(vest); }
    if (moreIsOn("clock", values)) parts.vf = "g";
  }
  if (isOn("grad", values) && splitOk(values.gradSplit)) parts.g = three(values.gradSplit).join(".");
  if (moreIsOn("stall", values)) parts.stall = "1";
  if (moreIsOn("hold", values)) {
    const days = wholeText(values.trialDays, FORM_LIMITS.trialDays.min, FORM_LIMITS.trialDays.max);
    if (days) parts.trial = days;
  }
  if (moreIsOn("early", values)) {
    const slots = wholeText(values.earlySlots, 1, EXTRA_LIMITS.maxSniperSlots);
    if (slots && (FORM_LIMITS.earlySlots as readonly number[]).includes(Number(slots))) parts.early = slots;
  }
  const loyalty = isOn("loyalty", values);
  const devMs = isOn("devms", values);
  const burn = isOn("burn", values);
  if (loyalty) {
    const boost = wholeText(values.loyaltyBoostPct, FORM_LIMITS.boostPct.min, FORM_LIMITS.boostPct.max);
    const lookback = wholeText(values.loyaltyLookbackDays, FORM_LIMITS.lookbackDays.min, FORM_LIMITS.lookbackDays.max);
    if (boost && lookback) parts.loy = `${boost}.${lookback}`;
  }
  if (loyalty || devMs) {
    const min = wholeText(values.minEligibleCoins, FORM_LIMITS.eligibleCoins.min, FORM_LIMITS.eligibleCoins.max);
    if (min) parts.min = min;
  }
  if (isOn("team", values)) {
    const team = teamText(values.team.map((t) => parsePercentBps(t.pct)));
    if (team) parts.team = team;
  }
  if (burn) {
    const reserve = wholeText(values.reservePct, 1, 100);
    const deadline = wholeText(values.reserveDeadlineDays, FORM_LIMITS.deadlineDays.min, FORM_LIMITS.deadlineDays.max);
    if (reserve && deadline) {
      parts.res = `${reserve}.${deadline}`;
      const rows = writeRows(values.burnMilestones, 100);
      if (rows) parts.bm = rows;
    }
  }
  if (devMs) {
    const rows = writeRows(values.devMilestones, FORM_LIMITS.devReleasePct.max);
    if (rows) parts.dm = rows;
  }
  if (burn || devMs) {
    const conf = wholeText(values.confirmHours, FORM_LIMITS.confirmHours.min, FORM_LIMITS.confirmHours.max);
    if (conf) parts.conf = conf;
  }
  return capped(parts);
}
/** Shares in basis points as the `team` key: whole percents when every share is one, basis points otherwise. Null unless they add up to 100%. */
function teamText(bps: number[]): string | null {
  if (bps.length < 1 || bps.length > EXTRA_LIMITS.maxTeam || bps.some((b) => !Number.isInteger(b) || b < 0)) return null;
  if (bps.reduce((a, b) => a + b, 0) !== EXTRA_LIMITS.bps) return null;
  return (bps.every((b) => b % 100 === 0) ? bps.map((b) => b / 100) : bps).join(".");
}
/** The query string, never longer than the reader accepts: the two texts are the only long parts, so they go first. */
function capped(parts: Parts): string {
  const full = encode(parts);
  if (full.length < LINK_MAX_CHARS) return full;
  return encode({ ...parts, name: undefined, symbol: undefined });
}

/** A whole address for the launch form with these values. `/launch` carries its query string into the form. */
export function launchLink(origin: string, values: FormValues, opts: { withText?: boolean } = {}): string {
  return `${origin.replace(/\/+$/, "")}/launch?${toLaunchQuery(values, opts)}`;
}

/** The splitter's three shares as the query a link carries them in. */
export function splitQuery(split: Split): string {
  const parts: Parts = { v: String(LINK_VERSION) };
  [parts.burn, parts.holders, parts.creator] = three(split).map(String);
  return encode(parts);
}

const wholeDiv = (n: number, by: number): number | null => (Number.isFinite(n) && n >= 0 && n % by === 0 ? n / by : null);
/** A vault split as the form holds it: the share set aside for burn milestones is part of buyback and burn. */
const formSplit = (s: Split4 | { buybackBurnBps: number; holderRewardsBps: number; creatorPayoutBps: number; burnReserveBps?: number }): Split =>
  ({ buybackBurnBps: s.buybackBurnBps + (s.burnReserveBps ?? 0), holderRewardsBps: s.holderRewardsBps, creatorPayoutBps: s.creatorPayoutBps });

/**
 * A site path that opens the launch form with a coin's rules: its split (both, when it has two), the lock, the pair,
 * the dev lock's day counts, and the extras the keeper stored. Never the coin's name, ticker, picture or mint, never
 * a wallet, and never the dev buy's amount (a coin's record holds the tokens bought, not what was paid). A rule the
 * form cannot hold (a split outside its 5% steps, a custom pair, a reading that is not a whole unit) is left out, so
 * the form shows its own default there. That is why the form says to read every step.
 */
export function rulesLinkFromCoin(coin: Pick<Coin, "rules" | "quote" | "devLock" | "createdAt" | "stall" | "hold" | "earlySlots">, extras: CoinExtras | null): string {
  const parts: Parts = { v: String(LINK_VERSION) };
  const phases = coin.rules.phases;
  const first = formSplit(phases?.bonding ?? coin.rules);
  if (splitOk(first)) [parts.burn, parts.holders, parts.creator] = three(first).map(String);
  if (phases) {
    const second = formSplit(phases.graduated);
    if (three(second).join() !== three(first).join() && splitOk(second)) parts.g = three(second).join(".");
  }
  if (coin.rules.locked) parts.lock = "1";
  if (coin.quote.kind === 1) parts.pair = "usdc";
  if (coin.devLock) {
    const cliff = wholeDiv(coin.devLock.cliffSeconds, DAY);
    const vest = wholeDiv(coin.devLock.vestSeconds, DAY);
    if (cliff !== null && vest !== null && vest >= 1 && vest <= LIMITS.days && cliff <= vest) {
      parts.cliff = String(cliff); parts.vest = String(vest);
      if (coin.devLock.vestFrom === "graduation") parts.vf = "g";
    }
  }
  // The version 3 rules. Each is written only where the form can hold the coin's own figure: the one stall period
  // the site sends, a hold of whole days inside the form's range, one of the early windows the form offers.
  if (coin.stall && coin.stall.secs === FORM_LIMITS.stallDays * DAY) parts.stall = "1";
  if (coin.hold) {
    const days = wholeDiv(coin.hold.secs, DAY);
    if (days !== null && whole(String(days), FORM_LIMITS.trialDays.min, FORM_LIMITS.trialDays.max) !== null) parts.trial = String(days);
  }
  if (coin.earlySlots && (FORM_LIMITS.earlySlots as readonly number[]).includes(coin.earlySlots)) parts.early = String(coin.earlySlots);
  if (extras) {
    if (extras.loyalty) {
      const boost = wholeDiv(extras.loyalty.boostBps, 100);
      const lookback = wholeDiv(extras.loyalty.lookbackSecs, DAY);
      if (boost !== null && lookback !== null && whole(String(boost), FORM_LIMITS.boostPct.min, FORM_LIMITS.boostPct.max) !== null && whole(String(lookback), FORM_LIMITS.lookbackDays.min, FORM_LIMITS.lookbackDays.max) !== null) parts.loy = `${boost}.${lookback}`;
    }
    const devRows: MilestoneRow[] = [];
    const burnRows: MilestoneRow[] = [];
    const unit = 10 ** coin.quote.decimals;
    let readable = true;
    for (const m of extras.milestones) {
      const cap = wholeDiv(m.threshold, unit);
      const burnPct = wholeDiv(m.reserveReleaseBps, 100);
      const devPct = wholeDiv(m.devReleaseBps, 100);
      if (cap === null || burnPct === null || devPct === null) { readable = false; break; }
      if (burnPct > 0) burnRows.push({ cap: String(cap), releasePct: String(burnPct) });
      if (devPct > 0) devRows.push({ cap: String(cap), releasePct: String(devPct) });
    }
    if ((parts.loy || (readable && devRows.length)) && whole(String(extras.minEligibleCoins), FORM_LIMITS.eligibleCoins.min, FORM_LIMITS.eligibleCoins.max) !== null) parts.min = String(extras.minEligibleCoins);
    // Shares only. A team of one is the creator alone as far as a link can say, so it is not written.
    if (extras.team.length > 1) {
      const team = teamText(extras.team.map((t) => t.bps));
      if (team) parts.team = team;
    }
    const reserve = wholeDiv(extras.reserveBps.bonding, 100);
    const days = extras.reserveDeadline ? Math.round((Date.parse(extras.reserveDeadline) - Date.parse(coin.createdAt)) / (DAY * 1000)) : NaN;
    let burnWritten = false;
    if (reserve !== null && reserve >= 1 && reserve <= 100 && whole(String(days), FORM_LIMITS.deadlineDays.min, FORM_LIMITS.deadlineDays.max) !== null && readable) {
      const rows = writeRows(burnRows, 100);
      if (rows) { parts.res = `${reserve}.${days}`; parts.bm = rows; burnWritten = true; }
    }
    let devWritten = false;
    if (readable && devRows.length) {
      const rows = writeRows(devRows, FORM_LIMITS.devReleasePct.max);
      if (rows) { parts.dm = rows; devWritten = true; }
    }
    const conf = extras.milestones.length ? wholeDiv(extras.milestones[0].confirmSecs, HOUR) : null;
    if ((burnWritten || devWritten) && conf !== null && whole(String(conf), FORM_LIMITS.confirmHours.min, FORM_LIMITS.confirmHours.max) !== null) parts.conf = String(conf);
  }
  return `/launch?${encode(parts)}`;
}
