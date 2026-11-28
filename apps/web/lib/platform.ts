// The site's reads. With DATABASE_URL set, coins, vault events and totals come from the keeper's
// PostgreSQL; without it the board is honestly empty and only the labelled example coin has a page.
// Server only. Everything a stranger chose (names, tickers, descriptions) is cleaned and length-capped
// here and printed as text; a coin's picture is only ever a path on this site's own metadata host.
import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { isAddress } from "./base58";
import { CONFIG } from "./config";
import { IMAGE_EXT, META, cleanText } from "./metadata-rules";
import { EXAMPLE_COIN, EXAMPLE_EVENTS, type Coin, type VaultEvent } from "./platform-shared";
import { databaseConfigured, query } from "./server/db";

export * from "./platform-shared";

const BOARD_LIMIT = 200;
const EVENT_LIMIT = 100;

type CoinRow = {
  mint: string; name: string | null; symbol: string | null; launcher: string; created_at: Date;
  platform_fee_bps: number; buyback_bps: number; holders_bps: number; creator_bps: number; locked: boolean; graduated: boolean;
  total_collected_lamports: string; total_buyback_spent_lamports: string; total_tokens_burned: string;
  total_rewards_claimed_lamports: string; total_creator_paid_lamports: string;
  dev_buy_done: boolean; dev_lock_start: Date | null; dev_cliff_secs: string; dev_vesting_secs: string; dev_locked_tokens: string;
  bought_tokens: string | null; meta_id: string | null; meta_description: string | null; meta_image_type: string | null; meta_thumb: boolean | null;
};

// The picture and description are joined only when the coin's URI is exactly one this site issued. The id is cut
// out of the URI first, so the join is one primary-key lookup per coin and never reads a picture.
const COIN_SQL = `
  SELECT c.mint, c.name, c.symbol, c.launcher, c.created_at, c.platform_fee_bps, c.buyback_bps, c.holders_bps, c.creator_bps, c.locked, c.graduated,
         c.total_collected_lamports, c.total_buyback_spent_lamports, c.total_tokens_burned, c.total_rewards_claimed_lamports, c.total_creator_paid_lamports,
         c.dev_buy_done, c.dev_lock_start, c.dev_cliff_secs, c.dev_vesting_secs, c.dev_locked_tokens,
         (SELECT COALESCE(sum(e.tokens_bought), 0) FROM vault_events e WHERE e.mint = c.mint AND e.kind = 'buyback_burn') AS bought_tokens,
         m.id AS meta_id, m.description AS meta_description, m.image_type AS meta_image_type, (m.thumb IS NOT NULL) AS meta_thumb
    FROM coins c
    LEFT JOIN coin_metadata m ON m.id = substring(c.uri from '/m/([0-9a-f]{32})[.]json$') AND c.uri = $1 || '/m/' || m.id || '.json'`;

const lamports = (v: string | null) => Number(v ?? 0);
const tokens = (v: string | null) => Number(v ?? 0) / 1e6; // base units to whole tokens (6 decimals, fixed by pump.fun)

function toCoin(r: CoinRow): Coin {
  const ext = r.meta_image_type ? IMAGE_EXT[r.meta_image_type] : undefined;
  const cliff = Number(r.dev_cliff_secs);
  return {
    mint: r.mint,
    name: cleanText(r.name, META.name) || "unnamed coin",
    symbol: cleanText(r.symbol, META.symbol) || "?",
    description: cleanText(r.meta_description, META.description, true),
    imageUrl: r.meta_id && ext ? `/m/${r.meta_id}.${ext}` : null,
    thumbUrl: r.meta_id && ext ? (r.meta_thumb ? `/m/${r.meta_id}.t.webp` : `/m/${r.meta_id}.${ext}`) : null,
    launcher: r.launcher,
    createdAt: r.created_at.toISOString(),
    rules: { buybackBurnBps: r.buyback_bps, holderRewardsBps: r.holders_bps, creatorPayoutBps: r.creator_bps, locked: r.locked },
    platformFeeBps: r.platform_fee_bps,
    graduated: r.graduated,
    // the site counts vesting from the start of the lock; the vault counts it after the cliff
    devLock: r.dev_buy_done && r.dev_lock_start && Number(r.dev_locked_tokens) > 0 ? { tokens: tokens(r.dev_locked_tokens), cliffSeconds: cliff, vestSeconds: cliff + Number(r.dev_vesting_secs), startedAt: r.dev_lock_start.toISOString() } : null,
    totals: {
      collectedLamports: lamports(r.total_collected_lamports), boughtBackLamports: lamports(r.total_buyback_spent_lamports), burnedTokens: tokens(r.total_tokens_burned),
      toHoldersLamports: lamports(r.total_rewards_claimed_lamports), toCreatorLamports: lamports(r.total_creator_paid_lamports), boughtTokens: tokens(r.bought_tokens),
    },
  };
}

// The cached reads ("use cache", Next.js Cache Components). Each result carries its own state, so the pages
// can be prerendered and refreshed in the background like any static page:
//   ok    read from the database; refreshed at most every FRESH.revalidate seconds
//   off   no DATABASE_URL in this process; looked at again within seconds, in case it appears
//   down  the database is configured and did not answer; retried within seconds, never kept as the truth
// `stale` is how long a browser may reuse a page it already has; below 30 seconds Next.js would stop prerendering.
const FRESH = { stale: 30, revalidate: 20, expire: 3600 } as const;
const RETRY = { stale: 30, revalidate: 5, expire: 3600 } as const;

type EventRow = { id: string; kind: string; signature: string; block_time: Date | null; inserted_at: Date; lamports: string | null; tokens_bought: string | null; tokens_burned: string | null };

async function readEvents(mint: string): Promise<VaultEvent[]> {
  const rows = await query<EventRow>(
    `SELECT id::text, kind, signature, block_time, inserted_at, lamports, tokens_bought, tokens_burned
       FROM vault_events WHERE mint = $1 AND kind <> 'other' ORDER BY slot DESC, event_index DESC LIMIT $2`,
    [mint, EVENT_LIMIT],
  );
  const events: VaultEvent[] = [];
  // oldest first, the order the page's components expect
  for (const r of rows.reverse()) {
    const at = (r.block_time ?? r.inserted_at).toISOString();
    const base = { signature: r.signature, at };
    if (r.kind === "collect") events.push({ ...base, kind: "collect", lamports: lamports(r.lamports), tokens: null, key: r.id });
    else if (r.kind === "buyback_burn") {
      // one on-chain event, two rows: what was spent and bought, then what was burned
      events.push({ ...base, kind: "buyback", lamports: lamports(r.lamports), tokens: tokens(r.tokens_bought), key: `${r.id}-buy` });
      events.push({ ...base, kind: "burn", lamports: null, tokens: tokens(r.tokens_burned), key: `${r.id}-burn` });
    } else if (r.kind === "pay_creator") events.push({ ...base, kind: "creator_payout", lamports: lamports(r.lamports), tokens: null, key: r.id });
    else if (r.kind === "pay_platform") events.push({ ...base, kind: "platform_fee", lamports: lamports(r.lamports), tokens: null, key: r.id });
    else if (r.kind === "reward_claim") events.push({ ...base, kind: "holder_epoch", lamports: lamports(r.lamports), tokens: null, key: r.id });
  }
  return events;
}

export type Board = { coins: Coin[]; state: "ok" | "off" | "down" };

/** Every coin on the board, newest first (the newest 200). */
export async function getBoard(): Promise<Board> {
  "use cache";
  cacheTag("coins");
  if (!databaseConfigured()) {
    cacheLife(RETRY);
    return { coins: [], state: "off" };
  }
  try {
    const coins = (await query<CoinRow>(`${COIN_SQL} ORDER BY c.created_at DESC LIMIT $2`, [CONFIG.siteUrl, BOARD_LIMIT])).map(toCoin);
    cacheLife(FRESH);
    return { coins, state: "ok" };
  } catch (error) {
    console.error("board read failed:", error instanceof Error ? error.message : error);
    cacheLife(RETRY);
    return { coins: [], state: "down" };
  }
}

export async function listCoins(): Promise<Coin[]> {
  return (await getBoard()).coins;
}

export type CoinRead = { state: "ok"; coin: Coin; events: VaultEvent[] } | { state: "missing" } | { state: "down" };

/** One coin and its newest vault events. `missing`: no such coin. `down`: the database did not answer. */
export async function readCoin(mint: string): Promise<CoinRead> {
  "use cache";
  cacheTag("coins", `coin:${mint}`);
  if (mint === EXAMPLE_COIN.mint) {
    cacheLife("max");
    return { state: "ok", coin: EXAMPLE_COIN, events: EXAMPLE_EVENTS };
  }
  if (!isAddress(mint) || !databaseConfigured()) {
    cacheLife(RETRY);
    return { state: "missing" };
  }
  try {
    const [row] = await query<CoinRow>(`${COIN_SQL} WHERE c.mint = $2`, [CONFIG.siteUrl, mint]);
    if (!row) {
      // a coin launched a moment ago is not in the database until the keeper sees it: look again soon
      cacheLife(RETRY);
      return { state: "missing" };
    }
    const events = await readEvents(mint);
    cacheLife(FRESH);
    return { state: "ok", coin: toCoin(row), events };
  } catch (error) {
    console.error("coin read failed:", error instanceof Error ? error.message : error);
    cacheLife(RETRY);
    return { state: "down" };
  }
}

export async function getCoin(mint: string): Promise<Coin | null> {
  const read = await readCoin(mint);
  return read.state === "ok" ? read.coin : null;
}

export async function getVaultEvents(mint: string): Promise<VaultEvent[]> {
  const read = await readCoin(mint);
  return read.state === "ok" ? read.events : [];
}

export type OpenClaim = { epochId: string; index: number; amountLamports: string; proof: string[]; claimStart: string | null; expiresAt: string | null };

/** What one wallet can still claim from a coin's open reward epochs. Never cached: it changes when a claim lands. */
export async function getOpenClaims(mint: string, holder: string): Promise<OpenClaim[]> {
  if (!databaseConfigured() || !isAddress(mint) || !isAddress(holder)) return [];
  const rows = await query<{ epoch_id: string; leaf_index: number; amount_lamports: string; proof: string[]; claim_start: Date | null; expires_at: Date | null }>(
    `SELECT rc.epoch_id::text, rc.leaf_index, rc.amount_lamports::text, rc.proof, re.claim_start, re.expires_at
       FROM reward_claims rc JOIN reward_epochs re ON re.mint = rc.mint AND re.epoch_id = rc.epoch_id
      WHERE rc.mint = $1 AND rc.holder = $2 AND NOT rc.claimed AND re.status = 'posted' AND (re.expires_at IS NULL OR re.expires_at > now())
      ORDER BY rc.epoch_id LIMIT 50`,
    [mint, holder],
  );
  return rows.map((r) => ({ epochId: r.epoch_id, index: r.leaf_index, amountLamports: r.amount_lamports, proof: r.proof, claimStart: r.claim_start?.toISOString() ?? null, expiresAt: r.expires_at?.toISOString() ?? null }));
}
