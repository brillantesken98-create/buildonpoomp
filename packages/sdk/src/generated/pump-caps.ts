// Per-cluster facts about pump.fun that CANNOT be read from an account: which
// of the instructions the vault calls exist in the build a cluster runs, and
// at which program deploy slot that was established.
//
// Rows are written from `scripts/pump-compat/caps/<cluster>.json`, which WP00
// produces by snapshotting that cluster read-only and running the suite
// against the snapshot on a local validator. THAT RUN NEEDS THE OWNER'S
// APPROVAL AND HAS NOT HAPPENED: the table below is empty on purpose, so
// `checkPumpCompat` reports every recorded capability as unknown (null) and
// never claims a cluster can or cannot do something nobody measured.
//
// Unknown is not a problem: `ok` only turns false for a capability recorded as
// ABSENT. The on-chain Anchor IDL accounts of pump.fun's programs are never a
// source of truth here either (they are stale on both clusters).
import { PUMP_IDL_SOURCE } from "./pump-layout.js";

/** What was measured on one cluster, keyed by its genesis hash. */
export interface PumpClusterCaps {
  /** `connection.getGenesisHash()` of the cluster this was measured on. */
  genesisHash: string;
  /** A plain name for a report ("mainnet", "devnet", "local snapshot"). Never printed as a promise. */
  label: string;
  /** The day the measurement was made (ISO date), and the commit of the docs the run compared against. */
  measuredAt: string;
  idlCommit: string;
  /** The deploy slot of pump's program when it was measured, when the cluster reported one. */
  pumpDeploySlot: string | null;
  /** v3 curve trades (`buy_exact_quote_in_v3`, `sell_v3`) exist. */
  v3Trades: boolean | null;
  /** The creator fee sweeps and `transfer_creator_fees_to_pump_v2` exist. */
  sweeps: boolean | null;
  /** `BondingCurve.created_at_slot` exists in that build. */
  createdAtSlot: boolean | null;
  /** `Global.block0_tax_bps` exists in that build. */
  block0Tax: boolean | null;
  /** The USDC mint this SDK pins is listed as a quote there. */
  usdc: boolean | null;
  /** IDL names of instructions the vault calls that were found MISSING. Any entry turns `checkPumpCompat().ok` false on that cluster. */
  missingInstructions: readonly string[];
}

/** Every cluster anyone has measured. Empty until WP00 runs with the owner's approval. */
export const PUMP_CAPS: readonly PumpClusterCaps[] = [];

/** The row for a cluster, or null when nobody has measured it (then every recorded capability is unknown). */
export function pumpCapsFor(genesisHash: string | null | undefined): PumpClusterCaps | null {
  if (!genesisHash) return null;
  return PUMP_CAPS.find((c) => c.genesisHash === genesisHash) ?? null;
}

/** The docs commit the vendored IDLs came from, for a report that states what the caps were compared against. */
export const PUMP_CAPS_IDL_COMMIT: string = PUMP_IDL_SOURCE.commit;
