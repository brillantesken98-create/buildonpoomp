// The launch panel's copy deck. At rest the panel shows a title, one sentence, one question and its buttons;
// everything else opens from a tap. Voice: lowercase, a bit dumb, jokes misspelled. Labels, hints, errors, figures
// and facts are exact and spelled right (they come from lib/launch.ts wherever that file already says them).

export const TITLE = "launch a coin";
export const LEDE_ON = (cluster: string) => `one smol question at a time. the coin is a normal pump.fun coin; the rules are the part you add. this is ${cluster}.`;
export const LEDE_OFF = "one smol question at a time. nothing gets signed today: launching is not switched on yet.";

export const STEP_IDS = ["name", "ticker", "split", "payout", "lock", "devbuy", "review"] as const;
export type StepId = (typeof STEP_IDS)[number];

/** Each step: the chip's label, the question, and what poomp scribbles about it (decoration, his handwriting). */
export const STEP: Record<StepId, { label: string; title: string; note: string }> = {
  name: { label: "name", title: "what is it called?", note: "name it. i named me poomp" },
  ticker: { label: "ticker", title: "and the ticker?", note: "short 1. like BRIK" },
  split: { label: "split", title: "where do the fees go?", note: "push the briks. alwayz 100" },
  payout: { label: "payout", title: "who gets the creator share?", note: "dis is ur pocket" },
  lock: { label: "lock", title: "lock the rules forever?", note: "lok = forever. even i cant undo" },
  devbuy: { label: "dev buy", title: "buy some yourself?", note: "u buy sum, it gets lokd" },
  review: { label: "review", title: "read it before you sign", note: "pls read. i cant. am brick" },
};

export const HELP = {
  split: "Every creator fee your coin earns goes to its vault in SOL, and the vault splits it this way. The fee itself is set by pump.fun.",
  splitParts: "Buyback and burn buys the coin back and burns it. Holder rewards go to holders, pro rata. Creator payout goes to the creator.",
  lockOn: "On: the split is written into the vault and can never be changed. Not by you, not by us, not by anyone who asks nicely.",
  lockOff: "Off: you can change the split later, and your coin page says so to every holder. With the lock off, the vault also makes smaller buybacks, most of all after graduation. Locking lifts this.",
  devBuy: "The launch transaction buys the coin with your SOL and puts what it bought into a lock, so nobody has to take your word that you will not dump it.",
  devBuyTo: "When the lock opens, the tokens go to the creator payout wallet. That is the wallet paying for them only if you left that field alone.",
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
  here: "Here that account is the coin's own vault, so a locked dev buy does not pay it. A buy from your own wallet in that block does. After that block nobody pays it.",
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
