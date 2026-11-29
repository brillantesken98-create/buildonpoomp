// Copy for pump.fun compatibility (P0): why a trade would fail, pump.fun's first-slot fee, the creator fees pump.fun
// is still holding, the dev buy cap, what shows while pump.fun has just changed something, and the one case that
// stops this site signing anything.
// One file per package under lib/copy/. Each exports its strings and `ALL`, the list of every sentence the file can
// print (every template called on sample values). test/copy-rules.test.ts walks every file here and holds each line
// to the house rules: no dashes, no banned words, no price talk, no advice.
// Voice: labels, facts and refusals are exact and spelled right. Only poomp's note is his handwriting, and it is
// decoration: lowercase, in the `hand` class, aria-hidden.
import type { TradeFailure } from "@bop/sdk";

/**
 * One sentence per class of trade failure the SDK reads out of pump.fun's own logs (`tradeFailureOf`). The site keeps
 * its own table rather than printing the SDK's: the wording is this site's to answer for, and the page never echoes a
 * program's log text. `test/trade.test.ts` holds this table to the SDK's list of classes, one sentence each (U10).
 */
export const TRADE_SENTENCE: Readonly<Record<TradeFailure, string>> = {
  slippage: "The price moved past your slippage setting. Nothing was traded.",
  "curve-complete": "The bonding curve has just completed. Trading continues on PumpSwap once pump.fun's migration has run.",
  "wallet-short": "The wallet does not hold enough SOL to pay for this trade, its fees and the account rent. Nothing was traded.",
  "amount-too-big": "That is more than the bonding curve has left. Try a smaller amount.",
  "paused-buy": "pump.fun has paused buying on PumpSwap. Selling still works.",
  "paused-sell": "pump.fun has paused selling on PumpSwap.",
  "coin-type": "pump.fun does not allow this kind of coin on this route. Nothing was traded.",
  "first-slot-route": "This route is closed during the coin's first slot. Try again in a moment.",
  unknown: "The trade would fail right now. Nothing was sent.",
};

/** Said after a refusal that never left the browser, when the sentence above does not already say what did not happen. */
export const NOTHING_SIGNED = "Nothing was signed.";
const SAYS_SO = /Nothing was (traded|sent|signed)\.$/;
/** The sentence for one failure class, always ending by saying what did not happen. */
export const tradeRefusal = (failure: TradeFailure): string => {
  const said = TRADE_SENTENCE[failure];
  return SAYS_SO.test(said) ? said : `${said} ${NOTHING_SIGNED}`;
};

/** pump.fun's first-slot fee, on the trade tab: it is already inside the quote, and it is pump.fun's, not this site's. */
export const FIRST_SLOT = {
  /** The quote's own row, and the fee list under pump.fun's fee. */
  row: "First slot fee (pump.fun)",
  helpLabel: "pump.fun's first slot fee",
  /** `amount` is printed by the caller in the pair's own unit. */
  of: (amount: string) => `First slot fee (pump.fun): about ${amount}, part of pump.fun's fee above.`,
  note: "pump.fun adds this fee to trades in the slot a coin is created. It goes to pump.fun, not to this coin's vault. The vault's locked dev buy does not pay it.",
  /** Why it is in the quote and not added to it: the rate is read live and the amounts above already carry it. */
  inside: "The amounts above already include it. This coin was created in this slot; after it nobody pays the fee.",
} as const;

/** The vault tab's row for creator fees pump.fun is holding and the vault has not collected yet. */
export const WAITING = {
  row: "Waiting at pump.fun",
  helpLabel: "the fees waiting at pump.fun",
  help: "Creator fees pump.fun is holding for this coin. Anyone can run the next collect, and then the vault splits them by the coin's rules.",
  /** Under the figure. */
  sub: "creator fees pump.fun has not paid out to the vault yet",
} as const;

/** The dev buy's upper bound: a buy large enough to finish the bonding curve inside the launch is refused on chain. */
export const DEV_BUY = {
  /** The error under the field. `max` is the cap printed in the pair's unit. */
  tooBig: (max: string, unit: string) => `A dev buy this large would finish the bonding curve in the launch itself. The most this form can send is ${max} ${unit}.`,
  /** The dev buy step's "?", under the rest of HELP.devBuy. */
  help: "A dev buy cannot be large enough to finish the bonding curve in the launch transaction: pump.fun would migrate the coin inside the launch, and the vault program refuses that. The form holds the amount under that point.",
} as const;

/** pump.fun has changed something since this build was checked against it. A note and a chip, never a stop. */
export const UPSTREAM = {
  /** The third chip in the always-visible status line, beside "devnet preview" and "not affiliated with pump.fun". */
  chip: "pump.fun update: recheck running",
  /** Above the trade and launch buttons while pump.fun's program has changed. Both stay pressable. */
  program: "pump.fun changed its program recently. We are rechecking every step. If something fails, nothing is sent.",
  /** The same for a settings change (a rate, a flag, the fee config) with no new program. */
  settings: "pump.fun changed a setting recently. We are rechecking every step. If something fails, nothing is sent.",
  /** poomp's scribble next to that note. Decoration: lowercase, in the `hand` class, aria-hidden. */
  note: "pump moved the furniture. im checking where the couch went.",
} as const;

/**
 * The note to put above a button while pump.fun has just changed something, or null. A program change is named as
 * one; a settings change says so instead. Structural, so the launch form and the trade tab can both ask.
 */
export const upstreamNote = (flags: { changed: boolean; configChanged: boolean } | null): string | null =>
  !flags ? null : flags.changed ? UPSTREAM.program : flags.configChanged ? UPSTREAM.settings : null;

/**
 * The one case that stops this site building anything: pump.fun's programs on this network are not the ones this
 * build was made for. Read live from the site's own RPC, never from a flag in our database.
 */
export const PAUSED = "Paused. pump.fun's program on this network does not match what this site was built for, so nothing is sent until it does.";

/** The public cranks of F1 are behind their own flag, off in this build. The buttons are not shown while it is off. */
export const CRANK_OFF = "The buttons for these steps are not switched on in this build. Any wallet can still send them with the bop-crank tool.";

/** Answers in the questions panel this build makes exact. Lowercase: that panel's own voice. */
export const QUESTIONS = {
  /** pump.fun counts a name and a ticker in UTF-8 bytes, not characters. */
  bytes: "names fit in 32 bytes and tickers in 13. an emoji takes more than one.",
} as const;

export const ALL: string[] = [
  ...Object.values(TRADE_SENTENCE),
  NOTHING_SIGNED,
  ...(Object.keys(TRADE_SENTENCE) as TradeFailure[]).map(tradeRefusal),
  FIRST_SLOT.row, FIRST_SLOT.helpLabel, FIRST_SLOT.of("0.0004 SOL"), FIRST_SLOT.note, FIRST_SLOT.inside,
  ...Object.values(WAITING),
  DEV_BUY.tooBig("84.1", "SOL"), DEV_BUY.help,
  ...Object.values(UPSTREAM),
  upstreamNote({ changed: true, configChanged: false }) ?? "", upstreamNote({ changed: false, configChanged: true }) ?? "",
  PAUSED,
  CRANK_OFF,
  ...Object.values(QUESTIONS),
];
