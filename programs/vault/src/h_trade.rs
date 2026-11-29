//! Buybacks (curve and pool), the locked dev buy and the creator's vesting.
use anchor_lang::prelude::*;
use anchor_spl::associated_token;
use anchor_spl::token;
use anchor_spl::token_interface::{self, Burn, TransferChecked};

use crate::constants::*;
use crate::ctx::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::pump;
use crate::util::*;

/// Buys on the bonding curve with the buyback bucket and burns the tokens.
///
/// Limits a hostile cranker cannot get around:
/// - `spend` <= bucket, <= the per-call maximum, <= the impact cap (a share of
///   the curve's virtual quote reserves derived from pump.fun's fee and from
///   the creator share in force, V2 spec 5.3) and below what would complete
///   the curve;
/// - `spend` >= MIN_BUYBACK_FILL_BPS of the smallest of those limits;
/// - at least `buyback_min_interval_secs` since the previous buyback;
/// - `min_tokens_out` >= the constant-product quote net of the trade fee,
///   minus `buyback_max_slippage_bps`.
///
/// The bucket is debited by exactly what the trade cost, never by more than
/// `spend`: rent pump.fun charges the buyer on top is paid by the cranker out
/// of a cushion it lends for the duration of the instruction (and, on a
/// custom pair, refunded from the launcher's prepayment).
pub fn buyback_and_burn<'info>(
    ctx: Context<'_, '_, 'info, 'info, BuybackAndBurn<'info>>,
    spend: u64,
    min_tokens_out: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let payer_at_entry = ctx.accounts.cranker.lamports();
    let vault_key = ctx.accounts.vault.key();
    let inbox_key = ctx.accounts.inbox.key();
    if !ctx.accounts.vault.active {
        require!(!ctx.accounts.vault.dev_has_shares, VaultError::VaultNotActive);
        let mint_ai = ctx.accounts.mint.to_account_info();
        let input = BindInput {
            curve: &ctx.accounts.bonding_curve,
            mint: &mint_ai,
            inbox: &inbox_key,
            quote_mint: &ctx.accounts.quote_mint,
            quote_curve: None,
            seed_range: None,
            range_required: true,
        };
        ensure_active(&mut ctx.accounts.vault, vault_key, now, &input)?;
    }
    let a = &ctx.accounts;
    let v = &a.vault;
    let is_sol = v.is_sol();
    if !is_sol {
        check_inbox_quote(v, &inbox_key, &a.inbox_quote_account)?;
    }
    check_buyback_limits(v, now, spend)?;

    let curve = checked_curve(&a.bonding_curve)?;
    let market_cap = (curve.virtual_quote_reserves as u128)
        .checked_mul(pump::CURVE_MARKET_CAP_SUPPLY as u128)
        .ok_or(VaultError::MathOverflow)?
        / (curve.virtual_token_reserves as u128);
    let fees = pump::get_fees(&a.pump_fee_program, &a.pump_fee_config, &a.pump_program, market_cap, &v.quote_mint)?;
    let (fee_for_floor, cap_centi) = fee_awareness(
        &fees,
        curve.creator_fee_bps,
        cap_creator_share(v),
        MAX_BUYBACK_IMPACT_BPS,
    );
    let impact_cap = impact_cap_amount(curve.virtual_quote_reserves, cap_centi)?;
    require!(spend <= impact_cap, VaultError::SpendAboveImpactCap);
    let to_complete = curve_remaining_cost(&curve)?;
    require!(spend < to_complete, VaultError::SpendWouldCompleteCurve);
    let allowed = v
        .buyback_amount
        .min(max_buyback_spend(v))
        .min(impact_cap)
        .min(to_complete - 1);
    check_min_fill(v, spend, allowed)?;
    let floor = min_out_floor(
        curve.virtual_token_reserves,
        curve.virtual_quote_reserves,
        spend,
        fee_for_floor,
        v.buyback_max_slippage_bps,
    )?;
    require!(min_tokens_out > 0 && min_tokens_out >= floor, VaultError::SlippageTooLoose);

    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    let inbox_ai = a.inbox.to_account_info();
    let cranker_ai = a.cranker.to_account_info();
    let sys_ai = a.system_program.to_account_info();
    let iq_ai = a.inbox_quote_account.to_account_info();

    ensure_fee_recipient_account(
        v,
        ctx.remaining_accounts,
        &cranker_ai,
        &a.quote_mint,
        &a.buyback_fee_recipient,
        &a.quote_token_program.to_account_info(),
        &a.associated_token_program.to_account_info(),
        &sys_ai,
    )?;

    let lamports_before = inbox_ai.lamports();
    let quote_before = if is_sol { 0 } else { pump::token_account_amount(&iq_ai)? };
    lend_cushion(&cranker_ai, &inbox_ai, &sys_ai)?;
    let tokens_before = a.inbox_token_account.amount;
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
            user: &inbox_ai,
            associated_base_user: &a.inbox_token_account.to_account_info(),
            associated_quote_user: &iq_ai,
            user_volume_accumulator: &a.user_volume_accumulator.to_account_info(),
            fee_config: &a.pump_fee_config.to_account_info(),
            buyback_fee_recipient: &a.buyback_fee_recipient.to_account_info(),
            system_program: &sys_ai,
            event_authority: &a.pump_event_authority.to_account_info(),
            program: &a.pump_program.to_account_info(),
        },
        spend,
        min_tokens_out,
        &[seeds],
    )?;
    ctx.accounts.inbox_token_account.reload()?;
    let tokens_after = ctx.accounts.inbox_token_account.amount;
    let bought = sub(tokens_after, tokens_before)?;
    require!(bought >= min_tokens_out, VaultError::SlippageExceeded);
    // The vault never completes the curve (see the limits above).
    require!(
        !pump::read_curve(&ctx.accounts.bonding_curve)?.complete,
        VaultError::SpendWouldCompleteCurve
    );

    // Burn the whole balance: the bought tokens plus anything donated to this
    // account. Dev-lock tokens live in a different account.
    token_interface::burn(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Burn {
                mint: ctx.accounts.mint.to_account_info(),
                from: ctx.accounts.inbox_token_account.to_account_info(),
                authority: inbox_ai.clone(),
            },
            &[seeds],
        ),
        tokens_after,
    )?;

    let (spent, rent) = if is_sol {
        settle_sol(&inbox_ai, &cranker_ai, &sys_ai, seeds, lamports_before, spend)?
    } else {
        settle_token(&inbox_ai, &iq_ai, &cranker_ai, &sys_ai, seeds, lamports_before, quote_before, spend)?
    };
    let v = &mut ctx.accounts.vault;
    v.buyback_amount = v.buyback_amount.checked_sub(spent).ok_or(VaultError::BucketExceeded)?;
    v.total_buyback_spent = add(v.total_buyback_spent, spent)?;
    v.total_tokens_burned = add(v.total_tokens_burned, tokens_after)?;
    v.last_buyback_ts = now;
    refund_rent(v, &inbox_ai, &cranker_ai, &sys_ai, seeds, payer_at_entry)?;
    assert_solvent(v, &inbox_ai, Some(&iq_ai))?;
    emit!(BuybackBurned {
        mint: v.mint,
        quote_spent: spent,
        tokens_bought: bought,
        tokens_burned: tokens_after,
        min_tokens_out,
        buyback_left: v.buyback_amount,
        rent_paid_by_cranker: rent,
        on_amm: false,
        impact_cap_centi_bps: cap_centi,
    });
    Ok(())
}

/// The buyback for a graduated coin: same crank, same limits, on the coin's
/// canonical PumpSwap pool. A SOL coin wraps the spend into a temporary
/// wrapped-SOL account; a token quote is spent straight from the inbox quote
/// account. The impact cap is taken on the pool's effective quote reserves.
pub fn buyback_and_burn_amm<'info>(
    ctx: Context<'_, '_, 'info, 'info, BuybackAndBurnAmm<'info>>,
    spend: u64,
    min_tokens_out: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let payer_at_entry = ctx.accounts.cranker.lamports();
    let a = &ctx.accounts;
    let v = &a.vault;
    require!(v.active, VaultError::VaultNotActive);
    require!(v.graduated, VaultError::NotGraduated);
    let is_sol = v.is_sol();
    check_buyback_limits(v, now, spend)?;

    let ps = read_pool_state(v, &a.pool, &a.pool_base_token_account, &a.pool_quote_token_account)?;
    // pump.fun picks the pool's fee tier from the market cap on the live supply.
    let market_cap = (ps.quote_reserves as u128)
        .checked_mul(a.mint.supply as u128)
        .ok_or(VaultError::MathOverflow)?
        / (ps.base_reserves as u128);
    let fees = pump::get_fees(&a.pump_fee_program, &a.amm_fee_config, &a.amm_program, market_cap, &v.quote_mint)?;
    let (fee_for_floor, cap_centi) = fee_awareness(
        &fees,
        ps.pool.creator_fee_bps,
        cap_creator_share(v),
        MAX_AMM_BUYBACK_IMPACT_BPS,
    );
    let impact_cap = impact_cap_amount(ps.quote_reserves, cap_centi)?;
    require!(spend <= impact_cap, VaultError::SpendAboveImpactCap);
    let allowed = v.buyback_amount.min(max_buyback_spend(v)).min(impact_cap);
    check_min_fill(v, spend, allowed)?;
    let floor = min_out_floor(ps.base_reserves, ps.quote_reserves, spend, fee_for_floor, v.buyback_max_slippage_bps)?;
    require!(min_tokens_out > 0 && min_tokens_out >= floor, VaultError::SlippageTooLoose);

    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    let inbox_ai = a.inbox.to_account_info();
    let cranker_ai = a.cranker.to_account_info();
    let sys_ai = a.system_program.to_account_info();
    let iq_ai = a.inbox_quote_account.to_account_info();
    let qtp_ai = a.quote_token_program.to_account_info();

    ensure_fee_recipient_account(
        v,
        ctx.remaining_accounts,
        &cranker_ai,
        &a.quote_mint,
        &a.buyback_fee_recipient,
        &qtp_ai,
        &a.associated_token_program.to_account_info(),
        &sys_ai,
    )?;

    // SOL: everything the inbox owns in SOL terms before the buy (its own
    // lamports plus whatever already sits in its wrapped-SOL account).
    let lamports_before = if is_sol {
        add(inbox_ai.lamports(), iq_ai.lamports())?
    } else {
        inbox_ai.lamports()
    };
    let quote_before = if is_sol { 0 } else { pump::token_account_amount(&iq_ai)? };
    lend_cushion(&cranker_ai, &inbox_ai, &sys_ai)?;
    let tokens_before = a.inbox_token_account.amount;

    if is_sol {
        // The inbox pays the wrapped-SOL account's rent itself and gets it
        // back when the account is closed below.
        associated_token::create_idempotent(CpiContext::new_with_signer(
            a.associated_token_program.to_account_info(),
            associated_token::Create {
                payer: inbox_ai.clone(),
                associated_token: iq_ai.clone(),
                authority: inbox_ai.clone(),
                mint: a.quote_mint.to_account_info(),
                system_program: sys_ai.clone(),
                token_program: qtp_ai.clone(),
            },
            &[seeds],
        ))?;
        inbox_pay(&inbox_ai, &iq_ai, &sys_ai, seeds, spend)?;
        token::sync_native(CpiContext::new(qtp_ai.clone(), token::SyncNative { account: iq_ai.clone() }))?;
    }
    pump::amm_buy_exact_quote_in_v2(
        pump::AmmBuyExactQuoteInV2 {
            pool: &a.pool.to_account_info(),
            user: &inbox_ai,
            global_config: &a.amm_global_config.to_account_info(),
            base_mint: &a.mint.to_account_info(),
            quote_mint: &a.quote_mint.to_account_info(),
            user_base_token_account: &a.inbox_token_account.to_account_info(),
            user_quote_token_account: &iq_ai,
            pool_base_token_account: &a.pool_base_token_account.to_account_info(),
            pool_quote_token_account: &a.pool_quote_token_account.to_account_info(),
            base_token_program: &a.token_program.to_account_info(),
            quote_token_program: &qtp_ai,
            system_program: &sys_ai,
            user_volume_accumulator: &a.user_volume_accumulator.to_account_info(),
            fee_config: &a.amm_fee_config.to_account_info(),
            buyback_fee_recipient: &a.buyback_fee_recipient.to_account_info(),
            event_authority: &a.amm_event_authority.to_account_info(),
            program: &a.amm_program.to_account_info(),
        },
        spend,
        min_tokens_out,
        &[seeds],
    )?;
    ctx.accounts.inbox_token_account.reload()?;
    let tokens_after = ctx.accounts.inbox_token_account.amount;
    let bought = sub(tokens_after, tokens_before)?;
    require!(bought >= min_tokens_out, VaultError::SlippageExceeded);

    if is_sol {
        // Unwrap: rent and any wrapped SOL left over return to the inbox.
        token::close_account(CpiContext::new_with_signer(
            qtp_ai.clone(),
            token::CloseAccount {
                account: iq_ai.clone(),
                destination: inbox_ai.clone(),
                authority: inbox_ai.clone(),
            },
            &[seeds],
        ))?;
    }
    token_interface::burn(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Burn {
                mint: ctx.accounts.mint.to_account_info(),
                from: ctx.accounts.inbox_token_account.to_account_info(),
                authority: inbox_ai.clone(),
            },
            &[seeds],
        ),
        tokens_after,
    )?;

    let (spent, rent) = if is_sol {
        settle_sol(&inbox_ai, &cranker_ai, &sys_ai, seeds, lamports_before, spend)?
    } else {
        settle_token(&inbox_ai, &iq_ai, &cranker_ai, &sys_ai, seeds, lamports_before, quote_before, spend)?
    };
    let v = &mut ctx.accounts.vault;
    v.buyback_amount = v.buyback_amount.checked_sub(spent).ok_or(VaultError::BucketExceeded)?;
    v.total_buyback_spent = add(v.total_buyback_spent, spent)?;
    v.total_tokens_burned = add(v.total_tokens_burned, tokens_after)?;
    v.last_buyback_ts = now;
    refund_rent(v, &inbox_ai, &cranker_ai, &sys_ai, seeds, payer_at_entry)?;
    assert_solvent(v, &inbox_ai, if is_sol { None } else { Some(&iq_ai) })?;
    emit!(BuybackBurned {
        mint: v.mint,
        quote_spent: spent,
        tokens_bought: bought,
        tokens_burned: tokens_after,
        min_tokens_out,
        buyback_left: v.buyback_amount,
        rent_paid_by_cranker: rent,
        on_amm: true,
        impact_cap_centi_bps: cap_centi,
    });
    Ok(())
}

/// Vault authority only, once. Spends the deposit taken at init_vault on the
/// curve with the inbox PDA as buyer and moves the tokens into the dev-lock
/// account. The lock clock starts now. Put it in the launch transaction right
/// after pump.fun's create_v2.
pub fn dev_buy<'info>(
    ctx: Context<'_, '_, 'info, 'info, DevBuy<'info>>,
    min_tokens_out: u64,
    max_tokens_out: u64,
    min_seed: u64,
    max_seed: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let vault_key = ctx.accounts.vault.key();
    let inbox_key = ctx.accounts.inbox.key();
    require!(!ctx.accounts.vault.dev_buy_done, VaultError::DevBuyAlreadyDone);
    let was_active = ctx.accounts.vault.active;
    {
        let mint_ai = ctx.accounts.mint.to_account_info();
        let input = BindInput {
            curve: &ctx.accounts.bonding_curve,
            mint: &mint_ai,
            inbox: &inbox_key,
            quote_mint: &ctx.accounts.quote_mint,
            quote_curve: ctx.accounts.quote_bonding_curve.as_deref(),
            seed_range: Some((min_seed, max_seed)),
            range_required: true,
        };
        ensure_active(&mut ctx.accounts.vault, vault_key, now, &input)?;
    }
    let a = &ctx.accounts;
    let v = &a.vault;
    if was_active {
        // Bound earlier (activate): the authority's range is still checked,
        // against the seed the vault was bound with.
        require!(min_seed <= v.seed && v.seed <= max_seed, VaultError::SeedOutOfRange);
    }
    let is_sol = v.is_sol();
    let deposit = v.dev_buy_pending_amount;
    require!(deposit > 0, VaultError::NoDevBuyPending);
    require!(min_tokens_out > 0, VaultError::SlippageTooLoose);
    let curve = checked_curve(&a.bonding_curve)?;
    if v.dev_has_shares {
        // The tokens promised to holders are bought at the launch price or
        // not at all: nobody may have traded before.
        require!(curve.real_quote_reserves == 0, VaultError::DevBuyNotFirst);
        require!(a.milestones.is_some(), VaultError::InvalidMilestones);
    }
    if !is_sol {
        check_inbox_quote(v, &inbox_key, &a.inbox_quote_account)?;
    }

    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    let inbox_ai = a.inbox.to_account_info();
    let authority_ai = a.authority.to_account_info();
    let sys_ai = a.system_program.to_account_info();
    let iq_ai = a.inbox_quote_account.to_account_info();

    ensure_fee_recipient_account(
        v,
        ctx.remaining_accounts,
        &authority_ai,
        &a.quote_mint,
        &a.buyback_fee_recipient,
        &a.quote_token_program.to_account_info(),
        &a.associated_token_program.to_account_info(),
        &sys_ai,
    )?;

    // pump.fun charges the buyer rent on top of the spend the first time an
    // address trades (its user_volume_accumulator). The authority lends the
    // inbox a cushion for that; the settlement returns whatever was not
    // needed, so fee buckets are never touched.
    let lamports_before = inbox_ai.lamports();
    let quote_before = if is_sol { 0 } else { pump::token_account_amount(&iq_ai)? };
    lend_cushion(&authority_ai, &inbox_ai, &sys_ai)?;
    let tokens_before = a.inbox_token_account.amount;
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
            user: &inbox_ai,
            associated_base_user: &a.inbox_token_account.to_account_info(),
            associated_quote_user: &iq_ai,
            user_volume_accumulator: &a.user_volume_accumulator.to_account_info(),
            fee_config: &a.pump_fee_config.to_account_info(),
            buyback_fee_recipient: &a.buyback_fee_recipient.to_account_info(),
            system_program: &sys_ai,
            event_authority: &a.pump_event_authority.to_account_info(),
            program: &a.pump_program.to_account_info(),
        },
        deposit,
        min_tokens_out,
        &[seeds],
    )?;
    ctx.accounts.inbox_token_account.reload()?;
    let bought = sub(ctx.accounts.inbox_token_account.amount, tokens_before)?;
    require!(bought >= min_tokens_out, VaultError::SlippageExceeded);
    require!(max_tokens_out == 0 || bought <= max_tokens_out, VaultError::DevBuyAboveMax);
    // pump.fun's v3 buy no longer fails when it is larger than what the curve
    // has left: it completes the curve. A dev buy may not do that (the same
    // rule buyback_and_burn applies after its own buy).
    require!(
        !pump::read_curve(&ctx.accounts.bonding_curve)?.complete,
        VaultError::DevBuyCompletesCurve
    );

    let spent;
    if is_sol {
        // Settle: the inbox must end exactly `deposit` below where it started.
        let target = sub(lamports_before, deposit)?;
        let now_lamports = inbox_ai.lamports();
        spent = lamports_before
            .checked_add(RENT_CUSHION_LAMPORTS)
            .and_then(|x| x.checked_sub(now_lamports))
            .ok_or(VaultError::MathOverflow)?;
        if now_lamports > target {
            inbox_pay(&inbox_ai, &authority_ai, &sys_ai, seeds, now_lamports - target)?;
        } else if target > now_lamports {
            anchor_lang::system_program::transfer(
                CpiContext::new(
                    sys_ai.clone(),
                    anchor_lang::system_program::Transfer { from: authority_ai.clone(), to: inbox_ai.clone() },
                ),
                target - now_lamports,
            )?;
        }
    } else {
        // Token quote: lamports end where they started (rent out of the
        // cushion). Quote left unspent by pump.fun stays in the vault and is
        // booked as income by the next collect or sync.
        let (s, _rent) = settle_token(&inbox_ai, &iq_ai, &authority_ai, &sys_ai, seeds, lamports_before, quote_before, deposit)?;
        spent = s;
    }

    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.inbox_token_account.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.dev_lock_token_account.to_account_info(),
                authority: inbox_ai.clone(),
            },
            &[seeds],
        ),
        bought,
        ctx.accounts.mint.decimals,
    )?;

    // F5: the holders' allocation is carved out now and never vests to the creator.
    let mut holder_alloc: u64 = 0;
    if let Some(ms) = ctx.accounts.milestones.as_ref() {
        for item in ms.items.iter().take(ms.count as usize) {
            holder_alloc = add(holder_alloc, mul_div(bought, item.dev_release_bps as u64, BPS_DENOMINATOR)?)?;
        }
    }
    let v = &mut ctx.accounts.vault;
    v.dev_buy_pending_amount = 0;
    v.dev_buy_done = true;
    v.dev_lock_start_ts = now;
    v.dev_locked_tokens = bought;
    v.dev_released_tokens = 0;
    v.dev_holder_alloc_tokens = holder_alloc;
    assert_solvent(v, &inbox_ai, Some(&iq_ai))?;
    emit!(DevBuyExecuted {
        mint: v.mint,
        quote_spent: spent,
        tokens_locked: bought,
        holder_alloc_tokens: holder_alloc,
        creator_portion_tokens: bought - holder_alloc,
        lock_start_ts: now,
        cliff_secs: v.dev_cliff_secs,
        vesting_secs: v.dev_vesting_secs,
        vest_start: v.dev_vest_start,
    });
    Ok(())
}

pub fn cancel_dev_buy(ctx: Context<CancelDevBuy>) -> Result<()> {
    let a = &ctx.accounts;
    let v = &a.vault;
    require!(!v.dev_buy_done, VaultError::DevBuyAlreadyDone);
    // A vault that shows a dev-token table either buys or is closed unbound.
    require!(!v.dev_has_shares, VaultError::DevBuyRequired);
    let deposit = v.dev_buy_pending_amount;
    require!(deposit > 0, VaultError::NoDevBuyPending);
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    let inbox_ai = a.inbox.to_account_info();
    if v.is_sol() {
        inbox_pay(&inbox_ai, &a.authority, &a.system_program, seeds, deposit)?;
    } else {
        let iq = a.inbox_quote_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let dest = a.authority_quote_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let qm = a.quote_mint.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let tp = a.quote_token_program.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        require_keys_eq!(qm.key(), v.quote_mint, VaultError::QuoteMintMismatch);
        require_keys_eq!(tp.key(), v.quote_token_program, VaultError::WrongQuoteAccount);
        check_inbox_quote(v, inbox_ai.key, iq)?;
        inbox_token_transfer(&tp.to_account_info(), iq, qm, dest, &inbox_ai, seeds, deposit, mint_decimals(qm)?)?;
    }
    let iq_opt = ctx.accounts.inbox_quote_account.as_deref().cloned();
    let v = &mut ctx.accounts.vault;
    v.dev_buy_pending_amount = 0;
    v.dev_buy_done = true;
    assert_solvent(v, &inbox_ai, iq_opt.as_ref())?;
    emit!(DevBuyCancelled { mint: v.mint, refunded: deposit });
    Ok(())
}

/// Permissionless. Sends the vested, not yet released part of the creator
/// portion to a token account owned by the stored creator wallet.
pub fn release_dev_tokens(ctx: Context<ReleaseDevTokens>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let v = &ctx.accounts.vault;
    let vested = v.dev_vested(now)?;
    let amount = sub(vested, v.dev_released_tokens)?;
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
    ctx.accounts.dev_lock_token_account.reload()?;
    let v = &mut ctx.accounts.vault;
    v.dev_released_tokens = add(v.dev_released_tokens, amount)?;
    require!(
        ctx.accounts.dev_lock_token_account.amount >= v.dev_lock_owed()?,
        VaultError::DevLockUnderfunded
    );
    emit!(DevTokensReleased {
        mint: v.mint,
        creator_wallet: v.creator_wallet,
        amount,
        total_released: v.dev_released_tokens,
        total_locked: v.dev_locked_tokens,
    });
    Ok(())
}
