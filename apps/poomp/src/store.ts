// Memory lives in Postgres. Store is the only thing the scheduler and the CLI
// talk to; PgStore is the real one, MemoryStore is for tests and the offline
// dry run. Both must behave the same (test/store.test.ts runs one suite on both).

import { createHash } from "node:crypto";
import { normalizeForCompare } from "./similarity.ts";
import type { Candidate, Draft, DraftStatus, Event, MemoryNote, Post } from "./types.ts";

export interface NewDraft extends Candidate {
  status: "queued" | "rejected";
  reasons: string[];
  /** When it was drafted (the tick's clock). Defaults to now. */
  createdAt?: Date;
}

export interface TransitionOpts {
  reason?: string;
  by?: string;
  countAttempt?: boolean;
  /** Recorded when a draft becomes approved. */
  approval?: { mode: "dry" | "live"; sig: string | null };
  /** Forget the model-written memory note (auto mode keeps none). */
  dropMemoryNote?: boolean;
}

export interface Store {
  /** Inserts events that are not known yet. Returns how many were new. */
  addEvents(events: Event[]): Promise<number>;
  /** Events not yet shown to the drafting model, oldest first. */
  pendingEvents(limit: number): Promise<Event[]>;
  markEventsConsumed(ids: string[]): Promise<void>;
  getEvents(ids: string[]): Promise<Event[]>;

  /** Returns null when the same (normalised) text was drafted before. */
  addDraft(d: NewDraft): Promise<Draft | null>;
  getDraft(id: number): Promise<Draft | null>;
  listDrafts(statuses: DraftStatus[], limit: number): Promise<Draft[]>;
  /** Moves a draft from one of `from` to `to`. Returns false if it was not in `from` (someone else got there first). */
  transition(id: number, from: DraftStatus[], to: DraftStatus, opts?: TransitionOpts): Promise<boolean>;

  /** Records the post and marks the draft posted. Throws if the draft already has a post. */
  recordPost(p: { draftId: number; xPostId: string | null; text: string; dryRun: boolean; at: Date }): Promise<Post>;
  recentPosts(limit: number): Promise<Post[]>;
  countPostsSince(since: Date): Promise<number>;

  addMemory(kind: MemoryNote["kind"], note: string): Promise<void>;
  /** Newest first. `since` leaves out older notes (memory expires). */
  recentMemory(limit: number, since?: Date): Promise<MemoryNote[]>;
  deleteMemory(id: number): Promise<boolean>;

  getState<T>(key: string): Promise<T | null>;
  setState(key: string, value: unknown): Promise<void>;

  /** Runs fn only if no other tick holds the lock. Returns null when it was skipped. */
  withTickLock<T>(fn: () => Promise<T>): Promise<T | null>;
}

export function textHash(text: string): string {
  return createHash("sha256").update(normalizeForCompare(text)).digest("hex");
}

// ---------------------------------------------------------------- in memory

export class MemoryStore implements Store {
  events = new Map<string, Event & { consumed: boolean }>();
  drafts: Draft[] = [];
  posts: Post[] = [];
  memory: MemoryNote[] = [];
  state = new Map<string, unknown>();
  private hashes = new Set<string>();
  private locked = false;
  private seq = 0;

  async addEvents(events: Event[]): Promise<number> {
    let n = 0;
    for (const e of events) {
      if (this.events.has(e.id)) continue;
      this.events.set(e.id, { ...e, consumed: false });
      n++;
    }
    return n;
  }
  async pendingEvents(limit: number): Promise<Event[]> {
    return [...this.events.values()]
      .filter((e) => !e.consumed)
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .slice(0, limit)
      .map(({ consumed: _c, ...e }) => e);
  }
  async markEventsConsumed(ids: string[]): Promise<void> {
    for (const id of ids) {
      const e = this.events.get(id);
      if (e) e.consumed = true;
    }
  }
  async getEvents(ids: string[]): Promise<Event[]> {
    return ids.flatMap((id) => {
      const e = this.events.get(id);
      if (!e) return [];
      const { consumed: _c, ...rest } = e;
      return [rest];
    });
  }
  async addDraft(d: NewDraft): Promise<Draft | null> {
    const h = textHash(d.text);
    if (this.hashes.has(h)) return null;
    this.hashes.add(h);
    const draft: Draft = {
      id: ++this.seq,
      text: d.text,
      category: d.category,
      eventIds: [...d.eventIds],
      status: d.status,
      reasons: [...d.reasons],
      memoryNote: d.memoryNote ?? null,
      attempts: 0,
      createdAt: d.createdAt ?? new Date(),
      decidedBy: null,
      approvedMode: null,
      approvalSig: null,
    };
    this.drafts.push(draft);
    return { ...draft };
  }
  async getDraft(id: number): Promise<Draft | null> {
    const d = this.drafts.find((x) => x.id === id);
    return d ? { ...d } : null;
  }
  async listDrafts(statuses: DraftStatus[], limit: number): Promise<Draft[]> {
    return this.drafts.filter((d) => statuses.includes(d.status)).slice(0, limit).map((d) => ({ ...d }));
  }
  async transition(id: number, from: DraftStatus[], to: DraftStatus, opts: TransitionOpts = {}): Promise<boolean> {
    const d = this.drafts.find((x) => x.id === id);
    if (!d || !from.includes(d.status)) return false;
    d.status = to;
    if (to === "approved" && opts.approval) {
      d.approvedMode = opts.approval.mode;
      d.approvalSig = opts.approval.sig;
    } else if (to === "queued") {
      d.approvedMode = null;
      d.approvalSig = null;
    }
    if (opts.dropMemoryNote) d.memoryNote = null;
    if (opts.reason) d.reasons = [...d.reasons, opts.reason];
    if (opts.by) d.decidedBy = opts.by;
    if (opts.countAttempt) d.attempts++;
    return true;
  }
  async recordPost(p: { draftId: number; xPostId: string | null; text: string; dryRun: boolean; at: Date }): Promise<Post> {
    if (this.posts.some((x) => x.draftId === p.draftId)) throw new Error(`draft ${p.draftId} already has a post`);
    const post: Post = { id: ++this.seq, draftId: p.draftId, xPostId: p.xPostId, text: p.text, dryRun: p.dryRun, postedAt: p.at };
    this.posts.push(post);
    const d = this.drafts.find((x) => x.id === p.draftId);
    if (d) d.status = "posted";
    return { ...post };
  }
  async recentPosts(limit: number): Promise<Post[]> {
    return [...this.posts].sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime()).slice(0, limit);
  }
  async countPostsSince(since: Date): Promise<number> {
    return this.posts.filter((p) => p.postedAt.getTime() > since.getTime()).length;
  }
  async addMemory(kind: MemoryNote["kind"], note: string): Promise<void> {
    this.memory.push({ id: ++this.seq, kind, note, createdAt: new Date() });
  }
  async recentMemory(limit: number, since?: Date): Promise<MemoryNote[]> {
    return this.memory.filter((m) => !since || m.createdAt.getTime() >= since.getTime()).slice(-limit).reverse();
  }
  async deleteMemory(id: number): Promise<boolean> {
    const i = this.memory.findIndex((m) => m.id === id);
    if (i < 0) return false;
    this.memory.splice(i, 1);
    return true;
  }
  async getState<T>(key: string): Promise<T | null> {
    return (this.state.get(key) as T | undefined) ?? null;
  }
  async setState(key: string, value: unknown): Promise<void> {
    this.state.set(key, JSON.parse(JSON.stringify(value)));
  }
  async withTickLock<T>(fn: () => Promise<T>): Promise<T | null> {
    if (this.locked) return null;
    this.locked = true;
    try {
      return await fn();
    } finally {
      this.locked = false;
    }
  }
}

// ---------------------------------------------------------------- postgres

/** The one method PgStore needs. pg.Pool, pg.Client and PGlite all fit. */
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

const TICK_LOCK_KEY = 4_207_190_012; // arbitrary, fixed; differs from the migration lock

function toDate(v: unknown): Date {
  return v instanceof Date ? v : new Date(String(v));
}

function rowToEvent(r: Record<string, unknown>): Event {
  return {
    id: String(r.id),
    source: r.source as Event["source"],
    kind: r.kind as Event["kind"],
    title: String(r.title),
    body: String(r.body),
    url: r.url === null ? null : String(r.url),
    occurredAt: toDate(r.occurred_at),
    data: (typeof r.data === "string" ? JSON.parse(r.data) : r.data) as Event["data"],
  };
}

function rowToDraft(r: Record<string, unknown>): Draft {
  return {
    id: Number(r.id),
    text: String(r.text),
    category: r.category as Draft["category"],
    eventIds: r.event_ids as string[],
    status: r.status as DraftStatus,
    reasons: (typeof r.reasons === "string" ? JSON.parse(r.reasons) : r.reasons) as string[],
    memoryNote: r.memory_note === null ? null : String(r.memory_note),
    attempts: Number(r.attempts),
    createdAt: toDate(r.created_at),
    decidedBy: r.decided_by === null ? null : String(r.decided_by),
    approvedMode: r.approved_mode === "dry" || r.approved_mode === "live" ? r.approved_mode : null,
    approvalSig: typeof r.approval_sig === "string" ? r.approval_sig : null,
  };
}

function rowToPost(r: Record<string, unknown>): Post {
  return {
    id: Number(r.id),
    draftId: Number(r.draft_id),
    xPostId: r.x_post_id === null ? null : String(r.x_post_id),
    text: String(r.text),
    dryRun: Boolean(r.dry_run),
    postedAt: toDate(r.posted_at),
  };
}

export class PgStore implements Store {
  private readonly db: Queryable;
  private ticking = false;
  /**
   * `db` must be ONE connection (a pg.Client or a checked-out pool client), not a
   * pool: the tick lock is a session-level advisory lock and recordPost uses a
   * transaction, and both need every statement to go down the same connection.
   */
  constructor(db: Queryable) {
    this.db = db;
  }

  async addEvents(events: Event[]): Promise<number> {
    let n = 0;
    for (const e of events) {
      const r = await this.db.query(
        `INSERT INTO poomp_events (id, source, kind, title, body, url, occurred_at, data)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [e.id, e.source, e.kind, e.title, e.body, e.url, e.occurredAt.toISOString(), JSON.stringify(e.data)],
      );
      n += r.rows.length;
    }
    return n;
  }
  async pendingEvents(limit: number): Promise<Event[]> {
    const r = await this.db.query("SELECT * FROM poomp_events WHERE consumed_at IS NULL ORDER BY occurred_at ASC, id ASC LIMIT $1", [limit]);
    return r.rows.map(rowToEvent);
  }
  async markEventsConsumed(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.query("UPDATE poomp_events SET consumed_at = now() WHERE id = ANY($1::text[]) AND consumed_at IS NULL", [ids]);
  }
  async getEvents(ids: string[]): Promise<Event[]> {
    if (ids.length === 0) return [];
    const r = await this.db.query("SELECT * FROM poomp_events WHERE id = ANY($1::text[])", [ids]);
    return r.rows.map(rowToEvent);
  }
  async addDraft(d: NewDraft): Promise<Draft | null> {
    const r = await this.db.query(
      `INSERT INTO poomp_drafts (text, text_hash, category, event_ids, status, reasons, memory_note, created_at)
       VALUES ($1, $2, $3, $4::text[], $5, $6::jsonb, $7, $8)
       ON CONFLICT (text_hash) DO NOTHING RETURNING *`,
      [d.text, textHash(d.text), d.category, d.eventIds, d.status, JSON.stringify(d.reasons), d.memoryNote ?? null, (d.createdAt ?? new Date()).toISOString()],
    );
    const row = r.rows[0];
    return row ? rowToDraft(row) : null;
  }
  async getDraft(id: number): Promise<Draft | null> {
    const r = await this.db.query("SELECT * FROM poomp_drafts WHERE id = $1", [id]);
    const row = r.rows[0];
    return row ? rowToDraft(row) : null;
  }
  async listDrafts(statuses: DraftStatus[], limit: number): Promise<Draft[]> {
    const r = await this.db.query("SELECT * FROM poomp_drafts WHERE status = ANY($1::text[]) ORDER BY created_at ASC, id ASC LIMIT $2", [statuses, limit]);
    return r.rows.map(rowToDraft);
  }
  async transition(id: number, from: DraftStatus[], to: DraftStatus, opts: TransitionOpts = {}): Promise<boolean> {
    // One UPDATE with the old status in the WHERE clause: two ticks cannot both win.
    const r = await this.db.query(
      `UPDATE poomp_drafts
          SET status = $3,
              reasons = CASE WHEN $4::text IS NULL THEN reasons ELSE reasons || to_jsonb($4::text) END,
              decided_by = COALESCE($5::text, decided_by),
              decided_at = now(),
              attempts = attempts + $6::int,
              approved_mode = CASE WHEN $3 = 'approved' AND $7::text IS NOT NULL THEN $7::text WHEN $3 = 'queued' THEN NULL ELSE approved_mode END,
              approval_sig = CASE WHEN $3 = 'approved' AND $7::text IS NOT NULL THEN $8::text WHEN $3 = 'queued' THEN NULL ELSE approval_sig END,
              memory_note = CASE WHEN $9::boolean THEN NULL ELSE memory_note END
        WHERE id = $1 AND status = ANY($2::text[])
        RETURNING id`,
      [id, from, to, opts.reason ?? null, opts.by ?? null, opts.countAttempt ? 1 : 0, opts.approval?.mode ?? null, opts.approval?.sig ?? null, opts.dropMemoryNote === true],
    );
    return r.rows.length === 1;
  }
  async recordPost(p: { draftId: number; xPostId: string | null; text: string; dryRun: boolean; at: Date }): Promise<Post> {
    await this.db.query("BEGIN");
    try {
      const r = await this.db.query(
        "INSERT INTO poomp_posts (draft_id, x_post_id, text, dry_run, posted_at) VALUES ($1, $2, $3, $4, $5) RETURNING *",
        [p.draftId, p.xPostId, p.text, p.dryRun, p.at.toISOString()],
      );
      await this.db.query("UPDATE poomp_drafts SET status = 'posted', decided_at = now() WHERE id = $1", [p.draftId]);
      await this.db.query("COMMIT");
      return rowToPost(r.rows[0]!);
    } catch (e) {
      await this.db.query("ROLLBACK");
      throw e;
    }
  }
  async recentPosts(limit: number): Promise<Post[]> {
    const r = await this.db.query("SELECT * FROM poomp_posts ORDER BY posted_at DESC, id DESC LIMIT $1", [limit]);
    return r.rows.map(rowToPost);
  }
  async countPostsSince(since: Date): Promise<number> {
    const r = await this.db.query("SELECT count(*)::int AS n FROM poomp_posts WHERE posted_at > $1", [since.toISOString()]);
    return Number(r.rows[0]?.n ?? 0);
  }
  async addMemory(kind: MemoryNote["kind"], note: string): Promise<void> {
    await this.db.query("INSERT INTO poomp_memory (kind, note) VALUES ($1, $2)", [kind, note]);
  }
  async deleteMemory(id: number): Promise<boolean> {
    const r = await this.db.query("DELETE FROM poomp_memory WHERE id = $1 RETURNING id", [id]);
    return r.rows.length === 1;
  }
  async recentMemory(limit: number, since?: Date): Promise<MemoryNote[]> {
    const r = await this.db.query("SELECT * FROM poomp_memory WHERE created_at >= $2 ORDER BY id DESC LIMIT $1", [limit, (since ?? new Date(0)).toISOString()]);
    return r.rows.map((x) => ({ id: Number(x.id), kind: x.kind as MemoryNote["kind"], note: String(x.note), createdAt: toDate(x.created_at) }));
  }
  async getState<T>(key: string): Promise<T | null> {
    const r = await this.db.query("SELECT value FROM poomp_state WHERE key = $1", [key]);
    const row = r.rows[0];
    if (!row) return null;
    // Stored as {"v": ...} so the driver always hands back an object, never a bare JSON string.
    const wrapped = (typeof row.value === "string" ? JSON.parse(row.value) : row.value) as { v?: T };
    return wrapped.v ?? null;
  }
  async setState(key: string, value: unknown): Promise<void> {
    await this.db.query(
      "INSERT INTO poomp_state (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
      [key, JSON.stringify({ v: value })],
    );
  }
  async withTickLock<T>(fn: () => Promise<T>): Promise<T | null> {
    // A session-level advisory lock is re-entrant: the same connection can take it twice.
    // So a second tick on THIS store (a worker loop whose tick outlasted its interval)
    // is refused here, before Postgres is asked.
    if (this.ticking) return null;
    this.ticking = true;
    try {
      const r = await this.db.query("SELECT pg_try_advisory_lock($1) AS ok", [TICK_LOCK_KEY]);
      if (r.rows[0]?.ok !== true) return null;
      try {
        return await fn();
      } finally {
        await this.db.query("SELECT pg_advisory_unlock($1)", [TICK_LOCK_KEY]);
      }
    } finally {
      this.ticking = false;
    }
  }
}
