// The fine print of a coin (F2), read on the server: the keeper's rows for the coin, the platform account and the
// keeper's heartbeat (packages/db migration 0005), mapped column for column onto @bop/sdk's `buildDisclosure`. The SDK
// decides every code; the words are in lib/disclosure.ts. Server only.
//
// One thing the database does not keep is what kind of account sits behind the coin's own addresses (the launcher,
// the creator wallet, the team): `platform_state.key_kinds` covers the platform's keys only. Those kinds are read
// from the RPC this build is configured with, in one call, with a short timeout. Nothing is signed or sent.
//
// A read that fails for any reason returns null, and the tab then says the fine print could not be read: never a
// guess, and never half a panel.
import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { Connection, PublicKey } from "@solana/web3.js";
import { buildDisclosure, classifyKeys, type Disclosure, type DisclosureInput, type KeyKind } from "@bop/sdk";
import { isAddress } from "./base58";
import { CONFIG } from "./config";
import { coinAddresses, inputFromRows, type CoinDisclosureRow, type HeldDisclosureRow, type PlatformDisclosureRow, type TeamDisclosureRow } from "./disclosure";
import { EXAMPLE_COIN } from "./platform-shared";
import { databaseConfigured, query } from "./server/db";

const TIMEOUT_MS = 2_500;
const COIN_COLUMNS = `mint, inbox, launcher, creator_wallet, locked, active, detached_at, vault_graduated, graduated_at,
  quote_mint, quote_token_program, quote_kind, quote_decimals, seed, pump_creator_fee_bps_at_launch,
  platform_fee_bps, buyback_bps, holders_bps, creator_bps, reserve_bps,
  bonding_buyback_bps, bonding_holders_bps, bonding_creator_bps, bonding_reserve_bps,
  graduated_buyback_bps, graduated_holders_bps, graduated_creator_bps, graduated_reserve_bps,
  buyback_max_spend_lamports, buyback_min_interval_secs, buyback_max_slippage_bps,
  loyalty_mode, reserve_deadline, rewards_lamports,
  dev_buy_pending_lamports, dev_buy_done, dev_cliff_secs, dev_vesting_secs, dev_lock_start,
  dev_locked_tokens, dev_released_tokens, dev_has_shares, dev_holder_alloc_tokens, has_milestones,
  rewards_stall_secs, rewards_due_since, sniper_window_slots, dev_vest_start,
  trial_secs, trial_state, trial_end, trial_escrow_lamports, held_expired`;
const PLATFORM_COLUMNS = `admin, pending_admin, guardian, rewards_authority, pending_rewards_authority, rewards_authority_effective_at,
  treasury, platform_fee_bps, min_claim_window_secs, allowed_quote_kinds, upgrade_authority, upgrade_authority_known, key_kinds`;

type KeeperRow = { keeper: string | null; last_ok_at: Date | null };
type RoundRow = { published: boolean };

/** What sits behind each of the coin's own addresses, from the configured RPC. Throws when it cannot be read. */
async function kindsOf(addresses: string[]): Promise<Record<string, KeyKind>> {
  if (addresses.length === 0) return {};
  if (!CONFIG.chain || !CONFIG.rpcUrl) throw new Error("no RPC is configured");
  const connection = new Connection(CONFIG.rpcUrl, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input as RequestInfo, { ...(init as RequestInit), signal: AbortSignal.timeout(TIMEOUT_MS) }),
  });
  return classifyKeys(connection, addresses.map((a) => new PublicKey(a)));
}

/**
 * The panel of one coin as the keeper last read it, or null: the example coin (it has its own, lib/disclosure.ts
 * EXAMPLE_DISCLOSURE), an address that is not a mint, no database, no row for the coin or the platform, or any
 * read that failed.
 */
export async function readDisclosure(mint: string): Promise<Disclosure | null> {
  "use cache";
  cacheTag("coins", `coin:${mint}`, "platform");
  cacheLife({ stale: 30, revalidate: 20, expire: 3600 });
  if (mint === EXAMPLE_COIN.mint || !isAddress(mint) || !databaseConfigured() || !CONFIG.programId) return null;
  try {
    const [[coin], team, [milestones], held, [platform], [keeper], [round]] = await Promise.all([
      query<CoinDisclosureRow>(`SELECT ${COIN_COLUMNS} FROM coins WHERE mint = $1`, [mint]),
      query<TeamDisclosureRow>("SELECT wallet, bps, owed FROM team_members WHERE mint = $1 ORDER BY idx", [mint]),
      query<{ n: string }>("SELECT count(*) AS n FROM milestones WHERE mint = $1", [mint]),
      query<HeldDisclosureRow>("SELECT idx, address, status, deadline, wallet FROM held_shares WHERE mint = $1 ORDER BY idx", [mint]),
      query<PlatformDisclosureRow>(`SELECT ${PLATFORM_COLUMNS} FROM platform_state WHERE program_id = $1`, [CONFIG.programId]),
      // one fee wallet runs every task: the row written last names it, and the newest good finish is the heartbeat
      query<KeeperRow>(
        `SELECT (SELECT keeper FROM keeper_heartbeat ORDER BY GREATEST(last_started_at, last_ok_at, last_error_at) DESC NULLS LAST LIMIT 1) AS keeper,
                (SELECT max(last_ok_at) FROM keeper_heartbeat) AS last_ok_at`),
      // "published" is said of the coin's latest posted round only
      query<RoundRow>(
        `SELECT EXISTS (SELECT 1 FROM epoch_files f WHERE f.mint = e.mint AND f.asset = e.asset AND f.epoch_id = e.epoch_id) AS published
           FROM reward_epochs e WHERE e.mint = $1 AND e.status <> 'pending' ORDER BY e.posted_at DESC NULLS LAST, e.epoch_id DESC LIMIT 1`, [mint]),
    ]);
    if (!coin || !platform) return null;
    const keeperAddress = keeper?.keeper && isAddress(keeper.keeper) ? keeper.keeper : null;
    const coinKeyKinds = await kindsOf(coinAddresses(coin, team, keeperAddress));
    const input = inputFromRows({
      programId: CONFIG.programId,
      coin, team, milestoneCount: Number(milestones?.n ?? 0), held, platform,
      keeper: keeper && (keeperAddress || keeper.last_ok_at) ? { address: keeperAddress, lastOkAt: keeper.last_ok_at } : null,
      rewardFilesPublished: round?.published === true,
      coinKeyKinds,
      cluster: CONFIG.cluster ?? "devnet",
      preview: CONFIG.cluster !== "mainnet-beta",
      now: Math.floor(Date.now() / 1000),
    });
    // addresses are base58 text here; the SDK reads an address as text or as a PublicKey (test/disclosure.test.ts holds both to the same panel)
    return buildDisclosure(input as unknown as DisclosureInput);
  } catch (error) {
    console.error("disclosure read failed:", error instanceof Error ? error.message : error);
    return null;
  }
}
