use anchor_lang::prelude::*;

use crate::errors::VaultError;

/// Singleton platform configuration. PDA: ["platform"].
#[account]
#[derive(InitSpace)]
pub struct Platform {
    pub admin: Pubkey,
    /// Receives the platform fee bucket of every vault (pay_platform).
    pub treasury: Pubkey,
    /// The only key allowed to post holder-reward merkle roots. TRUSTED: the
    /// program cannot check that a root matches real token holdings.
    pub rewards_authority: Pubkey,
    /// Fee for vaults created from now on. Existing vaults keep their snapshot.
    pub platform_fee_bps: u16,
    /// Shortest claim window a rewards epoch may have.
    pub min_claim_window_secs: i64,
    pub bump: u8,
    /// Set by update_platform; becomes admin only when it signs accept_admin.
    /// The default key means "no transfer pending".
    pub pending_admin: Pubkey,
    /// Independent veto key: can cancel a rewards epoch and veto a pending
    /// rewards-authority change. Only the guardian itself can replace it; the
    /// admin cannot.
    pub guardian: Pubkey,
    /// Proposed by the admin; takes effect only through
    /// apply_rewards_authority once `rewards_authority_effective_at` passed.
    pub pending_rewards_authority: Pubkey,
    pub rewards_authority_effective_at: i64,
    pub _reserved: [u8; 64],
}

/// Per-coin rules and accounting. PDA: ["vault", mint].
///
/// The lamports themselves sit on the inbox PDA ["inbox", mint], a system-owned
/// account with no data that is the coin's `creator` on pump.fun. The numbers
/// below say how those lamports are earmarked.
#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub mint: Pubkey,
    /// The launcher. May change rules until `locked`, runs the dev buy.
    pub authority: Pubkey,
    /// Receives the creator bucket and the vested dev tokens.
    pub creator_wallet: Pubkey,
    pub bump: u8,
    pub inbox_bump: u8,
    /// Once true the rules below can never change again.
    pub locked: bool,

    // ---- rules ----
    /// Snapshot of Platform.platform_fee_bps at init. Taken first.
    pub platform_fee_bps: u16,
    /// Split of what is left after the platform fee. Sums to 10000.
    pub buyback_bps: u16,
    pub holders_bps: u16,
    pub creator_bps: u16,
    pub buyback_max_spend_lamports: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,

    // ---- buckets (lamports held by the inbox) ----
    pub buyback_lamports: u64,
    /// Holder rewards not yet assigned to an epoch.
    pub rewards_lamports: u64,
    /// Holder rewards assigned to open epochs and not yet claimed.
    pub rewards_reserved_lamports: u64,
    pub creator_lamports: u64,
    pub platform_lamports: u64,
    /// Launcher's deposit for the dev buy, not fee income.
    pub dev_buy_pending_lamports: u64,

    // ---- lifetime counters ----
    pub total_collected_lamports: u64,
    pub total_buyback_spent_lamports: u64,
    pub total_tokens_burned: u64,
    pub total_rewards_claimed_lamports: u64,
    pub total_creator_paid_lamports: u64,
    pub total_platform_paid_lamports: u64,
    pub last_buyback_ts: i64,
    pub next_epoch: u64,

    // ---- dev-buy lock (immutable after init) ----
    pub dev_cliff_secs: i64,
    pub dev_vesting_secs: i64,
    pub dev_buy_done: bool,
    pub dev_lock_start_ts: i64,
    pub dev_locked_tokens: u64,
    pub dev_released_tokens: u64,

    pub created_at: i64,
    /// True once the program has checked that the coin exists on pump.fun,
    /// that its creator is this vault's inbox and that it is a coin type the
    /// vault can serve. Nothing is booked or paid before that.
    pub active: bool,
    /// Rate limit for rewards epochs (one per challenge delay).
    pub last_epoch_posted_at: i64,
    pub _reserved: [u8; 64],
}

impl Vault {
    /// Lamports on the inbox that already belong to a bucket.
    pub fn accounted(&self) -> Result<u64> {
        self.buyback_lamports
            .checked_add(self.rewards_lamports)
            .and_then(|v| v.checked_add(self.rewards_reserved_lamports))
            .and_then(|v| v.checked_add(self.creator_lamports))
            .and_then(|v| v.checked_add(self.platform_lamports))
            .and_then(|v| v.checked_add(self.dev_buy_pending_lamports))
            .ok_or_else(|| error!(VaultError::MathOverflow))
    }

    /// Dev tokens vested at `now`: nothing before the cliff ends, then linear
    /// over `dev_vesting_secs` (everything at once if that is 0).
    pub fn dev_vested(&self, now: i64) -> Result<u64> {
        if !self.dev_buy_done || self.dev_locked_tokens == 0 {
            return Ok(0);
        }
        let cliff_end = self
            .dev_lock_start_ts
            .checked_add(self.dev_cliff_secs)
            .ok_or(VaultError::MathOverflow)?;
        if now < cliff_end {
            return Ok(0);
        }
        let elapsed = now.checked_sub(cliff_end).ok_or(VaultError::MathOverflow)?;
        if self.dev_vesting_secs == 0 || elapsed >= self.dev_vesting_secs {
            return Ok(self.dev_locked_tokens);
        }
        let v = (self.dev_locked_tokens as u128)
            .checked_mul(elapsed as u128)
            .ok_or(VaultError::MathOverflow)?
            / (self.dev_vesting_secs as u128);
        u64::try_from(v).map_err(|_| error!(VaultError::MathOverflow))
    }
}

/// One holder-rewards distribution. PDA: ["epoch", vault, epoch_id (u64 LE)].
#[account]
pub struct RewardEpoch {
    pub vault: Pubkey,
    pub epoch_id: u64,
    pub merkle_root: [u8; 32],
    pub total_lamports: u64,
    pub claimed_lamports: u64,
    pub num_leaves: u32,
    pub claimed_count: u32,
    pub posted_at: i64,
    /// Claims are rejected before this time (challenge delay after posting).
    pub claim_start: i64,
    pub expires_at: i64,
    /// Smallest leaf the epoch pays: the rent-exempt minimum of an empty
    /// account at posting time. The tree builder must aggregate or carry over
    /// anything smaller.
    pub min_leaf_lamports: u64,
    /// Paid the account's rent; gets it back when the epoch is expired.
    pub payer: Pubkey,
    pub bump: u8,
    /// One bit per leaf index.
    pub claimed_bitmap: Vec<u8>,
}

impl RewardEpoch {
    pub const FIXED: usize = 32 + 8 + 32 + 8 + 8 + 4 + 4 + 8 + 8 + 8 + 8 + 32 + 1;

    pub fn space(num_leaves: u32) -> usize {
        8 + Self::FIXED + 4 + (num_leaves as usize).div_ceil(8)
    }

    pub fn is_claimed(&self, index: u32) -> bool {
        let byte = (index / 8) as usize;
        self.claimed_bitmap
            .get(byte)
            .map(|b| b & (1u8 << (index % 8)) != 0)
            .unwrap_or(true)
    }

    pub fn set_claimed(&mut self, index: u32) {
        let byte = (index / 8) as usize;
        if let Some(b) = self.claimed_bitmap.get_mut(byte) {
            *b |= 1u8 << (index % 8);
        }
    }
}
