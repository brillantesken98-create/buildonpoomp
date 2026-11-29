-- bop_vault version 3 (growth build): pump.fun compatibility records, public
-- cranks, the per-coin fine print, the early-window rule and holders figures,
-- "hold my fee share first", vesting from graduation, claim-link team shares.
--
-- Everything here is additive and has a default (or is nullable), so rows
-- written before this migration stay valid and a version 2 coin reads as
-- "every new rule off". Re-runnable (IF NOT EXISTS), like the files before it.
--
-- Not here, on purpose: no partners table or partner columns, no table of
-- clicks, visits or referrers, no carry_events / carry_cursors, no
-- early_list_* columns. Claim keys and claim links are never stored.
--
-- Columns named *_lamports hold QUOTE UNITS (see 0003_vault_v2.sql).

-- ---- P0: compatibility with pump.fun's current programs ----------------------
ALTER TABLE coins
  -- creator fees pump.fun holds for this coin that the vault has not collected yet
  ADD COLUMN IF NOT EXISTS pending_creator_fee NUMERIC(20,0) NOT NULL DEFAULT 0;

ALTER TABLE trades
  -- copied from the event, never computed. fee_block0 is a part of fee_protocol.
  ADD COLUMN IF NOT EXISTS fee_block0  NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fee_buyback NUMERIC(20,0) NOT NULL DEFAULT 0;

-- One row per pump.fun program the vault calls. last_* is what the keeper read
-- last; acked_* is what an operator confirmed the build works against
-- (ack-upstream CLI). A difference is a note on /healthz, never a pause.
CREATE TABLE IF NOT EXISTS upstream_programs (
  program_id                TEXT PRIMARY KEY,
  last_deploy_slot          NUMERIC(20,0),
  -- hash of the program's executable data
  data_hash                 TEXT,
  acked_deploy_slot         NUMERIC(20,0),
  acked_data_hash           TEXT,
  -- hash over the config values the build depends on (rates, enable flags, fee config)
  config_fingerprint        TEXT,
  acked_config_fingerprint  TEXT,
  first_seen_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_at                TIMESTAMPTZ,
  checked_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---- F1: public cranks ---------------------------------------------------------
ALTER TABLE vault_events
  -- who sent (paid for) the transaction. NULL on rows indexed before this
  -- migration: the site then prints nothing instead of a guess.
  ADD COLUMN IF NOT EXISTS fee_payer TEXT;

-- One row per keeper task, overwritten: when it last started, last finished
-- well and last failed, and the fee wallet it ran with.
CREATE TABLE IF NOT EXISTS keeper_heartbeat (
  task             TEXT PRIMARY KEY,
  keeper           TEXT NOT NULL,
  last_started_at  TIMESTAMPTZ,
  last_ok_at       TIMESTAMPTZ,
  last_error_at    TIMESTAMPTZ,
  last_error       TEXT
);

ALTER TABLE reward_epochs
  -- the stall release that zeroed this coin's reward_accruals before this round
  -- was cut (also printed in the epoch file's "resets"); NULL when there was none
  ADD COLUMN IF NOT EXISTS reset_signature TEXT;

-- ---- F2: the platform account and its keys, as last read from the chain --------
CREATE TABLE IF NOT EXISTS platform_state (
  program_id                      TEXT PRIMARY KEY,
  admin                           TEXT NOT NULL,
  pending_admin                   TEXT,
  guardian                        TEXT NOT NULL,
  rewards_authority               TEXT NOT NULL,
  pending_rewards_authority       TEXT,
  rewards_authority_effective_at  TIMESTAMPTZ,
  treasury                        TEXT NOT NULL,
  platform_fee_bps                INT NOT NULL,
  min_claim_window_secs           BIGINT NOT NULL,
  allowed_quote_kinds             INT NOT NULL,
  -- NULL with upgrade_authority_known = true means the program is immutable
  upgrade_authority               TEXT,
  upgrade_authority_known         BOOLEAN NOT NULL DEFAULT false,
  program_last_deployed_slot      BIGINT,
  -- address -> wallet | program_account | program | missing
  key_kinds                       JSONB NOT NULL DEFAULT '{}',
  read_slot                       BIGINT NOT NULL,
  updated_at                      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Appended whenever one of the platform's addresses differs from the stored row.
CREATE TABLE IF NOT EXISTS platform_key_changes (
  id           BIGSERIAL PRIMARY KEY,
  program_id   TEXT NOT NULL,
  role         TEXT NOT NULL,
  old_address  TEXT,
  new_address  TEXT,
  seen_slot    BIGINT NOT NULL,
  seen_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_key_changes_program_idx ON platform_key_changes (program_id, seen_slot DESC, id DESC);

-- ---- coins: the version 3 rules and their state --------------------------------
ALTER TABLE coins
  -- F1: 0 = the stall rule is off (the default)
  ADD COLUMN IF NOT EXISTS rewards_stall_secs    BIGINT NOT NULL DEFAULT 0,
  -- when the holder bucket was first seen at or above the floor; NULL = not due
  ADD COLUMN IF NOT EXISTS rewards_due_since     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS stall_anchor          TIMESTAMPTZ,
  -- F3: slot the coin was created in, and where that number was read from
  ADD COLUMN IF NOT EXISTS created_slot          BIGINT,
  ADD COLUMN IF NOT EXISTS created_slot_source   TEXT CHECK (created_slot_source IN ('curve', 'create_tx')),
  -- 0 = the early rule is off
  ADD COLUMN IF NOT EXISTS sniper_window_slots   INTEGER NOT NULL DEFAULT 0 CHECK (sniper_window_slots BETWEEN 0 AND 255),
  -- when the keeper read the early window's buys (early_buyers, early_files)
  ADD COLUMN IF NOT EXISTS early_collected_at    TIMESTAMPTZ,
  -- F5: 0 = no hold
  ADD COLUMN IF NOT EXISTS trial_secs            INTEGER NOT NULL DEFAULT 0,
  -- 0 off, 1 running, 2 committed, 3 walked away, 4 lapsed
  ADD COLUMN IF NOT EXISTS trial_state           SMALLINT NOT NULL DEFAULT 0 CHECK (trial_state BETWEEN 0 AND 4),
  ADD COLUMN IF NOT EXISTS trial_end             TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_escrow_lamports NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- F6: 0 the dev lock clock starts at the dev buy, 1 at graduation
  ADD COLUMN IF NOT EXISTS dev_vest_start        SMALLINT NOT NULL DEFAULT 0 CHECK (dev_vest_start IN (0, 1)),
  -- F7: bit i set = team slot i was held for a claim link and expired
  ADD COLUMN IF NOT EXISTS held_expired          SMALLINT NOT NULL DEFAULT 0 CHECK (held_expired BETWEEN 0 AND 255);

-- ---- F3: the early window and holders figures ----------------------------------
-- One row per wallet that bought inside the tracked early window of a coin,
-- read once from the chain when the window has settled. Whether a row falls
-- inside the coin's own rule is slot_offset < coins.sniper_window_slots: there
-- is no posted list, so nothing is stored about one.
CREATE TABLE IF NOT EXISTS early_buyers (
  mint             TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  wallet           TEXT NOT NULL,
  first_slot       BIGINT NOT NULL,
  -- 0 = the coin's creation slot
  slot_offset      INTEGER NOT NULL,
  first_signature  TEXT NOT NULL,
  -- coin base units bought inside the window
  tokens           NUMERIC(20,0) NOT NULL,
  buys             INTEGER NOT NULL,
  same_tx_wallets  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (mint, wallet)
);
CREATE INDEX IF NOT EXISTS early_buyers_wallet_idx ON early_buyers (wallet);

-- The published window file of a coin: which buys fell in the early window.
-- Stored as text so the bytes never change.
CREATE TABLE IF NOT EXISTS early_files (
  mint        TEXT PRIMARY KEY REFERENCES coins (mint) ON DELETE CASCADE,
  commitment  TEXT NOT NULL,
  body        TEXT NOT NULL
);

-- Holders figures, one row per coin, overwritten by the keeper's holders task.
CREATE TABLE IF NOT EXISTS holder_stats (
  mint             TEXT PRIMARY KEY REFERENCES coins (mint) ON DELETE CASCADE,
  slot             BIGINT NOT NULL,
  taken_at         TIMESTAMPTZ NOT NULL,
  supply           NUMERIC(20,0) NOT NULL,
  holders          INTEGER NOT NULL,
  top10            JSONB NOT NULL,
  top10_tokens     NUMERIC(20,0) NOT NULL,
  dev_lock_tokens  NUMERIC(20,0) NOT NULL,
  insider_tokens   NUMERIC(20,0) NOT NULL,
  launch_wallets   INTEGER NOT NULL,
  launch_same_tx   INTEGER NOT NULL,
  launch_bought    NUMERIC(20,0) NOT NULL,
  launch_held      NUMERIC(20,0) NOT NULL,
  sniper_wallets   INTEGER NOT NULL,
  sniper_bought    NUMERIC(20,0) NOT NULL,
  sniper_held      NUMERIC(20,0) NOT NULL,
  -- NULL = not measured (the coin has no early rule, or the figure is not built)
  rule_wallets     INTEGER,
  rule_held        NUMERIC(20,0),
  carried_held     NUMERIC(20,0)
);

-- F3: "counted buys" are a query over trades (trader, side, token_amount, slot
-- after the window's last slot). trades already has all four columns since
-- 0004_trades.sql, so nothing is added to it here, and trades_mint_slot_idx
-- (mint, slot) already serves the range. trader is NULL only on 'boost' rows.

-- ---- F7: team shares held for a claim link -------------------------------------
-- One row per held team slot. Only the HeldShare account's address is stored,
-- never the claim key or the link.
CREATE TABLE IF NOT EXISTS held_shares (
  mint                TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  idx                 SMALLINT NOT NULL CHECK (idx BETWEEN 0 AND 7),
  -- the HeldShare account
  address             TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('open', 'claimed', 'expired')),
  deadline            TIMESTAMPTZ NOT NULL,
  -- the wallet the share was pointed at, once claimed
  wallet              TEXT,
  claimed_at          TIMESTAMPTZ,
  expired_at          TIMESTAMPTZ,
  -- quote units moved to buy and burn at expiry
  moved_amount        NUMERIC(20,0),
  register_signature  TEXT,
  claim_signature     TEXT,
  expire_signature    TEXT,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, idx)
);
CREATE INDEX IF NOT EXISTS held_shares_open ON held_shares (deadline) WHERE status = 'open';

-- ---- more event kinds -----------------------------------------------------------
--   kind 'stalled_release'  StalledRewardsReleased  holder bucket moved to buy and burn
--   kind 'dev_stall_burn'   a fired dev tranche burned after the stall period
--   kind 'dev_release'      dev lock tokens released to the creator
--   kind 'trial'            "hold my fee share first": committed, walked away, lapsed
--   kind 'held_share'       a claim-link team share registered, claimed, expired
ALTER TABLE vault_events DROP CONSTRAINT IF EXISTS vault_events_kind_check;
ALTER TABLE vault_events ADD CONSTRAINT vault_events_kind_check CHECK (kind IN (
  'collect', 'buyback_burn', 'pay_creator', 'pay_platform', 'reward_claim',
  'dev_claim', 'graduated', 'milestone', 'reserve_release', 'detached',
  'stalled_release', 'dev_stall_burn', 'dev_release', 'trial', 'held_share', 'other'));
