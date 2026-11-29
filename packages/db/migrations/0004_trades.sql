-- F8: trades of platform coins on the bonding curve and on PumpSwap, decoded
-- by the keeper from pump.fun's own events. One row per event; re-indexing a
-- transaction changes nothing (primary key).
CREATE TABLE IF NOT EXISTS trades (
  mint              TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  signature         TEXT NOT NULL,
  -- position of the event among pump.fun's events in the transaction
  event_index       INTEGER NOT NULL,
  slot              BIGINT NOT NULL,
  block_time        TIMESTAMPTZ NOT NULL,
  -- 'curve-completion': the part of a curve-completing buy filled at the future pool's price
  venue             TEXT NOT NULL CHECK (venue IN ('curve', 'curve-completion', 'pool')),
  -- 'boost': pump.fun bought and burned with the pool's boost vault (no trader)
  side              TEXT NOT NULL CHECK (side IN ('buy', 'sell', 'boost')),
  trader            TEXT,
  -- coin base units (6 decimals)
  token_amount      NUMERIC(20,0) NOT NULL,
  -- quote units the trader paid or received, fees included (see coins.quote_decimals)
  quote_amount      NUMERIC(20,0) NOT NULL,
  -- quote units per whole coin after the trade
  price             NUMERIC(40,12) NOT NULL,
  -- price x 1,000,000,000 coins, in quote units
  market_cap_after  NUMERIC(30,0) NOT NULL,
  -- copied from the event, never computed from a fee schedule
  fee_protocol      NUMERIC(20,0) NOT NULL DEFAULT 0,
  fee_creator       NUMERIC(20,0) NOT NULL DEFAULT 0,
  fee_lp            NUMERIC(20,0) NOT NULL DEFAULT 0,
  -- the trader is the coin's own vault inbox: a buyback or the locked dev buy
  is_vault          BOOLEAN NOT NULL DEFAULT FALSE,
  inserted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (signature, event_index)
);
-- recent-trades list and the chart: newest first per coin, and by time
CREATE INDEX IF NOT EXISTS trades_mint_slot_idx ON trades (mint, slot DESC, event_index DESC);
CREATE INDEX IF NOT EXISTS trades_mint_time_idx ON trades (mint, block_time DESC);
CREATE INDEX IF NOT EXISTS trades_trader_idx ON trades (trader, block_time DESC) WHERE trader IS NOT NULL;

-- Where the indexer stands, per coin and venue ('curve' = the bonding curve
-- account, 'pool' = the PumpSwap pool account): the newest signature read.
CREATE TABLE IF NOT EXISTS trade_cursors (
  mint            TEXT NOT NULL REFERENCES coins (mint) ON DELETE CASCADE,
  venue           TEXT NOT NULL CHECK (venue IN ('curve', 'pool')),
  last_signature  TEXT,
  last_slot       BIGINT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, venue)
);

-- One-minute candles for the price chart, straight from trades. Coarser
-- candles: aggregate this view (first open, max high, min low, last close).
-- A 'boost' row has no price of its own and is left out.
CREATE OR REPLACE VIEW candles_1m AS
SELECT
  mint,
  date_trunc('minute', block_time) AS bucket_start,
  (array_agg(price ORDER BY slot, event_index))[1] AS open,
  max(price) AS high,
  min(price) AS low,
  (array_agg(price ORDER BY slot DESC, event_index DESC))[1] AS close,
  sum(quote_amount) AS volume_quote,
  sum(token_amount) AS volume_token,
  count(*)::int AS trades
FROM trades
WHERE side <> 'boost'
GROUP BY mint, date_trunc('minute', block_time);
