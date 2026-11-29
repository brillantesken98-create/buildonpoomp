// P0.6: what a failed trade or crank really means. The same custom error
// number means something different on each pump.fun program (6002 is
// TooMuchSolRequired on the bonding curve and ZeroQuoteAmount on PumpSwap), so
// the failing PROGRAM is read out of the logs first and the number is then
// looked up in that program's own table (src/generated/pump-layout.ts, built
// from the vendored official IDLs). Nothing here matches bare digits.
//
// Only a failure frame of one of the three pump.fun programs, or of the vault
// program the caller names, is accepted: a hostile program in the same
// transaction cannot make a sentence appear, and no log text is ever shown to
// a visitor. The sentences are fixed and live here.
import type { PublicKey } from "@solana/web3.js";
import { PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID } from "./constants.js";
import { PUMP_AMM_ERRORS, PUMP_ERRORS, PUMP_FEES_ERRORS } from "./generated/pump-layout.js";
import { BOP_VAULT_IDL_JSON } from "./generated/idl.js";

/** Which program failed. "other" is any program outside these four, and the case where the logs only carry a number. */
export type PumpProgramName = "pump" | "pumpswap" | "pumpfees" | "vault" | "other";

export interface PumpError {
  program: PumpProgramName;
  /** The custom error number, or null when the failure was not a custom error. */
  code: number | null;
  /** The name the program's IDL gives that number, when it has one. */
  name: string | null;
}

/** The vault program's own error numbers and names, from its IDL. */
export const VAULT_ERRORS: Readonly<Record<number, string>> = Object.freeze(
  Object.fromEntries(((BOP_VAULT_IDL_JSON as { errors?: { code: number; name: string }[] }).errors ?? []).map((e) => [e.code, e.name])),
);

const TABLES: Record<Exclude<PumpProgramName, "other">, Readonly<Record<number, string>>> = {
  pump: PUMP_ERRORS,
  pumpswap: PUMP_AMM_ERRORS,
  pumpfees: PUMP_FEES_ERRORS,
  vault: VAULT_ERRORS,
};

/** The name a program's table gives a code, or null. */
export function pumpErrorName(program: PumpProgramName, code: number | null): string | null {
  if (program === "other" || code === null) return null;
  return TABLES[program][code] ?? null;
}

const text = (logsOrMessage: string | string[]): string => (Array.isArray(logsOrMessage) ? logsOrMessage.join("\n") : logsOrMessage);

const programOf = (id: string, vaultProgramId?: PublicKey): PumpProgramName | null => {
  if (id === PUMP_PROGRAM_ID.toBase58()) return "pump";
  if (id === PUMP_AMM_PROGRAM_ID.toBase58()) return "pumpswap";
  if (id === PUMP_FEE_PROGRAM_ID.toBase58()) return "pumpfees";
  if (vaultProgramId && id === vaultProgramId.toBase58()) return "vault";
  return null;
};

// "Program <id> failed: custom program error: 0x1a6" (the only line that names
// both the program and the number).
const FAILED_LINE = /Program ([1-9A-HJ-NP-Za-km-z]{32,44}) failed: custom program error: 0x([0-9a-fA-F]+)/g;
// RPC's error object: {"InstructionError":[2,{"Custom":6002}]}. It carries no program.
const INSTRUCTION_ERROR = /"InstructionError"\s*:\s*\[\s*\d+\s*,\s*\{\s*"Custom"\s*:\s*(\d+)/;

/**
 * The program and custom error number a failure came from, read from
 * simulation logs, a transaction's error object, or both.
 *
 * Pass `vaultProgramId` to recognise the vault program's own failures.
 *
 * The FIRST failure frame of a program we know wins. A failing CPI is reported
 * from the inside out: the program that really refused logs first, and every
 * caller above it repeats the same number afterwards, so the innermost frame is
 * the one that names the real reason (the vault's `collect` failing inside
 * PumpSwap, say). When nothing names a program, a number from
 * `InstructionError` is still returned with program "other", and
 * `classifyTradeError` reads it as the traded venue's program.
 */
export function decodePumpError(logsOrMessage: string | string[], opts: { vaultProgramId?: PublicKey } = {}): PumpError {
  const t = text(logsOrMessage);
  let first: PumpError | null = null;
  for (const m of t.matchAll(FAILED_LINE)) {
    const program = programOf(m[1]!, opts.vaultProgramId);
    if (!program) continue;
    const code = Number.parseInt(m[2]!, 16);
    first = { program, code, name: pumpErrorName(program, code) };
    break;
  }
  if (first) return first;
  const json = INSTRUCTION_ERROR.exec(t);
  if (json) return { program: "other", code: Number(json[1]), name: null };
  return { program: "other", code: null, name: null };
}

/** The classes of trade failure the pop-up has a sentence for. */
export type TradeFailure =
  | "slippage"
  | "curve-complete"
  | "wallet-short"
  | "paused-buy"
  | "paused-sell"
  | "coin-type"
  | "first-slot-route"
  | "amount-too-big"
  | "unknown";

// One row per class, by program and error NAME (the names come from the
// vendored IDLs, so a renumbering upstream cannot move a sentence to the wrong
// error). P0.6 table of design-p0-compat.md.
const BY_NAME: Record<Exclude<PumpProgramName, "other">, Partial<Record<string, TradeFailure>>> = {
  pump: {
    TooMuchSolRequired: "slippage",
    TooLittleSolReceived: "slippage",
    BuySlippageBelowMinTokensOut: "slippage",
    BondingCurveComplete: "curve-complete",
    BondingCurveAlreadyMigrated: "curve-complete",
    BuyNotEnoughSolToCoverRent: "wallet-short",
    BuyNotEnoughSolToCoverFees: "wallet-short",
    NotEnoughTokensToBuy: "amount-too-big",
    CashbackCoinNotSupported: "coin-type",
    MultiHopBlock0TaxLegRequired: "first-slot-route",
  },
  pumpswap: {
    ExceededSlippage: "slippage",
    BuySlippageBelowMinBaseAmountOut: "slippage",
    DisabledBuy: "paused-buy",
    DisabledSell: "paused-sell",
    CashbackCoinNotSupported: "coin-type",
  },
  pumpfees: {},
  vault: {},
};

/**
 * Which class a decoded failure belongs to. A failure with a number but no
 * program (the RPC error object on its own) is read as the venue's program:
 * the bonding curve for "curve", PumpSwap for "pool".
 */
export function classifyTradeError(e: PumpError, venue: "curve" | "pool" = "curve"): TradeFailure {
  const program = e.program === "other" && e.code !== null ? (venue === "pool" ? "pumpswap" : "pump") : e.program;
  if (program === "other" || e.code === null) return "unknown";
  const name = e.name ?? pumpErrorName(program, e.code);
  return (name && BY_NAME[program][name]) || "unknown";
}

/** The one sentence shown for each class. No price, no time, no promise. */
export const TRADE_FAILURE_SENTENCES: Readonly<Record<TradeFailure, string>> = Object.freeze({
  slippage: "The price moved past your slippage setting. Nothing was traded.",
  "curve-complete": "The bonding curve has just completed. Trading continues on PumpSwap once pump.fun's migration has run.",
  "wallet-short": "The wallet does not hold enough SOL to pay for this trade, its fees and the account rent. Nothing was traded.",
  "amount-too-big": "That is more than the bonding curve has left. Try a smaller amount.",
  "paused-buy": "pump.fun has paused buying on PumpSwap. Selling still works.",
  "paused-sell": "pump.fun has paused selling on PumpSwap.",
  "coin-type": "pump.fun does not allow this kind of coin on this route. Nothing was traded.",
  "first-slot-route": "This route is closed during the coin's first slot. Try again in a moment.",
  unknown: "The trade would fail right now. Nothing was sent.",
});

// A wallet that cannot pay fails inside the system or token program, which
// have no IDL here; these two phrases are the ones those programs log.
const SHORT_BALANCE = /insufficient lamports|insufficient funds/i;

/**
 * The class of a failed trade from its logs: the failing pump.fun program's
 * own error, or a short balance reported by the system or token program.
 * `venue` only matters when the logs carry a number without a program.
 */
export function tradeFailureOf(logsOrMessage: string | string[], venue: "curve" | "pool" = "curve"): TradeFailure {
  const failure = classifyTradeError(decodePumpError(logsOrMessage), venue);
  if (failure !== "unknown") return failure;
  return SHORT_BALANCE.test(text(logsOrMessage)) ? "wallet-short" : "unknown";
}

/** One plain sentence for a failed or simulated trade. The site may map `tradeFailureOf` to its own copy instead. */
export function explainTradeError(logsOrMessage: string | string[], venue: "curve" | "pool" = "curve"): string {
  return TRADE_FAILURE_SENTENCES[tradeFailureOf(logsOrMessage, venue)];
}
