// Pure logic of the holder-rewards task: who counts as a holder, and how one
// epoch is cut from the bucket. No network, no database.
import { MAX_EPOCH_BUCKET_BPS, MAX_REWARD_LEAVES } from "@bop/sdk";

export interface TokenAccountRow {
  /** The token account's address. */
  address: string;
  /** Its owner (the wallet or program address that controls it). */
  owner: string;
  amount: bigint;
}

export interface ExclusionSet {
  /** Owners that never count: bonding curve, pool, vault, inbox, burn addresses, anything configured. */
  owners: ReadonlySet<string>;
  /** Token accounts that never count whatever their owner field says (pool vaults, the dev lock). */
  tokenAccounts: ReadonlySet<string>;
}

/**
 * Sums token accounts per owner and drops everything that is not a real
 * holder. `programOwned` are owners whose own account is executable or owned
 * by a program other than the System Program (pools, lockers, other PDAs):
 * they are excluded as well.
 */
export function eligibleBalances(rows: readonly TokenAccountRow[], exclude: ExclusionSet, programOwned: ReadonlySet<string> = new Set()): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const r of rows) {
    if (r.amount <= 0n) continue;
    if (exclude.tokenAccounts.has(r.address) || exclude.owners.has(r.owner) || programOwned.has(r.owner)) continue;
    out.set(r.owner, (out.get(r.owner) ?? 0n) + r.amount);
  }
  return out;
}

export interface EpochPlanInput {
  /** The vault's unassigned holder bucket (rewards_lamports) right now. */
  bucket: bigint;
  /** Eligible holders and their balances at the snapshot. */
  balances: ReadonlyMap<string, bigint>;
  /** Lamports earned in earlier epochs that were too small to pay yet. */
  accruals: ReadonlyMap<string, bigint>;
  /** Smallest leaf the program pays (the epoch's min_leaf_lamports: the rent-exempt minimum). */
  minLeafLamports: bigint;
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
  /** Sum of the leaves: the epoch's total_lamports. */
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
 *  3. Holders owed at least `minLeafLamports` get a leaf. When their sum is
 *     above the epoch cap, each is paid the same fraction of what they are
 *     owed and keeps the rest accrued (a payment that would fall below the
 *     minimum is skipped for this epoch).
 *  4. Everyone else keeps accruing until they cross the minimum.
 * Deterministic: the same inputs give the same leaves in the same order.
 */
export function planEpoch(input: EpochPlanInput): EpochPlan {
  const { bucket, balances, minLeafLamports } = input;
  if (bucket < 0n || minLeafLamports <= 0n) throw new Error("bad plan input");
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
    .filter(([, v]) => v >= minLeafLamports)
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
    if (pay < minLeafLamports) continue;
    leaves.push({ index: leaves.length, holder, amount: pay });
    total += pay;
    if (pay === amount) owed.delete(holder);
    else owed.set(holder, amount - pay);
  }
  for (const [h, v] of owed) if (v <= 0n) owed.delete(h);
  return { leaves, total, accrualsAfter: owed, distributed, forfeited, accrualsReset };
}
