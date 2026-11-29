// Reading bop_vault and pump.fun accounts.
import { Buffer } from "buffer";
import type BN from "bn.js";
import { type AccountInfo, type Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getTokenMetadata } from "@solana/spl-token";
import { FIXED_SUPPLY, INBOX_RESERVE_LAMPORTS, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, QUOTE_SOL, WSOL_MINT } from "./constants.js";
import { bondingCurvePda, canonicalPoolPda, devEpochPda, epochPda, inboxPda, milestonesPda, platformPda, vaultPda } from "./pda.js";
import { getProgram, type RawPlatformAccount, type RawRewardEpochAccount, type RawVaultAccount, type RawMilestonesAccount } from "./program.js";
import { normalizeQuoteMint, type QuoteKind, type QuoteRef } from "./quote.js";

const big = (b: BN) => BigInt(b.toString());

/** One fee split: four shares of what is left after the platform fee, summing to 10000. */
export interface SplitState {
  buybackBps: number;
  holdersBps: number;
  /** Shared between the team members by their own basis points. */
  creatorBps: number;
  /** F4: set aside for burn milestones (SOL and USDC coins only). */
  reserveBps: number;
}
export interface TeamMemberState {
  wallet: PublicKey;
  /** Share of the creator share; the team sums to 10000. */
  bps: number;
  /** Credited and not paid yet, in quote units. */
  owed: bigint;
}

export interface VaultState {
  address: PublicKey;
  inbox: PublicKey;
  mint: PublicKey;
  /** The launcher: may change rules until locked. */
  authority: PublicKey;
  /** Receives the vested (creator) part of the locked dev buy. Fee payouts go to `team`. */
  creatorWallet: PublicKey;
  locked: boolean;
  /** True once the program has checked the coin on pump.fun. Until then the vault enforces NOTHING: show its rules as "not bound". */
  active: boolean;
  createdAt: bigint;
  // ---- quote ----
  quote: QuoteRef;
  /** Decimals of the quote token (9 for SOL); 0 until the vault is bound. */
  quoteDecimals: number;
  /** The curve's starting virtual quote reserves; the per-coin size unit. 0 until bound. */
  seed: bigint;
  /** Milestone reading at which the curve completes; 0 when the vault was bound after migration (show "unknown"). */
  gradCap: bigint;
  /** pump.fun's per-coin creator fee rate recorded at binding (0 = schedule). A record of the launch, not the rate in force. */
  pumpCreatorFeeBpsAtLaunch: number;
  /** Custom pairs: lamports left on the inbox for pump.fun's account rents. */
  rentPrepaidLamports: bigint;
  // ---- rules ----
  platformFeeBps: number;
  /** [while on the bonding curve, after graduation]. */
  splits: [SplitState, SplitState];
  /** `splits[1]` once `graduated`, else `splits[0]`. */
  splitInForce: SplitState;
  team: TeamMemberState[];
  buybackMaxSpend: bigint;
  buybackMinIntervalSecs: bigint;
  buybackMaxSlippageBps: number;
  /** 0 one snapshot per epoch, 1 loyalty weighting. */
  loyaltyMode: number;
  loyaltyBoostBps: number;
  loyaltyLookbackSecs: bigint;
  /** Coin base units a wallet must hold to count in a sample; 0 = no minimum. */
  minEligibleBalance: bigint;
  /** Unix time after which the whole burn reserve goes to buybacks; 0 = none. */
  reserveDeadlineTs: bigint;
  // ---- graduation and binding ----
  /** The latch: fees booked from now on use `splits[1]`. */
  graduated: boolean;
  graduatedAt: bigint;
  graduatedSlot: bigint;
  completionNotedAt: bigint;
  /** Non-zero: pump.fun has redirected this coin's creator fees; the vault earns nothing any more. */
  detachedAt: bigint;
  // ---- buckets, in quote units ----
  buybackAmount: bigint;
  rewardsAmount: bigint;
  rewardsReservedAmount: bigint;
  platformAmount: bigint;
  devBuyPendingAmount: bigint;
  reserveAmount: bigint;
  /** Sum of the fired milestones' release shares; 10000 once everything is released. */
  reserveCumBps: number;
  /** Sum of `team[i].owed`. */
  teamOwedTotal: bigint;
  // ---- lifetime counters ----
  totalCollected: bigint;
  totalBuybackSpent: bigint;
  /** Only what the vault burned itself. For "total burned" use 1e15 minus the mint's supply. */
  totalTokensBurned: bigint;
  totalRewardsClaimed: bigint;
  totalTeamPaid: bigint;
  totalPlatformPaid: bigint;
  totalReserveBooked: bigint;
  totalReserveReleased: bigint;
  lastBuybackTs: bigint;
  nextEpoch: bigint;
  lastEpochPostedAt: bigint;
  // ---- dev lock ----
  devCliffSecs: bigint;
  devVestingSecs: bigint;
  devBuyDone: boolean;
  devLockStartTs: bigint;
  devLockedTokens: bigint;
  /** What went to the creator wallet so far. */
  devReleasedTokens: bigint;
  /** True when a milestone releases dev tokens to holders. */
  devHasShares: boolean;
  /** Carved out for holders at the dev buy; never vests to the creator. */
  devHolderAllocTokens: bigint;
  /** `devLockedTokens - devHolderAllocTokens`: what the cliff and vesting apply to. */
  devCreatorPortionTokens: bigint;
  devDistPendingTokens: bigint;
  devDistReservedTokens: bigint;
  devDistClaimedTokens: bigint;
  devDistBurnedTokens: bigint;
  nextDevEpoch: bigint;
  lastDevEpochPostedAt: bigint;
  // ---- loyalty sampling ----
  /** All zero when no sampling period is open. */
  sampleCommitment: Uint8Array;
  samplePeriodOpen: boolean;
  samplePeriodIndex: bigint;
  samplePeriodStartSlot: bigint;
  samplePeriodSlots: bigint;
  samplePeriodsRevealed: bigint;
  lastRevealedEndSlot: bigint;
  // ---- milestones ----
  hasMilestones: boolean;
  msFirstThreshold: bigint;
  msMinDevThreshold: bigint;
}

const toSplit = (s: { buybackBps: number; holdersBps: number; creatorBps: number; reserveBps: number }): SplitState => ({ buybackBps: s.buybackBps, holdersBps: s.holdersBps, creatorBps: s.creatorBps, reserveBps: s.reserveBps });

export function toVaultState(programId: PublicKey, address: PublicKey, a: RawVaultAccount): VaultState {
  const splits: [SplitState, SplitState] = [toSplit(a.splits[0]!), toSplit(a.splits[1]!)];
  const team: TeamMemberState[] = a.team.slice(0, a.teamLen).map((t, i) => ({ wallet: t.wallet, bps: t.bps, owed: big(a.teamOwed[i]!) }));
  const commitment = Uint8Array.from(a.sampleCommitment);
  const locked = big(a.devLockedTokens);
  const holderAlloc = big(a.devHolderAllocTokens);
  return {
    address,
    inbox: inboxPda(programId, a.mint),
    mint: a.mint,
    authority: a.authority,
    creatorWallet: a.creatorWallet,
    locked: a.locked,
    active: a.active,
    createdAt: big(a.createdAt),
    quote: { kind: a.quoteKind as QuoteKind, mint: a.quoteMint, tokenProgram: a.quoteKind === QUOTE_SOL ? TOKEN_PROGRAM_ID : a.quoteTokenProgram },
    quoteDecimals: a.quoteDecimals,
    seed: big(a.seed),
    gradCap: big(a.gradCap),
    pumpCreatorFeeBpsAtLaunch: a.pumpCreatorFeeBpsAtLaunch,
    rentPrepaidLamports: big(a.rentPrepaidLamports),
    platformFeeBps: a.platformFeeBps,
    splits,
    splitInForce: a.graduated ? splits[1] : splits[0],
    team,
    buybackMaxSpend: big(a.buybackMaxSpend),
    buybackMinIntervalSecs: big(a.buybackMinIntervalSecs),
    buybackMaxSlippageBps: a.buybackMaxSlippageBps,
    loyaltyMode: a.loyaltyMode,
    loyaltyBoostBps: a.loyaltyBoostBps,
    loyaltyLookbackSecs: big(a.loyaltyLookbackSecs),
    minEligibleBalance: big(a.minEligibleBalance),
    reserveDeadlineTs: big(a.reserveDeadlineTs),
    graduated: a.graduated,
    graduatedAt: big(a.graduatedAt),
    graduatedSlot: big(a.graduatedSlot),
    completionNotedAt: big(a.completionNotedAt),
    detachedAt: big(a.detachedAt),
    buybackAmount: big(a.buybackAmount),
    rewardsAmount: big(a.rewardsAmount),
    rewardsReservedAmount: big(a.rewardsReservedAmount),
    platformAmount: big(a.platformAmount),
    devBuyPendingAmount: big(a.devBuyPendingAmount),
    reserveAmount: big(a.reserveAmount),
    reserveCumBps: a.reserveCumBps,
    teamOwedTotal: team.reduce((n, t) => n + t.owed, 0n),
    totalCollected: big(a.totalCollected),
    totalBuybackSpent: big(a.totalBuybackSpent),
    totalTokensBurned: big(a.totalTokensBurned),
    totalRewardsClaimed: big(a.totalRewardsClaimed),
    totalTeamPaid: big(a.totalTeamPaid),
    totalPlatformPaid: big(a.totalPlatformPaid),
    totalReserveBooked: big(a.totalReserveBooked),
    totalReserveReleased: big(a.totalReserveReleased),
    lastBuybackTs: big(a.lastBuybackTs),
    nextEpoch: big(a.nextEpoch),
    lastEpochPostedAt: big(a.lastEpochPostedAt),
    devCliffSecs: big(a.devCliffSecs),
    devVestingSecs: big(a.devVestingSecs),
    devBuyDone: a.devBuyDone,
    devLockStartTs: big(a.devLockStartTs),
    devLockedTokens: locked,
    devReleasedTokens: big(a.devReleasedTokens),
    devHasShares: a.devHasShares,
    devHolderAllocTokens: holderAlloc,
    devCreatorPortionTokens: locked - holderAlloc,
    devDistPendingTokens: big(a.devDistPendingTokens),
    devDistReservedTokens: big(a.devDistReservedTokens),
    devDistClaimedTokens: big(a.devDistClaimedTokens),
    devDistBurnedTokens: big(a.devDistBurnedTokens),
    nextDevEpoch: big(a.nextDevEpoch),
    lastDevEpochPostedAt: big(a.lastDevEpochPostedAt),
    sampleCommitment: commitment,
    samplePeriodOpen: commitment.some((b) => b !== 0),
    samplePeriodIndex: big(a.samplePeriodIndex),
    samplePeriodStartSlot: big(a.samplePeriodStartSlot),
    samplePeriodSlots: big(a.samplePeriodSlots),
    samplePeriodsRevealed: big(a.samplePeriodsRevealed),
    lastRevealedEndSlot: big(a.lastRevealedEndSlot),
    hasMilestones: a.hasMilestones,
    msFirstThreshold: big(a.msFirstThreshold),
    msMinDevThreshold: big(a.msMinDevThreshold),
  };
}

/** Quote units that already belong to a bucket (the program's `accounted`). */
export const accountedAmount = (v: VaultState) =>
  v.buybackAmount + v.rewardsAmount + v.rewardsReservedAmount + v.platformAmount + v.devBuyPendingAmount + v.reserveAmount + v.teamOwedTotal;
/**
 * Quote units the vault holds that the next collect or sync will split.
 * `held` is the inbox's lamports for a SOL coin (the rent reserve is taken off
 * here) and the balance of the inbox quote account for a token quote.
 */
export function unbookedAmount(held: bigint, v: VaultState, reserve: bigint = INBOX_RESERVE_LAMPORTS): bigint {
  const u = held - (v.quote.kind === QUOTE_SOL ? reserve : 0n) - accountedAmount(v);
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
  /** Bit 0 SOL (always allowed), bit 1 USDC, bit 2 quote-control token, bit 3 pump.fun coin. Checked when a vault is created. */
  allowedQuoteKinds: number;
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
    allowedQuoteKinds: p.allowedQuoteKinds | 1,
  };
}
/** Whether new launches on this quote kind are switched on. */
export const isQuoteKindAllowed = (p: Pick<PlatformState, "allowedQuoteKinds">, kind: QuoteKind) => kind === QUOTE_SOL || (p.allowedQuoteKinds & (1 << kind)) !== 0;
/** The platform config, or null before `initialize_platform` has run on this cluster. */
export async function getPlatformState(connection: Connection, { programId }: ProgramRef): Promise<PlatformState | null> {
  const address = platformPda(programId);
  const raw = await getProgram(connection, programId).account.platform.fetchNullable(address);
  return raw ? toPlatformState(address, raw) : null;
}

/** 0: a fee epoch paid in the quote token. 1: a dev-token epoch paid in the coin. */
export type EpochAsset = 0 | 1;
export interface RewardEpochState {
  address: PublicKey;
  vault: PublicKey;
  epochId: bigint;
  asset: EpochAsset;
  merkleRoot: Uint8Array;
  /** Quote units for a fee epoch, coin base units for a dev-token epoch. */
  totalAmount: bigint;
  claimedAmount: bigint;
  numLeaves: number;
  claimedCount: number;
  postedAt: bigint;
  /** Claims are rejected before this time. */
  claimStart: bigint;
  expiresAt: bigint;
  minLeafAmount: bigint;
  payer: PublicKey;
  /** keccak256 of the published epoch file. */
  commitment: Uint8Array;
  /** The vault's loyalty mode when the epoch was posted. */
  weighting: number;
  /** Dev-token epochs: the fired milestone this epoch pays. */
  milestoneIndex: number;
  claimedBitmap: Uint8Array;
}
export function toRewardEpochState(address: PublicKey, e: RawRewardEpochAccount): RewardEpochState {
  return {
    address,
    vault: e.vault,
    epochId: big(e.epochId),
    asset: (e.asset === 1 ? 1 : 0) as EpochAsset,
    merkleRoot: Uint8Array.from(e.merkleRoot),
    totalAmount: big(e.totalAmount),
    claimedAmount: big(e.claimedAmount),
    numLeaves: e.numLeaves,
    claimedCount: e.claimedCount,
    postedAt: big(e.postedAt),
    claimStart: big(e.claimStart),
    expiresAt: big(e.expiresAt),
    minLeafAmount: big(e.minLeafAmount),
    payer: e.payer,
    commitment: Uint8Array.from(e.commitment),
    weighting: e.weighting,
    milestoneIndex: e.milestoneIndex,
    claimedBitmap: Uint8Array.from(e.claimedBitmap),
  };
}
/** Whether leaf `index` of an epoch has been claimed (out-of-range counts as claimed, like on-chain). */
export function isRewardClaimed(epoch: Pick<RewardEpochState, "claimedBitmap">, index: number): boolean {
  const byte = epoch.claimedBitmap[index >> 3];
  return byte === undefined ? true : (byte & (1 << (index & 7))) !== 0;
}
/** Address of an epoch account of either kind. */
export const epochAddress = (programId: PublicKey, mint: PublicKey, epochId: bigint | number, asset: EpochAsset = 0) =>
  (asset === 1 ? devEpochPda : epochPda)(programId, vaultPda(programId, mint), epochId);
/** A fee epoch (default) or, with `asset: 1`, a dev-token epoch. Null once it is closed. */
export async function getRewardEpoch(connection: Connection, mint: PublicKey, epochId: bigint | number, { programId, asset = 0 }: ProgramRef & { asset?: EpochAsset }): Promise<RewardEpochState | null> {
  const address = epochAddress(programId, mint, epochId, asset);
  const raw = await getProgram(connection, programId).account.rewardEpoch.fetchNullable(address);
  return raw ? toRewardEpochState(address, raw) : null;
}
export const getDevEpoch = (connection: Connection, mint: PublicKey, epochId: bigint | number, ref: ProgramRef) => getRewardEpoch(connection, mint, epochId, { ...ref, asset: 1 });

// ---- milestones ---------------------------------------------------------------------
export interface MilestoneState {
  index: number;
  /** Price in quote units x 1,000,000,000 coins (fixed supply), in quote units. */
  threshold: bigint;
  /** F4: share of all burn-reserve fees this milestone releases. */
  reserveReleaseBps: number;
  /** F5: share of the locked dev tokens this milestone releases to eligible holders. */
  devReleaseBps: number;
  fired: boolean;
  firedAt: bigint;
  firedSlot: bigint;
  /** Slot the confirming window opened at: holder weights for the dev tokens are taken before it. */
  windowStartSlotAtFire: bigint;
  goodAtFire: number;
  badAtFire: number;
  /** Dev tokens this milestone released that no token epoch has taken yet. */
  devPendingTokens: bigint;
}
export interface MarketObservation {
  slot: bigint;
  ts: bigint;
  marketCap: bigint;
  depth: bigint;
  onPool: boolean;
}
export interface MilestonesState {
  address: PublicKey;
  vault: PublicKey;
  count: number;
  /** Index of the first milestone not fired; equals `count` when all have fired. */
  next: number;
  confirmSecs: bigint;
  /** Number of intervals the confirmation window is cut into. */
  intervals: number;
  /** Good intervals needed to confirm, and bad ones that disarm. */
  needGood: number;
  maxBad: number;
  windowOpen: boolean;
  /** The window is confirmed and waits for `fire_milestone`. */
  ready: boolean;
  windowStartTs: bigint;
  windowStartSlot: bigint;
  good: number;
  bad: number;
  curIdx: number;
  lastReadingTs: bigint;
  lastDisarmTs: bigint;
  items: MilestoneState[];
  /** The last readings, newest last (at most 16). For display; the rules do not use them. */
  recent: MarketObservation[];
}
export function toMilestonesState(address: PublicKey, m: RawMilestonesAccount): MilestonesState {
  const items: MilestoneState[] = m.items.slice(0, m.count).map((x, index) => ({
    index,
    threshold: big(x.threshold),
    reserveReleaseBps: x.reserveReleaseBps,
    devReleaseBps: x.devReleaseBps,
    fired: big(x.firedAt) !== 0n,
    firedAt: big(x.firedAt),
    firedSlot: big(x.firedSlot),
    windowStartSlotAtFire: big(x.windowStartSlotAtFire),
    goodAtFire: x.goodAtFire,
    badAtFire: x.badAtFire,
    devPendingTokens: big(m.devPending[index]!),
  }));
  const ring = m.ring.map((o) => ({ slot: big(o.slot), ts: big(o.ts), marketCap: big(o.marketCap), depth: big(o.depth), onPool: o.onPool }));
  const head = m.ringHead % ring.length;
  const recent = [...ring.slice(head), ...ring.slice(0, head)].filter((o) => o.slot > 0n);
  const maxBad = Math.floor(m.intervals / 10);
  return {
    address,
    vault: m.vault,
    count: m.count,
    next: m.next,
    confirmSecs: big(m.confirmSecs),
    intervals: m.intervals,
    needGood: m.intervals - 2 * maxBad,
    maxBad,
    windowOpen: m.windowOpen,
    ready: m.ready,
    windowStartTs: big(m.windowStartTs),
    windowStartSlot: big(m.windowStartSlot),
    good: m.good,
    bad: m.bad,
    curIdx: m.curIdx,
    lastReadingTs: big(m.lastReadingTs),
    lastDisarmTs: big(m.lastDisarmTs),
    items,
    recent,
  };
}
/** The coin's milestone table and window state; null when the launch set no milestones. */
export async function getMilestones(connection: Connection, mint: PublicKey, { programId }: ProgramRef): Promise<MilestonesState | null> {
  const address = milestonesPda(programId, mint);
  const raw = await getProgram(connection, programId).account.milestones.fetchNullable(address);
  return raw ? toMilestonesState(address, raw) : null;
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

/** Epochs of one coin that still exist on-chain (expired and cancelled epochs are closed), oldest first. `asset` filters fee (0) or dev-token (1) epochs. */
export async function listRewardEpochs(connection: Connection, mint: PublicKey, { programId, asset }: ProgramRef & { asset?: EpochAsset }): Promise<RewardEpochState[]> {
  const program = getProgram(connection, programId);
  const all = await program.account.rewardEpoch.all([{ memcmp: { offset: 8, bytes: vaultPda(programId, mint).toBase58() } }]);
  return all
    .map((a) => toRewardEpochState(a.publicKey, a.account))
    .filter((e) => asset === undefined || e.asset === asset)
    .sort((a, b) => (a.asset !== b.asset ? a.asset - b.asset : a.epochId < b.epochId ? -1 : a.epochId > b.epochId ? 1 : 0));
}

// ---- pump.fun accounts --------------------------------------------------------------
export interface CurveState {
  address: PublicKey;
  virtualToken: bigint;
  virtualQuote: bigint;
  realToken: bigint;
  realQuote: bigint;
  complete: boolean;
  creator: PublicKey;
  isMayhemMode: boolean;
  isCashbackCoin: boolean;
  isHolderReward: boolean;
  /** Wrapped SOL for a SOL coin (the curve stores the zero key). */
  quoteMint: PublicKey;
  /** The coin's own creator fee rate (custom pairs); 0 = pump.fun's schedule. */
  creatorFeeBps: bigint;
  /** `initial_virtual_quote_reserves`: the seed. 0 on layouts that predate the field. */
  seed: bigint;
  /** True once `migrate_v2` has moved everything to the pool (every reserve is zero). */
  migrated: boolean;
}
/** The fields of pump's BondingCurve the vault reads, at the offsets the program uses. */
export function decodeCurve(address: PublicKey, data: Uint8Array): CurveState {
  if (data.length < 81) throw new Error("not a bonding curve account");
  const d = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const virtualToken = d.readBigUInt64LE(8);
  const realToken = d.readBigUInt64LE(24);
  const complete = d[48] !== 0;
  return {
    address,
    virtualToken,
    virtualQuote: d.readBigUInt64LE(16),
    realToken,
    realQuote: d.readBigUInt64LE(32),
    complete,
    creator: new PublicKey(d.subarray(49, 81)),
    isMayhemMode: d.length > 81 && d[81] !== 0,
    isCashbackCoin: d.length > 82 && d[82] !== 0,
    isHolderReward: d.length > 124 && d[124] !== 0,
    quoteMint: normalizeQuoteMint(d.length >= 115 ? new PublicKey(d.subarray(83, 115)) : null),
    creatorFeeBps: d.length >= 123 ? d.readBigUInt64LE(115) : 0n,
    seed: d.length >= 150 ? d.readBigUInt64LE(142) : 0n,
    migrated: complete && virtualToken === 0n && realToken === 0n,
  };
}

export interface PoolState {
  address: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  poolBaseTokenAccount: PublicKey;
  poolQuoteTokenAccount: PublicKey;
  coinCreator: PublicKey | null;
  /** Signed; 0 on layouts that predate the field. Mirrors pump.fun's boost vault. */
  virtualQuoteReserves: bigint;
  /** The pool's own creator fee rate (custom pairs); 0 = schedule. */
  creatorFeeBps: bigint;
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
    creatorFeeBps: d.length >= 269 ? d.readBigUInt64LE(261) : 0n,
  };
}
/** `amount` of an SPL Token / Token-2022 token account. */
export function tokenAccountAmount(data: Uint8Array): bigint {
  if (data.length < 72) return 0n;
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).readBigUInt64LE(64);
}
/** `supply` (bytes 36..44) and `decimals` (byte 44) of an SPL Token / Token-2022 mint. */
export function decodeMintSupply(data: Uint8Array): { supply: bigint; decimals: number } {
  if (data.length < 45) throw new Error("not a mint account");
  const d = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return { supply: d.readBigUInt64LE(36), decimals: d[44]! };
}

export type Venue = "curve" | "migrating" | "pool";
export interface CoinMarket {
  mint: PublicKey;
  /** Slot the first read answered at. */
  slot: number;
  curve: CurveState | null;
  pool:
    | (PoolState & {
        baseReserves: bigint;
        /** Effective: the pool's quote account plus the signed virtual part. What prices use. */
        quoteReserves: bigint;
        /** What the pool's quote account actually holds. */
        realQuoteReserves: bigint;
      })
    | null;
  /** The quote the coin is priced in; null when the coin does not exist. */
  quoteMint: PublicKey | null;
  quoteTokenProgram: PublicKey | null;
  quoteDecimals: number | null;
  /** The coin's live supply (burns reduce it) and decimals. */
  supply: bigint | null;
  decimals: number;
  /** The curve is complete and the canonical pool exists. */
  graduated: boolean;
  /** "curve" while the curve trades, "migrating" between completion and `migrate_v2` (no trading), "pool" after. Null when the coin does not exist. */
  venue: Venue | null;
  /** Spot price before fees as a fraction: `num / den` quote units per coin base unit. */
  price: { num: bigint; den: bigint } | null;
  /** Spot price in quote units per whole coin (1e6 base units). For SOL coins: lamports per coin. */
  priceQuotePerToken: bigint | null;
  /** The milestone reading: price x a fixed 1,000,000,000 coins, in quote units. Burns do not move it. */
  marketCapFixedSupply: bigint | null;
  /** Price x the live supply, in quote units. The figure pump.fun's fee tiers use on a pool. */
  marketCapLiveSupply: bigint | null;
  /** Why the vault can never serve this coin, or null when it can (or the coin does not exist yet). */
  unsupportedReason: string | null;
}

const ownedBy = (a: AccountInfo<Buffer> | null, owner: PublicKey) => !!a && a.owner.equals(owner);

/** Why binding would fail for this curve, mirroring the checks of the program's `bind_checks` that can be made from the curve and the mint. */
export function unsupportedReason(curve: CurveState, inbox: PublicKey, mintOwner: PublicKey | null, vaultQuoteMint?: PublicKey): string | null {
  if (!curve.creator.equals(inbox)) return "the coin's pump.fun creator is not this vault's inbox";
  if (vaultQuoteMint && !curve.quoteMint.equals(vaultQuoteMint)) return "the coin is not paired with the quote token this vault was created for";
  if (curve.isMayhemMode) return "mayhem-mode coins are not supported";
  if (curve.isCashbackCoin) return "cashback coins are not supported";
  if (curve.isHolderReward) return "pump.fun holder-reward coins are not supported";
  if (mintOwner && !mintOwner.equals(TOKEN_2022_PROGRAM_ID)) return "the coin is not a Token-2022 mint";
  return null;
}

/**
 * Curve, pool, supply and price of one coin on any quote, in two or three
 * round trips. With `ref`, `unsupportedReason` is filled against that
 * program's inbox for the coin (pass `ref.quoteMint`, the vault's quote, to
 * also catch a coin created on another pair).
 */
export async function getCoinMarket(connection: Connection, mint: PublicKey, ref?: ProgramRef & { quoteMint?: PublicKey }): Promise<CoinMarket> {
  const curveKey = bondingCurvePda(mint);
  const first = await connection.getMultipleAccountsInfoAndContext([curveKey, mint], "confirmed");
  const [curveInfo, mintInfo] = first.value;
  const curve = ownedBy(curveInfo ?? null, PUMP_PROGRAM_ID) ? decodeCurve(curveKey, curveInfo!.data) : null;
  const mintState = mintInfo ? decodeMintSupply(mintInfo.data) : null;
  const out: CoinMarket = {
    mint,
    slot: first.context.slot,
    curve,
    pool: null,
    quoteMint: null,
    quoteTokenProgram: null,
    quoteDecimals: null,
    supply: mintState?.supply ?? null,
    decimals: mintState?.decimals ?? 6,
    graduated: false,
    venue: null,
    price: null,
    priceQuotePerToken: null,
    marketCapFixedSupply: null,
    marketCapLiveSupply: null,
    unsupportedReason: null,
  };
  if (!curve) return out;
  const quoteMint = curve.quoteMint;
  out.quoteMint = quoteMint;
  const poolKey = canonicalPoolPda(mint, quoteMint);
  const isSol = quoteMint.equals(WSOL_MINT);
  const [poolInfo, quoteMintInfo] = await connection.getMultipleAccountsInfo(isSol ? [poolKey] : [poolKey, quoteMint], "confirmed");
  out.quoteTokenProgram = isSol ? TOKEN_PROGRAM_ID : (quoteMintInfo?.owner ?? null);
  out.quoteDecimals = isSol ? 9 : quoteMintInfo ? decodeMintSupply(quoteMintInfo.data).decimals : null;
  if (ownedBy(poolInfo ?? null, PUMP_AMM_PROGRAM_ID)) {
    const p = decodePool(poolKey, poolInfo!.data);
    const [base, quote] = await connection.getMultipleAccountsInfo([p.poolBaseTokenAccount, p.poolQuoteTokenAccount], "confirmed");
    const real = quote ? tokenAccountAmount(quote.data) : 0n;
    const effective = real + p.virtualQuoteReserves;
    out.pool = { ...p, baseReserves: base ? tokenAccountAmount(base.data) : 0n, quoteReserves: effective > 0n ? effective : 0n, realQuoteReserves: real };
  }
  out.graduated = curve.complete && !!out.pool;
  out.venue = out.pool ? "pool" : curve.complete ? "migrating" : "curve";
  if (out.venue === "pool" && out.pool && out.pool.baseReserves > 0n) out.price = { num: out.pool.quoteReserves, den: out.pool.baseReserves };
  else if (out.venue === "curve" && curve.virtualToken > 0n) out.price = { num: curve.virtualQuote, den: curve.virtualToken };
  if (out.price) {
    out.priceQuotePerToken = (out.price.num * 10n ** BigInt(out.decimals)) / out.price.den;
    out.marketCapFixedSupply = (out.price.num * FIXED_SUPPLY) / out.price.den;
    if (out.supply !== null) out.marketCapLiveSupply = (out.price.num * out.supply) / out.price.den;
  }
  if (ref) out.unsupportedReason = unsupportedReason(curve, inboxPda(ref.programId, mint), mintInfo?.owner ?? null, ref.quoteMint);
  return out;
}

export interface CoinListing {
  vault: VaultState;
  curve: CurveState | null;
  /** True once the bonding curve is complete (the coin trades, or is about to trade, on PumpSwap). */
  curveComplete: boolean;
  /** What the vault holds in its quote: the inbox's lamports (SOL coin) or the inbox quote account's balance. */
  held: bigint;
  /** Fees that arrived and are not split yet, in quote units. */
  unbookedAmount: bigint;
}
/** Vaults plus their bonding curves and balances, in batches of 99 accounts per RPC call. */
export async function listCoins(connection: Connection, opts: ListVaultsOptions): Promise<CoinListing[]> {
  const vaults = await listVaults(connection, opts);
  const quoteAccount = (v: VaultState) => (v.quote.kind === QUOTE_SOL ? v.inbox : PublicKey.findProgramAddressSync([v.inbox.toBytes(), v.quote.tokenProgram.toBytes(), v.quote.mint.toBytes()], new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"))[0]);
  const keys = vaults.flatMap((v) => [bondingCurvePda(v.mint), v.inbox, quoteAccount(v)]);
  const infos: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < keys.length; i += 99) infos.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + 99))));
  return vaults.map((vault, i) => {
    const c = infos[i * 3] ?? null;
    const curve = ownedBy(c, PUMP_PROGRAM_ID) ? decodeCurve(bondingCurvePda(vault.mint), c!.data) : null;
    const held = vault.quote.kind === QUOTE_SOL ? BigInt(infos[i * 3 + 1]?.lamports ?? 0) : infos[i * 3 + 2] ? tokenAccountAmount(infos[i * 3 + 2]!.data) : 0n;
    return { vault, curve, curveComplete: !!curve?.complete, held, unbookedAmount: unbookedAmount(held, vault) };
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
