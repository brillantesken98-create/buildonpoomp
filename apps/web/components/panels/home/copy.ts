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

export type FeatureId = "split" | "burn" | "holders" | "lock" | "devbuy";

export type Feature = {
  id: FeatureId;
  /** Two or three words, spelled right: the badge's label and the pop-up's title. */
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
];
