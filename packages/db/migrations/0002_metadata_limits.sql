-- Upload limits that hold under load, and smaller reads of stored metadata.
-- (0001 is applied wherever a database exists, so its changes come as a new file.)

-- A small still picture (96 px WebP, first frame) made at upload time, for the
-- board and page titles, so a list of coins never pulls the full pictures.
ALTER TABLE coin_metadata ADD COLUMN IF NOT EXISTS thumb BYTEA;

-- The address hash is a keyed hash that changes every day and is only needed
-- for the one-day limits. It is NULL when the deployment cannot know the
-- caller's address, and it is cleared from rows older than two days.
ALTER TABLE coin_metadata ALTER COLUMN ip_hash DROP NOT NULL;
ALTER TABLE metadata_upload_attempts ALTER COLUMN ip_hash DROP NOT NULL;

-- One signed upload message counts once: a replay finds its row here and gets
-- the stored result back instead of a new attempt against the wallet.
ALTER TABLE metadata_upload_attempts ADD COLUMN IF NOT EXISTS message_hash TEXT;
ALTER TABLE metadata_upload_attempts ADD COLUMN IF NOT EXISTS metadata_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS metadata_upload_attempts_message_idx ON metadata_upload_attempts (message_hash) WHERE message_hash IS NOT NULL;

-- "Is this upload used by a coin?" is asked by the cleanup and by the totals.
CREATE INDEX IF NOT EXISTS coins_uri_idx ON coins (uri);
