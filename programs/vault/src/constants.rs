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
pub const MAX_PROOF_LEN: usize = 24;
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
}
#[cfg(feature = "short-timelocks")]
mod timelocks {
    pub const MIN_CLAIM_WINDOW_SECS: i64 = 5;
    pub const REWARDS_CLAIM_DELAY_SECS: i64 = 6;
    pub const REWARDS_AUTHORITY_TIMELOCK_SECS: i64 = 8;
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
