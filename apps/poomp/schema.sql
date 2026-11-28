-- poomp: baseline schema (PostgreSQL 14+).
-- Applied once by src/migrate.ts as version "0000_schema"; later changes go in
-- migrations/NNNN_name.sql. Every table is prefixed poomp_ so this can share a
-- database with the platform tables (coins, vault_events) without touching them.
-- Re-runnable (IF NOT EXISTS).

-- Real things that happened. id is stable per source, so collecting the same
-- thing twice is a no-op. Text columns are sanitised before they get here.
CREATE TABLE IF NOT EXISTS poomp_events (
  id           TEXT PRIMARY KEY,
  source       TEXT NOT NULL CHECK (source IN ('github', 'render', 'platform', 'note')),
  kind         TEXT NOT NULL CHECK (kind IN ('pr_merged', 'release', 'commit', 'deploy_succeeded', 'deploy_failed', 'platform_facts', 'note')),
  title        TEXT NOT NULL,
  body         TEXT NOT NULL DEFAULT '',
  url          TEXT,
  occurred_at  TIMESTAMPTZ NOT NULL,
  data         JSONB NOT NULL DEFAULT '{}'::jsonb,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- set once the event has been shown to the drafting model
  consumed_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS poomp_events_pending_idx ON poomp_events (occurred_at) WHERE consumed_at IS NULL;

-- Everything poomp wanted to say, including what was rejected and why.
CREATE TABLE IF NOT EXISTS poomp_drafts (
  id          BIGSERIAL PRIMARY KEY,
  text        TEXT NOT NULL,
  -- sha256 of the normalised text: the same sentence can only be drafted once
  text_hash   TEXT NOT NULL UNIQUE,
  category    TEXT NOT NULL CHECK (category IN ('shipped_update', 'progress_note', 'explainer', 'self_joke')),
  event_ids   TEXT[] NOT NULL DEFAULT '{}',
  status      TEXT NOT NULL CHECK (status IN ('queued', 'approved', 'rejected', 'posting', 'posted', 'failed')),
  reasons     JSONB NOT NULL DEFAULT '[]'::jsonb,
  memory_note TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at  TIMESTAMPTZ,
  decided_by  TEXT
);
CREATE INDEX IF NOT EXISTS poomp_drafts_status_idx ON poomp_drafts (status, created_at);

-- What was sent (or, with dry_run, what would have been sent).
-- UNIQUE (draft_id) is the last line of defence against posting a draft twice.
CREATE TABLE IF NOT EXISTS poomp_posts (
  id        BIGSERIAL PRIMARY KEY,
  draft_id  BIGINT NOT NULL UNIQUE REFERENCES poomp_drafts (id),
  x_post_id TEXT,
  text      TEXT NOT NULL,
  dry_run   BOOLEAN NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS poomp_posts_posted_at_idx ON poomp_posts (posted_at DESC);

-- Persona memory: short notes so poomp stays consistent and does not repeat himself.
CREATE TABLE IF NOT EXISTS poomp_memory (
  id         BIGSERIAL PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('posted', 'note')),
  note       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Small key/value state: X back-off time, last platform-facts snapshot.
CREATE TABLE IF NOT EXISTS poomp_state (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
