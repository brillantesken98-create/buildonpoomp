use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VaultError;

/// Singleton platform configuration. PDA: ["platform"].
#[account]
#[derive(InitSpace)]
pub struct Platform {
    pub admin: Pubkey,
    /// Receives the platform fee bucket of every vault (pay_platform).
    pub treasury: Pubkey,
    /// The only key allowed to post merkle roots (fee rewards and dev-token
    /// releases) and to run sampling periods. TRUSTED: the program cannot
    /// check that a root matches real token holdings.
    pub rewards_authority: Pubkey,
    /// Fee for vaults created from now on. Existing vaults keep their snapshot.
    pub platform_fee_bps: u16,
    /// Shortest claim window a rewards epoch may have.
    pub min_claim_window_secs: i64,
    pub bump: u8,
    /// Set by update_platform; becomes admin only when it signs accept_admin.
    pub pending_admin: Pubkey,
    /// Independent veto key. Only the guardian itself can replace it.
    pub guardian: Pubkey,
    pub pending_rewards_authority: Pubkey,
    pub rewards_authority_effective_at: i64,
    /// Bit 0 SOL (always on), bit 1 USDC, bit 2 quote-control SPL mint,
    /// bit 3 pump.fun coin. Checked in init_vault only.
    pub allowed_quote_kinds: u8,
    pub _reserved: [u8; 63],
}

/// One fee split. Sums to 10_000 of what is left after the platform fee.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, InitSpace, PartialEq, Eq)]
pub struct Split {
    pub buyback_bps: u16,
    pub holders_bps: u16,
    pub creator_bps: u16,
    pub reserve_bps: u16,
}

impl Split {
    pub fn sum(&self) -> u64 {
        self.buyback_bps as u64 + self.holders_bps as u64 + self.creator_bps as u64 + self.reserve_bps as u64
    }
}

/// One team wallet and its share of the creator share. Shares sum to 10_000.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, InitSpace, PartialEq, Eq)]
pub struct TeamMember {
    pub wallet: Pubkey,
    pub bps: u16,
}

/// Per-coin rules and accounting. PDA: ["vault", mint].
///
/// Every amount is in quote units (lamports for a SOL coin). SOL sits on the
/// inbox PDA ["inbox", mint]; a token quote sits in the inbox's associated
/// token account for `quote_mint`.
#[account]
#[derive(InitSpace)]
pub struct Vault {
    // ---- identity ----
    pub mint: Pubkey,
    /// The launcher. May change rules until `locked`, runs the dev buy.
    pub authority: Pubkey,
    /// Receives vested dev tokens only (fees go to `team`).
    pub creator_wallet: Pubkey,
    pub bump: u8,
    pub inbox_bump: u8,
    pub created_at: i64,
    /// True once the program has checked the coin pump.fun created.
    pub active: bool,
    /// Once true the rules can never change again.
    pub locked: bool,

    // ---- quote (immutable) ----
    pub quote_mint: Pubkey,
    pub quote_token_program: Pubkey,
    pub quote_kind: u8,
    pub quote_decimals: u8,
    /// Curve's initial_virtual_quote_reserves, read at binding.
    pub seed: u64,
    /// Milestone reading at which the curve completes, computed at binding.
    pub grad_cap: u64,
    /// Curve's own creator rate at binding (0 = schedule). A record only.
    pub pump_creator_fee_bps_at_launch: u16,
    /// Kinds 2 and 3: what is left of the launcher's rent prepayment.
    pub rent_prepaid_lamports: u64,

    // ---- rules ----
    pub platform_fee_bps: u16,
    /// [0] while on the bonding curve, [1] after the graduation latch.
    pub splits: [Split; 2],
    pub team: [TeamMember; 8],
    pub team_len: u8,
    pub buyback_max_spend: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    pub loyalty_mode: u8,
    pub loyalty_boost_bps: u16,
    pub loyalty_lookback_secs: i64,
    pub min_eligible_balance: u64,
    pub reserve_deadline_ts: i64,

    // ---- graduation / binding ----
    pub graduated: bool,
    pub graduated_at: i64,
    pub graduated_slot: u64,
    pub completion_noted_at: i64,
    /// 0 = attached. Latch: pump.fun redirected the coin's creator fees.
    pub detached_at: i64,

    // ---- buckets ----
    pub buyback_amount: u64,
    pub rewards_amount: u64,
    pub rewards_reserved_amount: u64,
    pub platform_amount: u64,
    pub dev_buy_pending_amount: u64,
    pub reserve_amount: u64,
    pub reserve_cum_bps: u16,
    pub team_owed: [u64; 8],

    // ---- counters ----
    pub total_collected: u64,
    pub total_buyback_spent: u64,
    /// Burns the vault made (buybacks and expired dev epochs).
    pub total_tokens_burned: u64,
    pub total_rewards_claimed: u64,
    pub total_team_paid: u64,
    pub total_platform_paid: u64,
    pub total_reserve_booked: u64,
    pub total_reserve_released: u64,
    pub last_buyback_ts: i64,
    pub next_epoch: u64,
    pub last_epoch_posted_at: i64,

    // ---- dev lock ----
    pub dev_cliff_secs: i64,
    pub dev_vesting_secs: i64,
    pub dev_buy_done: bool,
    pub dev_lock_start_ts: i64,
    pub dev_locked_tokens: u64,
    /// What went to the creator.
    pub dev_released_tokens: u64,
    pub dev_has_shares: bool,
    pub dev_holder_alloc_tokens: u64,
    pub dev_dist_pending_tokens: u64,
    pub dev_dist_reserved_tokens: u64,
    pub dev_dist_claimed_tokens: u64,
    pub dev_dist_burned_tokens: u64,
    pub next_dev_epoch: u64,
    pub last_dev_epoch_posted_at: i64,

    // ---- sampling ----
    pub sample_commitment: [u8; 32],
    pub sample_period_index: u64,
    pub sample_period_start_slot: u64,
    pub sample_period_slots: u64,
    pub sample_periods_revealed: u64,
    pub last_revealed_end_slot: u64,

    // ---- milestone table summary (immutable, copied at init so binding
    //      does not need the milestones account) ----
    pub has_milestones: bool,
    pub ms_first_threshold: u64,
    /// Lowest threshold among milestones with a dev share (0 = none).
    pub ms_min_dev_threshold: u64,

    pub _reserved: [u8; 64],
}

impl Vault {
    pub fn is_sol(&self) -> bool {
        self.quote_kind == QUOTE_SOL
    }

    pub fn is_custom_pair(&self) -> bool {
        self.quote_kind == QUOTE_CONTROL || self.quote_kind == QUOTE_PUMP_COIN
    }

    pub fn phase(&self) -> usize {
        if self.graduated {
            1
        } else {
            0
        }
    }

    pub fn team_owed_sum(&self) -> Result<u64> {
        let mut s: u64 = 0;
        for v in self.team_owed.iter() {
            s = s.checked_add(*v).ok_or(VaultError::MathOverflow)?;
        }
        Ok(s)
    }

    /// Quote units that already belong to a bucket.
    pub fn accounted(&self) -> Result<u64> {
        self.buyback_amount
            .checked_add(self.rewards_amount)
            .and_then(|v| v.checked_add(self.rewards_reserved_amount))
            .and_then(|v| v.checked_add(self.platform_amount))
            .and_then(|v| v.checked_add(self.dev_buy_pending_amount))
            .and_then(|v| v.checked_add(self.reserve_amount))
            .and_then(|v| v.checked_add(self.team_owed_sum().ok()?))
            .ok_or_else(|| error!(VaultError::MathOverflow))
    }

    /// The part of the dev lock that vests to the creator.
    pub fn dev_creator_portion(&self) -> Result<u64> {
        self.dev_locked_tokens
            .checked_sub(self.dev_holder_alloc_tokens)
            .ok_or_else(|| error!(VaultError::MathOverflow))
    }

    /// Creator-portion dev tokens vested at `now`: nothing before the cliff
    /// ends, then linear over `dev_vesting_secs` (everything at once if 0).
    pub fn dev_vested(&self, now: i64) -> Result<u64> {
        let portion = self.dev_creator_portion()?;
        if !self.dev_buy_done || portion == 0 {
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
            return Ok(portion);
        }
        let v = (portion as u128)
            .checked_mul(elapsed as u128)
            .ok_or(VaultError::MathOverflow)?
            / (self.dev_vesting_secs as u128);
        u64::try_from(v).map_err(|_| error!(VaultError::MathOverflow))
    }

    /// What the dev lock account must hold at least.
    pub fn dev_lock_owed(&self) -> Result<u64> {
        let creator = self
            .dev_creator_portion()?
            .checked_sub(self.dev_released_tokens)
            .ok_or(VaultError::MathOverflow)?;
        let holders = self
            .dev_holder_alloc_tokens
            .checked_sub(self.dev_dist_claimed_tokens)
            .and_then(|v| v.checked_sub(self.dev_dist_burned_tokens))
            .ok_or(VaultError::MathOverflow)?;
        creator.checked_add(holders).ok_or_else(|| error!(VaultError::MathOverflow))
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, InitSpace)]
pub struct Milestone {
    /// Market cap in quote units (price x fixed 1e15 supply).
    pub threshold: u64,
    /// F4: share of ALL reserve fees, cumulative.
    pub reserve_release_bps: u16,
    /// F5: share of dev_locked_tokens, at most 2_500.
    pub dev_release_bps: u16,
    /// 0 = not fired.
    pub fired_at: i64,
    pub fired_slot: u64,
    pub window_start_slot_at_fire: u64,
    pub good_at_fire: u16,
    pub bad_at_fire: u16,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, InitSpace)]
pub struct Observation {
    pub slot: u64,
    pub ts: i64,
    pub market_cap: u64,
    pub depth: u64,
    pub on_pool: bool,
}

/// Milestone table (immutable) and trigger state. PDA: ["milestones", mint].
#[account]
#[derive(InitSpace)]
pub struct Milestones {
    pub vault: Pubkey,
    pub bump: u8,
    pub count: u8,
    /// Index of the first milestone not fired.
    pub next: u8,
    pub confirm_secs: i64,
    /// N = confirm_secs / INTERVAL_SECS.
    pub intervals: u16,
    pub window_open: bool,
    /// Window confirmed, waiting for fire_milestone.
    pub ready: bool,
    pub window_start_ts: i64,
    pub window_start_slot: u64,
    pub good: u16,
    pub bad: u16,
    pub cur_idx: u16,
    pub cur_bad: bool,
    /// 0 = no reading at or above the threshold yet in this interval.
    pub cur_first_ok_slot: u64,
    pub cur_last_ok_slot: u64,
    pub cur_min: u64,
    pub last_reading_ts: i64,
    pub last_disarm_ts: i64,
    pub items: [Milestone; 8],
    /// Last 16 readings, for interfaces and audits; not used by the rules.
    pub ring: [Observation; 16],
    pub ring_head: u8,
    /// F5: dev tokens each fired milestone released that no epoch has taken
    /// yet. A dev epoch names one milestone and can take at most this much.
    /// Sums to Vault.dev_dist_pending_tokens.
    pub dev_pending: [u64; 8],
}

/// One merkle distribution. Fee rewards: PDA ["epoch", vault, id u64 LE],
/// asset 0 (quote). Dev tokens: PDA ["dev_epoch", vault, id u64 LE], asset 1
/// (the coin). The two never share an address, so a leaf of one can never be
/// claimed in the other.
#[account]
pub struct RewardEpoch {
    pub vault: Pubkey,
    pub epoch_id: u64,
    pub merkle_root: [u8; 32],
    pub total_amount: u64,
    pub claimed_amount: u64,
    pub num_leaves: u32,
    pub claimed_count: u32,
    pub posted_at: i64,
    /// Claims are rejected before this time (challenge delay after posting).
    pub claim_start: i64,
    pub expires_at: i64,
    pub min_leaf_amount: u64,
    /// Paid the account's rent; gets it back when the epoch is closed.
    pub payer: Pubkey,
    pub bump: u8,
    /// 0 quote (fee rewards), 1 coin (dev tokens).
    pub asset: u8,
    /// keccak of the published epoch file.
    pub commitment: [u8; 32],
    /// The vault's loyalty_mode when posted.
    pub weighting: u8,
    /// Dev epochs: the fired milestone this epoch pays.
    pub milestone_index: u8,
    /// One bit per leaf index.
    pub claimed_bitmap: Vec<u8>,
}

pub const ASSET_QUOTE: u8 = 0;
pub const ASSET_COIN: u8 = 1;

impl RewardEpoch {
    pub const FIXED: usize = 32 + 8 + 32 + 8 + 8 + 4 + 4 + 8 + 8 + 8 + 8 + 32 + 1 + 1 + 32 + 1 + 1;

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
