//! Platform, vault lifecycle, binding, income and the graduation latch.
use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::associated_token;
use anchor_spl::token;
use anchor_spl::token_interface::{self, CloseAccount, TransferChecked};

use crate::constants::*;
use crate::ctx::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::pump;
use crate::state::*;
use crate::util::*;
use crate::{InitVaultArgs, InitializePlatformArgs, RulesArgs, UpdatePlatformArgs};

const ALL_QUOTE_KINDS: u8 = 0b1111;

pub fn initialize_platform(ctx: Context<InitializePlatform>, args: InitializePlatformArgs) -> Result<()> {
    require!(args.platform_fee_bps <= MAX_PLATFORM_FEE_BPS, VaultError::PlatformFeeTooHigh);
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
    // New platforms serve SOL coins only until the admin switches more on.
    p.allowed_quote_kinds = 1;
    p._reserved = [0; 63];
    emit!(PlatformInitialized {
        guardian: p.guardian,
        admin: p.admin,
        treasury: p.treasury,
        rewards_authority: p.rewards_authority,
        platform_fee_bps: p.platform_fee_bps,
        min_claim_window_secs: p.min_claim_window_secs,
        allowed_quote_kinds: p.allowed_quote_kinds,
    });
    Ok(())
}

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
    if let Some(v) = args.allowed_quote_kinds {
        require!(v & !ALL_QUOTE_KINDS == 0, VaultError::QuoteKindDisabled);
        p.allowed_quote_kinds = v | 1;
    }
    emit_platform_updated(p);
    Ok(())
}

pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
    let p = &mut ctx.accounts.platform;
    p.admin = p.pending_admin;
    p.pending_admin = Pubkey::default();
    emit_platform_updated(p);
    Ok(())
}

pub fn apply_rewards_authority(ctx: Context<ApplyRewardsAuthority>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let p = &mut ctx.accounts.platform;
    require_keys_neq!(p.pending_rewards_authority, Pubkey::default(), VaultError::NoPendingRewardsAuthority);
    require!(now >= p.rewards_authority_effective_at, VaultError::TimelockNotElapsed);
    p.rewards_authority = p.pending_rewards_authority;
    p.pending_rewards_authority = Pubkey::default();
    p.rewards_authority_effective_at = 0;
    emit_platform_updated(p);
    Ok(())
}

pub fn veto_rewards_authority(ctx: Context<GuardianOnly>) -> Result<()> {
    let p = &mut ctx.accounts.platform;
    require_keys_neq!(p.pending_rewards_authority, Pubkey::default(), VaultError::NoPendingRewardsAuthority);
    p.pending_rewards_authority = Pubkey::default();
    p.rewards_authority_effective_at = 0;
    emit_platform_updated(p);
    Ok(())
}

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

// ---------------------------------------------------------------------------
// rules
// ---------------------------------------------------------------------------

struct RuleCtx {
    quote_kind: u8,
    has_milestones: bool,
    dev_has_shares: bool,
    now: i64,
    /// Addresses a team wallet may never be.
    forbidden: [Pubkey; 3],
}

/// Checks a rule set. `prev` is the vault being updated (None at init).
fn validate_rules(
    r: &RulesArgs,
    wallets: &[AccountInfo],
    rc: &RuleCtx,
    prev: Option<&Vault>,
) -> Result<([TeamMember; 8], u8)> {
    require_keys_neq!(r.creator_wallet, Pubkey::default(), VaultError::InvalidAddress);
    for s in r.splits.iter() {
        require!(s.sum() == BPS_DENOMINATOR, VaultError::InvalidSplit);
    }
    let max_spend_ok = if rc.quote_kind == QUOTE_SOL {
        r.buyback_max_spend >= MIN_BUYBACK_MAX_SPEND_LAMPORTS
    } else {
        // The floor of seed / 3_000 is applied when the seed is known.
        r.buyback_max_spend > 0
    };
    require!(
        max_spend_ok
            && (MIN_BUYBACK_SLIPPAGE_BPS..=MAX_BUYBACK_SLIPPAGE_BPS).contains(&r.buyback_max_slippage_bps)
            && (MIN_BUYBACK_INTERVAL_SECS..=MAX_BUYBACK_INTERVAL_SECS).contains(&r.buyback_min_interval_secs),
        VaultError::InvalidBuybackParams
    );

    // F4: a reserve share needs milestones, and neither exists on a custom pair.
    let has_reserve = r.splits.iter().any(|s| s.reserve_bps > 0);
    if has_reserve {
        require!(
            rc.quote_kind == QUOTE_SOL || rc.quote_kind == QUOTE_USDC,
            VaultError::MilestonesNotAllowedForQuote
        );
        require!(rc.has_milestones, VaultError::InvalidMilestones);
    }

    // F2: loyalty settings.
    require!(
        r.loyalty_mode <= 1 && (r.loyalty_boost_bps as u64) <= BPS_DENOMINATOR,
        VaultError::InvalidLoyaltyParams
    );
    if r.loyalty_mode == 0 && r.loyalty_boost_bps == 0 && r.loyalty_lookback_secs == 0 {
        // one-snapshot rewards: no lookback to configure
    } else {
        require!(
            (MIN_LOYALTY_LOOKBACK_SECS..=MAX_LOYALTY_LOOKBACK_SECS).contains(&r.loyalty_lookback_secs),
            VaultError::InvalidLoyaltyParams
        );
    }
    if r.min_eligible_balance == 0 {
        require!(
            r.loyalty_mode == 0 && !rc.dev_has_shares,
            VaultError::InvalidMinEligibleBalance
        );
    } else {
        require!(
            (MIN_ELIGIBLE_BALANCE_FLOOR..=MIN_ELIGIBLE_BALANCE_CEIL).contains(&r.min_eligible_balance),
            VaultError::InvalidMinEligibleBalance
        );
    }

    // F4: the reserve deadline. Mandatory with a reserve share; once stored it
    // can stay or come forward with notice, never move later or be removed.
    let lo = rc.now.checked_add(MIN_RESERVE_DEADLINE_SECS).ok_or(VaultError::MathOverflow)?;
    let hi = rc.now.checked_add(MAX_RESERVE_DEADLINE_SECS).ok_or(VaultError::MathOverflow)?;
    let stored = prev.map(|v| v.reserve_deadline_ts).unwrap_or(0);
    let d = r.reserve_deadline_ts;
    if stored != 0 {
        require!(d == stored || (d < stored && d >= lo), VaultError::InvalidReserveDeadline);
    } else if has_reserve {
        require!(d >= lo && d <= hi, VaultError::InvalidReserveDeadline);
    } else {
        require!(d == 0, VaultError::InvalidReserveDeadline);
    }

    // F3: the team list.
    let n = r.team_bps.len();
    require!((1..=MAX_TEAM).contains(&n) && wallets.len() == n, VaultError::InvalidTeam);
    let mut team = [TeamMember::default(); 8];
    let mut sum: u64 = 0;
    for (idx, w) in wallets.iter().enumerate() {
        let key = w.key();
        require!(
            key != Pubkey::default() && !w.executable && !rc.forbidden.contains(&key),
            VaultError::InvalidTeam
        );
        for other in team.iter().take(idx) {
            require!(other.wallet != key, VaultError::InvalidTeam);
        }
        team[idx] = TeamMember { wallet: key, bps: r.team_bps[idx] };
        sum += r.team_bps[idx] as u64;
    }
    require!(sum == BPS_DENOMINATOR, VaultError::InvalidTeam);
    if let Some(v) = prev {
        // Money already credited to a wallet cannot be redirected: a slot
        // whose wallet changes or disappears must be owed nothing.
        for idx in 0..(v.team_len as usize).min(MAX_TEAM) {
            if idx >= n || team[idx].wallet != v.team[idx].wallet {
                require!(v.team_owed[idx] == 0, VaultError::TeamSlotOwed);
            }
        }
    }
    Ok((team, n as u8))
}

fn apply_rules(v: &mut Vault, r: &RulesArgs, team: [TeamMember; 8], team_len: u8) {
    v.creator_wallet = r.creator_wallet;
    v.splits = r.splits;
    v.team = team;
    v.team_len = team_len;
    v.buyback_max_spend = r.buyback_max_spend;
    v.buyback_min_interval_secs = r.buyback_min_interval_secs;
    v.buyback_max_slippage_bps = r.buyback_max_slippage_bps;
    v.loyalty_mode = r.loyalty_mode;
    v.loyalty_boost_bps = r.loyalty_boost_bps;
    v.loyalty_lookback_secs = r.loyalty_lookback_secs;
    v.min_eligible_balance = r.min_eligible_balance;
    v.reserve_deadline_ts = r.reserve_deadline_ts;
    v.locked = r.lock;
}

fn emit_rules(v: &Vault) {
    emit!(RulesUpdated {
        mint: v.mint,
        creator_wallet: v.creator_wallet,
        splits: v.splits,
        team: v.team[..(v.team_len as usize).min(MAX_TEAM)].to_vec(),
        buyback_max_spend: v.buyback_max_spend,
        buyback_min_interval_secs: v.buyback_min_interval_secs,
        buyback_max_slippage_bps: v.buyback_max_slippage_bps,
        loyalty_mode: v.loyalty_mode,
        loyalty_boost_bps: v.loyalty_boost_bps,
        loyalty_lookback_secs: v.loyalty_lookback_secs,
        min_eligible_balance: v.min_eligible_balance,
        reserve_deadline_ts: v.reserve_deadline_ts,
        locked: v.locked,
    });
}

pub fn init_vault<'info>(ctx: Context<'_, '_, 'info, 'info, InitVault<'info>>, args: InitVaultArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    // A vault exists before its coin. Otherwise a vault that showed locked
    // rules but never bound could be closed and made again, with other rules,
    // for a coin that is already trading.
    require_keys_neq!(
        *ctx.accounts.bonding_curve.owner,
        pump::PUMP_PROGRAM_ID,
        VaultError::CoinAlreadyCreated
    );
    let kind = args.quote_kind;
    require!(kind <= QUOTE_PUMP_COIN, VaultError::UnsupportedQuoteMint);
    let custom = kind == QUOTE_CONTROL || kind == QUOTE_PUMP_COIN;

    // ---- milestone table (V2 spec 6.2; the two floors are checked at binding)
    let ms = &args.milestones;
    require!(ms.len() <= MAX_MILESTONES, VaultError::InvalidMilestones);
    let has_milestones = !ms.is_empty();
    let dev_has_shares = ms.iter().any(|m| m.dev_release_bps > 0);
    if custom {
        require!(
            !has_milestones && args.rules.splits.iter().all(|s| s.reserve_bps == 0),
            VaultError::MilestonesNotAllowedForQuote
        );
    }
    let mut min_dev_threshold: u64 = 0;
    if has_milestones {
        let mut prev: u64 = 0;
        let mut dev_sum: u64 = 0;
        let mut reserve_sum: u64 = 0;
        for m in ms.iter() {
            require!(m.threshold > prev, VaultError::InvalidMilestones);
            prev = m.threshold;
            require!(m.dev_release_bps <= MAX_DEV_RELEASE_BPS, VaultError::InvalidMilestones);
            dev_sum += m.dev_release_bps as u64;
            reserve_sum += m.reserve_release_bps as u64;
            if m.dev_release_bps > 0 && min_dev_threshold == 0 {
                min_dev_threshold = m.threshold;
            }
        }
        require!(
            dev_sum <= BPS_DENOMINATOR && reserve_sum <= BPS_DENOMINATOR,
            VaultError::InvalidMilestones
        );
        let c = args.milestone_confirm_secs;
        let floor = if dev_has_shares { MIN_CONFIRM_SECS_DEV } else { MIN_CONFIRM_SECS };
        require!(
            c % INTERVAL_SECS == 0 && c >= floor && c <= MAX_CONFIRM_SECS,
            VaultError::InvalidMilestones
        );
        // dev shares need a dev buy to share out
        require!(!dev_has_shares || args.dev_buy_amount > 0, VaultError::InvalidMilestones);
    }
    require!(
        has_milestones == ctx.accounts.milestones.is_some(),
        VaultError::InvalidMilestones
    );

    let vault_key = ctx.accounts.vault.key();
    let rc = RuleCtx {
        quote_kind: kind,
        has_milestones,
        dev_has_shares,
        now,
        forbidden: [ctx.accounts.inbox.key(), vault_key, ctx.accounts.mint.key()],
    };
    let (team, team_len) = validate_rules(&args.rules, ctx.remaining_accounts, &rc, None)?;

    let p = &ctx.accounts.platform;
    require!(
        p.platform_fee_bps <= args.max_platform_fee_bps,
        VaultError::PlatformFeeAboveExpected
    );
    require!(
        (0..=MAX_DEV_LOCK_SECS).contains(&args.dev_cliff_secs)
            && (0..=MAX_DEV_LOCK_SECS).contains(&args.dev_vesting_secs),
        VaultError::InvalidDevLockParams
    );
    require!(
        kind == QUOTE_SOL || (p.allowed_quote_kinds >> kind) & 1 == 1,
        VaultError::QuoteKindDisabled
    );

    // ---- the quote
    let quote_mint = ctx.accounts.quote_mint.key();
    let quote_token_program = if kind == QUOTE_SOL {
        require_keys_eq!(quote_mint, WSOL_MINT, VaultError::UnsupportedQuoteMint);
        token::ID
    } else {
        require_keys_neq!(quote_mint, WSOL_MINT, VaultError::UnsupportedQuoteMint);
        require_keys_neq!(quote_mint, ctx.accounts.mint.key(), VaultError::UnsupportedQuoteMint);
        if kind == QUOTE_USDC {
            require_keys_eq!(quote_mint, USDC_MINT, VaultError::UnsupportedQuoteMint);
        }
        let tp = ctx
            .accounts
            .quote_token_program
            .as_ref()
            .ok_or(VaultError::WrongQuoteAccount)?;
        require_keys_eq!(*ctx.accounts.quote_mint.owner, tp.key(), VaultError::UnsupportedQuoteMint);
        tp.key()
    };

    // ---- lamports: the inbox rent reserve, the SOL deposit, the rent prepayment
    let rent_prepaid = if custom { CUSTOM_PAIR_RENT_PREPAY_LAMPORTS } else { 0 };
    let reserve = Rent::get()?.minimum_balance(0);
    let mut top_up = reserve.saturating_sub(ctx.accounts.inbox.lamports());
    top_up = add(top_up, rent_prepaid)?;
    if kind == QUOTE_SOL {
        top_up = add(top_up, args.dev_buy_amount)?;
    }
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

    // ---- token quote: the inbox quote account and the token deposit
    if kind != QUOTE_SOL {
        let a = &ctx.accounts;
        let tp = a.quote_token_program.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let iq = a.inbox_quote_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let atp = a.associated_token_program.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        require_keys_eq!(
            iq.key(),
            ata_address(&a.inbox.key(), &quote_mint, &quote_token_program),
            VaultError::WrongQuoteAccount
        );
        associated_token::create_idempotent(CpiContext::new(
            atp.to_account_info(),
            associated_token::Create {
                payer: a.launcher.to_account_info(),
                associated_token: iq.to_account_info(),
                authority: a.inbox.to_account_info(),
                mint: a.quote_mint.to_account_info(),
                system_program: a.system_program.to_account_info(),
                token_program: tp.to_account_info(),
            },
        ))?;
        if args.dev_buy_amount > 0 {
            let src = a.launcher_quote_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
            token_interface::transfer_checked(
                CpiContext::new(
                    tp.to_account_info(),
                    TransferChecked {
                        from: src.to_account_info(),
                        mint: a.quote_mint.to_account_info(),
                        to: iq.to_account_info(),
                        authority: a.launcher.to_account_info(),
                    },
                ),
                args.dev_buy_amount,
                mint_decimals(&a.quote_mint)?,
            )?;
        }
    }

    let inbox_key = ctx.accounts.inbox.key();
    let v = &mut ctx.accounts.vault;
    v.mint = ctx.accounts.mint.key();
    v.authority = ctx.accounts.launcher.key();
    v.bump = ctx.bumps.vault;
    v.inbox_bump = ctx.bumps.inbox;
    v.created_at = now;
    v.active = false;
    v.quote_mint = quote_mint;
    v.quote_token_program = quote_token_program;
    v.quote_kind = kind;
    v.quote_decimals = if kind == QUOTE_SOL { 9 } else { mint_decimals(&ctx.accounts.quote_mint)? };
    v.rent_prepaid_lamports = rent_prepaid;
    v.platform_fee_bps = p.platform_fee_bps;
    apply_rules(v, &args.rules, team, team_len);
    v.dev_buy_pending_amount = args.dev_buy_amount;
    v.dev_cliff_secs = args.dev_cliff_secs;
    v.dev_vesting_secs = args.dev_vesting_secs;
    v.dev_buy_done = false;
    v.dev_has_shares = dev_has_shares;
    v.has_milestones = has_milestones;
    v.ms_first_threshold = ms.first().map(|m| m.threshold).unwrap_or(0);
    v.ms_min_dev_threshold = min_dev_threshold;
    v._reserved = [0; 64];

    if let Some(m) = ctx.accounts.milestones.as_mut() {
        m.vault = vault_key;
        m.bump = ctx.bumps.milestones.ok_or(VaultError::InvalidMilestones)?;
        m.count = ms.len() as u8;
        m.next = 0;
        m.confirm_secs = args.milestone_confirm_secs;
        m.intervals = (args.milestone_confirm_secs / INTERVAL_SECS) as u16;
        for (idx, a) in ms.iter().enumerate() {
            m.items[idx] = Milestone {
                threshold: a.threshold,
                reserve_release_bps: a.reserve_release_bps,
                dev_release_bps: a.dev_release_bps,
                ..Milestone::default()
            };
        }
    }

    emit!(VaultInitialized {
        mint: v.mint,
        vault: vault_key,
        inbox: inbox_key,
        authority: v.authority,
        creator_wallet: v.creator_wallet,
        platform_fee_bps: v.platform_fee_bps,
        quote_mint: v.quote_mint,
        quote_kind: v.quote_kind,
        splits: v.splits,
        team: v.team[..(v.team_len as usize)].to_vec(),
        buyback_max_spend: v.buyback_max_spend,
        buyback_min_interval_secs: v.buyback_min_interval_secs,
        buyback_max_slippage_bps: v.buyback_max_slippage_bps,
        loyalty_mode: v.loyalty_mode,
        loyalty_boost_bps: v.loyalty_boost_bps,
        loyalty_lookback_secs: v.loyalty_lookback_secs,
        min_eligible_balance: v.min_eligible_balance,
        reserve_deadline_ts: v.reserve_deadline_ts,
        locked: v.locked,
        dev_buy_amount: v.dev_buy_pending_amount,
        dev_cliff_secs: v.dev_cliff_secs,
        dev_vesting_secs: v.dev_vesting_secs,
        dev_has_shares,
        milestone_count: ms.len() as u8,
        milestone_confirm_secs: if has_milestones { args.milestone_confirm_secs } else { 0 },
        rent_prepaid_lamports: rent_prepaid,
    });
    Ok(())
}

pub fn update_rules<'info>(ctx: Context<'_, '_, 'info, 'info, UpdateRules<'info>>, args: RulesArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let vault_key = ctx.accounts.vault.key();
    let v = &mut ctx.accounts.vault;
    require!(!v.locked, VaultError::RulesLocked);
    let inbox = Pubkey::create_program_address(&[INBOX_SEED, v.mint.as_ref(), &[v.inbox_bump]], &crate::ID)
        .map_err(|_| error!(VaultError::InvalidAddress))?;
    let rc = RuleCtx {
        quote_kind: v.quote_kind,
        has_milestones: v.has_milestones,
        dev_has_shares: v.dev_has_shares,
        now,
        forbidden: [inbox, vault_key, v.mint],
    };
    let (team, team_len) = validate_rules(&args, ctx.remaining_accounts, &rc, Some(v))?;
    apply_rules(v, &args, team, team_len);
    emit_rules(v);
    Ok(())
}

pub fn raise_buyback_slippage(ctx: Context<UpdateRules>, new_slippage_bps: u16) -> Result<()> {
    let v = &mut ctx.accounts.vault;
    require!(new_slippage_bps > v.buyback_max_slippage_bps, VaultError::SlippageNotRaised);
    require!(new_slippage_bps <= MAX_BUYBACK_SLIPPAGE_BPS, VaultError::InvalidBuybackParams);
    v.buyback_max_slippage_bps = new_slippage_bps;
    emit_rules(v);
    Ok(())
}

// ---------------------------------------------------------------------------
// binding
// ---------------------------------------------------------------------------

pub fn activate(ctx: Context<Activate>, min_seed: u64, max_seed: u64) -> Result<()> {
    require!(!ctx.accounts.vault.active, VaultError::VaultAlreadyActive);
    // A vault that promises dev-token releases binds only by actually buying.
    require!(!ctx.accounts.vault.dev_has_shares, VaultError::DevBuyRequired);
    if ctx.accounts.vault.is_custom_pair() {
        // pump.fun derives a custom pair's seed from the quote's live price,
        // which others can move. Only the authority chooses the range the
        // vault accepts.
        let signer = ctx.accounts.authority.as_ref().ok_or(VaultError::NotVaultAuthority)?;
        require_keys_eq!(signer.key(), ctx.accounts.vault.authority, VaultError::NotVaultAuthority);
    }
    let vault_key = ctx.accounts.vault.key();
    let inbox = ctx.accounts.inbox.key();
    let input = BindInput {
        curve: &ctx.accounts.bonding_curve,
        mint: &ctx.accounts.mint,
        inbox: &inbox,
        quote_mint: &ctx.accounts.quote_mint,
        quote_curve: ctx.accounts.quote_bonding_curve.as_deref(),
        seed_range: Some((min_seed, max_seed)),
        range_required: true,
    };
    ensure_active(&mut ctx.accounts.vault, vault_key, &input)
}

pub fn close_unbound_vault(ctx: Context<CloseUnboundVault>) -> Result<()> {
    let a = &ctx.accounts;
    let v = &a.vault;
    require!(!v.active, VaultError::VaultAlreadyActive);
    let inbox_key = a.inbox.key();
    let coin_exists = *a.bonding_curve.owner == pump::PUMP_PROGRAM_ID;
    if coin_exists {
        let input = BindInput {
            curve: &a.bonding_curve,
            mint: &a.mint,
            inbox: &inbox_key,
            quote_mint: &a.quote_mint,
            quote_curve: a.quote_bonding_curve.as_deref(),
            seed_range: None,
            range_required: false,
        };
        // Fails (instead of answering "not bindable") when the quote coin's
        // curve account of a pump.fun-coin pair was left out.
        require!(!bindable(v, &input)?, VaultError::VaultBindable);
    }
    require!(!v.has_milestones || a.milestones.is_some(), VaultError::InvalidMilestones);
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];

    // What the launcher put in: the deposit, the rent reserve and the rent
    // prepayment. Before pump.fun has created the coin nothing else can have
    // a claim on the inbox, so everything goes back. Once the coin exists the
    // inbox may hold creator fees pump.fun paid it (pump.fun's own collect is
    // permissionless): those were promised to the vault's rules, not to the
    // launcher, and stay where they are.
    let deposit = v.dev_buy_pending_amount;

    // Token quote: the deposit goes back; the quote account is closed when
    // nothing else is left in it.
    let mut refunded_tokens = 0u64;
    let mut left_tokens = 0u64;
    if !v.is_sol() {
        let iq = a.inbox_quote_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let dest = a.authority_quote_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let tp = a.quote_token_program.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        require_keys_eq!(tp.key(), v.quote_token_program, VaultError::WrongQuoteAccount);
        check_inbox_quote(v, &inbox_key, iq)?;
        let balance = pump::token_account_amount(iq)?;
        refunded_tokens = if coin_exists { balance.min(deposit) } else { balance };
        left_tokens = balance - refunded_tokens;
        if refunded_tokens > 0 {
            inbox_token_transfer(
                &tp.to_account_info(),
                iq,
                &a.quote_mint,
                dest,
                &a.inbox,
                seeds,
                refunded_tokens,
                mint_decimals(&a.quote_mint)?,
            )?;
        }
        if left_tokens == 0 {
            token_interface::close_account(CpiContext::new_with_signer(
                tp.to_account_info(),
                CloseAccount {
                    account: iq.to_account_info(),
                    destination: a.authority.to_account_info(),
                    authority: a.inbox.to_account_info(),
                },
                &[seeds],
            ))?;
        }
    }
    let balance = a.inbox.lamports();
    let reserve = Rent::get()?.minimum_balance(0);
    let own = add(
        add(reserve, v.rent_prepaid_lamports)?,
        if v.is_sol() { deposit } else { 0 },
    )?;
    let refund = if !coin_exists || balance <= own {
        balance
    } else {
        // Something else is on the inbox: it keeps that and its rent reserve.
        own - reserve
    };
    if refund > 0 {
        inbox_pay(&a.inbox, &a.authority, &a.system_program, seeds, refund)?;
    }
    emit!(VaultClosed {
        mint: mint_key,
        authority: a.authority.key(),
        refunded_lamports: refund,
        refunded_quote_tokens: refunded_tokens,
        left_lamports: balance - refund,
        left_quote_tokens: left_tokens,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// income
// ---------------------------------------------------------------------------

pub fn collect(ctx: Context<Collect>) -> Result<()> {
    let clock = Clock::get()?;
    let now = clock.unix_timestamp;
    let payer_at_entry = ctx.accounts.cranker.lamports();
    let vault_key = ctx.accounts.vault.key();
    let inbox_key = ctx.accounts.inbox.key();
    if !ctx.accounts.vault.active {
        // SOL and USDC vaults without dev-token milestones may bind here; the
        // others bind through activate / dev_buy (seed range, first trade).
        require!(!ctx.accounts.vault.dev_has_shares, VaultError::VaultNotActive);
        let input = BindInput {
            curve: &ctx.accounts.bonding_curve,
            mint: &ctx.accounts.mint,
            inbox: &inbox_key,
            quote_mint: &ctx.accounts.quote_mint,
            quote_curve: None,
            seed_range: None,
            range_required: true,
        };
        ensure_active(&mut ctx.accounts.vault, vault_key, &input)?;
    }
    let curve = pump::read_curve(&ctx.accounts.bonding_curve)?;
    let attached = curve.attached(&inbox_key);
    let a = &ctx.accounts;
    if !a.vault.is_sol() {
        check_inbox_quote(&a.vault, &inbox_key, &a.inbox_quote_account)?;
    }
    // The sweep needs the curve to still name the inbox. The collect below does
    // not: it empties pump.fun's creator vault OF THE INBOX, which keeps what
    // was swept into it before pump.fun gave the coin another creator. So a
    // detached coin still drains (an empty or missing vault is a no-op).
    if attached {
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
    }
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
    if curve.complete {
        msg!("bonding curve complete: PumpSwap creator fees need collect_amm");
    }
    let held_now = held(&a.vault, &a.inbox, Some(&a.inbox_quote_account))?;
    let inbox_ai = ctx.accounts.inbox.to_account_info();
    let cranker_ai = ctx.accounts.cranker.to_account_info();
    let sys_ai = ctx.accounts.system_program.to_account_info();
    let iq_ai = ctx.accounts.inbox_quote_account.to_account_info();
    let v = &mut ctx.accounts.vault;
    if !attached {
        mark_detached(v, now, curve.creator, curve.is_holder_reward);
    }
    let phase = v.phase();
    let booked = allocate(
        v,
        held_now,
        phase,
        now,
        BookFlags { pump_called: attached, via_pump_cpi: true, via_amm_cpi: false, curve_complete: curve.complete },
    )?;
    if curve.complete && !v.graduated {
        latch(v, now, clock.slot, 0, booked);
    }
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    refund_rent(v, &inbox_ai, &cranker_ai, &sys_ai, seeds, payer_at_entry)?;
    assert_solvent(v, &inbox_ai, Some(&iq_ai))
}

pub fn collect_amm(ctx: Context<CollectAmm>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let payer_at_entry = ctx.accounts.cranker.lamports();
    let a = &ctx.accounts;
    require!(a.vault.active, VaultError::VaultNotActive);
    require!(a.vault.graduated, VaultError::NotGraduated);
    require_keys_eq!(
        a.pool.key(),
        pump::canonical_pool(&a.vault.mint, &a.vault.quote_mint),
        VaultError::InvalidPool
    );
    // The sender does not get to pick this account: whether it exists decides
    // below if PumpSwap's transfer runs.
    require_keys_eq!(
        a.coin_creator_vault_ata.key(),
        pump::ata_address(
            &a.coin_creator_vault_authority.key(),
            &a.vault.quote_mint,
            &a.vault.quote_token_program
        ),
        VaultError::WrongQuoteAccount
    );
    let inbox_key = a.inbox.key();
    if !a.vault.is_sol() {
        check_inbox_quote(&a.vault, &inbox_key, &a.inbox_quote_account)?;
    }
    let pool = pump::read_pool(&a.pool)?;
    let attached = pool.coin_creator == inbox_key;
    // 1. The sweep needs the pool to still name the inbox. It creates
    //    PumpSwap's creator vault token account of the inbox when missing.
    if attached && pool.creator_fees > 0 {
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
    // 2. PumpSwap's transfer requires its source account to exist ("Must be
    //    initialized"): on a pool nobody has traded on it does not, and then
    //    it holds nothing. Checked after the sweep, on the same account, so
    //    one the sweep just created is seen. Legacy pool trades pay into this
    //    account directly, and it keeps what was swept before pump.fun gave
    //    the pool another creator, so the transfer runs whenever the account
    //    exists, attached or not.
    if pump::token_account_ready(&a.coin_creator_vault_ata.to_account_info(), &a.quote_token_program.key()) {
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
    } else {
        msg!("amm creator vault account not created yet");
    }
    // 3. pump.fun's creator vault of the inbox to the inbox (a no-op when
    //    empty). Like the transfer, it does not depend on who the pool pays now.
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
    let held_now = held(&a.vault, &a.inbox, Some(&a.inbox_quote_account))?;
    let inbox_ai = ctx.accounts.inbox.to_account_info();
    let cranker_ai = ctx.accounts.cranker.to_account_info();
    let sys_ai = ctx.accounts.system_program.to_account_info();
    let iq_ai = ctx.accounts.inbox_quote_account.to_account_info();
    let v = &mut ctx.accounts.vault;
    if !attached {
        mark_detached(v, now, pool.coin_creator, false);
    }
    allocate(
        v,
        held_now,
        1,
        now,
        BookFlags { pump_called: attached, via_pump_cpi: true, via_amm_cpi: true, curve_complete: true },
    )?;
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    refund_rent(v, &inbox_ai, &cranker_ai, &sys_ai, seeds, payer_at_entry)?;
    assert_solvent(v, &inbox_ai, Some(&iq_ai))
}

pub fn note_completion(ctx: Context<CurveWatch>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let curve = pump::read_curve(&ctx.accounts.bonding_curve)?;
    let v = &mut ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    require!(!v.graduated, VaultError::AlreadyGraduated);
    require!(
        curve.complete && v.completion_noted_at == 0,
        VaultError::CompletionNotNoted
    );
    v.completion_noted_at = now;
    emit!(CompletionNoted { mint: v.mint, at: now });
    Ok(())
}

pub fn latch_graduation(ctx: Context<Sync>) -> Result<()> {
    let clock = Clock::get()?;
    let now = clock.unix_timestamp;
    let curve = pump::read_curve(&ctx.accounts.bonding_curve)?;
    let inbox_key = ctx.accounts.inbox.key();
    let held_now = {
        let a = &ctx.accounts;
        require!(a.vault.active, VaultError::VaultNotActive);
        require!(!a.vault.graduated, VaultError::AlreadyGraduated);
        require!(curve.complete, VaultError::CompletionNotNoted);
        held(&a.vault, &a.inbox, a.inbox_quote_account.as_deref())?
    };
    let attached = curve.attached(&inbox_key);
    let v = &mut ctx.accounts.vault;
    if attached {
        // The normal route (collect) gets every chance first.
        require!(v.completion_noted_at != 0, VaultError::CompletionNotNoted);
        require!(
            now.checked_sub(v.completion_noted_at).ok_or(VaultError::MathOverflow)? >= LATCH_FALLBACK_SECS,
            VaultError::LatchTooEarly
        );
        // Creator fees parked on the curve belong to the bonding split: the
        // fallback opens only once nothing is parked. Anyone can clear it
        // (collect, or pump.fun's own sweep and collect).
        require!(curve.creator_fee_waiting == 0, VaultError::CurveFeesNotSwept);
    } else {
        mark_detached(v, now, curve.creator, curve.is_holder_reward);
    }
    let booked = allocate(
        v,
        held_now,
        0,
        now,
        BookFlags { pump_called: false, via_pump_cpi: false, via_amm_cpi: false, curve_complete: true },
    )?;
    latch(v, now, clock.slot, 1, booked);
    Ok(())
}

pub fn check_binding(ctx: Context<CheckBinding>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let curve = pump::read_curve(&ctx.accounts.bonding_curve)?;
    let pool_ai = ctx.accounts.pool.as_ref().map(|p| p.to_account_info());
    let v = &mut ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    let inbox = Pubkey::create_program_address(&[INBOX_SEED, v.mint.as_ref(), &[v.inbox_bump]], &crate::ID)
        .map_err(|_| error!(VaultError::InvalidAddress))?;
    if !curve.attached(&inbox) {
        mark_detached(v, now, curve.creator, curve.is_holder_reward);
    }
    // pump.fun can also redirect the creator fees on the PumpSwap pool alone
    // (the curve then still names the inbox). Same test as collect_amm.
    if let Some(pool_ai) = pool_ai {
        require_keys_eq!(
            pool_ai.key(),
            pump::canonical_pool(&v.mint, &v.quote_mint),
            VaultError::InvalidPool
        );
        if v.graduated && *pool_ai.owner == pump::PUMP_AMM_PROGRAM_ID {
            let pool = pump::read_pool(&pool_ai)?;
            if pool.coin_creator != inbox {
                mark_detached(v, now, pool.coin_creator, false);
            }
        }
    }
    Ok(())
}

pub fn sync(ctx: Context<Sync>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &ctx.accounts;
    require!(a.vault.active, VaultError::VaultNotActive);
    require_latched(&a.vault, &a.bonding_curve)?;
    let held_now = held(&a.vault, &a.inbox, a.inbox_quote_account.as_deref())?;
    let v = &mut ctx.accounts.vault;
    let phase = v.phase();
    allocate(
        v,
        held_now,
        phase,
        now,
        BookFlags { pump_called: false, via_pump_cpi: false, via_amm_cpi: false, curve_complete: phase == 1 },
    )?;
    Ok(())
}

pub fn unwrap_quote(ctx: Context<UnwrapQuote>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let v = &ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    require!(v.is_sol(), VaultError::QuoteNotSol);
    require_latched(v, &ctx.accounts.bonding_curve)?;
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
    let held_now = held(&ctx.accounts.vault, &ctx.accounts.inbox, None)?;
    let v = &mut ctx.accounts.vault;
    let phase = v.phase();
    allocate(
        v,
        held_now,
        phase,
        now,
        BookFlags { pump_called: false, via_pump_cpi: false, via_amm_cpi: false, curve_complete: phase == 1 },
    )?;
    Ok(())
}

pub fn sweep_inbox_lamports(ctx: Context<SweepInboxLamports>) -> Result<()> {
    let a = &ctx.accounts;
    let v = &a.vault;
    // On a SOL coin lamports are income, not strays.
    require!(!v.is_sol(), VaultError::NothingToSweep);
    let keep = add(Rent::get()?.minimum_balance(0), v.rent_prepaid_lamports)?;
    let extra = a.inbox.lamports().saturating_sub(keep);
    require!(extra > 0, VaultError::NothingToSweep);
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    inbox_pay(&a.inbox, &a.treasury, &a.system_program, seeds, extra)?;
    emit!(InboxLamportsSwept { mint: mint_key, treasury: a.treasury.key(), lamports: extra });
    Ok(())
}
