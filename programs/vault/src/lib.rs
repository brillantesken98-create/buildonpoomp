//! bop_vault version 2: the on-chain half of buildonpump.fun.
//!
//! A coin is created on pump.fun with `creator` = this program's inbox PDA
//! ["inbox", mint]: a system-owned account without data. pump.fun's creator
//! fees therefore land on an address only this program can sign for, and the
//! program pays them out by the rules the launcher chose:
//!
//!   platform fee (snapshot at init, capped)   -> treasury
//!   the rest, split in bps summing to 10000   -> buyback-and-burn
//!   (one split on the bonding curve, one      -> holder rewards (merkle epochs)
//!    after graduation to PumpSwap)            -> team wallets (fixed shares)
//!                                             -> burn reserve (milestones)
//!
//! Every bucket is kept and paid in the coin's quote: SOL (lamports on the
//! inbox), or USDC / a quote-control mint / another pump.fun coin (the inbox's
//! associated token account). Accounting is by balance: whatever the vault
//! holds above the buckets already booked is new income.
//!
//! Nothing is booked, bought or paid until the vault is ACTIVE: the program
//! has read the coin's bonding curve and seen that its creator is this
//! vault's inbox and that coin and quote are types it can serve.
//!
//! Trust that remains, by design (docs/V2_SPEC.md section 13):
//! - merkle roots (fee rewards, dev-token releases) come from the platform's
//!   rewards authority. The program cannot check them against balances; it
//!   limits the damage (challenge delay, guardian veto, one epoch per delay,
//!   caps, time-locked authority changes).
//! - milestone readings can be faked for a moment; a milestone needs a whole
//!   window of them and at least one honest crank defeats a fake.
//! - pump.fun's own admins and this program's upgrade authority.
use anchor_lang::prelude::*;

pub mod constants;
pub mod ctx;
pub mod errors;
pub mod events;
pub mod h_core;
pub mod h_fallback;
pub mod h_held;
pub mod h_milestones;
pub mod h_rewards;
pub mod h_trade;
pub mod h_trial;
pub mod pump;
pub mod state;
pub mod util;

pub use ctx::*;
pub use state::{Split, TeamMember};
pub use util::{min_out_floor, reward_leaf, verify_proof};

declare_id!("2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW");

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitializePlatformArgs {
    pub admin: Pubkey,
    /// Independent veto key for rewards epochs; must differ from the admin
    /// and from the rewards authority.
    pub guardian: Pubkey,
    pub treasury: Pubkey,
    pub rewards_authority: Pubkey,
    pub platform_fee_bps: u16,
    pub min_claim_window_secs: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct UpdatePlatformArgs {
    /// Proposes a new admin; it takes over only by signing accept_admin.
    pub new_admin: Option<Pubkey>,
    pub treasury: Option<Pubkey>,
    /// Proposes a new rewards authority; it takes over only through
    /// apply_rewards_authority after REWARDS_AUTHORITY_TIMELOCK_SECS.
    pub rewards_authority: Option<Pubkey>,
    pub platform_fee_bps: Option<u16>,
    pub min_claim_window_secs: Option<i64>,
    /// Which quote kinds NEW vaults may use (bit 1 USDC, bit 2 quote-control
    /// mint, bit 3 pump.fun coin; SOL is always allowed).
    pub allowed_quote_kinds: Option<u8>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct RulesArgs {
    /// Receives vested dev tokens.
    pub creator_wallet: Pubkey,
    /// [0] while on the bonding curve, [1] after graduation.
    pub splits: [Split; 2],
    /// 1..=8 shares of the creator share, summing to 10_000. The wallets are
    /// the instruction's remaining accounts, in the same order.
    pub team_bps: Vec<u16>,
    /// Quote units.
    pub buyback_max_spend: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    pub loyalty_mode: u8,
    pub loyalty_boost_bps: u16,
    pub loyalty_lookback_secs: i64,
    pub min_eligible_balance: u64,
    pub reserve_deadline_ts: i64,
    /// F1. 0 = no stall fallback. Otherwise the period after which anyone may
    /// send the holder bucket to buy and burn, and burn a stalled dev tranche.
    /// Changing it (switching it on included) restarts both clocks, so every
    /// change costs a full period of notice.
    pub rewards_stall_secs: u32,
    /// true = the rules can never be changed again.
    pub lock: bool,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct MilestoneArgs {
    pub threshold: u64,
    pub reserve_release_bps: u16,
    pub dev_release_bps: u16,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitVaultArgs {
    pub rules: RulesArgs,
    /// The highest platform fee the launcher accepts.
    pub max_platform_fee_bps: u16,
    /// 0 SOL, 1 USDC, 2 quote-control mint, 3 pump.fun coin.
    pub quote_kind: u8,
    /// Quote units the launcher deposits for the locked dev buy (0 = none).
    pub dev_buy_amount: u64,
    pub dev_cliff_secs: i64,
    pub dev_vesting_secs: i64,
    /// 0..=8; must be empty for quote kinds 2 and 3.
    pub milestones: Vec<MilestoneArgs>,
    pub milestone_confirm_secs: i64,
    /// F3. 0 = no early-buy rule. Otherwise how many slots from the coin's
    /// first the rule covers, at most MAX_SNIPER_WINDOW_SLOTS. Immutable, and
    /// recorded only: no on-chain code acts on it, the keeper applies it.
    pub sniper_window_slots: u8,
    /// F6. 0 = the dev lock's clock starts at the dev buy (version 2's
    /// behaviour). 1 = it starts at the graduation latch. Immutable.
    pub dev_vest_start: u8,
    /// F5. 0 = no hold. Otherwise how long the creator's own fee share is held
    /// before it can be collected at all. Immutable.
    pub trial_secs: u32,
}

#[program]
pub mod bop_vault {
    use super::*;

    // ---- platform -------------------------------------------------------

    /// One-time setup. Only the program's upgrade authority may call it.
    pub fn initialize_platform(ctx: Context<InitializePlatform>, args: InitializePlatformArgs) -> Result<()> {
        h_core::initialize_platform(ctx, args)
    }

    /// Admin only. Fee within the hard cap and only for vaults created
    /// afterwards; admin and rewards authority are only proposed here; which
    /// quote kinds new vaults may use.
    pub fn update_platform(ctx: Context<UpdatePlatform>, args: UpdatePlatformArgs) -> Result<()> {
        h_core::update_platform(ctx, args)
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        h_core::accept_admin(ctx)
    }

    pub fn apply_rewards_authority(ctx: Context<ApplyRewardsAuthority>) -> Result<()> {
        h_core::apply_rewards_authority(ctx)
    }

    pub fn veto_rewards_authority(ctx: Context<GuardianOnly>) -> Result<()> {
        h_core::veto_rewards_authority(ctx)
    }

    pub fn set_guardian(ctx: Context<SetGuardian>) -> Result<()> {
        h_core::set_guardian(ctx)
    }

    // ---- vault lifecycle --------------------------------------------------

    /// Creates the vault for a mint. The mint keypair must sign, and pump.fun
    /// must not have created the coin yet (a vault can never be made, or made
    /// again, for a live coin). Takes the
    /// inbox rent reserve, the dev-buy deposit (lamports or quote tokens) and,
    /// on a custom pair, the rent prepayment. Remaining accounts: the team
    /// wallets, in order.
    pub fn init_vault<'info>(ctx: Context<'_, '_, 'info, 'info, InitVault<'info>>, args: InitVaultArgs) -> Result<()> {
        h_core::init_vault(ctx, args)
    }

    /// Vault authority only, and only while the vault is not locked.
    /// Remaining accounts: the team wallets, in order.
    pub fn update_rules<'info>(ctx: Context<'_, '_, 'info, 'info, UpdateRules<'info>>, args: RulesArgs) -> Result<()> {
        h_core::update_rules(ctx, args)
    }

    /// Vault authority only, allowed on a locked vault too: RAISES the
    /// buyback slippage tolerance (never lowers it, never above the hard cap).
    pub fn raise_buyback_slippage(ctx: Context<UpdateRules>, new_slippage_bps: u16) -> Result<()> {
        h_core::raise_buyback_slippage(ctx, new_slippage_bps)
    }

    /// Binds the vault to the coin pump.fun actually created (V2 spec 5.2).
    /// The curve's seed must be inside [min_seed, max_seed]. Permissionless
    /// for SOL and USDC coins; on a custom pair the vault authority must sign
    /// (the range is its protection against a manipulated seed). Refused on a
    /// vault with dev-token milestones (it binds through dev_buy).
    pub fn activate(ctx: Context<Activate>, min_seed: u64, max_seed: u64) -> Result<()> {
        h_core::activate(ctx, min_seed, max_seed)
    }

    /// Vault authority only, for a vault that is not active and cannot be
    /// activated. Returns what the launcher put in (rent reserve, deposit,
    /// rent prepayment) and closes the milestones account. Once pump.fun has
    /// created the coin nothing else leaves the inbox: creator fees that
    /// reached it stay there. On a pump.fun-coin pair the quote coin's curve
    /// account is mandatory.
    pub fn close_unbound_vault(ctx: Context<CloseUnboundVault>) -> Result<()> {
        h_core::close_unbound_vault(ctx)
    }

    // ---- income -----------------------------------------------------------

    /// Permissionless. pump.fun `sweep_creator_fee` + `collect_creator_fee_v2`
    /// for the inbox (skipped when pump.fun has redirected the coin's creator
    /// fees), then books everything new. The first collect that sees the curve
    /// complete books under the bonding split and sets the graduation latch.
    pub fn collect(ctx: Context<Collect>) -> Result<()> {
        h_core::collect(ctx)
    }

    /// Permissionless, after the latch: PumpSwap `sweep_creator_fee` +
    /// `transfer_creator_fees_to_pump_v2` + pump.fun `collect_creator_fee_v2`,
    /// then books under the graduated split.
    pub fn collect_amm(ctx: Context<CollectAmm>) -> Result<()> {
        h_core::collect_amm(ctx)
    }

    /// Permissionless. Records that the curve is complete; starts the wait of
    /// the fallback latch.
    pub fn note_completion(ctx: Context<CurveWatch>) -> Result<()> {
        h_core::note_completion(ctx)
    }

    /// Permissionless, no pump.fun call. Sets the graduation latch when the
    /// coin is detached, or LATCH_FALLBACK_SECS after note_completion.
    pub fn latch_graduation(ctx: Context<Sync>) -> Result<()> {
        h_core::latch_graduation(ctx)
    }

    /// Permissionless. Marks the vault detached when pump.fun no longer pays
    /// the coin's creator fees to the inbox: on the bonding curve, or (after
    /// graduation, when the canonical pool is passed) on the PumpSwap pool.
    pub fn check_binding(ctx: Context<CheckBinding>) -> Result<()> {
        h_core::check_binding(ctx)
    }

    /// Permissionless. Books what is already in the vault without touching
    /// pump.fun.
    pub fn sync(ctx: Context<Sync>) -> Result<()> {
        h_core::sync(ctx)
    }

    /// Permissionless, SOL coins: closes a wrapped-SOL account owned by the
    /// inbox into the inbox and books the lamports.
    pub fn unwrap_quote(ctx: Context<UnwrapQuote>) -> Result<()> {
        h_core::unwrap_quote(ctx)
    }

    /// Permissionless, token-quote vaults: lamports on the inbox above its
    /// rent reserve and the rent prepayment belong to no bucket and go to the
    /// platform treasury.
    pub fn sweep_inbox_lamports(ctx: Context<SweepInboxLamports>) -> Result<()> {
        h_core::sweep_inbox_lamports(ctx)
    }

    // ---- buyback and dev buy ---------------------------------------------

    /// Permissionless crank: buys the coin on its bonding curve with the
    /// buyback bucket and burns what was bought. Bounds: bucket, per-call
    /// maximum, impact cap (shrinks with the creator share in force), never
    /// completes the curve, fill rule, interval, fee-aware min-out floor.
    pub fn buyback_and_burn<'info>(
        ctx: Context<'_, '_, 'info, 'info, BuybackAndBurn<'info>>,
        spend: u64,
        min_tokens_out: u64,
    ) -> Result<()> {
        h_trade::buyback_and_burn(ctx, spend, min_tokens_out)
    }

    /// The buyback for a graduated coin, on its canonical PumpSwap pool.
    pub fn buyback_and_burn_amm<'info>(
        ctx: Context<'_, '_, 'info, 'info, BuybackAndBurnAmm<'info>>,
        spend: u64,
        min_tokens_out: u64,
    ) -> Result<()> {
        h_trade::buyback_and_burn_amm(ctx, spend, min_tokens_out)
    }

    /// Vault authority only, once. Spends the deposit on the curve with the
    /// inbox as buyer and locks the tokens. Binds the vault if it is not
    /// bound; on a vault with dev-token milestones it must be the first trade
    /// on the curve.
    pub fn dev_buy<'info>(
        ctx: Context<'_, '_, 'info, 'info, DevBuy<'info>>,
        min_tokens_out: u64,
        max_tokens_out: u64,
        min_seed: u64,
        max_seed: u64,
    ) -> Result<()> {
        h_trade::dev_buy(ctx, min_tokens_out, max_tokens_out, min_seed, max_seed)
    }

    /// Vault authority only: take the deposit back instead of buying. Refused
    /// on a vault with dev-token milestones.
    pub fn cancel_dev_buy(ctx: Context<CancelDevBuy>) -> Result<()> {
        h_trade::cancel_dev_buy(ctx)
    }

    /// Permissionless. Sends the vested part of the creator portion of the
    /// dev lock to a token account owned by the stored creator wallet.
    pub fn release_dev_tokens(ctx: Context<ReleaseDevTokens>) -> Result<()> {
        h_trade::release_dev_tokens(ctx)
    }

    // ---- milestones, reserve, sampling ------------------------------------

    /// Permissionless reading of the coin's market cap (price x fixed supply).
    /// Must be a top-level instruction and alone in its transaction apart from
    /// compute budget instructions.
    pub fn observe_market(ctx: Context<ObserveMarket>) -> Result<()> {
        h_milestones::observe_market(ctx)
    }

    /// Permissionless. Applies the confirmed milestone: reserve release and
    /// dev-token release. One milestone per window.
    pub fn fire_milestone(ctx: Context<FireMilestone>) -> Result<()> {
        h_milestones::fire_milestone(ctx)
    }

    /// Permissionless. Moves the whole reserve to the buyback bucket once the
    /// deadline has passed or the vault is detached.
    pub fn release_reserve(ctx: Context<VaultOnly>) -> Result<()> {
        h_milestones::release_reserve(ctx)
    }

    pub fn commit_samples(ctx: Context<Samples>, commitment: [u8; 32], period_slots: u64) -> Result<()> {
        h_milestones::commit_samples(ctx, commitment, period_slots)
    }

    pub fn reveal_samples(ctx: Context<Samples>, seed: [u8; 32]) -> Result<()> {
        h_milestones::reveal_samples(ctx, seed)
    }

    pub fn roll_samples(
        ctx: Context<Samples>,
        seed: [u8; 32],
        next_commitment: [u8; 32],
        next_period_slots: u64,
    ) -> Result<()> {
        h_milestones::roll_samples(ctx, seed, next_commitment, next_period_slots)
    }

    /// Guardian at any time; rewards authority after one extra period.
    pub fn abandon_samples(ctx: Context<AbandonSamples>) -> Result<()> {
        h_milestones::abandon_samples(ctx)
    }

    // ---- holder rewards (quote) -------------------------------------------

    /// Rewards authority only. Reserves `total_amount` of the holder bucket
    /// for a merkle tree of (index, holder, amount) leaves.
    pub fn post_rewards_epoch(
        ctx: Context<PostRewardsEpoch>,
        merkle_root: [u8; 32],
        total_amount: u64,
        num_leaves: u32,
        claim_window_secs: i64,
        commitment: [u8; 32],
        min_leaf_amount: u64,
    ) -> Result<()> {
        h_rewards::post_rewards_epoch(ctx, merkle_root, total_amount, num_leaves, claim_window_secs, commitment, min_leaf_amount)
    }

    /// Permissionless, SOL coins: the lamports always go to the holder named
    /// in the leaf.
    pub fn claim_reward(ctx: Context<ClaimReward>, index: u32, amount: u64, proof: Vec<[u8; 32]>) -> Result<()> {
        h_rewards::claim_reward(ctx, index, amount, proof)
    }

    /// Permissionless, token quotes: paid into the holder's associated token
    /// account, which is created at the payer's cost only if asked.
    pub fn claim_reward_token(
        ctx: Context<ClaimRewardToken>,
        index: u32,
        amount: u64,
        proof: Vec<[u8; 32]>,
        create_if_missing: bool,
    ) -> Result<()> {
        h_rewards::claim_reward_token(ctx, index, amount, proof, create_if_missing)
    }

    pub fn expire_rewards_epoch(ctx: Context<ExpireRewardsEpoch>) -> Result<()> {
        h_rewards::expire_rewards_epoch(ctx)
    }

    pub fn cancel_rewards_epoch(ctx: Context<CancelRewardsEpoch>) -> Result<()> {
        h_rewards::cancel_rewards_epoch(ctx)
    }

    // ---- dev-token releases (coin) ----------------------------------------

    #[allow(clippy::too_many_arguments)]
    pub fn post_dev_epoch(
        ctx: Context<PostDevEpoch>,
        merkle_root: [u8; 32],
        total_tokens: u64,
        num_leaves: u32,
        min_leaf_amount: u64,
        claim_window_secs: i64,
        commitment: [u8; 32],
        milestone_index: u8,
    ) -> Result<()> {
        h_rewards::post_dev_epoch(ctx, merkle_root, total_tokens, num_leaves, min_leaf_amount, claim_window_secs, commitment, milestone_index)
    }

    pub fn claim_dev_tokens(
        ctx: Context<ClaimDevTokens>,
        index: u32,
        amount: u64,
        proof: Vec<[u8; 32]>,
        create_if_missing: bool,
    ) -> Result<()> {
        h_rewards::claim_dev_tokens(ctx, index, amount, proof, create_if_missing)
    }

    /// Permissionless, after expiry: unclaimed dev tokens are burned.
    pub fn expire_dev_epoch(ctx: Context<ExpireDevEpoch>) -> Result<()> {
        h_rewards::expire_dev_epoch(ctx)
    }

    /// Guardian only: unclaimed dev tokens go back to the pending pool.
    pub fn cancel_dev_epoch(ctx: Context<CancelDevEpoch>) -> Result<()> {
        h_rewards::cancel_dev_epoch(ctx)
    }

    // ---- payouts ----------------------------------------------------------

    /// Permissionless: pays everything owed to team member `index`.
    pub fn pay_team_member(ctx: Context<PayTeamMember>, index: u8, create_if_missing: bool) -> Result<()> {
        h_rewards::pay_team_member(ctx, index, create_if_missing)
    }

    /// Permissionless: pays the whole platform bucket to the treasury.
    pub fn pay_platform(ctx: Context<PayPlatform>) -> Result<()> {
        h_rewards::pay_platform(ctx)
    }

    // ---- version 3: stall fallbacks (F1) ----------------------------------

    /// Permissionless, only with the creator's stall rule on: the holder
    /// bucket sat due for a whole period, so it goes to buy and burn. Rounds
    /// already posted stay claimable.
    pub fn release_stalled_rewards(ctx: Context<VaultOnly>) -> Result<()> {
        h_fallback::release_stalled_rewards(ctx)
    }

    /// Permissionless, same rule: a fired dev tranche nobody shared out burns.
    pub fn burn_stalled_dev_tokens(ctx: Context<BurnStalledDevTokens>, milestone_index: u8) -> Result<()> {
        h_fallback::burn_stalled_dev_tokens(ctx, milestone_index)
    }

    // ---- version 3: the creator holds its share first (F5) ----------------

    /// Vault authority only, in the window after the hold ends: the held share
    /// is credited to the team. Does not lock the rules.
    pub fn commit_trial(ctx: Context<TrialAuthority>) -> Result<()> {
        h_trial::commit_trial(ctx)
    }

    /// Vault authority only: gives the held share up to buy and burn and locks
    /// the rules for good.
    pub fn walk_away(ctx: Context<TrialAuthority>) -> Result<()> {
        h_trial::walk_away(ctx)
    }

    /// Permissionless, after the window: the same end as walking away.
    pub fn settle_trial(ctx: Context<VaultOnly>) -> Result<()> {
        h_trial::settle_trial(ctx)
    }

    // ---- version 3: team shares held for a claim link (F7) ----------------

    /// Launcher and the coin's mint keypair, before the vault exists. Reserves
    /// team slot `slot` for a one-off claim key with a deadline.
    pub fn register_held_share(
        ctx: Context<RegisterHeldShare>,
        slot: u8,
        claim_key: Pubkey,
        deadline_ts: i64,
    ) -> Result<()> {
        h_held::register_held_share(ctx, slot, claim_key, deadline_ts)
    }

    /// The claim key only, once: points the slot at a real wallet.
    pub fn claim_held_share(ctx: Context<ClaimHeldShare>, slot: u8) -> Result<()> {
        h_held::claim_held_share(ctx, slot)
    }

    /// Permissionless after the deadline: the slot's share goes to buy and
    /// burn, now and from now on.
    pub fn expire_held_share(ctx: Context<ExpireHeldShare>, slot: u8) -> Result<()> {
        h_held::expire_held_share(ctx, slot)
    }

    /// The payer takes the rent back from a share nobody is using.
    pub fn close_held_share(ctx: Context<CloseHeldShare>, slot: u8) -> Result<()> {
        h_held::close_held_share(ctx, slot)
    }
}
