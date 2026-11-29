// The trade tab's rules, with no chain library and no React: the switch, how an amount and a slippage limit are read,
// the states a trade moves through, every refusal in plain words, and the arithmetic of a receipt. Tested in
// test/trade.test.ts. The chain side (reads, builds, sends) is lib/chain/trade.ts, loaded only when the tab is used.
import type { TradeFailure } from "@bop/sdk";
import { CONFIG } from "./config";
import { FIRST_SLOT, PAUSED, tradeRefusal } from "./copy/p0";

/**
 * Trading signs only on a build that has a chain configured AND says so. Written out in full so Next.js writes the
 * value into the bundle. Without it the tab explains itself and holds no field and no button.
 */
export const TRADE_ENABLED = CONFIG.chain && process.env.NEXT_PUBLIC_TRADE_ENABLED === "true";

// The SDK's limits, as plain numbers so this file stays out of the chain bundle. test/trade.test.ts holds each one
// against the constant it copies (MIN_TRADE_SLIPPAGE_BPS and the rest in @bop/sdk).
export const SLIPPAGE = { minBps: 10, maxBps: 2500, highBps: 1000, curveBps: 300, poolBps: 100 } as const;
export const SLIPPAGE_PRESETS_BPS = [100, 300, 500] as const;
/** A built trade older than this is built again before it is signed. */
export const BUILT_MAX_AGE_MS = 45_000;
/** How often the market is read again while the tab is on screen. */
export const REREAD_MS = 10_000;
export const COIN_DECIMALS = 6; // fixed by pump.fun

export type Side = "buy" | "sell";
export type Venue = "curve" | "migrating" | "pool";

// ---- amounts -------------------------------------------------------------------------------------------------------
export type Parsed = { ok: true; units: bigint } | { ok: false; error: string };

/**
 * A typed amount as the token's smallest units, exactly (no floating point). The same rule as the launch form's
 * parseAmount: plain decimals only, no sign, no exponent, no commas.
 */
export function parseUnits(text: string, decimals: number, unit: string): Parsed {
  const t = text.trim();
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(t)) return { ok: false, error: "Type an amount, like 0.5." };
  const [whole = "", frac = ""] = t.split(".");
  if (frac.replace(/0+$/, "").length > decimals) return { ok: false, error: `${unit} has ${decimals} decimal places. Use fewer digits after the point.` };
  const units = BigInt(whole || "0") * BigInt(10) ** BigInt(decimals) + BigInt((frac.slice(0, decimals) || "").padEnd(decimals, "0") || "0");
  if (units <= BigInt(0)) return { ok: false, error: "Type an amount, like 0.5." };
  return { ok: true, units };
}

/** Smallest units as a plain decimal with every digit that matters and no grouping: what "use all" writes into the field. */
export function unitsToText(units: bigint, decimals: number): string {
  const neg = units < BigInt(0);
  const abs = (neg ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = abs.slice(0, abs.length - decimals);
  const frac = decimals > 0 ? abs.slice(-decimals).replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}
const group = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/** The same, with thousands grouped: an exact figure for reading (a balance, a receipt). */
export function unitsExact(units: bigint, decimals: number): string {
  const text = unitsToText(units, decimals);
  const neg = text.startsWith("-");
  const [whole, frac] = (neg ? text.slice(1) : text).split(".");
  return `${neg ? "-" : ""}${group(whole)}${frac ? `.${frac}` : ""}`;
}
/**
 * A figure cut short for a narrow row, always cut DOWN, never rounded up (an "at least" must stay true): two digits
 * after the point from 1,000 up, four from 1 up, and below 1 as far as its first four digits that are not zero.
 */
export function unitsShort(units: bigint, decimals: number): string {
  const text = unitsToText(units < BigInt(0) ? -units : units, decimals);
  const [whole, frac = ""] = text.split(".");
  const lead = frac.length - frac.replace(/^0+/, "").length;
  const keep = whole.length > 3 ? 2 : whole !== "0" ? 4 : Math.min(decimals, lead + 4);
  const cut = frac.slice(0, keep).replace(/0+$/, "");
  return `${units < BigInt(0) ? "-" : ""}${group(whole)}${cut ? `.${cut}` : ""}`;
}
/**
 * The same cut, but UP: for a most ("up to X less", a cost) a figure cut down would understate. Whatever the cut
 * drops adds one to the last digit kept.
 */
export function unitsShortUp(units: bigint, decimals: number): string {
  if (units <= BigInt(0)) return unitsShort(units, decimals);
  const [whole, frac = ""] = unitsToText(units, decimals).split(".");
  const lead = frac.length - frac.replace(/^0+/, "").length;
  const keep = whole.length > 3 ? 2 : whole !== "0" ? 4 : Math.min(decimals, lead + 4);
  const step = BigInt(10) ** BigInt(Math.max(0, decimals - keep));
  const up = units % step === BigInt(0) ? units : (units / step + BigInt(1)) * step;
  return unitsExact(up, decimals);
}
/** A change with its sign written out: "+1,234.5" or "-0.02". */
export const signed = (units: bigint, decimals: number) => `${units < BigInt(0) ? "-" : "+"}${unitsExact(units < BigInt(0) ? -units : units, decimals)}`;

// ---- slippage ------------------------------------------------------------------------------------------------------
export const defaultSlippageBps = (venue: Venue | null): number => (venue === "pool" ? SLIPPAGE.poolBps : SLIPPAGE.curveBps);
export const slippagePercent = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
/** Above 10% the visitor must tick the box before the limit is accepted, and only then is the SDK told so. */
export const needsAck = (bps: number) => bps > SLIPPAGE.highBps;
export type SlippageParsed = { ok: true; bps: number } | { ok: false; error: string };
/** A percent the visitor typed ("0.5", "12") as basis points. 0.1 to 25, at most two digits after the point. */
export function parseSlippage(text: string): SlippageParsed {
  const t = text.trim().replace(/%$/, "").trim();
  const range = `Type a percent from ${SLIPPAGE.minBps / 100} to ${SLIPPAGE.maxBps / 100}, like 2.5.`;
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(t)) return { ok: false, error: range };
  const [whole = "", frac = ""] = t.split(".");
  if (frac.replace(/0+$/, "").length > 2) return { ok: false, error: "Use at most two digits after the point." };
  if (whole.length > 4) return { ok: false, error: range };
  const bps = Number(whole || "0") * 100 + Number((frac.slice(0, 2) || "").padEnd(2, "0") || "0");
  if (bps < SLIPPAGE.minBps || bps > SLIPPAGE.maxBps) return { ok: false, error: range };
  return { ok: true, bps };
}
/** The least a trade may deliver at a slippage limit: the SDK's own formula (docs/V2_SPEC.md 9.1), kept here so the page can say it and the tests can hold the SDK to it. */
export const minOut = (out: bigint, bps: number): bigint => {
  const least = (out * BigInt(10_000 - bps)) / BigInt(10_000);
  return least > BigInt(0) ? least : BigInt(1);
};
export const ackSentence = (worstCase: string, unit: string) => `You accept receiving up to ${worstCase} ${unit} less than quoted. On a thin market a bot can take most of that.`;
export const SLIPPAGE_RULE = "The trade fails instead of filling if the price moves past this limit. A failed trade costs only the network fee.";

// ---- the states of one trade ---------------------------------------------------------------------------------------
/**
 * idle      nothing read yet
 * reading   the market is being read for the first time
 * quoted    a quote from the last read is on screen; nothing is built
 * checking  the trade is being built and simulated; the wallet is closed
 * ready     built and simulated; the next press opens the wallet
 * signing, sending, confirming   the wallet, then the network
 * done      confirmed, with a receipt read from the chain
 * failed    it certainly did not happen (refused, rejected, failed on chain, expired and gone)
 * unknown   it was sent and its fate is not known: no new trade until that is settled
 */
export type Status = "idle" | "reading" | "quoted" | "checking" | "ready" | "signing" | "sending" | "confirming" | "done" | "failed" | "unknown";
export type TradeEvent =
  | { type: "read" } | { type: "read-ok" } | { type: "read-failed" }
  | { type: "edit" } | { type: "check" } | { type: "built" } | { type: "refused" }
  | { type: "sign" } | { type: "stage"; stage: "sign" | "send" | "confirm" }
  | { type: "landed" } | { type: "failed" } | { type: "lost" } | { type: "gone" } | { type: "still-unknown" };

const IN_FLIGHT: readonly Status[] = ["signing", "sending", "confirming"];
/** True while the wallet or the network holds the trade: nothing may be edited or pressed. */
export const busy = (status: Status) => status === "checking" || IN_FLIGHT.includes(status);
/** A new trade may be checked from these states only. Never from `unknown`: that trade may still land. */
export const canCheck = (status: Status) => status === "quoted" || status === "failed" || status === "done";
export const canEdit = (status: Status) => !IN_FLIGHT.includes(status) && status !== "unknown";

export function step(status: Status, event: TradeEvent): Status {
  // A trade whose fate is not known is settled by the network and by nothing else.
  if (status === "unknown") return event.type === "landed" ? "done" : event.type === "failed" || event.type === "gone" ? "failed" : "unknown";
  switch (event.type) {
    case "read": return status === "idle" ? "reading" : status;
    case "read-ok": return status === "idle" || status === "reading" ? "quoted" : status;
    case "read-failed": return status === "reading" ? "idle" : status;
    // Any edit drops what was built: the next press checks again. While the trade is with the wallet or the network an edit does nothing.
    case "edit": return canEdit(status) && status !== "idle" && status !== "reading" ? "quoted" : status;
    case "check": return canCheck(status) || status === "ready" ? "checking" : status;
    case "built": return status === "checking" ? "ready" : status;
    case "refused": return status === "checking" ? "failed" : status;
    case "sign": return status === "ready" ? "signing" : status;
    case "stage": return IN_FLIGHT.includes(status) ? (event.stage === "sign" ? "signing" : event.stage === "send" ? "sending" : "confirming") : status;
    case "landed": return IN_FLIGHT.includes(status) ? "done" : status;
    case "failed": case "gone": return IN_FLIGHT.includes(status) ? "failed" : status;
    case "lost": return IN_FLIGHT.includes(status) ? "unknown" : status;
    case "still-unknown": return status;
  }
}

/** What identifies a built trade: if any part differs from what is on screen, it is not the trade that was checked. */
export const tradeKey = (side: Side, units: bigint, slippageBps: number, wallet: string) => `${side}:${units}:${slippageBps}:${wallet}`;
/** A built trade may be signed as it is only when it is the trade on screen and less than 45 seconds old. */
export const builtIsFresh = (built: { key: string; at: number }, key: string, now: number) => built.key === key && now - built.at < BUILT_MAX_AGE_MS && now >= built.at;

export const BUTTON: Record<Status, string> = {
  idle: "check this trade", reading: "reading the market", quoted: "check this trade", checking: "checking",
  ready: "sign in wallet", signing: "check your wallet", sending: "sending", confirming: "waiting for the network",
  done: "check this trade", failed: "check this trade", unknown: "check again",
};
export const STAGE_TEXT: Partial<Record<Status, string>> = {
  checking: "Building the trade and simulating it. Your wallet stays closed.",
  signing: "Check your wallet.",
  sending: "Sending the trade to the network.",
  confirming: "Sent. Waiting for the network to confirm it.",
};

// ---- when nothing can be signed ------------------------------------------------------------------------------------
export type Unavailable = "example" | "off" | "no-coin" | "unread" | "migrating" | "not-found" | "mismatch" | "paused";
export const UNAVAILABLE: Record<Unavailable, string> = {
  example: "Example coin: it does not exist on any chain, so there is nothing to trade.",
  off: "Trading is not switched on in this preview. Nothing here can be signed.",
  "no-coin": "No coin was created here, so there is nothing to trade.",
  unread: "The market could not be read just now. Nothing was built or signed.",
  migrating: "The bonding curve is complete and the PumpSwap pool is not open yet. No trade is possible until pump.fun's migration runs.",
  "not-found": "This coin could not be found on pump.fun on this network.",
  mismatch: "The chain and this site's records disagree about what this coin trades in, so no figure here could be trusted. Nothing was built or signed.",
  // P0: a live read of pump.fun's own programs on this cluster said they are not the ones this build was made for.
  paused: PAUSED,
};
export const CONNECT_TEXT = "Connect a wallet to trade. Until then this tab only reads the chain.";
export const MIGRATE_TEXT = "Anyone can send it. It costs the sender about 0.025 SOL of pump.fun's account rents.";
/** What the tab shows before any chain is asked: fixed by the build and by the coin, so the server and the browser agree. */
export function staticUnavailable(c: { isExample?: boolean; noCoin?: boolean }, enabled: boolean = TRADE_ENABLED): Unavailable | null {
  if (c.isExample) return "example";
  if (!enabled) return "off";
  if (c.noCoin) return "no-coin";
  return null;
}
/**
 * The same once the market was asked for. `venue` null on a coin this site launched means pump.fun has no such coin
 * here. `paused` is the live compatibility read of pump.fun's programs on this cluster (P0, `pumpPaused`): it is only
 * ever true when a read said so, and it outranks everything else, because then no figure on the tab can be trusted.
 */
export function liveUnavailable(read: { error: boolean; venue: Venue | null; mismatch?: boolean; paused?: boolean } | null): Unavailable | null {
  if (!read) return null;
  if (read.paused) return "paused";
  if (read.error) return "unread";
  if (read.venue === "migrating") return "migrating";
  if (read.venue === null) return "not-found";
  if (read.mismatch) return "mismatch";
  return null;
}
/**
 * True when what the chain says the coin trades in is not what this site's record of the coin says. Every amount on
 * the tab is parsed and printed with the record's decimals and unit, so a difference would make the amount signed a
 * different one from the amount shown. `chain` is the SDK's read; `record` is the keeper's row.
 */
export const pairMismatch = (chain: { quoteDecimals: number | null; quoteIsSol: boolean }, record: { decimals: number; isSol: boolean }): boolean =>
  chain.quoteDecimals !== record.decimals || chain.quoteIsSol !== record.isSol;
export const venueLine = (venue: Venue, progressBps: number | null) =>
  venue === "pool" ? "On PumpSwap" : progressBps === null ? "On the bonding curve" : `On the bonding curve, ${(progressBps / 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}% of the curve sold`;
export const customPairNote = (quoteMint: string) => `This coin trades in another pump.fun coin (${quoteMint}). This site can only trade it with that coin; paying in SOL is not built.`;

// ---- refusals ------------------------------------------------------------------------------------------------------
const NOTHING = "Nothing was signed.";
/** Why the wallet cannot make this trade, or null. `have` and `need` are in the smallest units of what the trade spends. */
export function balanceProblem(p: { side: Side; have: bigint; need: bigint; decimals: number; name: string; quoteIsSol: boolean }): string | null {
  if (p.have >= p.need) return null;
  const amounts = `This wallet holds ${unitsExact(p.have, p.decimals)} ${p.name}. The ${p.side === "buy" ? "buy" : "sale"} needs ${unitsExact(p.need, p.decimals)}.`;
  return `${amounts}${p.side === "buy" && !p.quoteIsSol ? ` This coin trades in ${p.name}, not SOL.` : ""} ${NOTHING}`;
}
/**
 * A reason the SDK gave (a quote that threw, a build that was refused, a simulation that failed), in the tab's words.
 * Every one ends by saying what did not happen. The SDK's own plain sentences are kept; its technical tail (the
 * simulation's error and logs, in brackets) is returned apart, for the page to keep out of the sentence.
 */
export function explainRefusal(raw: string): { reason: string; detail?: string } {
  const at = raw.indexOf(" (simulation:");
  const text = at >= 0 ? raw.slice(0, at) : raw;
  const detail = at >= 0 ? raw.slice(at + 2, -1).slice(0, 400) : undefined;
  const say = (reason: string) => ({ reason, ...(detail ? { detail } : {}) });
  if (/too small/i.test(text) || /must be more than 0/.test(text)) return say(`That amount is too small to trade. ${NOTHING}`);
  if (/paused buying/.test(text)) return say(`pump.fun has paused buying on PumpSwap. Selling still works. ${NOTHING}`);
  if (/paused selling/.test(text)) return say(`pump.fun has paused selling on PumpSwap. ${NOTHING}`);
  if (/moved past your slippage setting/.test(text)) return say("The price moved past your slippage setting. Nothing was traded.");
  if (/bonding curve has just completed/.test(text)) return say(`The bonding curve has just completed. Trading continues on PumpSwap once pump.fun's migration has run. ${NOTHING}`);
  if (/migration/.test(text)) return say(`${UNAVAILABLE.migrating} ${NOTHING}`);
  if (/does not hold enough/.test(text)) return say(`The wallet does not hold enough to make this trade and pay its fees. ${NOTHING}`);
  if (/the wallet holds \d+ (of it|base units)/.test(text)) return say(`The wallet does not hold enough to make this trade. ${NOTHING}`);
  if (/needs acknowledgeHighSlippage/.test(text)) return say(`A slippage limit above ${SLIPPAGE.highBps / 100}% has to be accepted in the slippage pop-up first. ${NOTHING}`);
  if (/slippage must be/.test(text)) return say(`The slippage limit must be ${SLIPPAGE.minBps / 100}% to ${SLIPPAGE.maxBps / 100}%. ${NOTHING}`);
  if (/does not exist on pump\.fun/.test(text)) return say(`${UNAVAILABLE["not-found"]} ${NOTHING}`);
  if (/market could not be read|could not be read/.test(text)) return say(UNAVAILABLE.unread);
  if (/over the \d+-byte limit/.test(text)) return say(`This trade does not fit in one transaction. ${NOTHING}`);
  if (/would fail right now/.test(text)) return say(`The trade would fail right now. ${NOTHING}`);
  return say(`The trade could not be built. ${NOTHING}`);
}
/**
 * The one sentence for a failure the SDK read out of pump.fun's own logs (P0.6). `tradeFailureOf` says which class a
 * failure belongs to, keyed on the program that actually refused, and this prints the site's own sentence for it
 * (lib/copy/p0.ts). No log text ever reaches the page: only these fixed sentences do.
 */
export const explainTradeFailure = (failure: TradeFailure): string => tradeRefusal(failure);

export const LANDED_FAILED = "The trade reached the chain and failed there. Only the network fee was spent.";
export const NEVER_LANDED = "The trade was not put in a block in time. It can no longer land, and nothing left your wallet.";
export const FATE_UNKNOWN = "We do not know yet if this trade went through.";
export const MOVED = "The market moved while this trade waited. These are the new figures. Nothing was signed. Press again to sign.";

// ---- the quote box and the receipt ---------------------------------------------------------------------------------
export type QuoteFigures = {
  side: Side; slippageBps: number;
  /** Quote units paid (buy) or coin base units sold (sell). */
  pay: bigint;
  /** Coin base units (buy) or quote units (sell) at the reserves that were read, and the least the trade may deliver. */
  receive: bigint; least: bigint;
  feeProtocol: bigint; feeCreator: bigint; feeLp: bigint;
  /**
   * The part of `feeProtocol` that is pump.fun's first-slot fee (P0.4): 0 unless this trade is in the slot the coin
   * was created in and the live rate is above 0. It is already inside what is paid and received, not added to it.
   */
  feeBlock0: bigint;
  protocolBps: bigint; creatorBps: bigint; lpBps: bigint;
  priceImpactBps: number; worstCase: bigint; crossesGraduation: boolean;
};
export const feeTotal = (q: Pick<QuoteFigures, "feeProtocol" | "feeCreator" | "feeLp">) => q.feeProtocol + q.feeCreator + q.feeLp;
const rate = (bps: bigint) => `${(Number(bps) / 100).toLocaleString("en-US", { maximumFractionDigits: 3 })}%`;
/**
 * The itemised list behind the "?" beside the fee line. Fee amounts are estimates from the rates; say so. pump.fun's
 * first-slot fee, when this trade is in scope for it, sits straight under pump.fun's own fee, which it is part of.
 */
export function feeLines(q: QuoteFigures, unit: string, decimals: number, venue: "curve" | "pool", redirected = false): string[] {
  const about = (v: bigint) => `about ${unitsShort(v, decimals)} ${unit}`;
  return [
    `pump.fun's fee: ${about(q.feeProtocol)} (${rate(q.protocolBps)})`,
    ...firstSlotLines(q, unit, decimals),
    // "It goes to this coin's vault" is printed only while it is true (docs/V2_SPEC.md 4.5, 9.4).
    `Creator fee: ${about(q.feeCreator)} (${rate(q.creatorBps)}). ${redirected ? "pump.fun has redirected it: it no longer goes to this coin's vault." : "It goes to this coin's vault."}`,
    ...(venue === "pool" ? [`Liquidity fee: ${about(q.feeLp)} (${rate(q.lpBps)})`] : []),
    `Slippage limit: ${slippagePercent(q.slippageBps)}. The trade fails instead of filling below the At least amount.`,
    `How far this trade moves the price: ${(q.priceImpactBps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`,
    "Fee amounts are estimates from the rates in force. The amounts you pay and receive come from pump.fun's own math.",
  ];
}
export const feeSummary = (q: QuoteFigures, unit: string, decimals: number) =>
  `Fees: about ${unitsShort(feeTotal(q), decimals)} ${unit}, ${q.side === "buy" ? "inside what you pay" : "already taken off what you receive"}. This site adds no fee.`;
/**
 * pump.fun's first-slot fee as a figure, or null when this trade is not in scope for it (P0.4). It is the part of
 * pump.fun's protocol fee that pump.fun charges on anyone who trades a coin in the slot it was created in; the vault's
 * locked dev buy is the one exception. Since version 3 of the SDK the rate is inside every quote, so this is the
 * amount pump.fun's own math charged, not an estimate added on top.
 */
export const firstSlotFee = (q: Pick<QuoteFigures, "feeBlock0">): bigint | null => (q.feeBlock0 > BigInt(0) ? q.feeBlock0 : null);
/** The first-slot fee's lines in the fee pop-up, under pump.fun's own fee. Empty when the trade is not in scope. */
export function firstSlotLines(q: Pick<QuoteFigures, "feeBlock0">, unit: string, decimals: number): string[] {
  const amount = firstSlotFee(q);
  if (amount === null) return [];
  return [FIRST_SLOT.of(`${unitsShortUp(amount, decimals)} ${unit}`), FIRST_SLOT.note, FIRST_SLOT.inside];
}
export const CROSSES = "This purchase finishes the bonding curve. Part of it is filled at the price of the pool that opens next.";
export const accountsLine = (creates: number) => (creates > 0 ? `Creates ${creates} token ${creates === 1 ? "account" : "accounts"} for this wallet, about 0.002 SOL each, paid once.` : null);

export type Holdings = { sol: bigint; coin: bigint; quote: bigint };
/**
 * What the simulation of the built transaction did to the wallet (signed changes), as one sentence. On a SOL coin the
 * SOL figure is the trade and its costs together; on a token pair SOL is only the network fee and any account rent.
 */
export function simulatedLine(sim: Holdings, symbol: string, unit: string, decimals: number, quoteIsSol: boolean): string {
  const coin = `${signed(sim.coin, COIN_DECIMALS)} ${symbol}`;
  return quoteIsSol
    ? `Simulated just now: ${coin} and ${signed(sim.sol, 9)} SOL for this wallet, network fee and any account rent included.`
    : `Simulated just now: ${coin}, ${signed(sim.quote, decimals)} ${unit} and ${signed(sim.sol, 9)} SOL (network fee and any account rent) for this wallet.`;
}
export type Receipt = { coin: bigint; quote: bigint; coinChange: bigint; quoteChange: bigint };
/** What the wallet holds after the trade and how each changed, from two reads of the chain. Never from the quote. */
export const receiptOf = (before: Holdings, after: Holdings): Receipt => ({ coin: after.coin, quote: after.quote, coinChange: after.coin - before.coin, quoteChange: after.quote - before.quote });
export const receiptLines = (r: Receipt, symbol: string, unit: string, decimals: number): [string, string] => [
  `This wallet now holds ${unitsExact(r.coin, COIN_DECIMALS)} ${symbol} and ${unitsExact(r.quote, decimals)} ${unit}.`,
  `Change: ${signed(r.coinChange, COIN_DECIMALS)} ${symbol}, ${signed(r.quoteChange, decimals)} ${unit}.`,
];
