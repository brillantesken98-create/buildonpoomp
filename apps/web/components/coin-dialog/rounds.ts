// Holder-reward rounds the keeper has posted for one coin. The vault's event list (lib/platform.ts) has a row for
// each reward a holder claims, but none for the round itself being posted, so the activity table had a gap between
// "fees collected" and the first claim. This reads the posted rounds from the keeper's reward_epochs table, the
// same way lib/platform.ts reads: one parameterised query through lib/server/db, cached and tagged per coin.
import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { isAddress } from "@/lib/base58";
import { EXAMPLE_COIN } from "@/lib/platform-shared";
import { databaseConfigured, query } from "@/lib/server/db";

export type Round = {
  epochId: string;
  /** What the round set aside for holders, in the coin's quote token (lamports for a SOL coin). */
  lamports: number;
  /** How many wallets it pays. */
  holders: number;
  /** The transaction that posted it. */
  signature: string;
  at: string;
  claimStart: string | null;
  expiresAt: string | null;
};

// The same lifetimes as lib/platform.ts, so a coin's rounds and its events go stale together.
const FRESH = { stale: 30, revalidate: 20, expire: 3600 } as const;
const RETRY = { stale: 30, revalidate: 5, expire: 3600 } as const;
const ROUND_LIMIT = 50;

/** The example coin's one round: the 1.05 SOL its example events then pay to holders. Not on any chain. */
export const EXAMPLE_ROUNDS: Round[] = [
  { epochId: "0", lamports: 1_050_000_000, holders: 12, signature: "example-round-1", at: "2026-11-28T17:30:00Z", claimStart: "2026-11-28T17:30:00Z", expiresAt: null },
];

type RoundRow = { epoch_id: string; total_lamports: string; num_leaves: number; post_signature: string; posted_at: Date; claim_start: Date | null; expires_at: Date | null };

/** Fee-reward rounds (asset 0, paid in the coin's quote token) that reached the chain, newest first. Dev-token rounds (asset 1) share the round numbers and are not listed. An unreadable database gives none: the rest of the dialog still shows. */
export async function readRounds(mint: string): Promise<Round[]> {
  "use cache";
  cacheTag("coins", `coin:${mint}`);
  if (mint === EXAMPLE_COIN.mint) {
    cacheLife("max");
    return EXAMPLE_ROUNDS;
  }
  if (!isAddress(mint) || !databaseConfigured()) {
    cacheLife(RETRY);
    return [];
  }
  try {
    const rows = await query<RoundRow>(
      `SELECT epoch_id::text, total_lamports::text, num_leaves, post_signature, posted_at, claim_start, expires_at
         FROM reward_epochs
        WHERE mint = $1 AND asset = 0 AND post_signature IS NOT NULL AND posted_at IS NOT NULL AND status IN ('posted', 'expired', 'cancelled')
        ORDER BY epoch_id DESC LIMIT $2`,
      [mint, ROUND_LIMIT],
    );
    cacheLife(FRESH);
    return rows.map((r) => ({
      epochId: r.epoch_id, lamports: Number(r.total_lamports), holders: r.num_leaves, signature: r.post_signature, at: r.posted_at.toISOString(),
      claimStart: r.claim_start?.toISOString() ?? null, expiresAt: r.expires_at?.toISOString() ?? null,
    }));
  } catch (error) {
    console.error("rounds read failed:", error instanceof Error ? error.message : error);
    cacheLife(RETRY);
    return [];
  }
}
