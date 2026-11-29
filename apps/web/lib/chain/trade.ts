// The trade tab's side of the chain: read the market and a wallet's balances, build a buy or a sale with @bop/sdk
// (pump.fun's own SDKs build the instructions; this site adds no fee and no instruction), simulate it, and hand it to
// the wallet. Nothing here signs: the wallet is the only signer of a trade. Every return value is either a real
// signature or a true reason. Loaded with import() the first time the tab is shown, never with the page.
import { PublicKey, type VersionedTransaction } from "@solana/web3.js";
import {
  type BuyQuote, type SellQuote, type TradeState,
  block0Applies, block0BuyFees, bondingCurvePda, buildBuyTransaction, buildMigrateTransaction, buildSellTransaction, curveProgressOf,
  decodeBlock0TaxBps, decodeCurveBlock0, explainTradeError, getTradeState, inboxPda, pumpGlobalPda, quoteBuy, quoteSell, tokenAccountAmount, tokenAta, tradeFailureOf,
} from "@bop/sdk";
import type { Signer } from "@/lib/wallet/store";
import { type Holdings, type QuoteFigures, type Side, LANDED_FAILED, NEVER_LANDED, explainRefusal, tradeKey } from "@/lib/trade";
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
  /** pump.fun's first-block fee, only when this wallet's buy is in scope right now and the live rate is above 0. */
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

async function holdingsOf(state: TradeState, wallet: PublicKey, connection: Awaited<ReturnType<typeof chain>>["connection"]) {
  const quoteAta = state.quoteIsSol || !state.quoteMint || !state.quoteTokenProgram ? null : tokenAta(state.quoteMint, wallet, state.quoteTokenProgram);
  const keys = [wallet, tokenAta(state.mint, wallet), bondingCurvePda(state.mint), pumpGlobalPda(), ...(quoteAta ? [quoteAta] : [])];
  const [w, coin, curve, global, quote] = await connection.getMultipleAccountsInfo(keys, "confirmed");
  const sol = lamportsOf(w ?? null);
  return { holdings: { sol, coin: tokensOf(coin ?? null), quote: quoteAta ? tokensOf(quote ?? null) : sol }, curve: curve ?? null, global: global ?? null };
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
  let holdings: Holdings | null = null;
  let block0Bps: bigint | null = null;
  if (wallet) {
    const read = await holdingsOf(state, wallet, connection);
    holdings = read.holdings;
    // In scope only in the coin's creation slot, for anyone but the vault's own inbox. Almost never true by the time a person looks.
    const b0 = state.venue === "curve" && read.curve ? decodeCurveBlock0(read.curve.data) : null;
    if (b0 && read.global && block0Applies({ ...b0, user: wallet, currentSlot: state.market.slot })) {
      const bps = decodeBlock0TaxBps(read.global.data);
      if (bps > ZERO) block0Bps = bps;
    }
  }
  return { state, wallet: walletAddress, holdings, progressBps: progress?.progressBps ?? null, block0Bps, redirected, at: Date.now() };
}

const figures = (q: BuyQuote | SellQuote): QuoteFigures => ({
  side: q.side, slippageBps: q.slippageBps,
  pay: q.side === "buy" ? q.quoteIn : q.tokensIn,
  receive: q.side === "buy" ? q.tokensOut : q.quoteOut,
  least: q.side === "buy" ? q.minTokensOut : q.minQuoteOut,
  feeProtocol: q.feeProtocol, feeCreator: q.feeCreator, feeLp: q.feeLp,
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
/** What pump.fun's first-block fee adds to a SOL buy of `lamports`, as an estimate from the live rate. */
export function block0Extra(read: TradeRead, lamports: bigint): bigint | null {
  if (read.block0Bps === null || !read.state.quoteIsSol || !read.state.fees) return null;
  return block0BuyFees({ block0Bps: read.block0Bps, lamports, protocolBps: read.state.fees.protocolBps, creatorBps: read.state.fees.creatorBps, lpBps: read.state.fees.lpBps }).extraLamports;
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
      const logs = (sim.value.logs ?? []).join("\n");
      // The venue matters: the same custom error number means different things on the bonding curve and on PumpSwap,
      // and the RPC's error object alone carries no program, so the SDK reads it as the venue that was traded.
      const said = explainTradeError(`${JSON.stringify(sim.value.err)}\n${logs}`, made.venue);
      return fail({ kind: "simulation", ...explainRefusal(said), detail: `${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-3).join(" | ")}`.slice(0, 400) });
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
function inPlainWords(sent: { ok: false } & Failure): { ok: false } & Failure {
  if (sent.sent || (sent.kind !== "simulation" && sent.kind !== "insufficient")) return sent;
  // Asked structurally, not by comparing sentences: the SDK's own wording is free to change.
  const text = `${sent.reason}\n${sent.detail ?? ""}`;
  if (tradeFailureOf(text) === "unknown") return sent;
  const known = explainTradeError(text);
  const landed = /reached the chain and failed there/.test(sent.reason);
  return { ...sent, reason: landed ? `${LANDED_FAILED} ${known}` : `${known} The network refused the trade before it was sent, so nothing left your wallet.` };
}

/** Sign, send and confirm a trade that prepareTrade built. The wallet opens here and nowhere earlier. */
export async function sendTrade(trade: { built: Built }, signer: Signer, on: (stage: "sign" | "send" | "confirm") => void = () => {}): Promise<Sent> {
  try {
    const { connection } = await chain();
    const sent = await signSendConfirm(connection, trade.built, signer, [], "The trade", on);
    if (sent.ok) return sent;
    if (sent.kind === "expired") return { ...sent, reason: NEVER_LANDED };
    return inPlainWords(sent);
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
