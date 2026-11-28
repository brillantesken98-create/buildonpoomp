// Reading bop_vault and pump.fun accounts.
import { Buffer } from "buffer";
import type BN from "bn.js";
import { type AccountInfo, type Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, getTokenMetadata } from "@solana/spl-token";
import { INBOX_RESERVE_LAMPORTS, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, WSOL_MINT } from "./constants.js";
import { bondingCurvePda, canonicalPoolPda, epochPda, inboxPda, platformPda, vaultPda } from "./pda.js";
import { getProgram, type RawPlatformAccount, type RawRewardEpochAccount, type RawVaultAccount } from "./program.js";

const big = (b: BN) => BigInt(b.toString());

export interface VaultState {
  address: PublicKey;
  inbox: PublicKey;
  mint: PublicKey;
  /** The launcher: may change rules until locked. */
  authority: PublicKey;
  creatorWallet: PublicKey;
  locked: boolean;
  /** True once the program has checked the coin on pump.fun. Nothing is booked or paid before. */
  active: boolean;
  platformFeeBps: number;
  buybackBps: number;
  holdersBps: number;
  creatorBps: number;
  buybackMaxSpendLamports: bigint;
  buybackMinIntervalSecs: bigint;
  buybackMaxSlippageBps: number;
  buybackLamports: bigint;
  rewardsLamports: bigint;
  rewardsReservedLamports: bigint;
  creatorLamports: bigint;
  platformLamports: bigint;
  devBuyPendingLamports: bigint;
  totalCollectedLamports: bigint;
  totalBuybackSpentLamports: bigint;
  totalTokensBurned: bigint;
  totalRewardsClaimedLamports: bigint;
  totalCreatorPaidLamports: bigint;
  totalPlatformPaidLamports: bigint;
  lastBuybackTs: bigint;
  nextEpoch: bigint;
  devCliffSecs: bigint;
  devVestingSecs: bigint;
  devBuyDone: boolean;
  devLockStartTs: bigint;
  devLockedTokens: bigint;
  devReleasedTokens: bigint;
  createdAt: bigint;
  lastEpochPostedAt: bigint;
}

export function toVaultState(programId: PublicKey, address: PublicKey, a: RawVaultAccount): VaultState {
  return {
    address,
    inbox: inboxPda(programId, a.mint),
    mint: a.mint,
    authority: a.authority,
    creatorWallet: a.creatorWallet,
    locked: a.locked,
    active: a.active,
    platformFeeBps: a.platformFeeBps,
    buybackBps: a.buybackBps,
    holdersBps: a.holdersBps,
    creatorBps: a.creatorBps,
    buybackMaxSpendLamports: big(a.buybackMaxSpendLamports),
    buybackMinIntervalSecs: big(a.buybackMinIntervalSecs),
    buybackMaxSlippageBps: a.buybackMaxSlippageBps,
    buybackLamports: big(a.buybackLamports),
    rewardsLamports: big(a.rewardsLamports),
    rewardsReservedLamports: big(a.rewardsReservedLamports),
    creatorLamports: big(a.creatorLamports),
    platformLamports: big(a.platformLamports),
    devBuyPendingLamports: big(a.devBuyPendingLamports),
    totalCollectedLamports: big(a.totalCollectedLamports),
    totalBuybackSpentLamports: big(a.totalBuybackSpentLamports),
    totalTokensBurned: big(a.totalTokensBurned),
    totalRewardsClaimedLamports: big(a.totalRewardsClaimedLamports),
    totalCreatorPaidLamports: big(a.totalCreatorPaidLamports),
    totalPlatformPaidLamports: big(a.totalPlatformPaidLamports),
    lastBuybackTs: big(a.lastBuybackTs),
    nextEpoch: big(a.nextEpoch),
    devCliffSecs: big(a.devCliffSecs),
    devVestingSecs: big(a.devVestingSecs),
    devBuyDone: a.devBuyDone,
    devLockStartTs: big(a.devLockStartTs),
    devLockedTokens: big(a.devLockedTokens),
    devReleasedTokens: big(a.devReleasedTokens),
    createdAt: big(a.createdAt),
    lastEpochPostedAt: big(a.lastEpochPostedAt),
  };
}

/** Lamports on the inbox that already belong to a bucket (the program's `accounted`). */
export const accountedLamports = (v: VaultState) =>
  v.buybackLamports + v.rewardsLamports + v.rewardsReservedLamports + v.creatorLamports + v.platformLamports + v.devBuyPendingLamports;
/** Lamports on the inbox that the next collect or sync will split. */
export function unbookedLamports(inboxLamports: bigint, v: VaultState, reserve: bigint = INBOX_RESERVE_LAMPORTS): bigint {
  const u = inboxLamports - reserve - accountedLamports(v);
  return u > 0n ? u : 0n;
}

export interface ProgramRef {
  /** The bop_vault program id on the cluster `connection` points at. */
  programId: PublicKey;
}

/** The vault of `mint`, or null when the coin was not launched through this program. */
export async function getVaultState(connection: Connection, mint: PublicKey, { programId }: ProgramRef): Promise<VaultState | null> {
  const address = vaultPda(programId, mint);
  const raw = await getProgram(connection, programId).account.vault.fetchNullable(address);
  return raw ? toVaultState(programId, address, raw) : null;
}

export interface PlatformState {
  address: PublicKey;
  admin: PublicKey;
  pendingAdmin: PublicKey;
  guardian: PublicKey;
  treasury: PublicKey;
  rewardsAuthority: PublicKey;
  pendingRewardsAuthority: PublicKey;
  rewardsAuthorityEffectiveAt: bigint;
  /** Fee for vaults created from now on. Existing vaults keep the value they were created with. */
  platformFeeBps: number;
  minClaimWindowSecs: bigint;
}
export function toPlatformState(address: PublicKey, p: RawPlatformAccount): PlatformState {
  return {
    address,
    admin: p.admin,
    pendingAdmin: p.pendingAdmin,
    guardian: p.guardian,
    treasury: p.treasury,
    rewardsAuthority: p.rewardsAuthority,
    pendingRewardsAuthority: p.pendingRewardsAuthority,
    rewardsAuthorityEffectiveAt: big(p.rewardsAuthorityEffectiveAt),
    platformFeeBps: p.platformFeeBps,
    minClaimWindowSecs: big(p.minClaimWindowSecs),
  };
}
/** The platform config, or null before `initialize_platform` has run on this cluster. */
export async function getPlatformState(connection: Connection, { programId }: ProgramRef): Promise<PlatformState | null> {
  const address = platformPda(programId);
  const raw = await getProgram(connection, programId).account.platform.fetchNullable(address);
  return raw ? toPlatformState(address, raw) : null;
}

export interface RewardEpochState {
  address: PublicKey;
  vault: PublicKey;
  epochId: bigint;
  merkleRoot: Uint8Array;
  totalLamports: bigint;
  claimedLamports: bigint;
  numLeaves: number;
  claimedCount: number;
  postedAt: bigint;
  /** Claims are rejected before this time. */
  claimStart: bigint;
  expiresAt: bigint;
  minLeafLamports: bigint;
  payer: PublicKey;
  claimedBitmap: Uint8Array;
}
export function toRewardEpochState(address: PublicKey, e: RawRewardEpochAccount): RewardEpochState {
  return {
    address,
    vault: e.vault,
    epochId: big(e.epochId),
    merkleRoot: Uint8Array.from(e.merkleRoot),
    totalLamports: big(e.totalLamports),
    claimedLamports: big(e.claimedLamports),
    numLeaves: e.numLeaves,
    claimedCount: e.claimedCount,
    postedAt: big(e.postedAt),
    claimStart: big(e.claimStart),
    expiresAt: big(e.expiresAt),
    minLeafLamports: big(e.minLeafLamports),
    payer: e.payer,
    claimedBitmap: Uint8Array.from(e.claimedBitmap),
  };
}
/** Whether leaf `index` of an epoch has been claimed (out-of-range counts as claimed, like on-chain). */
export function isRewardClaimed(epoch: Pick<RewardEpochState, "claimedBitmap">, index: number): boolean {
  const byte = epoch.claimedBitmap[index >> 3];
  return byte === undefined ? true : (byte & (1 << (index & 7))) !== 0;
}
export async function getRewardEpoch(connection: Connection, mint: PublicKey, epochId: bigint | number, { programId }: ProgramRef): Promise<RewardEpochState | null> {
  const address = epochPda(programId, vaultPda(programId, mint), epochId);
  const raw = await getProgram(connection, programId).account.rewardEpoch.fetchNullable(address);
  return raw ? toRewardEpochState(address, raw) : null;
}

// ---- listings --------------------------------------------------------------------
export interface ListVaultsOptions extends ProgramRef {
  /** Only coins launched by this wallet. */
  authority?: PublicKey;
  /** Only vaults the program has bound to their coin. */
  activeOnly?: boolean;
}
/**
 * Every vault of the program (one getProgramAccounts call), newest first.
 * Fine for a preview or a keeper; a production site should page from the
 * indexer's database instead.
 */
export async function listVaults(connection: Connection, opts: ListVaultsOptions): Promise<VaultState[]> {
  const program = getProgram(connection, opts.programId);
  const filters = opts.authority ? [{ memcmp: { offset: 8 + 32, bytes: opts.authority.toBase58() } }] : [];
  const all = await program.account.vault.all(filters);
  return all
    .map((a) => toVaultState(opts.programId, a.publicKey, a.account))
    .filter((v) => !opts.activeOnly || v.active)
    .sort((a, b) => (a.createdAt === b.createdAt ? 0 : a.createdAt > b.createdAt ? -1 : 1));
}

/** Epochs of one coin that still exist on-chain (expired and cancelled epochs are closed), oldest first. */
export async function listRewardEpochs(connection: Connection, mint: PublicKey, { programId }: ProgramRef): Promise<RewardEpochState[]> {
  const program = getProgram(connection, programId);
  const all = await program.account.rewardEpoch.all([{ memcmp: { offset: 8, bytes: vaultPda(programId, mint).toBase58() } }]);
  return all.map((a) => toRewardEpochState(a.publicKey, a.account)).sort((a, b) => (a.epochId < b.epochId ? -1 : a.epochId > b.epochId ? 1 : 0));
}

// ---- pump.fun accounts --------------------------------------------------------------
export interface CurveState {
  address: PublicKey;
  virtualToken: bigint;
  virtualQuote: bigint;
  realToken: bigint;
  complete: boolean;
  creator: PublicKey;
  isMayhemMode: boolean;
  isCashbackCoin: boolean;
  isHolderReward: boolean;
  /** Null on layouts that predate the field. */
  quoteMint: PublicKey | null;
}
/** The fields of pump's BondingCurve the vault reads, at the offsets the program uses. */
export function decodeCurve(address: PublicKey, data: Uint8Array): CurveState {
  if (data.length < 81) throw new Error("not a bonding curve account");
  const d = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return {
    address,
    virtualToken: d.readBigUInt64LE(8),
    virtualQuote: d.readBigUInt64LE(16),
    realToken: d.readBigUInt64LE(24),
    complete: d[48] !== 0,
    creator: new PublicKey(d.subarray(49, 81)),
    isMayhemMode: d.length > 81 && d[81] !== 0,
    isCashbackCoin: d.length > 82 && d[82] !== 0,
    isHolderReward: d.length > 124 && d[124] !== 0,
    quoteMint: d.length >= 115 ? new PublicKey(d.subarray(83, 115)) : null,
  };
}

export interface PoolState {
  address: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  poolBaseTokenAccount: PublicKey;
  poolQuoteTokenAccount: PublicKey;
  coinCreator: PublicKey | null;
  /** Signed; 0 on layouts that predate the field. */
  virtualQuoteReserves: bigint;
}
export function decodePool(address: PublicKey, data: Uint8Array): PoolState {
  if (data.length < 211) throw new Error("not a PumpSwap pool account");
  const d = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const key = (o: number) => new PublicKey(d.subarray(o, o + 32));
  return {
    address,
    baseMint: key(43),
    quoteMint: key(75),
    poolBaseTokenAccount: key(139),
    poolQuoteTokenAccount: key(171),
    coinCreator: d.length >= 243 ? key(211) : null,
    virtualQuoteReserves: d.length >= 261 ? (d.readBigInt64LE(253) << 64n) + d.readBigUInt64LE(245) : 0n,
  };
}
/** `amount` of an SPL Token / Token-2022 token account. */
export function tokenAccountAmount(data: Uint8Array): bigint {
  if (data.length < 72) return 0n;
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).readBigUInt64LE(64);
}

export interface CoinMarket {
  mint: PublicKey;
  curve: CurveState | null;
  pool: (PoolState & { baseReserves: bigint; quoteReserves: bigint }) | null;
  /** The curve is complete and the canonical pool exists. */
  graduated: boolean;
  /** Where the coin trades now; null when the coin does not exist or sits between completion and migration. */
  venue: "curve" | "pool" | null;
  /** Spot price in lamports per whole token (1e6 base units) at the current reserves, before fees. */
  priceLamportsPerToken: bigint | null;
  /** Why the vault can never serve this coin, or null when it can (or the coin does not exist yet). */
  unsupportedReason: string | null;
}

const ownedBy = (a: AccountInfo<Buffer> | null, owner: PublicKey) => !!a && a.owner.equals(owner);

/** Why `activate` would fail for this curve, mirroring the program's `bind_checks`. */
export function unsupportedReason(curve: CurveState, inbox: PublicKey, mintOwner: PublicKey | null): string | null {
  if (!curve.creator.equals(inbox)) return "the coin's pump.fun creator is not this vault's inbox";
  if (curve.quoteMint && !curve.quoteMint.equals(WSOL_MINT) && !curve.quoteMint.equals(PublicKey.default)) return "the coin is not paired with SOL";
  if (curve.isMayhemMode) return "mayhem-mode coins are not supported";
  if (curve.isCashbackCoin) return "cashback coins are not supported";
  if (curve.isHolderReward) return "pump.fun holder-reward coins are not supported";
  if (mintOwner && !mintOwner.equals(TOKEN_2022_PROGRAM_ID)) return "the coin is not a Token-2022 mint";
  return null;
}

/** Curve and pool of one coin in a single round trip (plus one for pool reserves after graduation). */
export async function getCoinMarket(connection: Connection, mint: PublicKey, ref?: ProgramRef): Promise<CoinMarket> {
  const poolKey = canonicalPoolPda(mint);
  const [curveInfo, poolInfo, mintInfo] = await connection.getMultipleAccountsInfo([bondingCurvePda(mint), poolKey, mint]);
  const curve = ownedBy(curveInfo ?? null, PUMP_PROGRAM_ID) ? decodeCurve(bondingCurvePda(mint), curveInfo!.data) : null;
  let pool: CoinMarket["pool"] = null;
  if (ownedBy(poolInfo ?? null, PUMP_AMM_PROGRAM_ID)) {
    const p = decodePool(poolKey, poolInfo!.data);
    const [base, quote] = await connection.getMultipleAccountsInfo([p.poolBaseTokenAccount, p.poolQuoteTokenAccount]);
    pool = { ...p, baseReserves: base ? tokenAccountAmount(base.data) : 0n, quoteReserves: (quote ? tokenAccountAmount(quote.data) : 0n) + p.virtualQuoteReserves };
  }
  const graduated = !!curve?.complete && !!pool;
  const venue = pool ? "pool" : curve && !curve.complete ? "curve" : null;
  let price: bigint | null = null;
  if (venue === "pool" && pool && pool.baseReserves > 0n) price = (pool.quoteReserves * 1_000_000n) / pool.baseReserves;
  else if (venue === "curve" && curve && curve.virtualToken > 0n) price = (curve.virtualQuote * 1_000_000n) / curve.virtualToken;
  return {
    mint,
    curve,
    pool,
    graduated,
    venue,
    priceLamportsPerToken: price,
    unsupportedReason: curve && ref ? unsupportedReason(curve, inboxPda(ref.programId, mint), mintInfo?.owner ?? null) : null,
  };
}

export interface CoinListing {
  vault: VaultState;
  curve: CurveState | null;
  /** True once the bonding curve is complete (the coin trades, or is about to trade, on PumpSwap). */
  curveComplete: boolean;
  inboxLamports: bigint;
  /** Fees that arrived on the inbox and are not split yet. */
  unbookedLamports: bigint;
}
/** Vaults plus their bonding curves and inbox balances, in batches of 100 accounts per RPC call. */
export async function listCoins(connection: Connection, opts: ListVaultsOptions): Promise<CoinListing[]> {
  const vaults = await listVaults(connection, opts);
  const keys = vaults.flatMap((v) => [bondingCurvePda(v.mint), v.inbox]);
  const infos: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) infos.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + 100))));
  return vaults.map((vault, i) => {
    const c = infos[i * 2] ?? null;
    const inboxLamports = BigInt(infos[i * 2 + 1]?.lamports ?? 0);
    const curve = ownedBy(c, PUMP_PROGRAM_ID) ? decodeCurve(bondingCurvePda(vault.mint), c!.data) : null;
    return { vault, curve, curveComplete: !!curve?.complete, inboxLamports, unbookedLamports: unbookedLamports(inboxLamports, vault) };
  });
}

export interface CoinMetadata {
  name: string;
  symbol: string;
  uri: string;
}
/** Name, ticker and metadata URI from the mint's Token-2022 metadata extension; null when there is none. */
export async function getCoinMetadata(connection: Connection, mint: PublicKey): Promise<CoinMetadata | null> {
  try {
    const m = await getTokenMetadata(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    return m ? { name: m.name, symbol: m.symbol, uri: m.uri } : null;
  } catch {
    return null;
  }
}
