// The trade tab's side of the chain: read the market and a wallet's balances, build a buy or a sale with @bop/sdk
// (pump.fun's own SDKs build the instructions; this site adds no fee and no instruction), simulate it, and hand it to
// the wallet. Nothing here signs: the wallet is the only signer of a trade. Every return value is either a real
// signature or a true reason. Loaded with import() the first time the tab is shown, never with the page.
import { PublicKey, type VersionedTransaction } from "@solana/web3.js";
import {
  type BuyQuote, type SellQuote, type TradeState,
  buildBuyTransaction, buildMigrateTransaction, buildSellTransaction, checkPumpCompat, curveProgressOf,
  getTradeState, inboxPda, quoteBuy, quoteSell, tokenAccountAmount, tokenAta, tradeFailureOf,
} from "@bop/sdk";
import type { Signer } from "@/lib/wallet/store";
import type { PumpGate } from "@/lib/platform-shared";
import { type Holdings, type QuoteFigures, type Side, LANDED_FAILED, NEVER_LANDED, explainRefusal, explainTradeFailure, tradeKey } from "@/lib/trade";
import { type Failure, failureFromThrown } from "./errors";
import { type Built, type Pending, type Sent, type SentCheck, chain, checkSent, signSendConfirm } from "./launch";

const ZERO = BigInt(0);
const fail = (failure: Failure): { ok: false } & Failure => ({ ok: false, ...failure });

export type TradeRead = {
  /** The SDK's market state: what the quotes are computed from. Read for `wallet` when there is one. */
  state: TradeState;
  wallet: string | null;
  /** Null without a wallet. `quote` is the wallet's SOL on a SOL coin, its balance of the quote token otherwise. */
  holdings: Holdings | null;
  /** Share of the curve's coins that are sold, in basis points; null off the curve. */
  progressBps: number | null;
  /**
   * pump.fun's first-slot fee rate, only when this wallet's trade is in scope right now and the live rate is above 0
   * (`state.block0.applies`). The rate is already inside every quote made from `state`, and each quote carries the
   * amount it charged as `feeBlock0`, so this is only here to say that the fee is in play at all.
   */
  block0Bps: bigint | null;
  /**
   * True when pump.fun, read just now, pays this coin's creator fees to someone other than the coin's vault (its
   * creator is no longer the vault's inbox). The keeper notices the same thing later; a trade must not wait for it.
   * False when the creator is the inbox, or could not be read.
   */
  redirected: boolean;
  at: number;
};

const lamportsOf = (info: { lamports: number } | null) => BigInt(info?.lamports ?? 0);
const tokensOf = (info: { data: Uint8Array } | null) => (info && info.data.length >= 72 ? tokenAccountAmount(info.data) : ZERO);

async function holdingsOf(state: TradeState, wallet: PublicKey, connection: Awaited<ReturnType<typeof chain>>["connection"]): Promise<Holdings> {
  const quoteAta = state.quoteIsSol || !state.quoteMint || !state.quoteTokenProgram ? null : tokenAta(state.quoteMint, wallet, state.quoteTokenProgram);
  const keys = [wallet, tokenAta(state.mint, wallet), ...(quoteAta ? [quoteAta] : [])];
  const [w, coin, quote] = await connection.getMultipleAccountsInfo(keys, "confirmed");
  const sol = lamportsOf(w ?? null);
  return { sol, coin: tokensOf(coin ?? null), quote: quoteAta ? tokensOf(quote ?? null) : sol };
}

/** The market of one coin, and what `wallet` holds of the coin and of what it trades in. Reads only. */
export async function readTrade(mintAddress: string, walletAddress: string | null): Promise<TradeRead> {
  const { connection, programId } = await chain();
  const mint = new PublicKey(mintAddress);
  const wallet = walletAddress ? new PublicKey(walletAddress) : null;
  const state = await getTradeState(connection, mint, wallet ?? undefined);
  // Who pump.fun pays the creator fee to right now: the curve's creator, or the pool's coin creator after graduation.
  const creator: PublicKey | null | undefined = state.venue === "curve" ? state.internal.bondingCurve?.creator : state.venue === "pool" ? state.internal.swap?.pool.coinCreator : null;
  const redirected = Boolean(creator) && !creator!.equals(inboxPda(programId, mint));
  const global = state.internal.global;
  const progress = state.venue === "curve" && global ? curveProgressOf(state.market, BigInt(global.initialRealTokenReserves.toString())) : null;
  const holdings = wallet ? await holdingsOf(state, wallet, connection) : null;
  // In scope only in the coin's creation slot, for anyone but the vault's own inbox (whose buy is the locked dev buy).
  // Almost never true by the time a person looks. getTradeState worked this out from the same bytes it quotes from,
  // for this wallet, so the tab never decides it a second way.
  const block0Bps = state.block0?.applies ? state.block0.bps : null;
  return { state, wallet: walletAddress, holdings, progressBps: progress?.progressBps ?? null, block0Bps, redirected, at: Date.now() };
}

const figures = (q: BuyQuote | SellQuote): QuoteFigures => ({
  side: q.side, slippageBps: q.slippageBps,
  pay: q.side === "buy" ? q.quoteIn : q.tokensIn,
  receive: q.side === "buy" ? q.tokensOut : q.quoteOut,
  least: q.side === "buy" ? q.minTokensOut : q.minQuoteOut,
  feeProtocol: q.feeProtocol, feeCreator: q.feeCreator, feeLp: q.feeLp, feeBlock0: q.feeBlock0,
  protocolBps: q.fees.protocolBps, creatorBps: q.fees.creatorBps, lpBps: q.fees.lpBps,
  priceImpactBps: q.priceImpactBps, worstCase: q.worstCaseLossQuote, crossesGraduation: q.side === "buy" ? q.crossesGraduation : false,
});

/**
 * A quote from a read that is already in hand: no network, so it runs on every keystroke. `units` is quote units for a
 * buy (lamports on a SOL coin) and coin base units for a sale. A refusal comes back in the tab's words.
 */
export function quoteTrade(read: TradeRead, side: Side, units: bigint, slippageBps: number): { ok: true; figures: QuoteFigures } | { ok: false; reason: string } {
  try {
    return { ok: true, figures: figures(side === "buy" ? quoteBuy(read.state, units, slippageBps) : quoteSell(read.state, units, slippageBps)) };
  } catch (error) {
    return { ok: false, reason: explainRefusal(error instanceof Error ? error.message : String(error)).reason };
  }
}
// ---- pump.fun's own programs on this cluster (P0.12b) ---------------------------------------------------------------
let gateRead: { at: number; value: Promise<PumpGate | null> } | null = null;
const GATE_FOR_MS = 60_000;
/**
 * Reads pump.fun's three programs and their config accounts on whatever cluster this build points at, and says
 * whether this site's assumptions hold there. Read-only: nothing is built, signed or sent.
 *
 * `ok: false` is the one thing that stops the site building a trade or a launch; a warning (an account longer than
 * the vendored IDL, a changed setting) only adds a note. A read that fails answers null, which pauses nothing: a
 * site that cannot reach its own RPC must not claim that pump.fun has changed.
 *
 * Kept for a minute, because pump.fun can change it at any time and every quote already simulates before it signs.
 */
export function readPumpCompat(opts: { mint?: string; fresh?: boolean } = {}): Promise<PumpGate | null> {
  if (!opts.fresh && gateRead && Date.now() - gateRead.at < GATE_FOR_MS) return gateRead.value;
  const value = (async (): Promise<PumpGate | null> => {
    try {
      const { connection } = await chain();
      const r = await checkPumpCompat(connection, opts.mint ? { mint: new PublicKey(opts.mint) } : {});
      return { ok: r.ok, caps: { usdc: r.caps.usdc, block0Tax: r.caps.block0Tax, createdAtSlot: r.caps.createdAtSlot }, problems: r.problems, upstreamChanged: r.upstreamChanged };
    } catch {
      return null;
    }
  })();
  const read = { at: Date.now(), value };
  gateRead = read;
  value.catch(() => { if (gateRead === read) gateRead = null; });
  return value;
}

export type PreparedTrade = {
  /** side, amount, slippage and wallet it was built for (lib/trade.ts, tradeKey). */
  key: string; at: number; side: Side;
  built: Built;
  figures: QuoteFigures;
  venue: "curve" | "pool";
  tokenAccountCreates: number;
  /** What the wallet held when the trade was built: the "before" of the receipt. */
  before: Holdings;
  /**
   * What the simulation of this exact transaction did to the wallet, read from the node: SOL (network fee and any
   * account rent included), the coin, and the quote token. Signed changes. Null when the node did not report the accounts.
   */
  simulated: Holdings | null;
};

/**
 * Builds one trade and simulates it. The wallet stays closed. The SDK computes the amounts with pump.fun's own math
 * and puts the least acceptable amount in the instruction; the simulation is run here so the page can also say what
 * the transaction took from the wallet in all.
 */
export async function prepareTrade(p: { mint: string; wallet: string; side: Side; units: bigint; slippageBps: number; acknowledgeHighSlippage: boolean }): Promise<{ ok: true; trade: PreparedTrade; read: TradeRead } | ({ ok: false } & Failure)> {
  try {
    const { connection } = await chain();
    const mint = new PublicKey(p.mint);
    const user = new PublicKey(p.wallet);
    const read = await readTrade(p.mint, p.wallet);
    const state = read.state;
    const before = read.holdings ?? { sol: ZERO, coin: ZERO, quote: ZERO };
    const common = { connection, user, mint, slippageBps: p.slippageBps, acknowledgeHighSlippage: p.acknowledgeHighSlippage, state, simulate: false };
    let made: Awaited<ReturnType<typeof buildBuyTransaction>> | Awaited<ReturnType<typeof buildSellTransaction>>;
    try {
      made = p.side === "buy" ? await buildBuyTransaction({ ...common, quoteIn: p.units }) : await buildSellTransaction({ ...common, tokensIn: p.units });
    } catch (error) {
      if (!(error instanceof Error) || /fetch|network|ECONN|timed? ?out/i.test(error.message)) throw error;
      return fail({ kind: "invalid", ...explainRefusal(error.message) });
    }
    const quoteAta = state.quoteIsSol || !state.quoteMint || !state.quoteTokenProgram ? null : tokenAta(state.quoteMint, user, state.quoteTokenProgram);
    const watch = [user, tokenAta(mint, user), ...(quoteAta ? [quoteAta] : [])];
    const sim = await connection.simulateTransaction(made.transaction, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: watch.map((k) => k.toBase58()) } });
    if (sim.value.err) {
      // P0.6: the SDK says which class of failure this is, keyed on the program that actually refused, and the site
      // prints its own sentence for that class. The venue matters: the same custom error number means different
      // things on the bonding curve and on PumpSwap, and the RPC's error object alone carries no program, so it is
      // read as the venue that was traded. No log text ever reaches the page; only the sentence and a short tail do.
      const text = `${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).join("\n")}`;
      return fail({
        kind: "simulation",
        reason: explainTradeFailure(tradeFailureOf(text, made.venue)),
        detail: `${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-3).join(" | ")}`.slice(0, 400),
      });
    }
    const after = sim.value.accounts;
    const amount = (i: number) => { const a = after?.[i]; return a ? tokensOf({ data: Uint8Array.from(atob(a.data[0]), (c) => c.charCodeAt(0)) }) : ZERO; };
    let simulated: Holdings | null = null;
    if (after && after[0]) {
      const sol = BigInt(after[0].lamports) - before.sol;
      simulated = { sol, coin: amount(1) - before.coin, quote: quoteAta ? amount(2) - before.quote : sol };
    }
    return {
      ok: true, read,
      trade: {
        key: tradeKey(p.side, p.units, p.slippageBps, p.wallet), at: Date.now(), side: p.side,
        built: { transaction: made.transaction, recentBlockhash: made.recentBlockhash, lastValidBlockHeight: made.lastValidBlockHeight },
        figures: figures(made.quote), venue: made.venue, tokenAccountCreates: made.tokenAccountCreates, before, simulated,
      },
    };
  } catch (error) {
    return fail(failureFromThrown(error, "Checking the trade"));
  }
}

/**
 * A trade the network refused or that failed on the chain: pump.fun's own reason in plain words when it is one this
 * site knows, and always what it cost (nothing when it was refused before it was sent, the network fee when it landed).
 */
function inPlainWords(sent: { ok: false } & Failure, venue?: "curve" | "pool"): { ok: false } & Failure {
  if (sent.sent || (sent.kind !== "simulation" && sent.kind !== "insufficient")) return sent;
  // Classified from what the node said, not by reading this site's own prose back: `raw` carries the error value and
  // the logs (lib/chain/errors.ts). Only a failure with neither falls back to the sentence.
  const text = sent.raw ? `${JSON.stringify(sent.raw.err)}\n${(sent.raw.logs ?? []).join("\n")}` : `${sent.reason}\n${sent.detail ?? ""}`;
  const failure = tradeFailureOf(text, venue);
  if (failure === "unknown") return sent;
  const known = explainTradeFailure(failure);
  const landed = /reached the chain and failed there/.test(sent.reason);
  return { ...sent, reason: landed ? `${LANDED_FAILED} ${known}` : `${known} The network refused the trade before it was sent, so nothing left your wallet.` };
}

/** Sign, send and confirm a trade that prepareTrade built. The wallet opens here and nowhere earlier. */
export async function sendTrade(trade: { built: Built; venue?: "curve" | "pool" }, signer: Signer, on: (stage: "sign" | "send" | "confirm") => void = () => {}): Promise<Sent> {
  try {
    const { connection } = await chain();
    const sent = await signSendConfirm(connection, trade.built, signer, [], "The trade", on);
    if (sent.ok) return sent;
    if (sent.kind === "expired") return { ...sent, reason: NEVER_LANDED };
    return inPlainWords(sent, trade.venue);
  } catch (error) {
    // signSendConfirm reports its own endings and does not throw; this is reached only before anything was signed.
    return fail(failureFromThrown(error, "The trade was not sent"));
  }
}

/** Asks the network again about a trade whose fate was not known. */
export const checkTrade = (pending: Pending): Promise<SentCheck> => checkSent(pending);

/**
 * pump.fun's own migration, which anyone may send, for a coin whose curve is complete and whose pool is not open.
 * Built and simulated here; the wallet stays closed. It costs the sender pump.fun's account rents.
 */
export async function prepareMigrate(mintAddress: string, walletAddress: string): Promise<{ ok: true; built: Built; at: number } | ({ ok: false } & Failure)> {
  try {
    const { connection } = await chain();
    const made = await buildMigrateTransaction({ connection, user: new PublicKey(walletAddress), mint: new PublicKey(mintAddress) });
    const sim = await connection.simulateTransaction(made.transaction as VersionedTransaction, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
    if (sim.value.err) return fail({ kind: "simulation", reason: "pump.fun's migration would fail right now. Nothing was signed.", detail: `${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-3).join(" | ")}`.slice(0, 400) });
    return { ok: true, built: { transaction: made.transaction, recentBlockhash: made.recentBlockhash, lastValidBlockHeight: made.lastValidBlockHeight }, at: Date.now() };
  } catch (error) {
    if (error instanceof Error && /not waiting for its migration/.test(error.message)) return fail({ kind: "invalid", reason: "This coin is not waiting for its migration any more. Nothing was signed." });
    return fail(failureFromThrown(error, "Checking the migration"));
  }
}
export async function sendMigrate(built: Built, signer: Signer, on: (stage: "sign" | "send" | "confirm") => void = () => {}): Promise<Sent> {
  try {
    const { connection } = await chain();
    return await signSendConfirm(connection, built, signer, [], "The migration", on);
  } catch (error) {
    return fail(failureFromThrown(error, "The migration was not sent"));
  }
}
