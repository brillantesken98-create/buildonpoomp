// What a coin is priced in on pump.fun. Every vault bucket is kept and paid in
// this token: lamports for a SOL coin, the quote token's smallest units otherwise.
import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { QUOTE_CONTROL, QUOTE_PUMP_COIN, QUOTE_SOL, QUOTE_USDC, USDC_MINT, WSOL_MINT } from "./constants.js";

/** 0 SOL, 1 USDC, 2 a quote-control SPL mint, 3 another pump.fun coin. */
export type QuoteKind = 0 | 1 | 2 | 3;
export interface QuoteRef {
  kind: QuoteKind;
  /** Wrapped SOL for a SOL coin. */
  mint: PublicKey;
  /** The token program that owns `mint`. */
  tokenProgram: PublicKey;
}
export const SOL_QUOTE: QuoteRef = { kind: QUOTE_SOL, mint: WSOL_MINT, tokenProgram: TOKEN_PROGRAM_ID };
export const USDC_QUOTE: QuoteRef = { kind: QUOTE_USDC, mint: USDC_MINT, tokenProgram: TOKEN_PROGRAM_ID };
/** A quote-control mint (plain SPL Token, no freeze authority). */
export const quoteControlQuote = (mint: PublicKey): QuoteRef => ({ kind: QUOTE_CONTROL, mint, tokenProgram: TOKEN_PROGRAM_ID });
/** Another pump.fun coin (Token-2022) as the quote. */
export const pumpCoinQuote = (mint: PublicKey): QuoteRef => ({ kind: QUOTE_PUMP_COIN, mint, tokenProgram: TOKEN_2022_PROGRAM_ID });
export const isSolQuote = (q: Pick<QuoteRef, "kind">) => q.kind === QUOTE_SOL;
export const isCustomQuote = (q: Pick<QuoteRef, "kind">) => q.kind === QUOTE_CONTROL || q.kind === QUOTE_PUMP_COIN;
export const QUOTE_KIND_NAMES = ["SOL", "USDC", "quote-control token", "pump.fun coin"] as const;
/** Bit of Platform.allowed_quote_kinds for a kind (bit 0, SOL, is always treated as set). */
export const quoteKindBit = (kind: QuoteKind) => 1 << kind;
/** The curve stores the zero key for SOL. */
export const normalizeQuoteMint = (m: PublicKey | null | undefined) => (!m || m.equals(PublicKey.default) ? WSOL_MINT : m);
