//! bop_vault: the on-chain half of buildonpump.fun.
//!
//! A coin is created on pump.fun with `creator` = this program's inbox PDA
//! ["inbox", mint]: a system-owned account without data. pump.fun's creator
//! fees therefore land on an address only this program can sign for, and the
//! program pays them out by the rules the launcher chose:
//!
//!   platform fee (snapshot at init, capped)  -> treasury
//!   the rest, split in bps summing to 10000  -> buyback-and-burn
//!                                            -> holder rewards (merkle epochs)
//!                                            -> creator wallet
//!
//! Accounting is by balance: whatever the inbox holds above its rent reserve
//! and above the buckets already booked is new income, no matter who cranked
//! pump.fun's collect or who sent it.
//!
//! Nothing is booked, bought or paid until the vault is ACTIVE: the program
//! has read the coin's bonding curve and seen that its creator is this
//! vault's inbox and that the coin is a type it can serve (`activate`, or the
//! first `collect` / `buyback_and_burn` / `dev_buy`).
//!
//! Trust that remains, by design:
//! - holder-reward merkle roots come from the platform's rewards authority.
//!   The program cannot check them against token balances; it limits the
//!   damage (challenge delay, guardian veto, one epoch per delay, at most half
//!   the bucket per epoch, time-locked authority changes).
//! - pump.fun's own admins and this program's upgrade authority.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::keccak;
use anchor_lang::system_program;
use anchor_spl::associated_token::{self, AssociatedToken};
use anchor_spl::token::{self, Token};
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{self, Burn, Mint, TokenAccount, TransferChecked};

pub mod constants;
pub mod errors;
pub mod events;
pub mod pump;
pub mod state;

use constants::*;
use errors::VaultError;
use events::*;
use state::*;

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
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct RulesArgs {
    pub creator_wallet: Pubkey,
    pub buyback_bps: u16,
    pub holders_bps: u16,
    pub creator_bps: u16,
    pub buyback_max_spend_lamports: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    /// true = the rules can never be changed again.
    pub lock: bool,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitVaultArgs {
    pub rules: RulesArgs,
    /// The highest platform fee the launcher accepts. init_vault fails if the
    /// fee in force is above it, so an admin change between quote and send
    /// cannot be locked into the vault.
    pub max_platform_fee_bps: u16,
    /// Lamports the launcher deposits for the locked dev buy (0 = none).
    pub dev_buy_lamports: u64,
    pub dev_cliff_secs: i64,
    pub dev_vesting_secs: i64,
}

#[program]
pub mod bop_vault {
    use super::*;

    /// One-time setup. Only the program's upgrade authority may call it, so
    /// nobody can front-run the deployer.
    pub fn initialize_platform(
        ctx: Context<InitializePlatform>,
        args: InitializePlatformArgs,
    ) -> Result<()> {
        require!(
            args.platform_fee_bps <= MAX_PLATFORM_FEE_BPS,
            VaultError::PlatformFeeTooHigh
        );
        require_claim_window(args.min_claim_window_secs)?;
        for k in [args.admin, args.treasury, args.rewards_authority, args.guardian] {
            require_keys_neq!(k, Pubkey::default(), VaultError::InvalidAddress);
        }
        require_keys_neq!(args.guardian, args.admin, VaultError::InvalidAddress);
        require_keys_neq!(args.guardian, args.rewards_authority, VaultError::InvalidAddress);
        #[cfg(feature = "short-timelocks")]
        msg!("WARNING: bop_vault TEST BUILD with short time locks. Do not use.");
        let p = &mut ctx.accounts.platform;
        p.admin = args.admin;
        p.guardian = args.guardian;
        p.pending_admin = Pubkey::default();
        p.pending_rewards_authority = Pubkey::default();
        p.rewards_authority_effective_at = 0;
        p.treasury = args.treasury;
        p.rewards_authority = args.rewards_authority;
        p.platform_fee_bps = args.platform_fee_bps;
        p.min_claim_window_secs = args.min_claim_window_secs;
        p.bump = ctx.bumps.platform;
        p._reserved = [0; 64];
        emit!(PlatformInitialized {
            guardian: p.guardian,
            admin: p.admin,
            treasury: p.treasury,
            rewards_authority: p.rewards_authority,
            platform_fee_bps: p.platform_fee_bps,
            min_claim_window_secs: p.min_claim_window_secs,
        });
        Ok(())
    }

    /// Admin-only. The fee can move only within the hard cap and only affects
    /// vaults created afterwards. A new admin is only PROPOSED here (see
    /// accept_admin) and so is a new rewards authority (see
    /// apply_rewards_authority, time-locked). The guardian cannot be changed
    /// by the admin at all.
    pub fn update_platform(ctx: Context<UpdatePlatform>, args: UpdatePlatformArgs) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let p = &mut ctx.accounts.platform;
        if let Some(v) = args.new_admin {
            // The default key cancels a pending transfer.
            p.pending_admin = v;
        }
        if let Some(v) = args.treasury {
            require_keys_neq!(v, Pubkey::default(), VaultError::InvalidAddress);
            p.treasury = v;
        }
        if let Some(v) = args.rewards_authority {
            if v == Pubkey::default() || v == p.rewards_authority {
                // Withdraws a pending proposal.
                p.pending_rewards_authority = Pubkey::default();
                p.rewards_authority_effective_at = 0;
            } else {
                require_keys_neq!(v, p.guardian, VaultError::InvalidAddress);
                p.pending_rewards_authority = v;
                p.rewards_authority_effective_at = now
                    .checked_add(REWARDS_AUTHORITY_TIMELOCK_SECS)
                    .ok_or(VaultError::MathOverflow)?;
            }
        }
        if let Some(v) = args.platform_fee_bps {
            require!(v <= MAX_PLATFORM_FEE_BPS, VaultError::PlatformFeeTooHigh);
            p.platform_fee_bps = v;
        }
        if let Some(v) = args.min_claim_window_secs {
            require_claim_window(v)?;
            p.min_claim_window_secs = v;
        }
        emit_platform_updated(p);
        Ok(())
    }

    /// Second step of an admin transfer: the proposed key proves it exists
    /// and can sign.
    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        let p = &mut ctx.accounts.platform;
        p.admin = p.pending_admin;
        p.pending_admin = Pubkey::default();
        emit_platform_updated(p);
        Ok(())
    }

    /// Permissionless once the time lock has elapsed: the proposed rewards
    /// authority replaces the current one.
    pub fn apply_rewards_authority(ctx: Context<ApplyRewardsAuthority>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let p = &mut ctx.accounts.platform;
        require_keys_neq!(
            p.pending_rewards_authority,
            Pubkey::default(),
            VaultError::NoPendingRewardsAuthority
        );
        require!(
            now >= p.rewards_authority_effective_at,
            VaultError::TimelockNotElapsed
        );
        p.rewards_authority = p.pending_rewards_authority;
        p.pending_rewards_authority = Pubkey::default();
        p.rewards_authority_effective_at = 0;
        emit_platform_updated(p);
        Ok(())
    }

    /// Guardian only: drops a pending rewards-authority change.
    pub fn veto_rewards_authority(ctx: Context<GuardianOnly>) -> Result<()> {
        let p = &mut ctx.accounts.platform;
        require_keys_neq!(
            p.pending_rewards_authority,
            Pubkey::default(),
            VaultError::NoPendingRewardsAuthority
        );
        p.pending_rewards_authority = Pubkey::default();
        p.rewards_authority_effective_at = 0;
        emit_platform_updated(p);
        Ok(())
    }

    /// Guardian only: hands the guardian role to another key. The new key
    /// must co-sign, so the role cannot be sent to an address nobody controls.
    pub fn set_guardian(ctx: Context<SetGuardian>) -> Result<()> {
        let p = &mut ctx.accounts.platform;
        let new_guardian = ctx.accounts.new_guardian.key();
        require_keys_neq!(new_guardian, p.admin, VaultError::InvalidAddress);
        require_keys_neq!(new_guardian, p.rewards_authority, VaultError::InvalidAddress);
        require_keys_neq!(new_guardian, p.pending_rewards_authority, VaultError::InvalidAddress);
        p.guardian = new_guardian;
        emit_platform_updated(p);
        Ok(())
    }

    /// Creates the vault for a mint. The mint keypair must sign: only whoever
    /// is launching the coin can choose its rules, and nobody can squat a
    /// vault for somebody else's mint. Pre-funds the inbox with its rent
    /// reserve (pump.fun's collect silently pays nothing into an account that
    /// would stay below rent exemption) and takes the dev-buy deposit.
    pub fn init_vault(ctx: Context<InitVault>, args: InitVaultArgs) -> Result<()> {
        validate_rules(&args.rules)?;
        require!(
            ctx.accounts.platform.platform_fee_bps <= args.max_platform_fee_bps,
            VaultError::PlatformFeeAboveExpected
        );
        require!(
            (0..=MAX_DEV_LOCK_SECS).contains(&args.dev_cliff_secs)
                && (0..=MAX_DEV_LOCK_SECS).contains(&args.dev_vesting_secs),
            VaultError::InvalidDevLockParams
        );

        let reserve = Rent::get()?.minimum_balance(0);
        let top_up = reserve
            .saturating_sub(ctx.accounts.inbox.lamports())
            .checked_add(args.dev_buy_lamports)
            .ok_or(VaultError::MathOverflow)?;
        if top_up > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.launcher.to_account_info(),
                        to: ctx.accounts.inbox.to_account_info(),
                    },
                ),
                top_up,
            )?;
        }

        let v = &mut ctx.accounts.vault;
        v.mint = ctx.accounts.mint.key();
        v.authority = ctx.accounts.launcher.key();
        v.bump = ctx.bumps.vault;
        v.inbox_bump = ctx.bumps.inbox;
        v.platform_fee_bps = ctx.accounts.platform.platform_fee_bps;
        apply_rules(v, &args.rules);
        v.dev_buy_pending_lamports = args.dev_buy_lamports;
        v.dev_cliff_secs = args.dev_cliff_secs;
        v.dev_vesting_secs = args.dev_vesting_secs;
        v.dev_buy_done = false;
        v.created_at = Clock::get()?.unix_timestamp;
        v.active = false;
        v.last_epoch_posted_at = 0;
        v._reserved = [0; 64];

        emit!(VaultInitialized {
            mint: v.mint,
            vault: v.key(),
            inbox: ctx.accounts.inbox.key(),
            authority: v.authority,
            creator_wallet: v.creator_wallet,
            platform_fee_bps: v.platform_fee_bps,
            buyback_bps: v.buyback_bps,
            holders_bps: v.holders_bps,
            creator_bps: v.creator_bps,
            buyback_max_spend_lamports: v.buyback_max_spend_lamports,
            buyback_min_interval_secs: v.buyback_min_interval_secs,
            buyback_max_slippage_bps: v.buyback_max_slippage_bps,
            locked: v.locked,
            dev_buy_lamports: v.dev_buy_pending_lamports,
            dev_cliff_secs: v.dev_cliff_secs,
            dev_vesting_secs: v.dev_vesting_secs,
        });
        Ok(())
    }

    /// Vault authority only, and only while the vault is not locked. Passing
    /// `lock = true` makes this the last change ever. The platform fee and the
    /// dev lock schedule are not part of the rules and can never change.
    pub fn update_rules(ctx: Context<UpdateRules>, args: RulesArgs) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        require!(!v.locked, VaultError::RulesLocked);
        validate_rules(&args)?;
        apply_rules(v, &args);
        emit!(RulesUpdated {
            mint: v.mint,
            creator_wallet: v.creator_wallet,
            buyback_bps: v.buyback_bps,
            holders_bps: v.holders_bps,
            creator_bps: v.creator_bps,
            buyback_max_spend_lamports: v.buyback_max_spend_lamports,
            buyback_min_interval_secs: v.buyback_min_interval_secs,
            buyback_max_slippage_bps: v.buyback_max_slippage_bps,
            locked: v.locked,
        });
        Ok(())
    }

    /// Vault authority only, allowed on a locked vault too: RAISES the
    /// buyback slippage tolerance (never lowers it, never above the hard cap).
    /// This is the one knob that must stay movable, so that a pump.fun change
    /// can never leave a locked buyback bucket unspendable.
    pub fn raise_buyback_slippage(ctx: Context<UpdateRules>, new_slippage_bps: u16) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        require!(
            new_slippage_bps > v.buyback_max_slippage_bps,
            VaultError::SlippageNotRaised
        );
        require!(
            new_slippage_bps <= MAX_BUYBACK_SLIPPAGE_BPS,
            VaultError::InvalidBuybackParams
        );
        v.buyback_max_slippage_bps = new_slippage_bps;
        emit!(RulesUpdated {
            mint: v.mint,
            creator_wallet: v.creator_wallet,
            buyback_bps: v.buyback_bps,
            holders_bps: v.holders_bps,
            creator_bps: v.creator_bps,
            buyback_max_spend_lamports: v.buyback_max_spend_lamports,
            buyback_min_interval_secs: v.buyback_min_interval_secs,
            buyback_max_slippage_bps: v.buyback_max_slippage_bps,
            locked: v.locked,
        });
        Ok(())
    }

    /// Permissionless. Binds the vault to the coin pump.fun actually created:
    /// the bonding curve must exist, its creator must be this vault's inbox,
    /// and the coin must be a type the vault can serve (SOL-paired, Token-2022,
    /// not mayhem, not cashback, not a pump.fun holder-reward coin). Nothing
    /// is booked, bought or paid for a vault that is not active; interfaces
    /// should list active vaults only. `collect`, `buyback_and_burn` and
    /// `dev_buy` run the same check themselves on first use.
    pub fn activate(ctx: Context<Activate>) -> Result<()> {
        require!(!ctx.accounts.vault.active, VaultError::VaultAlreadyActive);
        let vault_key = ctx.accounts.vault.key();
        ensure_active(
            &mut ctx.accounts.vault,
            vault_key,
            &ctx.accounts.bonding_curve,
            &ctx.accounts.mint,
            &ctx.accounts.inbox.key(),
        )
    }

    /// Vault authority only, and only for a vault that is not active and
    /// CANNOT be activated (the coin was never created, or was created with
    /// another creator or as an unsupported type). Returns everything on the
    /// inbox (rent reserve, dev-buy deposit) and the vault account's rent.
    pub fn close_unbound_vault(ctx: Context<CloseUnboundVault>) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(!v.active, VaultError::VaultAlreadyActive);
        let curve_ai = ctx.accounts.bonding_curve.to_account_info();
        if *curve_ai.owner == pump::PUMP_PROGRAM_ID {
            require!(
                bind_checks(&curve_ai, &ctx.accounts.mint, &ctx.accounts.inbox.key()).is_err(),
                VaultError::VaultBindable
            );
        }
        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
        let refund = ctx.accounts.inbox.lamports();
        if refund > 0 {
            inbox_pay(
                &ctx.accounts.inbox,
                &ctx.accounts.authority.to_account_info(),
                &ctx.accounts.system_program,
                seeds,
                refund,
            )?;
        }
        emit!(VaultClosed {
            mint: mint_key,
            authority: ctx.accounts.authority.key(),
            refunded_lamports: refund,
        });
        Ok(())
    }

    /// Permissionless. Invokes pump.fun's `sweep_creator_fee` and
    /// `collect_creator_fee_v2` for the inbox, then books everything new on
    /// the inbox into the buckets. After graduation the creator fees accrue
    /// on the PumpSwap pool instead: use `collect_amm` (this instruction then
    /// only picks up what was left on the curve and says so in its event).
    pub fn collect(ctx: Context<Collect>) -> Result<()> {
        let vault_key = ctx.accounts.vault.key();
        ensure_active(
            &mut ctx.accounts.vault,
            vault_key,
            &ctx.accounts.bonding_curve,
            &ctx.accounts.mint,
            &ctx.accounts.inbox.key(),
        )?;
        let curve_complete = pump::read_curve(&ctx.accounts.bonding_curve)?.complete;
        let a = &ctx.accounts;
        pump::sweep_creator_fee(pump::SweepCreatorFee {
            payer: &a.cranker.to_account_info(),
            global: &a.pump_global.to_account_info(),
            base_mint: &a.mint.to_account_info(),
            quote_mint: &a.quote_mint.to_account_info(),
            quote_token_program: &a.quote_token_program.to_account_info(),
            associated_token_program: &a.associated_token_program.to_account_info(),
            system_program: &a.system_program.to_account_info(),
            bonding_curve: &a.bonding_curve.to_account_info(),
            associated_quote_bonding_curve: &a.associated_quote_bonding_curve.to_account_info(),
            recipient: &a.creator_vault.to_account_info(),
            associated_quote_recipient: &a.creator_vault_quote_account.to_account_info(),
            event_authority: &a.pump_event_authority.to_account_info(),
            program: &a.pump_program.to_account_info(),
        })?;
        pump::collect_creator_fee_v2(pump::CollectCreatorFeeV2 {
            creator: &a.inbox.to_account_info(),
            creator_token_account: &a.inbox_quote_account.to_account_info(),
            creator_vault: &a.creator_vault.to_account_info(),
            creator_vault_token_account: &a.creator_vault_quote_account.to_account_info(),
            quote_mint: &a.quote_mint.to_account_info(),
            quote_token_program: &a.quote_token_program.to_account_info(),
            associated_token_program: &a.associated_token_program.to_account_info(),
            system_program: &a.system_program.to_account_info(),
            event_authority: &a.pump_event_authority.to_account_info(),
            program: &a.pump_program.to_account_info(),
        })?;
        if curve_complete {
            msg!("bonding curve complete: PumpSwap creator fees need collect_amm");
        }
        let inbox_lamports = ctx.accounts.inbox.lamports();
        allocate(&mut ctx.accounts.vault, inbox_lamports, true, false, curve_complete)
    }

    /// Permissionless, for a graduated coin: pulls the creator fees out of the
    /// coin's canonical PumpSwap pool (`sweep_creator_fee`), moves them to
    /// pump.fun's creator vault (`transfer_creator_fees_to_pump_v2`), collects
    /// that vault into the inbox (`collect_creator_fee_v2`) and books the
    /// result. One instruction, so a cranker cannot run half the route.
    pub fn collect_amm(ctx: Context<CollectAmm>) -> Result<()> {
        let a = &ctx.accounts;
        require!(a.vault.active, VaultError::VaultNotActive);
        require_keys_eq!(
            a.pool.key(),
            pump::canonical_pool(&a.vault.mint, &WSOL_MINT),
            VaultError::InvalidPool
        );
        if pump::pool_creator_fees(&a.pool)? > 0 {
            pump::amm_sweep_creator_fee(pump::AmmSweepCreatorFee {
                payer: &a.cranker.to_account_info(),
                global_config: &a.amm_global_config.to_account_info(),
                pool: &a.pool.to_account_info(),
                quote_mint: &a.quote_mint.to_account_info(),
                quote_token_program: &a.quote_token_program.to_account_info(),
                pool_quote_token_account: &a.pool_quote_token_account.to_account_info(),
                recipient: &a.coin_creator_vault_authority.to_account_info(),
                recipient_token_account: &a.coin_creator_vault_ata.to_account_info(),
                system_program: &a.system_program.to_account_info(),
                associated_token_program: &a.associated_token_program.to_account_info(),
                event_authority: &a.amm_event_authority.to_account_info(),
                program: &a.amm_program.to_account_info(),
            })?;
        }
        pump::amm_transfer_creator_fees_to_pump_v2(pump::AmmTransferCreatorFeesToPumpV2 {
            payer: &a.cranker.to_account_info(),
            quote_mint: &a.quote_mint.to_account_info(),
            token_program: &a.quote_token_program.to_account_info(),
            system_program: &a.system_program.to_account_info(),
            associated_token_program: &a.associated_token_program.to_account_info(),
            coin_creator: &a.inbox.to_account_info(),
            coin_creator_vault_authority: &a.coin_creator_vault_authority.to_account_info(),
            coin_creator_vault_ata: &a.coin_creator_vault_ata.to_account_info(),
            pump_creator_vault: &a.creator_vault.to_account_info(),
            pump_creator_vault_ata: &a.creator_vault_quote_account.to_account_info(),
            event_authority: &a.amm_event_authority.to_account_info(),
            program: &a.amm_program.to_account_info(),
        })?;
        pump::collect_creator_fee_v2(pump::CollectCreatorFeeV2 {
            creator: &a.inbox.to_account_info(),
            creator_token_account: &a.inbox_quote_account.to_account_info(),
            creator_vault: &a.creator_vault.to_account_info(),
            creator_vault_token_account: &a.creator_vault_quote_account.to_account_info(),
            quote_mint: &a.quote_mint.to_account_info(),
            quote_token_program: &a.quote_token_program.to_account_info(),
            associated_token_program: &a.associated_token_program.to_account_info(),
            system_program: &a.system_program.to_account_info(),
            event_authority: &a.pump_event_authority.to_account_info(),
            program: &a.pump_program.to_account_info(),
        })?;
        let inbox_lamports = ctx.accounts.inbox.lamports();
        allocate(&mut ctx.accounts.vault, inbox_lamports, true, true, true)
    }

    /// Permissionless. Books lamports that are already on the inbox (someone
    /// ran pump.fun's collect directly, or sent SOL) without touching pump.fun.
    pub fn sync(ctx: Context<Sync>) -> Result<()> {
        require!(ctx.accounts.vault.active, VaultError::VaultNotActive);
        let inbox_lamports = ctx.accounts.inbox.lamports();
        allocate(&mut ctx.accounts.vault, inbox_lamports, false, false, false)
    }

    /// Permissionless crank: buys the coin on its pump.fun bonding curve with
    /// lamports from the buyback bucket (the inbox PDA is the buyer) and burns
    /// what was bought.
    ///
    /// Limits a hostile cranker cannot get around:
    /// - `spend_lamports` <= bucket, <= the vault's per-call maximum,
    ///   <= the impact cap (a share of the curve's virtual quote reserves
    ///   derived from pump.fun's current non-LP fee, see constants.rs) and
    ///   below what would complete the curve (the vault never performs the
    ///   curve-completing buy, whose second leg trades at the future pool's
    ///   price);
    /// - `spend_lamports` >= MIN_BUYBACK_FILL_BPS of the smallest of those
    ///   limits, so the interval cannot be consumed by a dust buy;
    /// - at least `buyback_min_interval_secs` since the previous buyback;
    /// - `min_tokens_out` >= the constant-product quote for that spend, net
    ///   of pump.fun's current trade fee, minus `buyback_max_slippage_bps`.
    ///
    /// The bucket is debited by exactly what the trade cost, never by more
    /// than `spend_lamports`: rent pump.fun charges the buyer on top (first
    /// trade, layout upgrades) is paid by the cranker out of a cushion it
    /// lends for the duration of the instruction.
    pub fn buyback_and_burn(
        ctx: Context<BuybackAndBurn>,
        spend_lamports: u64,
        min_tokens_out: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let vault_key = ctx.accounts.vault.key();
        ensure_active(
            &mut ctx.accounts.vault,
            vault_key,
            &ctx.accounts.bonding_curve,
            &ctx.accounts.mint.to_account_info(),
            &ctx.accounts.inbox.key(),
        )?;
        let v = &ctx.accounts.vault;
        check_buyback_limits(v, now, spend_lamports)?;

        let curve = checked_curve(&ctx.accounts.bonding_curve)?;
        let market_cap = (curve.virtual_quote_reserves as u128)
            .checked_mul(pump::CURVE_MARKET_CAP_SUPPLY as u128)
            .ok_or(VaultError::MathOverflow)?
            / (curve.virtual_token_reserves as u128);
        let fees = pump::get_fees(
            &ctx.accounts.pump_fee_program,
            &ctx.accounts.pump_fee_config,
            &ctx.accounts.pump_program,
            market_cap,
            &WSOL_MINT,
        )?;
        let impact_cap = mul_div(
            curve.virtual_quote_reserves,
            impact_cap_bps(&fees, MAX_BUYBACK_IMPACT_BPS),
            BPS_DENOMINATOR,
        )?;
        require!(spend_lamports <= impact_cap, VaultError::SpendAboveImpactCap);
        let to_complete = curve_remaining_cost(&curve)?;
        require!(spend_lamports < to_complete, VaultError::SpendWouldCompleteCurve);
        let allowed = v
            .buyback_lamports
            .min(v.buyback_max_spend_lamports)
            .min(impact_cap)
            .min(to_complete - 1);
        check_min_fill(spend_lamports, allowed)?;
        let floor = min_out_floor(
            curve.virtual_token_reserves,
            curve.virtual_quote_reserves,
            spend_lamports,
            fees.total_bps(),
            v.buyback_max_slippage_bps,
        )?;
        require!(
            min_tokens_out > 0 && min_tokens_out >= floor,
            VaultError::SlippageTooLoose
        );

        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];

        let lamports_before = ctx.accounts.inbox.lamports();
        lend_cushion(
            &ctx.accounts.cranker,
            &ctx.accounts.inbox,
            &ctx.accounts.system_program,
        )?;
        let tokens_before = ctx.accounts.inbox_token_account.amount;
        {
            let a = &ctx.accounts;
            pump::buy_exact_quote_in_v3(
                pump::BuyExactQuoteInV3 {
                    global: &a.pump_global.to_account_info(),
                    base_mint: &a.mint.to_account_info(),
                    quote_mint: &a.quote_mint.to_account_info(),
                    base_token_program: &a.token_program.to_account_info(),
                    quote_token_program: &a.quote_token_program.to_account_info(),
                    bonding_curve: &a.bonding_curve.to_account_info(),
                    associated_base_bonding_curve: &a.associated_base_bonding_curve.to_account_info(),
                    associated_quote_bonding_curve: &a.associated_quote_bonding_curve.to_account_info(),
                    user: &a.inbox.to_account_info(),
                    associated_base_user: &a.inbox_token_account.to_account_info(),
                    associated_quote_user: &a.inbox_quote_account.to_account_info(),
                    user_volume_accumulator: &a.user_volume_accumulator.to_account_info(),
                    fee_config: &a.pump_fee_config.to_account_info(),
                    buyback_fee_recipient: &a.buyback_fee_recipient.to_account_info(),
                    system_program: &a.system_program.to_account_info(),
                    event_authority: &a.pump_event_authority.to_account_info(),
                    program: &a.pump_program.to_account_info(),
                },
                spend_lamports,
                min_tokens_out,
                &[seeds],
            )?;
        }
        ctx.accounts.inbox_token_account.reload()?;
        let tokens_after = ctx.accounts.inbox_token_account.amount;
        let bought = tokens_after
            .checked_sub(tokens_before)
            .ok_or(VaultError::MathOverflow)?;
        require!(bought >= min_tokens_out, VaultError::SlippageExceeded);
        // The vault never completes the curve (see the limits above).
        require!(
            !pump::read_curve(&ctx.accounts.bonding_curve)?.complete,
            VaultError::SpendWouldCompleteCurve
        );

        // Burn the whole balance: the bought tokens plus anything donated to
        // this account. Dev-lock tokens live in a different account.
        token_interface::burn(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Burn {
                    mint: ctx.accounts.mint.to_account_info(),
                    from: ctx.accounts.inbox_token_account.to_account_info(),
                    authority: ctx.accounts.inbox.to_account_info(),
                },
                &[seeds],
            ),
            tokens_after,
        )?;

        let (spent, rent) = settle_buyback(
            &ctx.accounts.inbox,
            &ctx.accounts.cranker,
            &ctx.accounts.system_program,
            seeds,
            lamports_before,
            spend_lamports,
        )?;
        let v = &mut ctx.accounts.vault;
        v.buyback_lamports = v
            .buyback_lamports
            .checked_sub(spent)
            .ok_or(VaultError::BucketExceeded)?;
        v.total_buyback_spent_lamports = add(v.total_buyback_spent_lamports, spent)?;
        v.total_tokens_burned = add(v.total_tokens_burned, tokens_after)?;
        v.last_buyback_ts = now;
        assert_solvent(v, ctx.accounts.inbox.lamports())?;
        emit!(BuybackBurned {
            mint: v.mint,
            lamports_spent: spent,
            tokens_bought: bought,
            tokens_burned: tokens_after,
            min_tokens_out,
            buyback_lamports_left: v.buyback_lamports,
            rent_paid_by_cranker: rent,
            on_amm: false,
        });
        Ok(())
    }

    /// The buyback for a graduated coin: same crank, same limits, but the buy
    /// happens on the coin's canonical PumpSwap pool. The inbox wraps the
    /// spend into its wrapped-SOL account, buys with `buy_exact_quote_in_v2`,
    /// burns the tokens and closes the wrapped-SOL account back into itself.
    /// The impact cap is taken on the pool's effective quote reserves.
    pub fn buyback_and_burn_amm(
        ctx: Context<BuybackAndBurnAmm>,
        spend_lamports: u64,
        min_tokens_out: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &ctx.accounts.vault;
        require!(v.active, VaultError::VaultNotActive);
        check_buyback_limits(v, now, spend_lamports)?;

        require_keys_eq!(
            ctx.accounts.pool.key(),
            pump::canonical_pool(&v.mint, &WSOL_MINT),
            VaultError::InvalidPool
        );
        let pool = pump::read_pool(&ctx.accounts.pool)?;
        require_keys_eq!(pool.base_mint, v.mint, VaultError::InvalidPool);
        require_keys_eq!(pool.quote_mint, WSOL_MINT, VaultError::UnsupportedQuoteMint);
        require_keys_eq!(
            pool.pool_base_token_account,
            ctx.accounts.pool_base_token_account.key(),
            VaultError::InvalidPool
        );
        require_keys_eq!(
            pool.pool_quote_token_account,
            ctx.accounts.pool_quote_token_account.key(),
            VaultError::InvalidPool
        );
        let base_reserves = pump::token_account_amount(&ctx.accounts.pool_base_token_account)?;
        let quote_vault = pump::token_account_amount(&ctx.accounts.pool_quote_token_account)?;
        let quote_reserves = u64::try_from(
            (quote_vault as i128)
                .checked_add(pool.virtual_quote_reserves)
                .ok_or(VaultError::MathOverflow)?,
        )
        .map_err(|_| error!(VaultError::InvalidPool))?;
        require!(base_reserves > 0 && quote_reserves > 0, VaultError::InvalidPool);

        let market_cap = (quote_reserves as u128)
            .checked_mul(ctx.accounts.mint.supply as u128)
            .ok_or(VaultError::MathOverflow)?
            / (base_reserves as u128);
        let fees = pump::get_fees(
            &ctx.accounts.pump_fee_program,
            &ctx.accounts.amm_fee_config,
            &ctx.accounts.amm_program,
            market_cap,
            &WSOL_MINT,
        )?;
        let impact_cap = mul_div(
            quote_reserves,
            impact_cap_bps(&fees, MAX_AMM_BUYBACK_IMPACT_BPS),
            BPS_DENOMINATOR,
        )?;
        require!(spend_lamports <= impact_cap, VaultError::SpendAboveImpactCap);
        let allowed = v
            .buyback_lamports
            .min(v.buyback_max_spend_lamports)
            .min(impact_cap);
        check_min_fill(spend_lamports, allowed)?;
        let floor = min_out_floor(
            base_reserves,
            quote_reserves,
            spend_lamports,
            fees.total_bps(),
            v.buyback_max_slippage_bps,
        )?;
        require!(
            min_tokens_out > 0 && min_tokens_out >= floor,
            VaultError::SlippageTooLoose
        );

        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];

        // Everything the inbox owns in SOL terms before the buy: its own
        // lamports plus whatever already sits in its wrapped-SOL account
        // (possible if someone routed AMM creator fees there).
        let combined_before = ctx
            .accounts
            .inbox
            .lamports()
            .checked_add(ctx.accounts.inbox_quote_account.lamports())
            .ok_or(VaultError::MathOverflow)?;
        lend_cushion(
            &ctx.accounts.cranker,
            &ctx.accounts.inbox,
            &ctx.accounts.system_program,
        )?;
        let tokens_before = ctx.accounts.inbox_token_account.amount;

        // The inbox pays the wrapped-SOL account's rent itself and gets it
        // back when the account is closed below.
        associated_token::create_idempotent(CpiContext::new_with_signer(
            ctx.accounts.associated_token_program.to_account_info(),
            associated_token::Create {
                payer: ctx.accounts.inbox.to_account_info(),
                associated_token: ctx.accounts.inbox_quote_account.to_account_info(),
                authority: ctx.accounts.inbox.to_account_info(),
                mint: ctx.accounts.quote_mint.to_account_info(),
                system_program: ctx.accounts.system_program.to_account_info(),
                token_program: ctx.accounts.quote_token_program.to_account_info(),
            },
            &[seeds],
        ))?;
        inbox_pay(
            &ctx.accounts.inbox,
            &ctx.accounts.inbox_quote_account.to_account_info(),
            &ctx.accounts.system_program,
            seeds,
            spend_lamports,
        )?;
        token::sync_native(CpiContext::new(
            ctx.accounts.quote_token_program.to_account_info(),
            token::SyncNative {
                account: ctx.accounts.inbox_quote_account.to_account_info(),
            },
        ))?;
        {
            let a = &ctx.accounts;
            pump::amm_buy_exact_quote_in_v2(
                pump::AmmBuyExactQuoteInV2 {
                    pool: &a.pool.to_account_info(),
                    user: &a.inbox.to_account_info(),
                    global_config: &a.amm_global_config.to_account_info(),
                    base_mint: &a.mint.to_account_info(),
                    quote_mint: &a.quote_mint.to_account_info(),
                    user_base_token_account: &a.inbox_token_account.to_account_info(),
                    user_quote_token_account: &a.inbox_quote_account.to_account_info(),
                    pool_base_token_account: &a.pool_base_token_account.to_account_info(),
                    pool_quote_token_account: &a.pool_quote_token_account.to_account_info(),
                    base_token_program: &a.token_program.to_account_info(),
                    quote_token_program: &a.quote_token_program.to_account_info(),
                    system_program: &a.system_program.to_account_info(),
                    user_volume_accumulator: &a.user_volume_accumulator.to_account_info(),
                    fee_config: &a.amm_fee_config.to_account_info(),
                    buyback_fee_recipient: &a.buyback_fee_recipient.to_account_info(),
                    event_authority: &a.amm_event_authority.to_account_info(),
                    program: &a.amm_program.to_account_info(),
                },
                spend_lamports,
                min_tokens_out,
                &[seeds],
            )?;
        }
        ctx.accounts.inbox_token_account.reload()?;
        let tokens_after = ctx.accounts.inbox_token_account.amount;
        let bought = tokens_after
            .checked_sub(tokens_before)
            .ok_or(VaultError::MathOverflow)?;
        require!(bought >= min_tokens_out, VaultError::SlippageExceeded);

        // Unwrap: rent and any wrapped SOL left over return to the inbox.
        token::close_account(CpiContext::new_with_signer(
            ctx.accounts.quote_token_program.to_account_info(),
            token::CloseAccount {
                account: ctx.accounts.inbox_quote_account.to_account_info(),
                destination: ctx.accounts.inbox.to_account_info(),
                authority: ctx.accounts.inbox.to_account_info(),
            },
            &[seeds],
        ))?;
        token_interface::burn(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Burn {
                    mint: ctx.accounts.mint.to_account_info(),
                    from: ctx.accounts.inbox_token_account.to_account_info(),
                    authority: ctx.accounts.inbox.to_account_info(),
                },
                &[seeds],
            ),
            tokens_after,
        )?;

        let (spent, rent) = settle_buyback(
            &ctx.accounts.inbox,
            &ctx.accounts.cranker,
            &ctx.accounts.system_program,
            seeds,
            combined_before,
            spend_lamports,
        )?;
        let v = &mut ctx.accounts.vault;
        v.buyback_lamports = v
            .buyback_lamports
            .checked_sub(spent)
            .ok_or(VaultError::BucketExceeded)?;
        v.total_buyback_spent_lamports = add(v.total_buyback_spent_lamports, spent)?;
        v.total_tokens_burned = add(v.total_tokens_burned, tokens_after)?;
        v.last_buyback_ts = now;
        assert_solvent(v, ctx.accounts.inbox.lamports())?;
        emit!(BuybackBurned {
            mint: v.mint,
            lamports_spent: spent,
            tokens_bought: bought,
            tokens_burned: tokens_after,
            min_tokens_out,
            buyback_lamports_left: v.buyback_lamports,
            rent_paid_by_cranker: rent,
            on_amm: true,
        });
        Ok(())
    }

    /// Permissionless. Closes a wrapped-SOL token account owned by the inbox
    /// into the inbox and books the lamports like any other income. Needed
    /// when someone collects PumpSwap creator fees with
    /// `collect_coin_creator_fee`, which pays wrapped SOL.
    pub fn unwrap_quote(ctx: Context<UnwrapQuote>) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(v.active, VaultError::VaultNotActive);
        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
        token::close_account(CpiContext::new_with_signer(
            ctx.accounts.quote_token_program.to_account_info(),
            token::CloseAccount {
                account: ctx.accounts.inbox_quote_account.to_account_info(),
                destination: ctx.accounts.inbox.to_account_info(),
                authority: ctx.accounts.inbox.to_account_info(),
            },
            &[seeds],
        ))?;
        let inbox_lamports = ctx.accounts.inbox.lamports();
        allocate(&mut ctx.accounts.vault, inbox_lamports, false, false, false)
    }

    /// Vault authority only, once. Spends the deposit taken at init_vault on
    /// the curve with the inbox PDA as buyer (the coin's tax-exempt creator)
    /// and moves the tokens into the dev-lock account. The lock clock starts
    /// now. Put it in the launch transaction right after pump's create_v2.
    pub fn dev_buy(ctx: Context<DevBuy>, min_tokens_out: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let vault_key = ctx.accounts.vault.key();
        require!(!ctx.accounts.vault.dev_buy_done, VaultError::DevBuyAlreadyDone);
        ensure_active(
            &mut ctx.accounts.vault,
            vault_key,
            &ctx.accounts.bonding_curve,
            &ctx.accounts.mint.to_account_info(),
            &ctx.accounts.inbox.key(),
        )?;
        let v = &ctx.accounts.vault;
        let deposit = v.dev_buy_pending_lamports;
        require!(deposit > 0, VaultError::NoDevBuyPending);
        require!(min_tokens_out > 0, VaultError::SlippageTooLoose);
        checked_curve(&ctx.accounts.bonding_curve)?;

        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];

        // pump.fun charges the buyer rent on top of the spend the first time
        // an address trades (its user_volume_accumulator). The authority lends
        // the inbox a cushion for that; the settlement below returns whatever
        // was not needed, so fee buckets are never touched.
        let lamports_before = ctx.accounts.inbox.lamports();
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.authority.to_account_info(),
                    to: ctx.accounts.inbox.to_account_info(),
                },
            ),
            RENT_CUSHION_LAMPORTS,
        )?;
        let tokens_before = ctx.accounts.inbox_token_account.amount;
        {
            let a = &ctx.accounts;
            pump::buy_exact_quote_in_v3(
                pump::BuyExactQuoteInV3 {
                    global: &a.pump_global.to_account_info(),
                    base_mint: &a.mint.to_account_info(),
                    quote_mint: &a.quote_mint.to_account_info(),
                    base_token_program: &a.token_program.to_account_info(),
                    quote_token_program: &a.quote_token_program.to_account_info(),
                    bonding_curve: &a.bonding_curve.to_account_info(),
                    associated_base_bonding_curve: &a.associated_base_bonding_curve.to_account_info(),
                    associated_quote_bonding_curve: &a.associated_quote_bonding_curve.to_account_info(),
                    user: &a.inbox.to_account_info(),
                    associated_base_user: &a.inbox_token_account.to_account_info(),
                    associated_quote_user: &a.inbox_quote_account.to_account_info(),
                    user_volume_accumulator: &a.user_volume_accumulator.to_account_info(),
                    fee_config: &a.pump_fee_config.to_account_info(),
                    buyback_fee_recipient: &a.buyback_fee_recipient.to_account_info(),
                    system_program: &a.system_program.to_account_info(),
                    event_authority: &a.pump_event_authority.to_account_info(),
                    program: &a.pump_program.to_account_info(),
                },
                deposit,
                min_tokens_out,
                &[seeds],
            )?;
        }
        ctx.accounts.inbox_token_account.reload()?;
        let bought = ctx
            .accounts
            .inbox_token_account
            .amount
            .checked_sub(tokens_before)
            .ok_or(VaultError::MathOverflow)?;
        require!(bought >= min_tokens_out, VaultError::SlippageExceeded);
        // Settle: the inbox must end exactly `deposit` below where it started.
        let target = lamports_before
            .checked_sub(deposit)
            .ok_or(VaultError::MathOverflow)?;
        let now_lamports = ctx.accounts.inbox.lamports();
        let spent = lamports_before
            .checked_add(RENT_CUSHION_LAMPORTS)
            .and_then(|v| v.checked_sub(now_lamports))
            .ok_or(VaultError::MathOverflow)?;
        if now_lamports > target {
            inbox_pay(
                &ctx.accounts.inbox,
                &ctx.accounts.authority.to_account_info(),
                &ctx.accounts.system_program,
                seeds,
                now_lamports - target,
            )?;
        } else if target > now_lamports {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.authority.to_account_info(),
                        to: ctx.accounts.inbox.to_account_info(),
                    },
                ),
                target - now_lamports,
            )?;
        }

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.inbox_token_account.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.dev_lock_token_account.to_account_info(),
                    authority: ctx.accounts.inbox.to_account_info(),
                },
                &[seeds],
            ),
            bought,
            ctx.accounts.mint.decimals,
        )?;

        let v = &mut ctx.accounts.vault;
        v.dev_buy_pending_lamports = 0;
        v.dev_buy_done = true;
        v.dev_lock_start_ts = now;
        v.dev_locked_tokens = bought;
        v.dev_released_tokens = 0;
        assert_solvent(v, ctx.accounts.inbox.lamports())?;
        emit!(DevBuyExecuted {
            mint: v.mint,
            lamports_spent: spent,
            tokens_locked: bought,
            lock_start_ts: now,
            cliff_secs: v.dev_cliff_secs,
            vesting_secs: v.dev_vesting_secs,
        });
        Ok(())
    }

    /// Vault authority only: take the dev-buy deposit back instead of buying.
    /// After this no dev buy is possible for the vault.
    pub fn cancel_dev_buy(ctx: Context<CancelDevBuy>) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(!v.dev_buy_done, VaultError::DevBuyAlreadyDone);
        let deposit = v.dev_buy_pending_lamports;
        require!(deposit > 0, VaultError::NoDevBuyPending);
        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
        inbox_pay(
            &ctx.accounts.inbox,
            &ctx.accounts.authority.to_account_info(),
            &ctx.accounts.system_program,
            seeds,
            deposit,
        )?;
        let v = &mut ctx.accounts.vault;
        v.dev_buy_pending_lamports = 0;
        v.dev_buy_done = true;
        assert_solvent(v, ctx.accounts.inbox.lamports())?;
        emit!(DevBuyCancelled {
            mint: v.mint,
            refunded_lamports: deposit,
        });
        Ok(())
    }

    /// Permissionless. Sends the vested, not yet released dev tokens to a
    /// token account owned by the stored creator wallet.
    pub fn release_dev_tokens(ctx: Context<ReleaseDevTokens>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &ctx.accounts.vault;
        let vested = v.dev_vested(now)?;
        let amount = vested
            .checked_sub(v.dev_released_tokens)
            .ok_or(VaultError::MathOverflow)?;
        require!(amount > 0, VaultError::NothingVested);
        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.dev_lock_token_account.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.creator_token_account.to_account_info(),
                    authority: ctx.accounts.inbox.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;
        let v = &mut ctx.accounts.vault;
        v.dev_released_tokens = add(v.dev_released_tokens, amount)?;
        emit!(DevTokensReleased {
            mint: v.mint,
            creator_wallet: v.creator_wallet,
            amount,
            total_released: v.dev_released_tokens,
            total_locked: v.dev_locked_tokens,
        });
        Ok(())
    }

    /// Rewards authority only. Reserves `total_lamports` of the holder bucket
    /// for a merkle tree of (index, holder, lamports) leaves. TRUST: the
    /// program cannot verify the tree against token balances; it only
    /// guarantees the epoch can never pay out more than `total_lamports`,
    /// never pays a leaf twice and returns what is unclaimed at expiry.
    pub fn post_rewards_epoch(
        ctx: Context<PostRewardsEpoch>,
        merkle_root: [u8; 32],
        total_lamports: u64,
        num_leaves: u32,
        claim_window_secs: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(
            total_lamports > 0 && num_leaves > 0 && num_leaves <= MAX_REWARD_LEAVES,
            VaultError::InvalidEpochParams
        );
        require!(
            claim_window_secs > 0 && claim_window_secs <= MAX_CLAIM_WINDOW_SECS,
            VaultError::InvalidEpochParams
        );
        require!(
            claim_window_secs
                >= ctx
                    .accounts
                    .platform
                    .min_claim_window_secs
                    .max(MIN_CLAIM_WINDOW_SECS),
            VaultError::ClaimWindowTooShort
        );
        let v = &mut ctx.accounts.vault;
        require!(v.active, VaultError::VaultNotActive);
        // One epoch per challenge delay, so the guardian sees each one alone.
        require!(
            now.checked_sub(v.last_epoch_posted_at)
                .ok_or(VaultError::MathOverflow)?
                >= REWARDS_CLAIM_DELAY_SECS,
            VaultError::EpochTooSoon
        );
        require!(
            total_lamports <= v.rewards_lamports,
            VaultError::EpochAboveBucket
        );
        require!(
            total_lamports
                <= mul_div(v.rewards_lamports, MAX_EPOCH_BUCKET_BPS, BPS_DENOMINATOR)?,
            VaultError::EpochAboveCap
        );
        v.last_epoch_posted_at = now;
        v.rewards_lamports = v
            .rewards_lamports
            .checked_sub(total_lamports)
            .ok_or(VaultError::EpochAboveBucket)?;
        v.rewards_reserved_lamports = add(v.rewards_reserved_lamports, total_lamports)?;
        let epoch_id = v.next_epoch;
        v.next_epoch = add(v.next_epoch, 1)?;

        let e = &mut ctx.accounts.epoch;
        e.vault = v.key();
        e.epoch_id = epoch_id;
        e.merkle_root = merkle_root;
        e.total_lamports = total_lamports;
        e.claimed_lamports = 0;
        e.num_leaves = num_leaves;
        e.claimed_count = 0;
        e.posted_at = now;
        e.claim_start = now
            .checked_add(REWARDS_CLAIM_DELAY_SECS)
            .ok_or(VaultError::MathOverflow)?;
        e.expires_at = e
            .claim_start
            .checked_add(claim_window_secs)
            .ok_or(VaultError::MathOverflow)?;
        e.min_leaf_lamports = Rent::get()?.minimum_balance(0);
        e.payer = ctx.accounts.rewards_authority.key();
        e.bump = ctx.bumps.epoch;
        e.claimed_bitmap = vec![0u8; (num_leaves as usize).div_ceil(8)];
        emit!(RewardsEpochPosted {
            mint: v.mint,
            epoch: e.key(),
            epoch_id,
            merkle_root,
            total_lamports,
            num_leaves,
            claim_start: e.claim_start,
            expires_at: e.expires_at,
            min_leaf_lamports: e.min_leaf_lamports,
        });
        Ok(())
    }

    /// Permissionless: anyone may submit a holder's proof, the lamports always
    /// go to the holder named in the leaf.
    pub fn claim_reward(
        ctx: Context<ClaimReward>,
        index: u32,
        amount: u64,
        proof: Vec<[u8; 32]>,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let epoch_key = ctx.accounts.epoch.key();
        let e = &mut ctx.accounts.epoch;
        require!(now >= e.claim_start, VaultError::ClaimNotOpen);
        require!(now < e.expires_at, VaultError::EpochExpired);
        require!(amount >= e.min_leaf_lamports, VaultError::LeafBelowMinimum);
        require!(index < e.num_leaves, VaultError::InvalidLeafIndex);
        require!(!e.is_claimed(index), VaultError::AlreadyClaimed);
        require!(proof.len() <= MAX_PROOF_LEN, VaultError::InvalidProof);
        let leaf = reward_leaf(&epoch_key, index, &ctx.accounts.holder.key(), amount);
        require!(
            verify_proof(&proof, &e.merkle_root, leaf),
            VaultError::InvalidProof
        );
        let claimed = add(e.claimed_lamports, amount)?;
        require!(claimed <= e.total_lamports, VaultError::EpochOverdrawn);
        e.claimed_lamports = claimed;
        e.claimed_count = e.claimed_count.checked_add(1).ok_or(VaultError::MathOverflow)?;
        e.set_claimed(index);
        let epoch_id = e.epoch_id;

        let v = &mut ctx.accounts.vault;
        v.rewards_reserved_lamports = v
            .rewards_reserved_lamports
            .checked_sub(amount)
            .ok_or(VaultError::MathOverflow)?;
        v.total_rewards_claimed_lamports = add(v.total_rewards_claimed_lamports, amount)?;
        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
        inbox_pay(
            &ctx.accounts.inbox,
            &ctx.accounts.holder.to_account_info(),
            &ctx.accounts.system_program,
            seeds,
            amount,
        )?;
        assert_solvent(&ctx.accounts.vault, ctx.accounts.inbox.lamports())?;
        emit!(RewardClaimed {
            mint: mint_key,
            epoch_id,
            index,
            holder: ctx.accounts.holder.key(),
            amount,
        });
        Ok(())
    }

    /// Permissionless, after the epoch's expiry: unclaimed lamports go back to
    /// the holder bucket and the epoch account's rent returns to its payer.
    pub fn expire_rewards_epoch(ctx: Context<ExpireRewardsEpoch>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let e = &ctx.accounts.epoch;
        require!(now >= e.expires_at, VaultError::EpochNotExpired);
        let unclaimed = e
            .total_lamports
            .checked_sub(e.claimed_lamports)
            .ok_or(VaultError::MathOverflow)?;
        let v = &mut ctx.accounts.vault;
        v.rewards_reserved_lamports = v
            .rewards_reserved_lamports
            .checked_sub(unclaimed)
            .ok_or(VaultError::MathOverflow)?;
        v.rewards_lamports = add(v.rewards_lamports, unclaimed)?;
        emit!(RewardsEpochExpired {
            mint: v.mint,
            epoch_id: e.epoch_id,
            claimed_lamports: e.claimed_lamports,
            returned_lamports: unclaimed,
        });
        Ok(())
    }

    /// Guardian only: cancels a rewards epoch (normally during its challenge
    /// delay, before any claim is possible). Everything not yet claimed goes
    /// back to the holder bucket and the epoch account is closed.
    pub fn cancel_rewards_epoch(ctx: Context<CancelRewardsEpoch>) -> Result<()> {
        let e = &ctx.accounts.epoch;
        let unclaimed = e
            .total_lamports
            .checked_sub(e.claimed_lamports)
            .ok_or(VaultError::MathOverflow)?;
        let v = &mut ctx.accounts.vault;
        v.rewards_reserved_lamports = v
            .rewards_reserved_lamports
            .checked_sub(unclaimed)
            .ok_or(VaultError::MathOverflow)?;
        v.rewards_lamports = add(v.rewards_lamports, unclaimed)?;
        emit!(RewardsEpochCancelled {
            mint: v.mint,
            epoch_id: e.epoch_id,
            claimed_lamports: e.claimed_lamports,
            returned_lamports: unclaimed,
        });
        Ok(())
    }

    /// Permissionless: pays the whole creator bucket to the stored wallet.
    pub fn pay_creator(ctx: Context<PayCreator>) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        require!(v.active, VaultError::VaultNotActive);
        let amount = v.creator_lamports;
        require!(amount > 0, VaultError::NothingToPay);
        v.creator_lamports = 0;
        v.total_creator_paid_lamports = add(v.total_creator_paid_lamports, amount)?;
        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
        inbox_pay(
            &ctx.accounts.inbox,
            &ctx.accounts.creator_wallet.to_account_info(),
            &ctx.accounts.system_program,
            seeds,
            amount,
        )?;
        assert_solvent(&ctx.accounts.vault, ctx.accounts.inbox.lamports())?;
        emit!(CreatorPaid {
            mint: mint_key,
            creator_wallet: ctx.accounts.creator_wallet.key(),
            amount,
        });
        Ok(())
    }

    /// Permissionless: pays the whole platform bucket to the treasury.
    pub fn pay_platform(ctx: Context<PayPlatform>) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        require!(v.active, VaultError::VaultNotActive);
        let amount = v.platform_lamports;
        require!(amount > 0, VaultError::NothingToPay);
        v.platform_lamports = 0;
        v.total_platform_paid_lamports = add(v.total_platform_paid_lamports, amount)?;
        let mint_key = v.mint;
        let bump = [v.inbox_bump];
        let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
        inbox_pay(
            &ctx.accounts.inbox,
            &ctx.accounts.treasury.to_account_info(),
            &ctx.accounts.system_program,
            seeds,
            amount,
        )?;
        assert_solvent(&ctx.accounts.vault, ctx.accounts.inbox.lamports())?;
        emit!(PlatformPaid {
            mint: mint_key,
            treasury: ctx.accounts.treasury.key(),
            amount,
        });
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

fn add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or_else(|| error!(VaultError::MathOverflow))
}

fn mul_div(a: u64, b: u64, c: u64) -> Result<u64> {
    let v = (a as u128)
        .checked_mul(b as u128)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(c as u128)
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(v).map_err(|_| error!(VaultError::MathOverflow))
}

fn require_claim_window(secs: i64) -> Result<()> {
    require!(secs >= MIN_CLAIM_WINDOW_SECS, VaultError::ClaimWindowTooShort);
    require!(secs <= MAX_CLAIM_WINDOW_SECS, VaultError::InvalidEpochParams);
    Ok(())
}

fn emit_platform_updated(p: &Platform) {
    emit!(PlatformUpdated {
        admin: p.admin,
        pending_admin: p.pending_admin,
        guardian: p.guardian,
        treasury: p.treasury,
        rewards_authority: p.rewards_authority,
        pending_rewards_authority: p.pending_rewards_authority,
        rewards_authority_effective_at: p.rewards_authority_effective_at,
        platform_fee_bps: p.platform_fee_bps,
        min_claim_window_secs: p.min_claim_window_secs,
    });
}

/// What a vault needs from the coin pump.fun created before it may handle
/// money for it.
fn bind_checks(curve_ai: &AccountInfo, mint_ai: &AccountInfo, inbox: &Pubkey) -> Result<()> {
    let curve = pump::read_curve(curve_ai)?;
    require_keys_eq!(curve.creator, *inbox, VaultError::CreatorNotInbox);
    if let Some(q) = curve.quote_mint {
        // SOL-paired curves carry wrapped SOL (older layouts: zeroes).
        require!(
            q == WSOL_MINT || q == Pubkey::default(),
            VaultError::UnsupportedQuoteMint
        );
    }
    require!(
        !curve.is_mayhem_mode && !curve.is_cashback_coin && !curve.is_holder_reward,
        VaultError::UnsupportedCoinType
    );
    require_keys_eq!(
        *mint_ai.owner,
        anchor_spl::token_2022::ID,
        VaultError::UnsupportedCoinType
    );
    Ok(())
}

/// Runs the binding check once and remembers the result.
fn ensure_active(
    v: &mut Vault,
    vault_key: Pubkey,
    curve_ai: &AccountInfo,
    mint_ai: &AccountInfo,
    inbox: &Pubkey,
) -> Result<()> {
    if v.active {
        return Ok(());
    }
    bind_checks(curve_ai, mint_ai, inbox)?;
    v.active = true;
    emit!(VaultActivated {
        mint: v.mint,
        vault: vault_key,
        inbox: *inbox,
    });
    Ok(())
}

/// Impact cap in bps of the reserves: half of pump.fun's current protocol +
/// creator fee, never above `max_bps`.
fn impact_cap_bps(fees: &pump::Fees, max_bps: u64) -> u64 {
    (fees.non_lp_bps() / IMPACT_CAP_FEE_DIVISOR).min(max_bps)
}

/// Quote (before fees) that buys everything the curve still has for sale.
fn curve_remaining_cost(c: &pump::Curve) -> Result<u64> {
    let left = c
        .virtual_token_reserves
        .checked_sub(c.real_token_reserves)
        .filter(|v| *v > 0)
        .ok_or(VaultError::InvalidBondingCurve)?;
    let cost = (c.virtual_quote_reserves as u128)
        .checked_mul(c.real_token_reserves as u128)
        .ok_or(VaultError::MathOverflow)?
        / (left as u128);
    Ok(u64::try_from(cost).unwrap_or(u64::MAX))
}

/// A buyback has to use (almost) everything the limits allow.
fn check_min_fill(spend_lamports: u64, allowed: u64) -> Result<()> {
    require!(
        allowed >= MIN_BUYBACK_SPEND_LAMPORTS,
        VaultError::BuybackUnavailable
    );
    let min_spend = mul_div(allowed, MIN_BUYBACK_FILL_BPS, BPS_DENOMINATOR)?;
    require!(spend_lamports >= min_spend, VaultError::SpendBelowMinimum);
    Ok(())
}

/// The cranker lends the inbox the rent cushion for a pump.fun trade.
fn lend_cushion<'info>(
    cranker: &Signer<'info>,
    inbox: &UncheckedAccount<'info>,
    system_program: &Program<'info, System>,
) -> Result<()> {
    system_program::transfer(
        CpiContext::new(
            system_program.to_account_info(),
            system_program::Transfer {
                from: cranker.to_account_info(),
                to: inbox.to_account_info(),
            },
        ),
        RENT_CUSHION_LAMPORTS,
    )
}

/// Returns the cushion to the cranker, minus whatever the trade cost above
/// `spend` (rent pump.fun charged the buyer). Result: (lamports to debit from
/// the bucket, rent the cranker paid). The bucket never pays more than
/// `spend`, and less if pump.fun left part of the budget unspent.
fn settle_buyback<'info>(
    inbox: &UncheckedAccount<'info>,
    cranker: &Signer<'info>,
    system_program: &Program<'info, System>,
    seeds: &[&[u8]],
    before: u64,
    spend: u64,
) -> Result<(u64, u64)> {
    let cost = before
        .checked_add(RENT_CUSHION_LAMPORTS)
        .and_then(|v| v.checked_sub(inbox.lamports()))
        .ok_or(VaultError::MathOverflow)?;
    let (debit, rent) = if cost > spend {
        (spend, cost - spend)
    } else {
        (cost, 0)
    };
    let refund = RENT_CUSHION_LAMPORTS
        .checked_sub(rent)
        .ok_or(VaultError::RentAboveCushion)?;
    if refund > 0 {
        inbox_pay(inbox, &cranker.to_account_info(), system_program, seeds, refund)?;
    }
    Ok((debit, rent))
}


fn validate_rules(r: &RulesArgs) -> Result<()> {
    require_keys_neq!(r.creator_wallet, Pubkey::default(), VaultError::InvalidAddress);
    let sum = (r.buyback_bps as u64) + (r.holders_bps as u64) + (r.creator_bps as u64);
    require!(sum == BPS_DENOMINATOR, VaultError::InvalidSplit);
    require!(
        r.buyback_max_spend_lamports >= MIN_BUYBACK_MAX_SPEND_LAMPORTS
            && (MIN_BUYBACK_SLIPPAGE_BPS..=MAX_BUYBACK_SLIPPAGE_BPS)
                .contains(&r.buyback_max_slippage_bps)
            && (MIN_BUYBACK_INTERVAL_SECS..=MAX_BUYBACK_INTERVAL_SECS)
                .contains(&r.buyback_min_interval_secs),
        VaultError::InvalidBuybackParams
    );
    Ok(())
}

fn apply_rules(v: &mut Vault, r: &RulesArgs) {
    v.creator_wallet = r.creator_wallet;
    v.buyback_bps = r.buyback_bps;
    v.holders_bps = r.holders_bps;
    v.creator_bps = r.creator_bps;
    v.buyback_max_spend_lamports = r.buyback_max_spend_lamports;
    v.buyback_min_interval_secs = r.buyback_min_interval_secs;
    v.buyback_max_slippage_bps = r.buyback_max_slippage_bps;
    v.locked = r.lock;
}

/// The inbox must always hold its rent reserve plus every booked lamport.
fn assert_solvent(v: &Vault, inbox_lamports: u64) -> Result<()> {
    let need = add(Rent::get()?.minimum_balance(0), v.accounted()?)?;
    require!(inbox_lamports >= need, VaultError::InboxUnderfunded);
    Ok(())
}

/// Books the inbox's unbooked lamports into the buckets. Each share is rounded
/// down; the remainder (a few lamports at most) stays unbooked and is part of
/// the next call's income, so nothing is ever lost or double counted.
fn allocate(
    v: &mut Vault,
    inbox_lamports: u64,
    via_pump_cpi: bool,
    via_amm_cpi: bool,
    curve_complete: bool,
) -> Result<()> {
    let floor = add(Rent::get()?.minimum_balance(0), v.accounted()?)?;
    let fresh = inbox_lamports
        .checked_sub(floor)
        .ok_or(VaultError::InboxUnderfunded)?;
    let to_platform = mul_div(fresh, v.platform_fee_bps as u64, BPS_DENOMINATOR)?;
    let rest = fresh - to_platform;
    let to_buyback = mul_div(rest, v.buyback_bps as u64, BPS_DENOMINATOR)?;
    let to_holders = mul_div(rest, v.holders_bps as u64, BPS_DENOMINATOR)?;
    let to_creator = mul_div(rest, v.creator_bps as u64, BPS_DENOMINATOR)?;
    let booked = add(add(add(to_platform, to_buyback)?, to_holders)?, to_creator)?;
    let dust = fresh.checked_sub(booked).ok_or(VaultError::MathOverflow)?;

    v.platform_lamports = add(v.platform_lamports, to_platform)?;
    v.buyback_lamports = add(v.buyback_lamports, to_buyback)?;
    v.rewards_lamports = add(v.rewards_lamports, to_holders)?;
    v.creator_lamports = add(v.creator_lamports, to_creator)?;
    v.total_collected_lamports = add(v.total_collected_lamports, booked)?;
    emit!(FeesCollected {
        mint: v.mint,
        amount: booked,
        to_platform,
        to_buyback,
        to_holders,
        to_creator,
        dust,
        via_pump_cpi,
        via_amm_cpi,
        curve_complete,
    });
    Ok(())
}

/// System transfer out of the inbox, signed with its seeds.
fn inbox_pay<'info>(
    inbox: &UncheckedAccount<'info>,
    to: &AccountInfo<'info>,
    system_program: &Program<'info, System>,
    seeds: &[&[u8]],
    lamports: u64,
) -> Result<()> {
    system_program::transfer(
        CpiContext::new_with_signer(
            system_program.to_account_info(),
            system_program::Transfer {
                from: inbox.to_account_info(),
                to: to.clone(),
            },
            &[seeds],
        ),
        lamports,
    )
}

/// Reads the curve and rejects what the vault cannot trade on.
fn checked_curve(ai: &AccountInfo) -> Result<pump::Curve> {
    let curve = pump::read_curve(ai)?;
    require!(!curve.complete, VaultError::CurveComplete);
    if let Some(q) = curve.quote_mint {
        // SOL-paired curves carry wrapped SOL (older layouts: zeroes).
        require!(
            q == WSOL_MINT || q == Pubkey::default(),
            VaultError::UnsupportedQuoteMint
        );
    }
    require!(
        curve.virtual_quote_reserves > 0 && curve.virtual_token_reserves > 0,
        VaultError::InvalidBondingCurve
    );
    Ok(curve)
}

/// Limits shared by both buyback paths, checked before any money moves.
fn check_buyback_limits(v: &Vault, now: i64, spend_lamports: u64) -> Result<()> {
    require!(spend_lamports > 0, VaultError::ZeroSpend);
    require!(
        v.buyback_lamports >= MIN_BUYBACK_SPEND_LAMPORTS,
        VaultError::BucketBelowMinimum
    );
    require!(
        spend_lamports <= v.buyback_max_spend_lamports,
        VaultError::SpendAboveMax
    );
    require!(
        spend_lamports <= v.buyback_lamports,
        VaultError::SpendAboveBucket
    );
    require!(
        now.checked_sub(v.last_buyback_ts)
            .ok_or(VaultError::MathOverflow)?
            >= v.buyback_min_interval_secs,
        VaultError::BuybackTooSoon
    );
    Ok(())
}

/// Lowest `min_tokens_out` the vault accepts for spending `spend` lamports:
/// the constant-product quote at the current reserves, reduced by pump.fun's
/// current trade fee (`fee_bps`, read from its fee program) and then by the
/// vault's `slippage_bps`. Because the fee is taken from what pump.fun itself
/// reports, a fee change cannot make the floor unreachable.
pub fn min_out_floor(
    token_reserves: u64,
    quote_reserves: u64,
    spend: u64,
    fee_bps: u64,
    slippage_bps: u16,
) -> Result<u64> {
    let vt = token_reserves as u128;
    let vq = quote_reserves as u128;
    let s = spend as u128;
    let quote = vt
        .checked_mul(s)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(vq.checked_add(s).ok_or(VaultError::MathOverflow)?)
        .ok_or(VaultError::MathOverflow)?;
    let keep = (BPS_DENOMINATOR as u128)
        .saturating_sub(fee_bps as u128)
        .saturating_sub(slippage_bps as u128);
    let floor = quote
        .checked_mul(keep)
        .ok_or(VaultError::MathOverflow)?
        / (BPS_DENOMINATOR as u128);
    u64::try_from(floor).map_err(|_| error!(VaultError::MathOverflow))
}

/// leaf = keccak(0x00 || keccak(epoch || index u32 LE || holder || amount u64 LE))
pub fn reward_leaf(epoch: &Pubkey, index: u32, holder: &Pubkey, amount: u64) -> [u8; 32] {
    let inner = keccak::hashv(&[
        epoch.as_ref(),
        &index.to_le_bytes(),
        holder.as_ref(),
        &amount.to_le_bytes(),
    ]);
    keccak::hashv(&[&[0u8], inner.as_ref()]).to_bytes()
}

/// node = keccak(0x01 || min(a, b) || max(a, b))
pub fn verify_proof(proof: &[[u8; 32]], root: &[u8; 32], leaf: [u8; 32]) -> bool {
    let mut node = leaf;
    for sibling in proof {
        node = if node <= *sibling {
            keccak::hashv(&[&[1u8], &node, sibling]).to_bytes()
        } else {
            keccak::hashv(&[&[1u8], sibling, &node]).to_bytes()
        };
    }
    node == *root
}

// ---------------------------------------------------------------------------
// accounts
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct InitializePlatform<'info> {
    #[account(mut)]
    pub upgrade_authority: Signer<'info>,
    #[account(
        init,
        payer = upgrade_authority,
        space = 8 + Platform::INIT_SPACE,
        seeds = [PLATFORM_SEED],
        bump
    )]
    pub platform: Account<'info, Platform>,
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key()) @ VaultError::NotUpgradeAuthority
    )]
    pub program: Program<'info, crate::program::BopVault>,
    #[account(
        constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key()) @ VaultError::NotUpgradeAuthority
    )]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdatePlatform<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [PLATFORM_SEED],
        bump = platform.bump,
        has_one = admin @ VaultError::NotPlatformAdmin
    )]
    pub platform: Account<'info, Platform>,
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub pending_admin: Signer<'info>,
    #[account(
        mut,
        seeds = [PLATFORM_SEED],
        bump = platform.bump,
        has_one = pending_admin @ VaultError::NotPendingAdmin
    )]
    pub platform: Account<'info, Platform>,
}

#[derive(Accounts)]
pub struct ApplyRewardsAuthority<'info> {
    #[account(mut, seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
}

#[derive(Accounts)]
pub struct GuardianOnly<'info> {
    pub guardian: Signer<'info>,
    #[account(
        mut,
        seeds = [PLATFORM_SEED],
        bump = platform.bump,
        has_one = guardian @ VaultError::NotGuardian
    )]
    pub platform: Account<'info, Platform>,
}

#[derive(Accounts)]
pub struct SetGuardian<'info> {
    pub guardian: Signer<'info>,
    pub new_guardian: Signer<'info>,
    #[account(
        mut,
        seeds = [PLATFORM_SEED],
        bump = platform.bump,
        has_one = guardian @ VaultError::NotGuardian
    )]
    pub platform: Account<'info, Platform>,
}

#[derive(Accounts)]
pub struct Activate<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: must be the vault's mint; its owner program is checked.
    #[account(address = vault.mint @ VaultError::WrongMint)]
    pub mint: UncheckedAccount<'info>,
    /// CHECK: pump.fun bonding curve of the mint; owner and contents are checked.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseUnboundVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        mut,
        close = authority,
        seeds = [VAULT_SEED, vault.mint.as_ref()],
        bump = vault.bump,
        has_one = authority @ VaultError::NotVaultAuthority
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: must be the vault's mint (may not exist yet).
    #[account(address = vault.mint @ VaultError::WrongMint)]
    pub mint: UncheckedAccount<'info>,
    /// CHECK: pump.fun bonding curve address of the mint (may not exist yet).
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CollectAmm<'info> {
    /// Pays PumpSwap's / pump.fun's small rent top-ups, if any.
    #[account(mut)]
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA (the pool's coin creator).
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: wrapped SOL mint.
    #[account(address = WSOL_MINT @ VaultError::UnsupportedQuoteMint)]
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: must be the coin's canonical PumpSwap pool; checked in the handler.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: the pool's wrapped-SOL account; PumpSwap checks it.
    #[account(mut)]
    pub pool_quote_token_account: UncheckedAccount<'info>,
    /// CHECK: PumpSwap GlobalConfig PDA, validated by PumpSwap.
    pub amm_global_config: UncheckedAccount<'info>,
    /// CHECK: PumpSwap's creator vault authority of the inbox.
    #[account(
        mut,
        seeds = [pump::AMM_CREATOR_VAULT_SEED, inbox.key().as_ref()],
        bump,
        seeds::program = pump::PUMP_AMM_PROGRAM_ID
    )]
    pub coin_creator_vault_authority: UncheckedAccount<'info>,
    /// CHECK: wrapped-SOL account of that authority; PumpSwap checks it.
    #[account(mut)]
    pub coin_creator_vault_ata: UncheckedAccount<'info>,
    /// CHECK: pump.fun creator vault of the inbox.
    #[account(
        mut,
        seeds = [pump::CREATOR_VAULT_SEED, inbox.key().as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub creator_vault: UncheckedAccount<'info>,
    /// CHECK: creator vault's wrapped-SOL ATA address; pump.fun checks it.
    #[account(mut)]
    pub creator_vault_quote_account: UncheckedAccount<'info>,
    /// CHECK: inbox's wrapped-SOL ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: PumpSwap event authority PDA, validated by PumpSwap.
    pub amm_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to PumpSwap's program id.
    #[account(address = pump::PUMP_AMM_PROGRAM_ID)]
    pub amm_program: UncheckedAccount<'info>,
    /// CHECK: pump.fun event authority PDA, validated by pump.fun.
    pub pump_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's program id.
    #[account(address = pump::PUMP_PROGRAM_ID)]
    pub pump_program: UncheckedAccount<'info>,
    pub quote_token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CancelRewardsEpoch<'info> {
    pub guardian: Signer<'info>,
    #[account(
        seeds = [PLATFORM_SEED],
        bump = platform.bump,
        has_one = guardian @ VaultError::NotGuardian
    )]
    pub platform: Account<'info, Platform>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut,
        close = payer,
        seeds = [EPOCH_SEED, vault.key().as_ref(), &epoch.epoch_id.to_le_bytes()],
        bump = epoch.bump,
        has_one = vault @ VaultError::WrongMint,
        has_one = payer @ VaultError::WrongRecipient
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    /// CHECK: whoever paid the epoch account's rent; gets it back.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct InitVault<'info> {
    #[account(mut)]
    pub launcher: Signer<'info>,
    /// The coin's mint keypair. It signs pump's create_v2 in the same launch,
    /// so requiring it here ties the vault to whoever launches the coin.
    pub mint: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(
        init,
        payer = launcher,
        space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, mint.key().as_ref()],
        bump
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: system-owned PDA without data; only receives lamports here.
    #[account(mut, seeds = [INBOX_SEED, mint.key().as_ref()], bump)]
    pub inbox: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateRules<'info> {
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.mint.as_ref()],
        bump = vault.bump,
        has_one = authority @ VaultError::NotVaultAuthority
    )]
    pub vault: Box<Account<'info, Vault>>,
}

#[derive(Accounts)]
pub struct Collect<'info> {
    /// Pays pump.fun's small rent top-ups, if any.
    #[account(mut)]
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA (pump.fun `creator`).
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: must be the vault's mint; pump.fun reads it.
    #[account(address = vault.mint @ VaultError::WrongMint)]
    pub mint: UncheckedAccount<'info>,
    /// CHECK: pump.fun Global PDA, validated by pump.fun.
    pub pump_global: UncheckedAccount<'info>,
    /// CHECK: wrapped SOL mint.
    #[account(address = WSOL_MINT @ VaultError::UnsupportedQuoteMint)]
    pub quote_mint: UncheckedAccount<'info>,
    pub quote_token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    /// CHECK: pump.fun bonding curve of the mint.
    #[account(
        mut,
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
    /// CHECK: curve's wrapped-SOL ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub associated_quote_bonding_curve: UncheckedAccount<'info>,
    /// CHECK: pump.fun creator vault of the inbox.
    #[account(
        mut,
        seeds = [pump::CREATOR_VAULT_SEED, inbox.key().as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub creator_vault: UncheckedAccount<'info>,
    /// CHECK: creator vault's wrapped-SOL ATA address; pump.fun checks it.
    #[account(mut)]
    pub creator_vault_quote_account: UncheckedAccount<'info>,
    /// CHECK: inbox's wrapped-SOL ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: pump.fun event authority PDA, validated by pump.fun.
    pub pump_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's program id.
    #[account(address = pump::PUMP_PROGRAM_ID)]
    pub pump_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Sync<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct BuybackAndBurn<'info> {
    /// Pays for the inbox token account if it does not exist yet.
    #[account(mut)]
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA; buyer and burn authority.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    #[account(mut, address = vault.mint @ VaultError::WrongMint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed,
        payer = cranker,
        associated_token::mint = mint,
        associated_token::authority = inbox,
        associated_token::token_program = token_program
    )]
    pub inbox_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: pump.fun Global PDA, validated by pump.fun.
    pub pump_global: UncheckedAccount<'info>,
    /// CHECK: wrapped SOL mint.
    #[account(address = WSOL_MINT @ VaultError::UnsupportedQuoteMint)]
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: pump.fun bonding curve of the mint.
    #[account(
        mut,
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
    /// CHECK: curve's token account; pump.fun checks it.
    #[account(mut)]
    pub associated_base_bonding_curve: UncheckedAccount<'info>,
    /// CHECK: curve's wrapped-SOL ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub associated_quote_bonding_curve: UncheckedAccount<'info>,
    /// CHECK: inbox's wrapped-SOL ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: pump.fun volume accumulator of the inbox; pump.fun checks it.
    #[account(mut)]
    pub user_volume_accumulator: UncheckedAccount<'info>,
    /// CHECK: pump fees program FeeConfig; the fee program and pump.fun check it.
    pub pump_fee_config: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's fee program (read-only fee lookup).
    #[account(address = pump::PUMP_FEE_PROGRAM_ID)]
    pub pump_fee_program: UncheckedAccount<'info>,
    /// CHECK: one of pump.fun's buyback fee recipients; pump.fun checks it.
    #[account(mut)]
    pub buyback_fee_recipient: UncheckedAccount<'info>,
    /// CHECK: pump.fun event authority PDA, validated by pump.fun.
    pub pump_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's program id.
    #[account(address = pump::PUMP_PROGRAM_ID)]
    pub pump_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    pub quote_token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct BuybackAndBurnAmm<'info> {
    /// Pays for the inbox token account if it does not exist yet.
    #[account(mut)]
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA; buyer and burn authority.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    #[account(mut, address = vault.mint @ VaultError::WrongMint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed,
        payer = cranker,
        associated_token::mint = mint,
        associated_token::authority = inbox,
        associated_token::token_program = token_program
    )]
    pub inbox_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: the inbox's wrapped-SOL associated token account; created and
    /// closed inside the instruction.
    #[account(
        mut,
        address = associated_token::get_associated_token_address_with_program_id(
            &inbox.key(), &WSOL_MINT, &quote_token_program.key()
        ) @ VaultError::WrongRecipient
    )]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: wrapped SOL mint.
    #[account(address = WSOL_MINT @ VaultError::UnsupportedQuoteMint)]
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: must be the coin's canonical PumpSwap pool; checked in the handler.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: must equal pool.pool_base_token_account; checked in the handler.
    #[account(mut)]
    pub pool_base_token_account: UncheckedAccount<'info>,
    /// CHECK: must equal pool.pool_quote_token_account; checked in the handler.
    #[account(mut)]
    pub pool_quote_token_account: UncheckedAccount<'info>,
    /// CHECK: PumpSwap GlobalConfig PDA, validated by PumpSwap.
    pub amm_global_config: UncheckedAccount<'info>,
    /// CHECK: PumpSwap volume accumulator of the inbox; PumpSwap checks it.
    #[account(mut)]
    pub user_volume_accumulator: UncheckedAccount<'info>,
    /// CHECK: pump fees program FeeConfig for PumpSwap; the fee program and PumpSwap check it.
    pub amm_fee_config: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's fee program (read-only fee lookup).
    #[account(address = pump::PUMP_FEE_PROGRAM_ID)]
    pub pump_fee_program: UncheckedAccount<'info>,
    /// CHECK: wrapped-SOL account of a pump.fun buyback fee recipient; PumpSwap checks it.
    #[account(mut)]
    pub buyback_fee_recipient: UncheckedAccount<'info>,
    /// CHECK: PumpSwap event authority PDA, validated by PumpSwap.
    pub amm_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to PumpSwap's program id.
    #[account(address = pump::PUMP_AMM_PROGRAM_ID)]
    pub amm_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    pub quote_token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UnwrapQuote<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    #[account(
        mut,
        token::mint = WSOL_MINT,
        token::authority = inbox,
        token::token_program = quote_token_program
    )]
    pub inbox_quote_account: Box<Account<'info, token::TokenAccount>>,
    pub quote_token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct DevBuy<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.mint.as_ref()],
        bump = vault.bump,
        has_one = authority @ VaultError::NotVaultAuthority
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA; buyer and token authority.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    #[account(address = vault.mint @ VaultError::WrongMint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed,
        payer = authority,
        associated_token::mint = mint,
        associated_token::authority = inbox,
        associated_token::token_program = token_program
    )]
    pub inbox_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init,
        payer = authority,
        seeds = [DEV_LOCK_SEED, vault.mint.as_ref()],
        bump,
        token::mint = mint,
        token::authority = inbox,
        token::token_program = token_program
    )]
    pub dev_lock_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: pump.fun Global PDA, validated by pump.fun.
    pub pump_global: UncheckedAccount<'info>,
    /// CHECK: wrapped SOL mint.
    #[account(address = WSOL_MINT @ VaultError::UnsupportedQuoteMint)]
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: pump.fun bonding curve of the mint.
    #[account(
        mut,
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
    /// CHECK: curve's token account; pump.fun checks it.
    #[account(mut)]
    pub associated_base_bonding_curve: UncheckedAccount<'info>,
    /// CHECK: curve's wrapped-SOL ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub associated_quote_bonding_curve: UncheckedAccount<'info>,
    /// CHECK: inbox's wrapped-SOL ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: pump.fun volume accumulator of the inbox; pump.fun checks it.
    #[account(mut)]
    pub user_volume_accumulator: UncheckedAccount<'info>,
    /// CHECK: pump fees program FeeConfig; pump.fun checks it.
    pub pump_fee_config: UncheckedAccount<'info>,
    /// CHECK: one of pump.fun's buyback fee recipients; pump.fun checks it.
    #[account(mut)]
    pub buyback_fee_recipient: UncheckedAccount<'info>,
    /// CHECK: pump.fun event authority PDA, validated by pump.fun.
    pub pump_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's program id.
    #[account(address = pump::PUMP_PROGRAM_ID)]
    pub pump_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    pub quote_token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CancelDevBuy<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.mint.as_ref()],
        bump = vault.bump,
        has_one = authority @ VaultError::NotVaultAuthority
    )]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReleaseDevTokens<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA; token authority of the lock account.
    #[account(seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    #[account(address = vault.mint @ VaultError::WrongMint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [DEV_LOCK_SEED, vault.mint.as_ref()],
        bump,
        token::mint = mint,
        token::authority = inbox,
        token::token_program = token_program
    )]
    pub dev_lock_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = mint,
        token::token_program = token_program,
        constraint = creator_token_account.owner == vault.creator_wallet @ VaultError::WrongRecipient
    )]
    pub creator_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token2022>,
}

#[derive(Accounts)]
#[instruction(merkle_root: [u8; 32], total_lamports: u64, num_leaves: u32)]
pub struct PostRewardsEpoch<'info> {
    #[account(mut)]
    pub rewards_authority: Signer<'info>,
    #[account(
        seeds = [PLATFORM_SEED],
        bump = platform.bump,
        has_one = rewards_authority @ VaultError::NotRewardsAuthority
    )]
    pub platform: Account<'info, Platform>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        init,
        payer = rewards_authority,
        space = RewardEpoch::space(num_leaves.min(MAX_REWARD_LEAVES)),
        seeds = [EPOCH_SEED, vault.key().as_ref(), &vault.next_epoch.to_le_bytes()],
        bump
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimReward<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [EPOCH_SEED, vault.key().as_ref(), &epoch.epoch_id.to_le_bytes()],
        bump = epoch.bump,
        has_one = vault @ VaultError::WrongMint
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    /// CHECK: the wallet named in the merkle leaf; it is part of the proof.
    #[account(mut)]
    pub holder: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExpireRewardsEpoch<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut,
        close = payer,
        seeds = [EPOCH_SEED, vault.key().as_ref(), &epoch.epoch_id.to_le_bytes()],
        bump = epoch.bump,
        has_one = vault @ VaultError::WrongMint,
        has_one = payer @ VaultError::WrongRecipient
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    /// CHECK: whoever paid the epoch account's rent; gets it back.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct PayCreator<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: must be the wallet stored in the vault.
    #[account(mut, address = vault.creator_wallet @ VaultError::WrongRecipient)]
    pub creator_wallet: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PayPlatform<'info> {
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: must be the treasury stored in the platform config.
    #[account(mut, address = platform.treasury @ VaultError::WrongRecipient)]
    pub treasury: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}
