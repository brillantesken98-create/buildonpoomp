// Holder rewards off chain: how one epoch is cut (fee epochs and dev-token
// epochs), F2's loyalty weights, the sampling schedule, and the published
// files from which anyone can recompute an epoch's merkle root.
// Pure: no network, no database. Used by the keeper and by verifiers.
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { keccak_256 } from "@noble/hashes/sha3";
import { PublicKey } from "@solana/web3.js";
import { DEV_MIN_LEAF_DIVISOR, MAX_DEV_LEAVES, MAX_EPOCH_BUCKET_BPS, MAX_REWARD_LEAVES, SAMPLES_PER_PERIOD } from "./constants.js";
import { buildRewardTree, fromHex, nodeHash, toHex } from "./merkle.js";

const enc = new TextEncoder();
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
function u64le(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

// ---- sampling periods (F2) ---------------------------------------------------------
/** Seed of a sampling period, derived so a restored database can always reveal: HMAC-SHA256(master, "bop-sample-seed" || vault || index u64 LE). */
export function deriveSampleSeed(masterSecret: Uint8Array, vault: PublicKey, index: bigint): Uint8Array {
  return hmac(sha256, masterSecret, concat(enc.encode("bop-sample-seed"), vault.toBytes(), u64le(index)));
}
/** What `commit_samples` stores: keccak256(seed || vault || index u64 LE). `index` is the vault's `samplePeriodIndex + 1` when committing. */
export function sampleCommitment(seed: Uint8Array, vault: PublicKey, index: bigint): Uint8Array {
  return keccak_256(concat(seed, vault.toBytes(), u64le(index)));
}
/**
 * The slots a period is sampled at: one per stratum, at an offset only the
 * seed determines. target_i = start + i * stratum + (u64 LE of keccak(seed || i)[0..8] mod stratum).
 */
export function sampleTargetSlots(seed: Uint8Array, startSlot: bigint, periodSlots: bigint, samples: number = SAMPLES_PER_PERIOD): bigint[] {
  const m = BigInt(Math.max(1, Math.min(samples, Number(periodSlots))));
  const stratum = periodSlots / m;
  const out: bigint[] = [];
  for (let i = 0; i < Number(m); i++) {
    const h = keccak_256(concat(seed, new Uint8Array([i])));
    const r = new DataView(h.buffer, h.byteOffset, 8).getBigUint64(0, true);
    out.push(startSlot + BigInt(i) * stratum + (stratum > 0n ? r % stratum : 0n));
  }
  return out;
}

// ---- sample files ----------------------------------------------------------------------
/** A sample: eligible wallets and their balances at one slot. The file is 40-byte records (wallet, balance u64 LE) sorted by wallet bytes. */
export function encodeSampleFile(balances: ReadonlyMap<string, bigint>): Uint8Array {
  const rows = [...balances.entries()].filter(([, b]) => b > 0n).map(([w, b]) => ({ key: new PublicKey(w).toBytes(), b }));
  rows.sort((x, y) => {
    for (let i = 0; i < 32; i++) if (x.key[i] !== y.key[i]) return x.key[i]! - y.key[i]!;
    return 0;
  });
  const out = new Uint8Array(rows.length * 40);
  rows.forEach((r, i) => {
    out.set(r.key, i * 40);
    out.set(u64le(r.b), i * 40 + 32);
  });
  return out;
}
export function decodeSampleFile(body: Uint8Array): Map<string, bigint> {
  if (body.length % 40 !== 0) throw new Error("a sample file is a whole number of 40-byte records");
  const out = new Map<string, bigint>();
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  for (let o = 0; o < body.length; o += 40) out.set(new PublicKey(body.subarray(o, o + 32)).toBase58(), view.getBigUint64(o + 32, true));
  return out;
}
/** Merkle root over keccak256(0x00 || record) in file order, built like the reward tree. 32 zero bytes for an empty file. */
export function sampleFileRoot(body: Uint8Array): Uint8Array {
  if (body.length % 40 !== 0) throw new Error("a sample file is a whole number of 40-byte records");
  let level: Uint8Array[] = [];
  for (let o = 0; o < body.length; o += 40) level.push(keccak_256(concat(new Uint8Array([0]), body.subarray(o, o + 40))));
  if (level.length === 0) return new Uint8Array(32);
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i]!, level[i + 1]!) : level[i]!);
    level = next;
  }
  return level[0]!;
}

// ---- weights (F2) -----------------------------------------------------------------------
export interface HolderWeight {
  /** Average balance over the window's samples (rounded down). */
  avg: bigint;
  /** Smallest balance over the lookback's samples: what the wallet held without a break. */
  floor: bigint;
  /** avg x 10000 + floor x boost bps. */
  weight: bigint;
}
/**
 * F2: weight = average sampled balance + boost x the smallest balance held
 * through the lookback. `lookback` must contain every sample of `window`, so
 * floor <= avg and nobody weighs more than (1 + boost) x their average.
 * With one sample and no boost this is the plain balance (one-snapshot rewards).
 */
export function computeLoyaltyWeights(window: readonly ReadonlyMap<string, bigint>[], lookback: readonly ReadonlyMap<string, bigint>[], boostBps: number): Map<string, HolderWeight> {
  if (window.length === 0) throw new Error("a window with no samples cannot be weighted");
  if (!Number.isInteger(boostBps) || boostBps < 0 || boostBps > 10_000) throw new Error("boost must be 0 to 10000 bps");
  const sums = new Map<string, bigint>();
  for (const s of window) for (const [w, b] of s) if (b > 0n) sums.set(w, (sums.get(w) ?? 0n) + b);
  const out = new Map<string, HolderWeight>();
  const n = BigInt(window.length);
  for (const [w, sum] of sums) {
    const avg = sum / n;
    let floor: bigint | null = null;
    for (const s of lookback) {
      const b = s.get(w) ?? 0n;
      if (floor === null || b < floor) floor = b;
      if (floor === 0n) break;
    }
    const f = floor !== null && floor < avg ? floor : floor === null ? 0n : avg;
    const weight = avg * 10_000n + f * BigInt(boostBps);
    if (weight > 0n) out.set(w, { avg, floor: f, weight });
  }
  return out;
}

// ---- cutting a fee epoch ---------------------------------------------------------------------
export interface EpochPlanInput {
  /** The vault's unassigned holder bucket (rewards_amount) right now, in quote units. */
  bucket: bigint;
  /** Eligible holders and their weights (balances for one-snapshot rewards, loyalty weights otherwise). */
  balances: ReadonlyMap<string, bigint>;
  /** Lamports earned in earlier epochs that were too small to pay yet. */
  accruals: ReadonlyMap<string, bigint>;
  /** Smallest leaf the program pays (the epoch's min_leaf_amount: the rent-exempt minimum for SOL). */
  minLeaf: bigint;
  /** Share of the bucket one epoch may reserve; the program's cap is 5000. */
  maxEpochBps?: bigint;
  maxLeaves?: number;
}
export interface PlannedLeaf {
  index: number;
  holder: string;
  amount: bigint;
}
export interface EpochPlan {
  leaves: PlannedLeaf[];
  /** Sum of the leaves: the epoch's total_amount. */
  total: bigint;
  /** What every holder is still owed after this epoch (holders at zero are left out). */
  accrualsAfter: Map<string, bigint>;
  /** New money shared out in this plan. */
  distributed: bigint;
  /** Accruals dropped because their holder no longer holds the coin; that money is shared out again. */
  forfeited: bigint;
  /** True when stored accruals exceeded the bucket and were discarded (the database did not match the chain). */
  accrualsReset: boolean;
}

/**
 * Cuts one epoch.
 *  1. Accruals of wallets that no longer hold are forfeited back to the pot.
 *  2. The bucket minus what is already owed is shared pro rata by balance,
 *     each share rounded down (the remainder stays in the bucket).
 *  3. Holders owed at least `minLeaf` get a leaf. When their sum is
 *     above the epoch cap, each is paid the same fraction of what they are
 *     owed and keeps the rest accrued (a payment that would fall below the
 *     minimum is skipped for this epoch).
 *  4. Everyone else keeps accruing until they cross the minimum.
 * Deterministic: the same inputs give the same leaves in the same order.
 */
export function planEpoch(input: EpochPlanInput): EpochPlan {
  const { bucket, balances, minLeaf } = input;
  if (bucket < 0n || minLeaf <= 0n) throw new Error("bad plan input");
  const capBps = input.maxEpochBps ?? MAX_EPOCH_BUCKET_BPS;
  if (capBps <= 0n || capBps > MAX_EPOCH_BUCKET_BPS) throw new Error(`epoch cap must be 1 to ${MAX_EPOCH_BUCKET_BPS} bps`);
  const maxLeaves = Math.min(input.maxLeaves ?? MAX_REWARD_LEAVES, MAX_REWARD_LEAVES);

  let forfeited = 0n;
  let owedBefore = 0n;
  const owed = new Map<string, bigint>();
  for (const [holder, amount] of input.accruals) {
    if (amount <= 0n) continue;
    if ((balances.get(holder) ?? 0n) > 0n) {
      owed.set(holder, amount);
      owedBefore += amount;
    } else forfeited += amount;
  }
  let accrualsReset = false;
  if (owedBefore > bucket) {
    owed.clear();
    owedBefore = 0n;
    forfeited = 0n;
    accrualsReset = true;
  }

  let totalBalance = 0n;
  for (const b of balances.values()) if (b > 0n) totalBalance += b;
  const fresh = bucket - owedBefore;
  let distributed = 0n;
  if (totalBalance > 0n && fresh > 0n) {
    for (const [holder, bal] of balances) {
      if (bal <= 0n) continue;
      const share = (fresh * bal) / totalBalance;
      if (share === 0n) continue;
      owed.set(holder, (owed.get(holder) ?? 0n) + share);
      distributed += share;
    }
  }

  const cap = (bucket * capBps) / 10_000n;
  // Largest first only decides who is considered when there are more payable holders than leaves.
  const payable = [...owed.entries()]
    .filter(([, v]) => v >= minLeaf)
    .sort((a, b) => (a[1] === b[1] ? (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) : a[1] > b[1] ? -1 : 1))
    .slice(0, maxLeaves);
  let payableSum = 0n;
  for (const [, v] of payable) payableSum += v;
  const leaves: PlannedLeaf[] = [];
  let total = 0n;
  for (const [holder, amount] of payable) {
    // Everything fits: pay in full. Otherwise everyone gets the same fraction of
    // what they are owed, so a large holder cannot use up the cap and starve the
    // small ones. Since all that is owed sits in the bucket and the cap is half
    // of it, that fraction is never much below one half.
    const pay = payableSum <= cap ? amount : (amount * cap) / payableSum;
    if (pay < minLeaf) continue;
    leaves.push({ index: leaves.length, holder, amount: pay });
    total += pay;
    if (pay === amount) owed.delete(holder);
    else owed.set(holder, amount - pay);
  }
  for (const [h, v] of owed) if (v <= 0n) owed.delete(h);
  return { leaves, total, accrualsAfter: owed, distributed, forfeited, accrualsReset };
}


// ---- cutting a dev-token epoch (F5) --------------------------------------------------------------
export interface DevEpochPlan {
  leaves: PlannedLeaf[];
  /** Always the whole tranche when there is at least one leaf. */
  total: bigint;
  /** max(total / 10000, 1): the epoch's min_leaf_amount. */
  minLeaf: bigint;
  /** Wallets whose share fell under the minimum leaf; their weight went to the others. */
  dropped: number;
}
/**
 * Hands out a whole tranche of dev tokens by weight with no dust leaves:
 * shares under one ten-thousandth of the tranche are dropped and their weight
 * redistributed until none is left, then the rounding remainder goes one unit
 * each to the largest remainders (ties by wallet address ascending).
 * Leaves are ordered by amount descending, then address. At most 10000 leaves.
 */
export function planDevShares(total: bigint, weights: ReadonlyMap<string, bigint>): DevEpochPlan {
  if (total <= 0n) throw new Error("nothing to hand out");
  const minLeaf = total / DEV_MIN_LEAF_DIVISOR > 1n ? total / DEV_MIN_LEAF_DIVISOR : 1n;
  let live = [...weights.entries()].filter(([, w]) => w > 0n);
  let dropped = 0;
  for (;;) {
    const sum = live.reduce((n, [, w]) => n + w, 0n);
    if (sum === 0n) return { leaves: [], total: 0n, minLeaf, dropped };
    const keep = live.filter(([, w]) => (total * w) / sum >= minLeaf);
    if (keep.length === live.length) break;
    dropped += live.length - keep.length;
    live = keep;
  }
  if (live.length > MAX_DEV_LEAVES) throw new Error(`more than ${MAX_DEV_LEAVES} wallets qualify for one tranche`);
  const sum = live.reduce((n, [, w]) => n + w, 0n);
  const rows = live.map(([holder, w]) => ({ holder, amount: (total * w) / sum, rem: (total * w) % sum }));
  let left = total - rows.reduce((n, r) => n + r.amount, 0n);
  const byRem = [...rows].sort((a, b) => (a.rem === b.rem ? (a.holder < b.holder ? -1 : 1) : a.rem > b.rem ? -1 : 1));
  for (const r of byRem) {
    if (left === 0n) break;
    r.amount += 1n;
    left -= 1n;
  }
  rows.sort((a, b) => (a.amount === b.amount ? (a.holder < b.holder ? -1 : 1) : a.amount > b.amount ? -1 : 1));
  return { leaves: rows.map((r, index) => ({ index, holder: r.holder, amount: r.amount })), total, minLeaf, dropped };
}

// ---- published epoch files -------------------------------------------------------------------------
/** Canonical JSON: keys sorted, no whitespace, bigint as decimal strings. The bytes whose keccak256 is the epoch's on-chain `commitment`. */
export function canonicalJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (typeof v === "bigint") return v.toString();
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, walk((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(walk(value));
}
export const epochFileCommitment = (text: string): Uint8Array => keccak_256(enc.encode(text));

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
export interface EpochFilePeriod {
  index: string;
  status: "revealed" | "abandoned" | "open";
  /** Hex; null unless revealed. */
  seed: string | null;
  commitment: string;
  startSlot: string;
  periodSlots: string;
}
export interface EpochFile {
  version: 1;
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
  weights: { wallet: string; avg: string; floor: string; weight: string }[];
  leaves: { index: number; holder: string; amount: string }[];
  merkleRoot: string;
}

export interface VerifyEpochFileOptions {
  /** Returns the bytes of a sample file (fetch `sample.path` from the keeper, or read your own copy). */
  fetchSample: (sample: EpochFileSample) => Promise<Uint8Array>;
  /** The epoch account's `commitment` and `merkleRoot`, to tie the file to the chain. */
  onChain?: { commitment: Uint8Array; merkleRoot: Uint8Array };
}
/**
 * Recomputes an epoch from its published file: sample roots, seeds against
 * their commitments, scheduled slots, weights, shares, leaves and the merkle
 * root. Returns every mismatch found; an empty list means the file is
 * consistent with itself (and with the chain when `onChain` is given).
 * It cannot check that a sample's balances are what the chain held at that
 * slot: that needs an archive node.
 */
export async function verifyEpochFile(text: string, opts: VerifyEpochFileOptions): Promise<{ ok: boolean; problems: string[] }> {
  const problems: string[] = [];
  let f: EpochFile;
  try {
    f = JSON.parse(text) as EpochFile;
  } catch {
    return { ok: false, problems: ["the file is not JSON"] };
  }
  if (canonicalJson(f) !== text) problems.push("the file is not in canonical form");
  if (opts.onChain) {
    if (toHex(opts.onChain.commitment) !== toHex(epochFileCommitment(text))) problems.push("the on-chain commitment is not the hash of this file");
    if (toHex(opts.onChain.merkleRoot) !== f.merkleRoot) problems.push("the on-chain merkle root is not the file's root");
  }
  const vault = new PublicKey(f.vault);
  for (const p of f.periods) {
    if (p.status !== "revealed") continue;
    if (!p.seed || toHex(sampleCommitment(fromHex(p.seed), vault, BigInt(p.index))) !== p.commitment) problems.push(`period ${p.index}: the seed does not match its commitment`);
  }
  const byId = new Map<string, Map<string, bigint>>();
  for (const s of f.samples) {
    const body = await opts.fetchSample(s);
    if (toHex(sampleFileRoot(body)) !== s.root) problems.push(`sample ${s.id}: the file does not match its root`);
    const balances = decodeSampleFile(body);
    if (balances.size !== s.wallets) problems.push(`sample ${s.id}: ${balances.size} wallets, the file says ${s.wallets}`);
    const min = BigInt(f.minEligibleBalance);
    for (const [w, b] of balances) {
      if (b < min) problems.push(`sample ${s.id}: ${w} is under the minimum eligible balance`);
      if (f.excludedOwners.includes(w)) problems.push(`sample ${s.id}: ${w} is an excluded owner`);
    }
    byId.set(s.id, balances);
    const m = /^p(\d+)-(\d+)$/.exec(s.id);
    if (m) {
      const p = f.periods.find((x) => x.index === m[1]);
      if (!p || p.status !== "revealed" || !p.seed) problems.push(`sample ${s.id}: its period was not revealed`);
      else if (sampleTargetSlots(fromHex(p.seed), BigInt(p.startSlot), BigInt(p.periodSlots))[Number(m[2])]?.toString() !== s.targetSlot) problems.push(`sample ${s.id}: the target slot is not the one its seed gives`);
      if (BigInt(s.slot) < BigInt(s.targetSlot)) problems.push(`sample ${s.id}: taken before its target slot`);
    }
    if (f.asset === 1 && f.windowStartSlot !== null && BigInt(s.slot) >= BigInt(f.windowStartSlot)) problems.push(`sample ${s.id}: taken after the milestone's window opened`);
  }
  const pick = (ids: string[]) => ids.map((id) => byId.get(id)).filter((x): x is Map<string, bigint> => !!x);
  const window = pick(f.window);
  const lookback = pick(f.lookback);
  if (window.length !== f.window.length || lookback.length !== f.lookback.length || window.length === 0) return { ok: false, problems: [...problems, "the window or the lookback names a sample the file does not list"] };
  if (f.window.some((id) => !f.lookback.includes(id))) problems.push("the lookback does not contain the window");
  const weights = computeLoyaltyWeights(window, lookback, f.loyaltyMode === 1 ? f.loyaltyBoostBps : 0);
  const listed = new Map(f.weights.map((w) => [w.wallet, w]));
  if (listed.size !== weights.size) problems.push(`${weights.size} wallets have a weight, the file lists ${listed.size}`);
  for (const [w, x] of weights) {
    const l = listed.get(w);
    if (!l || l.avg !== x.avg.toString() || l.floor !== x.floor.toString() || l.weight !== x.weight.toString()) problems.push(`weight of ${w} differs`);
  }
  const plain = new Map([...weights].map(([w, x]) => [w, x.weight]));
  let leaves: PlannedLeaf[];
  if (f.asset === 1) leaves = planDevShares(BigInt(f.bucket), plain).leaves;
  else leaves = planEpoch({ bucket: BigInt(f.bucket), balances: plain, accruals: new Map(Object.entries(f.accrualsBefore).map(([w, a]) => [w, BigInt(a)])), minLeaf: BigInt(f.minLeaf) }).leaves;
  if (leaves.length !== f.leaves.length || leaves.some((l, i) => l.holder !== f.leaves[i]!.holder || l.amount.toString() !== f.leaves[i]!.amount || f.leaves[i]!.index !== i)) problems.push("the leaves are not what the weights give");
  if (f.leaves.length > 0) {
    const tree = buildRewardTree(new PublicKey(f.epoch), f.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: BigInt(l.amount) })));
    if (toHex(tree.root) !== f.merkleRoot) problems.push("the merkle root is not the root of the listed leaves");
  }
  return { ok: problems.length === 0, problems };
}
