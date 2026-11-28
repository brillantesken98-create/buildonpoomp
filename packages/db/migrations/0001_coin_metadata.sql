-- Coin metadata hosted by the platform: the JSON pump.fun reads through a coin's
-- metadata URI (name, symbol, description, image) and the image itself.
-- Written once by the web app's upload route, never updated: the public URLs
-- /m/<id>.json and /m/<id>.<ext> are immutable. `id` is derived from the
-- contents, so the same upload twice is one row.
CREATE TABLE IF NOT EXISTS coin_metadata (
  id            TEXT PRIMARY KEY CHECK (id ~ '^[0-9a-f]{32}$'),
  -- wallet that signed the upload (base58)
  wallet        TEXT NOT NULL,
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 32),
  symbol        TEXT NOT NULL CHECK (char_length(symbol) BETWEEN 1 AND 13),
  description   TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  -- the image as re-encoded by the server (never the bytes the client sent)
  image         BYTEA NOT NULL,
  image_type    TEXT NOT NULL CHECK (image_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
  image_bytes   INTEGER NOT NULL CHECK (image_bytes > 0 AND image_bytes <= 4194304),
  -- the exact JSON document served at /m/<id>.json
  json          TEXT NOT NULL,
  -- salted hash of the uploader's network address, for rate limits only
  ip_hash       TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coin_metadata_wallet_idx ON coin_metadata (wallet, created_at DESC);
CREATE INDEX IF NOT EXISTS coin_metadata_ip_idx ON coin_metadata (ip_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS coin_metadata_created_idx ON coin_metadata (created_at DESC);

-- One row per upload attempt that passed the signature check, kept or not, so
-- the rate limits also count uploads that were deduplicated or failed later.
CREATE TABLE IF NOT EXISTS metadata_upload_attempts (
  id          BIGSERIAL PRIMARY KEY,
  wallet      TEXT NOT NULL,
  ip_hash     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS metadata_upload_attempts_wallet_idx ON metadata_upload_attempts (wallet, created_at DESC);
CREATE INDEX IF NOT EXISTS metadata_upload_attempts_ip_idx ON metadata_upload_attempts (ip_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS metadata_upload_attempts_created_idx ON metadata_upload_attempts (created_at DESC);
