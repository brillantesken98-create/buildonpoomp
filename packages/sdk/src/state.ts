// Reading bop_vault and pump.fun accounts.
import { Buffer } from "buffer";
import type BN from "bn.js";
import { type AccountInfo, type Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, getTokenMetadata } from "@solana/spl-token";
import { FIXED_SUPPLY, HELD_STATUS, INBOX_RESERVE_LAMPORTS, MAX_TEAM, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, QUOTE_SOL, WSOL_MINT } from "./constants.js";
import { PUMP_LAYOUT } from "./generated/pump-layout.js";
import { ammCreatorVaultAuthorityPda, bondingCurvePda, canonicalPoolPda, devEpochPda, epochPda, heldSharePda, inboxPda, milestonesPda, platformPda, pumpCreatorVaultPda, vaultPda } from "./pda.js";
import { getProgram, type BopVault, type RawPlatformAccount, type RawRewardEpochAccount, type RawVaultAccount, type RawMilestonesAccount, type RawHeldShareAccount } from "./program.js";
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
  // ---- version 3. All zero on a vault made by version 2 code; 0 = feature off. ----
  /** F1: seconds the holder bucket may sit unpaid before anyone may move it to the buyback. 0 = no fallback. */
  rewardsStallSecs: number;
  /** F1: when the holder bucket became due (unix seconds). 0 = not due; see `rewardsStallAt`. */
  rewardsDueSince: bigint;
  /** F3: slots after the coin's creation whose buys never count for rewards. 0 = no rule. Nothing on chain acts on it. */
  sniperWindowSlots: number;
  /** F6: 0 the dev lock's clock starts at the dev buy, 1 at the graduation latch. */
  devVestStart: number;
  /** F5: seconds the creator's fee share is held before the creator may collect it. 0 = off. */
  trialSecs: number;
  /** F5: 0 off or not started, 1 running, 2 collected, 3 walked away, 4 lapsed (`TRIAL_STATE`). */
  trialState: number;
  /** F5: when the hold ends (unix seconds); set at binding, not at launch. */
  trialEndTs: bigint;
  /** F5: quote units held by the hold. Part of `accountedAmount`. */
  trialEscrowAmount: bigint;
  /** F7: bit i is set when slot i's claim link expired; that slot's share books to the buyback from then on. */
  heldExpired: number;
  /** F1: last time the stall period changed or a dev round was cancelled (the notice anchor). */
  stallAnchorTs: bigint;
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
    rewardsStallSecs: a.rewardsStallSecs,
    rewardsDueSince: big(a.rewardsDueSince),
    sniperWindowSlots: a.sniperWindowSlots,
    devVestStart: a.devVestStart,
    trialSecs: a.trialSecs,
    trialState: a.trialState,
    trialEndTs: big(a.trialEndTs),
    trialEscrowAmount: big(a.trialEscrowAmount),
    heldExpired: a.heldExpired,
    stallAnchorTs: big(a.stallAnchorTs),
  };
}

/** Quote units that already belong to a bucket (the program's `accounted`). */
export const accountedAmount = (v: VaultState) =>
  v.buybackAmount + v.rewardsAmount + v.rewardsReservedAmount + v.platformAmount + v.devBuyPendingAmount + v.reserveAmount + v.trialEscrowAmount + v.teamOwedTotal;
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

// ---- F7: held team shares ---------------------------------------------------------
/** One team share that waits in the vault for its claim link. */
export interface HeldShareState {
  /** The HeldShare PDA itself, which is also `vault.team[slot].wallet` while the share is held. */
  address: PublicKey;
  vault: PublicKey;
  mint: PublicKey;
  /** Paid the rent; the only key that may close the account once it is spent. */
  payer: PublicKey;
  /** The one-off key inside the claim link. Never derived from a wallet signature. */
  claimKey: PublicKey;
  /** The wallet the link pointed the slot at; the zero address until claimed. */
  wallet: PublicKey;
  /** Team index 0 to 7. */
  slot: number;
  bump: number;
  /** 1 = claim link (`HELD_KIND_LINK`); nothing else exists. */
  kind: number;
  /** 0 open, 2 claimed, 3 expired (`HELD_STATUS`). */
  status: number;
  /** Open after this (unix seconds) and anyone may expire it; the share then books to buy and burn. */
  deadlineTs: bigint;
  createdAt: bigint;
  /** 0 until claimed. */
  claimedAt: bigint;
  // ---- read off the three bytes above ----
  /** `status === HELD_STATUS.open`. */
  open: boolean;
  claimed: boolean;
  /** Marked expired on chain. For "the deadline has passed", use `deadlineTs` against your own clock. */
  expired: boolean;
}

const toHeldShareState = (address: PublicKey, h: RawHeldShareAccount): HeldShareState => ({
  address,
  vault: h.vault,
  mint: h.mint,
  payer: h.payer,
  claimKey: h.claimKey,
  wallet: h.wallet,
  slot: h.slot,
  bump: h.bump,
  kind: h.kind,
  status: h.status,
  deadlineTs: big(h.deadlineTs),
  createdAt: big(h.createdAt),
  claimedAt: big(h.claimedAt),
  open: h.status === HELD_STATUS.open,
  claimed: h.status === HELD_STATUS.claimed,
  expired: h.status === HELD_STATUS.expired,
});

/**
 * Reads a HeldShare out of raw account data (the 8-byte discriminator
 * included). Throws when the bytes are not a HeldShare of this program.
 */
export function decodeHeldShare(connection: Connection, programId: PublicKey, address: PublicKey, data: Uint8Array): HeldShareState {
  const raw = getProgram(connection, programId).coder.accounts.decode<RawHeldShareAccount>("heldShare", Buffer.from(data));
  return toHeldShareState(address, raw);
}

/** One slot's held share, or null when that slot was never registered (or the account was closed). */
export async function getHeldShare(connection: Connection, mint: PublicKey, slot: number, { programId }: ProgramRef): Promise<HeldShareState | null> {
  const address = heldSharePda(programId, mint, slot);
  const raw = await getProgram(connection, programId).account.heldShare.fetchNullable(address);
  return raw ? toHeldShareState(address, raw) : null;
}

/**
 * Every held share of a coin, by slot (one `getMultipleAccounts` call for the
 * eight addresses). A slot with no HeldShare account is left out, so an empty
 * list means the coin has no claim-link shares at all.
 */
export async function getHeldShares(connection: Connection, mint: PublicKey, { programId }: ProgramRef): Promise<HeldShareState[]> {
  const addresses = Array.from({ length: MAX_TEAM }, (_, slot) => heldSharePda(programId, mint, slot));
  const infos = await connection.getMultipleAccountsInfo(addresses, "confirmed");
  const out: HeldShareState[] = [];
  for (const [i, info] of infos.entries()) {
    if (!info || !info.owner.equals(programId) || info.data.length < 8) continue;
    try {
      out.push(decodeHeldShare(connection, programId, addresses[i]!, info.data));
    } catch {
      // an account of ours at that address holding something else: not a held share
    }
  }
  return out;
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
  /**
   * P0.7: creator fees pump.fun is holding on the curve itself
   * (`BondingCurve.creator_fee`), waiting for a sweep. They belong to this
   * coin's vault and the next `collect` brings them in. 0 on a curve shorter
   * than the field.
   */
  creatorFeeWaiting: bigint;
  /** pump.fun's own unswept protocol fees on the curve. Never ours; shown so a "waiting" figure can be explained. */
  protocolFeesWaiting: bigint;
  /** `created_at_slot`: the slot the coin was created in, for the first-slot fee and the early rule. 0 on a curve shorter than the field. */
  createdAtSlot: bigint;
  /** True once `migrate_v2` has moved everything to the pool (every reserve is zero). */
  migrated: boolean;
}
/**
 * The fields of pump's BondingCurve the vault reads, at the offsets of the
 * vendored official IDL (src/generated/pump-layout.ts). A field past the end
 * of the account reads as 0 or absent, so an older build on another cluster
 * decodes instead of throwing.
 */
export function decodeCurve(address: PublicKey, data: Uint8Array): CurveState {
  const L = PUMP_LAYOUT.bondingCurve;
  if (data.length < L.isMayhem) throw new Error("not a bonding curve account");
  const d = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (offset: number): bigint => (data.length >= offset + 8 ? d.readBigUInt64LE(offset) : 0n);
  const flag = (offset: number): boolean => data.length > offset && d[offset] !== 0;
  const virtualToken = u64(L.virtualToken);
  const realToken = u64(L.realToken);
  const complete = flag(L.complete);
  return {
    address,
    virtualToken,
    virtualQuote: u64(L.virtualQuote),
    realToken,
    realQuote: u64(L.realQuote),
    complete,
    creator: new PublicKey(d.subarray(L.creator, L.creator + 32)),
    isMayhemMode: flag(L.isMayhem),
    isCashbackCoin: flag(L.isCashback),
    isHolderReward: flag(L.isHolderReward),
    quoteMint: normalizeQuoteMint(data.length >= L.quoteMint + 32 ? new PublicKey(d.subarray(L.quoteMint, L.quoteMint + 32)) : null),
    creatorFeeBps: u64(L.creatorFeeBps),
    seed: u64(L.seed),
    creatorFeeWaiting: u64(L.creatorFee),
    protocolFeesWaiting: u64(L.protocolFees),
    createdAtSlot: u64(L.createdAtSlot),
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
  /**
   * P0.7: creator fees waiting in the pool (`Pool.creator_fees`), swept by the
   * next `collect_amm`. 0 on a pool shorter than the field.
   */
  creatorFeesWaiting: bigint;
  /** pump.fun's own unswept protocol fees in the pool. Never ours. */
  protocolFeesWaiting: bigint;
}
/** The fields of PumpSwap's Pool the vault reads, at the offsets of the vendored official IDL. */
export function decodePool(address: PublicKey, data: Uint8Array): PoolState {
  const L = PUMP_LAYOUT.pool;
  if (data.length < L.coinCreator) throw new Error("not a PumpSwap pool account");
  const d = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const key = (o: number) => new PublicKey(d.subarray(o, o + 32));
  const u64 = (offset: number): bigint => (data.length >= offset + 8 ? d.readBigUInt64LE(offset) : 0n);
  return {
    address,
    baseMint: key(L.baseMint),
    quoteMint: key(L.quoteMint),
    poolBaseTokenAccount: key(L.poolBase),
    poolQuoteTokenAccount: key(L.poolQuote),
    coinCreator: data.length >= L.coinCreator + 32 ? key(L.coinCreator) : null,
    // i128: the low u64 first, then a signed high half
    virtualQuoteReserves: data.length >= L.virtualQuoteReserves + 16 ? (d.readBigInt64LE(L.virtualQuoteReserves + 8) << 64n) + d.readBigUInt64LE(L.virtualQuoteReserves) : 0n,
    creatorFeeBps: u64(L.creatorFeeBps),
    creatorFeesWaiting: u64(L.creatorFees),
    protocolFeesWaiting: u64(L.protocolFees),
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

// ---- fees waiting at pump.fun (P0.7) --------------------------------------------
export interface PendingCreatorFees {
  /** On the bonding curve, waiting for a sweep. 0 once the curve no longer names the inbox as creator. */
  onCurve: bigint;
  /** In the PumpSwap pool, waiting for a sweep. 0 once the pool no longer names the inbox. */
  inPool: bigint;
  /** Swept into pump.fun's own creator vault for the inbox, waiting for `collect`. Keeps counting after a creator change: the drain still works. */
  inPumpCreatorVault: bigint;
  /** The same for PumpSwap's creator vault, waiting for `collect_amm`. */
  inAmmCreatorVault: bigint;
  /** Already on the vault's inbox and not split yet (what `unbookedAmount` reports). */
  unbookedOnInbox: bigint;
  /** The five above. Quote units. */
  total: bigint;
}

/** Adds up what is waiting, from accounts already read. Pure, so the keeper can batch its own reads. */
export function pendingCreatorFeesFrom(p: {
  vault: VaultState;
  curve: CurveState | null;
  pool: PoolState | null;
  /** Lamports on pump.fun's creator vault PDA (SOL coins keep legacy fees there) and the balance of its quote token account. */
  pumpCreatorVaultLamports: bigint;
  pumpCreatorVaultQuote: bigint;
  /** Balance of PumpSwap's creator vault token account. */
  ammCreatorVaultQuote: bigint;
  /** The inbox's lamports (SOL coin) or its quote token account's balance. */
  held: bigint;
  /** Rent-exempt minimum left in a lamport-holding PDA. Default: that of an account with no data. */
  rentReserve?: bigint;
}): PendingCreatorFees {
  const inbox = p.vault.inbox;
  const isSol = p.vault.quote.kind === QUOTE_SOL;
  const reserve = p.rentReserve ?? INBOX_RESERVE_LAMPORTS;
  const aboveRent = p.pumpCreatorVaultLamports > reserve ? p.pumpCreatorVaultLamports - reserve : 0n;
  const onCurve = p.curve && p.curve.creator.equals(inbox) ? p.curve.creatorFeeWaiting : 0n;
  const inPool = p.pool && p.pool.coinCreator?.equals(inbox) ? p.pool.creatorFeesWaiting : 0n;
  const inPumpCreatorVault = p.pumpCreatorVaultQuote + (isSol ? aboveRent : 0n);
  const inAmmCreatorVault = p.ammCreatorVaultQuote;
  const unbookedOnInbox = unbookedAmount(p.held, p.vault);
  return { onCurve, inPool, inPumpCreatorVault, inAmmCreatorVault, unbookedOnInbox, total: onCurve + inPool + inPumpCreatorVault + inAmmCreatorVault + unbookedOnInbox };
}

/** The inbox's own quote token account (a token quote); the inbox itself holds a SOL coin's quote. */
const inboxQuoteAccount = (v: VaultState) => (v.quote.kind === QUOTE_SOL ? v.inbox : getAssociatedTokenAddressSync(v.quote.mint, v.inbox, true, v.quote.tokenProgram));

/** The accounts `getPendingCreatorFees` reads for one coin, in the order it reads them. */
const pendingKeys = (v: VaultState): PublicKey[] => {
  const creatorVault = pumpCreatorVaultPda(v.inbox);
  const ammVault = ammCreatorVaultAuthorityPda(v.inbox);
  const ata = (owner: PublicKey) => getAssociatedTokenAddressSync(v.quote.mint, owner, true, v.quote.tokenProgram);
  return [bondingCurvePda(v.mint), canonicalPoolPda(v.mint, v.quote.mint), creatorVault, ata(creatorVault), ata(ammVault), v.inbox, inboxQuoteAccount(v)];
};

/** Reads the seven accounts of `pendingKeys` into the pieces of `pendingCreatorFeesFrom`. */
function pendingFromInfos(vault: VaultState, infos: (AccountInfo<Buffer> | null)[]): PendingCreatorFees {
  const [curveInfo, poolInfo, creatorVaultInfo, creatorVaultAta, ammVaultAta, inboxInfo, inboxQuote] = infos;
  const amount = (a: AccountInfo<Buffer> | null | undefined) => (a ? tokenAccountAmount(a.data) : 0n);
  return pendingCreatorFeesFrom({
    vault,
    curve: ownedBy(curveInfo ?? null, PUMP_PROGRAM_ID) ? decodeCurve(bondingCurvePda(vault.mint), curveInfo!.data) : null,
    pool: ownedBy(poolInfo ?? null, PUMP_AMM_PROGRAM_ID) ? decodePool(canonicalPoolPda(vault.mint, vault.quote.mint), poolInfo!.data) : null,
    pumpCreatorVaultLamports: BigInt(creatorVaultInfo?.lamports ?? 0),
    pumpCreatorVaultQuote: amount(creatorVaultAta),
    ammCreatorVaultQuote: amount(ammVaultAta),
    held: vault.quote.kind === QUOTE_SOL ? BigInt(inboxInfo?.lamports ?? 0) : amount(inboxQuote),
  });
}

/**
 * Quote units of this coin's creator fees that pump.fun or the vault is
 * holding and has not split yet: on the curve, in the pool, in either creator
 * vault, and on the inbox. One `getMultipleAccountsInfo` call, plus one read
 * of the vault unless it is passed in.
 *
 * Anyone can run the next `collect` / `collect_amm`, and then the vault splits
 * these by the coin's rules. Nothing here is a promise about when that happens.
 */
export async function getPendingCreatorFees(connection: Connection, programId: PublicKey, mint: PublicKey, opts: { vault?: VaultState } = {}): Promise<PendingCreatorFees> {
  const vault = opts.vault ?? (await getVaultState(connection, mint, { programId }));
  if (!vault) throw new Error("this coin has no vault under that program id");
  const infos = await connection.getMultipleAccountsInfo(pendingKeys(vault), "confirmed");
  return pendingFromInfos(vault, infos);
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
  /** P0.7: that figure plus everything still waiting at pump.fun. */
  pendingCreatorFees: PendingCreatorFees;
}
/** Vaults plus their bonding curves, balances and waiting fees, in batches of 98 accounts per RPC call (7 per coin). */
export async function listCoins(connection: Connection, opts: ListVaultsOptions): Promise<CoinListing[]> {
  const vaults = await listVaults(connection, opts);
  const keys = vaults.flatMap(pendingKeys);
  const infos: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < keys.length; i += 98) infos.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + 98))));
  const per = 7;
  return vaults.map((vault, i) => {
    const mine = infos.slice(i * per, i * per + per);
    const c = mine[0] ?? null;
    const curve = ownedBy(c, PUMP_PROGRAM_ID) ? decodeCurve(bondingCurvePda(vault.mint), c!.data) : null;
    const pendingCreatorFees = pendingFromInfos(vault, mine);
    return { vault, curve, curveComplete: !!curve?.complete, held: vault.quote.kind === QUOTE_SOL ? BigInt(mine[5]?.lamports ?? 0) : mine[6] ? tokenAccountAmount(mine[6]!.data) : 0n, unbookedAmount: pendingCreatorFees.unbookedOnInbox, pendingCreatorFees };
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
