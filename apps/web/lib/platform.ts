// The site's reads. With DATABASE_URL set, coins, vault events and totals come from the keeper's
// PostgreSQL; without it the board is honestly empty and only the labelled example coin has a page.
// Server only. Everything a stranger chose (names, tickers, descriptions) is cleaned and length-capped
// here and printed as text; a coin's picture is only ever a path on this site's own metadata host.
import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { isAddress } from "./base58";
import { CONFIG } from "./config";
import { IMAGE_EXT, META, cleanText } from "./metadata-rules";
import { EXAMPLE_COIN, EXAMPLE_EVENTS, NO_UPSTREAM, quoteSymbol, type Coin, type Split4, type UpstreamFlags, type VaultEvent, type VaultEventKindV3 } from "./platform-shared";
import { databaseConfigured, query } from "./server/db";

export * from "./platform-shared";

const BOARD_LIMIT = 200;
const EVENT_LIMIT = 100;

type CoinRow = {
  mint: string; name: string | null; symbol: string | null; launcher: string; created_at: Date;
  platform_fee_bps: number; buyback_bps: number; holders_bps: number; creator_bps: number; reserve_bps: number; locked: boolean; active: boolean; graduated: boolean;
  quote_kind: number; quote_mint: string; quote_decimals: number; dev_holder_alloc_tokens: string;
  bonding_buyback_bps: number | null; bonding_holders_bps: number | null; bonding_creator_bps: number | null; bonding_reserve_bps: number | null;
  graduated_buyback_bps: number | null; graduated_holders_bps: number | null; graduated_creator_bps: number | null; graduated_reserve_bps: number | null;
  vault_graduated: boolean; detached_at: Date | null; loyalty_mode: number; team_size: number; dev_buy_pending_lamports: string;
  total_collected_lamports: string; total_buyback_spent_lamports: string; total_tokens_burned: string;
  total_rewards_claimed_lamports: string; total_creator_paid_lamports: string;
  dev_buy_done: boolean; dev_lock_start: Date | null; dev_cliff_secs: string; dev_vesting_secs: string; dev_locked_tokens: string;
  pending_creator_fee: string | null;
  rewards_stall_secs: string | null; rewards_due_since: Date | null; sniper_window_slots: number | null;
  trial_secs: number | null; trial_state: number | null; trial_end: Date | null; trial_escrow_lamports: string | null;
  dev_vest_start: number | null; dev_released_tokens: string | null; graduated_at: Date | null;
  bought_tokens: string | null; meta_id: string | null; meta_description: string | null; meta_image_type: string | null; meta_thumb: boolean | null;
};

// The columns are the keeper's, as of packages/db migration 0003 (version 2 of the vault):
//   buyback_bps, holders_bps, creator_bps, reserve_bps   the split in force (the bonding one until the vault's graduation latch, then the graduated one)
//   active                                               the vault is bound to its coin; until then its rules enforce nothing
//   quote_kind, quote_mint, quote_decimals               what the coin is priced in; every *_lamports column holds that token's units
//   total_creator_paid_lamports                          paid to the team (one wallet on a coin launched here)
//   dev_locked_tokens, dev_holder_alloc_tokens           the whole lock, and the part set aside for holders at milestones
//   bonding_*_bps, graduated_*_bps, vault_graduated      both splits (NULL on a row written before version 2), and the vault's own latch
//   detached_at                                          set once pump.fun has redirected the coin's creator fees away from the vault
//   loyalty_mode, team_size                              1 = rewards weighted over time; how many wallets share the creator payout
//   dev_buy_pending_lamports                             a dev buy deposit waiting in the vault, in quote units
//   pending_creator_fee                                  creator fees pump.fun holds that the vault has not collected (migration 0005, version 3)
//   rewards_stall_secs, rewards_due_since                the stall rule's period (0: none) and since when holder rewards have waited
//   sniper_window_slots                                  the early window in slots (0: none)
//   trial_secs, trial_state, trial_end, trial_escrow_lamports   the held fee share: its length, the vault's own state, its end, what it holds
//   dev_vest_start, graduated_at, dev_released_tokens    where the dev lock's clock starts (1: at graduation), when the coin graduated, what was released
// The picture and description are joined only when the coin's URI is exactly one this site issued. The id is cut
// out of the URI first, so the join is one primary-key lookup per coin and never reads a picture.
const COIN_SQL = `
  SELECT c.mint, c.name, c.symbol, c.launcher, c.created_at, c.platform_fee_bps, c.buyback_bps, c.holders_bps, c.creator_bps, c.reserve_bps, c.locked, c.active, c.graduated,
         c.quote_kind, c.quote_mint, c.quote_decimals, c.dev_holder_alloc_tokens,
         c.bonding_buyback_bps, c.bonding_holders_bps, c.bonding_creator_bps, c.bonding_reserve_bps,
         c.graduated_buyback_bps, c.graduated_holders_bps, c.graduated_creator_bps, c.graduated_reserve_bps,
         c.vault_graduated, c.detached_at, c.loyalty_mode, c.team_size, c.dev_buy_pending_lamports,
         c.total_collected_lamports, c.total_buyback_spent_lamports, c.total_tokens_burned, c.total_rewards_claimed_lamports, c.total_creator_paid_lamports,
         c.dev_buy_done, c.dev_lock_start, c.dev_cliff_secs, c.dev_vesting_secs, c.dev_locked_tokens, c.pending_creator_fee,
         c.rewards_stall_secs, c.rewards_due_since, c.sniper_window_slots, c.trial_secs, c.trial_state, c.trial_end, c.trial_escrow_lamports,
         c.dev_vest_start, c.dev_released_tokens, c.graduated_at,
         (SELECT COALESCE(sum(e.tokens_bought), 0) FROM vault_events e WHERE e.mint = c.mint AND e.kind = 'buyback_burn') AS bought_tokens,
         m.id AS meta_id, m.description AS meta_description, m.image_type AS meta_image_type, (m.thumb IS NOT NULL) AS meta_thumb
    FROM coins c
    LEFT JOIN coin_metadata m ON m.id = substring(c.uri from '/m/([0-9a-f]{32})[.]json$') AND c.uri = $1 || '/m/' || m.id || '.json'`;

const lamports = (v: string | null) => Number(v ?? 0);
const tokens = (v: string | null) => Number(v ?? 0) / 1e6; // base units to whole tokens (6 decimals, fixed by pump.fun)

/** One of the vault's two splits, or null when the row predates version 2 or does not add up. */
function phase(buyback: number | null, holders: number | null, creator: number | null, reserve: number | null): Split4 | null {
  if (buyback === null || holders === null || creator === null) return null;
  const split = { buybackBurnBps: buyback, holderRewardsBps: holders, creatorPayoutBps: creator, burnReserveBps: reserve ?? 0 };
  return split.buybackBurnBps + split.holderRewardsBps + split.creatorPayoutBps + split.burnReserveBps === 10_000 ? split : null;
}

function toCoin(r: CoinRow): Coin {
  const ext = r.meta_image_type ? IMAGE_EXT[r.meta_image_type] : undefined;
  const bonding = phase(r.bonding_buyback_bps, r.bonding_holders_bps, r.bonding_creator_bps, r.bonding_reserve_bps);
  const graduated = phase(r.graduated_buyback_bps, r.graduated_holders_bps, r.graduated_creator_bps, r.graduated_reserve_bps);
  const cliff = Number(r.dev_cliff_secs);
  const kind = Number(r.quote_kind);
  const stallSecs = Number(r.rewards_stall_secs ?? 0);
  const holdSecs = Number(r.trial_secs ?? 0);
  return {
    mint: r.mint,
    name: cleanText(r.name, META.name) || (r.active ? "unnamed coin" : "vault with no coin"),
    symbol: cleanText(r.symbol, META.symbol) || "?",
    description: cleanText(r.meta_description, META.description, true),
    imageUrl: r.meta_id && ext ? `/m/${r.meta_id}.${ext}` : null,
    thumbUrl: r.meta_id && ext ? (r.meta_thumb ? `/m/${r.meta_id}.t.webp` : `/m/${r.meta_id}.${ext}`) : null,
    launcher: r.launcher,
    createdAt: r.created_at.toISOString(),
    rules: {
      buybackBurnBps: r.buyback_bps, holderRewardsBps: r.holders_bps, creatorPayoutBps: r.creator_bps, burnReserveBps: r.reserve_bps, locked: r.locked,
      ...(bonding && graduated ? { phases: { bonding, graduated, graduatedInForce: r.vault_graduated } } : {}),
    },
    noCoin: !r.active && !cleanText(r.name, META.name) && !cleanText(r.symbol, META.symbol),
    devBuyPending: r.dev_buy_done ? 0 : lamports(r.dev_buy_pending_lamports),
    detachedAt: r.detached_at ? r.detached_at.toISOString() : null,
    loyalty: Number(r.loyalty_mode) === 1,
    teamSize: Number(r.team_size) || 1,
    platformFeeBps: r.platform_fee_bps,
    active: r.active,
    quote: { kind: kind === 1 || kind === 2 || kind === 3 ? kind : 0, mint: r.quote_mint, decimals: r.quote_decimals, unit: quoteSymbol(kind, r.quote_mint) },
    graduated: r.graduated,
    pendingCreatorFee: lamports(r.pending_creator_fee),
    // the site counts vesting from the start of the lock; the vault counts it after the cliff
    devLock: r.dev_buy_done && r.dev_lock_start && Number(r.dev_locked_tokens) > 0 ? {
      tokens: tokens(r.dev_locked_tokens), holderTokens: tokens(r.dev_holder_alloc_tokens), cliffSeconds: cliff, vestSeconds: cliff + Number(r.dev_vesting_secs), startedAt: r.dev_lock_start.toISOString(),
      vestFrom: Number(r.dev_vest_start ?? 0) === 1 ? "graduation" : "buy", graduatedAt: r.graduated_at ? r.graduated_at.toISOString() : null, releasedTokens: tokens(r.dev_released_tokens),
    } : null,
    stall: stallSecs > 0 ? { secs: stallSecs, dueSince: r.rewards_due_since ? r.rewards_due_since.toISOString() : null } : null,
    hold: holdSecs > 0 ? { secs: holdSecs, state: Number(r.trial_state ?? 0), endsAt: r.trial_end ? r.trial_end.toISOString() : null, heldUnits: lamports(r.trial_escrow_lamports) } : null,
    earlySlots: Number(r.sniper_window_slots ?? 0),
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

type EventRow = {
  id: string; kind: string; event_name: string; signature: string; block_time: Date | null; inserted_at: Date; lamports: string | null; tokens_bought: string | null; tokens_burned: string | null;
  fee_payer: string | null; by_keeper: boolean | null; data_amount: string | null; data_slot: string | null;
};

// The kinds the activity table has a row for. Version 2 added more (dev_claim, graduated, milestone, reserve_release,
// detached): they are left out in the query, so they do not take places among the newest EVENT_LIMIT rows unseen.
// 'pay_creator' is a payout to a team member (TeamMemberPaid); a coin launched here has one, the creator payout wallet.
// Version 3 adds five (migration 0005): a stall release, a stall burn of dev coins, a release of the creator's
// unlocked dev coins, a hold's events and a held team share's events.
const SHOWN_KINDS = ["collect", "buyback_burn", "pay_creator", "pay_platform", "reward_claim", "stalled_release", "dev_stall_burn", "dev_release", "trial", "held_share"];
/** A hold's and a held share's events, each stored under one kind by the keeper, told apart by the program's own event name. */
const BY_EVENT_NAME: Record<string, VaultEventKindV3> = {
  TrialStarted: "hold_started", TrialCommitted: "hold_collected", TrialForfeited: "hold_burned",
  HeldShareRegistered: "held_registered", HeldShareClaimed: "held_claimed", HeldShareExpired: "held_expired", HeldShareClosed: "held_closed",
};
const wholeOrNull = (v: string | null) => (v !== null && /^\d{1,3}$/.test(v) ? Number(v) : undefined);

async function readEvents(mint: string): Promise<VaultEvent[]> {
  // `by_keeper`: the transaction was paid for by our keeper's own fee wallet, the one the newest heartbeat names.
  const rows = await query<EventRow>(
    `SELECT id::text, kind, event_name, signature, block_time, inserted_at, lamports, tokens_bought, tokens_burned, fee_payer,
            data->>'amount' AS data_amount, data->>'slot' AS data_slot,
            (fee_payer IS NOT NULL AND fee_payer = (SELECT keeper FROM keeper_heartbeat ORDER BY GREATEST(last_started_at, last_ok_at, last_error_at) DESC NULLS LAST LIMIT 1)) AS by_keeper
       FROM vault_events WHERE mint = $1 AND kind = ANY($3) ORDER BY slot DESC, event_index DESC LIMIT $2`,
    [mint, EVENT_LIMIT, SHOWN_KINDS],
  );
  const events: VaultEvent[] = [];
  // oldest first, the order the page's components expect
  for (const r of rows.reverse()) {
    const at = (r.block_time ?? r.inserted_at).toISOString();
    const sender = r.fee_payer && isAddress(r.fee_payer) ? { sender: { address: r.fee_payer, keeper: r.by_keeper === true } } : {};
    const base = { signature: r.signature, at, ...sender };
    if (r.kind === "collect") events.push({ ...base, kind: "collect", lamports: lamports(r.lamports), tokens: null, key: r.id });
    else if (r.kind === "buyback_burn") {
      // one on-chain event, two rows: what was spent and bought, then what was burned
      events.push({ ...base, kind: "buyback", lamports: lamports(r.lamports), tokens: tokens(r.tokens_bought), key: `${r.id}-buy` });
      events.push({ ...base, kind: "burn", lamports: null, tokens: tokens(r.tokens_burned), key: `${r.id}-burn` });
    } else if (r.kind === "pay_creator") events.push({ ...base, kind: "creator_payout", lamports: lamports(r.lamports), tokens: null, key: r.id });
    else if (r.kind === "pay_platform") events.push({ ...base, kind: "platform_fee", lamports: lamports(r.lamports), tokens: null, key: r.id });
    else if (r.kind === "reward_claim") events.push({ ...base, kind: "holder_epoch", lamports: lamports(r.lamports), tokens: null, key: r.id });
    // ---- version 3 ----
    else if (r.kind === "stalled_release") events.push({ ...base, kind: "stalled_release", lamports: lamports(r.lamports), tokens: null, key: r.id });
    else if (r.kind === "dev_stall_burn") events.push({ ...base, kind: "dev_stall_burn", lamports: null, tokens: tokens(r.tokens_burned), key: r.id });
    else if (r.kind === "dev_release") events.push({ ...base, kind: "dev_release", lamports: null, tokens: r.data_amount !== null && /^\d+$/.test(r.data_amount) ? tokens(r.data_amount) : null, key: r.id });
    else if (r.kind === "trial" || r.kind === "held_share") {
      const named = BY_EVENT_NAME[r.event_name];
      // an event name this build does not know gets no row: never a guess at what happened
      if (named) events.push({ ...base, kind: named, lamports: r.lamports === null ? null : lamports(r.lamports), tokens: null, key: r.id, ...(r.kind === "held_share" ? { slot: wholeOrNull(r.data_slot) } : {}) });
    }
  }
  return events;
}

/**
 * What the keeper last saw of pump.fun's own programs (migration 0005, `upstream_programs`). Cached under the same
 * tag as the board, so the keeper's own revalidation refreshes both.
 *
 * `changed` is read, not stored: a program whose last read differs from what an operator confirmed with the
 * ack-upstream CLI. It is the keeper's own rule, word for word (apps/keeper/README.md, "The pump.fun watch"), so
 * /healthz and this site never disagree: a build nobody has confirmed yet is not "changed", because there is nothing
 * it changed from. `configChanged` is the same for the settings fingerprint (a rate, an enable flag, the fee config). Both only add a note and a chip; the
 * only thing that stops this site signing is a live read of the chain (`pumpPaused` in lib/platform-shared.ts), so a
 * tampered row here cannot switch trading off.
 */
export async function readUpstream(): Promise<UpstreamFlags> {
  "use cache";
  cacheTag("coins");
  cacheLife(FRESH);
  if (!databaseConfigured()) return NO_UPSTREAM;
  try {
    const [row] = await query<{ changed: boolean; config_changed: boolean; checked_at: Date | null }>(
      `SELECT
         bool_or((acked_data_hash   IS NOT NULL AND data_hash        IS DISTINCT FROM acked_data_hash)
              OR (acked_deploy_slot IS NOT NULL AND last_deploy_slot IS DISTINCT FROM acked_deploy_slot)) AS changed,
         bool_or(acked_config_fingerprint IS NOT NULL AND config_fingerprint IS DISTINCT FROM acked_config_fingerprint) AS config_changed,
         max(checked_at) AS checked_at
       FROM upstream_programs`,
    );
    if (!row) return NO_UPSTREAM;
    return { changed: row.changed === true, configChanged: row.config_changed === true, checkedAt: row.checked_at ? row.checked_at.toISOString() : null };
  } catch (error) {
    // A database that stops before migration 0005 has no such table. Nothing is claimed then: no chip, no note.
    console.error("upstream read failed:", error instanceof Error ? error.message : error);
    return NO_UPSTREAM;
  }
}

export type Board = { coins: Coin[]; state: "ok" | "off" | "down"; upstream: UpstreamFlags };

/** Every coin on the board, newest first (the newest 200), with what the keeper last saw of pump.fun's programs. */
export async function getBoard(): Promise<Board> {
  "use cache";
  cacheTag("coins");
  if (!databaseConfigured()) {
    cacheLife(RETRY);
    return { coins: [], state: "off", upstream: NO_UPSTREAM };
  }
  const upstream = await readUpstream();
  try {
    // The board lists coins. A vault that is not bound and has no coin behind it (the first half of a launch whose
    // second half never landed) is not one: it has no name and no ticker, and it is left off the board. Its own page
    // still answers, because that is where its launcher closes it. A coin that exists with an unbound vault is listed, marked.
    const coins = (await query<CoinRow>(`${COIN_SQL} WHERE c.active OR c.name IS NOT NULL OR c.symbol IS NOT NULL ORDER BY c.created_at DESC LIMIT $2`, [CONFIG.siteUrl, BOARD_LIMIT])).map(toCoin);
    cacheLife(FRESH);
    return { coins, state: "ok", upstream };
  } catch (error) {
    console.error("board read failed:", error instanceof Error ? error.message : error);
    cacheLife(RETRY);
    return { coins: [], state: "down", upstream };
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

/** `amount` is in the coin's quote token: lamports for a SOL coin (see QuoteUnit in platform-shared.ts). */
export type OpenClaim = { epochId: string; index: number; amount: string; proof: string[]; claimStart: string | null; expiresAt: string | null };

/**
 * What one wallet can still claim from a coin's open fee-reward rounds. Never cached: it changes when a claim lands.
 * Rounds of asset 0 only (the coin's quote token). A version 2 vault can also post rounds of asset 1 (dev tokens
 * released at a milestone) under the same round numbers; this site has no claim for those, so they are not read.
 */
export async function getOpenClaims(mint: string, holder: string): Promise<OpenClaim[]> {
  if (!databaseConfigured() || !isAddress(mint) || !isAddress(holder)) return [];
  const rows = await query<{ epoch_id: string; leaf_index: number; amount_lamports: string; proof: string[]; claim_start: Date | null; expires_at: Date | null }>(
    `SELECT rc.epoch_id::text, rc.leaf_index, rc.amount_lamports::text, rc.proof, re.claim_start, re.expires_at
       FROM reward_claims rc JOIN reward_epochs re ON re.mint = rc.mint AND re.asset = rc.asset AND re.epoch_id = rc.epoch_id
      WHERE rc.mint = $1 AND rc.asset = 0 AND rc.holder = $2 AND NOT rc.claimed AND re.status = 'posted' AND (re.expires_at IS NULL OR re.expires_at > now())
      ORDER BY rc.epoch_id LIMIT 50`,
    [mint, holder],
  );
  return rows.map((r) => ({ epochId: r.epoch_id, index: r.leaf_index, amount: r.amount_lamports, proof: r.proof, claimStart: r.claim_start?.toISOString() ?? null, expiresAt: r.expires_at?.toISOString() ?? null }));
}
