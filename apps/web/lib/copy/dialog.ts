// Copy for what version 3 adds to the coin pop-up outside its own sections: the ninth tab and the link to it, the
// hold's state on the coin and rules tabs, the stall rule's row, a held team share's lines, the dev lock's status
// when its clock starts at graduation, "copy my proof" on the claim tab, the activity table's new rows and who sent
// each one, and the two new answers of the questions panel with the how panel's note on who presses the buttons.
// One file per package under lib/copy/. It exports its strings and `ALL`, the list of every sentence the file can
// print (every template called on sample values). test/copy-rules.test.ts walks every file here and holds each line
// to the house rules: no dashes, no banned words, no price talk, no advice, and holders never "earn".
// Voice: labels, facts and states are exact and spelled right. The questions panel speaks in its own lowercase.
// Dates are printed by the caller ("2027-01-31" or "2027-01-31 14:05") and are always UTC. Amounts are the vault's
// own figures in the coin's quote unit, never a price. This file imports nothing, so any file may import it.

/** The ninth tab, and the coin tab's link to it. */
export const TAB = {
  finePrint: "fine print",
  enforced: "what is enforced and what is not",
} as const;

/** The short state of a held fee share, beside the rule tag on the coin tab. A state, never a promise about what comes next. */
export const HOLD_TAG = {
  held: "fee share held",
  collected: "creator collected the held fees",
  burned: "held fees burned",
} as const;

/**
 * The rules tab while a hold can still redirect the creator share. A locked split is then not said to be beyond all
 * change: one thing can still move, and the sentence names it.
 */
export const LOCKED = {
  /** The tag on the coin tab while the hold runs: locked, with no "forever" beside it. */
  tag: "Locked",
  split: "This split is locked. One thing can still move: if the held fees are forfeited, the creator share goes to buy and burn.",
  twoSplits: "This vault keeps two splits, and both are locked. Fees earned on the curve are split by the first column, even if they are collected later. One thing can still move: if the held fees are forfeited, the creator share goes to buy and burn.",
  /** After a hold was walked away from or ran out. */
  burned: "The held fees were forfeited. The creator share of every fee now goes to buy and burn, whatever the bar shows for it.",
  /** The team list while a hold runs or a held share is open. */
  team: "These percentages are locked.",
} as const;

/** The hold on the rules tab ("hold my fee share first"). `period` and `window` are spans of time in words: "14 days". */
export const HOLD = {
  title: "Fee share hold",
  rule: (period: string, window: string) =>
    `The creator's fee share is held until the creator collects it, ${period} at the earliest. If the creator walks away or does not collect within ${window} after that, it goes to buy and burn and the rules lock. Collecting is one signature and promises nothing after it. The hold does not stop any wallet, the creator's included, from getting holder rewards.`,
  notStarted: "The hold has not started. It starts when the vault is bound.",
  running: (date: string) => `The hold is running. The creator's fee share stays in the vault until ${date} UTC at the earliest.`,
  window: (date: string) => `The hold is over. The creator can collect the held fees until ${date} UTC. If not, they go to buy and burn and the rules lock.`,
  unsettled: (date: string) => `The creator did not collect by ${date} UTC. The held fees go to buy and burn and the rules lock. Any wallet can settle it, and the next fee collection settles it too.`,
  collected: "The creator collected the held fees. They are paid out like every other creator share. The hold is over, and collecting promised nothing after it.",
  walked: "The creator walked away. The held fees went to buy and burn, the creator share of every fee now goes to buy and burn, and the rules are locked.",
  lapsed: "The creator did not collect in time. The held fees went to buy and burn, the creator share of every fee now goes to buy and burn, and the rules are locked.",
  held: (amount: string, unit: string) => `Held right now: ${amount} ${unit}.`,
  /** Said while the hold keeps the team from being paid. */
  team: "The held share is the whole creator share. No team wallet is paid from fees while it is held.",
} as const;

/** The stall rule's row on the rules tab. `period` is a span of time in words: "30 days". */
export const STALL = {
  label: "If reward rounds stop",
  on: (period: string) =>
    `If holder rewards are waiting in the vault and our rewards key posts no real round for ${period}, anyone can send the waiting amount to buy and burn. It covers a keeper that has stopped, not one that posts bad rounds.`,
  floor: "Crumbs do not start the clock: a small waiting amount is left alone.",
  operator: "Our operator decides between paying holders and letting it burn.",
  open: "The creator can still switch this off or change the period while the rules are not locked. Every change restarts the clock.",
  locked: "With the rules locked this cannot be changed.",
  off: "This vault has no fallback. Waiting rewards stay in the vault until a round is posted.",
  /** Since when rewards have been waiting, when the keeper stored it. */
  waiting: (date: string) => `Rewards have been waiting since ${date} UTC.`,
} as const;

/** The early rule's box on the rules tab. Its sentences are the launch form's own (lib/copy/form.ts, EARLY). */
export const EARLY_BOX = {
  title: "Early buys",
  /** Said once the window is stored: it is the vault's own figure. */
  stored: (slots: string) => `The window of ${slots} is stored in the vault and cannot change.`,
} as const;

/** A team share held for a claim link, on the rules tab. No name is printed anywhere: nobody checks who claims. */
export const HELD = {
  place: "held for a claim link",
  open: (date: string) => `Held for a claim link. Not claimed yet. The time to claim ends on ${date} UTC. After that this share goes to buyback and burn.`,
  claimed: (date: string, wallet: string) => `Claimed with a claim link on ${date} UTC. Paid to ${wallet}. Nobody checked who that is.`,
  claimedNoDate: (wallet: string) => `Claimed with a claim link. Paid to ${wallet}. Nobody checked who that is.`,
  expired: (date: string) => `Not claimed in time. This share goes to buyback and burn since ${date} UTC.`,
  expiredNoDate: "Not claimed in time. This share goes to buyback and burn.",
  /** The three limits of a held share, printed while one is open. The launch form prints the same three (SAY.identityLinkLocked). */
  limits: "If nobody claims in time it goes to buyback and burn, not to a team wallet. The creator keeps this link too and could claim it with any wallet. Nobody checks who claims.",
  /** Beside "locked" wherever the team list is called final while a share is open. */
  lockedExcept: "A held share is set once, when it is claimed, or goes to buyback and burn after its deadline.",
  /** In place of "n wallets share the creator payout" while a place has no wallet yet. */
  places: (n: number) => `${n} places share the creator payout. A held place has no wallet yet.`,
  /** A team that is one place, and that place is held. */
  teamOfOne: "The creator payout is held for a claim link.",
} as const;

/** The dev lock tab: where the clock starts, and where a lock that waits for graduation stands. */
export const DEV = {
  clockLabel: "Clock starts",
  atGraduation: "At graduation",
  atGraduationSub: "the cliff and the vesting are counted from the day the coin graduates to PumpSwap",
  waiting: "Waiting for graduation. Nothing has unlocked.",
  never: "If the coin never graduates, these tokens stay locked for good.",
  graduated: (graduated: string, cliff: string) => `Graduated on ${graduated}. Nothing unlocks before ${cliff}.`,
  unlocking: (date: string) => `Unlocking evenly until ${date}.`,
  done: "The lock period is over. Everything has vested.",
  doneHolderPart: "The lock period is over. The creator's part has vested. The part set aside for eligible holders is released at milestones, not by time.",
  scope: "This lock covers only the tokens bought through the vault at launch.",
  releasedLabel: "Released so far",
  releasedSub: "sent to the creator's wallet",
  /** Under the bar's first date when the clock started at graduation. */
  barStart: "graduated",
  cliffLabel: "Cliff",
  cliffWaiting: (days: string) => `${days} after graduation`,
} as const;

/** The claim tab: a holder's own copy of a claim ticket. */
export const PROOF = {
  label: "my proof",
  copy: (round: string) => `Copy my proof for round ${round}`,
  why: "A proof is this wallet's claim ticket for one round. With your own copy the reward can be claimed with any tool, without this site.",
} as const;

/** What the activity table calls the rows version 3 adds, and the line under an amount that says where it went. */
export const ROW = {
  stalled_release: "Stalled rewards released",
  dev_stall_burn: "Stalled dev coins burned",
  dev_release: "Dev coins released",
  hold_started: "Fee share hold started",
  hold_collected: "Held fees collected",
  hold_burned: "Held fees forfeited",
  held_registered: "Team share held",
  held_claimed: "Held share claimed",
  held_expired: "Held share expired",
  held_closed: "Held share closed",
} as const;
export const ROW_SUB = {
  toBurn: "moved to buy and burn",
  toTeam: "now owed to the team wallets",
  toCreator: "to the creator's wallet",
  /** `n` counts from 1, as the team list does. */
  share: (n: number) => `team share ${n}`,
} as const;
/** Who paid for the transaction behind a row, when the keeper stored it. */
export const SENT = {
  keeper: "sent by our keeper",
  by: (wallet: string) => `sent by ${wallet}`,
} as const;

/** Two answers of the questions panel, in that panel's own lowercase. */
export const QUESTIONS = {
  who: {
    q: "who can do what?",
    verdict: "it is written down.",
    a: "every coin has a fine print tab anyone can read. it lists what the vault enforces, what the creator can still change, which keys exist and what each one can and cannot do, and where you are trusting us. it is read from the chain and you can recheck it from your own browser.",
  },
  early: {
    q: "do early buys get holder rewards?",
    verdict: "the creator picks.",
    a: "a creator can leave coins bought in a coin's first slots out of holder rewards. on a coin with that rule, only coins a wallet bought itself after the window count, and coins moved between wallets do not count. it does not stop anyone buying.",
    helpLabel: "who works it out",
    help: "Our keeper works this out from the coin's trades and publishes the working. The program cannot check it. With the rule off, no wallet is left out for buying early.",
  },
} as const;

/** The how panel's note on who presses the buttons. True with the site's own buttons on or off: it speaks of the chain. */
export const HOW = {
  keeper: "Our keeper triggers each step on a timer. Any wallet can trigger the same steps, except working out the holder reward lists. The rules are automatic. The button pressing is not. If the keeper stops, the money stays in the vault under the same rules.",
} as const;

/** The plain sentences of a deck; its templates are called below, each on a sample. */
const plain = (deck: Record<string, unknown>): string[] => Object.values(deck).filter((v): v is string => typeof v === "string");

export const ALL: string[] = [
  ...plain(TAB),
  ...plain(HOLD_TAG),
  ...plain(LOCKED),
  ...plain(HOLD),
  HOLD.rule("14 days", "14 days"), HOLD.running("2027-01-31 14:05"), HOLD.window("2027-02-14 14:05"), HOLD.unsettled("2027-02-14 14:05"), HOLD.held("0.42", "SOL"),
  ...plain(STALL),
  STALL.on("30 days"), STALL.waiting("2027-01-31 14:05"),
  ...plain(EARLY_BOX),
  EARLY_BOX.stored("10 slots"),
  ...plain(HELD),
  HELD.open("2027-06-30 00:00"), HELD.claimed("2027-03-01 09:30", "2Dag…pnhW"), HELD.claimedNoDate("2Dag…pnhW"), HELD.expired("2027-06-30 00:00"), HELD.places(3),
  ...plain(DEV),
  DEV.graduated("2027-01-10", "2027-02-09"), DEV.unlocking("2027-07-09"), DEV.cliffWaiting("30 days"),
  ...plain(PROOF),
  PROOF.copy("7"),
  ...plain(ROW),
  ...plain(ROW_SUB),
  ROW_SUB.share(2),
  ...plain(SENT),
  SENT.by("2Dag…pnhW"),
  ...Object.values(QUESTIONS.who),
  ...Object.values(QUESTIONS.early),
  ...plain(HOW),
];
