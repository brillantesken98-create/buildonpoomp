# @bop/keeper

Long-running worker for every coin launched through `bop_vault`. It needs one funded key and Postgres.

## What it does

Seven tasks run one after another, each on its own interval. Each re-reads the chain before it acts.

| Task | What it sends |
|---|---|
| `discover` | `activate` for vaults not yet bound to their coin; pump.fun's `migrate_v2` for a completed curve; refreshes the `coins` table |
| `index` | nothing; stores every `bop_vault` event of each vault in `vault_events` and marks claims |
| `collect` | `collect` and, after graduation, `collect_amm` and `unwrap_quote`, when a simulation says at least `MIN_COLLECT_LAMPORTS` would be booked |
| `buyback` | one `buyback_and_burn` (or `_amm`) chunk per coin: a random spend in the 90% to 100% band the program accepts, `min_tokens_out` from reserves read just before, then the vault's interval plus a random pause |
| `payout` | `pay_creator` and `pay_platform` above `MIN_PAYOUT_LAMPORTS`, to the addresses stored on-chain |
| `rewards` | snapshots holders, posts one epoch per coin, expires epochs past their window, reconciles the database with the chain |
| `claims` | `claim_reward` for open leaves, so holders are paid without asking |

## What the keeper key can and cannot do

Every instruction above except `post_rewards_epoch` can be sent by anyone. The key receives no fee income: buckets pay the creator wallet, the treasury and holders directly. It pays network fees and rent, and for a buyback it lends the inbox 0.01 SOL that comes back in the same instruction.

`post_rewards_epoch` needs the platform's rewards authority (`REWARDS_KEYPAIR`, by default the keeper key). That key is trusted for the content of a merkle root. The program limits the damage: 24 h challenge delay, guardian veto, at most 50% of the bucket per epoch.

## Holder rewards

- Holders are the owners of the coin's Token-2022 accounts, minus the bonding curve, the pool, the vault, the inbox, the dev lock, burn addresses, `EXCLUDED_HOLDERS`, and every owner that is itself a program-owned or executable account.
- The bucket is shared pro rata by balance at the snapshot.
- A holder owed less than the rent-exempt minimum (890,880 lamports) gets no leaf yet. The amount is kept in `reward_accruals` and paid once it crosses the minimum. A holder who no longer holds forfeits an unpaid accrual, which is shared out again.
- When the payable total is above half the bucket, everyone is paid the same fraction and keeps the rest accrued.
- The epoch is written to the database as `pending` before the transaction is sent and confirmed from the chain afterwards. A pending epoch that never landed is abandoned after 3 minutes.

## Run

```sh
(cd ../../packages/sdk && npm ci && npm run build)
(cd ../../packages/db && npm ci && DATABASE_URL=... npm run migrate)
npm ci && npm run build
npm start                    # node dist/main.js
```

Configuration is in `.env.example`. `DRY_RUN=true` simulates every transaction, sends nothing and writes nothing; it also runs without `DATABASE_URL`.

`GET /healthz` returns 200 with task status while the loop is alive, 503 when it has stalled or is stopping. `SIGTERM` and `SIGINT` let the task in flight finish (30 s at most) before the process exits.

## Test

```sh
npm run typecheck && npm test            # pure logic, 13 tests
bash ../../scripts/test-keeper.sh        # end to end: local validator + pump.fun programs + Postgres, 9 tests
bash ../../scripts/with-test-db.sh bash ../../scripts/smoke-keeper.sh   # the built process
```
