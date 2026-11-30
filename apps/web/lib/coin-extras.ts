// What a version 2 vault adds to a coin's pop-up, read from the keeper's PostgreSQL (packages/db migration 0003): the
// team that shares the creator payout, the milestone table with its confirmation windows, and the loyalty and reserve
// settings. Version 3 adds the team shares held for a claim link (`held_shares`, migration 0005), joined onto the team by
// their place in it. Server only. A read that fails returns null, and the pop-up then prints nothing about these: never a guess.
import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { isAddress } from "./base58";
import { EXAMPLE_COIN } from "./platform-shared";
import { databaseConfigured, query } from "./server/db";

/**
 * A team share held in the vault for a claim link (F7), as the keeper stored it. `open`: nobody has claimed and the
 * share has not been closed. `claimed`: a wallet took it, and the team row's own wallet is that wallet. `expired`:
 * nobody claimed in time, and the share goes to buyback and burn. No name is stored and none is printed: nobody
 * checks who claims. The claim link and its key are never stored anywhere this site reads.
 */
export type HeldShare = { status: "open" | "claimed" | "expired"; deadline: string; claimedAt: string | null; expiredAt: string | null };
/**
 * `slot`: the member's place in the vault's team list, counted from 0. `held`: set when that place is, or was, a held
 * share. Both are always set by the read below; they are optional so a value made before version 3 is still a member.
 */
export type TeamMember = { wallet: string; bps: number; owed: number; paid: number; hasQuoteAccount: boolean | null; slot?: number; held?: HeldShare | null };
export type MilestoneStatus = "waiting" | "armed" | "confirmed" | "fired";
export type Milestone = {
  /** The reading it waits for: price x 1,000,000,000 coins, in the quote token's smallest units. */
  threshold: number;
  reserveReleaseBps: number; devReleaseBps: number;
  status: MilestoneStatus;
  confirmSecs: number; intervals: number;
  /** Checks of the open window so far; null unless the window is open. */
  good: number | null; bad: number | null;
};
export type CoinExtras = {
  /** Mode 1: holder rewards are weighted over time. */
  loyalty: { boostBps: number; lookbackSecs: number } | null;
  /** Whole coins a wallet must hold to be counted; 0 when the vault sets no minimum. */
  minEligibleCoins: number;
  team: TeamMember[];
  milestones: Milestone[];
  /** The last reading the keeper saw on chain, in quote units, and when. */
  lastReading: { units: number; at: string } | null;
  /** When whatever the burn reserve still holds is bought and burned anyway (ISO), or null when there is no reserve. */
  reserveDeadline: string | null;
  /** The share set aside in each of the vault's two splits, basis points. */
  reserveBps: { bonding: number; graduated: number };
  /** The share of the reserve already released, basis points, as the keeper last read it. 10,000: nothing is set aside any more. */
  reserveCumBps: number;
};

type CoinRow = { loyalty_mode: number; loyalty_boost_bps: number; loyalty_lookback_secs: string; min_eligible_balance: string; reserve_deadline: Date | null; reserve_bps: number; bonding_reserve_bps: number | null; graduated_reserve_bps: number | null; reserve_cum_bps: number | null };
type TeamRow = { idx: number; wallet: string; bps: number; owed: string; total_paid: string; has_quote_account: boolean | null };
type HeldRow = { idx: number; status: string; deadline: Date; claimed_at: Date | null; expired_at: Date | null };
type MilestoneRow = { threshold: string; reserve_release_bps: number; dev_release_bps: number; status: MilestoneStatus; confirm_secs: string; intervals: number; good: number | null; bad: number | null; last_reading: string | null; last_reading_at: Date | null };

export async function readCoinExtras(mint: string): Promise<CoinExtras | null> {
  "use cache";
  cacheTag("coins", `coin:${mint}`);
  cacheLife({ stale: 30, revalidate: 20, expire: 3600 });
  if (mint === EXAMPLE_COIN.mint || !isAddress(mint) || !databaseConfigured()) return null;
  try {
    const [[coin], team, milestones, held] = await Promise.all([
      query<CoinRow>("SELECT loyalty_mode, loyalty_boost_bps, loyalty_lookback_secs, min_eligible_balance, reserve_deadline, reserve_bps, bonding_reserve_bps, graduated_reserve_bps, reserve_cum_bps FROM coins WHERE mint = $1", [mint]),
      query<TeamRow>("SELECT idx, wallet, bps, owed, total_paid, has_quote_account FROM team_members WHERE mint = $1 ORDER BY idx", [mint]),
      query<MilestoneRow>("SELECT threshold, reserve_release_bps, dev_release_bps, status, confirm_secs, intervals, good, bad, last_reading, last_reading_at FROM milestones WHERE mint = $1 ORDER BY idx", [mint]),
      query<HeldRow>("SELECT idx, status, deadline, claimed_at, expired_at FROM held_shares WHERE mint = $1 ORDER BY idx", [mint]),
    ]);
    if (!coin) return null;
    const heldAt = new Map<number, HeldShare>();
    for (const h of held) {
      // A status this build does not know is not printed as one it does.
      if (h.status !== "open" && h.status !== "claimed" && h.status !== "expired") continue;
      heldAt.set(Number(h.idx), { status: h.status, deadline: h.deadline.toISOString(), claimedAt: h.claimed_at ? h.claimed_at.toISOString() : null, expiredAt: h.expired_at ? h.expired_at.toISOString() : null });
    }
    const read = milestones.find((m) => m.last_reading !== null && m.last_reading_at);
    return {
      loyalty: Number(coin.loyalty_mode) === 1 ? { boostBps: Number(coin.loyalty_boost_bps), lookbackSecs: Number(coin.loyalty_lookback_secs) } : null,
      minEligibleCoins: Number(coin.min_eligible_balance) / 1e6,
      team: team.map((t) => ({ slot: Number(t.idx), held: heldAt.get(Number(t.idx)) ?? null, wallet: t.wallet, bps: Number(t.bps), owed: Number(t.owed), paid: Number(t.total_paid), hasQuoteAccount: t.has_quote_account })),
      milestones: milestones.map((m) => ({
        threshold: Number(m.threshold), reserveReleaseBps: Number(m.reserve_release_bps), devReleaseBps: Number(m.dev_release_bps), status: m.status,
        confirmSecs: Number(m.confirm_secs), intervals: Number(m.intervals), good: m.status === "armed" ? m.good : null, bad: m.status === "armed" ? m.bad : null,
      })),
      lastReading: read ? { units: Number(read.last_reading), at: read.last_reading_at!.toISOString() } : null,
      reserveDeadline: coin.reserve_deadline ? coin.reserve_deadline.toISOString() : null,
      reserveBps: { bonding: Number(coin.bonding_reserve_bps ?? coin.reserve_bps), graduated: Number(coin.graduated_reserve_bps ?? coin.reserve_bps) },
      reserveCumBps: Number(coin.reserve_cum_bps ?? 0),
    };
  } catch (error) {
    console.error("coin extras read failed:", error instanceof Error ? error.message : error);
    return null;
  }
}
