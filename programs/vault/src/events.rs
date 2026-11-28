use anchor_lang::prelude::*;

#[event]
pub struct PlatformInitialized {
    pub guardian: Pubkey,
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub rewards_authority: Pubkey,
    pub platform_fee_bps: u16,
    pub min_claim_window_secs: i64,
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
}

#[event]
pub struct VaultActivated {
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub inbox: Pubkey,
}

#[event]
pub struct VaultClosed {
    pub mint: Pubkey,
    pub authority: Pubkey,
    pub refunded_lamports: u64,
}

#[event]
pub struct RewardsEpochCancelled {
    pub mint: Pubkey,
    pub epoch_id: u64,
    pub claimed_lamports: u64,
    pub returned_lamports: u64,
}

#[event]
pub struct VaultInitialized {
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub inbox: Pubkey,
    pub authority: Pubkey,
    pub creator_wallet: Pubkey,
    pub platform_fee_bps: u16,
    pub buyback_bps: u16,
    pub holders_bps: u16,
    pub creator_bps: u16,
    pub buyback_max_spend_lamports: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    pub locked: bool,
    pub dev_buy_lamports: u64,
    pub dev_cliff_secs: i64,
    pub dev_vesting_secs: i64,
}

#[event]
pub struct RulesUpdated {
    pub mint: Pubkey,
    pub creator_wallet: Pubkey,
    pub buyback_bps: u16,
    pub holders_bps: u16,
    pub creator_bps: u16,
    pub buyback_max_spend_lamports: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    pub locked: bool,
}

#[event]
pub struct FeesCollected {
    pub mint: Pubkey,
    /// Lamports newly allocated by this call.
    pub amount: u64,
    pub to_platform: u64,
    pub to_buyback: u64,
    pub to_holders: u64,
    pub to_creator: u64,
    /// Rounding remainder left unallocated; it is included in the next call.
    pub dust: u64,
    /// True when pump.fun's sweep + collect were invoked by this call.
    pub via_pump_cpi: bool,
    /// True when this call also pulled the PumpSwap pool's creator fees
    /// (collect_amm).
    pub via_amm_cpi: bool,
    /// `collect` only: the bonding curve is complete, so new creator fees now
    /// accrue on the PumpSwap pool and need `collect_amm`.
    pub curve_complete: bool,
}

#[event]
pub struct BuybackBurned {
    pub mint: Pubkey,
    pub lamports_spent: u64,
    pub tokens_bought: u64,
    pub tokens_burned: u64,
    pub min_tokens_out: u64,
    pub buyback_lamports_left: u64,
    /// Rent pump.fun charged on top of the spend; paid by the cranker.
    pub rent_paid_by_cranker: u64,
    /// false = pump.fun bonding curve, true = PumpSwap pool.
    pub on_amm: bool,
}

#[event]
pub struct DevBuyExecuted {
    pub mint: Pubkey,
    pub lamports_spent: u64,
    pub tokens_locked: u64,
    pub lock_start_ts: i64,
    pub cliff_secs: i64,
    pub vesting_secs: i64,
}

#[event]
pub struct DevBuyCancelled {
    pub mint: Pubkey,
    pub refunded_lamports: u64,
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
    pub total_lamports: u64,
    pub num_leaves: u32,
    pub claim_start: i64,
    pub expires_at: i64,
    pub min_leaf_lamports: u64,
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
    pub claimed_lamports: u64,
    pub returned_lamports: u64,
}

#[event]
pub struct CreatorPaid {
    pub mint: Pubkey,
    pub creator_wallet: Pubkey,
    pub amount: u64,
}

#[event]
pub struct PlatformPaid {
    pub mint: Pubkey,
    pub treasury: Pubkey,
    pub amount: u64,
}
