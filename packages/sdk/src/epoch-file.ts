// The published inputs of one reward round, as a type.
//
// This file exists so the shape is settled ONCE: the crank planner reads
// epoch files (`claimsFromEpochFile`), the verifier recomputes them
// (`verifyEpochFile`) and the keeper writes them, and all three must agree on
// the same version 2. Nothing here does any work: it is the contract, plus
// the two guards that say which version a file is.
//
// Every number is a decimal STRING, so a file survives JSON.parse with no
// loss, and the file is written in the canonical form `canonicalJson` gives
// (sorted keys), because its keccak hash is what the epoch account commits to.

/** One snapshot of holder balances that a round averaged over. */
export interface EpochFileSample {
  /** "p<period>-<i>" for a scheduled sample, "cut-<epoch id>" for the single snapshot of a one-snapshot epoch. */
  id: string;
  slot: string;
  /** Slot the schedule asked for; equal to `slot` for a cut snapshot. */
  targetSlot: string;
  late: boolean;
  wallets: number;
  /** Hex sample root (see `sampleFileRoot`). */
  root: string;
  /** Where the keeper serves the 40-byte-record file. */
  path: string;
}
/** One sampling period and its commit-then-reveal seed. */
export interface EpochFilePeriod {
  index: string;
  status: "revealed" | "abandoned" | "open";
  /** Hex; null unless revealed. */
  seed: string | null;
  commitment: string;
  startSlot: string;
  periodSlots: string;
}

/**
 * F3: what the early-buy rule was when this round was weighed. Written only
 * for a coin whose launch set a window, and recomputable from the coin's
 * trades alone: there is no list on chain and no key that can get one wrong.
 *
 * The rule itself: coins bought in the first `windowSlots` slots after the
 * create never count, and only coins a wallet bought ITSELF after that do, so
 * coins that arrive by transfer count for nothing.
 */
export interface EpochFileEarly {
  /** The coin's `sniper_window_slots`, 1 to 150. */
  windowSlots: number;
  /** Slot the coin was created in; the window is counted from it. */
  createdSlot: string;
  /** Where that slot was read: pump.fun's curve field, or the slot of the create transaction. */
  createdSlotSource: "curve" | "create-transaction";
  /** Last slot the balances in this round reflect. */
  lastSlot: string;
  /** How far the trade history the counts were built from reaches. A round is only honest when this is at or past `lastSlot`. */
  tradesThroughSlot: string;
}

/**
 * S5: a stall release (F1) empties the holder bucket, and the accruals the
 * last round carried forward go with it. The round that follows one says so
 * here, and the verifier refuses the marker unless the chain really holds a
 * `StalledRewardsReleased` for that signature and mint.
 */
export interface EpochFileReset {
  kind: "stall_release";
  /** Transaction that released the bucket. */
  signature: string;
}

export interface EpochFileWeight {
  wallet: string;
  avg: string;
  floor: string;
  weight: string;
  /**
   * Version 2: the part of `avg` that counts under the early rule, which is
   * what the weight is taken from. Left out in version 1 files.
   */
  countable?: string;
}

/** One reward round's published inputs: version 1 is version 2's build, version 2 adds the early rule and the reset marker. */
export interface EpochFile {
  /** 1 a coin with no early rule (and every file version 2 of the program wrote), 2 a coin with one. */
  version: 1 | 2;
  programId: string;
  mint: string;
  vault: string;
  /** The epoch account's address (part of every leaf hash). */
  epoch: string;
  epochId: string;
  /** 0 fee epoch (quote token), 1 dev-token epoch (the coin). */
  asset: 0 | 1;
  quoteMint: string;
  loyaltyMode: number;
  loyaltyBoostBps: number;
  loyaltyLookbackSecs: string;
  minEligibleBalance: string;
  /** Fee epoch: the holder bucket when the epoch was cut. Dev epoch: the tranche handed out. */
  bucket: string;
  minLeaf: string;
  /** Dev epochs: the fired milestone and the slot its confirmation window opened at (samples after it never count). */
  milestoneIndex: number | null;
  windowStartSlot: string | null;
  periods: EpochFilePeriod[];
  excludedOwners: string[];
  excludedTokenAccounts: string[];
  samples: EpochFileSample[];
  /** Sample ids averaged for `avg`. */
  window: string[];
  /** Sample ids `floor` is the minimum over (always contains the window). */
  lookback: string[];
  /** Fee epochs: what each wallet was owed from earlier epochs before this cut. */
  accrualsBefore: Record<string, string>;
  /** One line per wallet with a non-zero weight. */
  weights: EpochFileWeight[];
  leaves: { index: number; holder: string; amount: string }[];
  merkleRoot: string;
  /** Version 2 only, and only on a coin with the early rule. */
  early?: EpochFileEarly;
  /** Version 2 only: what emptied the bucket since the last round, if anything. */
  resets?: EpochFileReset[];
}

/** Every version this build writes and reads. */
export const EPOCH_FILE_VERSIONS: readonly [1, 2] = [1, 2];

/** True when the file carries version 2's fields (the early rule and the reset marker may be read). */
export const isEpochFileV2 = (f: Pick<EpochFile, "version">): boolean => f.version === 2;

/**
 * The version a parsed object claims, or null when it claims one this build
 * does not know. A caller that gets null must refuse the file rather than
 * guess: a later version could mean a rule this code does not apply.
 */
export function epochFileVersion(value: unknown): 1 | 2 | null {
  const v = (value as { version?: unknown } | null)?.version;
  return v === 1 || v === 2 ? v : null;
}
