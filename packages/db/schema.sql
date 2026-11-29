-- buildonpump.fun: baseline schema (PostgreSQL 14+).
-- Applied once by migrate.ts as version "0000_schema"; later changes go in
-- migrations/NNNN_name.sql. Written to be re-runnable (IF NOT EXISTS) so it can
-- also be piped into psql by hand.
--
-- This file is the version 1 baseline only, not the whole schema. What a
-- current database also has comes from migrations/ (see migrations/README.md):
--   0001, 0002  coin_metadata, metadata_upload_attempts
--   0003        vault version 2: more coins columns, team_members, milestones,
--               sample_periods, samples, epoch_files, asset on the epoch keys
--   0004        trades, trade_cursors, candles_1m
--   0005        growth version 3: upstream_programs, keeper_heartbeat,
--               platform_state, platform_key_changes, early_buyers, early_files,
--               holder_stats, held_shares, more coins / trades / vault_events /
--               reward_epochs columns, and the full list of vault_events.kind
-- The CHECK lists and the coins split check below are the version 1 ones; the
-- migrations replace them.
--
-- Conventions: addresses and signatures are base58 text; lamports and token
-- base units are NUMERIC(20,0) (a u64 does not fit BIGINT); on-chain times are
-- TIMESTAMPTZ converted from the cluster clock.

-- Coins launched through the platform: one row per bop_vault Vault account.
-- The chain is the source of truth; the keeper refreshes this row from it.
CREATE TABLE IF NOT EXISTS coins (
  mint                          TEXT PRIMARY KEY,
  vault                         TEXT NOT NULL UNIQUE,
  inbox                         TEXT NOT NULL UNIQUE,
  name                          TEXT,
  symbol                        TEXT,
  uri                           TEXT,
  launcher                      TEXT NOT NULL,
  creator_wallet                TEXT NOT NULL,
  -- rules
  platform_fee_bps              INTEGER NOT NULL CHECK (platform_fee_bps BETWEEN 0 AND 1000),
  buyback_bps                   INTEGER NOT NULL CHECK (buyback_bps BETWEEN 0 AND 10000),
  holders_bps                   INTEGER NOT NULL CHECK (holders_bps BETWEEN 0 AND 10000),
  creator_bps                   INTEGER NOT NULL CHECK (creator_bps BETWEEN 0 AND 10000),
  buyback_max_spend_lamports    NUMERIC(20,0) NOT NULL,
  buyback_min_interval_secs     BIGINT NOT NULL,
  buyback_max_slippage_bps      INTEGER NOT NULL,
  locked                        BOOLEAN NOT NULL DEFAULT FALSE,
  -- lifecycle
  active                        BOOLEAN NOT NULL DEFAULT FALSE,
  curve_complete                BOOLEAN NOT NULL DEFAULT FALSE,
  graduated                     BOOLEAN NOT NULL DEFAULT FALSE,
  unsupported_reason            TEXT,
  created_at                    TIMESTAMPTZ NOT NULL,
  -- buckets and lifetime counters, as last read from the vault
  buyback_lamports              NUMERIC(20,0) NOT NULL DEFAULT 0,
  rewards_lamports              NUMERIC(20,0) NOT NULL DEFAULT 0,
  rewards_reserved_lamports     NUMERIC(20,0) NOT NULL DEFAULT 0,
  creator_lamports              NUMERIC(20,0) NOT NULL DEFAULT 0,
  platform_lamports             NUMERIC(20,0) NOT NULL DEFAULT 0,
  total_collected_lamports      NUMERIC(20,0) NOT NULL DEFAULT 0,
  total_buyback_spent_lamports  NUMERIC(20,0) NOT NULL DEFAULT 0,
  total_tokens_burned           NUMERIC(20,0) NOT NULL DEFAULT 0,
  total_rewards_claimed_lamports NUMERIC(20,0) NOT NULL DEFAULT 0,
  total_creator_paid_lamports   NUMERIC(20,0) NOT NULL DEFAULT 0,
  total_platform_paid_lamports  NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- dev-buy lock
  dev_buy_pending_lamports      NUMERIC(20,0) NOT NULL DEFAULT 0,
  dev_buy_done                  BOOLEAN NOT NULL DEFAULT FALSE,
  dev_lock_start                TIMESTAMPTZ,
  dev_cliff_secs                BIGINT NOT NULL DEFAULT 0,
  dev_vesting_secs              BIGINT NOT NULL DEFAULT 0,
  dev_locked_tokens             NUMERIC(20,0) NOT NULL DEFAULT 0,
  dev_released_tokens           NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- indexer cursor: newest signature of the vault account already indexed
  last_indexed_signature        TEXT,
  last_indexed_slot             BIGINT,
  discovered_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (buyback_bps + holders_bps + creator_bps = 10000)
);
CREATE INDEX IF NOT EXISTS coins_created_at_idx ON coins (created_at DESC);
CREATE INDEX IF NOT EXISTS coins_launcher_idx ON coins (launcher);
CREATE INDEX IF NOT EXISTS coins_graduated_idx ON coins (graduated, created_at DESC);

-- Every bop_vault event, decoded from transaction logs.
--   kind 'collect'       FeesCollected       lamports = amount booked
--   kind 'buyback_burn'  BuybackBurned       lamports = spent, tokens_bought, tokens_burned
--   kind 'pay_creator'   CreatorPaid         lamports = amount
--   kind 'pay_platform'  PlatformPaid        lamports = amount
--   kind 'reward_claim'  RewardClaimed       lamports = amount
--   kind 'other'         everything else (see event_name and data)
CREATE TABLE IF NOT EXISTS vault_events (
  id             BIGSERIAL PRIMARY KEY,
  mint           TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  signature      TEXT NOT NULL,
  -- position among the program's events in that transaction
  event_index    INTEGER NOT NULL,
  event_name     TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('collect', 'buyback_burn', 'pay_creator', 'pay_platform', 'reward_claim', 'other')),
  slot           BIGINT NOT NULL,
  block_time     TIMESTAMPTZ,
  lamports       NUMERIC(20,0),
  tokens_bought  NUMERIC(20,0),
  tokens_burned  NUMERIC(20,0),
  -- the full event, JSON-safe (u64 as decimal strings, keys as base58)
  data           JSONB NOT NULL,
  inserted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (signature, event_index)
);
CREATE INDEX IF NOT EXISTS vault_events_mint_slot_idx ON vault_events (mint, slot DESC, event_index DESC);
CREATE INDEX IF NOT EXISTS vault_events_kind_idx ON vault_events (mint, kind, slot DESC);

-- Holder-reward epochs the keeper built.
--   pending    written before the post transaction is sent (idempotency record)
--   posted     the epoch account exists on-chain with this root
--   abandoned  the post never landed; the on-chain epoch id is still free
--   cancelled  the guardian cancelled it on-chain
--   expired    closed after its claim window; unclaimed lamports went back to the bucket
CREATE TABLE IF NOT EXISTS reward_epochs (
  mint               TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  epoch_id           BIGINT NOT NULL,
  epoch_address      TEXT NOT NULL,
  merkle_root        TEXT NOT NULL CHECK (merkle_root ~ '^[0-9a-f]{64}$'),
  total_lamports     NUMERIC(20,0) NOT NULL CHECK (total_lamports > 0),
  num_leaves         INTEGER NOT NULL CHECK (num_leaves > 0),
  claim_window_secs  BIGINT NOT NULL,
  -- slot the holder snapshot was read at
  snapshot_slot      BIGINT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'abandoned', 'cancelled', 'expired')),
  post_signature     TEXT,
  posted_at          TIMESTAMPTZ,
  claim_start        TIMESTAMPTZ,
  expires_at         TIMESTAMPTZ,
  claimed_lamports   NUMERIC(20,0) NOT NULL DEFAULT 0,
  claimed_count      INTEGER NOT NULL DEFAULT 0,
  closed_signature   TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, epoch_id)
);
CREATE INDEX IF NOT EXISTS reward_epochs_status_idx ON reward_epochs (status, expires_at);

-- One row per leaf of an epoch: what a holder may claim, the proof to claim it
-- with, and whether it has been claimed. The web app reads proofs from here.
CREATE TABLE IF NOT EXISTS reward_claims (
  mint             TEXT NOT NULL,
  epoch_id         BIGINT NOT NULL,
  leaf_index       INTEGER NOT NULL CHECK (leaf_index >= 0),
  holder           TEXT NOT NULL,
  amount_lamports  NUMERIC(20,0) NOT NULL CHECK (amount_lamports > 0),
  -- sibling hashes, leaf to root, hex
  proof            TEXT[] NOT NULL,
  claimed          BOOLEAN NOT NULL DEFAULT FALSE,
  claim_signature  TEXT,
  claimed_at       TIMESTAMPTZ,
  PRIMARY KEY (mint, epoch_id, leaf_index),
  FOREIGN KEY (mint, epoch_id) REFERENCES reward_epochs (mint, epoch_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS reward_claims_holder_idx ON reward_claims (holder, claimed);
CREATE INDEX IF NOT EXISTS reward_claims_unclaimed_idx ON reward_claims (mint, epoch_id) WHERE NOT claimed;

-- Rewards a holder has earned that were too small to put in a leaf yet (the
-- program refuses leaves below the rent-exempt minimum). `staged_lamports` is
-- the value this row takes when epoch `staged_epoch_id` is confirmed on-chain.
CREATE TABLE IF NOT EXISTS reward_accruals (
  mint             TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  holder           TEXT NOT NULL,
  lamports         NUMERIC(20,0) NOT NULL DEFAULT 0 CHECK (lamports >= 0),
  staged_lamports  NUMERIC(20,0) CHECK (staged_lamports >= 0),
  staged_epoch_id  BIGINT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, holder),
  CHECK ((staged_lamports IS NULL) = (staged_epoch_id IS NULL))
);
CREATE INDEX IF NOT EXISTS reward_accruals_staged_idx ON reward_accruals (mint, staged_epoch_id) WHERE staged_epoch_id IS NOT NULL;

-- What the keeper did (or, in DRY_RUN, would have done), one row per attempt.
CREATE TABLE IF NOT EXISTS keeper_runs (
  id           BIGSERIAL PRIMARY KEY,
  task         TEXT NOT NULL,
  mint         TEXT,
  status       TEXT NOT NULL CHECK (status IN ('ok', 'skipped', 'error')),
  signature    TEXT,
  detail       JSONB NOT NULL DEFAULT '{}'::jsonb,
  error        TEXT,
  started_at   TIMESTAMPTZ NOT NULL,
  finished_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS keeper_runs_task_idx ON keeper_runs (task, started_at DESC);
CREATE INDEX IF NOT EXISTS keeper_runs_mint_idx ON keeper_runs (mint, started_at DESC);
CREATE INDEX IF NOT EXISTS keeper_runs_errors_idx ON keeper_runs (started_at DESC) WHERE status = 'error';
