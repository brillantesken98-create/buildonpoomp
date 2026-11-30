# bop_vault version 3: what was built

Status: built and tested on the local test bed only (a local `solana-test-validator` loaded with the snapshot of pump.fun's **mainnet** programs taken 2026-11-28, with pump.fun's admin keys replaced by a local test key, and the short-timelocks TEST build of `bop_vault`). Nothing was sent to devnet or mainnet. Nothing is deployed anywhere. Section 9 lists what was measured, section 10 what was not.

This file describes version 3 as it is in the code. `docs/V2_SPEC.md` still describes everything version 3 did not touch. Where the two differ, this file is the newer one. Not affiliated with pump.fun.

Version 3 never adds: a lottery or random draw, a pooled presale, a fixed-price first buy, paid promotion or points, partner or referral payouts, a platform token. We cannot change pump.fun's curve or its fees, and nothing here tries to.

## 1. What version 3 is

| Id | Feature | Built | In one line |
|---|---|---|---|
| P0 | Keeping up with pump.fun's current programs | yes | Three handler corrections on chain, vendored pump.fun IDLs with a drift check, per-cluster capability flags, plain-word trade errors. |
| F1 | A keeper anyone can run | partly | The SDK's crank planner, the `bop-crank` tool, a "Poke the vault" section on the site (flag, off by default), a "sent by" record, and a stall rule a creator can switch on (off by default). Posting reward rounds and taking samples stay with the rewards key. |
| F2 | The fine print per coin | yes | A panel of facts read from the chain, each sentence tied to the vault's state. No program change. |
| F3 | Early buys earn no holder rewards; holders figures | partly | The program stores a window length in slots and nothing else. The keeper applies the rule from the coin's trades and publishes its working. Holders figures for every coin. |
| F5 | Hold my fee share first | partly | The creator's fee share is held in the vault for a chosen time. One destination if it is not collected: buy and burn. SOL and USDC coins without dev-token milestones only. |
| F6 | Vesting from graduation | partly | The dev lock's clock can start at graduation instead of at the dev buy. No graduation deadline. |
| F7 | Team shares held for a claim link | partly | A team share waits in the vault for a one-off key, with a deadline. Past the deadline it goes to buy and burn. No names are stored or shown. |
| F9 | Launch links | part A | A link that prefills the launch form. Site only. |

Not built, on purpose: F4 fees into locked liquidity, F8 buy-on-dips buyback, F9 part B partner keys (a share of the platform fee for whoever brings a launch counts as paid promotion until the owner rules otherwise in writing), F10 holder veto. Twenty bytes of the vault stay reserved for F4 and F8.

One measured result contradicts the reason F4 was put off. The plan assumed PumpSwap refuses a `deposit` into our coins' pools (error 6064). Probe P1 (`tests/pump-probes.test.ts`) found that on the local mainnet snapshot PumpSwap **accepts** it, for the SOL coin and the USDC coin, and the matching `withdraw` returns both pools to within one base unit. F4 is still not built. Whether to build it is the owner's decision; the probe prints the measurement and its old assertion is marked `todo`.

## 2. The program

Same program id, same crate. The IDL (`packages/sdk/idl/bop_vault.json`) has 51 instructions, 5 account types, 124 errors and 45 events. Platform, Vault, Milestones and RewardEpoch keep their size and every existing offset. No account list of an existing instruction changed.

### 2.1 Vault fields carved from the old reserve

All zero on a vault made by version 2 code, and zero means off.

| Field | Type | Feature | Meaning |
|---|---|---|---|
| `rewards_stall_secs` | u32 | F1 | 0 = no stall rule. Else 14 to 365 days. |
| `rewards_due_since` | i64 | F1 | When the holder bucket became due. 0 = not due. |
| `sniper_window_slots` | u8 | F3 | 0 = no rule. Else 1 to 150. Fixed at launch. Nothing on chain reads it. |
| `dev_vest_start` | u8 | F6 | 0 = clock starts at the dev buy, 1 = at the graduation latch. Fixed at launch. |
| `trial_secs` | u32 | F5 | 0 = off. Else 3 to 90 days. Fixed at launch. |
| `trial_state` | u8 | F5 | 0 off or not started, 1 running, 2 collected, 3 walked away, 4 lapsed. |
| `trial_end_ts` | i64 | F5 | Set when the vault is bound. |
| `trial_escrow_amount` | u64 | F5 | The held share, in quote units. Counted in what the vault accounts for. |
| `held_expired` | u8 | F7 | Bit i: slot i's claim link expired, its share books to buy and burn. |
| `stall_anchor_ts` | i64 | F1 | Last time the stall period changed or a dev round was cancelled. |
| `_reserved` | 20 bytes | | Held back: F4 18, F8 1, 1 spare. |

### 2.2 New account

`HeldShare`, a PDA at `["held", mint, [slot]]`, 260 bytes: the vault, the mint, who paid its rent, the one-off claim key, the wallet (empty until claimed), the slot, a status (0 open, 2 claimed, 3 expired) and a deadline. The program decides whether an account is one of ours by owner and discriminator (`util::is_ours`), never by lamports or by empty data.

### 2.3 Changed instructions

| Instruction | Change |
|---|---|
| `collect`, `collect_amm` | Draining no longer depends on the vault being attached. A detached vault skips only pump.fun's two sweeps and still brings in what is already waiting. |
| `collect_amm` | Checks the creator vault's token account address, and calls PumpSwap's fee transfer only when that account exists. Before this, a fresh pool made `collect_amm` fail. |
| `dev_buy` | Refuses a dev buy that would complete the bonding curve. |
| `latch_graduation` | The fallback latch is open only once no creator fee is parked on the curve. |
| `init_vault` | Three new arguments (`sniper_window_slots`, `dev_vest_start`, `trial_secs`) and the stall rule inside the rules. Team wallet rules below. |
| `update_rules` | Team wallet rules below. A change of the stall period restarts both stall clocks. The hold, the window and the vesting mode are out of its reach. |
| binding (every route) | A vault with a hold starts it here: state 1 and an end time. |
| booking (inside `collect`, `collect_amm`, `sync`, `unwrap_quote`, `latch_graduation`) | A hold past its collect window settles itself first. Then the creator share goes: to buy and burn if the hold was forfeited; into the held bucket while the hold runs; else to each team member, and a member whose claim link expired books to buy and burn. |
| `release_dev_tokens` | In graduation mode nothing vests before the latch. |
| `post_rewards_epoch` | A round of at least a tenth of the bucket restarts the stall clock. A smaller round leaves it alone, so dust rounds cannot hold off the release. |
| `cancel_dev_epoch` | Moves the stall anchor, so a returned tranche cannot be burned at once. |
| `pay_team_member` | Refuses only a slot whose claim link is still open. |
| `pay_platform` | Unchanged from version 2. |

Team wallet rules (one function, used at launch and on every rules change): a team wallet may not be the vault's milestones account, its dev lock, or another slot's HeldShare address. A wallet equal to its own slot's HeldShare address is a held slot: at launch that account must exist, be open, and not be past its deadline. A held slot cannot be swapped, added later, or dropped by shrinking the team.

### 2.4 New instructions

| Instruction | Who can send it | What it does |
|---|---|---|
| `release_stalled_rewards` | anyone | Rule on, bucket at or above the floor, and nothing posted for the whole period: the holder bucket goes to buy and burn. |
| `burn_stalled_dev_tokens` | anyone | Rule on, a reached milestone's holder coins not handed out for the whole period: that tranche is burned. |
| `commit_trial` | the vault's authority | After the hold ends and inside the collect window: the held share is credited to the team. Does not lock the rules. |
| `walk_away` | the vault's authority | Gives the held share up: buy and burn, state 3, rules locked. |
| `settle_trial` | anyone | Past the collect window: the same forfeit, state 4, rules locked. |
| `register_held_share` | the launcher and the mint key | Before the vault exists: creates the HeldShare for a slot, with a claim key and a deadline 30 to 730 days out. |
| `claim_held_share` | the claim key | Points the slot at a wallet. Once. |
| `expire_held_share` | anyone | Past the deadline: what the slot is owed goes to buy and burn, and so does everything it earns later. |
| `close_held_share` | the payer | Returns the rent once the slot is claimed or expired, or if the vault was never made. |

No platform key gained anything in version 3. Admin, guardian and rewards authority sign exactly the instructions they signed in version 2.

### 2.5 Constants (the TEST build's values in brackets)

| Feature | Constant |
|---|---|
| F1 | stall floor 0.05 SOL, or seed / 600 on a token quote; period 14 days [20 s] to 365 days; a round under a tenth of the bucket does not restart the clock |
| F3 | window at most 150 slots |
| F5 | hold 3 days [4 s] to 90 days; collect window 14 days [8 s] |
| F6 | cliff plus vesting at least 7 days [10 s] in graduation mode |
| F7 | deadline 30 days [20 s] to 730 days from registration |

Every test in this repository runs the TEST build. Timing under the production values is not covered by any test.

## 3. Version 2 vaults

Nothing is deployed, so there is no version 2 vault to move. The layout still makes one a valid version 3 vault: the new fields come out of bytes `init_vault` always zero-filled, and zero is off for each. No migration instruction, no realloc, no version byte. A version 2 vault can opt into the stall rule while it is unlocked. It can never get a hold, the early rule, graduation vesting or a held share.

## 4. The SDK (`@bop/sdk` 3.0.0)

Browser-safe, never signs, never sends. The caller passes the connection and the program id.

| Module | What it adds |
|---|---|
| `idl/pump/`, `src/generated/pump-layout.ts` | pump.fun's public IDLs, vendored with their source commit and hashes. The public docs repository is the only source; the on-chain IDL accounts are never used. |
| `src/compat.ts` | `checkPumpCompat`: is pump.fun on this cluster what the code expects, and which capabilities are on. A longer account than known is a warning, never a stop. |
| `src/errors.ts` | pump.fun error numbers decoded per program, and one sentence per trade failure. |
| `src/launch.ts` | `earlyRule`, `trial`, `devBuy.vestStart`, `rules.rewardsStallSeconds`, and team rows held for a claim link. A launch with a hold always fits one transaction or is refused, so the hold starts in the launch. |
| `src/held.ts` | Random claim keys, the claim link, its parser. No key is ever derived from a wallet signature. |
| `src/crank.ts` | `planCranks`: what a coin's vault needs done that any wallet may send, in order. Never offers the fallback latch while a plain collect works. |
| `src/disclosure.ts` | `getDisclosure`: the fine print as fact codes, read from the chain. Every instruction a platform key can sign maps to a clause (tested). |
| `src/early.ts` | Window buyers, the window file, `countableBalance`, `computeEarlyWeights`. |
| `src/rewards.ts`, `src/epoch-file.ts` | Round files version 2: the early rule's inputs, a `countable` balance per wallet, and a marker after a stall release. `verifyEpochFile` recomputes both versions. |

## 5. The early rule, exactly

On a coin with the rule, a wallet's weight is taken from `min(balance, max(0, bought after the window - sold after the window))`, from the wallet's own trades. So:

- coins bought in the first N slots never count;
- only coins a wallet bought itself after that count;
- coins that arrive by transfer never count on such a coin;
- sells come off counted coins first.

The program cannot check any of this. The keeper works it out from the indexed trades, waits until that index has caught up with the balances it weighs, and publishes two files anyone can recompute from: the window file (`/early/<mint>.json`) and each round's file (version 2). This is said wherever the rule is named on the site.

## 6. The database

One migration, `packages/db/migrations/0005_growth_v3.sql`: the new `coins` columns, `fee_payer` on vault events, five new event kinds (`stalled_release`, `dev_stall_burn`, `dev_release`, `trial`, `held_share`), and the tables `upstream_programs`, `keeper_heartbeat`, `platform_state`, `platform_key_changes`, `early_buyers`, `early_files`, `holder_stats`, `held_shares`. No table of partners, clicks, visits or referrers. Claim keys and claim links are never stored.

## 7. The keeper

Tasks, in order: `discover, index, trades, early, collect, buyback, payout, sampling, milestones, rewards, claims, holders, stall, upstream`.

New or changed in version 3: `early` reads each coin's window once it is finalized and publishes the window file; `rewards` applies the early rule and waits while the trade index is behind; `holders` measures the holders figures; `stall` sends the two stall instructions when the program's clock says so and logs an ALERT; `upstream` checks pump.fun's programs and config hourly and sets a note, never a pause; `discover` settles a lapsed hold and expires a claim link past its deadline; `index` stores who paid each transaction's fee and empties a coin's stored accruals when a stall release lands. Every task writes a heartbeat.

`bop-crank` (`apps/keeper/src/crank-main.ts`) is the public loop: a wallet file named on the command line, no database, no rewards key, never the Solana CLI config. Its `--help` prints "devnet preview" and "Not affiliated with pump.fun". It can pay out rounds that are already posted, from their published files. It cannot post a round or take a sample.

Known limits, also printed on the site: reward rounds and samples depend on the rewards key; a stolen rewards key that posts large bad rounds can hold off the stall release while the guardian cancels them; the early rule is applied by the keeper, not by the program; the creator keeps every claim link too; the program is upgradeable.

## 8. The site

Every new feature is off until a creator switches it on, and the two build flags (`NEXT_PUBLIC_TRADE_ENABLED`, `NEXT_PUBLIC_CRANK_ENABLED`) are off unless set to exactly `true`.

- Launch form: the hold, the lock clock from graduation and the early rule sit behind one "more rules" row on the extras step; the stall rule is a switch with the loyalty options; a team row can be held for a claim link, whose link is shown once; three presets; a launch link that prefills the form.
- Coin pop-up, nine tabs: coin, trade, rules, vault, dev lock, activity, fine print, claim, about. Holders figures and "Poke the vault" are in the vault tab. Hold and claim-link actions are on the rules tab beside their rule.
- Routes: `/api/disclosure`, `/early/<mint>`, `/epoch-files/<mint>/<asset>/<epoch>`.
- The platform fee is printed as "Fee to confirm" wherever it was not read from the chain. Where a page has read it from the chain (the review after pricing, a launched coin's fine print) it prints the figure it read.
- "Not affiliated with pump.fun" and "devnet preview" stay on screen in the status line under every panel.

## 9. What was run for the last package (2026-11-30, this machine, local validators on private ports)

| Check | Result |
|---|---|
| `scripts/test-keeper.sh`, both files, each on its own fresh ledger | `keeper.e2e.ts` 13 of 13, `v3.e2e.ts` 3 of 3 |
| `v3.e2e.ts` part 1, the early rule through the keeper's real loop | A wallet that bought only in the window and a wallet that was only sent coins got weight 0. A wallet that bought after the window counted for all it held. A wallet that bought in both counted for its later buy only. Two leaves, in the weights' proportion. `verifyEpochFile` recomputed the round; a file with one changed counted balance did not verify. |
| part 2, a hold nobody collects | Income during the hold went to the held bucket. After the collect window, with no new income, the keeper's own `settle_trial` (from `discover`, told the TEST build's window by `TRIAL_COMMIT_WINDOW_SECS=8`) moved it to buy and burn: state 4, rules locked, creator never credited or paid. The forfeit event carries that run's signature. |
| part 3, the operator's keeper stopped | `bop-crank`, as a real process with a wallet that holds no role, collected, bought back and burned, paid the team and the platform, paid both holders of the posted round from a plain mirror of its file, and settled a second lapsed hold with `settle_trial`. The keeper's key signed nothing and its balance did not move. Six transactions, 5,000 lamports each. |
| `scripts/dev-stack.sh` on private ports: `start`, `status`, `trade`, `keeper stop`, `crank --dry-run`, `crank`, `keeper start`, `stop` | All worked. With the keeper stopped, one `crank` round sent a collect, a buyback and a team payout, and the site's activity tab then showed them as "sent by" the cranker's wallet. |
| Site e2e against that stack and a production build | launch 39 of 39, trade 9 of 9, crank 5 of 5, disclosure 3 of 3 |
| Production build in a browser at 360x740 and 1440x900 | See `docs/DEPLOY.md` section 13.3. |

On the dev stack the keeper logged two errors, both caused by the tests themselves: one buyback refused by pump.fun's slippage guard while the trade e2e was trading the same coin (nothing was spent), and one "vault account disappeared" for a vault the launch e2e closes on purpose.

## 10. Not verified

- **Anything on real devnet.** The read-only look at pump.fun's devnet build was not approved and not run, so which instructions and fields devnet has is unknown. Account sizes read earlier differ from mainnet (Global 1088 bytes against 1104), and the pinned USDC mint does not exist there. No claim about the devnet preview working is supported by a test.
- **Timing under the production constants.** Every test uses the TEST build (holds of seconds). The keeper's `settle_trial` path in `discover` reads the collect window from `TRIAL_COMMIT_WINDOW_SECS` (default the production 14 days), and on the test bed it ran with the TEST build's 8 seconds; a hold lapsing through the next booking is covered by the vault suite (`tests/trial.test.ts`), and `bop-crank` settled one too.
- **Real wallet behaviour.** Every wallet in every test is a keypair in memory.
- **Screen reader output.**
- **Reduced motion in a real browser.** No browser on this machine could emulate it without a download. The stylesheets put motion behind `prefers-reduced-motion: no-preference`; that was read, not watched.
- A clean rebuild of the program from source in this last package (the binaries on disk were built by the program packages; this package deployed them and did not rebuild).
- `cargo fmt` and `cargo clippy` on the Rust (not installed).
- The happy path of `burn_stalled_dev_tokens` and the stall release inside the keeper's real loop (unit tests and the vault's own e2e cover them; the stack run did not).
- That the vendored pump.fun IDLs are current beyond the commit recorded in `packages/sdk/idl/pump/SOURCE.json`.
- Compute units are recorded in the tests, not budgeted.
- The legal reading of the hold's wording and of the "what this coin is not" lines. Used as written; review before mainnet.
