Later schema changes go here as `NNNN_short_name.sql` (four digits, lower case,
starting at `0001`). `schema.sql` is version `0000_schema`. Never edit a file
that has been applied anywhere: the runner compares checksums and refuses.

| File | What it adds |
|---|---|
| `0001_coin_metadata.sql`, `0002_metadata_limits.sql` | metadata hosted by the web app |
| `0003_vault_v2.sql` | version 2 of the vault: quote token and both fee splits on `coins`, `team_members`, `milestones`, fee and dev-token epochs told apart by `asset` (the primary keys of `reward_epochs` and `reward_claims` gain it), `sample_periods`, `samples`, `epoch_files`, more `vault_events.kind` values. Columns named `*_lamports` now hold the coin's quote units. |
| `0004_trades.sql` | `trades` (one row per pump.fun trade event of a platform coin), `trade_cursors`, and the `candles_1m` view |
| `0005_growth_v3.sql` | version 3 of the vault (growth build), one file for every feature. P0: `coins.pending_creator_fee`, `trades.fee_block0` and `trades.fee_buyback`, `upstream_programs`. Public cranks and the fine print: `vault_events.fee_payer`, `keeper_heartbeat`, `platform_state`, `platform_key_changes`, `reward_epochs.reset_signature`. Rules on `coins`: stall (`rewards_stall_secs`, `rewards_due_since`, `stall_anchor`), early window (`created_slot`, `created_slot_source`, `sniper_window_slots`, `early_collected_at`), fee hold (`trial_secs`, `trial_state`, `trial_end`, `trial_escrow_lamports`), `dev_vest_start`, `held_expired`. Tables `early_buyers`, `early_files`, `holder_stats`, `held_shares`. Five more `vault_events.kind` values: `stalled_release`, `dev_stall_burn`, `dev_release`, `trial`, `held_share`. |

Notes on `0005_growth_v3.sql`:

- Everything is additive with a default or nullable, so rows written before it stay valid and a version 2 coin reads as every new rule off.
- `early_buyers` has no `in_list` column: there is no posted list. A row is inside a coin's own rule when `slot_offset < coins.sniper_window_slots`.
- Not created, on purpose: `partners` or any partner column, any table of clicks, visits or referrers, `carry_events`, `carry_cursors`, `early_list_*` columns. Claim keys and claim links are never stored; `held_shares.address` is the HeldShare account, not a key.
- `trades` already had the four columns the counted buys query needs (`trader`, `side`, `token_amount`, `slot`), so none was added. `trader` is NULL only on `boost` rows.
- `schema.sql` gained a header comment that lists the migrations. Its statements did not change, but its checksum did: a database that applied `0000_schema` before this change is refused by the runner. None is known to exist (the Render blueprint was never applied; the dev stack and the tests make a new database each run). If one turns up, set its `schema_migrations.checksum` for `0000_schema` to the new value by hand.

Queries the website needs:

```sql
-- recent trades of a coin
SELECT * FROM trades WHERE mint = $1 ORDER BY slot DESC, event_index DESC LIMIT 50;
-- one-minute candles since a time (coarser: group this view again)
SELECT * FROM candles_1m WHERE mint = $1 AND bucket_start >= $2 ORDER BY bucket_start;
-- what a wallet can claim (asset 0: the coin's quote token; asset 1: dev tokens of the coin)
SELECT c.*, e.claim_start, e.expires_at, e.epoch_address FROM reward_claims c JOIN reward_epochs e USING (mint, asset, epoch_id)
 WHERE c.holder = $1 AND NOT c.claimed AND e.status = 'posted';
-- counted buys on a coin with the early rule: what each wallet bought and sold after the window
-- ($2 = the window's last slot = coins.created_slot + coins.sniper_window_slots - 1)
SELECT trader,
       sum(token_amount) FILTER (WHERE side = 'buy')  AS bought,
       sum(token_amount) FILTER (WHERE side = 'sell') AS sold
  FROM trades WHERE mint = $1 AND slot > $2 AND side IN ('buy', 'sell') AND trader IS NOT NULL GROUP BY trader;
-- team slots held for a claim link, joined onto the team by idx
SELECT t.idx, t.bps, h.status, h.deadline, h.wallet FROM team_members t LEFT JOIN held_shares h USING (mint, idx) WHERE t.mint = $1 ORDER BY t.idx;
```

