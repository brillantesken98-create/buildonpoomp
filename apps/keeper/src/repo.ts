// All SQL the keeper runs. `Repo` is the interface the tasks use; `PgRepo` is
// the Postgres implementation; `DryRepo` reads through to a database when one
// is configured and turns every write into a no-op (DRY_RUN).
import pg from "pg";
import type { VaultState } from "@bop/sdk";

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
}
export interface CoinFlags {
  curveComplete: boolean;
  graduated: boolean;
  unsupportedReason: string | null;
}
export interface EventRow {
  signature: string;
  eventIndex: number;
  eventName: string;
  kind: "collect" | "buyback_burn" | "pay_creator" | "pay_platform" | "reward_claim" | "other";
  slot: number;
  blockTime: number | null;
  lamports: bigint | null;
  tokensBought: bigint | null;
  tokensBurned: bigint | null;
  data: Record<string, string | number | boolean | null>;
}
export interface EpochRow {
  mint: string;
  epochId: bigint;
  epochAddress: string;
  merkleRoot: string;
  totalLamports: bigint;
  numLeaves: number;
  claimWindowSecs: number;
  snapshotSlot: number;
  status: "pending" | "posted" | "abandoned" | "cancelled" | "expired";
  postSignature: string | null;
  claimStart: number | null;
  expiresAt: number | null;
  createdAt: number;
}
export interface ClaimRow {
  leafIndex: number;
  holder: string;
  amount: bigint;
  proof: string[];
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

export interface Repo {
  readonly writable: boolean;
  ping(): Promise<void>;
  upsertCoin(v: VaultState, flags: CoinFlags): Promise<void>;
  setCoinMetadata(mint: string, m: { name: string; symbol: string; uri: string }): Promise<void>;
  listCoins(): Promise<CoinRow[]>;
  /** Stores events (idempotent), applies what they imply for epochs and claims, and moves the coin's cursor. One transaction. */
  indexBatch(mint: string, events: EventRow[], cursor: { signature: string; slot: number }): Promise<number>;
  getAccruals(mint: string): Promise<Map<string, bigint>>;
  /** Epochs in status pending or posted, oldest first. */
  listOpenEpochs(mint: string): Promise<EpochRow[]>;
  /** Writes the epoch as `pending`, its claims, and the staged accruals. One transaction. Fails if the epoch id exists. */
  createPendingEpoch(e: Omit<EpochRow, "status" | "postSignature" | "claimStart" | "expiresAt" | "createdAt">, claims: ClaimRow[], accrualsAfter: Map<string, bigint>): Promise<void>;
  /** pending -> posted, and the staged accruals take effect. One transaction. No-op when the epoch is not pending. */
  confirmEpoch(mint: string, epochId: bigint, info: { signature: string | null; postedAt: number; claimStart: number; expiresAt: number }): Promise<void>;
  /** pending -> abandoned: claims removed, staged accruals discarded. */
  abandonEpoch(mint: string, epochId: bigint): Promise<void>;
  closeEpoch(mint: string, epochId: bigint, status: "cancelled" | "expired", signature: string | null): Promise<void>;
  listUnclaimed(mint: string, epochId: bigint, limit: number): Promise<ClaimRow[]>;
  markClaimed(mint: string, epochId: bigint, leafIndexes: number[]): Promise<void>;
  recordRun(r: RunRecord): Promise<void>;
  close(): Promise<void>;
}

const s = (b: bigint) => b.toString();
const ts = (unix: number | bigint | null) => (unix === null ? null : new Date(Number(unix) * 1000));
const unix = (d: Date | null) => (d ? Math.floor(d.getTime() / 1000) : null);
const jsonSafe = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export class PgRepo implements Repo {
  readonly writable = true;
  constructor(private readonly pool: PoolLike) {}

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

  async upsertCoin(v: VaultState, f: CoinFlags): Promise<void> {
    await this.pool.query(
      `INSERT INTO coins (mint, vault, inbox, launcher, creator_wallet, platform_fee_bps, buyback_bps, holders_bps, creator_bps,
         buyback_max_spend_lamports, buyback_min_interval_secs, buyback_max_slippage_bps, locked, active, curve_complete, graduated, unsupported_reason, created_at,
         buyback_lamports, rewards_lamports, rewards_reserved_lamports, creator_lamports, platform_lamports,
         total_collected_lamports, total_buyback_spent_lamports, total_tokens_burned, total_rewards_claimed_lamports, total_creator_paid_lamports, total_platform_paid_lamports,
         dev_buy_pending_lamports, dev_buy_done, dev_lock_start, dev_cliff_secs, dev_vesting_secs, dev_locked_tokens, dev_released_tokens)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36)
       ON CONFLICT (mint) DO UPDATE SET
         launcher = EXCLUDED.launcher, creator_wallet = EXCLUDED.creator_wallet, platform_fee_bps = EXCLUDED.platform_fee_bps,
         buyback_bps = EXCLUDED.buyback_bps, holders_bps = EXCLUDED.holders_bps, creator_bps = EXCLUDED.creator_bps,
         buyback_max_spend_lamports = EXCLUDED.buyback_max_spend_lamports, buyback_min_interval_secs = EXCLUDED.buyback_min_interval_secs,
         buyback_max_slippage_bps = EXCLUDED.buyback_max_slippage_bps, locked = EXCLUDED.locked, active = EXCLUDED.active,
         curve_complete = EXCLUDED.curve_complete, graduated = EXCLUDED.graduated, unsupported_reason = EXCLUDED.unsupported_reason,
         buyback_lamports = EXCLUDED.buyback_lamports, rewards_lamports = EXCLUDED.rewards_lamports, rewards_reserved_lamports = EXCLUDED.rewards_reserved_lamports,
         creator_lamports = EXCLUDED.creator_lamports, platform_lamports = EXCLUDED.platform_lamports,
         total_collected_lamports = EXCLUDED.total_collected_lamports, total_buyback_spent_lamports = EXCLUDED.total_buyback_spent_lamports,
         total_tokens_burned = EXCLUDED.total_tokens_burned, total_rewards_claimed_lamports = EXCLUDED.total_rewards_claimed_lamports,
         total_creator_paid_lamports = EXCLUDED.total_creator_paid_lamports, total_platform_paid_lamports = EXCLUDED.total_platform_paid_lamports,
         dev_buy_pending_lamports = EXCLUDED.dev_buy_pending_lamports, dev_buy_done = EXCLUDED.dev_buy_done, dev_lock_start = EXCLUDED.dev_lock_start,
         dev_cliff_secs = EXCLUDED.dev_cliff_secs, dev_vesting_secs = EXCLUDED.dev_vesting_secs, dev_locked_tokens = EXCLUDED.dev_locked_tokens,
         dev_released_tokens = EXCLUDED.dev_released_tokens, updated_at = now()`,
      [
        v.mint.toBase58(), v.address.toBase58(), v.inbox.toBase58(), v.authority.toBase58(), v.creatorWallet.toBase58(), v.platformFeeBps, v.buybackBps, v.holdersBps, v.creatorBps,
        s(v.buybackMaxSpendLamports), s(v.buybackMinIntervalSecs), v.buybackMaxSlippageBps, v.locked, v.active, f.curveComplete, f.graduated, f.unsupportedReason, ts(v.createdAt),
        s(v.buybackLamports), s(v.rewardsLamports), s(v.rewardsReservedLamports), s(v.creatorLamports), s(v.platformLamports),
        s(v.totalCollectedLamports), s(v.totalBuybackSpentLamports), s(v.totalTokensBurned), s(v.totalRewardsClaimedLamports), s(v.totalCreatorPaidLamports), s(v.totalPlatformPaidLamports),
        s(v.devBuyPendingLamports), v.devBuyDone, v.devBuyDone ? ts(v.devLockStartTs) : null, s(v.devCliffSecs), s(v.devVestingSecs), s(v.devLockedTokens), s(v.devReleasedTokens),
      ],
    );
  }

  async setCoinMetadata(mint: string, m: { name: string; symbol: string; uri: string }): Promise<void> {
    await this.pool.query("UPDATE coins SET name = $2, symbol = $3, uri = $4, updated_at = now() WHERE mint = $1", [mint, m.name, m.symbol, m.uri]);
  }

  async listCoins(): Promise<CoinRow[]> {
    const r = await this.pool.query("SELECT mint, name, last_indexed_signature, active, graduated, unsupported_reason FROM coins ORDER BY created_at");
    return r.rows.map((x) => ({ mint: x.mint, name: x.name, lastIndexedSignature: x.last_indexed_signature, active: x.active, graduated: x.graduated, unsupportedReason: x.unsupported_reason }));
  }

  async indexBatch(mint: string, events: EventRow[], cursor: { signature: string; slot: number }): Promise<number> {
    return this.tx(async (c) => {
      let inserted = 0;
      for (const e of events) {
        const r = await c.query(
          `INSERT INTO vault_events (mint, signature, event_index, event_name, kind, slot, block_time, lamports, tokens_bought, tokens_burned, data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (signature, event_index) DO NOTHING`,
          [mint, e.signature, e.eventIndex, e.eventName, e.kind, e.slot, ts(e.blockTime), e.lamports === null ? null : s(e.lamports), e.tokensBought === null ? null : s(e.tokensBought), e.tokensBurned === null ? null : s(e.tokensBurned), JSON.stringify(e.data)],
        );
        if ((r.rowCount ?? 0) === 0) continue; // seen before: its effects were applied then
        inserted++;
        const d = e.data;
        if (e.eventName === "RewardClaimed") {
          // the row may already be marked from the on-chain bitmap; the signature and time still belong on it
          await c.query("UPDATE reward_claims SET claimed = TRUE, claim_signature = COALESCE(claim_signature, $4), claimed_at = COALESCE($5, claimed_at) WHERE mint = $1 AND epoch_id = $2 AND leaf_index = $3", [mint, d.epochId, d.index, e.signature, ts(e.blockTime)]);
          await c.query("UPDATE reward_epochs SET claimed_lamports = claimed_lamports + $3, claimed_count = claimed_count + 1, updated_at = now() WHERE mint = $1 AND epoch_id = $2", [mint, d.epochId, d.amount]);
        } else if (e.eventName === "RewardsEpochPosted") {
          await c.query(
            `UPDATE reward_epochs SET posted_at = COALESCE(posted_at, $3), claim_start = to_timestamp($4), expires_at = to_timestamp($5), post_signature = COALESCE(post_signature, $6), updated_at = now()
             WHERE mint = $1 AND epoch_id = $2 AND merkle_root = $7`,
            [mint, d.epochId, ts(e.blockTime), d.claimStart, d.expiresAt, e.signature, d.merkleRoot],
          );
        } else if (e.eventName === "RewardsEpochExpired" || e.eventName === "RewardsEpochCancelled") {
          await c.query("UPDATE reward_epochs SET status = $3, closed_signature = $4, updated_at = now() WHERE mint = $1 AND epoch_id = $2 AND status IN ('pending', 'posted')", [mint, d.epochId, e.eventName === "RewardsEpochExpired" ? "expired" : "cancelled", e.signature]);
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

  async listOpenEpochs(mint: string): Promise<EpochRow[]> {
    const r = await this.pool.query(
      `SELECT mint, epoch_id::text AS epoch_id, epoch_address, merkle_root, total_lamports::text AS total_lamports, num_leaves, claim_window_secs::text AS claim_window_secs,
              snapshot_slot::text AS snapshot_slot, status, post_signature, claim_start, expires_at, created_at
       FROM reward_epochs WHERE mint = $1 AND status IN ('pending', 'posted') ORDER BY epoch_id`,
      [mint],
    );
    return r.rows.map((x) => ({
      mint: x.mint,
      epochId: BigInt(x.epoch_id),
      epochAddress: x.epoch_address,
      merkleRoot: x.merkle_root,
      totalLamports: BigInt(x.total_lamports),
      numLeaves: x.num_leaves,
      claimWindowSecs: Number(x.claim_window_secs),
      snapshotSlot: Number(x.snapshot_slot),
      status: x.status,
      postSignature: x.post_signature,
      claimStart: unix(x.claim_start),
      expiresAt: unix(x.expires_at),
      createdAt: unix(x.created_at) ?? 0,
    }));
  }

  async createPendingEpoch(e: Omit<EpochRow, "status" | "postSignature" | "claimStart" | "expiresAt" | "createdAt">, claims: ClaimRow[], accrualsAfter: Map<string, bigint>): Promise<void> {
    await this.tx(async (c) => {
      // a previous attempt for this id that never landed makes room for this one
      await c.query("DELETE FROM reward_epochs WHERE mint = $1 AND epoch_id = $2 AND status = 'abandoned'", [e.mint, s(e.epochId)]);
      await c.query(
        `INSERT INTO reward_epochs (mint, epoch_id, epoch_address, merkle_root, total_lamports, num_leaves, claim_window_secs, snapshot_slot, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending')`,
        [e.mint, s(e.epochId), e.epochAddress, e.merkleRoot, s(e.totalLamports), e.numLeaves, e.claimWindowSecs, e.snapshotSlot],
      );
      for (let i = 0; i < claims.length; i += 2000) {
        const chunk = claims.slice(i, i + 2000).map((x) => ({ leaf_index: x.leafIndex, holder: x.holder, amount: s(x.amount), proof: x.proof }));
        await c.query(
          `INSERT INTO reward_claims (mint, epoch_id, leaf_index, holder, amount_lamports, proof)
           SELECT $1, $2, x.leaf_index, x.holder, x.amount::numeric, x.proof FROM jsonb_to_recordset($3::jsonb) AS x(leaf_index int, holder text, amount text, proof text[])`,
          [e.mint, s(e.epochId), JSON.stringify(chunk)],
        );
      }
      // stage: every current accrual becomes 0 unless the plan keeps it
      await c.query("UPDATE reward_accruals SET staged_lamports = 0, staged_epoch_id = $2, updated_at = now() WHERE mint = $1", [e.mint, s(e.epochId)]);
      const entries = [...accrualsAfter.entries()];
      for (let i = 0; i < entries.length; i += 5000) {
        const chunk = entries.slice(i, i + 5000);
        await c.query(
          `INSERT INTO reward_accruals (mint, holder, lamports, staged_lamports, staged_epoch_id)
           SELECT $1, h, 0, a::numeric, $2 FROM unnest($3::text[], $4::text[]) AS t(h, a)
           ON CONFLICT (mint, holder) DO UPDATE SET staged_lamports = EXCLUDED.staged_lamports, staged_epoch_id = EXCLUDED.staged_epoch_id, updated_at = now()`,
          [e.mint, s(e.epochId), chunk.map((x) => x[0]), chunk.map((x) => s(x[1]))],
        );
      }
    });
  }

  async confirmEpoch(mint: string, epochId: bigint, info: { signature: string | null; postedAt: number; claimStart: number; expiresAt: number }): Promise<void> {
    await this.tx(async (c) => {
      const r = await c.query(
        `UPDATE reward_epochs SET status = 'posted', post_signature = COALESCE($3, post_signature), posted_at = $4, claim_start = $5, expires_at = $6, updated_at = now()
         WHERE mint = $1 AND epoch_id = $2 AND status = 'pending'`,
        [mint, s(epochId), info.signature, ts(info.postedAt), ts(info.claimStart), ts(info.expiresAt)],
      );
      if ((r.rowCount ?? 0) === 0) return;
      await c.query("UPDATE reward_accruals SET lamports = staged_lamports, staged_lamports = NULL, staged_epoch_id = NULL, updated_at = now() WHERE mint = $1 AND staged_epoch_id = $2", [mint, s(epochId)]);
      await c.query("DELETE FROM reward_accruals WHERE mint = $1 AND lamports = 0 AND staged_epoch_id IS NULL", [mint]);
    });
  }

  async abandonEpoch(mint: string, epochId: bigint): Promise<void> {
    await this.tx(async (c) => {
      const r = await c.query("UPDATE reward_epochs SET status = 'abandoned', updated_at = now() WHERE mint = $1 AND epoch_id = $2 AND status = 'pending'", [mint, s(epochId)]);
      if ((r.rowCount ?? 0) === 0) return;
      await c.query("DELETE FROM reward_claims WHERE mint = $1 AND epoch_id = $2", [mint, s(epochId)]);
      await c.query("UPDATE reward_accruals SET staged_lamports = NULL, staged_epoch_id = NULL, updated_at = now() WHERE mint = $1 AND staged_epoch_id = $2", [mint, s(epochId)]);
      await c.query("DELETE FROM reward_accruals WHERE mint = $1 AND lamports = 0 AND staged_epoch_id IS NULL", [mint]);
    });
  }

  async closeEpoch(mint: string, epochId: bigint, status: "cancelled" | "expired", signature: string | null): Promise<void> {
    await this.pool.query("UPDATE reward_epochs SET status = $3, closed_signature = COALESCE($4, closed_signature), updated_at = now() WHERE mint = $1 AND epoch_id = $2 AND status = 'posted'", [mint, s(epochId), status, signature]);
  }

  async listUnclaimed(mint: string, epochId: bigint, limit: number): Promise<ClaimRow[]> {
    const r = await this.pool.query("SELECT leaf_index, holder, amount_lamports::text AS amount, proof FROM reward_claims WHERE mint = $1 AND epoch_id = $2 AND NOT claimed ORDER BY leaf_index LIMIT $3", [mint, s(epochId), limit]);
    return r.rows.map((x) => ({ leafIndex: x.leaf_index, holder: x.holder, amount: BigInt(x.amount), proof: x.proof }));
  }

  async markClaimed(mint: string, epochId: bigint, leafIndexes: number[]): Promise<void> {
    if (leafIndexes.length === 0) return;
    await this.pool.query("UPDATE reward_claims SET claimed = TRUE WHERE mint = $1 AND epoch_id = $2 AND leaf_index = ANY($3::int[]) AND NOT claimed", [mint, s(epochId), leafIndexes]);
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
  constructor(private readonly inner: Repo | null) {}
  ping = async () => {
    await this.inner?.ping();
  };
  upsertCoin = async () => {};
  setCoinMetadata = async () => {};
  listCoins = async () => (this.inner ? this.inner.listCoins() : []);
  indexBatch = async () => 0;
  getAccruals = async (mint: string) => (this.inner ? this.inner.getAccruals(mint) : new Map<string, bigint>());
  listOpenEpochs = async (mint: string) => (this.inner ? this.inner.listOpenEpochs(mint) : []);
  createPendingEpoch = async () => {};
  confirmEpoch = async () => {};
  abandonEpoch = async () => {};
  closeEpoch = async () => {};
  listUnclaimed = async (mint: string, epochId: bigint, limit: number) => (this.inner ? this.inner.listUnclaimed(mint, epochId, limit) : []);
  markClaimed = async () => {};
  recordRun = async () => {};
  close = async () => {
    await this.inner?.close();
  };
}
