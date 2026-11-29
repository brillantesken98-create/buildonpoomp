// pump.fun's first-block fee ("block 0 tax"): an extra protocol fee on
// bonding-curve trades made in a coin's creation slot by anyone other than the
// coin's `creator` argument. The rate lives in pump's Global account and is set
// by pump.fun alone, so it is always read live; no rate and no date is compiled
// in here. @pump-fun/pump-sdk 4.3.1 does not know these fields, so they are
// read at the byte offsets pump.fun's docs give (BLOCK0_TAX.md).
import type BN from "bn.js";
import { type Connection, PublicKey } from "@solana/web3.js";
import { GLOBAL_PDA } from "@pump-fun/pump-sdk";
import { BPS_DENOMINATOR, PUMP_PROGRAM_ID } from "./constants.js";
import { PUMP_LAYOUT } from "./generated/pump-layout.js";
import type { PumpFees } from "./math.js";
import { inboxPda } from "./pda.js";

// Offsets come from the vendored official IDLs (src/generated/pump-layout.ts),
// so there is one source for them; a live cluster can still run a shorter
// build, which every reader below treats as "the field is not there".
/** Global.block0_tax_bps: u64 LE, the last field of pump's Global account (which grew from 1096 to 1104 bytes). */
export const GLOBAL_BLOCK0_TAX_OFFSET: number = PUMP_LAYOUT.global.block0TaxBps;
/** BondingCurve.created_at_slot: u64 LE (the account grew from 166 to 206 bytes). */
export const CURVE_CREATED_AT_SLOT_OFFSET: number = PUMP_LAYOUT.bondingCurve.createdAtSlot;
/** BondingCurve.tax_exempt_creator: 32-byte pubkey, bytes 174..206. */
export const CURVE_TAX_EXEMPT_CREATOR_OFFSET: number = PUMP_LAYOUT.bondingCurve.taxExemptCreator;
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
 * net shrinks).
 *
 * MEASURED against the program itself (tests/p0-quotes.test.ts, test E4: local
 * validator, mainnet snapshot of 2026-11-28, rate set to 500 bps). A 0.5 SOL
 * exempt buy, and a 1 SOL and a 100 USDC taxed buy in a coin's creation slot,
 * gave exactly this net, protocol fee and creator fee. The event's
 * `block0_fee` is ceil(net x (protocol + block0) / 10000) minus
 * ceil(net x protocol / 10000): the taxed fee less the plain fee ON THE SAME
 * NET. That is not `extraLamports`, which compares the two sides' own nets.
 * A sale is charged the same rates, rounded up the same way, on the quote the
 * curve pays out; it is not modelled here (`quoteSell` covers it, and the
 * same test found its figure exact). pump.fun's source is closed, so other
 * amounts rest on this measured rule, not on a proof.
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

// ---- wallet quotes ------------------------------------------------------------------
/** The three rates of one pump.fun fee schedule, as its SDK holds them. */
interface ScheduleFees {
  lpFeeBps: BN;
  protocolFeeBps: BN;
  creatorFeeBps: BN;
}
interface ScheduleTier {
  fees: ScheduleFees;
}
/** The parts of pump.fun's FeeConfig that decide a rate. Shaped structurally so this file needs none of its SDK's types. */
export interface Block0FeeConfig {
  flatFees: ScheduleFees;
  feeTiers: ScheduleTier[];
  stableFeeTiers?: ScheduleTier[];
  exoticFlatFees?: ScheduleFees;
}
/** The part of pump.fun's Global that decides a rate when there is no fee config. */
export interface Block0Global {
  feeBasisPoints: BN;
}

const isZeroFees = (f: ScheduleFees) => f.lpFeeBps.isZero() && f.protocolFeeBps.isZero() && f.creatorFeeBps.isZero();
/** A value of the same big-number class as `like`, so this file never constructs one of its own. */
const bnLike = (like: BN, value: bigint): BN => new (like.constructor as new (v: string, radix: number) => BN)(value.toString(), 10);

/**
 * Copies of pump.fun's fee config and Global whose PROTOCOL rate is `bps`
 * higher everywhere a bonding-curve trade can read it: every market-cap tier,
 * the stable tiers, the flat schedules, and Global's fallback rate. The
 * creator and liquidity rates are untouched, and neither input is mutated.
 *
 * Feeding these to pump.fun's own quote functions makes them price a trade in
 * a coin's creation slot exactly as the program charges it, instead of
 * re-implementing their rounding here. Checked against a measured 500 bps
 * buy (`scripts/spike/results/06-block0-tax-500bps.json`) in test/block0.test.ts,
 * and against the program itself in tests/p0-quotes.test.ts (test E4): coins
 * bought and quote received matched to the base unit, on SOL and on USDC.
 *
 * An all-zero `exoticFlatFees` means "unset" to pump.fun, and the flat
 * schedule is used instead, so that one is left at zero.
 */
export function withBlock0<F extends Block0FeeConfig | null, G extends Block0Global>(feeConfig: F, global: G, bps: bigint): { feeConfig: F; global: G } {
  if (bps < 0n || bps > MAX_BLOCK0_TAX_BPS) throw new Error(`block0 rate must be 0 to ${MAX_BLOCK0_TAX_BPS} basis points`);
  if (bps === 0n) return { feeConfig, global };
  const raise = (f: ScheduleFees): ScheduleFees => ({ ...f, protocolFeeBps: f.protocolFeeBps.add(bnLike(f.protocolFeeBps, bps)) });
  const tiers = (list: ScheduleTier[] | undefined) => list?.map((t) => ({ ...t, fees: raise(t.fees) }));
  const taxedGlobal = { ...global, feeBasisPoints: global.feeBasisPoints.add(bnLike(global.feeBasisPoints, bps)) } as G;
  if (!feeConfig) return { feeConfig, global: taxedGlobal };
  const taxed = {
    ...feeConfig,
    flatFees: raise(feeConfig.flatFees),
    feeTiers: tiers(feeConfig.feeTiers) ?? [],
    ...(feeConfig.stableFeeTiers ? { stableFeeTiers: tiers(feeConfig.stableFeeTiers) } : {}),
    ...(feeConfig.exoticFlatFees && !isZeroFees(feeConfig.exoticFlatFees) ? { exoticFlatFees: raise(feeConfig.exoticFlatFees) } : {}),
  } as F;
  return { feeConfig: taxed, global: taxedGlobal };
}
/** Plain facts about a rate for the launch form and coin pages to word themselves. */
export function describeBlock0(bps: bigint): Block0Description {
  if (bps < 0n || bps > MAX_BLOCK0_TAX_BPS) throw new Error(`block0 rate must be 0 to ${MAX_BLOCK0_TAX_BPS} basis points`);
  const frac = (bps % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return { bps, percent: `${bps / 100n}${frac ? `.${frac}` : ""}`, active: bps > 0n, devBuyExempt: true, ownWalletBuyExempt: false };
}
