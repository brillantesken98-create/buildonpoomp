// pump.fun's first-block fee ("block 0 tax"): an extra protocol fee on
// bonding-curve trades made in a coin's creation slot by anyone other than the
// coin's `creator` argument. The rate lives in pump's Global account and is set
// by pump.fun alone, so it is always read live; no rate and no date is compiled
// in here. @pump-fun/pump-sdk 4.3.1 does not know these fields, so they are
// read at the byte offsets pump.fun's docs give (BLOCK0_TAX.md).
import { type Connection, PublicKey } from "@solana/web3.js";
import { GLOBAL_PDA } from "@pump-fun/pump-sdk";
import { BPS_DENOMINATOR, PUMP_PROGRAM_ID } from "./constants.js";
import type { PumpFees } from "./math.js";
import { inboxPda } from "./pda.js";

/** Global.block0_tax_bps: u64 LE, the last field of pump's Global account (which grew from 1096 to 1104 bytes). */
export const GLOBAL_BLOCK0_TAX_OFFSET = 1096;
/** BondingCurve.created_at_slot: u64 LE (the account grew from 166 to 206 bytes). */
export const CURVE_CREATED_AT_SLOT_OFFSET = 166;
/** BondingCurve.tax_exempt_creator: 32-byte pubkey, bytes 174..206. */
export const CURVE_TAX_EXEMPT_CREATOR_OFFSET = 174;
/** The highest rate pump's program accepts (its error 6112, Block0TaxBpsOutOfRange). */
export const MAX_BLOCK0_TAX_BPS = 10_000n;

const u64le = (data: Uint8Array, offset: number): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);

/**
 * The first-block fee rate (basis points) from the data of pump's Global account.
 * An account shorter than 1104 bytes predates the field, which means a rate of 0.
 * Throws on a value above 10000: the program cannot store one, so the bytes are not a Global.
 */
export function decodeBlock0TaxBps(globalData: Uint8Array): bigint {
  if (globalData.length < GLOBAL_BLOCK0_TAX_OFFSET + 8) return 0n;
  const bps = u64le(globalData, GLOBAL_BLOCK0_TAX_OFFSET);
  if (bps > MAX_BLOCK0_TAX_BPS) throw new Error(`block0_tax_bps ${bps} is above ${MAX_BLOCK0_TAX_BPS}: not pump.fun's Global account, or its layout changed`);
  return bps;
}

declare const decodedCurve: unique symbol;

/**
 * Only decodeCurveBlock0 produces this type (it is branded), so the exempt
 * address always comes from the curve's own bytes and cannot be typed in by hand.
 */
export interface CurveBlock0 {
  readonly [decodedCurve]: true;
  /** Slot the coin was created in. Trades in this slot (or earlier) are the taxed ones. */
  createdAtSlot: bigint;
  /** The `creator` argument of create / create_v2. Set once, never changes. On this platform it is the vault's inbox PDA. */
  taxExemptCreator: PublicKey;
}

/**
 * The two first-block fields of a pump BondingCurve account's data, or null for a
 * curve shorter than 206 bytes (created before the upgrade: it has neither field
 * and never pays the fee).
 */
export function decodeCurveBlock0(curveData: Uint8Array): CurveBlock0 | null {
  if (curveData.length < CURVE_TAX_EXEMPT_CREATOR_OFFSET + 32) return null;
  return {
    createdAtSlot: u64le(curveData, CURVE_CREATED_AT_SLOT_OFFSET),
    taxExemptCreator: new PublicKey(curveData.subarray(CURVE_TAX_EXEMPT_CREATOR_OFFSET, CURVE_TAX_EXEMPT_CREATOR_OFFSET + 32)),
  } as CurveBlock0;
}

export interface Block0AppliesParams extends CurveBlock0 {
  /** The `user` account of the buy or sell (the inbox PDA for the vault's dev buy, a wallet for anyone else). */
  user: PublicKey;
  /** Slot the trade lands in. */
  currentSlot: bigint | number;
}

/**
 * Pump's rule for charging the first-block fee on a bonding-curve buy or sell:
 * current_slot <= created_at_slot AND user != tax_exempt_creator. It says who is
 * in scope; whether anything is charged also needs a rate above 0 (getBlock0Tax).
 * PumpSwap trades are never in scope.
 *
 * For a coin that already exists: spread in what decodeCurveBlock0 read from its
 * curve. Before the coin exists there is no curve, so use block0AppliesAtLaunch.
 */
export function block0Applies(p: Block0AppliesParams): boolean {
  return BigInt(p.currentSlot) <= p.createdAtSlot && !p.user.equals(p.taxExemptCreator);
}

export interface Block0AtLaunchParams {
  /** The bop_vault program the coin is launched through. */
  programId: PublicKey;
  /** The mint of the coin being launched. */
  mint: PublicKey;
  /** The `user` account of the buy. */
  user: PublicKey;
}

/**
 * block0Applies for a buy in the creation slot of a coin launched on this
 * platform, usable before the coin exists. The coin's creator, and so its only
 * exempt buyer, is the vault's inbox PDA, which is derived here from the mint
 * and cannot be passed in. Any wallet, the launcher's own included, is in scope;
 * only the vault's locked dev buy (user = inbox) is not.
 */
export function block0AppliesAtLaunch(p: Block0AtLaunchParams): boolean {
  return !p.user.equals(inboxPda(p.programId, p.mint));
}

export interface Block0Tax {
  /** Global.block0_tax_bps as it is on chain right now. */
  bps: bigint;
  /** bps > 0. */
  active: boolean;
}

/**
 * Reads the live first-block fee rate from pump's Global account. pump.fun can
 * change it at any time, so call this when quoting instead of caching the answer.
 */
export async function getBlock0Tax(connection: Pick<Connection, "getAccountInfo">): Promise<Block0Tax> {
  const info = await connection.getAccountInfo(GLOBAL_PDA, "confirmed");
  if (!info) throw new Error("pump.fun's Global account was not found on this cluster");
  if (!info.owner.equals(PUMP_PROGRAM_ID)) throw new Error("pump.fun's Global account is not owned by the pump program");
  const bps = decodeBlock0TaxBps(info.data);
  return { bps, active: bps > 0n };
}

// ---- launch form -------------------------------------------------------------------
export interface Block0BuyParams extends Pick<PumpFees, "protocolBps">, Partial<Omit<PumpFees, "protocolBps">> {
  /** The live rate (getBlock0Tax). */
  block0Bps: bigint;
  /** What the buyer spends in total, fees included (the `spendable_quote_in` of a buy_exact_quote_in). */
  lamports: bigint;
}
export interface Block0BuySide {
  /** protocol_fee_bps (+ block0_tax_bps for the taxed side). */
  protocolBps: bigint;
  /** Lamports that reach the curve and buy tokens. */
  netLamports: bigint;
  /** The whole protocol fee, before pump moves its buyback share of it elsewhere. */
  protocolFee: bigint;
  creatorFee: bigint;
}
export interface Block0BuyFees {
  /** A buyer who is the coin's tax_exempt_creator (the vault's locked dev buy), or anyone after the creation slot. */
  exempt: Block0BuySide;
  /** Any other buyer in the creation slot, the launcher's own wallet included. */
  taxed: Block0BuySide;
  /** taxed.protocolFee - exempt.protocolFee: what the first-block fee costs on this spend. */
  extraLamports: bigint;
}

const ceilBps = (amount: bigint, bps: bigint): bigint => (amount * bps + BPS_DENOMINATOR - 1n) / BPS_DENOMINATOR;

function buySide(lamports: bigint, protocolBps: bigint, creatorBps: bigint, lpBps: bigint): Block0BuySide {
  const total = protocolBps + creatorBps + lpBps;
  let net = (lamports * BPS_DENOMINATOR) / (BPS_DENOMINATOR + total);
  const over = net + ceilBps(net, protocolBps) + ceilBps(net, creatorBps) + ceilBps(net, lpBps) - lamports;
  if (over > 0n) net -= over;
  if (net < 0n) net = 0n;
  return { protocolBps, netLamports: net, protocolFee: ceilBps(net, protocolBps), creatorFee: ceilBps(net, creatorBps) };
}

/**
 * The protocol fee of one exact-spend bonding-curve buy of `lamports`, for an
 * exempt buyer and for a non-exempt buyer in the creation slot. Pass pump's
 * fees for the curve (fetchPumpFees) and the live rate; `creatorBps` and
 * `lpBps` default to 0, which overstates the fee slightly, so pass them.
 *
 * Basis: fees are charged on the net amount, not on the spend. net =
 * floor(lamports * 10000 / (10000 + all fee bps)), each fee = ceil(net * bps /
 * 10000) (pump SDK's `fee`), and net gives up the lamport(s) by which rounding
 * would overshoot the spend. The first-block rate is added to the protocol
 * rate; the creator fee rate is unchanged (its lamports shrink a little because
 * net shrinks). This reproduces a measured 0.5 SOL dev buy at 500 bps
 * (scripts/spike/results/06-block0-tax-500bps.json). Not confirmed from pump's
 * source: whether the program rounds exactly this way on every amount, and
 * sells (fee on the quote paid out) are not modelled here.
 */
export function block0BuyFees(p: Block0BuyParams): Block0BuyFees {
  if (p.lamports < 0n) throw new Error("lamports must not be negative");
  if (p.block0Bps < 0n || p.block0Bps > MAX_BLOCK0_TAX_BPS) throw new Error(`block0 rate must be 0 to ${MAX_BLOCK0_TAX_BPS} basis points`);
  const creatorBps = p.creatorBps ?? 0n;
  const lpBps = p.lpBps ?? 0n;
  if (p.protocolBps < 0n || creatorBps < 0n || lpBps < 0n) throw new Error("fee rates must not be negative");
  const exempt = buySide(p.lamports, p.protocolBps, creatorBps, lpBps);
  const taxed = buySide(p.lamports, p.protocolBps + p.block0Bps, creatorBps, lpBps);
  return { exempt, taxed, extraLamports: taxed.protocolFee - exempt.protocolFee };
}

export interface Block0Description {
  bps: bigint;
  /** The rate as a percentage with no trailing zeros: 500 -> "5", 125 -> "1.25", 0 -> "0". */
  percent: string;
  active: boolean;
  /** The vault's locked dev buy is made with user = inbox PDA = the coin's creator, so it never pays. */
  devBuyExempt: true;
  /** A buy from the launcher's own wallet in the creation slot pays like any other trader. */
  ownWalletBuyExempt: false;
}

/** Plain facts about a rate for the launch form and coin pages to word themselves. */
export function describeBlock0(bps: bigint): Block0Description {
  if (bps < 0n || bps > MAX_BLOCK0_TAX_BPS) throw new Error(`block0 rate must be 0 to ${MAX_BLOCK0_TAX_BPS} basis points`);
  const frac = (bps % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return { bps, percent: `${bps / 100n}${frac ? `.${frac}` : ""}`, active: bps > 0n, devBuyExempt: true, ownWalletBuyExempt: false };
}
