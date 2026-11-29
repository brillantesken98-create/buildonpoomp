// The holders figures of a coin (F3), read from the keeper's PostgreSQL (packages/db migration 0005): the one
// `holder_stats` row the keeper's holders task overwrites, the coin's early window, and whether its window file and a
// round file are published. Also the two reads behind the public file routes. Server only.
// A figures read that fails returns null and the vault tab then prints "Not measured yet.": never a guess.
import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { isAddress } from "./base58";
import type { CoinHolders } from "./holders";
import { EXAMPLE_COIN } from "./platform-shared";
import { databaseConfigured, query } from "./server/db";

type CoinRow = { sniper_window_slots: number | null; has_window_file: boolean };
type StatsRow = {
  slot: string; taken_at: Date; supply: string; holders: number; top10_tokens: string; dev_lock_tokens: string; insider_tokens: string;
  launch_wallets: number; launch_same_tx: number; launch_bought: string; launch_held: string;
  sniper_wallets: number; sniper_bought: string; sniper_held: string; rule_wallets: number | null; rule_held: string | null;
};
type RoundRow = { asset: number; epoch_id: string };

export async function readCoinHolders(mint: string): Promise<CoinHolders | null> {
  "use cache";
  cacheTag("coins", `coin:${mint}`);
  cacheLife({ stale: 30, revalidate: 20, expire: 3600 });
  if (mint === EXAMPLE_COIN.mint || !isAddress(mint) || !databaseConfigured()) return null;
  try {
    const [[coin], [st], [round]] = await Promise.all([
      query<CoinRow>("SELECT c.sniper_window_slots, EXISTS (SELECT 1 FROM early_files f WHERE f.mint = c.mint) AS has_window_file FROM coins c WHERE c.mint = $1", [mint]),
      query<StatsRow>(
        `SELECT slot, taken_at, supply, holders, top10_tokens, dev_lock_tokens, insider_tokens, launch_wallets, launch_same_tx, launch_bought, launch_held,
                sniper_wallets, sniper_bought, sniper_held, rule_wallets, rule_held
           FROM holder_stats WHERE mint = $1`, [mint]),
      query<RoundRow>("SELECT asset, epoch_id FROM epoch_files WHERE mint = $1 ORDER BY created_at DESC, epoch_id DESC LIMIT 1", [mint]),
    ]);
    if (!coin) return null;
    return {
      stats: st ? {
        slot: String(st.slot), takenAt: st.taken_at.toISOString(), supply: String(st.supply), holders: Number(st.holders),
        top10Tokens: String(st.top10_tokens), devLockTokens: String(st.dev_lock_tokens), insiderTokens: String(st.insider_tokens),
        launch: { wallets: Number(st.launch_wallets), sameTx: Number(st.launch_same_tx), bought: String(st.launch_bought), held: String(st.launch_held) },
        next: { wallets: Number(st.sniper_wallets), bought: String(st.sniper_bought), held: String(st.sniper_held) },
        window: st.rule_wallets === null || st.rule_held === null ? null : { wallets: Number(st.rule_wallets), held: String(st.rule_held) },
      } : null,
      windowSlots: Number(coin.sniper_window_slots ?? 0),
      windowFile: coin.has_window_file,
      latestRound: round ? { asset: Number(round.asset) === 1 ? 1 : 0, epochId: String(round.epoch_id) } : null,
    };
  } catch (error) {
    console.error("coin holders read failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

export type StoredFile = { commitment: string; body: string };
/** A coin's published window file, or null when there is none. Throws when the database does not answer. */
export async function readWindowFile(mint: string): Promise<StoredFile | null> {
  const [row] = await query<StoredFile>("SELECT commitment, body FROM early_files WHERE mint = $1", [mint]);
  return row ?? null;
}
/** One published round file, or null when there is none. Throws when the database does not answer. */
export async function readEpochFile(mint: string, asset: 0 | 1, epochId: string): Promise<StoredFile | null> {
  const [row] = await query<StoredFile>("SELECT commitment, body FROM epoch_files WHERE mint = $1 AND asset = $2 AND epoch_id = $3", [mint, asset, epochId]);
  return row ?? null;
}
