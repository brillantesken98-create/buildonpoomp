-- bop_vault version 2: two fee splits, team payouts, burn and dev-lock
-- milestones, loyalty-weighted rewards, token (dev) epochs, non-SOL quotes.
--
-- Column names ending in _lamports are kept so existing queries keep working,
-- but from now on they hold QUOTE UNITS: lamports for a SOL coin, the quote
-- token's smallest units for a USDC or custom-pair coin (see coins.quote_mint
-- and coins.quote_decimals). Never add them up across coins with different
-- quotes.

-- ---- coins -----------------------------------------------------------------
ALTER TABLE coins
  -- F6 / F7: what the coin is priced in
  ADD COLUMN IF NOT EXISTS quote_mint                     TEXT NOT NULL DEFAULT 'So11111111111111111111111111111111111111112',
  ADD COLUMN IF NOT EXISTS quote_token_program            TEXT NOT NULL DEFAULT 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  -- 0 SOL, 1 USDC, 2 quote-control token, 3 another pump.fun coin
  ADD COLUMN IF NOT EXISTS quote_kind                     SMALLINT NOT NULL DEFAULT 0 CHECK (quote_kind BETWEEN 0 AND 3),
  ADD COLUMN IF NOT EXISTS quote_decimals                 SMALLINT NOT NULL DEFAULT 9,
  -- the curve's starting virtual quote reserves; 0 until the vault is bound
  ADD COLUMN IF NOT EXISTS seed                           NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- milestone reading at which the curve completes; 0 = unknown (bound after migration)
  ADD COLUMN IF NOT EXISTS grad_cap                       NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pump_creator_fee_bps_at_launch INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rent_prepaid_lamports          NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- F1: the two splits. buyback_bps / holders_bps / creator_bps / reserve_bps
  -- stay as "the split in force" (bonding until vault_graduated, then graduated).
  ADD COLUMN IF NOT EXISTS reserve_bps                    INTEGER NOT NULL DEFAULT 0 CHECK (reserve_bps BETWEEN 0 AND 10000),
  ADD COLUMN IF NOT EXISTS bonding_buyback_bps            INTEGER,
  ADD COLUMN IF NOT EXISTS bonding_holders_bps            INTEGER,
  ADD COLUMN IF NOT EXISTS bonding_creator_bps            INTEGER,
  ADD COLUMN IF NOT EXISTS bonding_reserve_bps            INTEGER,
  ADD COLUMN IF NOT EXISTS graduated_buyback_bps          INTEGER,
  ADD COLUMN IF NOT EXISTS graduated_holders_bps          INTEGER,
  ADD COLUMN IF NOT EXISTS graduated_creator_bps          INTEGER,
  ADD COLUMN IF NOT EXISTS graduated_reserve_bps          INTEGER,
  -- the vault's own graduation latch (coins.graduated says the PumpSwap pool exists)
  ADD COLUMN IF NOT EXISTS vault_graduated                BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS graduated_at                   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS graduated_slot                 BIGINT,
  ADD COLUMN IF NOT EXISTS completion_noted_at            TIMESTAMPTZ,
  -- set once pump.fun has redirected the coin's creator fees: the vault earns nothing any more
  ADD COLUMN IF NOT EXISTS detached_at                    TIMESTAMPTZ,
  -- F2
  ADD COLUMN IF NOT EXISTS loyalty_mode                   SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS loyalty_boost_bps              INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS loyalty_lookback_secs          BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS min_eligible_balance           NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sample_period_index            BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sample_periods_revealed        BIGINT NOT NULL DEFAULT 0,
  -- F3: creator_lamports is now the sum owed to the team, total_creator_paid_lamports the sum paid
  ADD COLUMN IF NOT EXISTS team_size                      SMALLINT NOT NULL DEFAULT 1,
  -- F4
  ADD COLUMN IF NOT EXISTS has_milestones                 BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS reserve_lamports               NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reserve_cum_bps                INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reserve_deadline               TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS total_reserve_booked_lamports  NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_reserve_released_lamports NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- F5: coin base units
  ADD COLUMN IF NOT EXISTS dev_has_shares                 BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS dev_holder_alloc_tokens        NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dev_dist_pending_tokens        NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dev_dist_reserved_tokens       NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dev_dist_claimed_tokens        NUMERIC(20,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dev_dist_burned_tokens         NUMERIC(20,0) NOT NULL DEFAULT 0;

-- version 1 required three shares summing to 10000; there are four now
ALTER TABLE coins DROP CONSTRAINT IF EXISTS coins_check;
ALTER TABLE coins ADD CONSTRAINT coins_split_sum CHECK (buyback_bps + holders_bps + creator_bps + reserve_bps = 10000);
CREATE INDEX IF NOT EXISTS coins_quote_idx ON coins (quote_mint);

-- ---- F3: team payout split ---------------------------------------------------
CREATE TABLE IF NOT EXISTS team_members (
  mint               TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  idx                SMALLINT NOT NULL CHECK (idx BETWEEN 0 AND 7),
  wallet             TEXT NOT NULL,
  -- share of the creator share; a coin's rows sum to 10000
  bps                INTEGER NOT NULL CHECK (bps BETWEEN 0 AND 10000),
  -- credited and not yet paid, in quote units
  owed               NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- sum of TeamMemberPaid events indexed for this slot's wallet
  total_paid         NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- token quotes: whether the wallet's quote token account exists (the keeper never creates it)
  has_quote_account  BOOLEAN,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, idx)
);
CREATE INDEX IF NOT EXISTS team_members_wallet_idx ON team_members (wallet);

-- ---- F4 / F5: milestones -------------------------------------------------------
--   waiting    not reached; no window open
--   armed      a confirmation window is open (see window_* and good / bad)
--   confirmed  the window confirmed; waiting for fire_milestone
--   fired      done, never undone
CREATE TABLE IF NOT EXISTS milestones (
  mint                 TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  idx                  SMALLINT NOT NULL CHECK (idx BETWEEN 0 AND 7),
  -- price x 1,000,000,000 coins, in quote units
  threshold            NUMERIC(20,0) NOT NULL,
  reserve_release_bps  INTEGER NOT NULL DEFAULT 0,
  dev_release_bps      INTEGER NOT NULL DEFAULT 0,
  status               TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'armed', 'confirmed', 'fired')),
  confirm_secs         BIGINT NOT NULL,
  intervals            INTEGER NOT NULL,
  -- window state of the milestone that is next (NULL on the others)
  window_started_at    TIMESTAMPTZ,
  window_start_slot    BIGINT,
  good                 INTEGER,
  bad                  INTEGER,
  -- last reading the keeper saw on chain for this coin (the same on every row of the coin)
  last_reading         NUMERIC(20,0),
  last_reading_at      TIMESTAMPTZ,
  fired_at             TIMESTAMPTZ,
  fired_slot           BIGINT,
  good_at_fire         INTEGER,
  bad_at_fire          INTEGER,
  fire_signature       TEXT,
  -- from the MilestoneFired event
  reserve_released     NUMERIC(20,0),
  dev_tokens_released  NUMERIC(20,0),
  -- F5: released by this milestone and not yet in a token epoch
  dev_pending_tokens   NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- the keeper holds a dev-token epoch back for a person to look when it saw the window as doubtful
  flagged              BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, idx)
);
CREATE INDEX IF NOT EXISTS milestones_status_idx ON milestones (status);

-- ---- epochs: fee epochs (asset 0, quote token) and dev-token epochs (asset 1, the coin) ----
ALTER TABLE reward_epochs
  ADD COLUMN IF NOT EXISTS asset            SMALLINT NOT NULL DEFAULT 0 CHECK (asset IN (0, 1)),
  -- keccak256 of the published epoch file (see epoch_files)
  ADD COLUMN IF NOT EXISTS commitment       TEXT,
  -- the vault's loyalty mode when posted: 0 one snapshot, 1 loyalty weighted
  ADD COLUMN IF NOT EXISTS weighting        SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS min_leaf_amount  NUMERIC(20,0),
  -- asset 1: the fired milestone this epoch pays
  ADD COLUMN IF NOT EXISTS milestone_idx    SMALLINT;
ALTER TABLE reward_claims
  ADD COLUMN IF NOT EXISTS asset          SMALLINT NOT NULL DEFAULT 0 CHECK (asset IN (0, 1)),
  -- F2: how the leaf was weighted (NULL for rows written before version 2)
  ADD COLUMN IF NOT EXISTS weight         NUMERIC(40,0),
  ADD COLUMN IF NOT EXISTS avg_balance    NUMERIC(20,0),
  ADD COLUMN IF NOT EXISTS floor_balance  NUMERIC(20,0);
-- fee epoch 3 and dev epoch 3 of one coin are different epochs
ALTER TABLE reward_claims DROP CONSTRAINT IF EXISTS reward_claims_mint_epoch_id_fkey;
ALTER TABLE reward_claims DROP CONSTRAINT IF EXISTS reward_claims_pkey;
ALTER TABLE reward_epochs DROP CONSTRAINT IF EXISTS reward_epochs_pkey;
ALTER TABLE reward_epochs ADD PRIMARY KEY (mint, asset, epoch_id);
ALTER TABLE reward_claims ADD PRIMARY KEY (mint, asset, epoch_id, leaf_index);
ALTER TABLE reward_claims ADD CONSTRAINT reward_claims_epoch_fkey FOREIGN KEY (mint, asset, epoch_id) REFERENCES reward_epochs (mint, asset, epoch_id) ON DELETE CASCADE;
DROP INDEX IF EXISTS reward_claims_unclaimed_idx;
CREATE INDEX IF NOT EXISTS reward_claims_unclaimed_idx ON reward_claims (mint, asset, epoch_id) WHERE NOT claimed;

-- more event kinds
ALTER TABLE vault_events DROP CONSTRAINT IF EXISTS vault_events_kind_check;
ALTER TABLE vault_events ADD CONSTRAINT vault_events_kind_check CHECK (kind IN (
  'collect', 'buyback_burn', 'pay_creator', 'pay_platform', 'reward_claim',
  'dev_claim', 'graduated', 'milestone', 'reserve_release', 'detached', 'other'));

-- ---- F2: loyalty snapshots ------------------------------------------------------
-- One row per sampling period committed on chain. The seed is derived by the
-- keeper from its master secret (never stored); it is public once revealed.
CREATE TABLE IF NOT EXISTS sample_periods (
  mint              TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  idx               BIGINT NOT NULL,
  commitment        TEXT NOT NULL CHECK (commitment ~ '^[0-9a-f]{64}$'),
  start_slot        BIGINT NOT NULL,
  period_slots      BIGINT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'revealed', 'abandoned')),
  -- hex, set when revealed
  seed              TEXT,
  -- the fee epoch that used this period's samples as its window (NULL = not used yet)
  fee_epoch_id      BIGINT,
  commit_signature  TEXT,
  close_signature   TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, idx)
);
CREATE INDEX IF NOT EXISTS sample_periods_status_idx ON sample_periods (mint, status);

-- One balance snapshot. id is 'p<period>-<i>' for a scheduled sample and
-- 'cut-<asset>-<epoch id>' for the single snapshot of a one-snapshot epoch.
-- body is the published sample file: 40-byte records (wallet, balance u64 LE)
-- sorted by wallet, eligible wallets only.
CREATE TABLE IF NOT EXISTS samples (
  mint         TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  id           TEXT NOT NULL,
  period_idx   BIGINT,
  i            SMALLINT,
  target_slot  BIGINT NOT NULL,
  actual_slot  BIGINT NOT NULL,
  taken_at     TIMESTAMPTZ NOT NULL,
  late         BOOLEAN NOT NULL DEFAULT FALSE,
  wallets      INTEGER NOT NULL,
  root         TEXT NOT NULL CHECK (root ~ '^[0-9a-f]{64}$'),
  body         BYTEA NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, id)
);
CREATE INDEX IF NOT EXISTS samples_slot_idx ON samples (mint, actual_slot);
CREATE INDEX IF NOT EXISTS samples_period_idx ON samples (mint, period_idx, i);

-- The published inputs of every epoch: canonical JSON whose keccak256 is the
-- epoch's on-chain commitment. Stored as text so the bytes never change.
CREATE TABLE IF NOT EXISTS epoch_files (
  mint        TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  asset       SMALLINT NOT NULL CHECK (asset IN (0, 1)),
  epoch_id    BIGINT NOT NULL,
  commitment  TEXT NOT NULL CHECK (commitment ~ '^[0-9a-f]{64}$'),
  body        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, asset, epoch_id)
);
