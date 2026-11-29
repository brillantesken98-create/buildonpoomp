// Pure logic of the holder-rewards task: who counts as a holder, and how one
// epoch is cut from the bucket. No network, no database.
import { planDevShares, planEpoch, type DevEpochPlan, type EpochPlan, type EpochPlanInput, type PlannedLeaf } from "@bop/sdk";

// the epoch arithmetic lives in @bop/sdk so that anyone can recompute a published epoch
export { planDevShares, planEpoch };
export type { DevEpochPlan, EpochPlan, EpochPlanInput, PlannedLeaf };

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


/** F2: drops every wallet under the vault's minimum eligible balance (0 = no minimum). */
export function applyMinimumBalance(balances: ReadonlyMap<string, bigint>, minEligibleBalance: bigint): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const [w, b] of balances) if (b > 0n && b >= minEligibleBalance) out.set(w, b);
  return out;
}
