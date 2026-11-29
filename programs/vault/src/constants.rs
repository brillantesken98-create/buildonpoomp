use anchor_lang::prelude::*;

pub const BPS_DENOMINATOR: u64 = 10_000;

/// Hard cap on the platform fee. The admin can never set more than this, and
/// every vault snapshots the value in force when it was created.
pub const MAX_PLATFORM_FEE_BPS: u16 = 1_000;

/// One buyback may spend at most this share of the quote reserves it trades
/// against. A buy of S against reserves V moves the price by about 2S/V. A
/// sandwicher only profits when that move exceeds the round-trip trade fee
/// they pay pump.fun, so capping S/V well below half of that fee makes an
/// atomic sandwich of the crank a loss. This is the bound that matters: the
/// spot-price floor (`min_tokens_out`) can be shifted by an attacker inside
/// the same transaction, this cap cannot.
///
///
/// The cap actually applied is the smaller of the constant below and HALF of
/// the protocol + creator fee (in bps) that pump.fun's fee program reports for
/// the coin's current market cap (`get_fees_with_quote_mint`, read on-chain in
/// every buyback). The LP fee is left out because a sandwicher who is also a
/// liquidity provider gets most of it back. If pump.fun's non-LP fee ever
/// drops to zero the cap is zero and buybacks stop, rather than run unprotected.
///
/// Bonding curve: at most 0.5% of virtual quote reserves.
pub const MAX_BUYBACK_IMPACT_BPS: u64 = 50;
/// PumpSwap pool: at most 0.25% of effective quote reserves.
pub const MAX_AMM_BUYBACK_IMPACT_BPS: u64 = 25;
/// Divisor applied to pump.fun's non-LP fee to get the impact cap.
pub const IMPACT_CAP_FEE_DIVISOR: u64 = 2;

/// Slippage tolerance a vault may configure. It is measured against the
/// constant-product quote AFTER pump.fun's current trade fee (read on-chain),
/// so it only has to cover rounding and price movement, not the fee.
pub const MIN_BUYBACK_SLIPPAGE_BPS: u16 = 50;
pub const MAX_BUYBACK_SLIPPAGE_BPS: u16 = 1_000;

/// Smallest allowed pause between two buybacks of the same vault.
pub const MIN_BUYBACK_INTERVAL_SECS: i64 = 10;
/// Longest pause a creator may configure: a "locked buyback share" must not
/// be throttled into uselessness.
pub const MAX_BUYBACK_INTERVAL_SECS: i64 = 24 * 60 * 60;
/// Smallest per-call maximum a creator may configure (0.01 SOL).
pub const MIN_BUYBACK_MAX_SPEND_LAMPORTS: u64 = 10_000_000;
/// No buyback happens while the bucket (or what the venue allows) is below
/// this, so the interval cannot be burnt on dust.
pub const MIN_BUYBACK_SPEND_LAMPORTS: u64 = 1_000_000;
/// A buyback must spend at least this share of the most the limits allow
/// (min of bucket, per-call maximum, impact cap, what the curve has left).
/// Whoever consumes the interval therefore does (almost) all the work the
/// interval permits.
pub const MIN_BUYBACK_FILL_BPS: u64 = 9_000;

/// Upper bound for cliff and for vesting duration of the dev-buy lock.
pub const MAX_DEV_LOCK_SECS: i64 = 10 * 365 * 24 * 60 * 60;

/// Leaves per rewards epoch (the claimed bitmap lives in the epoch account,
/// which must stay under the 10 KiB a CPI-created account may have).
pub const MAX_REWARD_LEAVES: u32 = 64_000;
/// 64,000 leaves need 16 levels; a 16-hash proof keeps a token claim under
/// the transaction size limit.
pub const MAX_PROOF_LEN: usize = 16;
pub const MAX_CLAIM_WINDOW_SECS: i64 = 365 * 24 * 60 * 60;
/// One epoch may reserve at most this share of the holder bucket.
pub const MAX_EPOCH_BUCKET_BPS: u64 = 5_000;

// Time locks. The `short-timelocks` cargo feature exists ONLY so the local
// integration tests can wait them out; a binary built with it must never be
// deployed anywhere real (initialize_platform logs a loud warning in it).
#[cfg(not(feature = "short-timelocks"))]
mod timelocks {
    /// Hard floor of Platform.min_claim_window_secs and of every epoch's window.
    pub const MIN_CLAIM_WINDOW_SECS: i64 = 3 * 24 * 60 * 60;
    /// Challenge delay between posting a rewards epoch and its first claim;
    /// also the minimum spacing between two epochs of one vault.
    pub const REWARDS_CLAIM_DELAY_SECS: i64 = 24 * 60 * 60;
    /// Delay before a proposed rewards authority can take over.
    pub const REWARDS_AUTHORITY_TIMELOCK_SECS: i64 = 48 * 60 * 60;
    /// Wait between note_completion and the fallback latch_graduation.
    pub const LATCH_FALLBACK_SECS: i64 = 3_600;
    /// Milestone trigger (V2 spec 6.3).
    pub const INTERVAL_SECS: i64 = 300;
    pub const PAIR_MIN_SLOTS: u64 = 25;
    pub const REARM_COOLDOWN_SECS: i64 = 900;
    pub const MIN_CONFIRM_SECS: i64 = 3_600;
    pub const MIN_CONFIRM_SECS_DEV: i64 = 21_600;
    /// MIN_CONFIRM_SLOTS = confirm_secs * 2 in production.
    pub const fn min_confirm_slots(confirm_secs: i64) -> u64 {
        (confirm_secs as u64) * 2
    }
    pub const MAX_SAMPLE_AGE_SLOTS: u64 = 864_000;
    pub const MIN_SAMPLE_PERIOD_SLOTS: u64 = 9_000;
    /// Reserve deadline: at least this far ahead, at most MAX_RESERVE_DEADLINE_SECS.
    pub const MIN_RESERVE_DEADLINE_SECS: i64 = 7 * 24 * 60 * 60;
    // ---- version 3 ----
    /// F1: shortest rewards stall period a creator may set (14 days of notice).
    pub const MIN_REWARDS_STALL_SECS: u32 = 14 * 24 * 60 * 60;
    /// F5: shortest and longest hold of the creator share.
    pub const MIN_TRIAL_SECS: u32 = 3 * 24 * 60 * 60;
    /// F5: how long after the hold ends the creator may still collect it.
    pub const TRIAL_COMMIT_WINDOW_SECS: i64 = 14 * 24 * 60 * 60;
    /// F6: floor on cliff + vesting when the clock starts at graduation, so
    /// "vesting from graduation" can never mean "everything the same second".
    pub const MIN_GRAD_VEST_SECS: i64 = 7 * 24 * 60 * 60;
    /// F7: shortest deadline a claim link may carry.
    pub const MIN_HELD_DEADLINE_SECS: i64 = 30 * 24 * 60 * 60;
}
#[cfg(feature = "short-timelocks")]
mod timelocks {
    pub const MIN_CLAIM_WINDOW_SECS: i64 = 5;
    pub const REWARDS_CLAIM_DELAY_SECS: i64 = 6;
    pub const REWARDS_AUTHORITY_TIMELOCK_SECS: i64 = 8;
    pub const LATCH_FALLBACK_SECS: i64 = 4;
    pub const INTERVAL_SECS: i64 = 2;
    pub const PAIR_MIN_SLOTS: u64 = 2;
    pub const REARM_COOLDOWN_SECS: i64 = 2;
    pub const MIN_CONFIRM_SECS: i64 = 24;
    pub const MIN_CONFIRM_SECS_DEV: i64 = 24;
    pub const fn min_confirm_slots(_confirm_secs: i64) -> u64 {
        24
    }
    pub const MAX_SAMPLE_AGE_SLOTS: u64 = 2_000;
    pub const MIN_SAMPLE_PERIOD_SLOTS: u64 = 4;
    pub const MIN_RESERVE_DEADLINE_SECS: i64 = 20;
    // ---- version 3 ----
    pub const MIN_REWARDS_STALL_SECS: u32 = 20;
    pub const MIN_TRIAL_SECS: u32 = 4;
    pub const TRIAL_COMMIT_WINDOW_SECS: i64 = 8;
    pub const MIN_GRAD_VEST_SECS: i64 = 10;
    pub const MIN_HELD_DEADLINE_SECS: i64 = 20;
}
pub use timelocks::*;

pub const PLATFORM_SEED: &[u8] = b"platform";
pub const VAULT_SEED: &[u8] = b"vault";
pub const INBOX_SEED: &[u8] = b"inbox";
pub const DEV_LOCK_SEED: &[u8] = b"dev_lock";
pub const EPOCH_SEED: &[u8] = b"epoch";

pub const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");

/// Lent by the signer (launcher in dev_buy, cranker in the buybacks) to the
/// inbox for the duration of a pump.fun trade. pump.fun charges the buyer rent
/// on top of the spend in some cases (first trade: volume accumulator; after a
/// pump.fun layout upgrade: curve / pool top-up). That rent is taken from this
/// cushion, never from a fee bucket; the unused part is returned in the same
/// instruction.
pub const RENT_CUSHION_LAMPORTS: u64 = 10_000_000;

pub const MILESTONES_SEED: &[u8] = b"milestones";
pub const DEV_EPOCH_SEED: &[u8] = b"dev_epoch";

pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
pub const COMPUTE_BUDGET_ID: Pubkey = pubkey!("ComputeBudget111111111111111111111111111111");

// ---- quote kinds ----
pub const QUOTE_SOL: u8 = 0;
pub const QUOTE_USDC: u8 = 1;
/// A quote-control mint: plain SPL Token, no freeze authority.
pub const QUOTE_CONTROL: u8 = 2;
/// Another pump.fun coin (one coin deep).
pub const QUOTE_PUMP_COIN: u8 = 3;

/// Lamports the launcher of a custom pair (kinds 2 and 3) leaves on the inbox
/// for the rents pump.fun charges in the vault's own calls; refunded to
/// crankers on chain, never spent on anything else.
pub const CUSTOM_PAIR_RENT_PREPAY_LAMPORTS: u64 = 12_000_000;
/// Token quotes: per-call maximum floor = seed / this; minimum spend = seed / the next.
pub const SEED_MAX_SPEND_DIVISOR: u64 = 3_000;
pub const SEED_MIN_SPEND_DIVISOR: u64 = 30_000;

pub const MAX_TEAM: usize = 8;
pub const MAX_MILESTONES: usize = 8;
pub const RING_LEN: usize = 16;
pub const MAX_DEV_RELEASE_BPS: u16 = 2_500;
pub const MAX_CONFIRM_SECS: i64 = 2_016 * INTERVAL_SECS;
pub const MAX_BAD_DIVISOR: u16 = 10;
pub const MAX_RESERVE_DEADLINE_SECS: i64 = 730 * 24 * 60 * 60;
pub const MAX_SAMPLE_PERIOD_SLOTS: u64 = 432_000;
pub const MIN_LOYALTY_LOOKBACK_SECS: i64 = 86_400;
pub const MAX_LOYALTY_LOOKBACK_SECS: i64 = 2_592_000;
/// 10,000 coins .. 1,000,000 coins (6 decimals).
pub const MIN_ELIGIBLE_BALANCE_FLOOR: u64 = 10_000_000_000;
pub const MIN_ELIGIBLE_BALANCE_CEIL: u64 = 1_000_000_000_000;
pub const DEV_MIN_LEAF_DIVISOR: u64 = 10_000;
pub const MAX_DEV_LEAVES: u32 = 10_000;
/// Fixed supply used for every milestone reading (1e9 coins, 6 decimals).
pub const FIXED_SUPPLY: u128 = 1_000_000_000_000_000;

// ---------------------------------------------------------------------------
// version 3
// ---------------------------------------------------------------------------

// ---- F1: the rewards stall fallback ----
/// SOL coins: the holder bucket must hold at least this much before the stall
/// clock runs, so dust can never trigger the fallback. Equals the keeper's
/// own smallest reward round.
pub const REWARDS_STALL_FLOOR_LAMPORTS: u64 = 50_000_000;
/// Token quotes: the floor is max(seed / this, 1), which is five times the
/// keeper's smallest round (seed / 3_000).
pub const REWARDS_STALL_FLOOR_SEED_DIVISOR: u64 = 600;
/// Longest stall period a creator may set.
pub const MAX_REWARDS_STALL_SECS: u32 = 365 * 24 * 60 * 60;
/// A reward round only restarts the stall clock when it takes at least this
/// share (1 / 10) of the bucket. A dust round leaves the clock alone.
pub const STALL_RESET_DIVISOR: u64 = 10;

// ---- F3: the early-buy window (recorded on chain, applied off chain) ----
pub const MAX_SNIPER_WINDOW_SLOTS: u8 = 150;

// ---- F5: the creator holds its share first ----
pub const MAX_TRIAL_SECS: u32 = 90 * 24 * 60 * 60;
/// Vault.trial_state
pub const TRIAL_OFF: u8 = 0;
pub const TRIAL_RUNNING: u8 = 1;
pub const TRIAL_COLLECTED: u8 = 2;
pub const TRIAL_WALKED: u8 = 3;
pub const TRIAL_LAPSED: u8 = 4;
/// forfeit() reasons, carried in TrialForfeited.reason.
pub const FORFEIT_WALKED: u8 = 0;
pub const FORFEIT_LAPSED: u8 = 1;

// ---- F6: when the dev lock's clock starts ----
pub const DEV_VEST_FROM_BUY: u8 = 0;
pub const DEV_VEST_FROM_GRADUATION: u8 = 1;

// ---- F7: a team share held for a claim link ----
pub const HELD_SEED: &[u8] = b"held";
pub const MAX_HELD_DEADLINE_SECS: i64 = 730 * 24 * 60 * 60;
/// HeldShare.kind. Only one kind exists; the byte is there so a later kind
/// cannot be mistaken for this one.
pub const HELD_KIND_LINK: u8 = 1;
/// HeldShare.status
pub const HELD_STATUS_OPEN: u8 = 0;
pub const HELD_STATUS_CLAIMED: u8 = 2;
pub const HELD_STATUS_EXPIRED: u8 = 3;
