# bop_vault version 2: design

Status: design revised after two reviews (section 15 lists what changed and what was narrowed or dropped). The vault program (F1 to F7) is implemented in `programs/vault` and tested on the local test bed; section 16 lists what was built, what was measured and where the code differs from the text below. The SDK, the keeper and the database are implemented too and run end to end on the same test bed; section 18 lists what was built, what was left out and where the code differs from sections 6 to 9 and 13. Nothing has been deployed anywhere, so account layouts change freely and there is no migration of on-chain data.

Scope: features F1 to F8 on top of version 1 (`programs/vault`). There is no lottery, random draw or pooled presale in this design. Mayhem-mode coins stay refused. pump.fun holder-reward coins and cashback coins stay refused. Burn milestones (F4) and dev-token milestones (F5) are offered on SOL and USDC coins only, and dev-token releases only after graduation.

Words used here:

- **quote**: what the coin is priced in on pump.fun (SOL, USDC, a listed token or another pump.fun coin). **Quote units** are that token's smallest units (lamports for SOL).
- **seed**: the curve's starting virtual quote reserves (`BondingCurve.initial_virtual_quote_reserves`). It is 30 SOL for a SOL coin and 4,292 USDC for a USDC coin today. The design uses it as the per-coin size unit wherever version 1 used a fixed number of lamports.
- **latch**: a flag that is set once and never cleared.
- **crank**: an instruction anyone may send.
- **attached / detached**: a vault is attached while pump.fun's bonding curve names the vault's inbox as the coin's creator and the coin is not a pump.fun holder rewards coin. pump.fun can change either (4.5).
- **eligible holder**: a wallet that counts for rewards and dev-token releases (7.3). Not every holder is one.

## 1. What the experiments showed

All runs were on a local `solana-test-validator` loaded with the mainnet snapshot of pump.fun's programs taken 2026-11-28 13:19 UTC. No transaction was sent to mainnet or devnet. Scripts are in `scripts/spike/`, raw results in `scripts/spike/results/`.

| # | Script | Result file |
|---|---|---|
| 07 | `07-quote-state.ts` | `07-quote-state.json` |
| 08 | `08-usdc-pair.ts` | `08-usdc-pair.json` |
| 09 | `09-custom-pair.ts` | `09-custom-pair.json` |
| 10 | `10-spike-cost.ts` | `10-spike-cost.json` |

"USDC" on the test bed is the real USDC mint address loaded with a test mint authority (`patch-usdc-mint.ts`), so pump.fun's programs treat it as the listed stable. The same patch was applied to one quote-control mint (`DoGEV7LASBkQbibMc5k5vKnTZoMg423GpJ5QtJEGfm7R`, plain SPL Token, 8 decimals). The buyer signing as the inbox PDA was the test-only proxy from spike 05.

### 1.1 pump.fun state that matters (spike 07)

| Fact | Value in the snapshot |
|---|---|
| `Global.whitelisted_quote_mints` | one mint: USDC |
| USDC seed (`Global.initial_virtual_quote_reserves`) | 4,292 USDC |
| Quote-control mints (`QuoteControl.mints`) | 229 mints, each with its own seed |
| `Global.creator_fee_configurable` | true |
| `Global.max_configurable_creator_fee_bps` | 100 |
| `Global.min_configurable_creator_fee_bps` (raw bytes 1088..1096; pump-sdk 4.3.1 does not decode it) | 30 |
| `Global.max_curve_depth` | 5 |
| PumpSwap `GlobalConfig.creator_fee_configurable` / max | true / 300 |
| Curve fee schedule, SOL and USDC | protocol 95 + creator 30 bps, one tier |
| Curve fee schedule, any other quote | protocol 95 + creator 30 bps, flat |
| Pool fee schedule, SOL | 25 tiers by market cap in lamports; first step at 420 SOL (lp 20, protocol 5, creator 95), down to creator 5 at 98,240 SOL |
| Pool fee schedule, USDC | 25 tiers by market cap in USDC units; first step at 59,000 USDC, down to creator 5 at 20,000,000 USDC |
| Pool fee schedule, any other quote | flat: lp 20, protocol 5, creator 5 |

`get_fees_with_quote_mint` picks the schedule from the quote mint and reads the market cap in that quote's units. Checked by view calls on both sides of 59,000 USDC and 420 SOL.

### 1.2 USDC pair (spike 08)

| Question | Observed |
|---|---|
| Does `create_v2` accept USDC with a PDA creator | Yes. 20 accounts, 157,653 compute units. Seed 4,292 USDC, starting market cap 4,000 USDC, curve completes at 12,161 USDC raised (market cap 58,783 USDC). |
| Is a `creator_fee_bps` argument honoured | No. Sent 77, stored 0. |
| Where creator fees accrue | In USDC, inside the curve's USDC account (`BondingCurve.creator_fee`). The curve's lamports did not change. |
| Collecting to the PDA | `sweep_creator_fee` then `collect_creator_fee_v2` paid 4.118314 USDC into the PDA's USDC associated token account. The cranker paid 0.00204 SOL for pump.fun's creator-vault USDC account the first time. The PDA's lamports did not change, and the PDA did not need to exist. |
| Collecting when the PDA has no USDC account | `collect_creator_fee_v2` fails (`InvalidAccountData`). pump.fun does not create it. Created by anyone, the same call then succeeds. |
| PDA buys on the curve with USDC | Works (`buy_exact_quote_in_v3`, 145,675 units). The PDA paid 1,844,400 lamports for its pump.fun volume accumulator on the first buy. |
| Missing account on that buy | The buy fails with 6010 when the buyback fee recipient's USDC account does not exist. Anyone can create it first. |
| Graduation | `migrate_v2` by a stranger: 403,102 units, 0.0253 SOL paid by the stranger. Pool address = canonical pool with USDC as quote. `coin_creator` = the PDA. |
| Pool reserves after migration | Quote account 10,135.72 USDC, `virtual_quote_reserves` +2,516.20 USDC, effective 12,651.92 USDC. The virtual part mirrors a **boost vault** (PDA `["boost_vault", pool]`) that pump.fun funds from the raised quote at migration and that only PumpSwap's `boost_authority` can spend, on a buy and burn of the coin (1.6). About a fifth of every new pool's effective quote sits there, on SOL pools too. Code must add the virtual part signed. |
| Pool fee right after graduation | Market cap 63,616 USDC, above the 59,000 step: creator 95 bps. A 2,000 USDC buy accrued 18.77 USDC of creator fee. |
| Pool fees to the PDA | PumpSwap `sweep_creator_fee` + `transfer_creator_fees_to_pump_v2` + pump `collect_creator_fee_v2`: 19.244072 USDC arrived, exactly `Pool.creator_fees`. 116,434 units. |
| PDA buys on the pool with USDC | Works (`buy_exact_quote_in_v2`, 82,250 units). 1,844,400 lamports for the PumpSwap volume accumulator on the first buy. Token-2022 burn by the PDA works. |
| Fees left on the curve after migration | Collected normally afterwards (35.56 USDC). |

### 1.3 Custom pairs (spike 09)

Two kinds were run: a quote-control mint, and a pump.fun coin A (itself SOL-paired), once with A still on its curve and once with A graduated.

| Question | Observed (same for both kinds unless said) |
|---|---|
| Allowed `creator_fee_bps` | 30 to 100. 1, 29 and 101 are refused (6078). 0 or omitted stores 30. |
| Rate charged on the curve | The stored rate. With 100: creator 100 bps + protocol 95 bps = 195 bps of what enters the curve. |
| Rate charged on the pool | `Pool.creator_fee_bps` = 100 was copied from the curve. A buy paid 98.76 bps of the gross spend as creator fee (100 bps of net), plus lp 20 and protocol 5. |
| What `get_fees_with_quote_mint` returns | The schedule's creator rate (30 on the curve, 5 on the pool), **not** the coin's own rate. A program that sizes anything from that view must read the coin's rate itself. |
| Where fees accrue | In the quote token, in the curve's quote account, then pump.fun's creator vault, then the PDA's quote account. Same route as USDC, on the curve and on the pool. |
| PDA buys with the quote token | Works on the curve and on the pool. |
| Buyback fee recipient account | Did not exist for these quotes. Must be created before the first trade. |
| Seed, quote-control mint | The value stored in `QuoteControl` for that mint. |
| Seed, pump.fun coin | Computed at creation from the quote coin's live reserves. With A on its curve after 10 SOL of buys the seed was 193.7M A; the coin then needs about 549M A to complete, which is 69% of everything A's curve sells. The test wallet's 265M A was not enough and that coin did not graduate. With A graduated the seed was 34.1M A and the coin graduated. |
| Accounts in `create_v2` | 20 (quote-control), 21 (pump.fun coin on its curve), 24 (pump.fun coin graduated). 138k to 167k units. |
| Graduation | `migrate_v2` works: 359k to 371k units, 0.0253 SOL from the cranker. Pool carries `creator_fee_bps` 100. |

A pump.fun coin's mint is Token-2022 with only the metadata-pointer and token-metadata extensions, no mint authority and no freeze authority (spike 10). Quote-control mints are mixed: of six read from mainnet, five are plain SPL Token mints with a live mint authority and no freeze authority, and one is Token-2022 with a freeze authority and 676 bytes of extensions.

### 1.4 Cost of a one-instant market-cap spike (spike 10, corrected by review run r2)

A wallet buys, the market cap is read, the wallet sells everything. SOL coin.

Direct buy and sell of the coin (spike 10):

| Venue | Depth | Lift | Capital needed | Loss | Loss / depth |
|---|---|---|---|---|---|
| Curve at launch | 30 SOL virtual | 1.25x | 3.59 SOL | 0.089 SOL | 0.30% |
| Curve at launch | 30 SOL virtual | 2x | 12.58 SOL | 0.311 SOL | 1.04% |
| Curve at launch | 30 SOL virtual | 4x | 30.38 SOL | 0.750 SOL | 2.50% |
| Pool after graduation | 98.8 SOL effective | 1.25x | 11.80 SOL | 0.277 SOL | 0.28% |
| Pool after graduation | 98.8 SOL effective | 2x | 41.44 SOL | 0.959 SOL | 0.97% |
| Pool after graduation | 98.8 SOL effective | 4x | 100.18 SOL | 2.228 SOL | 2.25% |

That table is **not** the cheapest way. pump.fun's `multi_hop_swap` charges the creator fee and the LP fee only on the far-end coin of a route. Anyone can create a throwaway coin B paired with a vault coin A (measured cost 0.0139 SOL), route SOL -> A -> B, have the market cap read, and route back. A's price moves exactly as with a direct buy, but A's hop pays only the protocol fee, and A's pool accrues **no creator fee** on either leg. Measured on a graduated SOL coin whose creator is a PDA (`scripts/v2-review-pump.fun/r2-multihop-and-boost.ts`, `results-r2-M-prelift.json`, `results-r2.json`):

| Pool state | Lift | Gross loss / depth | Net of B's creator fee, which the attacker collects | Vault coin's creator fee |
|---|---|---|---|---|
| 89 SOL effective, market cap above the 420 SOL tier | 2.01x | 0.22% (0.195 SOL) | about 0.04% | 0 |
| same | 1.25x | 0.076% | about 0.012% | 0 |
| lowest pool tier (market cap under 420 SOL) | 2x | 0.58% | not measured | 0 |

So one faked reading costs between 0.01% and 0.6% of depth, none of it returns to the vault, and trade fees do not deter anyone. Section 6 is built on that: the trigger relies on time, on readings that cannot be made inside one transaction or bundle, and on honest readings, never on what a spike costs.

### 1.5 Not run

- A Token-2022 quote-control mint with extensions was not run. The design refuses those (5.2).
- A coin two or more pump.fun coins deep was not run. Refused (5.2).
- A frozen quote account, and a quote token with a transfer fee, were not run. The first is listed as a failure mode; the second is refused.
- The byte offsets in section 3.6 for `Pool.creator_fee_bps` and `BondingCurve.creator_fee_bps` come from the IDL field order and match the account sizes seen (287 and 206 bytes). The implementation must assert them against pump-sdk's decoder in a test.
- Whether an attacker can keep honest `observe_market` cranks out of blocks by filling the per-account compute limit on the milestones account (6.5) was not run on a validator. Treated as plausible.
- The economics model `scripts/v2-review-economics/model.mjs` is arithmetic, not a validator run. Its numbers are quoted as model results.

### 1.6 What the review runs showed

All on the local test bed, with pump.fun's admin keys replaced by test keys through `scripts/v2-review-pump.fun/make-fixtures.py`. Scripts `r1-admin-and-gap.ts` and `r2-multihop-and-boost.ts`; results `results-r1.json`, `results-r1-S4.json`, `results-r2.json`, `results-r2-M-prelift.json` in the same folder.

| Run | Observed | Used in |
|---|---|---|
| S1 | pump.fun's `sweep_creator_fee` and `collect_creator_fee_v2` **work** on a complete, not yet migrated curve: 44.44 USDC collected in the gap. (Was the open item of 1.5.) | 4.2 |
| S1 | A 3,000 USDC buy that completed the curve continued into the future pool; that part is reported in `PostCompleteBuyEvent`, and the market cap went from 58,783 to 87,226 USDC. | 6.2, 9 |
| S1, r2 | At `migrate_v2` pump.fun moves part of the raised quote into a per-pool **boost vault** (PDA `["boost_vault", pool]`) and mirrors it in `Pool.virtual_quote_reserves`: 2,516.20 USDC against 12,168 effective on the USDC pool, 17.58 SOL against 85.1 SOL effective on a SOL pool, 17% of effective on a quote-control pool. Every pair has it, SOL included. | 1.2, 6.5, 9, 13 |
| r2 | Only PumpSwap's `boost_authority` can spend the boost vault (`boost_buy_and_burn` by a stranger: `InvalidAdmin`). With the authority replaced, spending all of it on a fresh USDC pool moved the market cap from 58,842 to 82,657 USDC (1.40x), the price 1.46x, and burned 35.4M coins (3.54% of supply). It emits `BoostBuyAndBurnEvent`, no buy event. | 6.2, 6.5, 9, 13 |
| S2, S3 | pump.fun's `admin_cto` succeeds on a coin whose creator is the inbox PDA, both with a new creator and as a conversion to a holder rewards coin (`is_holder_reward` = 1, permanent). Afterwards the vault's collect route fails with `ConstraintSeeds` (2006), before and after completion, and the pool's `coin_creator` is the new creator. pump.fun paid 2.96 USDC to the inbox at the takeover. | 4.2, 4.5, 13 |
| S4 | The creator rate of a custom pair is not fixed. With `Global.creator_fee_configurable` off the curve charged 30 bps while the stored rate read 100; with PumpSwap's separate `GlobalConfig.creator_fee_configurable` off the pool charge fell from 98.76 bps to 4.98 bps of the spend. `admin_cto` can rewrite the stored rate to anything from 1 to the maximum. With the gate off, `create_v2` with a non-zero rate is refused (6077). | 5.3, 13 |
| S5 | Removing USDC from `Global.whitelisted_quote_mints`, and removing a mint from QuoteControl, does **not** break an existing coin: trades, collect, completion, `migrate_v2` and the pool fee schedule kept working. Only new launches on that quote fail. | 13 |
| r2 | PumpSwap `disable(buy)`: pool buys fail with `DisabledBuy`, sells still work. | 13 |
| r2 | pump.fun can replace the eight buyback fee recipients. | 5.5, 13 |

## 2. Decisions in one table

| Topic | Decision |
|---|---|
| F1 graduation detection | The program reads `complete` from pump.fun's bonding curve account (address derived, owner checked). The first `collect` that sees it books everything it gathers under the bonding split and sets the latch. The latch never depends on a pump.fun call succeeding: `collect` skips pump.fun when the coin's creator is no longer the inbox, and a permissionless `latch_graduation` needs no pump.fun call at all (4.2). |
| pump.fun takeover | A vault whose coin pump.fun has given another creator, or turned into a holder rewards coin, is marked **detached**. It keeps paying out what it holds and says so (4.5). |
| F2 loyalty weighting | Off-chain, by the rewards authority, from balance samples at slots fixed by a seed committed on chain before the period and revealed after. Weight = average sampled balance + boost x the smallest balance held through the lookback, boost at most 1x. Wallets under a locked minimum balance are not sampled. A lost seed can be abandoned (7.2). |
| F3 team split | Up to 8 wallets, basis points summing to 10,000, credited per member when fees are booked, paid per member. |
| F4 burn milestones | A reserve bucket filled by a share of fees. A fired milestone releases its cumulative share of all reserve fees, past and future, into the buyback bucket. A deadline is mandatory. SOL and USDC coins only. |
| F5 dev milestones | **Narrowed after review.** Fixed shares of the dev-buy tokens, at most 25% per milestone, are set aside at launch. They can be released only after graduation, at thresholds at least 1.5 times the graduation market cap, one milestone per confirmation window of at least 6 hours, through a merkle token epoch with the same delay and veto as fee rewards. A vault with dev shares must be bound by its dev buy as the first trade on the curve. SOL and USDC coins only. |
| Milestone unit | Price in quote units times the fixed 1,000,000,000 coin supply, on the curve and on the pool. No price oracle. Burns do not move the reading. |
| Milestone trigger | The window is cut into 5-minute intervals. An interval is good when it holds two readings at or above the threshold at least 25 slots apart and no reading below it. A milestone is confirmed when the window has passed with at least 80% good intervals and at most 10% with a reading below. One milestone per window. |
| F6 USDC pair | Supported. Every bucket is kept and paid in USDC. |
| F7 custom pair | Supported for (a) another pump.fun coin and (b) a quote-control mint that is a plain SPL Token mint without a freeze authority, **without milestones** (no F4 reserve, no F5 dev shares), with the launcher prepaying pump.fun's account rents. Every bucket is kept and paid in the quote token. The creator fee rate is the launcher's choice only while pump.fun keeps per-coin rates switched on. |
| Keeper and rent | The keeper never pays account-creation rent for anyone else. Recipients create their own token account once. |
| F8 trading helpers | SDK functions (direct and multi-hop routes), a keeper indexing task and three database tables. No program change. |

## 3. Accounts

### 3.1 Platform (PDA `["platform"]`)

Unchanged, plus one field taken from `_reserved`:

| Field | Type | Meaning |
|---|---|---|
| `allowed_quote_kinds` | `u8` | Bit 0 SOL (always treated as set), bit 1 USDC, bit 2 quote-control SPL mint, bit 3 pump.fun coin. Checked in `init_vault` only. Changing it never affects an existing vault. |

`update_platform` gains `allowed_quote_kinds: Option<u8>`. Admin only, as today.

### 3.2 Vault (PDA `["vault", mint]`)

Every amount is in quote units. Fields named `*_lamports` in version 1 are renamed `*_amount`.

| Group | Field | Type | Notes |
|---|---|---|---|
| identity | `mint`, `authority`, `creator_wallet`, `bump`, `inbox_bump`, `created_at`, `active`, `locked` | as v1 | `creator_wallet` now only receives vested dev tokens |
| quote | `quote_mint` | `Pubkey` | wrapped SOL mint for a SOL coin. Immutable. |
| quote | `quote_token_program` | `Pubkey` | SPL Token or Token-2022. Immutable. |
| quote | `quote_kind` | `u8` | 0 SOL, 1 USDC, 2 quote-control, 3 pump.fun coin. Declared at init, verified at binding. |
| quote | `quote_decimals` | `u8` | read at binding, for events and interfaces |
| quote | `seed` | `u64` | curve's `initial_virtual_quote_reserves`, read at binding |
| quote | `grad_cap` | `u64` | market cap at which the curve completes, computed at binding (6.1) |
| quote | `pump_creator_fee_bps_at_launch` | `u16` | curve's own creator rate read at binding (0 = schedule). A record of the launch, not the rate in force (5.3). |
| quote | `rent_prepaid_lamports` | `u64` | kinds 2 and 3: lamports the launcher left for pump.fun's account rents (5.5) |
| rules | `platform_fee_bps` | `u16` | snapshot at init, as v1 |
| rules | `splits` | `[Split; 2]` | index 0 while on the curve, 1 after the latch |
| rules | `team` | `[TeamMember; 8]`, `team_len: u8` | F3 |
| rules | `buyback_max_spend`, `buyback_min_interval_secs`, `buyback_max_slippage_bps` | as v1 | max spend in quote units |
| rules | `loyalty_mode` | `u8` | 0 one snapshot (v1 behaviour), 1 loyalty weighting |
| rules | `loyalty_boost_bps` | `u16` | 0 to 10,000 |
| rules | `loyalty_lookback_secs` | `i64` | 1 day to 30 days |
| rules | `min_eligible_balance` | `u64` | coin units. A wallet holding less at a sample is not in that sample (7.3). |
| rules | `reserve_deadline_ts` | `i64` | non-zero whenever either split has a reserve share (8.2) |
| graduation | `graduated` | `bool` | latch |
| graduation | `graduated_at`, `graduated_slot` | `i64`, `u64` | |
| graduation | `completion_noted_at` | `i64` | 0 = not noted. Starts the waiting period of `latch_graduation` (4.2). |
| binding | `detached_at` | `i64` | 0 = attached. Latch: pump.fun has redirected the coin's creator fees (4.5). |
| buckets | `buyback_amount`, `rewards_amount`, `rewards_reserved_amount`, `platform_amount`, `dev_buy_pending_amount` | `u64` | as v1 |
| buckets | `reserve_amount` | `u64` | F4 |
| buckets | `reserve_cum_bps` | `u16` | F4: sum of `reserve_release_bps` of fired milestones; 10,000 once everything is released |
| buckets | `team_owed` | `[u64; 8]` | F3. Replaces `creator_lamports`. |
| counters | `total_collected`, `total_buyback_spent`, `total_tokens_burned`, `total_rewards_claimed`, `total_team_paid`, `total_platform_paid`, `total_reserve_booked`, `total_reserve_released` | `u64` | `total_tokens_burned` counts only burns the vault made. Interfaces take the supply from the mint. |
| counters | `last_buyback_ts`, `next_epoch`, `last_epoch_posted_at` | as v1 | |
| dev lock | `dev_cliff_secs`, `dev_vesting_secs`, `dev_buy_done`, `dev_lock_start_ts`, `dev_locked_tokens`, `dev_released_tokens` | as v1 | `dev_released_tokens` counts what went to the creator |
| dev lock | `dev_has_shares` | `bool` | any `dev_release_bps` is non-zero. Fixed at init. |
| dev lock | `dev_holder_alloc_tokens` | `u64` | sum of all milestone shares, fixed at `dev_buy` |
| dev lock | `dev_dist_pending_tokens` | `u64` | fired, not yet in an epoch |
| dev lock | `dev_dist_reserved_tokens` | `u64` | in open token epochs, unclaimed |
| dev lock | `dev_dist_claimed_tokens`, `dev_dist_burned_tokens` | `u64` | |
| dev lock | `next_dev_epoch`, `last_dev_epoch_posted_at` | `u64`, `i64` | |
| sampling | `sample_commitment` | `[u8; 32]` | zero = none open |
| sampling | `sample_period_index`, `sample_period_start_slot`, `sample_period_slots` | `u64` | F2 |
| sampling | `sample_periods_revealed` | `u64` | count of periods revealed (not abandoned) |
| sampling | `last_revealed_end_slot` | `u64` | end slot of the newest revealed period |
| spare | `_reserved` | `[u8; 64]` | |

```rust
pub struct Split { pub buyback_bps: u16, pub holders_bps: u16, pub creator_bps: u16, pub reserve_bps: u16 }  // sums to 10_000
pub struct TeamMember { pub wallet: Pubkey, pub bps: u16 }                                                 // bps over team sum to 10_000
```

Size: about 1,110 bytes with the discriminator. Always boxed.

`accounted()` = `buyback + rewards + rewards_reserved + platform + dev_buy_pending + reserve + sum(team_owed)`.

Where the money sits:

- SOL coin: lamports on the inbox PDA `["inbox", mint]`, as in version 1. The inbox must hold its rent reserve plus `accounted()`.
- Token quote: the inbox's associated token account for `quote_mint` (the **inbox quote account**), created in `init_vault` and never closed. It must hold at least `accounted()`. The inbox PDA keeps its rent reserve plus `rent_prepaid_lamports` in lamports. Lamports above that on a token-quote vault belong to no bucket; `sweep_inbox_lamports` sends them to the treasury (5.5).

### 3.3 Milestones (PDA `["milestones", mint]`)

Created in `init_vault` only when the launch has at least one milestone (SOL and USDC coins only, 5.2). Immutable table, mutable state.

```rust
pub struct Milestone {
    pub threshold: u64,            // market cap in quote units (6.1)
    pub reserve_release_bps: u16,  // F4: share of all reserve fees, cumulative (8.2)
    pub dev_release_bps: u16,      // F5: share of dev_locked_tokens, at most 2_500
    pub fired_at: i64,             // 0 = not fired
    pub fired_slot: u64,
    pub window_start_slot_at_fire: u64,
    pub good_at_fire: u16,
    pub bad_at_fire: u16,
}
pub struct Observation { pub slot: u64, pub ts: i64, pub market_cap: u64, pub depth: u64, pub on_pool: bool }
pub struct Milestones {
    pub vault: Pubkey,
    pub bump: u8,
    pub count: u8,                 // 1..=8
    pub next: u8,                  // index of the first milestone not fired
    pub confirm_secs: i64,         // immutable; 3_600 ..= 604_800, at least 21_600 when any dev share is set
    pub intervals: u16,            // N = confirm_secs / INTERVAL_SECS, 12 ..= 2_016
    // window state
    pub window_open: bool,
    pub ready: bool,               // window confirmed, waiting for fire_milestone
    pub window_start_ts: i64,
    pub window_start_slot: u64,
    pub good: u16,                 // closed intervals that were good
    pub bad: u16,                  // intervals with a reading below, counted when the reading lands
    pub cur_idx: u16,              // interval the last reading fell in
    pub cur_bad: bool,
    pub cur_first_ok_slot: u64,    // 0 = no reading at or above yet in this interval
    pub cur_last_ok_slot: u64,
    pub cur_min: u64,              // lowest reading of the current interval, for interfaces
    pub last_reading_ts: i64,
    pub last_disarm_ts: i64,
    // last 16 readings, for interfaces and audits; not used by the rules
    pub ring: [Observation; 16],
    pub ring_head: u8,
    // F5: dev tokens each fired milestone released that no epoch has taken yet (8.3, 17)
    pub dev_pending: [u64; 8],
}
```

1,031 bytes.

### 3.4 RewardEpoch (PDA `["epoch", vault, epoch_id]`) and DevEpoch (PDA `["dev_epoch", vault, epoch_id]`)

Same layout for both, version 1's `RewardEpoch` with these changes:

| Field | Change |
|---|---|
| `total_lamports`, `claimed_lamports`, `min_leaf_lamports` | renamed `total_amount`, `claimed_amount`, `min_leaf_amount` |
| `asset` | new `u8`: 0 quote (fee rewards), 1 coin (dev tokens) |
| `commitment` | new `[u8; 32]`: keccak of the published epoch file (7.5) |
| `weighting` | new `u8`: the vault's `loyalty_mode` when posted |
| `milestone_index` | new `u8`, DevEpoch only: the fired milestone this epoch pays, for interfaces |

`MAX_PROOF_LEN` drops from 24 to 16. 64,000 leaves need 16 levels, and a 16-hash proof keeps a token claim under the transaction size limit (11.2).

Leaf = `keccak(0x00 || keccak(epoch || index u32 LE || holder || amount u64 LE))`, as in version 1. The epoch address differs between fee epochs and dev epochs, so a leaf of one can never be claimed in the other.

### 3.5 Other token accounts

| Account | Address | Owner (token authority) | Created by |
|---|---|---|---|
| inbox quote account | associated token account of (`quote_mint`, inbox) | inbox | `init_vault`, launcher pays (token quote only) |
| inbox coin account | associated token account of (mint, inbox) | inbox | first buyback or dev buy, as v1 |
| dev lock account | PDA `["dev_lock", mint]` | inbox | `dev_buy`, as v1 |

### 3.6 pump.fun fields the program reads

| Account | Field | Offset | Used for |
|---|---|---|---|
| BondingCurve | `virtual_token_reserves`, `virtual_quote_reserves`, `real_token_reserves` | 8, 16, 24 | quotes, market cap |
| BondingCurve | `real_quote_reserves` | 32 | `dev_buy` is the first trade (8.3) |
| BondingCurve | `complete` | 48 | F1 latch, venue choice |
| BondingCurve | `creator` | 49 | binding; attached check on every `collect` (4.2, 4.5) |
| BondingCurve | `is_mayhem_mode`, `is_cashback_coin`, `is_holder_reward` | 81, 82, 124 | binding; `is_holder_reward` also in the attached check |
| BondingCurve | `quote_mint` | 83 | binding (zero key = SOL) |
| BondingCurve | `creator_fee_bps` | 115 | fee awareness on custom pairs |
| BondingCurve | `initial_virtual_quote_reserves` | 142 | `seed` |
| Pool | `base_mint`, `quote_mint`, token accounts | 43, 75, 139, 171 | as v1 |
| Pool | `virtual_quote_reserves` (`i128`, signed) | 245 | effective reserves |
| Pool | `creator_fee_bps` | 261 | fee awareness on custom pairs |
| Pool | `creator_fees` | 279 | as v1 |
| Pool | `coin_creator` | from pump-sdk's decoder, asserted in a test | attached check in `collect_amm` |

A field beyond the end of a shorter, older account reads as zero, as in version 1.

## 4. F1: rules change at graduation

### 4.1 Rules

`RulesArgs.splits[0]` applies while the coin is on its bonding curve, `splits[1]` after the latch. Each is four shares summing to 10,000 of what is left after the platform fee. The platform fee is the same in both phases.

A launch that wants one split passes it twice.

### 4.2 Detecting graduation without trusting the cranker, or pump.fun's fee route

"Graduated" means `BondingCurve.complete == true`. The program reads the flag itself from the account at the address `["bonding-curve", mint]` under pump.fun's program id, owner checked. A cranker cannot supply another account and cannot change the flag. pump.fun never clears it.

`Vault.graduated` is a latch. Two instructions can set it. Neither needs a pump.fun call to succeed, because review run S2/S3 showed that pump.fun's takeover instruction makes the collect route fail for ever (1.6).

```
attached(curve) = curve.creator == inbox && !curve.is_holder_reward

collect:
  ensure_active
  curve = read_curve(bonding_curve)
  if attached(curve):
      pump sweep_creator_fee        (curve -> pump creator vault)
      pump collect_creator_fee_v2   (pump creator vault -> inbox / inbox quote account)
  else:
      mark_detached()               (4.5; no pump.fun call is made)
  allocate(phase = vault.graduated ? 1 : 0)        // books whatever is on the inbox above accounted()
  if curve.complete && !vault.graduated:
      vault.graduated = true; graduated_at = now; graduated_slot = slot
      emit Graduated { via: collect }

note_completion:                    permissionless
  require curve.complete && !vault.graduated && vault.completion_noted_at == 0
  vault.completion_noted_at = now; emit CompletionNoted

latch_graduation:                   permissionless, no CPI
  ensure_active
  curve = read_curve(bonding_curve)
  require curve.complete && !vault.graduated
  require !attached(curve)
       || (vault.completion_noted_at != 0 && now - vault.completion_noted_at >= LATCH_FALLBACK_SECS)
  if !attached(curve): mark_detached()
  allocate(phase = 0)               // inbox balance above accounted(), under the bonding split
  vault.graduated = true; graduated_at = now; graduated_slot = slot
  emit Graduated { via: fallback }
```

`LATCH_FALLBACK_SECS` is 3,600 in production and 4 in the test build.

- Normal case: the keeper sends `collect` when the curve completes. Run S1 showed pump.fun's sweep and collect work on a complete, unmigrated curve, so the latch is set before the pool exists.
- Coin taken over by pump.fun: `collect` makes no pump.fun call and latches; `latch_graduation` latches at once.
- pump.fun's sweep broken or paused on an attached coin: anyone sends `note_completion`, and an hour later `latch_graduation`. The hour gives the normal route every chance first, so a cranker cannot use the fallback to skip the bonding-split collect while that collect still works.

Every other instruction that books income (`sync`, `unwrap_quote`, `collect_amm`) takes the bonding curve account and fails with `GraduationNotLatched` when the curve is complete and the latch is not set. `collect_amm` and `buyback_and_burn_amm` also require the latch. Because the latch can always be set, nothing can be stranded behind it.

### 4.3 Fees collected before graduation but split after

No trade happens on the curve after it completes, and no pool exists before it completes. So every creator fee that exists anywhere while the curve is not complete was earned on the curve. At the moment of completion those fees are in exactly three places: on the curve (`BondingCurve.creator_fee`), in pump.fun's creator vault, and unbooked on the inbox. The latching `collect` gathers all three and books them under `splits[0]`. Everything booked afterwards uses `splits[1]`.

Result: on an attached coin whose `collect` works, bonding-phase fees are split by the bonding split, whoever cranks and whenever, **under the split stored at that moment**. While the rules are not locked the authority can still rewrite `splits[0]` before the collect (10.4 says what the website may print).

Two bounded imprecisions, both asserted in tests as documented:

1. PumpSwap fees can be pushed into pump.fun's creator vault by anyone (`transfer_creator_fees_to_pump_v2`). If that happens after migration and before the latch, those pool fees are booked by the latching `collect` under the bonding split. At most the pool's creator fees between migration and the latch.
2. If the latch is set by `latch_graduation` on an attached coin (pump.fun's sweep was failing for an hour), fees still on the curve or in pump.fun's creator vault are booked under `splits[1]` when the route works again. At most the curve fees not collected before completion.

**Version 3 note (growth plan 4.5, review P5).** The curve half of imprecision 2 is closed: the attached branch of `latch_graduation` now also requires `BondingCurve.creator_fee == 0` and fails with `CurveFeesNotSwept` otherwise (`programs/vault/src/h_core.rs`). Anyone can clear the curve, with `collect` or with pump.fun's own `sweep_creator_fee` plus its collect, and the amount then lands under `splits[0]`. What stays: the guard reads the curve only, so a fee that was swept into pump.fun's creator vault but not collected onward does not hold the fallback shut, and a later `collect` books it under `splits[1]`. Asserted in `tests/graduation.test.ts` ("fallback on an attached coin") and `tests/p0-compat.test.ts` (E8, both routes).

Buckets are not re-split at the latch. Money already in the buyback bucket is spent on the pool after graduation, as in version 1.

### 4.4 Instructions touched

| Instruction | Change |
|---|---|
| `init_vault`, `update_rules` | `splits: [Split; 2]`, each validated to sum to 10,000 |
| `collect` | attached check, latch as above; event carries the phase |
| `note_completion`, `latch_graduation` | new (4.2) |
| `check_binding` | new (4.5) |
| `sync`, `unwrap_quote` | new account `bonding_curve`; `GraduationNotLatched` check |
| `collect_amm` | requires `vault.graduated`; when `pool.coin_creator != inbox` it makes no PumpSwap or pump.fun call, marks the vault detached and only books the inbox balance |
| `buyback_and_burn_amm` | requires `vault.graduated` |
| `allocate` | takes the phase; writes four buckets plus the team credits |

Events: `Graduated { mint, graduated_at, slot, via, booked_under_bonding_split }`, `CompletionNoted { mint, at }`. `FeesCollected` gains `phase: u8`, `to_reserve`, `quote_mint`, `pump_called: bool`.

Locking covers both splits.

Keeper: on a pump.fun `CompleteEvent` or on seeing `complete` in the `discover` task, send `collect` at once, then `migrate_v2` as today. If `collect` fails on a complete curve, send `note_completion` at once and `latch_graduation` when it is allowed, and raise an alert.

Database: `coins.split_bonding` and `coins.split_graduated` (four integers each), `coins.graduated_at`, `coins.graduated_slot`, `coins.graduated_via`, `coins.detached_at`. `vault_events.data` already stores the whole event.

Website, before signing: both splits side by side, labelled "while on the bonding curve" and "after graduation to PumpSwap". When the rules are locked: "Fees earned on the curve are split by the first column, even if they are collected later." When they are not locked: "The creator can still change both columns. A change applies to every fee not yet collected."

Failure modes:

| Case | What happens |
|---|---|
| Nobody sends `collect` after completion | Nothing can be booked or bought on the pool side until someone sends `collect`, or `note_completion` and `latch_graduation`. Money is not lost. This holds for a vault that was never bound too: `migrate_v2` zeroes the curve's reserves, and binding accepts that state (5.2, 17). |
| pump.fun takes the coin over before the latch (run S2/S3) | `collect` or `latch_graduation` sets the latch without calling pump.fun. Buckets stay spendable. Tested with the patched-admin fixture. |
| pump.fun's sweep fails on a complete curve | `note_completion`, then `latch_graduation` after one hour (imprecision 2 above). Version 3: the fallback also needs the curve's parked creator fee to be zero, so a sweep that is broken while a fee is parked holds the latch shut until it works again. Nothing is lost, and nothing on the pool side can be booked meanwhile. |
| Someone sends SOL or tokens to the inbox | Booked as income under the phase in force, as in version 1. |

### 4.5 Detached vaults: when pump.fun redirects the coin's creator fees

pump.fun's takeover team can give any coin a new creator or convert it into a pump.fun holder rewards coin (permanent). Both succeeded on a coin whose creator is the inbox (run S2, S3). From then on the vault earns nothing. The vault cannot prevent it; it must notice and say so.

```
mark_detached():   if vault.detached_at == 0: vault.detached_at = now; emit VaultDetached { mint, creator_now, is_holder_reward }

check_binding:     permissionless. Accounts: vault (mut), bonding_curve, pool (optional).
  require vault.active
  if !attached(read_curve(bonding_curve)): mark_detached()
  if pool is passed: require pool == canonical pool of (mint, quote_mint)
                     if vault.graduated and pool exists and pool.coin_creator != inbox: mark_detached()   // same test as collect_amm
```

`collect`, `collect_amm` and `latch_graduation` call `mark_detached()` too. The flag is a latch for display and for the reserve. Whether pump.fun is called is decided on every `collect` from the live `creator` field, so if pump.fun ever points the creator back at the inbox, income resumes without any other step.

A detached vault:

- keeps every payout working: reward claims, team payouts, the platform fee, buybacks of the existing bucket, dev-token vesting and epochs;
- lets `release_reserve` move the whole reserve to the buyback bucket at once, without waiting for milestones or the deadline (8.2);
- still records milestone readings, and dev-token milestones still fire (they hold tokens, not fees);
- books stray transfers to the inbox as before.

Keeper: the `pump-watch` task (13.1) reads each coin's creator once a minute and sends `check_binding` on a change. Website: a banner on the coin page, "pump.fun has redirected this coin's creator fees. This vault no longer receives income. What it already holds is still paid out under its rules." Launch disclosure, every pair: "pump.fun can redirect any coin's creator fees to another wallet or to its own holder rewards programme. If it does, this vault stops earning."

## 5. F6 and F7: USDC and custom pairs

### 5.1 One rule: the vault lives in the quote token

Fees arrive in the quote token (1.2, 1.3). Every bucket is kept in it and paid in it:

| Bucket | Paid in | How |
|---|---|---|
| Platform fee | quote token | to the treasury's associated token account for the quote mint |
| Buyback | quote token | spent directly: the coin is bought with its own quote on its own curve or pool, then burned |
| Holder rewards | quote token | merkle epochs, claimed into the holder's associated token account, which the holder creates (5.5) |
| Team | quote token | per member, into the member's associated token account, which the member creates (5.5) |
| Burn reserve (SOL and USDC coins only) | quote token | moved to the buyback bucket as milestones fire, and at the deadline (8.2) |
| Dev buy deposit | quote token | deposited at init from the launcher's token account |

Nothing is converted to SOL or to anything else. A conversion would need a second market with its own price bounds, and for an illiquid quote coin no safe bound exists. A holder of a USDC-paired coin is paid USDC. A holder of a coin paired with coin A is paid A.

### 5.2 Which quotes a vault accepts

`init_vault` takes `quote_mint` and `quote_kind` and checks the kind against `Platform.allowed_quote_kinds`. For kinds 2 and 3 it also requires an **empty milestone table and a zero reserve share in both splits** (`MilestonesNotAllowedForQuote`), and takes the rent prepayment of 5.5.

Why custom pairs get no milestones. On a custom pair the creator can control the unit. With a pump.fun coin A as quote, the creator may own most of A: thresholds, depth and "graduated" are all measured in A, which costs them nothing, and the seed itself comes from A's spot reserves in the creating transaction. With a quote-control mint, five of six sampled had a live mint authority, so the issuer can mint the unit. A milestone "at N units of A" would be printed as a hurdle and would be none. No check the program can make fixes that, so F4 and F5 are offered on SOL and USDC coins only (decision D1). F1, F2 and F3 work on every pair.

Binding (`ensure_active`) requires, in addition to version 1's checks:

| Kind | Checks at binding |
|---|---|
| 0 SOL | curve's `quote_mint` is the zero key or wrapped SOL (as v1) |
| 1 USDC | curve's `quote_mint` == `vault.quote_mint` == `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`; the mint is owned by SPL Token |
| 2 quote-control | curve's `quote_mint` == `vault.quote_mint`; mint owned by SPL Token (82 bytes); `freeze_authority` is none; seed inside the range passed (below) |
| 3 pump.fun coin | curve's `quote_mint` == `vault.quote_mint`; mint owned by Token-2022; no mint authority; no freeze authority; every extension is metadata pointer (18) or token metadata (19); the account at `["bonding-curve", quote_mint]` under pump.fun's id exists, is owned by pump.fun, is not mayhem mode and has `depth` 0 (the quote coin is itself paired with SOL, USDC or a listed mint); seed inside the range passed (below) |

Seed range. `activate` and `dev_buy` take `min_seed` and `max_seed`. Binding fails with `SeedOutOfRange` unless `min_seed <= curve.initial_virtual_quote_reserves <= max_seed`. For kinds 2 and 3 the range is mandatory: `min_seed > 0` and `max_seed <= min_seed * 3 / 2`. For kinds 0 and 1 the SDK passes the value read from pump.fun's `Global` for both.

Why: for a pump.fun coin as quote, pump.fun computes the seed from the quote coin's live reserves inside the creating transaction (spike 09 saw 193.7M and 34.1M for the same quote coin, a 5.7x swing). The launcher fixes the dev buy and the buyback limits in quote units before that. Binding is always in the same transaction as `create_v2`, so a quote price moved around the launch, on purpose or not, now makes the whole launch revert instead of binding to a seed the launcher never saw. The price is that anyone who moves the quote coin's price by more than the range can make a launch on that pair fail; the launcher retries with a fresh quote.

Binding also stores `seed`, `grad_cap` (6.1), `quote_decimals` and `pump_creator_fee_bps_at_launch`, and, when the vault has milestones, checks the threshold floors (6.2).

Refused, with the error a user will see:

| Coin | Error |
|---|---|
| Mayhem mode (any quote) | `UnsupportedCoinType` |
| pump.fun holder-reward coin, cashback coin | `UnsupportedCoinType` |
| Quote is a Token-2022 mint that is not a plain pump.fun coin (for example the tokenised stocks in quote control: freeze authority, other extensions) | `UnsupportedQuoteMint` |
| Quote-control SPL mint with a freeze authority | `UnsupportedQuoteMint` |
| Curve's quote differs from the one declared at init | `QuoteMintMismatch` |
| Kind switched off by the platform | `QuoteKindDisabled` (in `init_vault`) |
| Milestones or a reserve share on a custom pair | `MilestonesNotAllowedForQuote` (in `init_vault`, and in `update_rules` for the reserve share) |
| Seed outside the range the launcher signed | `SeedOutOfRange` |

Three rules keep "a vault that shows rules" and "a vault that enforces them" from drifting apart (section 17):

- **A vault is made before its coin, never after.** `init_vault` takes the coin's bonding-curve address and fails with `CoinAlreadyCreated` when pump.fun already owns that account. A closed vault can therefore never be made again, with other rules, for a coin that is trading.
- **Binding works after migration.** `migrate_v2` zeroes the curve's reserves. When the curve is complete and `virtual_token_reserves - real_token_reserves` is 0, binding skips the `grad_cap` computation and stores `grad_cap = 0`; every other check (creator, coin type, quote, seed, first-threshold floor) still runs. A table with a dev share cannot bind in that state (it binds through `dev_buy` on a live curve).
- **On a custom pair only the vault authority can bind.** `activate` takes an optional `authority` signer, mandatory for kinds 2 and 3: the seed range is the launcher's protection against a manipulated seed, so nobody else may choose it. `dev_buy` checks its range against the stored seed when the vault was bound earlier.

A vault that cannot bind can be closed with `close_unbound_vault`. Before pump.fun has created the coin it returns everything on the inbox. Once the coin exists it returns only what the launcher put in (the dev-buy deposit, the rent reserve, the rent prepayment); anything else on the inbox or its quote account (creator fees pump.fun paid a coin whose vault never bound) stays there for ever, and the quote account is closed only when it is empty. On a pump.fun-coin pair the quote coin's curve account is mandatory (`QuoteCurveRequired`): "cannot bind" is decided from chain state only, never from an account the caller left out. Until `active` is true a vault enforces nothing: the keeper, the database and the website must show rules as in force only for active vaults. The SDK always puts binding (`dev_buy` or `activate`) in the launch, so a refused coin fails the launch as a whole. Run S5 showed one way to end with an unbound vault in a two-transaction launch: pump.fun delists the quote between the two transactions. `close_unbound_vault` covers it.

Why Token-2022 quotes other than pump.fun coins are refused: an extension can let a third party move or freeze the vault's balance (permanent delegate, pausable, transfer hook) or change what a transfer delivers (transfer fee). None was tested. USDC has a freeze authority too; that one is accepted and disclosed.

### 5.3 The creator fee rate on a custom pair

pump.fun lets the launcher choose it only when the quote is neither SOL nor USDC. It is an argument of pump.fun's `create_v2`, which the launcher signs; the vault takes no part.

What run S4 established: the stored rate is **not** a promise about what is charged.

| Lever | Who | Effect |
|---|---|---|
| `Global.creator_fee_configurable` (pump.fun) | pump.fun admin | Off: every curve charges the schedule rate (30 bps today) whatever the coin stored. `create_v2` with a non-zero rate is refused (6077). |
| `GlobalConfig.creator_fee_configurable` (PumpSwap) | PumpSwap admin | Off: every pool charges the schedule rate (5 bps today for a custom quote). Measured: 98.76 bps fell to 4.98 bps. Independent of the first switch. |
| `admin_cto` | pump.fun takeover team | Can rewrite the stored rate to anything from 1 bps to the maximum, below the 30 bps creation minimum. |
| Bounds (`min_configurable_creator_fee_bps`, `max_...`) | pump.fun admin | New launches only. 30 to 100 today. |

So:

- The SDK reads, at launch time: both gates, the bounds (`min` at byte 1088 of `Global`, `max` through the SDK). Gate on: it refuses a value outside the bounds before building anything; zero or omitted stores the minimum. Gate off: it omits the argument, and the launch form says "pump.fun has per-coin rates switched off; the standard rate applies".
- The creator cannot change the rate afterwards. pump.fun can, by the three levers above.
- The rate carries over to the pool when the pool's gate is on.
- At binding the vault records the stored rate in `pump_creator_fee_bps_at_launch` and emits it in `VaultActivated`. Events and interfaces call it "rate at launch".
- `getCoinMarket` (9.1) returns the rate actually in force: schedule rate, the coin's stored rate, and both gates. The keeper stores the effective rate per coin and alerts when it changes (13.1).

Fee awareness. Version 1 sizes the buyback from pump.fun's fee view. On a custom pair that view reports the schedule rate, not the coin's rate (1.3). Version 2 reads the coin's rate (`BondingCurve.creator_fee_bps` or `Pool.creator_fee_bps`) and uses, without depending on either gate:

```
creator_hi = max(view.creator_fee_bps, coin_rate)
creator_lo = coin_rate == 0 ? view.creator_fee_bps : min(view.creator_fee_bps, coin_rate)
c          = 10_000                                   if the rules are not locked   // they can change before the sandwich's fees are collected
           = vault.splits[1].creator_bps              if locked and graduated
           = max(splits[0].creator_bps, splits[1].creator_bps)   if locked, before the latch
fee_for_floor      = view.lp + view.protocol + creator_hi         // never makes the floor unreachable
fee_for_impact_cap = view.protocol + creator_lo * (10_000 - c) / 10_000
```

`fee_for_impact_cap` is kept in hundredths of a basis point so the division does not round to zero. The second formula changed after review. Version 1's cap assumes a sandwicher loses the protocol fee and the creator fee. A sandwicher who is the creator gets the creator fee back through the vault in proportion to the creator share (model: with a 100% creator share and 90% of the LP they took about 22% of each buyback spend). The cap now counts only the part of the creator fee that the vault's own team cannot get back. With a 0% creator share it equals version 1's value; it is never above it.

| Split in force | SOL curve (protocol 95, creator 30) | SOL pool, first tier (protocol 5, creator 95) |
|---|---|---|
| creator share 0% | min(50, 62.5) = 50 bps | min(25, 50) = 25 bps |
| creator share 50% | min(50, 55) = 50 bps | min(25, 26.25) = 25 bps |
| creator share 100% | min(50, 47.5) = 47.5 bps | min(25, 2.5) = 2.5 bps |

A coin whose graduated split pays everything to the team therefore burns its existing buyback bucket a tenth as fast on the pool. That is the cost of not being a profitable sandwich target. Two residuals stay and are disclosed: an insider who is also a large holder gets part of the holder share back, and a liquidity provider gets the LP fee back; the cap does not count the LP fee at all, as in version 1.

### 5.4 Price bounds, restated for any quote

Every bound of version 1 that is a ratio carries over, measured in quote units:

| Bound | Value | For a token quote |
|---|---|---|
| Impact cap, curve | min(50 bps, `fee_for_impact_cap` / 2) of virtual quote reserves | same |
| Impact cap, pool | min(25 bps, `fee_for_impact_cap` / 2) of effective quote reserves (quote account + signed virtual part) | same |
| Fee-aware floor on `min_tokens_out` | constant-product quote x (1 - `fee_for_floor` - slippage) | same |
| Slippage setting | 50 to 1,000 bps; `raise_buyback_slippage` stays available on a locked vault | same |
| Fill rule | spend at least 90% of the smallest limit | same |
| Never complete the curve | as v1 | same |
| Interval | 10 s to 24 h | same |

The three bounds that were fixed lamport amounts become fractions of the seed:

| v1 constant | SOL coin | Token quote |
|---|---|---|
| `MIN_BUYBACK_MAX_SPEND_LAMPORTS` 0.01 SOL | unchanged | `seed / 3_000` (applied as a floor when the stored setting is lower) |
| `MIN_BUYBACK_SPEND_LAMPORTS` 0.001 SOL | unchanged | `seed / 30_000` |
| `RENT_CUSHION_LAMPORTS` 0.01 SOL | unchanged | unchanged, still lamports |

For SOL the two fractions give exactly the version 1 numbers (30 SOL / 3,000 = 0.01 SOL). The seed range of 5.2 keeps these floors within what the launcher was shown.

With a custom pair at 100 bps and a 0% creator share the impact cap on the pool is min(25, (5 + 5) / 2) = 5 bps of reserves per call, because `creator_lo` is the schedule's 5. That is deliberate: the cap must hold when pump.fun turns the per-coin rate off (run S4), and then the real fee is the schedule's.

### 5.5 Rent, lamports and accounts

Rule for the keeper, and for the program's defaults: **the keeper never pays account-creation rent for a third party.** Review showed three ways to farm it: team members who sweep and close their token account each cycle (about 0.016 SOL per cycle per coin), dust holders who close their coin accounts before a dev-token epoch (up to about 132 SOL per epoch at 64,000 leaves), and worthless custom quotes where no price test can tell a real payout from bait.

| Cost | Who pays | When |
|---|---|---|
| Inbox rent reserve (890,880 lamports) | launcher | `init_vault`, as v1 |
| Inbox quote account (2,039,280 lamports; 2,074,080 for a Token-2022 quote) | launcher | `init_vault` |
| Kinds 2 and 3: `CUSTOM_PAIR_RENT_PREPAY_LAMPORTS` = 12,000,000 lamports, kept on the inbox and recorded in `rent_prepaid_lamports` | launcher | `init_vault` |
| pump.fun creator vault's quote account; PumpSwap creator vault's quote account | cranker; on kinds 2 and 3 refunded from the prepayment | first `collect`; first `collect_amm` |
| Volume accumulator on pump.fun and on PumpSwap (1,844,400 lamports each) | cranker, out of the 0.01 SOL cushion it lends; on kinds 2 and 3 refunded from the prepayment | first buyback on each venue |
| Buyback fee recipient's quote account | created inside `buyback_and_burn*` by an idempotent create when missing; cranker pays; on kinds 2 and 3 refunded from the prepayment | first buyback against a recipient that has none |
| Holder's quote or coin account on a claim | the holder. The claim instructions take `create_if_missing`; when false and the account is missing they fail with `RecipientAccountMissing`. | once per holder, from the website |
| Team member's quote account | the member, same flag | once per member |
| Treasury's quote account | the platform, created by its own operator before the first `pay_platform` | once per quote token |
| Epoch account | rewards authority, returned at expiry | as v1 |

Refund from the prepayment, on kinds 2 and 3, at the end of `collect`, `collect_amm`, `buyback_and_burn` and `buyback_and_burn_amm`:

```
paid   = payer.lamports at entry - payer.lamports at exit        (0 when not positive; the network fee is outside the program)
refund = min(paid, vault.rent_prepaid_lamports)
inbox -> payer: refund;  vault.rent_prepaid_lamports -= refund
```

The payer's lamports can fall inside these instructions only by rents the pump.fun programs and the token programs take in the vault's own calls, so the refund cannot be inflated. When the prepayment is used up (pump.fun replaced its recipients, for example) the cranker pays, and the keeper's budget rule below applies. What is left of the prepayment stays on the inbox; `close_unbound_vault` returns it on a vault that never bound.

SOL and USDC coins: the keeper pays the pump.fun rents once per coin (about 0.004 SOL for SOL, about 0.01 SOL for USDC). The buyback fee recipients' USDC accounts are shared by every USDC coin.

The buyback fee recipients can be replaced by pump.fun (1.6). The SDK and the keeper read them from pump.fun's `Global` and PumpSwap's `GlobalConfig` when they build each transaction. They are never taken from a fixed lookup table.

Keeper budget per coin. The keeper tracks what it has spent on a coin (rents and network fees) and stops cranking that coin, except `observe_market` on an armed window and the graduation latch, when spend exceeds: 0.02 SOL of starting allowance, plus the platform fees that coin has paid to the treasury in SOL, plus those paid in USDC valued at a configured SOL rate. Platform fees in any other token count as zero. A custom-pair coin therefore gets collects and buybacks from the keeper only within its starting allowance; after that its cranks are sent by its own community (they are all permissionless) or not at all. The website says so on the launch page of a custom pair.

Settlement on a token-quote vault: the bucket is debited by the fall of the inbox quote account's balance, never more than `spend`. The inbox's lamports must end the instruction exactly `rent paid to pump.fun` plus `refund` below where they started after the cushion is returned. So fee buckets never pay rent, as in version 1.

Lamports that reach the inbox of a token-quote vault are not income. This is not only a mistake case: when coin B is priced in coin A and A is a SOL coin launched here with holder rewards, B's inbox holds A, and A's permissionless reward claims would pay SOL to B's inbox. Two measures:

- The keeper's exclusion list for every coin contains every inbox PDA of this program, so an inbox is never a reward leaf (7.3).
- `sweep_inbox_lamports` (permissionless, token-quote vaults only) sends `inbox.lamports - rent reserve - rent_prepaid_lamports` to the platform treasury. Emits `InboxLamportsSwept` (decision D12).

### 5.6 Instructions touched by the quote

| Instruction | Accounts added or changed | Checks added |
|---|---|---|
| `init_vault` | `quote_mint`, `quote_token_program`, `inbox_quote_account` (created), `launcher_quote_account` (deposit source), associated token program | kind allowed; no milestones or reserve on kinds 2 and 3; rent prepayment on kinds 2 and 3; for a token quote the deposit is a token transfer |
| `activate` / `ensure_active` | `quote_mint`; for kind 3 the quote coin's bonding curve | 5.2, seed range |
| `collect`, `collect_amm` | `quote_mint` no longer pinned to wrapped SOL; `inbox_quote_account` must be the vault's; token program must be `vault.quote_token_program` | pool must be `canonical_pool(mint, vault.quote_mint)`; income = rise of the inbox quote account above `accounted()`; refund (5.5) |
| `sync` | `inbox_quote_account` for a token quote | same accounting |
| `unwrap_quote` | SOL coins only | `QuoteNotSol` otherwise |
| `buyback_and_burn`, `buyback_and_burn_amm` | as above; no wrapping for a token quote; fee recipient's quote account created when missing | 5.3, 5.4; refund (5.5) |
| `dev_buy` | as above; `max_tokens_out`, `min_seed`, `max_seed` | deposit spent in the quote token; 8.3 |
| `cancel_dev_buy` | as above | refused on a vault with dev shares (8.3) |
| `post_rewards_epoch` | none | amounts in quote units; `min_leaf_amount` argument for a token quote (at least `total / 64_000`, at least 1); for SOL it stays the rent-exempt minimum |
| `claim_reward` | SOL coins | as v1 |
| `claim_reward_token` (new) | payer, vault, inbox, inbox quote account, quote mint, epoch, holder, holder's associated token account, token program, associated token program, system program; argument `create_if_missing` | as `claim_reward`; `transfer_checked` signed by the inbox; `RecipientAccountMissing` |
| `pay_team_member`, `pay_platform` | recipient's associated token account for a token quote | 8.1 |
| `sweep_inbox_lamports` (new) | vault, inbox, platform, treasury, system program | token-quote vaults only |
| `close_unbound_vault` | inbox quote account, launcher's token account | returns the deposit and the rent prepayment, closes the account |

Who may call them is unchanged from version 1.

### 5.7 Illiquid and creator-controlled quote coins

The program never needs the quote coin to be liquid: it only buys the coin with its own quote and pays out the quote as it is. What a weak quote breaks is value and meaning, not the vault's accounting:

| Case | Effect | Handling |
|---|---|---|
| The quote coin loses its value | Rewards, team pay and the platform fee are paid in a worthless token. Buybacks still burn the coin. | Website states the payout token everywhere and never shows a SOL or dollar figure for it unless it has a live price, marked as an estimate. |
| The quote coin is still on its own curve | Graduating the new coin can need most of the quote coin's supply (69% of what the quote coin's curve sells, in the test of 1.3). It may never graduate. | Website warns at launch when the quote coin has not graduated and shows the amount needed against the amount that exists outside the quote coin's curve. |
| The quote coin's creator launches the paired coin, or the quote's issuer can mint it | The insider can buy, complete or dump the pair at no real cost. "Market cap" and "graduated" in that unit prove nothing. | No milestones on custom pairs (5.2). Launch page and coin page: "This coin is priced in TOKEN. Whoever controls TOKEN can move this coin's price and market cap at will." For a quote-control mint with a mint authority: "The issuer of TOKEN can create more of it." |
| Reward leaves worth less than the cost of a token account | Holders do not claim. | The holder decides: claims need the holder's own account (5.5). Unclaimed amounts roll back to the bucket at expiry. |
| USDC account frozen by its issuer | Every instruction that moves the vault's USDC fails until it is unfrozen. Nothing is lost by the program. | Listed in the trust table. |

Keeper for 5: every threshold it used in lamports (minimum collect, minimum payout) becomes a fraction of the coin's seed (`seed / 3_000` by default), so one setting works for every quote. It sends claims and team payouts only with `create_if_missing = false`, and only when the recipient's account exists. It keeps `quote_tokens` current and applies the budget of 5.5.

Database for 5: `coins.quote_mint`, `quote_kind`, `quote_decimals`, `quote_token_program`, `seed`, `grad_cap`, `pump_creator_fee_bps_at_launch`, `creator_fee_bps_in_force_curve`, `creator_fee_bps_in_force_pool`, `rent_prepaid_lamports`, `keeper_spent_lamports`; every `*_lamports` column of version 1 renamed `*_amount`. A `quote_tokens` table (`mint`, `symbol`, `decimals`, `kind`, `has_mint_authority`, `has_freeze_authority`, `graduated`, `last_price_in_sol`, `price_updated_at`) feeds the website.

Website, before signing a launch on a non-SOL pair:

- The pair, in words: "Priced in USDC" or "Priced in COIN (another pump.fun coin)".
- "All fees, rewards, team payouts and buybacks of this coin are in USDC" (or the quote coin's symbol).
- "To receive a payout in TOKEN a wallet needs a TOKEN account. Creating it costs about 0.002 SOL once, paid by the wallet's owner."
- The cost lines: inbox account rent, quote account rent, on a custom pair the 0.012 SOL prepayment for pump.fun's accounts, dev buy deposit in the quote token, network fee.
- Custom pair only: the seed the launch was quoted at, the range it will accept and when the quote expires; "Burn milestones and dev-token milestones are not available on this pair"; the creator fee rate chosen and the allowed range read live, with "This rate applies only while pump.fun keeps per-coin rates switched on. pump.fun can switch it off (the standard rate then applies: 0.30% on the curve, 0.05% on the pool today) or change it. pump.fun also takes 0.95% of every trade on the curve."; the keeper sentence of 5.5; and the warnings from the table above that apply.
- "Mayhem mode is not available."

## 6. Milestones: the trigger (used by F4 and F5)

Milestones exist on SOL and USDC coins only (5.2).

### 6.1 Unit

The reading is the coin's price in quote units times a fixed supply of 1,000,000,000 coins (`1_000_000_000_000_000` units), on both venues:

```
on the curve (curve not complete):  cap = virtual_quote_reserves * 1_000_000_000_000_000 / virtual_token_reserves
on the pool  (curve complete):      cap = effective_quote_reserves * 1_000_000_000_000_000 / pool_base_reserves
                                    effective_quote_reserves = pool quote account amount + Pool.virtual_quote_reserves (signed)
```

Computed in `u128`, saturated to `u64`.

The first draft used the live mint supply on the pool, as pump.fun's fee program does. That made burns lower the reading: the vault's own buybacks, expired dev-token epochs and pump.fun's boost burn (3.54% of supply in run r2) would each push the next milestone further away, and a coin read at 1.00x of a threshold on the curve could read 0.95x at the same price after graduation. With a fixed supply the milestone is a pure price trigger, the same on both venues, and it matches what the launch page prints ("N times the launch market cap"). The website shows the live-supply market cap as a separate display figure and labels the milestone figure "price x 1 billion coins".

`Vault.grad_cap` is the reading at which the curve completes, computed at binding from the curve's own reserves (the product of the virtual reserves is constant on the curve, and `virtual_token - real_token` is constant too):

```
vt_end   = virtual_token_reserves - real_token_reserves
vq_end   = virtual_quote_reserves * virtual_token_reserves / vt_end
grad_cap = vq_end * 1_000_000_000_000_000 / vt_end          // about 13.7 x seed: about 411 SOL, 58,783 USDC today
```

A dollar threshold would need a price oracle: a new dependency, a new trust assumption and a new way for milestones to stop. The design does not use one.

- A USDC-paired coin's reading is a dollar figure. "100k market cap" is exact for it: `threshold = 100_000_000_000`.
- A SOL coin's milestones are in SOL. The website writes "market cap of 600 SOL (about $X at today's price)", with the dollar figure marked as an estimate that moves with SOL. It must never print a bare dollar milestone for a SOL coin.

The launch form suggests the USDC pair to a creator who wants dollar milestones (decision D2).

### 6.2 Table rules

Set in `init_vault`, immutable afterwards whether or not the rules are locked:

- Quote kind 0 or 1.
- 0 to 8 milestones, thresholds strictly ascending and non-zero.
- Each `dev_release_bps <= 2_500` (`MAX_DEV_RELEASE_BPS`). `sum(dev_release_bps) <= 10_000`.
- `sum(reserve_release_bps) <= 10_000` (8.2).
- `confirm_secs` a multiple of 300, between 3,600 and 604,800; at least 21,600 (6 hours) when any `dev_release_bps` is non-zero. `intervals = confirm_secs / 300`.
- `dev_release_bps` must all be zero when the launch has no dev buy deposit.
- `reserve_bps` in either split must be zero when there are no milestones.
- At binding: `items[0].threshold >= 2 * seed` (`MilestoneBelowFloor`). The seed is about 1.07 times the launch market cap, so the first milestone is at least about 2.15 times it.
- At binding: every milestone with `dev_release_bps > 0` has `threshold * 2 >= grad_cap * 3` (at least 1.5 times the graduation market cap: about 617 SOL or 88,175 USDC today).

A table that fails a binding check makes the vault unbindable (5.2).

Why dev-token milestones sit above graduation. Review modelled the first draft (floor 2 x seed, all milestones in one window, no size cap): a creator with a 2 SOL dev buy whose own wallets buy about 12 SOL of the curve in the launch bundle holds nearly all of the eligible float, because the curve, the pool and the dev lock are excluded from weights. One hour of cranks at a real price fires every milestone, and a day later the whole "locked" allocation is liquid in the creator's wallets for a round trip of about 0.30 SOL. A dev-token milestone on the curve is a way to unlock, not a hurdle. Above graduation the creator must first bring the coin through its whole curve (about 85 SOL or 12,161 USDC from buyers who then hold the float) and then hold 1.5 times that price for six hours on a pool whose depth is real.

Why 1.5 times. pump.fun's boost vault can lift a fresh pool's market cap about 1.4x in one transaction, at a moment pump.fun chooses (1.6). A dev milestone closer than that to the graduation market cap could be fired by pump.fun alone. A completing buy can also carry the price well past the graduation cap for a moment (58,783 to 87,226 USDC in run S1); that is a spike, and the six-hour window handles it.

### 6.3 The crank

`observe_market` is permissionless and takes the vault **read-only**, so it never competes with collects and buybacks for the vault's write lock.

Accounts: `vault`, `milestones` (mut), `mint`, `bonding_curve`, the instructions sysvar, and when the curve is complete `pool`, `pool_base_token_account`, `pool_quote_token_account`.

Checks: vault active; curve address derived; pool must be `canonical_pool(mint, vault.quote_mint)` and its two token accounts must be the ones stored in the pool; reserves non-zero. The instruction must be called at the top level of the transaction (stack height 1), and every other instruction in the transaction must belong to the compute budget program (`ObserveNotAlone`). A buy, a reading and a sell can then never share a transaction. They can still share a bundle; the rule only makes the sandwich need a bundle and a tip. It is not the defence.

Venue: the curve while `complete` is false, the pool once it is true. Between completion and migration there is no venue and the instruction fails with `MarketUnavailable`.

Depth: virtual quote reserves on the curve, effective quote reserves on the pool.

Constants (the test build shortens them, like the reward time locks):

| Name | Production | Test build |
|---|---|---|
| `INTERVAL_SECS` | 300 | 2 |
| `PAIR_MIN_SLOTS` | 25 (about 10 s) | 2 |
| `MAX_BAD_DIVISOR` | 10 (`max_bad = N / 10`) | 10 |
| `need_good` | `N - 2 * (N / 10)` | same |
| `REARM_COOLDOWN_SECS` | 900 | 2 |
| `confirm_secs` floor, without / with dev shares | 3,600 / 21,600 | 24 / 24 (N = 12) |
| `MIN_CONFIRM_SLOTS` | `confirm_secs * 2` slots | 24 slots |
| `MAX_SAMPLE_AGE_SLOTS` | 864,000 (about 4 days) | 2,000 |

`N = intervals`. Examples: 1 hour gives N = 12, `max_bad` 1, `need_good` 10. 6 hours: 72, 7, 58. 7 days: 2,016, 201, 1,614.

Logic, with `m = items[next]`, `T = m.threshold`:

```
read cap, depth, on_pool; push into the ring; last_reading_ts = now; emit MarketObserved
if next == count or ready: return

ok = cap >= T and depth >= vault.seed and (m.dev_release_bps == 0 or on_pool)

if !window_open:
    can_arm = ok and now - last_disarm_ts >= REARM_COOLDOWN_SECS
    if m.dev_release_bps > 0:
        can_arm = can_arm and vault.graduated and vault.dev_buy_done
                  and vault.sample_periods_revealed >= 1
                  and slot - vault.last_revealed_end_slot <= MAX_SAMPLE_AGE_SLOTS
    if can_arm:
        window_open = true; window_start_ts = now; window_start_slot = slot
        good = 0; bad = 0; cur_idx = 0; cur_bad = false
        cur_first_ok_slot = slot; cur_last_ok_slot = slot; cur_min = cap
        emit MilestoneArmed
    return

idx = min((now - window_start_ts) / INTERVAL_SECS, N)
if idx > cur_idx:                                  // close the interval the last reading was in
    if !cur_bad and cur_first_ok_slot != 0 and cur_last_ok_slot - cur_first_ok_slot >= PAIR_MIN_SLOTS:
        good += 1
    cur_idx = idx; cur_bad = false; cur_first_ok_slot = 0; cur_last_ok_slot = 0; cur_min = u64::MAX
    // intervals in between had no reading: neither good nor bad
if idx < N:                                        // fold this reading into the current interval
    cur_min = min(cur_min, cap)
    if ok:
        if cur_first_ok_slot == 0: cur_first_ok_slot = slot
        cur_last_ok_slot = slot
    else if !cur_bad:
        cur_bad = true; bad += 1

else:                                              // the window's time is over
    if now - (window_start_ts + N * INTERVAL_SECS) > INTERVAL_SECS:
        window_open = false; emit MilestoneDisarmed(reason = expired); return      // no cooldown
    cur_min = min(cur_min, cap)
    if !ok and !cur_bad: cur_bad = true; bad += 1  // judged like one more interval

if bad > N / 10:
    window_open = false; last_disarm_ts = now; emit MilestoneDisarmed(reason = below); return
if good + (N - idx) < need_good:
    window_open = false; emit MilestoneDisarmed(reason = unwatched); return        // no cooldown
if idx == N and ok and slot - window_start_slot >= MIN_CONFIRM_SLOTS:
    ready = true; emit MilestoneConfirmed { index: next, good, bad }
```

In words. The window is cut into 5-minute intervals. An interval is **bad** as soon as anyone lands one reading below the threshold in it (or with depth under the seed), and nothing later in that interval can undo that. An interval is **good** when it has no such reading and has two readings at or above the threshold at least 25 slots apart. An interval with fewer readings is neither. The milestone is confirmed when the whole window has passed with at least 80% good intervals and at most 10% bad ones. More than 10% bad disarms it with a 15-minute cooldown. Too few good ones left to reach 80% disarms it without a cooldown.

`fire_milestone` is permissionless. Accounts: `vault` (mut), `milestones` (mut). It requires `ready`, applies 6.4 to milestone `next` only, then sets `ready = false`, `window_open = false`, `next += 1`. **One milestone per window.** The next milestone needs its own full window, even when the price is already above its threshold.

### 6.4 Firing

For the fired milestone `k`, once, never undone:

1. `items[k].fired_at`, `fired_slot`, `window_start_slot_at_fire`, `good_at_fire`, `bad_at_fire` are written; `next = k + 1`.
2. F4: `reserve_cum_bps += reserve_release_bps` (set to 10,000 when `k` is the last milestone), and the reserve bucket is brought down to its new target (8.2).
3. F5: `alloc_k` (8.3) is added to `dev_dist_pending_tokens`. The dev buy is always done by then (6.3, 8.3).
4. `MilestoneFired { mint, index, threshold, window_start_ts, window_start_slot, good, bad, fired_at, reserve_released, dev_tokens_released }`.

### 6.5 How much this resists, honestly

What a milestone means, exactly: **over the confirmation window, at least 80% of the 5-minute intervals had two cranked readings at or above the threshold and none below, and at most 10% had a reading below.** It does not mean the price was there at every moment. The website uses this wording (6.6).

Trade fees do not protect the trigger. One faked reading costs 0.01% to 0.6% of depth through a multi-hop route, and nothing returns to the vault (1.4). The defences are, in order of weight:

1. **Honest readings.** One reading at the true price inside an interval makes that interval bad, whatever else is in it and whoever sent it. An attacker cannot crowd it out with their own readings, and cannot fix the interval afterwards. When the true price is below the threshold, honest readings in more than 10% of intervals end the window.
2. **Time.** The window is at least 1 hour, at least 6 hours for dev tokens, and needs 2 separate readings in 80% of its intervals: at least 20 readings an hour, 116 for 6 hours.
3. **No single transaction.** A reading cannot share a transaction with a trade.
4. **Limits on what a firing can do** (6.2, 8.3): one milestone per window, at most 25% of the dev tokens, dev tokens only after graduation at 1.5 times the graduation market cap, then a 24-hour delay and a guardian veto before any token moves.

What it does not stop, with the cost:

| Attack | Needs | Cost |
|---|---|---|
| **Fake the window while nobody else lands a reading.** Sandwich two readings in each of 80% of the intervals, by bundle. | Capital of about 41% of depth to fake 2x (12% for 1.25x), not at risk. No honest reading in more than 10% of intervals. | Outsider, multi-hop: 116 sandwiches for a 6-hour window, each 0.04% of depth net for 2x (0.22% gross, 0.58% in the lowest pool tier). About 5% of depth net for 2x, about 1.4% for 1.25x: roughly 4 SOL and 1.2 SOL on an 89 SOL pool. Direct sandwiches cost a creator insider even less per unit of fee: review's model has a creator with a 100% creator share paying 23% of an outsider's fee cost, 7% when they also hold 90% of the LP. Either way the cost is small against a 25% tranche of a dev lock. |
| **Really push the price above the threshold and hold it for the window.** | The same capital, at risk for the whole window. | One round trip (0.04% to 1% of depth) plus whatever others sell into the raised price. If nobody sells, it is cheap. The program cannot tell this from the real thing: the price was there. |
| **Keep honest cranks out of blocks.** `observe_market` write-locks the milestones account, and Solana caps the compute one writable account can take per block. An attacker could fill that with their own maximum-compute transactions and outbid a keeper that pays a fixed fee. | Priority fees on the order of 0.4 SOL an hour plus the bid, for the whole window. | Not run on a validator: plausible, not proven. If it works, the first row applies. The keeper must escalate its fee and alert (6.6). |
| **Block a true milestone.** Land a reading below the threshold in more than 10% of the intervals: 2 dips for a 1-hour window, 8 for 6 hours, 202 for 7 days. Each dip is sell, observe, buy back, as a bundle or across a few slots. | Coins to sell, or capital. | A small round trip per dip when the price is near the threshold (about 2.5% of the amount moved), growing as the price rises above it. The first draft reset on any single dip, so one dip a week blocked a 7-day window; now it takes 202. An ordinary one-slot wick no longer resets anything. |
| **pump.fun spends the boost vault.** | pump.fun's `boost_authority`. | Nothing. It lifts the market cap up to about 1.4x for good, so the window then confirms it honestly. Dev milestones are placed beyond its reach from the graduation price (6.2); reserve milestones are not, and the website says pump.fun's buy can trigger one. |

Who gains from a false or cheap firing:

- F5: **whoever dominates the eligible float**, which is often the creator's own wallets or early snipers, because the curve, the pool and the dev lock do not count. They receive most of the released tranche. The first draft said the creator loses; that was wrong. Everyone else is diluted by tokens they were told were locked.
- F4: whoever benefits from the burn coming earlier. Nobody takes vault money.

Who gains from blocking a true firing: a wallet that bought recently and wants the window to open later so that its balance counts in the lookback (7.3); anyone who prefers the dev tokens to stay locked; a rival. The first draft said nobody; that was wrong too.

A backstop outside the program, for F5 only: the dev-token epoch of a fired milestone is posted by the rewards authority. The keeper flags a firing when, during its window, its own cranks failed to land for more than one interval or its own off-chain readings were below the threshold in more than 10% of intervals. A flagged tranche is not posted until a person has looked (decision D20). The tokens stay locked in the meantime; they cannot go anywhere else.

### 6.6 Keeper, database, website

Keeper task `milestones`. These are requirements, not options:

- For every vault with unfired milestones, read the market cap off chain each minute; when it is at or above the next threshold, and the arming conditions hold, send `observe_market`.
- While a window is open, send `observe_market` at a random delay of 40 to 80 seconds, drawn fresh each time from a cryptographic random source, so every interval gets several readings at moments nobody else can predict. A 6-hour window costs about 360 transactions, a 7-day window about 10,000 (about 0.05 SOL at the base fee).
- When its own off-chain reading is below the threshold during an open window: send at once, and if the transaction has not landed within 2 slots, resend with the priority fee doubled, up to a configured ceiling (default 0.01 SOL per transaction).
- Alert when none of its cranks has landed for more than one interval (300 s) during an open window, and flag the window (6.5).
- When `ready` is set, send `fire_milestone`.

Database: `milestones` (`mint`, `idx`, `threshold`, `reserve_release_bps`, `dev_release_bps`, `fired_at`, `fired_slot`, `good_at_fire`, `bad_at_fire`, `fire_signature`, `flagged`), `milestone_windows` (`mint`, `idx`, `armed_at`, `armed_slot`, `closed_at`, `outcome` of `fired`, `below`, `unwatched`, `good`, `bad`, `keeper_missed_intervals`), and `market_observations` (`mint`, `slot`, `ts`, `market_cap`, `depth`, `on_pool`, `signature`, `sender`).

Website, before signing: the table, each row as "When cranked readings of the price x 1 billion coins stay at or above N UNIT across H hours (at least 80% of 5-minute checks at or above, at most 10% below): release B% of the burn reserve / release D% of the dev tokens to eligible holders", with the multiple of the launch market cap and of the graduation market cap next to each threshold. Also: "Readings are sent by this site's keeper and by anyone who wants to. A reading can be faked for a moment; a milestone needs hours of them." and "pump.fun holds a reserve for each graduated coin and may use it to buy and burn the coin. That can lift the price by up to about 40% and can trigger a burn milestone." On the coin page: current reading in the same unit, the live-supply market cap, the boost vault balance, the armed window with its progress (good, bad and remaining intervals), and every past arming with its outcome.

Failure modes:

| Case | What happens |
|---|---|
| Keeper down, nobody cranks | No milestone fires. Nothing is lost; it fires when someone cranks through a full window. |
| Keeper misses more than 20% of the intervals of a window | The window is disarmed as unwatched and can re-arm at once. |
| Curve complete, not migrated | No readings. Those intervals are empty; a long gap disarms the window as unwatched. |
| pump.fun changes the curve or pool layout | Readings fail or are wrong. See trust table: upgrade authority and pump.fun. |
| PumpSwap disables buys (run r2) | Sells still work, so the price can only fall; readings continue and are true. Buybacks stop until buys are enabled. |
| Price sits exactly at the threshold | Intervals turn bad and windows close. It fires when the price holds above. |

## 7. F2: loyalty-weighted holder rewards

### 7.1 What can and cannot be on chain

The program cannot see how long a wallet has held a coin. It keeps no per-holder state and cannot read history. As in version 1 the merkle root comes from the rewards authority and the program only guarantees that an epoch never pays more than its total, never pays a leaf twice, waits out the challenge delay, can be vetoed by the guardian and takes at most half the bucket.

What version 2 adds on chain is small and checkable:

- The vault's weighting rule (`loyalty_mode`, `loyalty_boost_bps`, `loyalty_lookback_secs`) is stored, emitted and locked with the other rules. Anyone can see which rule an epoch was supposed to follow.
- The sample slots are fixed before the period by a commitment on chain and revealed after it.
- Every epoch stores the hash of a published file from which the root can be recomputed.

### 7.2 Sampling periods

```
commit_samples(commitment: [u8; 32], period_slots: u64)       rewards authority only
  require vault.sample_commitment == 0
  require MIN_SAMPLE_PERIOD_SLOTS <= period_slots <= MAX_SAMPLE_PERIOD_SLOTS      // 9_000 (about 1 h) ..= 432_000 (about 2 days)
  store commitment, period_slots, start_slot = current slot; index += 1
  emit SamplesCommitted { index, commitment, start_slot, period_slots }

reveal_samples(seed: [u8; 32])                                 rewards authority only
  require slot >= start_slot + period_slots
  require keccak(seed || vault || index u64 LE) == sample_commitment
  clear the commitment; sample_periods_revealed += 1; last_revealed_end_slot = start_slot + period_slots
  emit SamplesRevealed { index, seed, start_slot, period_slots }

abandon_samples()                                              guardian at any time; rewards authority after a grace
  require vault.sample_commitment != 0
  require signer == guardian
       || (signer == rewards authority && slot >= start_slot + 2 * period_slots)
  clear the commitment                                         // index stays used; nothing counts as revealed
  emit SamplesAbandoned { index, start_slot, period_slots, by }
```

`roll_samples(seed, next_commitment, next_period_slots)` reveals and commits in one instruction.

`abandon_samples` exists because of a review finding: with only commit and reveal, one lost seed, or one garbage commitment from a stolen rewards key, would stop loyalty rewards for that coin for ever, and on a locked vault nothing could repair it. Now a period that cannot be revealed is abandoned and the next one starts. An abandoned period has no samples: the epoch file lists it as unusable and no window may use it. The rewards authority must wait one extra period, so it cannot abandon a period merely because it dislikes the sample slots without the delay being visible on chain; the guardian, which can only cancel, may abandon at once.

Seeds are derived, never stored as the only copy: `seed = HMAC-SHA256(master_secret, "bop-sample-seed" || vault || index u64 LE)`. The master secret lives with the rewards key. A database restored from an old backup recomputes every seed.

A stolen rewards key could still commit garbage on every vault. It costs each vault at most one abandoned period (up to 2 days of samples, so one fee epoch is delayed), each commit is a public event, and the keeper's watcher alerts on any `SamplesCommitted` whose commitment it did not produce, so the guardian can abandon at once and the key can be replaced.

Sample slots of a period, for `M = 8` samples:

```
stratum = period_slots / M
target_i = start_slot + i * stratum + (u64 LE of keccak(seed || i u8)[0..8] mod stratum)        i = 0..M-1
```

The keeper reads every token account of the coin as close after `target_i` as it can (one `getProgramAccounts` with `minContextSlot = target_i`), sums the accounts per owner, drops every owner under `min_eligible_balance` or not eligible before anything is stored, and records the slot the RPC answered at. A sample taken more than 150 slots late is marked late in the published file.

Nobody but the rewards authority knows the targets before the reveal, and it cannot move them afterwards.

The first period of a vault is committed in the launch flow's follow-up by the keeper, within a minute of binding. Until one period has been revealed there are no usable samples: no loyalty epoch can be posted (`post_rewards_epoch` fails with `SamplesNotRevealed` on a `loyalty_mode = 1` vault) and no dev-token milestone can arm (6.3). That a particular window contains samples is checked by the keeper and by anyone who rebuilds the epoch file, not by the program.

### 7.3 The weight

Eligibility is version 1's, with two additions. A wallet is in a sample when it owns token accounts of the coin whose balances sum to at least `min_eligible_balance`, and it is not: the bonding curve, the pool, the vault, the inbox, the dev lock, a burn address, a configured exclusion, **any inbox PDA of this program** (they are system-owned, so the next test does not catch them, and they cannot spend SOL they are paid, 5.5), or an owner that is program-owned or executable.

`min_eligible_balance` is a rule, stored and locked with the others: between 10,000 and 1,000,000 coins (0.001% to 0.1% of the supply; default 10,000 coins). It may be zero only on a vault with `loyalty_mode = 0` and no dev shares. It bounds every sample: at most 100,000 wallets can each hold 0.001% of the supply, so a sample never has more than 100,000 entries and no cap or truncation rule is needed. Without it, 100,000 one-unit accounts (about 207 SOL of reclaimable rent) would have added 5.6 to 24 million entries to each epoch file.

Program-owned wallets (multisigs, LP positions, lending vaults) are not eligible. The website says "eligible holders", never "all holders" (10.4).

For a fee epoch the window is every sample of the revealed periods since the previous epoch was cut (at least 8, so at least one full period). For a dev-token epoch the window is the samples in the lookback that ends at the slot the milestone's window opened (`window_start_slot`), so buying after a milestone arms earns nothing. **A window with no samples cannot be posted.** For dev tokens that cannot happen: a dev milestone arms only after a period has been revealed, and not more than about 4 days before (6.3).

Per wallet `h`, with `bal_h(s)` its eligible balance at sample `s` (zero when it held less than the minimum or was not eligible):

```
avg_h   = sum over window samples of bal_h(s) / number of window samples
floor_h = min over lookback samples of bal_h(s)
          lookback = samples in the last loyalty_lookback_secs before the window's end
                     (every sample since the vault's first one when the coin is younger),
                     and always at least every sample of the window
weight_h = avg_h * 10_000 + floor_h * loyalty_boost_bps
```

- `floor_h` is the amount the wallet held without interruption through the lookback. The lookback always contains the window, so `floor_h <= avg_h` and `weight_h <= avg_h * (10_000 + boost)`. With the cap `loyalty_boost_bps <= 10_000` nobody is weighted more than twice their average balance.
- A wallet that buys just before one sample and sells after it gets one eighth of that balance in `avg` and nothing in `floor`. Each such round trip costs about 2.5% in trade fees when done directly.
- Splitting a balance over many wallets gains nothing: both terms are linear in the balance, and pieces under the minimum count for nothing.
- Moving coins to a new wallet resets `floor` for the new wallet.

`loyalty_mode = 0`: weight = balance at one sample. For a fee epoch it is version 1's single snapshot at the cut; a vault in mode 0 without dev shares has no sampling periods at all. For a dev-token epoch it is **the last sample taken before `window_start_slot`**, never one after the firing: an armed window's progress is public, and a snapshot after it would be the buy-before-snapshot pattern F2 exists to stop. Vaults with dev shares are sampled in both modes.

Shares of a fee epoch: `share_h = cut * weight_h / sum(weights)`, rounded down, remainder left in the bucket. The accrual rules of version 1 stay (below the minimum leaf a wallet accrues; an accrual is forfeited when the wallet's weight for the window is zero).

Shares of a dev-token epoch: the whole tranche must be handed out and there must be no dust leaves.

```
min_leaf = max(total / 10_000, 1)                       // DEV_MIN_LEAF_DIVISOR; checked on chain in post_dev_epoch
repeat:
    share_h = total * weight_h / sum(weights)           rounded down
    drop every wallet with share_h < min_leaf (set its weight to zero)
until no wallet was dropped
largest-remainder: give one unit each to the wallets with the largest remainders,
    ties broken by wallet address ascending, until the shares sum to total
```

At most 10,000 leaves per dev epoch. A dropped wallet's weight is redistributed to the others; it gets nothing from that tranche and accrues nothing. The loop only ever removes wallets, so it ends.

### 7.4 What is trusted

| Thing | Trusted party | Can anyone check it |
|---|---|---|
| Balances at the sample slots are what the sample files say | rewards authority (keeper) | Yes with an archive RPC or an indexer: the slots are public after the reveal. Not from an ordinary RPC. |
| The seed stayed secret during the period | rewards authority | No. An operator who leaks it lets someone time the samples. |
| The file's weights, shares and root follow the rule | nobody: recomputable from the epoch file and the sample files | Yes, with `@bop/sdk` `verifyEpochFile` |
| The root on chain is the file's root | nobody | Yes: `commitment` and `merkle_root` are in the epoch account |
| Samples were taken at all (keeper was up) | rewards authority | Yes: missing samples and abandoned periods are visible. Fewer than 8 samples in a fee window means no epoch is posted for it. |

### 7.5 The published files

Two kinds, both served by the keeper's API at stable paths and stored in the database.

**Sample file**, one per sample: a binary file of 40-byte records `(wallet 32 bytes, balance u64 LE)`, sorted by wallet, at most 100,000 records (4 MB). Its **sample root** is the merkle root over `keccak(0x00 || wallet || balance u64 LE)` in file order, built like the reward tree.

**Epoch file**, one per epoch: canonical JSON (keys sorted, integers as decimal strings), `commitment = keccak256(bytes)`, stored on chain in the epoch account. Contents: program id, vault, mint, epoch address and id, asset, `loyalty_mode`, `loyalty_boost_bps`, `loyalty_lookback_secs`, `min_eligible_balance`, the bucket and the cut (or the tranche and its milestone), the minimum leaf; for each sampling period touched its index, whether it was revealed or abandoned, seed, start slot, length and the eight target and actual slots; the exclusion list; for each sample used its slot, record count, sample root and file path; which samples form the window and the lookback; per wallet with a non-zero weight `avg`, `floor`, `weight`, accrual before, share, payment, accrual after; the ordered leaves; the merkle root.

The epoch file therefore holds one line per paid wallet, not one per wallet per sample. For 20,000 holders and a 7-day lookback that is 20,000 entries instead of 1.1 million. `verifyEpochFile` fetches the sample files named, checks each against its root, and recomputes everything else.

### 7.6 Instructions, events, lock, keeper, database, website

Instructions: `commit_samples`, `reveal_samples`, `roll_samples`, `abandon_samples` (above). `post_rewards_epoch` gains `commitment: [u8; 32]` and, for a token quote, `min_leaf_amount`; it stores `weighting = vault.loyalty_mode`.

Events: `SamplesCommitted`, `SamplesRevealed`, `SamplesAbandoned`, `RewardsEpochPosted` (+ `commitment`, `weighting`, `asset`).

Limits: boost 0 to 10,000 bps; lookback 86,400 to 2,592,000 seconds; minimum balance as in 7.3; period 9,000 to 432,000 slots; the epoch limits of version 1.

Lock: the four loyalty settings are rules. Locked, they can never change.

Keeper: a `sampling` task commits and rolls periods for every active vault that has a holder share in either split or an unfired dev milestone, takes the samples, writes the sample files. It abandons (as rewards authority, after the grace) a period it cannot reveal and alerts. The `rewards` task builds the window, computes weights, writes the epoch file, posts the epoch with its hash. If it missed samples it waits for a full window instead of posting on fewer. A watcher alerts on any `SamplesCommitted` the keeper did not send.

Database: `sample_periods` (`mint`, `idx`, `commitment`, `start_slot`, `period_slots`, `status` of `open`, `revealed`, `abandoned`, `commit_signature`, `close_signature`; the seed is derived, not stored), `samples` (`mint`, `period_idx`, `i`, `target_slot`, `actual_slot`, `late`, `wallets`, `root`, `body` BYTEA: the sample file), `epoch_files` (`mint`, `asset`, `epoch_id`, `commitment`, `body` JSONB), and `reward_claims` gains `asset`, `weight`, `avg_balance`, `floor_balance`. There is no per-wallet-per-sample row table. Sample files older than the longest lookback plus the longest claim window are moved to cold storage, not deleted.

Website, before signing a launch: "Holder rewards are weighted by time held. A wallet's weight is its average balance over the period plus up to B% extra for coins it has held without a break for D days. Wallets holding fewer than M coins, and wallets owned by programs (multisigs, liquidity positions, lending), receive nothing." And always: "Weights are computed by the platform from public balance samples. The program cannot check them; it enforces a 24 hour delay and an independent veto before any payout." On the coin page a holder sees their own `avg`, `floor`, weight and share for each epoch and a link to the epoch file.

Failure modes:

| Case | What happens |
|---|---|
| Keeper misses samples | That window has no epoch. Fees stay in the bucket for the next one. |
| Rewards authority posts a wrong root | 24 h challenge delay, guardian veto, at most half the bucket, as v1. The file mismatch is public. |
| Seed lost, or a garbage commitment | `abandon_samples`, then a new period. One period of samples is lost; nothing else. |
| Rewards authority never reveals and never abandons | The guardian abandons. Replacing the authority takes the 48 h time lock; the new key can abandon and commit. |
| Dust accounts by the hundred thousand | Not sampled (under the minimum balance). |
| Coin has more than 64,000 payable holders | The largest 64,000 payable leaves are paid; the rest accrue, as v1. |

## 8. F3, F4, F5

### 8.1 F3: team payout split

Rules:

- `team`: 1 to 8 members, each a wallet and basis points; the basis points sum to 10,000; no duplicate wallet; no zero key; no member may be the inbox, the vault, the mint or a program id passed to the instruction.
- At `init_vault` and `update_rules` the member wallets are passed as remaining accounts in order, and the program refuses a wallet whose account is executable.
- The team shares the **creator share** of each split. A split with `creator_bps = 0` pays the team nothing.

Booking (in `allocate`), with `c` the creator share of the fresh income:

```
credit_i = c * team[i].bps / 10_000        rounded down, added to team_owed[i]
booked creator share = sum(credit_i)
```

The few units lost to rounding are not booked. They stay on the inbox and are part of the next call's income, as with the other buckets in version 1. Nothing is lost or double counted.

Payout: `pay_team_member(index, create_if_missing)`, permissionless, replaces `pay_creator`.

| | SOL coin | Token quote |
|---|---|---|
| Accounts | vault, inbox, member wallet (must equal `team[index].wallet`), system program | payer, vault, inbox, inbox quote account, quote mint, member wallet, member's associated token account, token program, associated token program, system program |
| Pays | `team_owed[index]`, whole | same |
| Checks | active; amount > 0; solvent after | same; when the token account is missing: created at the payer's cost if `create_if_missing`, otherwise `RecipientAccountMissing` |

The keeper always passes `create_if_missing = false` (5.5). A member creates their token account once, from the website or any wallet; after that the keeper pays them. A member who closes the account simply stops being paid by the keeper until they recreate it; the amount stays owed.

A wallet that cannot receive:

| Wallet | SOL coin | Token quote |
|---|---|---|
| Never funded, and the amount is under the rent-exempt minimum | The transfer fails. The amount stays owed and is paid once it is large enough. | Not applicable. |
| No token account | Not applicable | Stays owed until the member, or anyone willing to pay the rent, creates it. |
| Executable account | Refused when the list is set. | Refused when the list is set. |
| Owned by a program | The transfer succeeds. Whether the program can move the lamports is the member's concern. | Paid into its associated token account once that exists; same remark. |
| Token account frozen | Not applicable | That member's payout fails until unfrozen. |

One member's failure never blocks another: each has their own balance and their own instruction.

Changing the list while the rules are not locked (`update_rules` carries the list):

- Basis points may change freely. They apply to fees booked afterwards.
- A slot whose wallet changes, or that is removed, must have `team_owed == 0`. The authority cannot redirect money already credited to someone else. To clear a slot whose member has no token account the authority pays with `create_if_missing = true` at its own cost.
- A member who cannot be paid (frozen token account) therefore keeps their slot. The authority can set that member's basis points to zero for the future.
- Once locked, the list and the basis points never change.

Events: `TeamUpdated { mint, members, bps }` (inside `RulesUpdated`), `TeamMemberPaid { mint, index, wallet, amount }`. `FeesCollected.to_creator` is the booked sum.

Keeper: `payout` task pays each member above a threshold of `seed / 3_000` whose receiving account exists, within the coin's budget (5.5).

Database: `team_members` (`mint`, `idx`, `wallet`, `bps`, `owed`, `total_paid`, `has_quote_account`).

Website, before signing: the list of wallets and percentages, "of the creator share (C% on the curve, C'% after graduation)", and whether the list is locked. If not locked: "The creator can change these percentages for future fees. Fees already credited to a wallet cannot be taken back." On a non-SOL pair, per member: whether its token account exists, and a button to create it.

### 8.2 F4: burn milestones

SOL and USDC coins only.

Rules: `reserve_bps` in each split fills the reserve. Each milestone has `reserve_release_bps`, a share of **all reserve fees the coin ever books, before and after the milestone fires**; the shares sum to at most 10,000 and the last milestone releases whatever is left. `reserve_deadline_ts` is mandatory when either split has a reserve share.

The first draft released a share of the reserve as it stood at firing. A milestone fired early then burned almost nothing, while the launch page promised "a share is used to buy and burn". Releases are now cumulative.

Booking (in `allocate`), with `r` the reserve share of the fresh income:

```
cum = vault.reserve_cum_bps
if vault.detached_at != 0 or now >= reserve_deadline_ts: cum = 10_000
to_buyback = r * cum / 10_000
buyback_amount += to_buyback;  reserve_amount += r - to_buyback
total_reserve_booked += r;     total_reserve_released += to_buyback
```

Firing milestone `k` (6.4):

```
reserve_cum_bps = (k is the last milestone) ? 10_000 : reserve_cum_bps + reserve_release_bps[k]
target  = total_reserve_booked * (10_000 - reserve_cum_bps) / 10_000        // what may stay in the reserve
release = reserve_amount saturating_sub target
reserve_amount -= release; buyback_amount += release; total_reserve_released += release
```

So once milestones with a cumulative share of 40% have fired, 40% of every reserve fee already booked has gone to the buyback bucket and 40% of every later one goes there directly.

`release_reserve` (permissionless) sets `reserve_cum_bps = 10_000` and moves the whole reserve to the buyback bucket when the deadline has passed or the vault is detached (4.5).

The burn itself is the normal buyback: same crank, same impact cap, same floor, same interval. A large release is therefore burned in steps, not in one trade. This is on purpose: one large, publicly scheduled market buy would be the most sandwichable transaction the vault could make (see also the impact cap of 5.3).

The deadline:

- `init_vault`: `created_at + 7 days <= reserve_deadline_ts <= created_at + 730 days` when either split has a reserve share; zero otherwise.
- `update_rules`, while unlocked: a stored deadline can stay as it is, or move **earlier**, to a time at least 7 days after **now**. It can never move later, be removed, or be set in the past. If none is stored and the new splits introduce a reserve share, one must be given, between 7 and 730 days from now.
- So the money set aside can never be stranded, and the creator cannot dump the reserve into buybacks at a moment of their choosing with less than 7 days' notice on chain.

Limits: `reserve_bps` up to 10,000.

Lock: `reserve_bps` (part of the splits) and `reserve_deadline_ts` are rules. The milestone table is immutable regardless (6.2).

Events: `ReserveReleased { mint, amount, reason: milestone index | deadline | detached, reserve_cum_bps, reserve_left }`.

Keeper: nothing new; `milestones` fires, `buyback` burns. It sends `release_reserve` when the deadline passes.

Database: `coins.reserve_amount`, `coins.reserve_cum_bps`, `coins.reserve_deadline`, `coins.total_reserve_booked`, `coins.total_reserve_released`; the release is on the `milestones` row.

Website, before signing: "R% of fees are set aside. When a milestone is confirmed, its share of everything set aside so far, and of everything set aside later, is used to buy and burn the coin, in small steps." and "Anything not released by DATE is used to buy and burn the coin anyway." When the rules are not locked, add: "The creator can still change R and can bring DATE forward, with at least 7 days' notice."

Failure modes: none that strands money. A milestone never reached is covered by the deadline; a detached vault by `release_reserve`.

### 8.3 F5: dev vault milestones

SOL and USDC coins only. This feature was narrowed after review (6.2, 15). What remains: **after the coin has graduated, each time its price holds a milestone for at least six hours, up to a quarter of the locked dev tokens is distributed to eligible holders.**

The dev buy is the binding. On a vault with `dev_has_shares`:

- `activate` fails with `DevBuyRequired`. The vault can bind only through `dev_buy`.
- `dev_buy` requires `BondingCurve.real_quote_reserves == 0` (`DevBuyNotFirst`): it is the first trade on the curve. The SDK's launch puts it in the same transaction as `create_v2`. A launcher who creates the coin without it and lets someone else buy first can never bind that vault; `close_unbound_vault` returns the deposit.
- `cancel_dev_buy` fails with `DevBuyRequired`. An unbound vault is closed instead; a bound one has already bought.
- `dev_buy` takes `max_tokens_out` (0 = no maximum) next to `min_tokens_out`, so the launcher fixes the share of the supply the dev buy may take.

So a vault that shows a dev-token table is either unbound (the coin page says "not active", and nothing is promised) or holds the tokens, bought at the launch price. The first draft let the launcher deposit, launch, and cancel or postpone the buy after buyers had arrived.

How the amount per milestone is fixed. `dev_release_bps` of each milestone is set at launch and immutable, at most 2,500 each. When `dev_buy` runs and locks `L = dev_locked_tokens`:

```
alloc_k           = L * dev_release_bps[k] / 10_000        rounded down
holder_alloc      = sum(alloc_k)                           stored as dev_holder_alloc_tokens
creator_portion   = L - holder_alloc
```

The rounding remainder (at most 8 smallest units) is part of the creator portion.

Vesting of the rest. The holder allocation is carved out at the dev buy and never vests to the creator. Version 1's cliff and linear vesting apply to `creator_portion` only:

```
dev_vested(now) = vesting formula of v1 applied to creator_portion
release_dev_tokens pays dev_vested(now) - dev_released_tokens to creator_wallet
```

"Instead of vesting" is `sum(dev_release_bps) = 10_000`, which needs at least four milestones. "Alongside" is anything less.

How holders receive the tokens. A fired milestone adds `alloc_k` to `dev_dist_pending_tokens`. The rewards authority then posts a dev-token epoch:

```
post_dev_epoch(merkle_root, total_tokens, num_leaves, min_leaf_amount, claim_window_secs, commitment, milestone_index)
  rewards authority only
  require total_tokens > 0 and total_tokens <= dev_dist_pending_tokens
  require min_leaf_amount >= max(total_tokens / 10_000, 1) and num_leaves <= 10_000
  require now - last_dev_epoch_posted_at >= REWARDS_CLAIM_DELAY_SECS       // one per delay
  claim window between the platform minimum and 365 days, as fee epochs
  pending -= total; reserved += total; create DevEpoch with claim_start = now + REWARDS_CLAIM_DELAY_SECS
```

| Instruction | Who | Effect |
|---|---|---|
| `claim_dev_tokens(index, amount, proof, create_if_missing)` | anyone; tokens go to the holder in the leaf | Accounts: payer, vault, inbox, mint, dev lock account, dev epoch, holder, holder's associated token account for the coin, Token-2022, associated token program, system program. Checks as `claim_reward`, plus `amount >= min_leaf_amount`. Missing token account: created at the payer's cost if `create_if_missing`, otherwise `RecipientAccountMissing`. `transfer_checked` from the dev lock account signed by the inbox. `reserved -= amount; claimed += amount`. |
| `expire_dev_epoch` | anyone, after expiry | Unclaimed tokens are **burned** from the dev lock account. `reserved -= unclaimed; burned += unclaimed; total_tokens_burned += unclaimed`. Epoch rent returns to its payer. |
| `cancel_dev_epoch` | guardian, before the epoch expires | Unclaimed tokens go back to `dev_dist_pending_tokens` and to the pending amount of the epoch's own milestone. Epoch closed. After expiry it fails with `EpochExpired`: only `expire_dev_epoch` applies and the tokens burn. |

Same delay, same veto, same one-epoch-per-delay rate limit as fee rewards. The per-epoch cap differs: a fee epoch may take at most half the bucket; a dev-token epoch names one fired milestone and may take at most what that milestone released and no epoch holds yet (`Milestones.dev_pending[index]`, credited by `fire_milestone`, debited by `post_dev_epoch`, credited back by `cancel_dev_epoch`). A milestone without a dev share cannot be named (`DevEpochAboveTranche`). With at most 25% per milestone, that is at most a quarter of the dev lock per epoch however many milestones have fired without an epoch (decision D5), and the on-chain record ties every epoch to the tranche it pays.

The weights are those of 7.3 over the lookback that ends when the milestone's window opened; with `loyalty_mode = 0`, the last sample before the window opened. Balances acquired after arming never count, in either mode. Leaves below one ten-thousandth of the tranche do not exist (7.3).

Claims. Anyone may submit a claim. The keeper submits them with `create_if_missing = false`, for holders whose coin account exists; that costs it a network fee per claim, at most 10,000 claims per tranche, and never rent. A holder who closed their coin account after the snapshot claims for themselves from the website and pays the rent. (The first draft had the keeper re-create closed accounts: a sybil could have farmed about 0.002 SOL per leaf, up to 132 SOL per epoch.)

Unclaimed: burned at expiry. They do not return to the lock, do not go to the creator and do not roll into the next milestone.

Milestones never reached: their allocation stays in the dev lock account for ever. It never returns to the creator. A milestone can also be delayed by someone who keeps dipping the price (6.5); the tokens stay locked while that lasts (decision D8 offers a burn deadline instead).

Solvency of the dev lock account, checked after every instruction that moves it:

```
dev lock balance >= (creator_portion - dev_released_tokens)
                    + (holder_alloc - dev_dist_claimed_tokens - dev_dist_burned_tokens)
```

Tokens sent to the dev lock account by someone else stay there.

Events: `DevBuyExecuted` (+ `holder_alloc_tokens`, `creator_portion_tokens`), `DevEpochPosted`, `DevTokensClaimed { mint, epoch_id, index, holder, amount }`, `DevEpochExpired { burned }`, `DevEpochCancelled`.

Lock: nothing to lock. The table and the vesting schedule are immutable from `init_vault`.

Keeper: after `MilestoneFired` with dev tokens, and unless the window was flagged (6.5), build the weights, publish the file, `post_dev_epoch`; after the delay submit the claims as above; at expiry `expire_dev_epoch`.

Database: `dev_epochs` and `dev_claims`, shaped like `reward_epochs` and `reward_claims` with token amounts; `coins.dev_holder_alloc_tokens`, `dev_dist_pending_tokens`, `dev_dist_reserved_tokens`, `dev_dist_claimed_tokens`, `dev_dist_burned_tokens`.

Website. Before signing: "The creator buys X UNIT of the coin as the first trade. The tokens are locked. After the coin has graduated to PumpSwap, D1% of them are released when milestone 1 is confirmed, D2% at milestone 2, ... The remaining C% unlock for the creator over V days after a cliff of K days." Then:

- "Released tokens go to eligible holders in proportion to their weight. That includes every wallet the creator or early buyers control: whoever holds most of the coin outside the pool receives most of each release."
- "Wallets holding fewer than M coins, wallets owned by programs, and shares smaller than 0.01% of a release receive nothing."
- "Tokens for a milestone that is never confirmed stay locked for ever."
- "Tokens not claimed within W days are burned."

On the coin page, once bound: the locked amount **in coins and as a percentage of the supply**, each tranche in coins, never percentages of an unknown amount. Before binding: "Not active. Nothing is locked yet."

Failure modes:

| Case | What happens |
|---|---|
| Creator's or snipers' wallets hold much of the float | They receive that share of each release. Graduation first, the 1.5x floor, the six-hour window, the 25% cap and the lookback limit how fast and how much; nothing prevents it. Disclosed in the words above. |
| A window is faked or the price is held up for six hours | One tranche of at most 25% goes out early, to the eligible float. The keeper's flag and the guardian's veto are the backstops (6.5). |
| Rewards authority posts a wrong root | 24 h delay and guardian veto. Without a veto one tranche can go to the wrong wallets. See D5. |
| Holder's token account was closed | The holder claims and pays the rent, or the tokens are burned at expiry. |
| pump.fun takes the coin over | Dev tokens are not fees: milestones and releases continue (4.5). |

## 9. F8: trading helpers for the coin pop-up

No program change. Three parts: SDK functions, a keeper task, three tables.

### 9.1 SDK (`@bop/sdk`, new files `market.ts` and `trade.ts`)

| Function | Returns |
|---|---|
| `getCoinMarket(connection, mint)` | `venue` (`curve`, `migrating`, `pool`), quote mint, quote kind, decimals, price as a fraction (quote units per coin unit), the milestone reading (price x fixed supply, 6.1) and the live-supply market cap as two separate fields, the supply read from the mint, the slot read. Fee rates **in force**: schedule rates, the coin's stored creator rate, both `creator_fee_configurable` gates, and the creator rate actually charged (5.3). On the curve: reserves, `progressBps`, quote still needed to complete. On the pool: address, base reserves, **real quote reserves and virtual quote reserves separately**, the boost vault's balance, PumpSwap's disable flags. |
| `quoteBuy(market, quoteIn, slippageBps)` | tokens out, `minTokensOut`, fee paid, price impact in bps, price after, `crossesGraduation`, `worstCaseLossQuote` |
| `quoteSell(market, tokensIn, slippageBps)` | quote out, `minQuoteOut`, fee paid, price impact, price after, `worstCaseLossQuote` |
| `buildBuyTransaction({ connection, user, mint, quoteIn, slippageBps?, acknowledgeHighSlippage?, computeUnitPriceMicroLamports?, lookupTables? })` | an unsigned v0 transaction, the quote it was built from, its size, the last valid block height |
| `buildSellTransaction({ connection, user, mint, tokensIn, slippageBps?, acknowledgeHighSlippage?, ... })` | same |
| `buildMultiHopBuyTransaction({ connection, user, mint, payIn, payMint?, slippageBps?, ... })` | same, plus the route. Pays in SOL (default) for a coin priced in another pump.fun coin: SOL -> quote coin -> coin in one pump.fun `multi_hop_swap`. |
| `buildMultiHopSellTransaction({ connection, user, mint, tokensIn, receiveMint?, ... })` | same, the reverse route |
| `buildMigrateTransaction({ connection, user, mint })` | pump.fun's permissionless `migrate_v2`, for a coin stuck in `migrating` |
| `buildCreateTokenAccountTransaction({ connection, user, mint })` | creates the user's own associated token account (for payouts in a quote token, 5.5) |
| `getTopHolders(connection, programId, mint, limit)` | owner, token account, amount, share of the mint's live supply in bps, and a label for known accounts (bonding curve, PumpSwap pool, dev lock, vault, burn address) |
| `subscribeMarket(connection, mint, onChange)` | live updates from account subscriptions on the curve, or on the pool, its two token accounts and the mint |
| `parseTradeEvents(transaction)` | every event below, decoded from a fetched transaction |

Definitions:

- `progressBps = (initial_real_token_reserves - real_token_reserves) * 10_000 / initial_real_token_reserves`, with the initial value from pump.fun's `Global` (793.1M coins today).
- Graduation status: `curve` while `complete` is false; `migrating` when it is true and the canonical pool does not exist; `pool` after.
- Slippage: `minTokensOut = tokensOut * (10_000 - slippageBps) / 10_000`, and the same for sells. `worstCaseLossQuote` is the quote value of the gap between the quoted output and the minimum.

Slippage limits:

| | Value |
|---|---|
| Default when `slippageBps` is omitted | 100 bps on a pool, 300 bps on a curve, 300 bps on a multi-hop route |
| Allowed | 10 to 2,500 bps (`MAX_TRADE_SLIPPAGE_BPS`; the first draft allowed 5,000) |
| Above 1,000 bps | the builder refuses unless `acknowledgeHighSlippage` is true; the pop-up must first show "You accept receiving up to X UNIT less than quoted. On a thin market a bot can take most of that." with X = `worstCaseLossQuote` |

The simulation before returning a transaction does not protect against a sandwich; only the minimum-out does.

Which builder the pop-up uses:

| Pair | Default route | Alternative |
|---|---|---|
| SOL | direct | none |
| USDC, quote-control token | direct, paying in the quote token | none; the pop-up shows the user's balance of it and where to get it |
| another pump.fun coin (kind 3) | **multi-hop, paying in SOL** | direct, when the user already holds the quote coin |

Almost no visitor holds the quote coin of a kind 3 pair, so the first draft's direct-only builder could not sell the coin it listed. The multi-hop builders use pump-sdk's `resolveMultiHopRoute`, `simulateMultiHopSwap` and `multiHopSwapInstructions` (present in 4.3.1, exercised in review run r2).

What a direct buy transaction contains, in order:

1. Compute budget.
2. Create the user's token account for the coin if missing.
3. Non-SOL quote: create the buyback fee recipient's quote account if missing, the recipient read live from pump.fun (5.5).
4. SOL on the pool: create the user's wrapped-SOL account, fund it with `quoteIn`, sync.
5. The trade: pump.fun `buy_exact_quote_in_v3` on the curve, PumpSwap `buy_exact_quote_in_v2` on the pool.
6. SOL on the pool: close the wrapped-SOL account.

A sell uses pump.fun `sell_v3` or PumpSwap `sell_v2`, with the wrapped-SOL account created before and closed after on a SOL pool. A multi-hop transaction is: compute budget, the user's wrapped-SOL account and the token accounts of the route that are missing, `multi_hop_swap`, closing the wrapped-SOL account.

Rules for the builders:

- They take amounts from pump.fun's own SDK math, then simulate the transaction and return it only if the simulation succeeds and the simulated output is at or above the minimum. A layout change at pump.fun therefore shows up as a refused build, not as a bad trade.
- A direct token-quote buy needs the user to hold the quote token. The builder checks the balance and says so instead of building a transaction that will fail.
- `venue = migrating`: no trade can be built. The pop-up offers the migrate transaction.
- Pool buys disabled by PumpSwap: the buy builders refuse with a plain message; sells still build.
- The platform adds no fee and no extra instruction to a trade (decision D13).

### 9.2 Keeper task `trades`

For every active coin: page `getSignaturesForAddress` on the bonding curve until the curve is complete and drained, then on the pool. Fetch each transaction, decode the events with `parseTradeEvents`, insert. Update the one-minute candle of each row. The task keeps a cursor per coin and venue.

Events decoded:

| Event | Program | Stored as |
|---|---|---|
| `TradeEvent` | pump.fun | venue `curve`, side `buy` or `sell` |
| `PostCompleteBuyEvent` | pump.fun | venue `curve-completion`, side `buy`: the part of the completing buy that is filled at the future pool's price. In run S1 this part moved the market cap from 58,783 to 87,226 USDC. |
| `BuyEvent`, `SellEvent` | PumpSwap | venue `pool` |
| `BoostBuyAndBurnEvent` | PumpSwap | venue `pool`, side `boost`, no trader: pump.fun bought and burned with the boost vault. A price jump with nobody behind it; the chart marks it. |

A trade of the coin made as one hop of a route is stored with `via_multi_hop = true` (the outer instruction is `multi_hop_swap`). Such a hop pays this coin no creator fee and no LP fee unless the coin is the far end of the route (1.4).

**Every fee figure is copied from the event. None is computed from a fee schedule.** A schedule-based `fee_creator` would overstate the vault's income on multi-hop trades and whenever pump.fun's per-coin rate gate is off.

The top-holder list beyond 20 rows comes from the newest balance sample of 7.2.

### 9.3 Database

`trades`: `mint`, `signature`, `event_index` (primary key with `signature`), `slot`, `block_time`, `venue` (`curve`, `curve-completion`, `pool`), `side` (`buy`, `sell`, `boost`), `trader` (null for `boost`), `token_amount`, `quote_amount` (what the trader paid or received, fees included), `fee_protocol`, `fee_creator`, `fee_lp` (from the event), `price_num`, `price_den` (reserves after the trade), `market_cap_after` (price x fixed supply), `tokens_burned` (boost only), `via_multi_hop`, `is_vault` (the trader is the coin's inbox: a buyback or dev buy).

`candles_1m`: `mint`, `bucket_start`, `open`, `high`, `low`, `close` (price as `NUMERIC`), `volume_quote`, `volume_token`, `trades`, `has_boost`. Coarser candles are SQL aggregates of this table. A `boost` row moves the price fields and adds no volume.

`trade_cursors`: `mint`, `venue`, `last_signature`, `last_slot`.

Displays of supply, holder shares and "tokens burned" read the mint's supply (`1e15 - mint.supply` is everything burned by anyone), not the vault's counters, which only know the vault's own burns.

### 9.4 What the pop-up must show before the user signs

- The venue ("bonding curve" or "PumpSwap"), the pair, and for a multi-hop trade the route ("SOL -> COIN A -> this coin, in one pump.fun transaction") and that a temporary wrapped-SOL account is created and closed.
- "You pay X" and "You receive at least Y" (or the reverse for a sell), with the slippage setting that produced Y, and above 1,000 bps the confirmation of 9.1.
- Price impact.
- Fees, split, from the quote: pump.fun protocol fee, creator fee (with "goes to this coin's vault", or on a multi-hop trade "this route pays the creator fee of the last coin only"), and on the pool the liquidity fee. "This site adds no fee."
- Any account rent the transaction pays (first trade: token account, volume accumulator, wrapped-SOL account).
- When the buy would complete the curve: "This purchase finishes the bonding curve. Part of it is filled at the price of the pool that opens next."
- For a direct trade on a non-SOL pair: the user's balance of the quote token, and where to get it if zero.
- Curve progress, market cap in the quote unit, top holders with the labelled accounts, the boost vault balance on a pool, and the chart, each with the time it was read.

Failure modes:

| Case | What the user sees |
|---|---|
| Price moved past the slippage | pump.fun rejects the trade; nothing is spent but the network fee. The helper maps pump.fun's slippage errors to a plain message. |
| Blockhash expired before signing | The transaction is rebuilt with a fresh quote. |
| Curve completed between quote and send | The trade fails; the pop-up switches to `migrating` or `pool`. |
| Keeper behind on indexing | Chart and trade list are stale; the quote and the transaction are not affected, they read the chain directly. The page shows the age of the last indexed trade. |
| RPC provider wrong or down | Simulation catches a wrong quote; a down provider means no quote. |
| PumpSwap has buys disabled | "pump.fun has paused buying on PumpSwap. Selling still works." |

## 10. Instruction reference and locking

### 10.1 `init_vault`

```rust
pub struct RulesArgs {
    pub creator_wallet: Pubkey,
    pub splits: [Split; 2],
    pub team_bps: Vec<u16>,              // 1..=8; the wallets are the remaining accounts, in order
    pub buyback_max_spend: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    pub loyalty_mode: u8,
    pub loyalty_boost_bps: u16,
    pub loyalty_lookback_secs: i64,
    pub min_eligible_balance: u64,
    pub reserve_deadline_ts: i64,
    pub lock: bool,
}
pub struct MilestoneArgs { pub threshold: u64, pub reserve_release_bps: u16, pub dev_release_bps: u16 }
pub struct InitVaultArgs {
    pub rules: RulesArgs,
    pub max_platform_fee_bps: u16,
    pub quote_kind: u8,
    pub dev_buy_amount: u64,             // quote units, 0 = none
    pub dev_cliff_secs: i64,
    pub dev_vesting_secs: i64,
    pub milestones: Vec<MilestoneArgs>,  // 0..=8; must be empty for quote kinds 2 and 3
    pub milestone_confirm_secs: i64,
}
```

Accounts: `launcher` (signer, pays), `mint` (signer), `platform`, `vault` (created), `inbox`, `milestones` (created when the table is not empty), `quote_mint`, `quote_token_program`, `inbox_quote_account` and `launcher_quote_account` (token quote only), associated token program, system program, then the team wallets.

Checks, in addition to version 1's: quote kind allowed; kinds 2 and 3: no milestones, no reserve share, rent prepayment transferred (5.5); splits each sum to 10,000; team rules (8.1); milestone table rules (6.2) except the two floors, which are checked at binding; loyalty limits (7.6) and the minimum balance rule (7.3); reserve deadline rule (8.2). It sets `dev_has_shares`.

Binding arguments: `activate(min_seed: u64, max_seed: u64)` and `dev_buy(min_tokens_out: u64, max_tokens_out: u64, min_seed: u64, max_seed: u64)`.

### 10.2 All instructions

| Instruction | Who may call | New or changed |
|---|---|---|
| `initialize_platform`, `accept_admin`, `apply_rewards_authority`, `veto_rewards_authority`, `set_guardian` | as v1 | unchanged |
| `update_platform` | admin | + `allowed_quote_kinds` |
| `init_vault` | launcher with the mint keypair | changed (10.1) |
| `update_rules` | vault authority, not locked | `RulesArgs` as above; team change rule (8.1); deadline rule (8.2); no reserve share on kinds 2 and 3; cannot touch milestones, the quote, the dev schedule or the platform fee |
| `raise_buyback_slippage` | vault authority, also when locked | unchanged |
| `activate` | anyone on SOL and USDC coins; the vault authority on kinds 2 and 3 | + quote checks, seed range, `grad_cap` (0 after migration), milestone floors; refused on a vault with dev shares |
| `close_unbound_vault` | vault authority | returns the launcher's own money only once the coin exists (5.2); closes the milestones account, and the inbox quote account when it is empty; the quote coin's curve is mandatory on kind 3 |
| `collect` | anyone | attached check, latch (4.2), any quote, refund (5.5) |
| `collect_amm` | anyone | requires the latch, any quote, attached check, refund |
| `note_completion`, `latch_graduation` | anyone | new (4.2) |
| `check_binding` | anyone | new (4.5); optional canonical pool |
| `sync` | anyone | + bonding curve account, latch check |
| `unwrap_quote` | anyone | SOL coins only, latch check |
| `sweep_inbox_lamports` | anyone | new (5.5), token-quote vaults |
| `buyback_and_burn`, `buyback_and_burn_amm` | anyone | any quote, fee awareness and the creator-share impact cap (5.3), seed-based floors (5.4), refund |
| `dev_buy` | vault authority, once | any quote; seed range; `max_tokens_out`; first trade on a vault with dev shares; computes the holder allocation |
| `cancel_dev_buy` | vault authority | any quote; refused on a vault with dev shares |
| `release_dev_tokens` | anyone | vests the creator portion only |
| `observe_market` | anyone, top level, alone in its transaction | new (6.3); vault read-only |
| `fire_milestone` | anyone | new (6.3, 6.4) |
| `release_reserve` | anyone | new (8.2) |
| `commit_samples`, `reveal_samples`, `roll_samples` | rewards authority | new (7.2) |
| `abandon_samples` | guardian, or rewards authority after the grace | new (7.2) |
| `post_rewards_epoch` | rewards authority | + `commitment`, `min_leaf_amount` |
| `claim_reward` | anyone (pays the holder) | SOL coins |
| `claim_reward_token` | anyone (pays the holder) | new, token quotes; `create_if_missing` |
| `expire_rewards_epoch` | anyone | unchanged |
| `cancel_rewards_epoch` | guardian | unchanged |
| `post_dev_epoch` | rewards authority | new (8.3) |
| `claim_dev_tokens` | anyone (pays the holder) | new; `create_if_missing` |
| `expire_dev_epoch` | anyone | new, burns the unclaimed tokens |
| `cancel_dev_epoch` | guardian | new |
| `pay_team_member` | anyone | new, replaces `pay_creator`; `create_if_missing` |
| `pay_platform` | anyone | any quote; the treasury's token account must exist |

### 10.3 What locking covers

| Setting | While unlocked | Once locked | Never changeable after `init_vault` |
|---|---|---|---|
| Both fee splits (including the reserve share) | authority may change | frozen | |
| Team wallets and percentages | authority may change, within 8.1 | frozen | |
| `creator_wallet` (receives vested dev tokens) | authority may change | frozen | |
| Buyback max spend, interval | authority may change | frozen | |
| Buyback slippage | authority may change | may only be raised, up to 10% | |
| Loyalty mode, boost, lookback, minimum balance | authority may change | frozen | |
| Reserve deadline | authority may only bring it forward, at least 7 days ahead | frozen | |
| Platform fee snapshot | | | yes |
| Quote mint and kind | | | yes |
| Milestone table and confirm time | | | yes |
| Dev cliff, vesting, milestone shares of the dev tokens | | | yes |

Not a vault setting at all, and not fixed by anything the vault does: the pump.fun creator fee rate of a custom pair (5.3), and who pump.fun pays the coin's creator fees to (4.5).

Locking does not cover the platform's own keys (admin, treasury address, rewards authority, guardian) or the program's upgrade authority.

### 10.4 Sentences the website may print

Review found sentences in the first draft that the mechanism did not guarantee. The rule: a sentence about the future is printed only when the program enforces it in the vault's present state.

| Topic | Vault locked | Vault not locked |
|---|---|---|
| Splits | "Fees earned on the curve are split by the first column, even if they are collected later." | "The creator can still change both columns. A change applies to every fee not yet collected." |
| Reserve deadline | "Anything not released by DATE is used to buy and burn the coin anyway." | The same, plus "The creator can bring DATE forward with at least 7 days' notice, and can change the share set aside." |
| Team | "These percentages are permanent." | "The creator can change these percentages for future fees. Fees already credited cannot be taken back." |

Always, locked or not:

| Never print | Print |
|---|---|
| "When the market cap stays at or above N for H hours" | "When cranked readings stay at or above N across H hours (at least 80% of 5-minute checks at or above, at most 10% below)" |
| "to all holders", "to holders" | "to eligible holders", with the exclusions one tap away (program-owned wallets, wallets under the minimum balance, shares under the minimum) |
| "At each milestone a share is burned" | "Each confirmed milestone releases its share of everything set aside, so far and later, to be bought and burned in small steps" |
| "The dev tokens are locked" on its own | The locked amount in coins and percent of supply, the release table, and "releases go mostly to whoever holds most of the coin outside the pool" |
| "fixed for the life of the coin" about a custom pair's creator fee rate | The sentence of 5.7 |
| a dollar milestone on a SOL coin | SOL, with a dollar estimate marked as an estimate |
| the vault's burn counter as "total burned" | `1e15 - mint.supply` |

### 10.5 New errors

`QuoteKindDisabled`, `QuoteMintMismatch`, `QuoteNotSol`, `MilestonesNotAllowedForQuote`, `SeedOutOfRange`, `GraduationNotLatched`, `NotGraduated`, `CompletionNotNoted`, `LatchTooEarly`, `InvalidTeam`, `TeamSlotOwed`, `RecipientAccountMissing`, `InvalidMilestones`, `MilestoneBelowFloor`, `DevMilestoneBelowGraduation`, `MarketUnavailable`, `ObserveNotAlone`, `MilestoneNotReady`, `ReserveNotReleasable`, `InvalidReserveDeadline`, `SampleCommitmentOpen`, `NoSampleCommitment`, `SamplePeriodNotOver`, `InvalidSampleSeed`, `AbandonTooEarly`, `InvalidMinEligibleBalance`, `DevBuyRequired`, `DevBuyNotFirst`, `DevBuyAboveMax`, `DevEpochAbovePending`, `DevLeafBelowMinimum`, `DevLockUnderfunded`. The version 1 errors keep their meaning.

Added by the program review (17): `CoinAlreadyCreated`, `QuoteCurveRequired`, `SamplesNotRevealed`, `DevEpochAboveTranche`.

## 11. Compute and transaction size

### 11.1 Compute units

Measured numbers are from version 1's test log and from spikes 08 and 09. The rest are estimates and must be replaced by measurements when the code exists.

| Instruction | Units | Source |
|---|---|---|
| pump.fun `create_v2`, USDC / custom pair | 157,653 / 138,571 to 167,073 | measured (SOL was not measured alone; the whole v1 launch was 274,701) |
| `dev_buy`, SOL | 130,655 | measured (v1) |
| `dev_buy`, token quote | about 200,000 | estimate: pump.fun's token-quote buy alone measured 84,000 to 146,000 |
| `init_vault` with quote account, milestones, 8 team wallets | about 90,000 | estimate |
| Whole launch in one transaction | up to about 480,000; request 600,000 | estimate (v1 measured 274,701 for SOL) |
| `collect`, SOL / token quote | 81,449 / about 150,000 the first time, 125,000 after | measured / estimate from 128,117 for pump.fun's two calls alone |
| `collect_amm`, SOL / token quote | 148,148 / about 145,000 | measured / estimate from 104,092 to 116,434 for the three calls alone |
| `buyback_and_burn`, SOL / token quote | 96,895 / up to about 185,000 on the first buy | measured / estimate |
| `buyback_and_burn_amm`, SOL / token quote | 170,857 / about 125,000 (no wrapping) | measured / estimate from 69,812 to 82,250 for the buy alone |
| `observe_market` | about 35,000, no CPI, reads the instructions sysvar | estimate |
| `fire_milestone`, `note_completion`, `latch_graduation`, `check_binding`, `abandon_samples`, `sweep_inbox_lamports` | under 30,000 each, no CPI except one transfer | estimate |
| `claim_reward_token`, `claim_dev_tokens` with a 16-hash proof and a new token account | about 60,000 | estimate |
| pump.fun `migrate_v2` (sent by the keeper, not through the vault) | 359,201 to 403,102 | measured |

Nothing approaches the 1,400,000 limit. The heaviest vault instruction stays the pool buyback of a SOL coin.

### 11.2 Transaction size (limit 1,232 bytes)

| Transaction | Size | Note |
|---|---|---|
| Launch, SOL, one team wallet, no milestones, with the platform lookup table | 1,041 to 1,067 bytes | measured (v1) |
| Launch, token quote, 8 team wallets, 8 milestones, long metadata address | about 1,700 bytes | estimate. Does not fit. |
| `claim_reward_token` / `claim_dev_tokens`, 16-hash proof, no lookup table | about 1,015 bytes | estimate. With 24 hashes it would be about 1,270, which is why `MAX_PROOF_LEN` becomes 16. |
| `buyback_and_burn_amm` | under 1,000 bytes | as v1 (25 accounts) |
| `collect_amm` | about 850 bytes | estimate |

The launch therefore has two shapes, chosen by the SDK from the real size, as version 1 already does:

- **One transaction** when it fits: `init_vault`, pump.fun `create_v2`, then `dev_buy` or `activate`.
- **Two transactions** otherwise: (A) `init_vault`; (B) `create_v2`, then `dev_buy` or `activate`. Both are signed by the launcher and the mint keypair in one wallet prompt. B always ends with `dev_buy` or `activate`, so B fails as a whole if A did not land, and a coin can never be created by this flow without a bound vault. If A lands and B never does, `close_unbound_vault` returns everything.

To keep the common case in one transaction, team wallets are passed once (as accounts, not also in the instruction data), and the platform lookup table gains the USDC mint, the quote-control account and pump.fun's fee recipients' USDC accounts. The table only shortens addresses: which recipient a transaction uses is read from pump.fun at build time (5.5), and a recipient pump.fun has replaced is passed as a full address until the table is extended.

`observe_market` must be alone in its transaction apart from compute budget instructions (6.3), so it is never batched with other cranks.

A pump.fun coin as quote adds 1 to 4 accounts to `create_v2` for each coin in the quote's chain (1.3). A deep chain needs the two-transaction launch and may need its own lookup table. The SDK refuses a quote coin that is itself paired with a pump.fun coin (curve `depth` above 0 for the quote, byte 141) until that is tested, and binding enforces the same rule on chain (decision D1).

### 11.3 Program size

Version 1 is 829,096 bytes. Version 2 adds about 24 instructions and the token paths; expect 1.2 to 1.4 MB and a deployment rent of about 9 to 10 SOL. To be measured.

## 12. Tests

### 12.1 Version 1 tests

`tests/vault.test.ts` has 21 tests. All of them build `RulesArgs` and `InitVaultArgs` through `tests/helpers.ts`. The helpers get a `v1Rules()` builder that expresses version 1's rules in the new shape: the same split in both phases with a zero reserve share, one team member at 10,000 bps equal to the old creator wallet, no milestones, SOL quote, `loyalty_mode` 0. With that:

- Every assertion of the 21 tests stays as it is, with the one exception named below. They are the regression baseline and must pass before any new test is written.
- Renames only: `pay_creator` becomes `pay_team_member(0)`, `creator_lamports` becomes `team_owed[0]`, `*_lamports` becomes `*_amount`, `sync` and `unwrap_quote` gain the bonding curve account.
- The graduation test gains one step that it previously did not need: the latching `collect` before `collect_amm`.
- New arguments with neutral values: `activate(seed, seed)`, `dev_buy(min_tokens_out, 0, seed, seed)`, `pay_team_member(0, false)`, `min_eligible_balance = 0`, `reserve_deadline_ts = 0`.
- One deliberate behaviour change, from review: the buyback impact cap now shrinks with the creator share of the split in force (5.3). On a SOL curve it is below version 1's 50 bps only when the creator share is above 16.7% (47.5 bps at 100%); on the first pool tier only above 52.6% (2.5 bps at 100%). A version 1 test that asserts the exact size of a buyback under such a split will see the smaller number. Those assertions are updated to the value the new formula gives, each change is listed in the test file's header with the old and new number, and the "sandwich is not profitable" assertions are kept untouched. Which of the 21 tests are affected has not been checked yet.

No test is deleted, and no assertion is loosened: where a number changes it changes to a stricter cap.

### 12.2 New tests

| File | Covers |
|---|---|
| `tests/graduation.test.ts` | Two splits; fees left on the curve at completion booked under the bonding split whoever cranks; the sweep and collect on a complete, unmigrated curve (run S1, now asserted); every pool-side instruction refused before the latch; pool fees pushed into pump.fun's vault before the latch (imprecision 1 of 4.3, asserted as documented). **Takeover**, with the patched-admin fixture of `scripts/v2-review-pump.fun/make-fixtures.py`: `admin_cto` to a new creator and to a holder rewards coin, before and after completion; `collect` then makes no pump.fun call, sets the latch and marks the vault detached; `latch_graduation` works at once; buyback of the existing bucket on the pool works afterwards; `release_reserve` works on a detached vault; `check_binding`. **Fallback**: `latch_graduation` refused on an attached coin before `note_completion`, before the waiting period and (version 3) while a creator fee is parked on the curve; allowed once pump.fun's own sweep and collect have cleared it, and then the amount books under the bonding split. |
| `tests/team.test.ts` | 1 and 8 members; rounding sums; one member's failed payout does not block another; a changed slot with money owed is refused; an executable wallet is refused; locked list cannot change; token quote: `create_if_missing = false` fails on a missing account and leaves the amount owed, succeeds once the member creates it; the payer's lamports do not fall on that path. |
| `tests/milestones.test.ts` | Arming; intervals good, bad and empty; confirmation at 80% good and at most 10% bad; `fire_milestone` once and in order; **one milestone per window** even when the price is above two thresholds; a single reading below turns its interval bad and cannot be undone; more than 10% bad disarms with cooldown; too few good disarms without; two readings closer than `PAIR_MIN_SLOTS` do not make an interval good; `observe_market` refused by CPI and when another instruction shares the transaction; depth under the seed; first threshold under the floor makes the vault unbindable; the reading uses the fixed supply on both venues and does not move when tokens are burned (a burn on the curve, graduation, a burn on the pool, each compared with the price). Adversarial, each recording its measured cost: direct sandwiches around every reading with an honest crank in each interval must not confirm; the same with no honest crank does confirm (residual of 6.5, asserted as documented); **the multi-hop sandwich** through a throwaway coin, with and without an honest crank; a blocker dipping in 10% of intervals does not stop confirmation, in more than 10% does; a boost-vault buy (patched boost authority) lifting the price over a reserve milestone. |
| `tests/reserve.test.ts` | Cumulative release: fire early with an almost empty reserve, book more fees, the fired share of the new fees goes straight to the buyback bucket; last milestone releases all; deadline release; `update_rules` refuses a later, removed or past deadline and one under 7 days ahead, accepts an earlier one; deadline mandatory with a reserve share; reserve refused on a custom pair. |
| `tests/dev-milestones.test.ts` | Allocation and creator portion; 25% cap per milestone; dev threshold under 1.5 x `grad_cap` unbindable; `activate` refused with dev shares; `dev_buy` refused after another wallet bought first; `cancel_dev_buy` refused with dev shares; `max_tokens_out`; a dev milestone cannot arm on the curve, before the latch, before a sampling period is revealed, or with stale samples; vesting on the creator portion only; token epoch post, `min_leaf_amount` floor, claim, double claim, overdraw, `create_if_missing = false` on a closed account, expiry burns, guardian cancel returns to pending; solvency of the dev lock account. The review's launch-bundle scenario (creator wallets buy the curve, crank for the window) must not release anything before graduation. |
| `tests/usdc.test.ts` | Spike 08 through the vault: launch with a USDC dev buy, collect, buyback on the curve and on the pool, rewards and team paid in USDC, platform fee, the curve and pool sandwich tests of version 1 repeated with USDC, missing buyback-recipient account created inside the buyback. **Creator as sandwicher**: with a graduated split of 100% creator share the impact cap is 2.5 bps on the 95 bps tier, and a sandwich of the buyback by a wallet that also receives the team payout is not profitable; the same test at 0% creator share reproduces version 1's cap. The same pair of cases is added to the version 1 SOL sandwich tests as new tests. |
| `tests/custom-pair.test.ts` | Spike 09 through the vault for a quote-control mint and for a pump.fun coin: creator rate bounds; **both `creator_fee_configurable` gates switched off and on** (patched admin): buyback floor still reachable and impact cap still valid in every combination, launch built with the gate off omits the rate; `admin_cto` rewriting the rate; seed range: a launch reverts as a whole when the quote coin's price is moved before it, binds when inside the range; milestones and reserve refused; rent prepayment taken, refunds to the cranker equal the rents paid and never exceed the prepayment, `close_unbound_vault` returns it; `sweep_inbox_lamports`; refusal of a Token-2022 quote with other extensions and of an SPL quote with a freeze authority; a quote kind switched off by the platform; quote delisted by pump.fun after launch (run S5): the coin keeps working. |
| `tests/sampling.test.ts` | Commit, reveal, roll; `abandon_samples` by the guardian at once and by the rewards authority only after the grace; a new commit after an abandon; `sample_periods_revealed` not raised by an abandon. |
| `apps/keeper/test` | Sample slot derivation; HMAC seed derivation survives a wiped database; minimum eligible balance; exclusion of every bop inbox; weights (average, floor, cap at twice the average, split wallets, new wallet); mode 0 dev snapshot is the last sample before the window; zero-sample window refuses to post; dev shares with minimum leaf and redistribution; sample file root; epoch file hash and `verifyEpochFile`; trade event parsing including `PostCompleteBuyEvent`, `BoostBuyAndBurnEvent` and `via_multi_hop`, fees taken from events; candles with a boost row; no-third-party-rent rule (a claim or payout is never sent when the recipient account is missing); per-coin budget; priority fee escalation; `pump-watch` change detection. |
| `packages/sdk` tests | Slippage defaults, the 1,000 bps acknowledgement and the 2,500 bps maximum; multi-hop buy and sell of a kind 3 coin paying SOL; fee recipients resolved live after they are replaced (patched admin); fee rate in force with each gate off. |
| `scripts/test-keeper.sh` | End to end: sampling periods committed and revealed, a loyalty epoch, a milestone confirmed and fired by the keeper after graduation, a dev-token epoch paid out by the keeper without paying any rent, a detached vault detected, trades indexed. |


### 12.3 Test bed

- `scripts/spike/start-validator.sh` already accepts `SPIKE_EXTRA_ACCOUNTS` (added for the spikes). `scripts/test-vault.sh` and `scripts/lib/testbed.sh` set it to `scripts/spike/fixtures/v2-extra`.
- To do: `scripts/spike/snapshot-fixtures.sh` runs `patch-usdc-mint.ts` for USDC and for one quote-control mint, so a fresh clone has both fixtures. Today the two fixture files are made by hand with that script and are not in git (`scripts/spike/fixtures/` is ignored).
- The `short-timelocks` feature also shortens the milestone constants (6.3) and the sample period floor. The warning in `initialize_platform` stays.
- A test needs to freeze a quote account to cover that failure mode: the fixture patch sets the freeze authority to a test key as well.
- The takeover, fee-gate, boost and recipient tests need pump.fun's and PumpSwap's admin, takeover and boost authorities replaced by test keys. `scripts/v2-review-pump.fun/make-fixtures.py` already produces those patched `Global` and `GlobalConfig` accounts; it moves into the test bed (`scripts/lib/testbed.sh`) so a fresh clone has them. Local validator only.
- The multi-hop sandwich test creates a throwaway coin paired with the coin under test, as `r2-multihop-and-boost.ts` does.

## 13. Trust assumptions

| # | Who or what is trusted | For what | What limits the damage | New in v2 |
|---|---|---|---|---|
| 1 | Rewards authority (platform key, run by the keeper) | The content of every merkle root: fee rewards and dev-token releases. The program cannot check a root against balances. | 24 h delay before any claim; guardian veto; one epoch per delay; fee epochs at most half the bucket; dev epochs at most what fired milestones released (a quarter of the dev lock per milestone); 48 h time lock on replacing the key; every epoch's file is public and recomputable. | Now also pays dev tokens |
| 2 | Rewards authority | Taking balance samples honestly at the committed slots, keeping the seed secret until the reveal, being up. | Slots are fixed by an on-chain commitment and public after the reveal; samples are checkable with an archive node; missing samples and abandoned periods are visible; a stuck period can be abandoned by the guardian. | yes |
| 3 | Guardian (independent key) | Vetoing a bad epoch within the delay; abandoning a stuck sampling period. | It can only cancel; it cannot pay anything. A hostile guardian can stall rewards, not take them. | Also dev epochs and sampling |
| 4 | At least one honest party whose `observe_market` transactions land during an armed window | Turning intervals bad when the true price is below the threshold. | Without it a false firing costs a few percent of pool depth, or less for an insider (6.5). With it the price must really be held. Anyone can be that party; the keeper is required to be, with fee escalation and alerts. Whether an attacker can keep honest cranks out of blocks is untested. For dev tokens: one tranche of at most 25% per window, post-graduation only, then the 24 h delay, the keeper's flag and the guardian's veto. | yes |
| 5 | Nobody: stated limit | A milestone means what 6.5 says, no more. Someone who really holds the price for the window fires it, and so can pump.fun's boost buy for a reserve milestone. A released dev tranche goes mostly to whoever dominates the eligible float. | Creator-chosen window length; depth floor; one-way, once; dev thresholds at least 1.5 times the graduation market cap. | yes |
| 6 | pump.fun (its programs and admins) | See 13.1: one line per lever. | Program ids pinned; addresses derived; unknown layouts fail closed; the latch and the detach flag do not depend on pump.fun calls; the slippage knob stays movable on a locked vault; the keeper's `pump-watch`. | Wider |
| 7 | Issuer or controller of the quote token | USDC: Circle can freeze the vault's USDC account. Quote-control SPL mints: the issuer can mint more. pump.fun coin as quote: whoever holds most of it sets this coin's price and every payout's worth. | Token-2022 quotes with other extensions refused; freeze authority refused except USDC; no milestones on custom pairs; seed range at binding; disclosed on the launch page. | yes |
| 8 | Vault authority (the launcher) while rules are unlocked | Not changing splits, team percentages, loyalty settings or the reserve share against holders. | Lock makes them permanent; milestones, dev schedule and the quote are immutable from the start; money already credited to a team wallet cannot be redirected; the reserve deadline can only come forward with 7 days' notice; the website prints promises only for locked vaults (10.4). | Wider: more rules |
| 9 | Platform admin | Fee for new vaults (capped at 10%), treasury address, proposing a rewards authority, which quote kinds new vaults may use. | Cannot touch existing vaults' rules or buckets; two-step admin transfer. | + quote kinds |
| 10 | Upgrade authority of `bop_vault` | Everything. An upgrade can change any rule. | Outside the program: a multisig, a time lock, or revoking the authority (see `docs/DEPLOY.md`). | unchanged |
| 11 | Keeper (liveness only, apart from rows 1, 2, 4) | Sending the latch, collects, buybacks, payouts, observations, claims. | Every one of those is permissionless. If the keeper stops, or a coin runs out of keeper budget (5.5), money waits; it is not lost. | More cranks |
| 12 | RPC provider and pump.fun's SDK version | Quotes and transactions the website builds (F8). | Builders simulate before returning; minimum-out is enforced on chain by pump.fun; slippage capped at 25% with a confirmation above 10%. | yes |
| 13 | Website and database | What users are shown: charts, trades, holders, estimates in dollars. | Not used by the program. Every number that matters can be read from the chain. 10.4 lists what may be printed. | Wider |
| 14 | No price oracle | Dollar values are never used on chain. | Milestones are in quote units; a USDC pair gives dollar milestones. | stated |

### 13.1 What pump.fun's admins can do to an existing coin

Tested locally with pump.fun's admin keys replaced (1.6), except where marked.

| Lever | Effect on a coin launched here | What the vault, keeper and website do |
|---|---|---|
| Remove USDC from `Global.whitelisted_quote_mints`; remove a mint from QuoteControl | **None on existing coins** (tested harmless, run S5). New launches on that quote fail. | SDK reads the lists before building a launch. A half-finished two-transaction launch is closed with `close_unbound_vault`. |
| `toggle_create_v2`, the quote lists, bounds of the configurable rate, the block-0 tax rate | New launches only. | SDK reads them live; the launch form shows what applies. Not tested here beyond the quote lists and bounds. |
| `admin_cto`: new creator | The vault earns nothing from then on. The collect route fails. | `collect` skips pump.fun, the latch still sets, the vault is marked detached, the reserve is released, a banner is shown (4.5). |
| `admin_cto`: convert to a holder rewards coin | The same, permanent. | The same. |
| `admin_cto`: rewrite a custom pair's creator rate | Vault income changes. | Buyback formulas already cope (5.3); keeper records the rate in force and alerts. |
| `Global.creator_fee_configurable` off | Custom-pair curves charge the schedule rate. | The same. |
| PumpSwap `GlobalConfig.creator_fee_configurable` off | Custom-pair pools charge the schedule rate (a 20-fold cut at 100 bps). | The same. |
| PumpSwap `disable` flags (buy tested) | Pool buys fail, sells work: buybacks stop while the price can only fall. Milestone readings continue. | Buybacks wait. Banner: "pump.fun has paused buying on PumpSwap." Builders refuse buys. |
| PumpSwap `boost_authority` spending a pool's boost vault (about a fifth of the pool's effective quote at migration) | One-off buy and burn: price up to about 1.46x, market cap about 1.4x, about 3.5% of supply burned, permanent. Can carry a coin across a reserve milestone. | Dev thresholds start at 1.5 times the graduation market cap; readings use a fixed supply; the coin page shows the boost vault balance; trades and candles record the event. |
| Fee tiers and fee recipients | Fee rates change; recipient accounts change. | Fee view read on chain at every buyback; recipients resolved live (5.5); the slippage knob. |
| Program upgrades changing layouts or the fee route | Readings or calls fail. | Fail closed; `note_completion` and `latch_graduation` keep the latch reachable; an upgrade of `bop_vault` is the remedy (row 10). |

Keeper task `pump-watch`, once a minute: read pump.fun's `Global` (quote lists, `creator_fee_configurable`, bounds, fee recipients, `create_v2` switch), PumpSwap's `GlobalConfig` (disable flags, `creator_fee_configurable`, boost authority, fee recipients) and, for every active coin, the curve's `creator`, `is_holder_reward` and `creator_fee_bps`, the pool's `coin_creator` and `creator_fee_bps` and the boost vault balance. On any change: store it in `pump_state_changes` (`at`, `scope`, `mint`, `field`, `old`, `new`), alert, send `check_binding` where a creator changed, and set the site banner that applies.

## 14. Decisions for the owner

Each has the default this design assumes. Changing one changes only the section named. D1, D3, D4, D5, D6, D8, D12 and D15 changed after review; D20 to D24 are new.

| # | Decision | Recommended default | Alternatives | Section |
|---|---|---|---|---|
| D1 | Which pairs new launches may use, and with which features | Build all four kinds. Open with SOL and USDC switched on; switch on quote-control mints and pump.fun-coin pairs (one coin deep) after the first two have run in production. **Custom pairs never get burn milestones or dev-token milestones.** | Switch all four on at launch. Allow milestones on a pump.fun-coin pair when the quote coin is graduated and the vault authority is not its creator, labelled "set in a token the creator may control": not designed here, and the check cannot see who really controls the quote coin. | 5.2 |
| D2 | Milestone unit | Quote units, no oracle: price x 1 billion coins, the same on the curve and the pool, unaffected by burns. The launch form suggests the USDC pair for dollar milestones and shows SOL milestones in SOL with a dollar estimate. | Live supply on the pool (pump.fun's own figure): burns then push the next milestone away, and the launch page must say so. A dollar oracle for SOL coins: new dependency and trust, not designed here. | 6.1 |
| D3 | Milestone window | 5-minute intervals, two readings at least 25 slots apart per good interval, at least 80% good and at most 10% bad. Length: at least 1 hour for burn milestones, at least 6 hours when the table releases dev tokens; the launch form defaults to 6 hours for both; up to 7 days. | Default of 24 hours: harder to fake or to hold, slower to fire. A wider bad tolerance (for example 20%): harder to block, easier to fake. | 6.3 |
| D4 | Floors for thresholds | Burn milestones: first threshold at least 2 times the seed. Dev-token milestones: at least 1.5 times the graduation market cap (about 617 SOL or 88,175 USDC today), and only after graduation. | A higher dev floor (2x or 3x graduation). Also putting burn milestones above 1.5 times graduation, which keeps pump.fun's boost buy from triggering one. | 6.2 |
| D5 | Cap on dev-token releases | At most 25% of the dev lock per milestone, one milestone per window, the whole tranche in one epoch behind the 24 h delay and the veto. "100% to holders" therefore needs at least four milestones. | A lower cap (10%). Half a tranche per epoch like fee rewards. | 6.2, 8.3 |
| D6 | Reserve money for a milestone never reached | A deadline is mandatory (7 days to 2 years after launch; the form defaults to 180 days), after which the reserve is burned through buybacks. While unlocked the creator can only bring it forward, with 7 days' notice. | Allowing no deadline, with a cap on the reserve share: money can then stay unspent for good. | 8.2 |
| D7 | Dev tokens not claimed in time | Burned. | Back to the pending pool for a later epoch; never to the creator. | 8.3 |
| D8 | Dev tokens of a milestone never reached | Locked for ever. Since a milestone can be delayed by someone dipping the price, "never" can be forced at a cost. | Burn after a deadline (cleaner supply figure, same economics). Returning them to the creator is not recommended: it gives the creator a reason to block milestones. | 8.3 |
| D9 | Loyalty defaults | Weighting on; boost 100% (weight at most twice the average balance); lookback 7 days; sampling period about 1 day with 8 samples; minimum eligible balance 10,000 coins (0.001% of supply). | Lower boost; longer lookback (up to 30 days); a higher minimum balance (up to 0.1%); weighting off (version 1 behaviour). | 7 |
| D10 | Team list | Up to 8 wallets. While unlocked the creator may change percentages for future fees but cannot redirect money already credited. | Allow redirecting while unlocked (simpler, weaker for team members); more wallets (larger launch transaction). | 8.1 |
| D11 | Platform fee on non-SOL pairs | Charged in the quote token like every other bucket. The treasury will hold USDC and other coins; fees in other coins do not add to a coin's keeper budget. | Waive it for custom pairs. | 5.1, 5.5 |
| D12 | SOL that reaches the inbox of a non-SOL coin | A permissionless sweep to the treasury, and inboxes are never reward recipients. | Leave it there for ever (the first draft). Sweep to the first team wallet. | 5.5 |
| D13 | Fee on trades made through the pop-up | None. | A platform trading fee as an extra transfer in the built transaction: a website and SDK change only, and it must be shown before signing. | 9.1 |
| D14 | Where epoch and sample files live | The keeper's API and the database, hash on chain. | Also permanent public storage, at a cost per file. | 7.5 |
| D15 | Token-account rent for payouts | The keeper never pays it for anyone. Holders and team members create their own account once (about 0.002 SOL) from the website; then the keeper delivers payouts. | The keeper pays above a value threshold: review showed this can be farmed, and on a custom pair no price test is safe. | 5.5 |
| D16 | Default creator fee rate offered on a custom pair | pump.fun's minimum (0.30% today), adjustable up to its maximum (1.00% today), shown with the sentence that pump.fun can switch per-coin rates off or change the rate. | Default to the maximum. | 5.3 |
| D17 | USDC's freeze authority | Accepted and disclosed. | Refusing it means no USDC pair. | 5.2 |
| D18 | Launch in two transactions when the settings are large | Accepted: one wallet prompt, second transaction fails as a whole without the first. | Smaller limits (fewer team wallets or milestones) so every launch fits in one. | 11.2 |
| D19 | Who cranks milestone observations | The keeper, as a requirement (random timing, fee escalation, alerts), plus anyone. The coin page gets a "check now" button that sends `observe_market` from the visitor's wallet. | Keeper only. | 6.5, 6.6 |
| D20 | Dev-token release after a suspicious window | The keeper flags a firing during which its own cranks could not land or its own readings disagreed; a flagged tranche is posted only after a person approves. | Always post automatically (no human in the loop; a faked window then pays out after 24 h unless the guardian vetoes). | 6.5 |
| D21 | Custom-pair costs and keeper service | The launcher prepays 0.012 SOL for pump.fun's account rents. The keeper serves a custom-pair coin only within a 0.02 SOL starting allowance, since its platform fees arrive in a token of unknown value; after that the coin's own community cranks. | A larger allowance; a flat SOL launch fee for custom pairs that funds keeper service. | 5.5 |
| D22 | Trade slippage in the pop-up | Default 1% on pools, 3% on curves and multi-hop; explicit confirmation above 10%; hard maximum 25%. | The first draft's 50% maximum. | 9.1 |
| D23 | Impact cap of buybacks when the creator share is high | The cap shrinks with the creator share in force (down to 2.5 bps of reserves per call at 100% on the top pool tier), so a creator cannot profit from sandwiching the vault's own buybacks. Buybacks of such coins are slower. | Version 1's cap regardless (faster burns, profitable for an insider with LP). | 5.3 |
| D24 | Seed range accepted at a custom-pair launch | The launch reverts when the seed is outside the quoted value by more than what the form shows (suggest minus 10% to plus 10%; the program allows a range up to 1.5x wide). | Wider (fewer failed launches, less certainty). | 5.2 |

## 15. Changes after review

Two reviews were run against the first draft: an economics review (`scripts/v2-review-economics/model.mjs`) and a pump.fun review on the local test bed (`scripts/v2-review-pump.fun/`). Every finding was accepted; none is rebutted. Three feature variants were narrowed or dropped because they could not be made safe.

**Narrowed or dropped**

| What | Why | Where |
|---|---|---|
| Dev-token milestones (F5) on the bonding curve are dropped. Releases happen only after graduation, at 1.5 times the graduation market cap or more, at most 25% per milestone, one milestone per window of at least 6 hours. | A creator who dominates the float could turn the whole "locked" dev buy liquid in about 25 hours for about 0.30 SOL. | 6.2, 6.3, 8.3 |
| Burn milestones (F4) and dev-token milestones (F5) on custom pairs (F7) are dropped. | The creator or the issuer controls the unit the thresholds are measured in. | 5.2 |
| The keeper paying token-account rent for holders and team members is dropped. | Farmable by closing and reopening accounts; unpriceable on custom pairs. | 5.5, 8.1, 8.3 |

**Design changes, by finding**

| Finding | Change |
|---|---|
| F5 turns locked dev tokens liquid in about 25 hours | See above. Also: a dev milestone cannot arm before a sampling period has been revealed, a window without samples cannot be posted, and 6.5 now says who really gains from a firing. |
| Custom pairs: the creator controls the unit | No milestones on kinds 2 and 3; coin page says who controls the price. |
| Keeper rent farming | `create_if_missing` flag on `claim_reward_token`, `claim_dev_tokens`, `pay_team_member`, keeper always false; dev epochs have a minimum leaf of 1/10,000 of the tranche with redistribution; per-coin keeper budget from platform fees in SOL or USDC; launcher prepays pump.fun rents on custom pairs with on-chain refunds to crankers. |
| Blocking a milestone costs one dip per window | Interval classification with a 10% tolerance replaces "any lower reading resets"; 6.5 corrected. |
| False firing cheaper for insiders; honest crank can be priced out | Costs restated; keeper escalation and alerts are requirements; `observe_market` no longer write-locks the vault; 6-hour floor for dev tokens. The censorship risk is stated as untested. |
| Multi-hop makes a spike 4 to 20 times cheaper and pays the vault nothing | 1.4 and 6.5 rewritten; the claim that part of the cost returns to the vault is deleted; readings must be alone in their transaction and come in pairs 25 slots apart; the trigger no longer leans on fees at all; test added. Stated plainly: a pair of bundled sandwiches still fakes one interval when no honest reading lands in it. |
| Pool buybacks sandwiched by the creator | Impact cap counts only the creator fee the vault's team cannot get back; tests added. |
| Lost or withheld sampling seed | `abandon_samples`; HMAC-derived seeds; watcher on foreign commits. |
| Dust holders blow up samples and files | Locked `min_eligible_balance` (at least 0.001% of supply), so at most 100,000 wallets per sample; per-sample binary files with merkle roots; the epoch file lists paid wallets only. |
| Dev buy cancelled or postponed | With dev shares, binding only through `dev_buy` as the first trade; `cancel_dev_buy` refused; coin page shows coins and percent of supply. |
| Website sentences not guaranteed | 10.4; deadline mandatory and only movable earlier with notice; cumulative reserve releases; exact wording for readings and for "eligible holders". |
| Mode 0 dev snapshot after the firing | Last sample before the window opened. |
| SOL stranded on a custom-pair inbox | Inboxes excluded from every coin's weights; `sweep_inbox_lamports`. |
| Slippage up to 50% | Defaults, confirmation above 10%, maximum 25%. |
| Takeover makes the latch impossible | `collect` skips pump.fun when the creator is not the inbox; `note_completion` and `latch_graduation`; takeover tests; the gap sweep moved to "verified" (1.6). |
| Boost vault | Stated in 1.2, 1.6 and 13.1; dev floor at 1.5 times graduation; fixed-supply readings; shown on the coin page; events and candles handle it. |
| Custom-pair creator rate not fixed | Wording changed; SDK reads both gates; rate in force exposed and watched; field renamed "at launch". |
| Nothing notices a redirected creator | Detached vaults (4.5), `check_binding`, `pump-watch`, banner, launch disclosure. |
| Kind 3 seed set inside the creating transaction | `min_seed` / `max_seed` at binding; `max_tokens_out` on the dev buy. Thresholds as seed multiples became unnecessary because custom pairs have no milestones. |
| Trading helpers lack multi-hop and three event sources | Multi-hop builders, default for kind 3; `PostCompleteBuyEvent`, `BoostBuyAndBurnEvent`, `via_multi_hop`; fees from events only. |
| Fixed supply on the curve, live supply on the pool | Fixed supply on both venues for readings; live supply for display only. |
| Thin trust row for pump.fun | 13.1, one line per lever, with the two delisting cases marked tested-harmless; recipients resolved live. |

**Still open after this revision** (also in 1.5): the block-space censorship of honest cranks is untested; the insider cost figures come from a model, not a validator; nothing in this document is implemented, and every compute and size figure marked as an estimate in section 11 still is. `observe_market` + `fire_milestone`, `latch_graduation`, `abandon_samples`, the refund path and the multi-hop builders are designs that have not been run.

## 16. Implementation of the program (F1 to F7)

Built in `programs/vault/src` (`lib.rs` instruction list, `ctx.rs` accounts, `h_core.rs`, `h_trade.rs`, `h_rewards.rs`, `h_milestones.rs`, `util.rs`, `state.rs`, `pump.rs`). Tests in `tests/` run by `scripts/test-vault.sh` on a local validator only: `vault.test.ts` (version 1's 21 tests, migrated) on one fresh validator, the version 2 files on another. The test bed loads pump.fun's snapshot with pump.fun's admin keys replaced by a local key (`scripts/lib/testbed.sh`, `testbed_patched_fixtures`) and the USDC and quote-control fixtures of `scripts/spike/fixtures/v2-extra`.

### 16.1 Where the code differs from the text above

| Section | Text | Code |
|---|---|---|
| 3.2 | Vault fields as listed | Three more immutable fields, `has_milestones`, `ms_first_threshold`, `ms_min_dev_threshold`, copied from the table at `init_vault`, so binding checks the two floors without needing the milestones account. |
| 3.4 | RewardEpoch and DevEpoch | One account type, `RewardEpoch`, with `asset` 0 or 1. The PDA seeds differ (`"epoch"` / `"dev_epoch"`) and every instruction checks `asset`, so one can never be used as the other. |
| 4.2, 5.2 | `collect` starts with `ensure_active` | `collect` and `buyback_and_burn` bind a vault themselves only for SOL and USDC vaults without dev shares (no seed range is checked there, as in version 1). Custom pairs and vaults with dev shares bind only through `activate` / `dev_buy`. |
| 5.5 | Buyback fee recipient's quote account "created inside `buyback_and_burn*` when missing" | Created when the cranker passes the recipient's wallet as the first remaining account (also in `dev_buy`). Without it the instruction does not create anything and pump.fun's buy fails if the account is missing. |
| 5.5 | Refunds at the end of `collect`, `collect_amm` and both buybacks | As written. Not refunded: the rent of the inbox's own coin account (created by the cranker on the first buyback, as in version 1) and anything in `dev_buy` (the launcher pays). |
| 5.6 | `dev_buy` on a token quote | Quote that pump.fun leaves unspent stays in the vault and is booked as income by the next `collect` or `sync` (for SOL it is returned to the launcher, as in version 1). |
| 5.3 | "never above" version 1's cap | Equal with today's fee schedule. Because the cap is kept in hundredths of a basis point, a schedule whose protocol + creator fee is an odd number of bps below the maximum would give a cap half a basis point above version 1's rounded-down value at a 0% creator share. |
| 6.3 | `observe_market` accounts include `mint` | No `mint` account: the reading uses a fixed supply. Accounts: vault, milestones, bonding curve, instructions sysvar, and the three pool accounts once the curve is complete. |
| 7.6 | Lookback 86,400 to 2,592,000 s | Also accepts 0 when `loyalty_mode` is 0 and the boost is 0 (version 1 style rewards). |
| 3.1 | `allowed_quote_kinds` | `initialize_platform` sets SOL only. The admin switches the others on with `update_platform`. |
| 4.4 | `FeesCollected` fields | One more: `reserve_to_buyback`, the part of the reserve share that went straight to the buyback bucket. `to_reserve` is what stayed in the reserve. |
| 10.5 | Error names | Added `InvalidLoyaltyParams`, `WrongQuoteAccount`, `WrongEpochAsset`, `AlreadyGraduated`, `NothingToSweep`. `sweep_inbox_lamports` on a SOL coin fails with `NothingToSweep`. |

Rows added by the program review (section 17): statements of the text the first build did not enforce. All are now enforced except the last.

| Section | Text | Code after the review fixes |
|---|---|---|
| 4.4 | "Money is not lost" when nobody collects after completion | True for unbound vaults too: binding works after `migrate_v2`. |
| 5.2 | `close_unbound_vault` is for a vault that cannot bind | A bindable kind 3 vault could be closed by leaving the quote coin's curve out. Now `QuoteCurveRequired`. |
| 8.3 | At most a quarter of the dev lock per epoch | Was not enforced when two milestones fired without an epoch in between. Now a per-milestone pending amount. |
| 7.2 | No loyalty epoch before a revealed period | Now `SamplesNotRevealed`. |
| 7.3 | "A window with no samples cannot be posted" | Still keeper policy: the program does not know which samples a tree used. |

### 16.2 Measured (test build, local validator, 2026-11-29)

| What | Value |
|---|---|
| Program size | 1,183,360 bytes (version 1: 829,096) |
| `collect`, SOL coin | 99,505 units (version 1: 81,449). The larger vault account and the team loop cost about 18,000 units; rent and transaction fee of a plain SOL coin's cranks are unchanged, and it creates no milestones or token account. The vault account itself is larger, so its one-time rent is higher. |
| `dev_buy`, SOL / USDC | 135,374 / 190,367 |
| `buyback_and_burn`, SOL / USDC | 101,317 / 150,746 |
| `collect`, USDC, first time | 187,554 |
| `collect_amm`, USDC, first time | 200,321 |
| `buyback_and_burn_amm`, USDC | 151,218 |
| `observe_market`, curve | 24,254 |
| `claim_dev_tokens`, existing account, 1-hash proof | 32,203 |
| Atomic SOL launch (init_vault + create_v2 + dev_buy, lookup table) | 767 bytes, 274,712 units |
| `grad_cap` | 410.88 SOL; 58,783.26 USDC |
| Rent refunded on a quote-control coin | first `collect` 2,039,280 lamports, first curve buyback 1,844,400; prepayment left after both 8,116,320 |

### 16.3 Not covered by a test yet

- Kind 3 refusals that need a curve pump.fun will not create (a Token-2022 quote with other extensions, a quote coin two coins deep, a mayhem-mode quote coin): the checks are in `util::bind_checks`, no end-to-end test exists.
- `observe_market` called through another program (CPI). The same check is tested with a second instruction in the transaction; the stack-height check is in the code and has no test.
- Two readings closer than `PAIR_MIN_SLOTS` not making an interval good; the bundled sandwich with no honest reading that does confirm (the residual of 6.5); the multi-hop sandwich; a boost-vault buy crossing a reserve milestone.
- Pool fees pushed into pump.fun's creator vault before the latch (imprecision 1 of 4.3).
- pump.fun's own `Global.creator_fee_configurable` gate switched off, and `admin_cto` rewriting a custom pair's rate (PumpSwap's gate is tested).
- The creator-as-sandwicher test on the pool at a 100% creator share (2.5 bps cap). The cap value is asserted at 60% on a USDC pool and at 0% and 100% on a SOL curve, where the insider sandwich is also run.
- A frozen quote account; stale samples (`MAX_SAMPLE_AGE_SLOTS`); 64,000-leaf epochs and 16-hash proofs.

## 17. Changes after the program review

Two reviewers read the program and ran probes on the local test bed. Every finding below was accepted. Interface changes are marked **(interface)**.

| Finding | Change | Test |
|---|---|---|
| Locked rules could be swapped, and fees taken, through a vault made unbindable on purpose (close, then `init_vault` again for the live coin) | **(interface)** `init_vault` takes `bonding_curve` and fails with `CoinAlreadyCreated` when pump.fun has created the coin. `close_unbound_vault` returns only the deposit, the rent reserve and the rent prepayment once the coin exists; `VaultClosed` gains `left_lamports` and `left_quote_tokens`. | `tests/binding.test.ts` |
| A vault not bound before `migrate_v2` could never bind, stranding every creator fee | Binding accepts a complete curve with zeroed reserves and stores `grad_cap = 0`. Lazy binding in `collect` is kept (decision 3 stays open), and now works after migration. | `tests/binding.test.ts` |
| A bindable kind 3 vault could be closed by leaving out the quote coin's curve | `QuoteCurveRequired`, in `close_unbound_vault` and in binding. | `tests/custom-pair.test.ts` |
| One dev epoch could hand out several fired tranches; `milestone_index` was only a label | **(interface)** `Milestones.dev_pending: [u64; 8]`; `post_dev_epoch` and `cancel_dev_epoch` take the milestones account writable; `DevEpochAboveTranche`. | `tests/usdc.test.ts` |
| The guardian could cancel an expired dev epoch, so tokens that should burn returned to the pool | `cancel_dev_epoch` and `cancel_rewards_epoch` fail with `EpochExpired` after expiry. | `tests/usdc.test.ts` (dev epochs) |
| A window that looked confirmed never expired; the confirming reading was not judged | The confirming reading must itself be at or above the threshold; readings after the window's end count as bad when below; a window not confirmed within one interval of its end lapses (`MilestoneDisarmed` reason 2, no cooldown). | `tests/milestones.test.ts` |
| The impact cap used the creator share at buyback time, the split is applied at collect time | 5.3: an unlocked vault is treated as a 100% creator share; a locked one uses the graduated split after the latch and the larger of the two before. | `tests/impact-cap.test.ts` |
| On a custom pair anyone could bind with a range of their choosing; `dev_buy` skipped its range on a bound vault | **(interface)** `activate` takes an optional `authority` signer, mandatory on kinds 2 and 3. `dev_buy` checks its range against the stored seed. | `tests/custom-pair.test.ts`, `tests/binding.test.ts` |
| `check_binding` read only the curve | **(interface)** optional `pool` account; detaches when the pool's `coin_creator` is not the inbox after the latch. | Attached pool and wrong pool only. PumpSwap's `admin_cto_pool` needs pump.fun's own program as signer, so a pool-only takeover cannot be produced on the test bed. |
| Loyalty epoch before any revealed period | `SamplesNotRevealed`. | `tests/sampling.test.ts` |

Consequences to carry into the SDK, keeper, database and website (not built yet):

- Rules are "in force" only on an active vault. An inactive vault must be shown as "not bound", whatever its `locked` flag says.
- The SDK should still put `activate` or `dev_buy` in every launch transaction, so no vault waits for the first crank.
- An unlocked vault gets smaller buybacks than a locked one: with today's schedule 47.5 bps of the curve's reserves instead of 50, and on a pool tier with a 5 bps protocol fee 2.5 bps instead of up to 25. Locking the rules lifts this. Decision for the owner (see the report).
- `pump-watch` should pass the canonical pool to `check_binding` once a coin has graduated.
- A two-transaction custom-pair launch must be signed by the launcher in both transactions; a keeper cannot bind a custom pair.


Run after these fixes (2026-11-29, `scripts/test-vault.sh` including its own two builds, local validator only): version 1 group 21 of 21, version 2 group 25 of 25 (19 earlier tests plus `binding.test.ts` with 4, one more in `milestones.test.ts` and one more in `sampling.test.ts`). Production binary 1,207,176 bytes; `Milestones` account 1,031 bytes; 42 instructions, 101 errors. Not run: the new regression tests against the binary from before the fixes (the reviewers' probes reproduced those defects on it).

## 18. Implementation off chain: SDK, keeper, database (F1 to F8)

Built in `packages/sdk`, `apps/keeper` and `packages/db` against the program of section 17. Run on the local test bed only (`scripts/test-keeper.sh`: pump.fun's snapshot with patched admin keys, the USDC and quote-control fixtures, the TEST build of the program, a throwaway PostgreSQL).

### 18.1 What exists

| Part | Built |
|---|---|
| SDK, launch | `buildLaunchTransaction` for SOL, USDC and custom pairs (quote-control mint or pump.fun coin): two splits, team, loyalty settings, milestone table, reserve deadline, dev buy in the quote token, creator fee rate checked against pump.fun's live limits (`getCreatorFeeLimits`), seed range. One transaction when it fits, otherwise `init-vault` then `create` (create_v2 + the binding). `estimateLaunchCost` per quote. |
| SDK, instructions | One builder for each of the 42 instructions, for any quote. |
| SDK, state | `getVaultState` (all version 2 fields), `getMilestones`, `getRewardEpoch` / `getDevEpoch`, `getCoinMarket` for any quote, nested event decoding. |
| SDK, rewards | `planEpoch`, `planDevShares`, `computeLoyaltyWeights`, sampling schedule (`deriveSampleSeed`, `sampleCommitment`, `sampleTargetSlots`), sample files, epoch files, `verifyEpochFile`. |
| SDK, trading (F8) | `getTradeState`, `quoteBuy`, `quoteSell`, `buildBuyTransaction`, `buildSellTransaction`, `buildMigrateTransaction`, `getCurveProgress`, `getMarketCap`, `getGraduationStatus`, `getTopHolders`, `parseTradeEvents`, `fetchRecentTrades`, the `TradeRecord` type. |
| Database | `0003_vault_v2.sql` (coins columns, `team_members`, `milestones`, epochs keyed by asset, `sample_periods`, `samples`, `epoch_files`) and `0004_trades.sql` (`trades`, `trade_cursors`, the `candles_1m` view). |
| Keeper | Tasks `discover` (binding, latching collect, fallback latch, migration, pump-watch, reserve release), `index`, `trades`, `collect`, `buyback`, `payout` (team), `sampling`, `milestones`, `rewards` (fee and dev-token epochs), `claims` (SOL, quote token, dev tokens). HTTP: `/healthz`, `/epoch-files/...`, `/samples/...`. |

### 18.2 Where the code differs from the text above

| Section | Text | Code |
|---|---|---|
| 5.5 | Keeper budget per coin (0.02 SOL plus the platform fees the coin has paid) | Not built. The keeper cranks every active coin. The no-third-party-rent rule is built. |
| 5.7 | Keeper thresholds are `seed / 3_000` for every quote | SOL coins keep the version 1 lamport settings (`MIN_COLLECT_LAMPORTS` and the others); token quotes use `seed / TOKEN_QUOTE_THRESHOLD_DIVISOR` (default 3000). |
| 5.7, 9.3 | `quote_tokens` table; every `*_lamports` column renamed `*_amount` | No `quote_tokens` table. The `*_lamports` column names are kept (existing queries keep working) and hold quote units; `coins.quote_mint`, `quote_kind` and `quote_decimals` say which. |
| 6.6 | Keeper escalates the priority fee, alerts when no reading lands for an interval, flags a doubtful window and holds its dev-token epoch (D20) | Not built. The keeper sends readings at random delays and at once when its own reading is below the threshold. Tables `milestone_windows` and `market_observations` are not built; `milestones` carries the status, the open window's counters and the last reading. `MarketObserved` events are not stored. |
| 7.2 | The first period is committed within a minute of binding | Committed on the first `sampling` tick after the vault is active (20 s by default). |
| 7.2 | A sample is read with `minContextSlot = target_i` | The keeper samples on its next tick after the target slot has passed and records the slot the RPC answered at; when several targets have passed it records one sample, for the newest of them. A sample more than `SAMPLE_LATE_SLOTS` (150) late is marked late. |
| 7.3 | A fee window needs at least 8 samples | `MIN_WINDOW_SAMPLES`, default 8. |
| 7.3 | Token-quote minimum leaf | A tenth of the coin's collect threshold (`seed / 30_000` by default), and at least the program's floor. |
| 7.5 | Sample files moved to cold storage | Not built: they stay in `samples.body`. |
| 7.6 | Watcher alert on a `SamplesCommitted` the keeper did not produce | The keeper logs an ALERT when the open period's commitment is not its own and abandons it after the grace. No separate watcher. |
| 8.3 | Dev-token epoch for a flagged window is held back | No flag. A fired milestone with no sample from before its window is not posted (ALERT). |
| 9.1 | `getCoinMarket` returns fee rates in force, gates, boost vault balance, disable flags; `subscribeMarket` | Fee rates in force and the disable flags are in `getTradeState`. The boost vault balance and `subscribeMarket` are not built. |
| 9.1 | Multi-hop builders (pay SOL for a coin priced in another pump.fun coin) | Not built. A kind 3 coin can only be bought with its quote coin through these builders. |
| 9.1 | Builders compare the simulated output with the minimum | They require the simulation to succeed; pump.fun itself enforces the minimum inside it. |
| 9.2 | `via_multi_hop` on a trade | Not recorded. |
| 9.3 | `trades.price_num` / `price_den`, `tokens_burned`; `candles_1m` table | `trades.price` (`NUMERIC(40,12)`, quote units per whole coin) and `market_cap_after`; `candles_1m` is a view over `trades`. A `boost` row is stored with zero amounts and no price (its decoding was never run). |
| 9.3 | Pool trade price = reserves after the trade | Computed from the event's reserves, the trade and the pool's virtual quote reserves; within 2% of the pool's spot price in the end-to-end run (pump.fun's unswept fee buckets are in the event's reserves). |
| 13.1 | `pump-watch` once a minute; stores the creator rate in force and alerts on a change | Part of `discover` (its interval). The rate in force is not stored and no alert is raised when it changes. |

### 18.3 Measured in the end-to-end run (test build, local validator, 2026-11-29)

| What | Value |
|---|---|
| Plain SOL launch (one split, one payout wallet, dev buy, lookup table, short metadata) | one transaction, 1,162 bytes (version 1: 1,041 to 1,067) |
| SOL launch with 3 team wallets, 2 milestones, loyalty, dev buy, lookup table | two transactions: 760 and 994 bytes |
| USDC launch, same features | two transactions: 826 and 1,002 bytes |
| Quote-control custom pair, 2 team wallets, no dev buy | one transaction, 1,073 bytes |
| pump.fun-coin pair (quote coin graduated), no dev buy | one transaction, 1,170 bytes |
| pump.fun creator fee limits read on chain | 30 to 100 bps on the curve; pool gate on, maximum 300 |
| Curve buy and token-quote sell through the builders | delivered exactly the quoted amount |
| Pool buy and sell through the builders | within 0.1% of the quote |
| Burn milestone, 12 two-second intervals | armed, confirmed and fired by the keeper in about 26 to 29 s with 12 of 12 good intervals, two coins' windows open at once |
| Keeper's own spend over the whole run (4 coins, about 6 minutes) | about 0.08 SOL of fees and one-time pump.fun rents |

### 18.4 Not run

- Production time constants (24 h delay, 5-minute intervals, 6-hour windows, 9,000-slot periods): everything ran on the test build's seconds.
- A milestone window that is disarmed and armed again; a reading below the threshold during a window; a keeper restart in the middle of a window or of a sampling period; a lost database (seed derivation is unit tested, the recovery path was not run).
- The keeper binding a SOL or USDC vault itself (`activate`): every launch built by the SDK binds in the launch, so the path was not reached.
- A sampling period with a foreign commitment (`abandon_samples` by the keeper).
- A detached vault seen by the keeper (`check_binding`), the fallback latch (`note_completion`, `latch_graduation`), `release_reserve` at the deadline: the keeper code exists, the program paths are tested in `tests/`, the keeper paths were not run.
- Expiry of a dev-token epoch through the keeper (the burn of unclaimed tokens is tested in `tests/`). Expiry of a fee epoch through the keeper was run on a SOL coin only.
- A holder without a token account at claim time (the keeper skips it; the program's refusal is tested in `tests/`). Team members without an account were run.
- `BoostBuyAndBurnEvent` decoding; trades through pump.fun's `multi_hop_swap`; a paused PumpSwap pool.
- More than a handful of holders: 64,000-leaf epochs, 100,000-wallet samples, lookbacks of 30 days.
- `scripts/dev-stack.sh` with the version 2 settings.

