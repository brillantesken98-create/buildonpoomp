//! Every state change emits one of these. Amounts are in quote units unless
//! the field name says tokens or lamports.
use anchor_lang::prelude::*;

use crate::state::{Split, TeamMember};

#[event]
pub struct PlatformInitialized {
    pub guardian: Pubkey,
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub rewards_authority: Pubkey,
    pub platform_fee_bps: u16,
    pub min_claim_window_secs: i64,
    pub allowed_quote_kinds: u8,
}

#[event]
pub struct PlatformUpdated {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
    pub guardian: Pubkey,
    pub treasury: Pubkey,
    pub rewards_authority: Pubkey,
    pub pending_rewards_authority: Pubkey,
    pub rewards_authority_effective_at: i64,
    pub platform_fee_bps: u16,
    pub min_claim_window_secs: i64,
    pub allowed_quote_kinds: u8,
}

#[event]
pub struct VaultInitialized {
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub inbox: Pubkey,
    pub authority: Pubkey,
    pub creator_wallet: Pubkey,
    pub platform_fee_bps: u16,
    pub quote_mint: Pubkey,
    pub quote_kind: u8,
    pub splits: [Split; 2],
    pub team: Vec<TeamMember>,
    pub buyback_max_spend: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    pub loyalty_mode: u8,
    pub loyalty_boost_bps: u16,
    pub loyalty_lookback_secs: i64,
    pub min_eligible_balance: u64,
    pub reserve_deadline_ts: i64,
    pub locked: bool,
    pub dev_buy_amount: u64,
    pub dev_cliff_secs: i64,
    pub dev_vesting_secs: i64,
    pub dev_has_shares: bool,
    pub milestone_count: u8,
    pub milestone_confirm_secs: i64,
    pub rent_prepaid_lamports: u64,
}

/// Carries the whole rule set, the team list included (spec: TeamUpdated).
#[event]
pub struct RulesUpdated {
    pub mint: Pubkey,
    pub creator_wallet: Pubkey,
    pub splits: [Split; 2],
    pub team: Vec<TeamMember>,
    pub buyback_max_spend: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    pub loyalty_mode: u8,
    pub loyalty_boost_bps: u16,
    pub loyalty_lookback_secs: i64,
    pub min_eligible_balance: u64,
    pub reserve_deadline_ts: i64,
    pub locked: bool,
}

#[event]
pub struct VaultActivated {
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub inbox: Pubkey,
    pub quote_mint: Pubkey,
    pub quote_kind: u8,
    pub quote_decimals: u8,
    pub seed: u64,
    pub grad_cap: u64,
    /// The curve's own creator rate when the vault was bound. pump.fun can
    /// change what is actually charged.
    pub pump_creator_fee_bps_at_launch: u16,
}

#[event]
pub struct VaultClosed {
    pub mint: Pubkey,
    pub authority: Pubkey,
    pub refunded_lamports: u64,
    pub refunded_quote_tokens: u64,
    /// Left on the inbox for ever (creator fees pump.fun paid a vault that
    /// never bound): never the launcher's to take.
    pub left_lamports: u64,
    pub left_quote_tokens: u64,
}

#[event]
pub struct VaultDetached {
    pub mint: Pubkey,
    pub creator_now: Pubkey,
    pub is_holder_reward: bool,
    pub at: i64,
}

#[event]
pub struct CompletionNoted {
    pub mint: Pubkey,
    pub at: i64,
}

#[event]
pub struct Graduated {
    pub mint: Pubkey,
    pub graduated_at: i64,
    pub slot: u64,
    /// 0 = collect, 1 = fallback (latch_graduation).
    pub via: u8,
    pub booked_under_bonding_split: u64,
}

#[event]
pub struct FeesCollected {
    pub mint: Pubkey,
    pub quote_mint: Pubkey,
    pub amount: u64,
    pub to_platform: u64,
    pub to_buyback: u64,
    pub to_holders: u64,
    pub to_creator: u64,
    pub to_reserve: u64,
    /// Part of the reserve share that went straight to the buyback bucket
    /// (fired milestones, deadline passed or vault detached). Included in
    /// neither to_buyback nor to_reserve.
    pub reserve_to_buyback: u64,
    pub dust: u64,
    /// 0 = bonding split, 1 = graduated split.
    pub phase: u8,
    pub pump_called: bool,
    pub via_pump_cpi: bool,
    pub via_amm_cpi: bool,
    pub curve_complete: bool,
}

#[event]
pub struct RentRefunded {
    pub mint: Pubkey,
    pub payer: Pubkey,
    pub lamports: u64,
    pub rent_prepaid_left: u64,
}

#[event]
pub struct InboxLamportsSwept {
    pub mint: Pubkey,
    pub treasury: Pubkey,
    pub lamports: u64,
}

#[event]
pub struct BuybackBurned {
    pub mint: Pubkey,
    pub quote_spent: u64,
    pub tokens_bought: u64,
    pub tokens_burned: u64,
    pub min_tokens_out: u64,
    pub buyback_left: u64,
    pub rent_paid_by_cranker: u64,
    pub on_amm: bool,
    /// Impact cap applied, in hundredths of a basis point of the reserves.
    pub impact_cap_centi_bps: u64,
}

#[event]
pub struct DevBuyExecuted {
    pub mint: Pubkey,
    pub quote_spent: u64,
    pub tokens_locked: u64,
    pub holder_alloc_tokens: u64,
    pub creator_portion_tokens: u64,
    pub lock_start_ts: i64,
    pub cliff_secs: i64,
    pub vesting_secs: i64,
}

#[event]
pub struct DevBuyCancelled {
    pub mint: Pubkey,
    pub refunded: u64,
}

#[event]
pub struct DevTokensReleased {
    pub mint: Pubkey,
    pub creator_wallet: Pubkey,
    pub amount: u64,
    pub total_released: u64,
    pub total_locked: u64,
}

#[event]
pub struct RewardsEpochPosted {
    pub mint: Pubkey,
    pub epoch: Pubkey,
    pub epoch_id: u64,
    pub merkle_root: [u8; 32],
    pub total_amount: u64,
    pub num_leaves: u32,
    pub claim_start: i64,
    pub expires_at: i64,
    pub min_leaf_amount: u64,
    pub commitment: [u8; 32],
    pub weighting: u8,
    pub asset: u8,
}

#[event]
pub struct RewardClaimed {
    pub mint: Pubkey,
    pub epoch_id: u64,
    pub index: u32,
    pub holder: Pubkey,
    pub amount: u64,
}

#[event]
pub struct RewardsEpochExpired {
    pub mint: Pubkey,
    pub epoch_id: u64,
    pub claimed_amount: u64,
    pub returned_amount: u64,
}

#[event]
pub struct RewardsEpochCancelled {
    pub mint: Pubkey,
    pub epoch_id: u64,
    pub claimed_amount: u64,
    pub returned_amount: u64,
}

#[event]
pub struct TeamMemberPaid {
    pub mint: Pubkey,
    pub index: u8,
    pub wallet: Pubkey,
    pub amount: u64,
}

#[event]
pub struct PlatformPaid {
    pub mint: Pubkey,
    pub treasury: Pubkey,
    pub amount: u64,
}

#[event]
pub struct MarketObserved {
    pub mint: Pubkey,
    pub slot: u64,
    pub ts: i64,
    pub market_cap: u64,
    pub depth: u64,
    pub on_pool: bool,
}

#[event]
pub struct MilestoneArmed {
    pub mint: Pubkey,
    pub index: u8,
    pub threshold: u64,
    pub window_start_ts: i64,
    pub window_start_slot: u64,
}

#[event]
pub struct MilestoneDisarmed {
    pub mint: Pubkey,
    pub index: u8,
    /// 0 = more than 10% of intervals had a reading below, 1 = unwatched,
    /// 2 = no reading within one interval of the window's end.
    pub reason: u8,
    pub good: u16,
    pub bad: u16,
}

#[event]
pub struct MilestoneConfirmed {
    pub mint: Pubkey,
    pub index: u8,
    pub good: u16,
    pub bad: u16,
}

#[event]
pub struct MilestoneFired {
    pub mint: Pubkey,
    pub index: u8,
    pub threshold: u64,
    pub window_start_ts: i64,
    pub window_start_slot: u64,
    pub good: u16,
    pub bad: u16,
    pub fired_at: i64,
    pub reserve_released: u64,
    pub dev_tokens_released: u64,
}

#[event]
pub struct ReserveReleased {
    pub mint: Pubkey,
    pub amount: u64,
    /// 0..=7 milestone index, 254 = deadline, 255 = detached.
    pub reason: u8,
    pub reserve_cum_bps: u16,
    pub reserve_left: u64,
}

#[event]
pub struct SamplesCommitted {
    pub mint: Pubkey,
    pub index: u64,
    pub commitment: [u8; 32],
    pub start_slot: u64,
    pub period_slots: u64,
}

#[event]
pub struct SamplesRevealed {
    pub mint: Pubkey,
    pub index: u64,
    pub seed: [u8; 32],
    pub start_slot: u64,
    pub period_slots: u64,
}

#[event]
pub struct SamplesAbandoned {
    pub mint: Pubkey,
    pub index: u64,
    pub start_slot: u64,
    pub period_slots: u64,
    pub by: Pubkey,
}

#[event]
pub struct DevEpochPosted {
    pub mint: Pubkey,
    pub epoch: Pubkey,
    pub epoch_id: u64,
    pub merkle_root: [u8; 32],
    pub total_tokens: u64,
    pub num_leaves: u32,
    pub claim_start: i64,
    pub expires_at: i64,
    pub min_leaf_amount: u64,
    pub commitment: [u8; 32],
    pub weighting: u8,
    pub milestone_index: u8,
}

#[event]
pub struct DevTokensClaimed {
    pub mint: Pubkey,
    pub epoch_id: u64,
    pub index: u32,
    pub holder: Pubkey,
    pub amount: u64,
}

#[event]
pub struct DevEpochExpired {
    pub mint: Pubkey,
    pub epoch_id: u64,
    pub claimed: u64,
    pub burned: u64,
}

#[event]
pub struct DevEpochCancelled {
    pub mint: Pubkey,
    pub epoch_id: u64,
    pub claimed: u64,
    pub returned_to_pending: u64,
}
