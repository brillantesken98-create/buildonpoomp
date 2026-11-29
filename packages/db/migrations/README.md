Later schema changes go here as `NNNN_short_name.sql` (four digits, lower case,
starting at `0001`). `schema.sql` is version `0000_schema`. Never edit a file
that has been applied anywhere: the runner compares checksums and refuses.

| File | What it adds |
|---|---|
| `0001_coin_metadata.sql`, `0002_metadata_limits.sql` | metadata hosted by the web app |
| `0003_vault_v2.sql` | version 2 of the vault: quote token and both fee splits on `coins`, `team_members`, `milestones`, fee and dev-token epochs told apart by `asset` (the primary keys of `reward_epochs` and `reward_claims` gain it), `sample_periods`, `samples`, `epoch_files`, more `vault_events.kind` values. Columns named `*_lamports` now hold the coin's quote units. |
| `0004_trades.sql` | `trades` (one row per pump.fun trade event of a platform coin), `trade_cursors`, and the `candles_1m` view |

Queries the website needs:

```sql
-- recent trades of a coin
SELECT * FROM trades WHERE mint = $1 ORDER BY slot DESC, event_index DESC LIMIT 50;
-- one-minute candles since a time (coarser: group this view again)
SELECT * FROM candles_1m WHERE mint = $1 AND bucket_start >= $2 ORDER BY bucket_start;
-- what a wallet can claim (asset 0: the coin's quote token; asset 1: dev tokens of the coin)
SELECT c.*, e.claim_start, e.expires_at, e.epoch_address FROM reward_claims c JOIN reward_epochs e USING (mint, asset, epoch_id)
 WHERE c.holder = $1 AND NOT c.claimed AND e.status = 'posted';
```

