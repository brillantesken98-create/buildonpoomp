// All SQL the keeper runs. `Repo` is the interface the tasks use; `PgRepo` is
// the Postgres implementation; `DryRepo` reads through to a database when one
// is configured and turns every write into a no-op (DRY_RUN).
import pg from "pg";
import type { EpochAsset, MilestonesState, TradeRecord, VaultState } from "@bop/sdk";
import { tradePrice } from "@bop/sdk";
import type { StoredUpstreamRow, UpstreamReading, UpstreamRepo } from "./upstream.js";
import { DryHoldersRepo, PgHoldersRepo, type HoldersRepo } from "./repo-holders.js";

export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}
export interface PoolLike extends Queryable {
  connect(): Promise<Queryable & { release(): void }>;
  end(): Promise<void>;
}

export interface CoinRow {
  mint: string;
  name: string | null;
  lastIndexedSignature: string | null;
  active: boolean;
  graduated: boolean;
  unsupportedReason: string | null;
  /** F3: the slot the coin was created in, once the keeper has read it. */
  createdSlot: bigint | null;
}
export interface CoinFlags {
  curveComplete: boolean;
  /** The PumpSwap pool exists. */
  graduated: boolean;
  unsupportedReason: string | null;
}
export type EventKind =
  | "collect" | "buyback_burn" | "pay_creator" | "pay_platform" | "reward_claim" | "dev_claim" | "graduated" | "milestone" | "reserve_release" | "detached"
  // version 3
  | "stalled_release" | "dev_stall_burn" | "dev_release" | "trial" | "held_share"
  | "other";
export interface EventRow {
  signature: string;
  eventIndex: number;
  eventName: string;
  kind: EventKind;
  slot: number;
  blockTime: number | null;
  /** Quote units (lamports for a SOL coin). */
  lamports: bigint | null;
  tokensBought: bigint | null;
  tokensBurned: bigint | null;
  data: Record<string, unknown>;
  /** F1: the wallet that sent (paid for) the transaction. Null when it could not be read: the site then prints nothing. */
  feePayer?: string | null;
}
export interface EpochRow {
  mint: string;
  asset: EpochAsset;
  epochId: bigint;
  epochAddress: string;
  merkleRoot: string;
  /** Quote units for a fee epoch, coin base units for a dev-token epoch. */
  totalAmount: bigint;
  numLeaves: number;
  claimWindowSecs: number;
  snapshotSlot: number;
  status: "pending" | "posted" | "abandoned" | "cancelled" | "expired";
  postSignature: string | null;
  claimStart: number | null;
  expiresAt: number | null;
  createdAt: number;
  commitment: string | null;
  weighting: number;
  minLeafAmount: bigint | null;
  milestoneIdx: number | null;
  /** S5: the stall release that emptied this coin's accruals before the round was cut (the newest, when there were several). */
  resetSignature?: string | null;
}
export type NewEpoch = Omit<EpochRow, "status" | "postSignature" | "claimStart" | "expiresAt" | "createdAt">;
export interface ClaimRow {
  leafIndex: number;
  holder: string;
  amount: bigint;
  proof: string[];
  weight?: bigint | null;
  avgBalance?: bigint | null;
  floorBalance?: bigint | null;
}
export interface RunRecord {
  task: string;
  mint?: string | null;
  status: "ok" | "skipped" | "error";
  signature?: string | null;
  detail?: Record<string, unknown>;
  error?: string | null;
  startedAt: Date;
}
export interface SamplePeriodRow {
  mint: string;
  idx: bigint;
  commitment: string;
  startSlot: bigint;
  periodSlots: bigint;
  status: "open" | "revealed" | "abandoned";
  seed: string | null;
  feeEpochId: bigint | null;
}
export interface SampleRow {
  mint: string;
  id: string;
  periodIdx: bigint | null;
  i: number | null;
  targetSlot: bigint;
  actualSlot: bigint;
  /** Unix seconds. */
  takenAt: number;
  late: boolean;
  wallets: number;
  root: string;
}

/** F2: the platform account and the program's upgrade key, as one `discover` pass read them. */
export interface PlatformRow {
  programId: string;
  admin: string;
  pendingAdmin: string | null;
  guardian: string;
  rewardsAuthority: string;
  pendingRewardsAuthority: string | null;
  /** Unix seconds; null when no change is pending. */
  rewardsAuthorityEffectiveAt: number | null;
  treasury: string;
  platformFeeBps: number;
  minClaimWindowSecs: bigint;
  allowedQuoteKinds: number;
  /** Null with `upgradeAuthorityKnown` means the program can no longer be upgraded. */
  upgradeAuthority: string | null;
  /** False when the program's upgrade record could not be read: the stored value is then kept. */
  upgradeAuthorityKnown: boolean;
  programLastDeployedSlot: bigint | null;
  /** address -> wallet | program_account | program | missing */
  keyKinds: Record<string, string>;
  readSlot: number;
}
/** The addresses whose change is written to `platform_key_changes`, by role. */
export const PLATFORM_KEY_ROLES = ["admin", "pending_admin", "guardian", "rewards_authority", "pending_rewards_authority", "treasury", "upgrade_authority"] as const;
export type PlatformKeyRole = (typeof PLATFORM_KEY_ROLES)[number];
/** The seven addresses of a row, by role. */
export function platformKeys(p: Pick<PlatformRow, "admin" | "pendingAdmin" | "guardian" | "rewardsAuthority" | "pendingRewardsAuthority" | "treasury" | "upgradeAuthority">): Record<PlatformKeyRole, string | null> {
  return { admin: p.admin, pending_admin: p.pendingAdmin, guardian: p.guardian, rewards_authority: p.rewardsAuthority, pending_rewards_authority: p.pendingRewardsAuthority, treasury: p.treasury, upgrade_authority: p.upgradeAuthority };
}
/** Which roles changed between the stored row and a new reading. An upgrade key that could not be read is not a change. */
export function platformKeyChanges(old: Record<PlatformKeyRole, string | null>, now: Record<PlatformKeyRole, string | null>, upgradeKnown: boolean): { role: PlatformKeyRole; oldAddress: string | null; newAddress: string | null }[] {
  return PLATFORM_KEY_ROLES.filter((r) => (r !== "upgrade_authority" || upgradeKnown) && old[r] !== now[r]).map((r) => ({ role: r, oldAddress: old[r], newAddress: now[r] }));
}

/** F7: one team slot held for a claim link, as its HeldShare account reads. Only the account's address is kept, never the claim key or the link. */
export interface HeldShareRow {
  idx: number;
  address: string;
  status: "open" | "claimed" | "expired";
  /** Unix seconds. */
  deadline: number;
  wallet: string | null;
  claimedAt: number | null;
}

export type HeartbeatPhase = "start" | "ok" | "error";

export interface Repo extends UpstreamRepo {
  /** F3: the queries of `repo-holders.ts` over the same database. Absent or null: no database behind this repo. */
  readonly holdersRepo?: HoldersRepo | null;
  readonly writable: boolean;
  ping(): Promise<void>;
  upsertCoin(v: VaultState, flags: CoinFlags, team?: { hasQuoteAccount: (boolean | null)[] }): Promise<void>;
  /** Writes the coin's milestone rows from the on-chain table and window state. */
  upsertMilestones(mint: string, m: MilestonesState): Promise<void>;
  setCoinMetadata(mint: string, m: { name: string; symbol: string; uri: string }): Promise<void>;
  listCoins(): Promise<CoinRow[]>;
  /** Stores events (idempotent), applies what they imply for epochs, claims, team totals and milestones, and moves the coin's cursor. One transaction. */
  indexBatch(mint: string, events: EventRow[], cursor: { signature: string; slot: number }): Promise<number>;
  getAccruals(mint: string): Promise<Map<string, bigint>>;
  /** Epochs in status pending or posted, oldest first; both assets unless one is given. */
  listOpenEpochs(mint: string, asset?: EpochAsset): Promise<EpochRow[]>;
  /** Writes the epoch as `pending`, its claims, its published file and (fee epochs) the staged accruals. One transaction. */
  createPendingEpoch(e: NewEpoch, claims: ClaimRow[], accrualsAfter: Map<string, bigint> | null, file: { commitment: string; body: string } | null): Promise<void>;
  /** pending -> posted; staged accruals take effect and the sampling periods the epoch file names are marked used. No-op when the epoch is not pending. */
  confirmEpoch(mint: string, asset: EpochAsset, epochId: bigint, info: { signature: string | null; postedAt: number; claimStart: number; expiresAt: number }): Promise<void>;
  /** pending -> abandoned: claims and file removed, staged accruals discarded. */
  abandonEpoch(mint: string, asset: EpochAsset, epochId: bigint): Promise<void>;
  closeEpoch(mint: string, asset: EpochAsset, epochId: bigint, status: "cancelled" | "expired", signature: string | null): Promise<void>;
  listUnclaimed(mint: string, asset: EpochAsset, epochId: bigint, limit: number): Promise<ClaimRow[]>;
  markClaimed(mint: string, asset: EpochAsset, epochId: bigint, leafIndexes: number[]): Promise<void>;
  getEpochFile(mint: string, asset: EpochAsset, epochId: bigint): Promise<{ commitment: string; body: string } | null>;
  // ---- loyalty snapshots ----
  upsertSamplePeriod(p: Omit<SamplePeriodRow, "feeEpochId"> & { commitSignature?: string | null; closeSignature?: string | null }): Promise<void>;
  listSamplePeriods(mint: string): Promise<SamplePeriodRow[]>;
  insertSample(s: SampleRow, body: Uint8Array): Promise<void>;
  /** Without bodies, oldest first. */
  listSamples(mint: string): Promise<SampleRow[]>;
  getSampleBody(mint: string, id: string): Promise<Uint8Array | null>;
  // ---- trades ----
  getTradeCursor(mint: string, venue: "curve" | "pool"): Promise<string | null>;
  /** Stores trades (idempotent) and moves the cursor. One transaction. Returns how many rows were new or corrected. */
  insertTrades(mint: string, venue: "curve" | "pool", trades: TradeRecord[], inbox: string, cursor: { signature: string; slot: number }): Promise<number>;
  // ---- P0.7: fees still waiting at pump.fun ----
  /** Mints whose row was refreshed longest ago first: the pending-fee read is capped per tick and goes round robin. */
  pendingFeeCandidates(limit: number): Promise<string[]>;
  /** Writes `coins.pending_creator_fee` (quote units) for the mints given. */
  setPendingCreatorFees(rows: readonly { mint: string; amount: bigint }[]): Promise<void>;
  // ---- P0.12b: the pump.fun build this keeper is cranking against ----
  /** One row per pump.fun program: what was read last, and what an operator acknowledged. */
  listUpstream(): Promise<StoredUpstreamRow[]>;
  /** Writes what a check read. A reading that is null keeps the stored value; `moved` stamps `changed_at`. */
  saveUpstream(rows: readonly UpstreamReading[]): Promise<void>;
  /** `ack-upstream`: copies every `last_*` value into its `acked_*` column. Returns the rows afterwards. */
  ackUpstream(): Promise<StoredUpstreamRow[]>;
  // ---- version 3 ----
  /** F1: one row per task, overwritten: when it last started, last finished well, last failed, and the fee wallet it ran with. */
  heartbeat(task: string, keeper: string, phase: HeartbeatPhase, error?: string | null): Promise<void>;
  /** F2: writes the platform row; every address that differs from the stored row also gets one history row. Returns how many history rows were added. */
  savePlatformState(p: PlatformRow): Promise<number>;
  /** F7: what the HeldShare accounts of a coin say. A status never moves backwards, and what an event wrote (signatures, the moved amount) is kept. */
  upsertHeldShares(mint: string, rows: readonly HeldShareRow[]): Promise<void>;
  /** F3: written once per coin; a slot already stored is never replaced. */
  setCreatedSlot(mint: string, slot: bigint, source: "curve" | "create_tx"): Promise<void>;
  /** S5: stall releases indexed for this coin that no fee round carries yet, oldest first. */
  pendingResets(mint: string): Promise<string[]>;
  /** Every published epoch file of a coin, oldest first, so a mirror can copy them without scanning the chain. */
  listEpochFiles(mint: string): Promise<{ asset: EpochAsset; epochId: bigint; commitment: string }[]>;
  /** F3: the coin's published window file, when the `early` task has written one. */
  getEarlyFile(mint: string): Promise<{ commitment: string; body: string } | null>;
  recordRun(r: RunRecord): Promise<void>;
  close(): Promise<void>;
}

const s = (b: bigint) => b.toString();
const sn = (b: bigint | null | undefined) => (b === null || b === undefined ? null : b.toString());
const ts = (unix: number | bigint | null) => (unix === null ? null : new Date(Number(unix) * 1000));
const tsOrNull = (unix: bigint) => (unix === 0n ? null : new Date(Number(unix) * 1000));
const unix = (d: Date | null) => (d ? Math.floor(d.getTime() / 1000) : null);
const jsonSafe = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export class PgRepo implements Repo {
  readonly writable = true;
  /** F3: the early window, counted buys and holders queries, on this repo's own pool (closes with it). */
  readonly holdersRepo: HoldersRepo;
  constructor(private readonly pool: PoolLike) {
    this.holdersRepo = new PgHoldersRepo(pool);
  }

  /** `ssl`: false for none, otherwise whether the server certificate must verify. */
  static connect(url: string, ssl: false | { rejectUnauthorized: boolean }): PgRepo {
    const pool = new pg.Pool({ connectionString: url, max: 5, ssl: ssl === false ? undefined : ssl });
    // an idle client erroring must not crash the process
    pool.on("error", () => {});
    return new PgRepo(pool as unknown as PoolLike);
  }

  private async tx<T>(fn: (c: Queryable) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async upsertCoin(v: VaultState, f: CoinFlags, team?: { hasQuoteAccount: (boolean | null)[] }): Promise<void> {
    const cols: [string, unknown][] = [
      ["mint", v.mint.toBase58()],
      ["vault", v.address.toBase58()],
      ["inbox", v.inbox.toBase58()],
      ["launcher", v.authority.toBase58()],
      ["creator_wallet", v.creatorWallet.toBase58()],
      ["platform_fee_bps", v.platformFeeBps],
      // the split in force; both splits follow
      ["buyback_bps", v.splitInForce.buybackBps],
      ["holders_bps", v.splitInForce.holdersBps],
      ["creator_bps", v.splitInForce.creatorBps],
      ["reserve_bps", v.splitInForce.reserveBps],
      ["bonding_buyback_bps", v.splits[0].buybackBps],
      ["bonding_holders_bps", v.splits[0].holdersBps],
      ["bonding_creator_bps", v.splits[0].creatorBps],
      ["bonding_reserve_bps", v.splits[0].reserveBps],
      ["graduated_buyback_bps", v.splits[1].buybackBps],
      ["graduated_holders_bps", v.splits[1].holdersBps],
      ["graduated_creator_bps", v.splits[1].creatorBps],
      ["graduated_reserve_bps", v.splits[1].reserveBps],
      ["buyback_max_spend_lamports", s(v.buybackMaxSpend)],
      ["buyback_min_interval_secs", s(v.buybackMinIntervalSecs)],
      ["buyback_max_slippage_bps", v.buybackMaxSlippageBps],
      ["locked", v.locked],
      ["active", v.active],
      ["curve_complete", f.curveComplete],
      ["graduated", f.graduated],
      ["unsupported_reason", f.unsupportedReason],
      ["created_at", ts(v.createdAt)],
      ["quote_mint", v.quote.mint.toBase58()],
      ["quote_token_program", v.quote.tokenProgram.toBase58()],
      ["quote_kind", v.quote.kind],
      ["quote_decimals", v.active ? v.quoteDecimals : v.quote.kind === 0 ? 9 : v.quoteDecimals],
      ["seed", s(v.seed)],
      ["grad_cap", s(v.gradCap)],
      ["pump_creator_fee_bps_at_launch", v.pumpCreatorFeeBpsAtLaunch],
      ["rent_prepaid_lamports", s(v.rentPrepaidLamports)],
      ["vault_graduated", v.graduated],
      ["graduated_at", tsOrNull(v.graduatedAt)],
      ["graduated_slot", v.graduated ? s(v.graduatedSlot) : null],
      ["completion_noted_at", tsOrNull(v.completionNotedAt)],
      ["detached_at", tsOrNull(v.detachedAt)],
      ["loyalty_mode", v.loyaltyMode],
      ["loyalty_boost_bps", v.loyaltyBoostBps],
      ["loyalty_lookback_secs", s(v.loyaltyLookbackSecs)],
      ["min_eligible_balance", s(v.minEligibleBalance)],
      ["sample_period_index", s(v.samplePeriodIndex)],
      ["sample_periods_revealed", s(v.samplePeriodsRevealed)],
      ["team_size", v.team.length],
      ["has_milestones", v.hasMilestones],
      ["buyback_lamports", s(v.buybackAmount)],
      ["rewards_lamports", s(v.rewardsAmount)],
      ["rewards_reserved_lamports", s(v.rewardsReservedAmount)],
      ["creator_lamports", s(v.teamOwedTotal)],
      ["platform_lamports", s(v.platformAmount)],
      ["reserve_lamports", s(v.reserveAmount)],
      ["reserve_cum_bps", v.reserveCumBps],
      ["reserve_deadline", tsOrNull(v.reserveDeadlineTs)],
      ["total_collected_lamports", s(v.totalCollected)],
      ["total_buyback_spent_lamports", s(v.totalBuybackSpent)],
      ["total_tokens_burned", s(v.totalTokensBurned)],
      ["total_rewards_claimed_lamports", s(v.totalRewardsClaimed)],
      ["total_creator_paid_lamports", s(v.totalTeamPaid)],
      ["total_platform_paid_lamports", s(v.totalPlatformPaid)],
      ["total_reserve_booked_lamports", s(v.totalReserveBooked)],
      ["total_reserve_released_lamports", s(v.totalReserveReleased)],
      ["dev_buy_pending_lamports", s(v.devBuyPendingAmount)],
      ["dev_buy_done", v.devBuyDone],
      ["dev_lock_start", v.devBuyDone ? ts(v.devLockStartTs) : null],
      ["dev_cliff_secs", s(v.devCliffSecs)],
      ["dev_vesting_secs", s(v.devVestingSecs)],
      ["dev_locked_tokens", s(v.devLockedTokens)],
      ["dev_released_tokens", s(v.devReleasedTokens)],
      ["dev_has_shares", v.devHasShares],
      ["dev_holder_alloc_tokens", s(v.devHolderAllocTokens)],
      ["dev_dist_pending_tokens", s(v.devDistPendingTokens)],
      ["dev_dist_reserved_tokens", s(v.devDistReservedTokens)],
      ["dev_dist_claimed_tokens", s(v.devDistClaimedTokens)],
      ["dev_dist_burned_tokens", s(v.devDistBurnedTokens)],
      // ---- version 3: a version 2 vault reads every one of these as "off" ----
      ["rewards_stall_secs", v.rewardsStallSecs],
      ["rewards_due_since", tsOrNull(v.rewardsDueSince)],
      ["stall_anchor", tsOrNull(v.stallAnchorTs)],
      ["sniper_window_slots", v.sniperWindowSlots],
      ["trial_secs", v.trialSecs],
      ["trial_state", v.trialState],
      ["trial_end", tsOrNull(v.trialEndTs)],
      ["trial_escrow_lamports", s(v.trialEscrowAmount)],
      ["dev_vest_start", v.devVestStart],
      ["held_expired", v.heldExpired],
    ];
    const names = cols.map((c) => c[0]);
    const fixed = new Set(["mint", "vault", "inbox", "created_at"]);
    await this.tx(async (c) => {
      await c.query(
        `INSERT INTO coins (${names.join(", ")}) VALUES (${names.map((_n, i) => `$${i + 1}`).join(", ")})
         ON CONFLICT (mint) DO UPDATE SET ${names.filter((n) => !fixed.has(n)).map((n) => `${n} = EXCLUDED.${n}`).join(", ")}, updated_at = now()`,
        cols.map((x) => x[1]),
      );
      const mint = v.mint.toBase58();
      await c.query("DELETE FROM team_members WHERE mint = $1 AND idx >= $2", [mint, v.team.length]);
      for (const [idx, t] of v.team.entries()) {
        // a slot whose wallet changed starts its paid total again: the old wallet's payouts stay in vault_events
        await c.query(
          `INSERT INTO team_members (mint, idx, wallet, bps, owed, has_quote_account) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (mint, idx) DO UPDATE SET total_paid = CASE WHEN team_members.wallet = EXCLUDED.wallet THEN team_members.total_paid ELSE 0 END,
             wallet = EXCLUDED.wallet, bps = EXCLUDED.bps, owed = EXCLUDED.owed, has_quote_account = COALESCE(EXCLUDED.has_quote_account, team_members.has_quote_account), updated_at = now()`,
          [mint, idx, t.wallet.toBase58(), t.bps, s(t.owed), team?.hasQuoteAccount[idx] ?? null],
        );
      }
    });
  }

  async upsertMilestones(mint: string, m: MilestonesState): Promise<void> {
    const last = m.recent[m.recent.length - 1] ?? null;
    await this.tx(async (c) => {
      for (const it of m.items) {
        const isNext = it.index === m.next;
        const status = it.fired ? "fired" : isNext && m.ready ? "confirmed" : isNext && m.windowOpen ? "armed" : "waiting";
        const open = isNext && (m.windowOpen || m.ready);
        await c.query(
          `INSERT INTO milestones (mint, idx, threshold, reserve_release_bps, dev_release_bps, status, confirm_secs, intervals, window_started_at, window_start_slot, good, bad,
             last_reading, last_reading_at, fired_at, fired_slot, good_at_fire, bad_at_fire, dev_pending_tokens)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
           ON CONFLICT (mint, idx) DO UPDATE SET status = EXCLUDED.status, window_started_at = EXCLUDED.window_started_at, window_start_slot = EXCLUDED.window_start_slot,
             good = EXCLUDED.good, bad = EXCLUDED.bad, last_reading = EXCLUDED.last_reading, last_reading_at = EXCLUDED.last_reading_at, fired_at = EXCLUDED.fired_at,
             fired_slot = EXCLUDED.fired_slot, good_at_fire = EXCLUDED.good_at_fire, bad_at_fire = EXCLUDED.bad_at_fire, dev_pending_tokens = EXCLUDED.dev_pending_tokens, updated_at = now()`,
          [
            mint, it.index, s(it.threshold), it.reserveReleaseBps, it.devReleaseBps, status, s(m.confirmSecs), m.intervals,
            open ? ts(m.windowStartTs) : null, open ? s(m.windowStartSlot) : null, open ? m.good : null, open ? m.bad : null,
            last ? s(last.marketCap) : null, last ? ts(last.ts) : null,
            it.fired ? ts(it.firedAt) : null, it.fired ? s(it.firedSlot) : null, it.fired ? it.goodAtFire : null, it.fired ? it.badAtFire : null, s(it.devPendingTokens),
          ],
        );
      }
    });
  }

  async setCoinMetadata(mint: string, m: { name: string; symbol: string; uri: string }): Promise<void> {
    await this.pool.query("UPDATE coins SET name = $2, symbol = $3, uri = $4, updated_at = now() WHERE mint = $1", [mint, m.name, m.symbol, m.uri]);
  }

  async listCoins(): Promise<CoinRow[]> {
    const r = await this.pool.query("SELECT mint, name, last_indexed_signature, active, graduated, unsupported_reason, created_slot::text AS created_slot FROM coins ORDER BY created_at");
    return r.rows.map((x) => ({ mint: x.mint, name: x.name, lastIndexedSignature: x.last_indexed_signature, active: x.active, graduated: x.graduated, unsupportedReason: x.unsupported_reason, createdSlot: x.created_slot === null || x.created_slot === undefined ? null : BigInt(x.created_slot) }));
  }

  async indexBatch(mint: string, events: EventRow[], cursor: { signature: string; slot: number }): Promise<number> {
    return this.tx(async (c) => {
      let inserted = 0;
      for (const e of events) {
        const r = await c.query(
          `INSERT INTO vault_events (mint, signature, event_index, event_name, kind, slot, block_time, lamports, tokens_bought, tokens_burned, data, fee_payer)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (signature, event_index) DO NOTHING`,
          [mint, e.signature, e.eventIndex, e.eventName, e.kind, e.slot, ts(e.blockTime), sn(e.lamports), sn(e.tokensBought), sn(e.tokensBurned), JSON.stringify(e.data), e.feePayer ?? null],
        );
        if ((r.rowCount ?? 0) === 0) continue; // seen before: its effects were applied then
        inserted++;
        const d = e.data as Record<string, any>;
        const asset = e.eventName.startsWith("Dev") ? 1 : 0;
        if (e.eventName === "RewardClaimed" || e.eventName === "DevTokensClaimed") {
          // the row may already be marked from the on-chain bitmap; the signature and time still belong on it
          await c.query("UPDATE reward_claims SET claimed = TRUE, claim_signature = COALESCE(claim_signature, $5), claimed_at = COALESCE($6, claimed_at) WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND leaf_index = $4", [mint, asset, d.epochId, d.index, e.signature, ts(e.blockTime)]);
          await c.query("UPDATE reward_epochs SET claimed_lamports = claimed_lamports + $4, claimed_count = claimed_count + 1, updated_at = now() WHERE mint = $1 AND asset = $2 AND epoch_id = $3", [mint, asset, d.epochId, d.amount]);
        } else if (e.eventName === "RewardsEpochPosted" || e.eventName === "DevEpochPosted") {
          await c.query(
            `UPDATE reward_epochs SET posted_at = COALESCE(posted_at, $4), claim_start = to_timestamp($5), expires_at = to_timestamp($6), post_signature = COALESCE(post_signature, $7), updated_at = now()
             WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND merkle_root = $8`,
            [mint, asset, d.epochId, ts(e.blockTime), d.claimStart, d.expiresAt, e.signature, d.merkleRoot],
          );
        } else if (["RewardsEpochExpired", "RewardsEpochCancelled", "DevEpochExpired", "DevEpochCancelled"].includes(e.eventName)) {
          await c.query("UPDATE reward_epochs SET status = $4, closed_signature = $5, updated_at = now() WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND status IN ('pending', 'posted')", [mint, asset, d.epochId, e.eventName.endsWith("Expired") ? "expired" : "cancelled", e.signature]);
        } else if (e.eventName === "TeamMemberPaid") {
          await c.query("UPDATE team_members SET total_paid = total_paid + $4, updated_at = now() WHERE mint = $1 AND idx = $2 AND wallet = $3", [mint, d.index, d.wallet, d.amount]);
        } else if (e.eventName === "MilestoneFired") {
          await c.query("UPDATE milestones SET fire_signature = $3, reserve_released = $4, dev_tokens_released = $5, updated_at = now() WHERE mint = $1 AND idx = $2", [mint, d.index, e.signature, d.reserveReleased, d.devTokensReleased]);
        } else if (e.eventName === "StalledRewardsReleased") {
          // S5: the whole holder bucket went to buy and burn, so nothing any
          // wallet was still owed from earlier rounds exists any more. Zeroed
          // HERE, in the transaction that stores the event, so no round can be
          // planned from accruals that outlived the money. A round that was
          // staged and not confirmed yet is zeroed too. The event row is the
          // record of the signature: `pendingResets` reads it back.
          await c.query("UPDATE reward_accruals SET lamports = 0, staged_lamports = CASE WHEN staged_epoch_id IS NULL THEN NULL ELSE 0 END, updated_at = now() WHERE mint = $1", [mint]);
          await c.query("DELETE FROM reward_accruals WHERE mint = $1 AND lamports = 0 AND staged_epoch_id IS NULL", [mint]);
        } else if (e.eventName === "HeldShareRegistered") {
          // the claim key is not stored anywhere: only the account that holds the share
          await c.query(
            `INSERT INTO held_shares (mint, idx, address, status, deadline, register_signature) VALUES ($1,$2,$3,'open',to_timestamp($4),$5)
             ON CONFLICT (mint, idx) DO UPDATE SET register_signature = COALESCE(held_shares.register_signature, EXCLUDED.register_signature), updated_at = now()`,
            [mint, d.slot, d.heldShare, d.deadlineTs, e.signature],
          );
        } else if (e.eventName === "HeldShareClaimed") {
          await c.query("UPDATE held_shares SET status = 'claimed', wallet = $3, claimed_at = COALESCE($4, claimed_at, now()), claim_signature = $5, updated_at = now() WHERE mint = $1 AND idx = $2", [mint, d.slot, d.wallet, ts(e.blockTime), e.signature]);
        } else if (e.eventName === "HeldShareExpired") {
          await c.query("UPDATE held_shares SET status = 'expired', expired_at = COALESCE($3, expired_at, now()), moved_amount = $4, expire_signature = $5, updated_at = now() WHERE mint = $1 AND idx = $2", [mint, d.slot, ts(e.blockTime), d.moved, e.signature]);
        }
      }
      await c.query("UPDATE coins SET last_indexed_signature = $2, last_indexed_slot = $3, updated_at = now() WHERE mint = $1", [mint, cursor.signature, cursor.slot]);
      return inserted;
    });
  }

  async getAccruals(mint: string): Promise<Map<string, bigint>> {
    const r = await this.pool.query("SELECT holder, lamports::text AS lamports FROM reward_accruals WHERE mint = $1 AND lamports > 0", [mint]);
    return new Map(r.rows.map((x) => [x.holder as string, BigInt(x.lamports)]));
  }

  async listOpenEpochs(mint: string, asset?: EpochAsset): Promise<EpochRow[]> {
    const r = await this.pool.query(
      `SELECT mint, asset, epoch_id::text AS epoch_id, epoch_address, merkle_root, total_lamports::text AS total_lamports, num_leaves, claim_window_secs::text AS claim_window_secs,
              snapshot_slot::text AS snapshot_slot, status, post_signature, claim_start, expires_at, created_at, commitment, weighting, min_leaf_amount::text AS min_leaf_amount, milestone_idx
       FROM reward_epochs WHERE mint = $1 AND status IN ('pending', 'posted') AND ($2::int IS NULL OR asset = $2) ORDER BY asset, epoch_id`,
      [mint, asset ?? null],
    );
    return r.rows.map((x) => ({
      mint: x.mint,
      asset: x.asset as EpochAsset,
      epochId: BigInt(x.epoch_id),
      epochAddress: x.epoch_address,
      merkleRoot: x.merkle_root,
      totalAmount: BigInt(x.total_lamports),
      numLeaves: x.num_leaves,
      claimWindowSecs: Number(x.claim_window_secs),
      snapshotSlot: Number(x.snapshot_slot),
      status: x.status,
      postSignature: x.post_signature,
      claimStart: unix(x.claim_start),
      expiresAt: unix(x.expires_at),
      createdAt: unix(x.created_at) ?? 0,
      commitment: x.commitment,
      weighting: x.weighting,
      minLeafAmount: x.min_leaf_amount === null ? null : BigInt(x.min_leaf_amount),
      milestoneIdx: x.milestone_idx,
    }));
  }

  async createPendingEpoch(e: NewEpoch, claims: ClaimRow[], accrualsAfter: Map<string, bigint> | null, file: { commitment: string; body: string } | null): Promise<void> {
    await this.tx(async (c) => {
      const id = s(e.epochId);
      // a previous attempt for this id that never landed makes room for this one
      await c.query("DELETE FROM reward_epochs WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND status = 'abandoned'", [e.mint, e.asset, id]);
      await c.query(
        `INSERT INTO reward_epochs (mint, asset, epoch_id, epoch_address, merkle_root, total_lamports, num_leaves, claim_window_secs, snapshot_slot, status, commitment, weighting, min_leaf_amount, milestone_idx, reset_signature)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11,$12,$13,$14)`,
        [e.mint, e.asset, id, e.epochAddress, e.merkleRoot, s(e.totalAmount), e.numLeaves, e.claimWindowSecs, e.snapshotSlot, e.commitment, e.weighting, sn(e.minLeafAmount), e.milestoneIdx, e.resetSignature ?? null],
      );
      for (let i = 0; i < claims.length; i += 2000) {
        const chunk = claims.slice(i, i + 2000).map((x) => ({ leaf_index: x.leafIndex, holder: x.holder, amount: s(x.amount), proof: x.proof, weight: sn(x.weight), avg: sn(x.avgBalance), floor: sn(x.floorBalance) }));
        await c.query(
          `INSERT INTO reward_claims (mint, asset, epoch_id, leaf_index, holder, amount_lamports, proof, weight, avg_balance, floor_balance)
           SELECT $1, $2, $3, x.leaf_index, x.holder, x.amount::numeric, x.proof, x.weight::numeric, x.avg::numeric, x.floor::numeric
           FROM jsonb_to_recordset($4::jsonb) AS x(leaf_index int, holder text, amount text, proof text[], weight text, avg text, floor text)`,
          [e.mint, e.asset, id, JSON.stringify(chunk)],
        );
      }
      if (file) {
        await c.query("INSERT INTO epoch_files (mint, asset, epoch_id, commitment, body) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (mint, asset, epoch_id) DO UPDATE SET commitment = EXCLUDED.commitment, body = EXCLUDED.body, created_at = now()", [e.mint, e.asset, id, file.commitment, file.body]);
      }
      if (accrualsAfter && e.asset === 0) {
        // stage: every current accrual becomes 0 unless the plan keeps it
        await c.query("UPDATE reward_accruals SET staged_lamports = 0, staged_epoch_id = $2, updated_at = now() WHERE mint = $1", [e.mint, id]);
        const entries = [...accrualsAfter.entries()];
        for (let i = 0; i < entries.length; i += 5000) {
          const chunk = entries.slice(i, i + 5000);
          await c.query(
            `INSERT INTO reward_accruals (mint, holder, lamports, staged_lamports, staged_epoch_id)
             SELECT $1, h, 0, a::numeric, $2 FROM unnest($3::text[], $4::text[]) AS t(h, a)
             ON CONFLICT (mint, holder) DO UPDATE SET staged_lamports = EXCLUDED.staged_lamports, staged_epoch_id = EXCLUDED.staged_epoch_id, updated_at = now()`,
            [e.mint, id, chunk.map((x) => x[0]), chunk.map((x) => s(x[1]))],
          );
        }
      }
    });
  }

  async confirmEpoch(mint: string, asset: EpochAsset, epochId: bigint, info: { signature: string | null; postedAt: number; claimStart: number; expiresAt: number }): Promise<void> {
    await this.tx(async (c) => {
      const id = s(epochId);
      const r = await c.query(
        `UPDATE reward_epochs SET status = 'posted', post_signature = COALESCE($4, post_signature), posted_at = $5, claim_start = $6, expires_at = $7, updated_at = now()
         WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND status = 'pending'`,
        [mint, asset, id, info.signature, ts(info.postedAt), ts(info.claimStart), ts(info.expiresAt)],
      );
      if ((r.rowCount ?? 0) === 0) return;
      if (asset !== 0) return;
      await c.query("UPDATE reward_accruals SET lamports = staged_lamports, staged_lamports = NULL, staged_epoch_id = NULL, updated_at = now() WHERE mint = $1 AND staged_epoch_id = $2", [mint, id]);
      await c.query("DELETE FROM reward_accruals WHERE mint = $1 AND lamports = 0 AND staged_epoch_id IS NULL", [mint]);
      // the sampling periods whose samples were this epoch's window are used up
      const f = await c.query("SELECT body FROM epoch_files WHERE mint = $1 AND asset = 0 AND epoch_id = $2", [mint, id]);
      if (f.rows[0]) {
        const window: string[] = JSON.parse(f.rows[0].body).window ?? [];
        const idxs = [...new Set(window.map((w) => /^p(\d+)-/.exec(w)?.[1]).filter((x): x is string => !!x))];
        if (idxs.length) await c.query("UPDATE sample_periods SET fee_epoch_id = $2, updated_at = now() WHERE mint = $1 AND idx = ANY($3::bigint[]) AND fee_epoch_id IS NULL", [mint, id, idxs]);
      }
    });
  }

  async abandonEpoch(mint: string, asset: EpochAsset, epochId: bigint): Promise<void> {
    await this.tx(async (c) => {
      const id = s(epochId);
      const r = await c.query("UPDATE reward_epochs SET status = 'abandoned', updated_at = now() WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND status = 'pending'", [mint, asset, id]);
      if ((r.rowCount ?? 0) === 0) return;
      await c.query("DELETE FROM reward_claims WHERE mint = $1 AND asset = $2 AND epoch_id = $3", [mint, asset, id]);
      await c.query("DELETE FROM epoch_files WHERE mint = $1 AND asset = $2 AND epoch_id = $3", [mint, asset, id]);
      if (asset !== 0) return;
      await c.query("UPDATE reward_accruals SET staged_lamports = NULL, staged_epoch_id = NULL, updated_at = now() WHERE mint = $1 AND staged_epoch_id = $2", [mint, id]);
      await c.query("DELETE FROM reward_accruals WHERE mint = $1 AND lamports = 0 AND staged_epoch_id IS NULL", [mint]);
    });
  }

  async closeEpoch(mint: string, asset: EpochAsset, epochId: bigint, status: "cancelled" | "expired", signature: string | null): Promise<void> {
    await this.pool.query("UPDATE reward_epochs SET status = $4, closed_signature = COALESCE($5, closed_signature), updated_at = now() WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND status = 'posted'", [mint, asset, s(epochId), status, signature]);
  }

  async listUnclaimed(mint: string, asset: EpochAsset, epochId: bigint, limit: number): Promise<ClaimRow[]> {
    const r = await this.pool.query("SELECT leaf_index, holder, amount_lamports::text AS amount, proof FROM reward_claims WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND NOT claimed ORDER BY leaf_index LIMIT $4", [mint, asset, s(epochId), limit]);
    return r.rows.map((x) => ({ leafIndex: x.leaf_index, holder: x.holder, amount: BigInt(x.amount), proof: x.proof }));
  }

  async markClaimed(mint: string, asset: EpochAsset, epochId: bigint, leafIndexes: number[]): Promise<void> {
    if (leafIndexes.length === 0) return;
    await this.pool.query("UPDATE reward_claims SET claimed = TRUE WHERE mint = $1 AND asset = $2 AND epoch_id = $3 AND leaf_index = ANY($4::int[]) AND NOT claimed", [mint, asset, s(epochId), leafIndexes]);
  }

  async getEpochFile(mint: string, asset: EpochAsset, epochId: bigint): Promise<{ commitment: string; body: string } | null> {
    const r = await this.pool.query("SELECT commitment, body FROM epoch_files WHERE mint = $1 AND asset = $2 AND epoch_id = $3", [mint, asset, s(epochId)]);
    return r.rows[0] ? { commitment: r.rows[0].commitment, body: r.rows[0].body } : null;
  }

  async upsertSamplePeriod(p: Omit<SamplePeriodRow, "feeEpochId"> & { commitSignature?: string | null; closeSignature?: string | null }): Promise<void> {
    await this.pool.query(
      `INSERT INTO sample_periods (mint, idx, commitment, start_slot, period_slots, status, seed, commit_signature, close_signature) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (mint, idx) DO UPDATE SET status = EXCLUDED.status, seed = COALESCE(EXCLUDED.seed, sample_periods.seed), start_slot = EXCLUDED.start_slot, period_slots = EXCLUDED.period_slots,
         commit_signature = COALESCE(EXCLUDED.commit_signature, sample_periods.commit_signature), close_signature = COALESCE(EXCLUDED.close_signature, sample_periods.close_signature), updated_at = now()`,
      [p.mint, s(p.idx), p.commitment, s(p.startSlot), s(p.periodSlots), p.status, p.seed, p.commitSignature ?? null, p.closeSignature ?? null],
    );
  }

  async listSamplePeriods(mint: string): Promise<SamplePeriodRow[]> {
    const r = await this.pool.query("SELECT mint, idx::text AS idx, commitment, start_slot::text AS start_slot, period_slots::text AS period_slots, status, seed, fee_epoch_id::text AS fee_epoch_id FROM sample_periods WHERE mint = $1 ORDER BY idx", [mint]);
    return r.rows.map((x) => ({ mint: x.mint, idx: BigInt(x.idx), commitment: x.commitment, startSlot: BigInt(x.start_slot), periodSlots: BigInt(x.period_slots), status: x.status, seed: x.seed, feeEpochId: x.fee_epoch_id === null ? null : BigInt(x.fee_epoch_id) }));
  }

  async insertSample(x: SampleRow, body: Uint8Array): Promise<void> {
    await this.pool.query(
      `INSERT INTO samples (mint, id, period_idx, i, target_slot, actual_slot, taken_at, late, wallets, root, body) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (mint, id) DO NOTHING`,
      [x.mint, x.id, sn(x.periodIdx), x.i, s(x.targetSlot), s(x.actualSlot), ts(x.takenAt), x.late, x.wallets, x.root, Buffer.from(body)],
    );
  }

  async listSamples(mint: string): Promise<SampleRow[]> {
    const r = await this.pool.query("SELECT mint, id, period_idx::text AS period_idx, i, target_slot::text AS target_slot, actual_slot::text AS actual_slot, taken_at, late, wallets, root FROM samples WHERE mint = $1 ORDER BY actual_slot, id", [mint]);
    return r.rows.map((x) => ({ mint: x.mint, id: x.id, periodIdx: x.period_idx === null ? null : BigInt(x.period_idx), i: x.i, targetSlot: BigInt(x.target_slot), actualSlot: BigInt(x.actual_slot), takenAt: unix(x.taken_at) ?? 0, late: x.late, wallets: x.wallets, root: x.root }));
  }

  async getSampleBody(mint: string, id: string): Promise<Uint8Array | null> {
    const r = await this.pool.query("SELECT body FROM samples WHERE mint = $1 AND id = $2", [mint, id]);
    return r.rows[0] ? Uint8Array.from(r.rows[0].body as Buffer) : null;
  }

  async getTradeCursor(mint: string, venue: "curve" | "pool"): Promise<string | null> {
    const r = await this.pool.query("SELECT last_signature FROM trade_cursors WHERE mint = $1 AND venue = $2", [mint, venue]);
    return r.rows[0]?.last_signature ?? null;
  }

  async insertTrades(mint: string, venue: "curve" | "pool", trades: TradeRecord[], inbox: string, cursor: { signature: string; slot: number }): Promise<number> {
    return this.tx(async (c) => {
      let inserted = 0;
      for (const t of trades) {
        // P0.10: fee_block0 and fee_buyback are copied from pump.fun's own
        // event, like the other fee columns. fee_block0 is a part of
        // fee_protocol; nothing here is computed from a fee schedule.
        //
        // A row this venue already has is rewritten only when a figure read
        // from the same event differs from what is stored, which is how a row
        // an older decoder wrote (no first-slot fee, a boost row with price 0)
        // is corrected: reset that venue's cursor and let the task walk it
        // again. An unchanged row is not written, so the count below stays
        // "rows that were new or corrected".
        const r = await c.query(
          `INSERT INTO trades (mint, signature, event_index, slot, block_time, venue, side, trader, token_amount, quote_amount, price, market_cap_after, fee_protocol, fee_creator, fee_lp, fee_block0, fee_buyback, is_vault)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
           ON CONFLICT (signature, event_index) DO UPDATE SET
             price = EXCLUDED.price, market_cap_after = EXCLUDED.market_cap_after, fee_protocol = EXCLUDED.fee_protocol,
             fee_creator = EXCLUDED.fee_creator, fee_lp = EXCLUDED.fee_lp, fee_block0 = EXCLUDED.fee_block0, fee_buyback = EXCLUDED.fee_buyback
           WHERE trades.price IS DISTINCT FROM EXCLUDED.price OR trades.market_cap_after IS DISTINCT FROM EXCLUDED.market_cap_after
              OR trades.fee_protocol IS DISTINCT FROM EXCLUDED.fee_protocol OR trades.fee_creator IS DISTINCT FROM EXCLUDED.fee_creator
              OR trades.fee_lp IS DISTINCT FROM EXCLUDED.fee_lp OR trades.fee_block0 IS DISTINCT FROM EXCLUDED.fee_block0
              OR trades.fee_buyback IS DISTINCT FROM EXCLUDED.fee_buyback`,
          [mint, t.signature, t.eventIndex, t.slot, ts(t.blockTime ?? Math.floor(Date.now() / 1000)), t.venue, t.side, t.trader?.toBase58() ?? null, s(t.tokenAmount), s(t.quoteAmount), tradePrice(t), s(t.marketCapAfter), s(t.feeProtocol), s(t.feeCreator), s(t.feeLp), s(t.feeBlock0), s(t.feeBuyback), t.trader?.toBase58() === inbox],
        );
        inserted += r.rowCount ?? 0;
      }
      await c.query(
        "INSERT INTO trade_cursors (mint, venue, last_signature, last_slot) VALUES ($1,$2,$3,$4) ON CONFLICT (mint, venue) DO UPDATE SET last_signature = EXCLUDED.last_signature, last_slot = EXCLUDED.last_slot, updated_at = now()",
        [mint, venue, cursor.signature, cursor.slot],
      );
      return inserted;
    });
  }

  async pendingFeeCandidates(limit: number): Promise<string[]> {
    if (limit <= 0) return [];
    const r = await this.pool.query("SELECT mint FROM coins ORDER BY updated_at NULLS FIRST, mint LIMIT $1", [limit]);
    return r.rows.map((x) => x.mint as string);
  }

  async setPendingCreatorFees(rows: readonly { mint: string; amount: bigint }[]): Promise<void> {
    if (rows.length === 0) return;
    // updated_at moves with the write, so the candidate order above is a round robin
    await this.pool.query(
      `UPDATE coins AS c SET pending_creator_fee = v.amount::numeric, updated_at = now()
       FROM unnest($1::text[], $2::text[]) AS v(mint, amount) WHERE c.mint = v.mint`,
      [rows.map((x) => x.mint), rows.map((x) => s(x.amount))],
    );
  }

  async listUpstream(): Promise<StoredUpstreamRow[]> {
    const r = await this.pool.query(
      `SELECT program_id, last_deploy_slot::text AS last_deploy_slot, data_hash, acked_deploy_slot::text AS acked_deploy_slot, acked_data_hash,
              config_fingerprint, acked_config_fingerprint
       FROM upstream_programs ORDER BY program_id`,
    );
    return r.rows.map((x) => ({
      programId: x.program_id,
      lastDeploySlot: x.last_deploy_slot === null ? null : BigInt(x.last_deploy_slot),
      dataHash: x.data_hash,
      ackedDeploySlot: x.acked_deploy_slot === null ? null : BigInt(x.acked_deploy_slot),
      ackedDataHash: x.acked_data_hash,
      configFingerprint: x.config_fingerprint,
      ackedConfigFingerprint: x.acked_config_fingerprint,
    }));
  }

  async saveUpstream(rows: readonly UpstreamReading[]): Promise<void> {
    if (rows.length === 0) return;
    await this.tx(async (c) => {
      for (const row of rows) {
        // A value we could not read (program missing, not upgradeable, not
        // hashed) is NULL here and keeps whatever was stored: this table is the
        // record of the last reading, not of this one tick.
        await c.query(
          `INSERT INTO upstream_programs (program_id, last_deploy_slot, data_hash, config_fingerprint, changed_at)
           VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() ELSE NULL END)
           ON CONFLICT (program_id) DO UPDATE SET
             last_deploy_slot  = COALESCE(EXCLUDED.last_deploy_slot, upstream_programs.last_deploy_slot),
             data_hash         = COALESCE(EXCLUDED.data_hash, upstream_programs.data_hash),
             config_fingerprint = COALESCE(EXCLUDED.config_fingerprint, upstream_programs.config_fingerprint),
             changed_at        = CASE WHEN $5 THEN now() ELSE upstream_programs.changed_at END,
             checked_at        = now()`,
          [row.programId, sn(row.lastDeploySlot), row.dataHash, row.configFingerprint, row.moved],
        );
      }
    });
  }

  async ackUpstream(): Promise<StoredUpstreamRow[]> {
    await this.pool.query("UPDATE upstream_programs SET acked_deploy_slot = last_deploy_slot, acked_data_hash = data_hash, acked_config_fingerprint = config_fingerprint");
    return this.listUpstream();
  }

  async heartbeat(task: string, keeper: string, phase: HeartbeatPhase, error: string | null = null): Promise<void> {
    // one statement whatever the phase: a column this phase does not speak about keeps its value
    await this.pool.query(
      `INSERT INTO keeper_heartbeat (task, keeper, last_started_at, last_ok_at, last_error_at, last_error)
       VALUES ($1, $2, CASE WHEN $3::text = 'start' THEN now() END, CASE WHEN $3::text = 'ok' THEN now() END, CASE WHEN $3::text = 'error' THEN now() END, CASE WHEN $3::text = 'error' THEN $4::text END)
       ON CONFLICT (task) DO UPDATE SET keeper = EXCLUDED.keeper,
         last_started_at = COALESCE(EXCLUDED.last_started_at, keeper_heartbeat.last_started_at),
         last_ok_at      = COALESCE(EXCLUDED.last_ok_at, keeper_heartbeat.last_ok_at),
         last_error_at   = COALESCE(EXCLUDED.last_error_at, keeper_heartbeat.last_error_at),
         last_error      = COALESCE(EXCLUDED.last_error, keeper_heartbeat.last_error)`,
      [task, keeper, phase, error === null ? null : error.slice(0, 500)],
    );
  }

  async savePlatformState(p: PlatformRow): Promise<number> {
    return this.tx(async (c) => {
      const old = (await c.query("SELECT admin, pending_admin, guardian, rewards_authority, pending_rewards_authority, treasury, upgrade_authority, upgrade_authority_known, program_last_deployed_slot::text AS program_last_deployed_slot FROM platform_state WHERE program_id = $1 FOR UPDATE", [p.programId])).rows[0];
      // an upgrade record that could not be read this pass says nothing: keep what was stored
      const upgrade = p.upgradeAuthorityKnown || !old ? { authority: p.upgradeAuthority, known: p.upgradeAuthorityKnown, slot: sn(p.programLastDeployedSlot) } : { authority: old.upgrade_authority as string | null, known: !!old.upgrade_authority_known, slot: old.program_last_deployed_slot as string | null };
      let changes = 0;
      if (old) {
        const before = platformKeys({ admin: old.admin, pendingAdmin: old.pending_admin, guardian: old.guardian, rewardsAuthority: old.rewards_authority, pendingRewardsAuthority: old.pending_rewards_authority, treasury: old.treasury, upgradeAuthority: old.upgrade_authority });
        // a first reading of the upgrade key (nothing known before) is not a change either
        for (const ch of platformKeyChanges(before, platformKeys(p), p.upgradeAuthorityKnown && !!old.upgrade_authority_known)) {
          await c.query("INSERT INTO platform_key_changes (program_id, role, old_address, new_address, seen_slot) VALUES ($1,$2,$3,$4,$5)", [p.programId, ch.role, ch.oldAddress, ch.newAddress, p.readSlot]);
          changes++;
        }
      }
      await c.query(
        `INSERT INTO platform_state (program_id, admin, pending_admin, guardian, rewards_authority, pending_rewards_authority, rewards_authority_effective_at, treasury, platform_fee_bps, min_claim_window_secs,
           allowed_quote_kinds, upgrade_authority, upgrade_authority_known, program_last_deployed_slot, key_kinds, read_slot)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (program_id) DO UPDATE SET admin = EXCLUDED.admin, pending_admin = EXCLUDED.pending_admin, guardian = EXCLUDED.guardian, rewards_authority = EXCLUDED.rewards_authority,
           pending_rewards_authority = EXCLUDED.pending_rewards_authority, rewards_authority_effective_at = EXCLUDED.rewards_authority_effective_at, treasury = EXCLUDED.treasury,
           platform_fee_bps = EXCLUDED.platform_fee_bps, min_claim_window_secs = EXCLUDED.min_claim_window_secs, allowed_quote_kinds = EXCLUDED.allowed_quote_kinds,
           upgrade_authority = EXCLUDED.upgrade_authority, upgrade_authority_known = EXCLUDED.upgrade_authority_known, program_last_deployed_slot = EXCLUDED.program_last_deployed_slot,
           key_kinds = EXCLUDED.key_kinds, read_slot = EXCLUDED.read_slot, updated_at = now()`,
        [p.programId, p.admin, p.pendingAdmin, p.guardian, p.rewardsAuthority, p.pendingRewardsAuthority, ts(p.rewardsAuthorityEffectiveAt), p.treasury, p.platformFeeBps, s(p.minClaimWindowSecs),
          p.allowedQuoteKinds, upgrade.authority, upgrade.known, upgrade.slot, JSON.stringify(p.keyKinds), p.readSlot],
      );
      return changes;
    });
  }

  async upsertHeldShares(mint: string, rows: readonly HeldShareRow[]): Promise<void> {
    for (const r of rows) {
      // 'open' never overwrites 'claimed' or 'expired': an event may have been indexed before this read
      await this.pool.query(
        `INSERT INTO held_shares (mint, idx, address, status, deadline, wallet, claimed_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (mint, idx) DO UPDATE SET address = EXCLUDED.address, deadline = EXCLUDED.deadline,
           status = CASE WHEN EXCLUDED.status = 'open' THEN held_shares.status ELSE EXCLUDED.status END,
           wallet = COALESCE(EXCLUDED.wallet, held_shares.wallet), claimed_at = COALESCE(held_shares.claimed_at, EXCLUDED.claimed_at), updated_at = now()
         WHERE held_shares.address IS DISTINCT FROM EXCLUDED.address OR held_shares.deadline IS DISTINCT FROM EXCLUDED.deadline
            OR (EXCLUDED.status <> 'open' AND held_shares.status IS DISTINCT FROM EXCLUDED.status) OR (EXCLUDED.wallet IS NOT NULL AND held_shares.wallet IS DISTINCT FROM EXCLUDED.wallet)`,
        [mint, r.idx, r.address, r.status, ts(r.deadline), r.wallet, ts(r.claimedAt)],
      );
    }
  }

  async setCreatedSlot(mint: string, slot: bigint, source: "curve" | "create_tx"): Promise<void> {
    await this.pool.query("UPDATE coins SET created_slot = $2, created_slot_source = $3, updated_at = now() WHERE mint = $1 AND created_slot IS NULL", [mint, s(slot), source]);
  }

  async pendingResets(mint: string): Promise<string[]> {
    // every release newer than the newest one a fee round (pending, posted, expired or cancelled) already names
    const r = await this.pool.query(
      `SELECT e.signature FROM vault_events e
       WHERE e.mint = $1 AND e.event_name = 'StalledRewardsReleased'
         AND e.slot > COALESCE((SELECT max(x.slot) FROM vault_events x JOIN reward_epochs r ON r.mint = x.mint AND r.reset_signature = x.signature
                                WHERE x.mint = $1 AND x.event_name = 'StalledRewardsReleased' AND r.asset = 0 AND r.status <> 'abandoned'), -1)
       ORDER BY e.slot, e.event_index`,
      [mint],
    );
    return r.rows.map((x) => x.signature as string);
  }

  async listEpochFiles(mint: string): Promise<{ asset: EpochAsset; epochId: bigint; commitment: string }[]> {
    const r = await this.pool.query("SELECT asset, epoch_id::text AS epoch_id, commitment FROM epoch_files WHERE mint = $1 ORDER BY asset, epoch_id", [mint]);
    return r.rows.map((x) => ({ asset: x.asset as EpochAsset, epochId: BigInt(x.epoch_id), commitment: x.commitment }));
  }

  async getEarlyFile(mint: string): Promise<{ commitment: string; body: string } | null> {
    const r = await this.pool.query("SELECT commitment, body FROM early_files WHERE mint = $1", [mint]);
    return r.rows[0] ? { commitment: r.rows[0].commitment, body: r.rows[0].body } : null;
  }

  async recordRun(r: RunRecord): Promise<void> {
    await this.pool.query("INSERT INTO keeper_runs (task, mint, status, signature, detail, error, started_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [r.task, r.mint ?? null, r.status, r.signature ?? null, JSON.stringify(jsonSafe(r.detail ?? {})), r.error ?? null, r.startedAt]);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

/** DRY_RUN: reads pass through to `inner` when there is one, writes do nothing. */
export class DryRepo implements Repo {
  readonly writable = false;
  /** F3 queries, read-only: every write is a no-op. Null with no database. */
  readonly holdersRepo: HoldersRepo | null;
  constructor(private readonly inner: Repo | null) {
    const through = inner?.holdersRepo ?? null;
    this.holdersRepo = through ? (through.writable ? new DryHoldersRepo(through) : through) : null;
  }
  ping = async () => {
    await this.inner?.ping();
  };
  upsertCoin = async () => {};
  upsertMilestones = async () => {};
  setCoinMetadata = async () => {};
  listCoins = async () => (this.inner ? this.inner.listCoins() : []);
  indexBatch = async () => 0;
  getAccruals = async (mint: string) => (this.inner ? this.inner.getAccruals(mint) : new Map<string, bigint>());
  listOpenEpochs = async (mint: string, asset?: EpochAsset) => (this.inner ? this.inner.listOpenEpochs(mint, asset) : []);
  createPendingEpoch = async () => {};
  confirmEpoch = async () => {};
  abandonEpoch = async () => {};
  closeEpoch = async () => {};
  listUnclaimed = async (mint: string, asset: EpochAsset, epochId: bigint, limit: number) => (this.inner ? this.inner.listUnclaimed(mint, asset, epochId, limit) : []);
  markClaimed = async () => {};
  getEpochFile = async (mint: string, asset: EpochAsset, epochId: bigint) => (this.inner ? this.inner.getEpochFile(mint, asset, epochId) : null);
  upsertSamplePeriod = async () => {};
  listSamplePeriods = async (mint: string) => (this.inner ? this.inner.listSamplePeriods(mint) : []);
  insertSample = async () => {};
  listSamples = async (mint: string) => (this.inner ? this.inner.listSamples(mint) : []);
  getSampleBody = async (mint: string, id: string) => (this.inner ? this.inner.getSampleBody(mint, id) : null);
  getTradeCursor = async (mint: string, venue: "curve" | "pool") => (this.inner ? this.inner.getTradeCursor(mint, venue) : null);
  insertTrades = async () => 0;
  pendingFeeCandidates = async (limit: number) => (this.inner ? this.inner.pendingFeeCandidates(limit) : []);
  setPendingCreatorFees = async () => {};
  listUpstream = async () => (this.inner ? this.inner.listUpstream() : []);
  saveUpstream = async () => {};
  ackUpstream = async () => (this.inner ? this.inner.listUpstream() : []);
  heartbeat = async () => {};
  savePlatformState = async () => 0;
  upsertHeldShares = async () => {};
  setCreatedSlot = async () => {};
  pendingResets = async (mint: string) => (this.inner ? this.inner.pendingResets(mint) : []);
  listEpochFiles = async (mint: string) => (this.inner ? this.inner.listEpochFiles(mint) : []);
  getEarlyFile = async (mint: string) => (this.inner ? this.inner.getEarlyFile(mint) : null);
  recordRun = async () => {};
  close = async () => {
    await this.inner?.close();
  };
}
