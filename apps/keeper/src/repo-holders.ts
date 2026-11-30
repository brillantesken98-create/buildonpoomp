// F3: the SQL of the early window, the counted buys and the holders figures.
//
// `Repo` (repo.ts) is the keeper's main SQL file. The three F3 tasks
// (`tasks/early.ts`, `tasks/holders.ts`, `tasks/counted.ts`) need a handful of
// queries it does not have, and they live here so the tasks stay free of SQL
// and can be tested with a fake.
//
// HOW THIS FILE REACHES THE DATABASE: a task is handed `deps.repo`, and
// `holdersRepoOf` reads its public `holdersRepo` property. `PgRepo` builds one
// on its own pool (so the F3 queries share the keeper's one pool and close
// with it), `DryRepo` hands out a read-only one (every write is a no-op, as
// DRY_RUN promises) or null with no database, and a test fake passes its own.
// A repo with no `holdersRepo` gives null, and the tasks then do nothing and
// a round on a coin with the rule waits.
//
// Nothing here is ever sent to the chain. No claim key, no secret, nothing
// about a person: wallets, slots and coin amounts that are public on chain.
import type { CountedBuys, EarlyBuyer, HolderBreakdown } from "@bop/sdk";
import type { PoolLike, Queryable } from "./repo.js";

/** A coin whose early window has not been read yet. */
export interface EarlyCandidate {
  mint: string;
  createdSlot: bigint;
  /** As the SDK and the published files spell it. */
  createdSlotSource: "curve" | "create-transaction";
  /** The coin row's `sniper_window_slots`; the task prefers the vault's own field when it has the vault. */
  sniperWindowSlots: number;
}
/** What the rewards gate needs to know about one coin's window. */
export interface EarlyState {
  /** Null until `discover` has read it. */
  createdSlot: bigint | null;
  createdSlotSource: "curve" | "create-transaction" | null;
  /** The `early` task has read the window and published its file. */
  collected: boolean;
}
/** How far the trades task has walked one venue of a coin. */
export interface TradeCursor {
  venue: "curve" | "pool";
  lastSignature: string | null;
  lastSlot: bigint | null;
}
/** One coin as the holders gate sees it. Only coins whose window has been read are listed. */
export interface HolderStatsState {
  mint: string;
  /** Slot of the stored figures; null when the coin has none yet. */
  statsSlot: bigint | null;
  /** Unix seconds the stored figures were taken at; null when the coin has none yet. */
  takenAt: number | null;
  /** Slot of the coin's newest indexed trade; null when it has none. */
  newestTradeSlot: bigint | null;
}

export interface HoldersRepo {
  /** False under DRY_RUN: every write below is then a no-op. */
  readonly writable: boolean;
  /** Coins with a known creation slot whose window has not been read, newest coin first. */
  earlyCandidates(limit: number): Promise<EarlyCandidate[]>;
  /**
   * Writes the window of a coin once: its `early_buyers` rows, its published
   * file and `coins.early_collected_at`, in one transaction. False (and
   * nothing written) when the coin already has a window: a published file's
   * bytes never change.
   */
  saveEarlyWindow(mint: string, buyers: readonly EarlyBuyer[], file: { commitment: string; body: string }): Promise<boolean>;
  /** Null for a coin the database does not know. */
  earlyState(mint: string): Promise<EarlyState | null>;
  tradeCursors(mint: string): Promise<TradeCursor[]>;
  /**
   * The counted buys: per trader, coins bought and coins sold in the indexed
   * trades of `mint` with `afterSlot < slot <= throughSlot`. Boost rows (no
   * trader) never count. `wallets` narrows the answer to those traders.
   */
  countedBuys(mint: string, afterSlot: bigint, throughSlot: bigint, wallets?: readonly string[]): Promise<Map<string, CountedBuys>>;
  /** One row per coin whose window has been read: what the holders gate decides on. */
  holderStates(): Promise<HolderStatsState[]>;
  /** Overwrites the coin's one `holder_stats` row. `takenAt` in unix seconds. */
  saveHolderStats(mint: string, b: HolderBreakdown, takenAt: number): Promise<void>;
}

const big = (v: unknown): bigint | null => (v === null || v === undefined ? null : BigInt(String(v)));
/** The database says `create_tx` (0005_growth_v3.sql), the SDK and the published files say `create-transaction`. */
const sourceOf = (v: unknown): "curve" | "create-transaction" | null => (v === "curve" ? "curve" : v === "create_tx" ? "create-transaction" : null);

export class PgHoldersRepo implements HoldersRepo {
  readonly writable = true;
  constructor(private readonly pool: PoolLike) {}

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

  async earlyCandidates(limit: number): Promise<EarlyCandidate[]> {
    if (limit <= 0) return [];
    const r = await this.pool.query(
      `SELECT mint, created_slot, created_slot_source, sniper_window_slots FROM coins
       WHERE created_slot IS NOT NULL AND early_collected_at IS NULL
       ORDER BY created_slot DESC, mint LIMIT $1`,
      [limit],
    );
    return r.rows.map((x) => ({ mint: x.mint as string, createdSlot: BigInt(String(x.created_slot)), createdSlotSource: sourceOf(x.created_slot_source) ?? "create-transaction", sniperWindowSlots: Number(x.sniper_window_slots) }));
  }

  async saveEarlyWindow(mint: string, buyers: readonly EarlyBuyer[], file: { commitment: string; body: string }): Promise<boolean> {
    return this.tx(async (c) => {
      // the row lock makes two keepers on one database agree on who writes
      const cur = await c.query("SELECT early_collected_at FROM coins WHERE mint = $1 FOR UPDATE", [mint]);
      if (cur.rows.length === 0 || cur.rows[0].early_collected_at !== null) return false;
      const has = await c.query("SELECT 1 FROM early_files WHERE mint = $1", [mint]);
      if (has.rows.length > 0) {
        // a file without the timestamp: keep the published bytes, only finish the bookkeeping
        await c.query("UPDATE coins SET early_collected_at = now() WHERE mint = $1", [mint]);
        return false;
      }
      await c.query("DELETE FROM early_buyers WHERE mint = $1", [mint]);
      if (buyers.length > 0) {
        await c.query(
          `INSERT INTO early_buyers (mint, wallet, first_slot, slot_offset, first_signature, tokens, buys, same_tx_wallets)
           SELECT $1, * FROM unnest($2::text[], $3::bigint[], $4::int[], $5::text[], $6::numeric[], $7::int[], $8::int[])`,
          [mint, buyers.map((b) => b.wallet), buyers.map((b) => b.firstSlot.toString()), buyers.map((b) => b.slotOffset), buyers.map((b) => b.firstSignature), buyers.map((b) => b.tokens.toString()), buyers.map((b) => b.buys), buyers.map((b) => b.sameTxWallets)],
        );
      }
      await c.query("INSERT INTO early_files (mint, commitment, body) VALUES ($1, $2, $3)", [mint, file.commitment, file.body]);
      await c.query("UPDATE coins SET early_collected_at = now() WHERE mint = $1", [mint]);
      return true;
    });
  }

  async earlyState(mint: string): Promise<EarlyState | null> {
    const r = await this.pool.query(
      `SELECT c.created_slot, c.created_slot_source,
              (c.early_collected_at IS NOT NULL AND EXISTS (SELECT 1 FROM early_files f WHERE f.mint = c.mint)) AS collected
       FROM coins c WHERE c.mint = $1`,
      [mint],
    );
    const x = r.rows[0];
    if (!x) return null;
    return { createdSlot: big(x.created_slot), createdSlotSource: sourceOf(x.created_slot_source), collected: x.collected === true };
  }

  async tradeCursors(mint: string): Promise<TradeCursor[]> {
    const r = await this.pool.query("SELECT venue, last_signature, last_slot FROM trade_cursors WHERE mint = $1", [mint]);
    return r.rows.map((x) => ({ venue: x.venue as "curve" | "pool", lastSignature: (x.last_signature as string | null) ?? null, lastSlot: big(x.last_slot) }));
  }

  async countedBuys(mint: string, afterSlot: bigint, throughSlot: bigint, wallets?: readonly string[]): Promise<Map<string, CountedBuys>> {
    const out = new Map<string, CountedBuys>();
    if (throughSlot <= afterSlot || (wallets && wallets.length === 0)) return out;
    // trades_mint_slot_idx (mint, slot) serves the range. A trade is counted for the wallet pump.fun's own event names as
    // the trader, on the curve, in a curve-completing buy and on the pool alike: the same events `fetchCountedBuys` of
    // @bop/sdk counts for one wallet checking itself.
    const r = await this.pool.query(
      `SELECT trader,
              COALESCE(sum(token_amount) FILTER (WHERE side = 'buy'), 0)::text AS bought,
              COALESCE(sum(token_amount) FILTER (WHERE side = 'sell'), 0)::text AS sold
       FROM trades
       WHERE mint = $1 AND slot > $2 AND slot <= $3 AND side IN ('buy', 'sell') AND trader IS NOT NULL
         AND ($4::text[] IS NULL OR trader = ANY($4::text[]))
       GROUP BY trader`,
      [mint, afterSlot.toString(), throughSlot.toString(), wallets ? [...wallets] : null],
    );
    for (const x of r.rows) out.set(x.trader as string, { bought: BigInt(String(x.bought)), sold: BigInt(String(x.sold)) });
    return out;
  }

  async holderStates(): Promise<HolderStatsState[]> {
    const r = await this.pool.query(
      `SELECT c.mint, h.slot AS stats_slot, extract(epoch FROM h.taken_at)::bigint AS taken_at,
              (SELECT max(t.slot) FROM trades t WHERE t.mint = c.mint) AS newest_trade_slot
       FROM coins c LEFT JOIN holder_stats h ON h.mint = c.mint
       WHERE c.early_collected_at IS NOT NULL
       ORDER BY c.mint`,
    );
    return r.rows.map((x) => ({ mint: x.mint as string, statsSlot: big(x.stats_slot), takenAt: x.taken_at === null || x.taken_at === undefined ? null : Number(x.taken_at), newestTradeSlot: big(x.newest_trade_slot) }));
  }

  async saveHolderStats(mint: string, b: HolderBreakdown, takenAt: number): Promise<void> {
    const cols = ["slot", "taken_at", "supply", "holders", "top10", "top10_tokens", "dev_lock_tokens", "insider_tokens", "launch_wallets", "launch_same_tx", "launch_bought", "launch_held", "sniper_wallets", "sniper_bought", "sniper_held", "rule_wallets", "rule_held", "carried_held"];
    const values: unknown[] = [
      b.slot,
      new Date(takenAt * 1000),
      b.supply.toString(),
      b.holders,
      JSON.stringify(b.top10.map((t) => ({ wallet: t.wallet, tokens: t.tokens.toString() }))),
      b.top10Tokens.toString(),
      b.devLockTokens.toString(),
      b.insiderTokens.toString(),
      b.launchSlot.wallets,
      b.launchSlot.sameTx,
      b.launchSlot.bought.toString(),
      b.launchSlot.held.toString(),
      b.snipers.wallets,
      b.snipers.bought.toString(),
      b.snipers.held.toString(),
      // NULL = not measured: the coin has no early rule
      b.rule ? b.rule.wallets : null,
      b.rule ? b.rule.held.toString() : null,
      // version 3 does not follow coins that are sent on (PLAN section 2), so this is never measured
      null,
    ];
    await this.pool.query(
      `INSERT INTO holder_stats (mint, ${cols.join(", ")}) VALUES ($1, ${cols.map((_c, i) => `$${i + 2}`).join(", ")})
       ON CONFLICT (mint) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`,
      [mint, ...values],
    );
  }
}

/** Reads through, writes nothing: what DRY_RUN gets. */
export class DryHoldersRepo implements HoldersRepo {
  readonly writable = false;
  constructor(private readonly inner: HoldersRepo) {}
  earlyCandidates = (limit: number) => this.inner.earlyCandidates(limit);
  saveEarlyWindow: HoldersRepo["saveEarlyWindow"] = async () => false;
  earlyState = (mint: string) => this.inner.earlyState(mint);
  tradeCursors = (mint: string) => this.inner.tradeCursors(mint);
  countedBuys = (mint: string, afterSlot: bigint, throughSlot: bigint, wallets?: readonly string[]) => this.inner.countedBuys(mint, afterSlot, throughSlot, wallets);
  holderStates = () => this.inner.holderStates();
  saveHolderStats: HoldersRepo["saveHolderStats"] = async () => {};
}

const isHoldersRepo = (v: unknown): v is HoldersRepo => !!v && typeof (v as HoldersRepo).countedBuys === "function" && typeof (v as HoldersRepo).holderStates === "function";
const cache = new WeakMap<object, HoldersRepo | null>();

/**
 * The F3 queries for the repo a task was handed, or null when that repo has
 * no database behind it. See the note at the top of this file. The answer is remembered per repo object.
 */
export function holdersRepoOf(repo: unknown): HoldersRepo | null {
  if (!repo || typeof repo !== "object") return null;
  const hit = cache.get(repo);
  if (hit !== undefined) return hit;
  const r = repo as { holdersRepo?: unknown; writable?: unknown };
  let out: HoldersRepo | null = isHoldersRepo(r.holdersRepo) ? r.holdersRepo : null;
  // a repo that says it writes nothing never gets a writing F3 repo, wherever it came from
  if (out && out.writable && r.writable === false) out = new DryHoldersRepo(out);
  cache.set(repo, out);
  return out;
}
