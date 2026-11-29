// The launch panel's copy deck. At rest the panel shows a title, one sentence, one question and its buttons;
// everything else opens from a tap. Voice: lowercase, a bit dumb, jokes misspelled. Labels, hints, errors, figures
// and facts are exact and spelled right (they come from lib/launch.ts wherever that file already says them).
import { DEV_BUY } from "@/lib/copy/p0";

export const TITLE = "launch a coin";
export const LEDE_ON = (cluster: string) => `one smol question at a time. the coin is a normal pump.fun coin; the rules are the part you add. this is ${cluster}.`;
export const LEDE_OFF = "one smol question at a time. nothing gets signed today: launching is not switched on yet.";

export const STEP_IDS = ["name", "ticker", "split", "payout", "lock", "devbuy", "extras", "review"] as const;
export type StepId = (typeof STEP_IDS)[number];

/** Each step: the chip's label, the question, and what poomp scribbles about it (decoration, his handwriting). */
export const STEP: Record<StepId, { label: string; title: string; note: string }> = {
  name: { label: "name", title: "what is it called?", note: "name it. i named me poomp" },
  ticker: { label: "ticker", title: "and the ticker?", note: "short 1. like BRIK" },
  split: { label: "split", title: "where do the fees go?", note: "push the briks. alwayz 100" },
  payout: { label: "payout", title: "who gets the creator share?", note: "dis is ur pocket" },
  lock: { label: "lock", title: "lock the rules forever?", note: "lok = forever. even i cant undo" },
  devbuy: { label: "dev buy", title: "buy some yourself?", note: "u buy sum, it gets lokd" },
  extras: { label: "extras", title: "any extras?", note: "u can skip dis. is fine" },
  review: { label: "review", title: "read it before you sign", note: "pls read. i cant. am brick" },
};

/** The payout step when a team shares the creator payout: the wallet no longer "gets the creator share". */
export const PAYOUT_WITH_TEAM = { title: "which wallet is the payout wallet?", label: "Payout wallet" } as const;

export const HELP = {
  split: (unit: string) => `Every creator fee your coin earns goes to its vault in ${unit}, and the vault splits it this way. The fee itself is set by pump.fun.`,
  splitParts: "Buyback and burn buys the coin back and burns it. Holder rewards go to eligible holders, pro rata unless you weight them by time held in the extras. Creator payout goes to the creator.",
  splitWho: (minimum: boolean) => `Not eligible: wallets owned by programs (multisigs, liquidity positions, lending)${minimum ? ", and wallets holding fewer coins than the minimum balance set in the extras" : ""}.`,
  lockOn: "On: the split is written into the vault and can never be changed. Not by you, not by us, not by anyone who asks nicely.",
  lockOff: "Off: you can change the split later, and your coin page says so to every holder. With the lock off, the vault also makes smaller buybacks, most of all after graduation. Locking lifts this.",
  devBuy: (unit: string) => `The launch transaction buys the coin with your ${unit} and puts what it bought into a lock, so nobody has to take your word that you will not dump it.`,
  /** P0.3: the dev buy's upper bound. The sentence lives in lib/copy/p0.ts, where the copy test reads it. */
  devBuyCap: DEV_BUY.help,
  devBuyTo: "When the lock opens, the tokens go to the creator payout wallet. That is the wallet paying for them only if you left that field alone.",
  devBuyToPart: "That is the creator's part only. What your dev-lock milestones release never unlocks by date: it is released at milestones, to eligible holders.",
  supply: "Supply is 1,000,000,000 and decimals are 6. pump.fun fixes both for every coin, so there is no box for them here.",
} as const;

/**
 * pump.fun's first-block fee, in plain words. Facts only: who pays, who does not, whose rate it is. The rate itself
 * is never written here; the form prints the one it has just read (lib/block0.ts), or says it could not read it.
 */
export const FIRST_BLOCK = {
  /** The quiet line on the dev buy step, with its own "?": one for the switch on, one for off. */
  line: "Does not pay pump.fun's first-block fee.",
  lineOff: "A buy from your own wallet in the coin's first block pays pump.fun's first-block fee.",
  title: "pump.fun's first-block fee",
  who: "pump.fun's program charges an extra fee on anyone who buys or sells a coin in the block it is created in, except one account fixed at creation.",
  // P0: said plainly, because it is the part people get wrong. Only the vault's own locked dev buy is exempt.
  here: "Here that account is the coin's own vault, so only the vault's locked dev buy does not pay it. A buy from your own wallet in the slot the coin is created in pays it like any other trade, and so does a sell. After that slot nobody pays it.",
  rate: "pump.fun sets the rate.",
  /** Only printed on a build that is connected to a chain: otherwise nothing is read, and the page says that instead. */
  live: (cluster: string) => `This site reads it from pump.fun's program on ${cluster}.`,
  /** The review's row. */
  row: "First-block fee",
  whose: "pump.fun's",
  /** The row's note: "pump.fun's. dev buy exempt", or "pump.fun's. no buy at launch". A phone shows "exempt" and "no buy". */
  exemptWhat: "dev buy",
  exempt: "exempt",
  none: "no buy",
  noneWhen: "at launch",
  /** Takes the place of "pump.fun's" beside a rate from the test-only override. The "?" on the dev buy step says it in full. */
  test: "test reading",
} as const;

/** A made-up address the preview can fill in, so nobody has to dig out a wallet to try the flow. It decodes as a
 *  Solana address and belongs to nobody. Only offered while launching is off: a real launch never sees it. */
export const PRETEND_WALLET = "PretendWa11et111111111111111111111111111111";

/**
 * The extras step: six options, each a row that opens a small pop-up. Labels and facts are spelled right; the sentences
 * about what an option does come from lib/launch-extras.ts (SAY), where they are tested.
 */
export const EXTRAS = {
  pair: { label: "pair", title: "what is it priced in?", lede: "SOL unless you say otherwise." },
  grad: { label: "after graduation", title: "a second split", lede: "one split on the curve, another after." },
  loyalty: { label: "loyalty", title: "reward the patient", lede: "holder rewards, weighted by time held." },
  team: { label: "team", title: "split the creator share", lede: "up to 8 wallets." },
  burn: { label: "burn milestones", title: "burn later, at milestones", lede: "set fees aside, burn them later." },
  devms: { label: "dev-lock milestones", short: "dev-lock", title: "release dev tokens at milestones", lede: "locked dev tokens, released to eligible holders." },
} as const satisfies Record<string, { label: string; short?: string; title: string; lede: string }>;
export const EXTRAS_TEXT = {
  gradSwitch: "Use a different split after graduation",
  gradCurve: "while on the bonding curve",
  gradAfter: "after graduation to PumpSwap",
  gradOff: "One split, the same on the bonding curve and after graduation.",
  loyaltySwitch: "Weight holder rewards by time held",
  loyaltyOff: "Holder rewards are shared pro rata among eligible holders, from one snapshot per round.",
  teamSwitch: "Share the creator payout between wallets",
  teamOff: "The whole creator share goes to the creator payout wallet.",
  burnSwitch: "Set fees aside for burn milestones",
  burnOff: "Nothing is set aside. The whole buyback and burn share buys and burns as it comes in.",
  devSwitch: "Release locked dev tokens to eligible holders at milestones",
  devOff: "A locked dev buy unlocks to the creator payout wallet only.",
  /** On the dev buy step, when the dev buy is off and dev-lock milestones were switched on. */
  devNeedsBuy: "Your dev-lock milestones need a dev buy. They are off while this is off.",
  factsReading: "Reading pump.fun's starting figures.",
  factsFailed: "pump.fun's starting figures could not be read just now, so the lowest reading allowed is not checked here. It is checked again when the launch is priced.",
} as const;
