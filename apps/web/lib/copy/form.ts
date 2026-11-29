// Copy for the launch form's version 3 options: the early rule (F3), the stall rule (F1), "hold my fee share first"
// (F5), the lock clock that starts at graduation (F6), team shares held for a claim link (F7) and the three presets.
// One file per package under lib/copy/. Each exports its strings and `ALL`, the list of every sentence the file can
// print (a function is called on sample values). test/copy-rules.test.ts walks every file here and holds each line to
// the house rules: no dashes, no banned words, no price talk, no advice.
// Voice: labels, facts and warnings are exact and spelled right. Only poomp's notes are his handwriting.
// No React and no chain library here. This file imports nothing, so any file may import it.

const num = (n: number) => n.toLocaleString("en-US");
const dayCount = (d: number) => `${num(d)} ${d === 1 ? "day" : "days"}`;
const slotCount = (n: number) => (n === 1 ? "slot" : `${num(n)} slots`);
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;

/** The split step's chooser: three named rule sets (lib/presets.ts) and the splitter itself. */
export const PRESETS = {
  group: "Start from a preset",
  usual: "the usual",
  burn: "more burn",
  holders: "more for holders",
  own: "set it myself",
  /** The button between "back" and "next" on the split step, and the pop-up it opens. */
  label: "presets",
  title: "start from a preset",
  lede: "sets the split. nothing else.",
  order: "Buyback and burn / holder rewards / creator payout, in percent. The sliders still move afterwards.",
} as const;

/** The one row under the six extras, and the pop-up it opens. */
export const MORE = {
  label: "more rules",
  title: "more rules",
  lede: "three quiet ones. all off unless you say so.",
  none: "none",
  on: (n: number) => `${num(n)} on`,
  fix: "needs fixing",
  helpLabel: "more rules",
  help: "Each of these is written into the vault when it is made and cannot be changed afterwards, locked or not.",
} as const;

/** F5. The option's name is the owner's wording (PLAN 13.7). */
export const HOLD = {
  heading: "hold my fee share first",
  switch: "Hold my fee share first",
  off: "No hold. The creator share is paid as it comes in.",
  daysLabel: "Hold for",
  daysUnit: "days",
  daysHint: (min: number, max: number) => `Whole days, ${num(min)} to ${num(max)}.`,
  daysError: (min: number, max: number) => `Type whole days from ${num(min)} to ${num(max)}.`,
  /** Why the switch cannot be used with the rest of the form as it stands. */
  noShare: "creator share is 0%",
  noDevShares: "not with dev-lock milestones",
  noDevSharesWhy: "A hold starts when the vault is bound. With dev-lock milestones only the creator could bind it, so the hold is off here.",
  /** `SAY.trial` of lib/launch-extras.ts prints the rule itself; these go with it. */
  starts: "The hold starts in the launch transaction, when the vault is bound.",
  team: "The held share is the whole creator share. No team wallet is paid from fees while it is held.",
  oneTransaction: "A launch with a hold has to fit in one transaction, so the hold starts in it.",
  /** Beside "locked" wherever the split is called final while a hold is set. */
  lockedExcept: "One thing can still move: if the held fees are forfeited, the creator share goes to buy and burn.",
  rowLabel: "Fee share hold",
  rowValue: (days: number) => `Held for ${dayCount(days)} first`,
  state: (days: number) => `hold ${dayCount(days)}`,
  step: (days: number) => `Holds the creator's fee share until the creator collects it, ${dayCount(days)} at the earliest. The hold starts when this transaction binds the vault.`,
  fact: (days: number) => `The creator's fee share is held for ${dayCount(days)} first, inside the program's limits.`,
  tooLarge: "This launch holds your fee share first, so it has to fit in one transaction, and it does not. Shorten the name or the ticker, or take a claim link share out, and price it again. Nothing was signed.",
  note: "u can leave. ur fees cant",
} as const;

/** F6. No deadline and no burned state: a coin that never graduates keeps the tokens locked. */
export const GRAD = {
  heading: "dev lock clock",
  switch: "Start the lock clock at graduation",
  off: "The clock starts when the tokens are bought.",
  needsBuy: "needs a dev buy",
  never: "If the coin never graduates, these tokens stay locked for good.",
  scope: "This lock covers only the tokens bought through the vault at launch.",
  tooShort: (min: number) => `With the clock starting at graduation, the vesting must be ${dayCount(min)} or more.`,
  rowLabel: "Clock starts",
  rowValue: "At graduation",
  /** The schedule in words, as the vault runs it in this mode. Days are the form's: both counted from graduation, the cliff inside the vesting. */
  schedule: (cliffDays: number, vestDays: number) =>
    cliffDays >= vestDays ? `Nothing unlocks before the coin graduates to PumpSwap. ${dayCount(cliffDays)} after graduation everything unlocks at once.`
      : cliffDays === 0 ? `Nothing unlocks before the coin graduates to PumpSwap. Then the tokens unlock evenly from graduation to day ${num(vestDays)} after it.`
        : `Nothing unlocks before the coin graduates to PumpSwap. Then nothing unlocks for the first ${dayCount(cliffDays)} after graduation. Then the tokens unlock evenly from day ${num(cliffDays)} to day ${num(vestDays)} after graduation.`,
  /** The same, said of the creator's part when dev-lock milestones take the rest. */
  creatorPart: (creatorBps: number, cliffDays: number, vestDays: number) =>
    cliffDays >= vestDays ? `The creator's ${pct(creatorBps)} stays locked until the coin graduates to PumpSwap and for ${dayCount(cliffDays)} after that, then unlocks all at once.`
      : cliffDays === 0 ? `The creator's ${pct(creatorBps)} stays locked until the coin graduates to PumpSwap, then unlocks for the creator evenly from graduation to day ${num(vestDays)} after it.`
        : `The creator's ${pct(creatorBps)} stays locked until the coin graduates to PumpSwap and for the first ${dayCount(cliffDays)} after that, then unlocks for the creator evenly from day ${num(cliffDays)} to day ${num(vestDays)} after graduation.`,
  dates: "No dates yet. Both are counted from the day the coin graduates.",
  cliffHint: "Nothing unlocks until this many days after graduation.",
  vestHint: "The day the last token unlocks, counted from graduation. Unlocking runs evenly from the end of the cliff to this day.",
  state: "clock from graduation",
  step: "Starts the dev lock's clock at graduation, not at the buy.",
  fact: (vestDays: number) => `The dev lock's clock starts at graduation, with cliff and vesting of ${dayCount(vestDays)}, at or above the program's floor.`,
  note: "no graduashun, no tokens. fair is fair",
} as const;

/** F3. The rule leaves out early coins, never early wallets, and every coin that arrives by transfer. */
export const EARLY = {
  heading: "early buys",
  switch: "Leave early buys out of holder rewards",
  off: "No wallet is left out for buying early.",
  choiceLabel: "How long the early window is",
  choice: (slots: number) => (slots === 1 ? "the creation slot" : `the first ${num(slots)} slots`),
  hint: "A slot is well under a second.",
  rule: (slots: number) =>
    `Coins bought in the first ${slotCount(slots)} never count for holder rewards. Only coins a wallet bought itself after that count. Coins moved between wallets do not count on this coin. Sells come off counted coins first.`,
  trust: "Our keeper works this out from the coin's trades and publishes the working. The program cannot check it.",
  fixed: "The window is stored in the vault at launch and cannot change, locked or not.",
  yours: "Your own wallets are treated the same way. The vault's locked dev buy is not a holder balance.",
  needsHolders: "needs a holder share",
  rowLabel: "Early buys",
  rowValue: (slots: number) => (slots === 1 ? "The creation slot does not count" : `The first ${num(slots)} slots do not count`),
  state: (slots: number) => (slots === 1 ? "early: creation slot" : `early: first ${num(slots)} slots`),
  step: (slots: number) => `Stores the early window in the vault: the first ${slotCount(slots)}. Coins bought in it never count for holder rewards.`,
  fact: (slots: number) => `The early window is ${slotCount(slots)}, one of the four this form offers.`,
  /** In the loyalty pop-up, where holder rewards are set up: the rule as it stands, and where its switch is. */
  where: "The early window is set under more rules.",
  note: "first in line gets no snack",
} as const;

/** F1. Off by default; when on the site sends one period. */
export const STALL = {
  heading: "if our keeper stops",
  switch: "Burn rewards that are stuck",
  off: "Off. Holder rewards wait in the vault for as long as it takes.",
  rule: (days: number) =>
    `If holder rewards are waiting in the vault and our rewards key posts no real round for ${dayCount(days)}, anyone can send the waiting amount to buy and burn. It covers a keeper that has stopped, not one that posts bad rounds.`,
  floor: "Crumbs do not start the clock: a small waiting amount is left alone.",
  devBurn: (days: number) => `Holder coins from a reached milestone that are not handed out within ${dayCount(days)} are burned by the same rule.`,
  operator: "Our operator decides between paying holders and letting it burn.",
  open: "The creator can still switch this off or change the period while the rules are not locked. Every change restarts the clock.",
  locked: "With the rules locked this cannot be changed.",
  rowLabel: "Stall rule",
  rowValue: (days: number) => `On, ${dayCount(days)}`,
  state: "stall rule on",
  /** After the loyalty row's own state, where room is short. */
  short: "stall rule",
  step: (days: number) => `Switches the stall rule on: holder rewards that wait ${dayCount(days)} without a real round can be sent to buy and burn by anyone.`,
  fact: (days: number) => `The stall rule is on with a period of ${dayCount(days)}, inside the program's limits.`,
} as const;

/** F7. A team share held in the vault for a claim link. Nobody checks who claims, and the page says so. */
export const HELD = {
  toLabel: (row: number) => `Share ${num(row)} goes to`,
  toWallet: "a wallet",
  toLink: "a claim link",
  fixed: "No wallet needed now. You get a claim link after launch.",
  helpLabel: "a claim link",
  help: "This share waits inside the vault. After launch you get one link for it. The first wallet to use the link receives the share from then on. Nobody checks who that is.",
  daysLabel: "Claim within",
  daysUnit: "days",
  daysHint: (min: number, max: number) => `Whole days from launch, ${num(min)} to ${num(max)}. It cannot be changed later.`,
  daysError: (min: number, max: number) => `Type whole days from ${num(min)} to ${num(max)}.`,
  tooMany: (max: number) => `${num(max)} held shares at most per launch. Give the other rows a wallet.`,
  once: "You get one link per held share after launch. It is shown once. If you lose it, the share burns at the deadline.",
  /** Beside "these percentages are permanent" while a share is held. */
  lockedExcept: "A held share is set once, when it is claimed, or goes to buyback and burn after its deadline.",
  /** `SAY.identityLinkLocked` of lib/launch-extras.ts prints the three limiting sentences. */
  held: (bps: number, date: string) => `${pct(bps)} of the creator share is held for a claim link until ${date}.`,
  rowLabel: "Held shares",
  rowValue: (bps: number, date: string) => `${pct(bps)} for a claim link, claim by ${date}`,
  listed: "held for a claim link",
  state: (n: number) => (n === 1 ? "1 claim link" : `${num(n)} claim links`),
  step: (n: number) => (n === 1 ? "Registers 1 held share before the vault is made. It waits for its claim link." : `Registers ${num(n)} held shares before the vault is made. Each waits for its own claim link.`),
  fact: (n: number, days: number) => `${n === 1 ? "1 team share is" : `${num(n)} team shares are`} held for a claim link, to be claimed within ${dayCount(days)}.`,
  costLabel: "Held share rent",
  costNote: "one small account per claim link. it comes back when that account is closed, after the share is claimed or has expired",
  needsKeys: "A launch with a held share needs its claim keys made before it is built. Price the launch again. Nothing was signed.",
  note: "no wallet yet? fine. i sit on it til they show up",
} as const;

/** The box that shows the claim links after a launch the network confirmed. It stays until every link is ticked. */
export const CLAIM_BOX = {
  title: "save the claim links",
  lede: "one per held share. this is the only time they are shown.",
  heading: (slot: number) => `Claim link for share ${num(slot)}`,
  save: "Save this now. It cannot be shown again.",
  who: "Send it only to the person it is for. Anyone who has the link can claim the share, and you keep it too.",
  tick: "I saved this link",
  copy: "copy the link",
  copied: "copied",
  copyFailed: "copy failed. select the link and copy it by hand",
  copiedSaid: "Claim link copied to the clipboard.",
  copyFailedSaid: "Could not copy the claim link. Nothing was copied.",
  wait: "Tick every link to close this.",
  done: "all saved",
  /** In the result box under the receipt, once the links were shown. */
  shown: (n: number) => (n === 1 ? "The claim link for the held share was shown once and is gone from this page." : `The ${num(n)} claim links for the held shares were shown once and are gone from this page.`),
  pending: (n: number) => (n === 1 ? "This launch has 1 claim link. It is shown once, right after the network confirms the launch." : `This launch has ${num(n)} claim links. They are shown once, right after the network confirms the launch.`),
  /** A two-transaction launch that stopped half way and lost its page: the keys lived only in that page. */
  lost: "If that launch held team shares for a claim link, their keys lived only in the page that started it. Those shares never take effect.",
  leave: "The claim links are not saved yet.",
} as const;

export const ALL: string[] = [
  ...Object.values(PRESETS),
  MORE.label, MORE.title, MORE.lede, MORE.none, MORE.on(2), MORE.fix, MORE.helpLabel, MORE.help,
  HOLD.heading, HOLD.switch, HOLD.off, HOLD.daysLabel, HOLD.daysUnit, HOLD.daysHint(3, 90), HOLD.daysError(3, 90), HOLD.noShare, HOLD.noDevShares, HOLD.noDevSharesWhy,
  HOLD.starts, HOLD.team, HOLD.oneTransaction, HOLD.lockedExcept, HOLD.rowLabel, HOLD.rowValue(14), HOLD.rowValue(1), HOLD.state(14), HOLD.step(14), HOLD.fact(14), HOLD.tooLarge, HOLD.note,
  GRAD.heading, GRAD.switch, GRAD.off, GRAD.needsBuy, GRAD.never, GRAD.scope, GRAD.tooShort(7), GRAD.rowLabel, GRAD.rowValue,
  GRAD.schedule(30, 180), GRAD.schedule(0, 180), GRAD.schedule(30, 30), GRAD.creatorPart(7500, 30, 180), GRAD.creatorPart(7500, 0, 180), GRAD.creatorPart(7500, 30, 30),
  GRAD.dates, GRAD.cliffHint, GRAD.vestHint, GRAD.state, GRAD.step, GRAD.fact(180), GRAD.note,
  EARLY.heading, EARLY.switch, EARLY.off, EARLY.choiceLabel, EARLY.choice(1), EARLY.choice(10), EARLY.hint, EARLY.rule(1), EARLY.rule(150), EARLY.trust, EARLY.fixed, EARLY.yours,
  EARLY.needsHolders, EARLY.rowLabel, EARLY.rowValue(1), EARLY.rowValue(50), EARLY.state(1), EARLY.state(10), EARLY.step(1), EARLY.step(10), EARLY.fact(10), EARLY.where, EARLY.note,
  STALL.heading, STALL.switch, STALL.off, STALL.rule(30), STALL.floor, STALL.devBurn(30), STALL.operator, STALL.open, STALL.locked, STALL.rowLabel, STALL.rowValue(30), STALL.state, STALL.short, STALL.step(30), STALL.fact(30),
  HELD.toLabel(2), HELD.toWallet, HELD.toLink, HELD.fixed, HELD.helpLabel, HELD.help, HELD.daysLabel, HELD.daysUnit, HELD.daysHint(31, 729), HELD.daysError(31, 729), HELD.tooMany(2), HELD.once, HELD.lockedExcept,
  HELD.held(2500, "2027-02-27"), HELD.rowLabel, HELD.rowValue(2500, "2027-02-27"), HELD.listed, HELD.state(1), HELD.state(2), HELD.step(1), HELD.step(2), HELD.fact(1, 90), HELD.fact(2, 90),
  HELD.costLabel, HELD.costNote, HELD.needsKeys, HELD.note,
  CLAIM_BOX.title, CLAIM_BOX.lede, CLAIM_BOX.heading(2), CLAIM_BOX.save, CLAIM_BOX.who, CLAIM_BOX.tick, CLAIM_BOX.copy, CLAIM_BOX.copied, CLAIM_BOX.copyFailed, CLAIM_BOX.copiedSaid,
  CLAIM_BOX.copyFailedSaid, CLAIM_BOX.wait, CLAIM_BOX.done, CLAIM_BOX.shown(1), CLAIM_BOX.shown(2), CLAIM_BOX.pending(1), CLAIM_BOX.pending(2), CLAIM_BOX.lost, CLAIM_BOX.leave,
];
