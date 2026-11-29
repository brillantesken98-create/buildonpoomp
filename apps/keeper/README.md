# @bop/keeper

Long-running worker for every coin launched through `bop_vault` (version 2). It needs one funded key and Postgres.

Every amount it handles is in the coin's **quote units**: lamports for a SOL coin, the quote token's smallest units for a USDC or custom-pair coin.

## What it does

Ten tasks run one after another, each on its own interval. Each re-reads the chain before it acts.

| Task | What it sends |
|---|---|
| `discover` | `activate` for SOL and USDC vaults not yet bound (custom pairs and vaults with dev-token milestones can only be bound by their launcher). On a completed curve: the latching `collect` at once (fees earned on the curve are booked under the bonding split), `note_completion` and later `latch_graduation` if that collect fails, then pump.fun's `migrate_v2`. `check_binding` when pump.fun no longer pays the coin's creator fees to the vault (logged as an ALERT). `release_reserve` once a burn reserve is past its deadline or the vault is detached. Refreshes the `coins`, `team_members` and `milestones` tables. |
| `index` | nothing; stores every `bop_vault` event of each vault in `vault_events` (except `MarketObserved`) and applies what they mean for epochs, claims, team totals and milestones |
| `trades` | nothing; indexes every trade of every coin on its bonding curve and on its PumpSwap pool into `trades`, decoded from pump.fun's own events. A coin with no cursor is read from its first transaction; a trade is stored once whatever happens. |
| `collect` | `collect` and, after graduation, `collect_amm` (and `unwrap_quote` on a SOL coin), when a simulation says at least the coin's threshold would be booked |
| `buyback` | one `buyback_and_burn` (or `_amm`) chunk per coin: a random spend in the 90% to 100% band the program accepts, `min_tokens_out` from reserves read just before, then the vault's interval plus a random pause. Buys with the coin's own quote token. |
| `payout` | `pay_team_member` for every member owed at least the threshold, and `pay_platform`, to the addresses stored on-chain |
| `sampling` | F2: `commit_samples`, balance samples at slots only the period's secret seed determines, `roll_samples` (reveal and commit the next) when the period ends, `abandon_samples` for a period it cannot reveal |
| `milestones` | F4, F5: `observe_market` when the next milestone's threshold is reached (to arm a window) and at random moments while a window is open (at once when the price is below the threshold), `fire_milestone` when the window is confirmed |
| `rewards` | one fee epoch per coin (`post_rewards_epoch`) and one dev-token epoch per fired dev milestone (`post_dev_epoch`), each with its published inputs; expires epochs past their window; reconciles the database with the chain |
| `claims` | `claim_reward`, `claim_reward_token` and `claim_dev_tokens` for open leaves, so holders are paid without asking |

## What the keeper key can and cannot do

Every instruction above except the epoch posts and the sampling instructions can be sent by anyone. The key receives no fee income: buckets pay the team wallets, the treasury and holders directly. It pays network fees and rent, and for a buyback it lends the inbox 0.01 SOL that comes back in the same instruction.

**The keeper never pays account-creation rent for a third party.** On a USDC or custom-pair coin a team member, the treasury and a holder each need their own token account for the quote token; a holder of a dev-token release needs a coin account. The keeper sends a payout or a claim only when that account exists (`create_if_missing = false`). Until then the amount stays owed (team), stays in the bucket (platform) or stays claimable by the holder, who can claim from the website and pay the rent. `team_members.has_quote_account` says which members can be paid.

The one-time pump.fun rents of a coin (creator-vault accounts, volume accumulators: about 0.004 SOL for a SOL coin, about 0.01 SOL for a USDC coin) are paid by whoever cranks first, normally the keeper. On a custom pair the program refunds them from the launcher's 0.012 SOL prepayment.

`post_rewards_epoch`, `post_dev_epoch`, `commit_samples`, `roll_samples` need the platform's rewards authority (`REWARDS_KEYPAIR`, by default the keeper key). That key is trusted for the content of a merkle root and for keeping the sampling seed secret until its period ends. The program limits the damage: 24 h challenge delay, guardian veto, at most 50% of the holder bucket per fee epoch, at most one milestone's tranche per dev-token epoch.

## Holder rewards

- Eligible holders are the owners of the coin's Token-2022 accounts, minus the bonding curve, the pool, the vault, **every inbox of this program**, the dev lock, burn addresses, `EXCLUDED_HOLDERS`, every owner that is itself a program-owned or executable account, and (F2) every wallet under the vault's `min_eligible_balance`.
- **One-snapshot vaults** (`loyalty_mode` 0): the bucket is shared pro rata by balance at one snapshot taken when the epoch is cut, as in version 1.
- **Loyalty-weighted vaults** (`loyalty_mode` 1): each sampling period is committed on chain as a hash of a secret seed, sampled 8 times at slots derived from that seed (one per eighth of the period), and revealed when it ends. A fee epoch's window is every sample of the revealed periods no earlier epoch used (at least `MIN_WINDOW_SAMPLES`). Weight = average balance over the window x 10000 + the smallest balance held through the lookback x the vault's boost. A wallet that buys before one sample is in one eighth of a period's samples and gets no boost.
- The seed of a period is `HMAC-SHA256(master secret, "bop-sample-seed" || vault || index)`. Nothing but the master secret (`SAMPLE_MASTER_SECRET`, or derived from the rewards key) is needed to reveal any period, so a restored database loses no period. A missed sample stays missed: the keeper never backfills a slot it did not see.
- A holder owed less than the minimum leaf gets no leaf yet (SOL: the rent-exempt minimum, 890,880 lamports; token quote: a tenth of the collect threshold). The amount is kept in `reward_accruals` and paid once it crosses the minimum. A holder with no weight forfeits an unpaid accrual, which is shared out again.
- When the payable total is above half the bucket, everyone is paid the same fraction and keeps the rest accrued.
- **Dev-token epochs** (F5): when a milestone with a dev share has fired, its tranche is handed out by the same weights, computed only from samples taken **before the milestone's window opened** (one-snapshot vaults: the last sample before it). Shares under 1/10000 of the tranche are dropped and their weight redistributed; the whole tranche is in the tree. Unclaimed tokens are burned when the epoch expires. A fired milestone with no sample from before its window is not posted: the keeper logs an ALERT and the tokens stay locked.
- An epoch is written to the database as `pending` before the transaction is sent and confirmed from the chain afterwards. A pending epoch that never landed is abandoned after 3 minutes.

### Published inputs: anyone can recompute an epoch

For every epoch the keeper stores, and serves from its HTTP port:

| Path | Content |
|---|---|
| `GET /epoch-files/<mint>/<asset>/<epoch id>.json` | the epoch file (`asset` 0 fee epoch, 1 dev-token epoch): canonical JSON with the vault's rule, the bucket or tranche, the sampling periods with their revealed seeds and commitments, the exclusion list, every sample used (slot, target slot, root, path), which samples form the window and the lookback, each wallet's `avg`, `floor` and `weight`, the accruals before the cut, the ordered leaves and the merkle root |
| `GET /samples/<mint>/<sample id>.bin` | one balance sample: 40-byte records (wallet, balance u64 LE) sorted by wallet |

`keccak256` of the epoch file is the `commitment` stored in the epoch account on chain. `verifyEpochFile` in `@bop/sdk` recomputes sample roots, seeds, sample slots, weights, shares, leaves and the root from these files. What it cannot check is that a sample's balances are what the chain held at that slot: that needs an archive node.

## Milestones

- While the reading (price x 1,000,000,000 coins, read off chain) is below the next threshold the keeper sends nothing.
- At or above it, the first `observe_market` arms the confirmation window. While the window is open the keeper sends a reading after a random delay of `OBSERVE_MIN_DELAY_SECS` to `OBSERVE_MAX_DELAY_SECS` (40 to 80 s), and at once when its own reading is below the threshold. `observe_market` is always alone in its transaction.
- A window that is disarmed (too many intervals below the threshold, too few watched, or not confirmed in time) is logged; the keeper arms it again when the conditions hold.
- A dev-token milestone is armed only after graduation, on the pool, once a sampling period has been revealed.
- When the program marks the window confirmed the keeper sends `fire_milestone`.

Not built: priority-fee escalation when a reading does not land, the "no reading landed for a whole interval" alert, and the flag that holds a dev-token epoch back for a person to look. The program's own limits (one milestone per window, 25% per milestone, 24 h delay, guardian veto) are the protection.

## Run

```sh
(cd ../../packages/sdk && npm ci && npm run build)
(cd ../../packages/db && npm ci && DATABASE_URL=... npm run migrate)
npm ci && npm run build
npm start                    # node dist/main.js
```

Configuration is in `.env.example`. `DRY_RUN=true` simulates every transaction, sends nothing and writes nothing; it also runs without `DATABASE_URL`.

`GET /healthz` returns 200 with task status while the loop is alive, 503 when it has stalled or is stopping. `SIGTERM` and `SIGINT` let the task in flight finish (30 s at most) before the process exits. Run exactly one instance: two keepers would each send the same cranks (harmless but wasteful) and could each commit a sampling period.

Settings that must match the deployed program build: `REWARDS_CLAIM_DELAY_SECS` (86400), `LATCH_FALLBACK_SECS` (3600), `REARM_COOLDOWN_SECS` (900). `SAMPLE_PERIOD_SLOTS` must be between the program's 9000 and 432000.

The platform operator creates the treasury's token account once per quote token in use (USDC, each custom quote); until it exists the keeper logs a warning and leaves the platform bucket in the vault.

## Test

```sh
npm run typecheck && npm test            # pure logic and the HTTP endpoints, 15 tests
bash ../../scripts/test-keeper.sh        # end to end: local validator + pump.fun programs + Postgres, 13 tests, about 7 minutes
bash ../../scripts/with-test-db.sh bash ../../scripts/smoke-keeper.sh   # the built process
```

The end-to-end run launches a SOL coin and a USDC coin with every feature, a coin priced in a quote-control token and a coin priced in another pump.fun coin, trades them through the SDK's trading builders, and takes them through fee collection, buyback and burn, team payouts, loyalty epochs with claims, burn milestones, graduation with the split switching, and dev-lock milestones paying holders. A plain SOL coin then covers what version 1's run covered: the one-transaction launch, one-snapshot rewards, recovery after a crash between sending an epoch and recording it, an abandoned epoch and an expired one. It uses the TEST build of the program (seconds instead of hours) and never leaves this machine.
