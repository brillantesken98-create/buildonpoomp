// The home panel's copy deck. Everything a visitor reads on home at rest is in this file, so it can be counted
// (the card's budget is about 350 visible words for the whole page) and checked for facts in one place.
// Voice: poomp's jokes are lowercase and misspelled on purpose; labels, figures and facts are spelled right.

/** The page's one h1, in the owner's words: what you do here, and on whose terms. */
export const TITLE = "launch on pump.fun, but on your own terms";

/** The one action. It switches to the launch panel. */
export const ACTION = "launch a coin";

/** The phone toggle between the two sub-views of home. */
export const VIEWS = { pitch: "wat is this", coins: "the coins" } as const;

/** Poomp's handwritten line above the badges. */
export const POKE = "poke these";

/** What poomp says when he is poked, in turn. Jokes only: no facts live here. */
export const OUCH = ["ow. am brick, not pawn", "hehe. ur turn now", "ur coin, ur rules. i red them", "stop. am bilding", "poke the badges. not me"] as const;

export type FeatureId = "split" | "burn" | "holders" | "lock" | "devbuy" | "early" | "hold" | "burnms" | "devms" | "poke" | "links" | "fineprint";

export type Feature = {
  id: FeatureId;
  /** Two or three words, spelled right: the coin's label and the pop-up's title. */
  name: string;
  /** One plain sentence (two for the dev buy). Facts: correctly spelled, nothing invented. */
  plain: string;
  /** One line from poomp. */
  goofy: string;
  /** The small print under the demo, when the demo uses made-up example numbers. */
  demoNote?: string;
};

export const FEATURES: readonly Feature[] = [
  {
    id: "split",
    name: "split the fees",
    plain: "You choose how the vault splits your coin's creator fees between buyback and burn, holder rewards and your own payout, and the three always add up to 100%.",
    goofy: "ur fees. ur split. always 100%. i counted.",
    demoNote: "Example splits.",
  },
  {
    id: "burn",
    name: "buyback and burn",
    plain: "The vault uses its buyback share of the fees to buy your coin back and burn it, so the supply only goes down.",
    goofy: "suply go down. on purpose. ur call.",
  },
  {
    id: "holders",
    name: "pay holders",
    plain: "The vault pays holder rewards to eligible holders: pro rata to the coins they hold, or weighted by time held if the creator chose that.",
    goofy: "u set the rule. the wheel? i ate it.",
    demoNote: "Example holders.",
  },
  {
    id: "lock",
    name: "lock the rules",
    plain: "One switch at launch writes your split into the vault, and after that it can never be changed, not by you and not by us.",
    goofy: "u rote the rule. for keeps. not even i can tuch it.",
  },
  {
    id: "devbuy",
    name: "locked dev buy",
    plain: "Optional: buy some of your own coin at launch, and it sits in the vault until a cliff, then unlocks evenly where everyone can watch. The buyer is the coin's own vault, so this buy does not pay pump.fun's first-block fee.",
    goofy: "ur bag, out in the open. then wait. am brick, i can wait.",
    demoNote: "Example: a 30 day cliff, 180 days in all.",
  },
  {
    id: "early",
    // Not "early buys" alone, which could read as an invitation. The owner's "skip early buys" takes three lines on the
    // narrowest coins (390x844, 393x852, 1024x768), where "buyback and burn" takes two.
    name: "the early rule",
    plain: "Optional: coins bought in a coin's first slots never count for holder rewards; those buys still go through, and our keeper leaves them out of each round.",
    goofy: "first in line gets no snack. u said so.",
    demoNote: "Example buys.",
  },
  {
    id: "hold",
    name: "hold my fees",
    plain: "Optional: your fee share waits 3 to 90 days, then you have 14 days to collect it, or it goes to buy and burn and the rules lock.",
    goofy: "ur fees sit wit me first. u pick how long.",
    demoNote: "Example: a 7 day hold.",
  },
  {
    id: "burnms",
    name: "burn later",
    plain: "Optional: some or all of the buyback share is set aside, released to buy and burn as the vault confirms your milestones; your deadline releases the rest.",
    goofy: "savin the fire for later. later has a dedline.",
    demoNote: "Example: two milestones, half each.",
  },
  {
    id: "devms",
    name: "shared dev buy",
    plain: "Optional: some or all of your locked dev buy is released to eligible holders as the vault confirms milestones after graduation, or stays locked for ever.",
    goofy: "each flag shares a bit of ur bag. none befor graduashun.",
    demoNote: "Example: two milestones, a quarter each.",
  },
  {
    id: "poke",
    name: "poke the vault",
    plain: "Collecting fees, buying back, burning and paying out are steps any wallet can send, not only our keeper, and the money goes only where the rules say.",
    goofy: "keeper pokes. u can too. vault dont mind.",
  },
  {
    id: "links",
    name: "copy the rules",
    plain: "Start a launch from any coin's rules (never its name or picture), or share yours as a link that fills the form but can never set a wallet.",
    goofy: "same recipe, ur own cake. i only licked the spoon.",
    demoNote: "Example rules.",
  },
  {
    id: "fineprint",
    name: "the fine print",
    plain: "Every coin's fine print tab says what its vault enforces, what the creator can still change, what each key can do and where you trust us.",
    goofy: "same tiny leters for evrybody. i red it twice.",
  },
];

/**
 * The words the pop-ups' small demos print. A demo is a picture of the sentence beside it (hidden from screen readers):
 * these are its labels and example figures, true to what the vault and the launch form do.
 */
export const DEMO = {
  split: { burn: "burn", holders: "holders", you: "you" },
  burn: { supply: "supply:", left: (of: number) => `of ${of} bricks left` },
  holders: { holds: (pct: number) => `holds ${pct}%` },
  lock: { shut: "locked forever", open: "can still change" },
  devbuy: { day: "day", unlocked: (n: number, of: number) => `${n} of ${of} unlocked` },
  hold: {
    day: (day: number, of: number) => `held: day ${day} of ${of}`,
    end: "14 days to collect it, or it goes to buy and burn",
  },
  early: {
    window: "early window",
    counts: (counted: number, of: number) => `counted for holder rewards: ${counted} of ${of} buys`,
  },
  burnms: {
    aside: "set aside",
    buyback: "buyback",
    steps: ["milestone 1", "milestone 2", "deadline"],
    sent: (sent: number, of: number) => `released to buy and burn: ${sent} of ${of}`,
  },
  devms: {
    steps: ["graduation", "milestone 1", "milestone 2"],
    yours: "yours",
    released: (released: number, of: number) => `released to eligible holders: ${released} of ${of}`,
  },
  poke: { steps: ["collect", "buy back and burn", "pay out"], anyone: "any wallet can send these" },
  fineprint: { rows: ["enforced by the vault", "what the creator can still change", "what each key can do", "where you trust us"] },
  links: { from: "a coin's rules", to: "your launch", blanks: ["name", "picture", "wallet"], typed: "you fill these in" },
} as const;
