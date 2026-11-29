//! Merkle epochs (fee rewards in the quote, dev-token releases in the coin)
//! and the team / platform payouts.
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Burn, TransferChecked};

use crate::constants::*;
use crate::ctx::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::state::*;
use crate::util::*;

/// Rewards authority only. TRUST: the program cannot verify the tree against
/// token balances; it only guarantees the epoch can never pay out more than
/// `total_amount`, never pays a leaf twice and returns what is unclaimed.
pub fn post_rewards_epoch(
    ctx: Context<PostRewardsEpoch>,
    merkle_root: [u8; 32],
    total_amount: u64,
    num_leaves: u32,
    claim_window_secs: i64,
    commitment: [u8; 32],
    min_leaf_amount: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(
        total_amount > 0 && num_leaves > 0 && num_leaves <= MAX_REWARD_LEAVES,
        VaultError::InvalidEpochParams
    );
    check_claim_window(&ctx.accounts.platform, claim_window_secs)?;
    let vault_key = ctx.accounts.vault.key();
    let v = &mut ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    // F2: a loyalty-weighted epoch is built from revealed samples.
    require!(
        v.loyalty_mode == 0 || v.sample_periods_revealed >= 1,
        VaultError::SamplesNotRevealed
    );
    // One epoch per challenge delay, so the guardian sees each one alone.
    require!(
        now.checked_sub(v.last_epoch_posted_at).ok_or(VaultError::MathOverflow)? >= REWARDS_CLAIM_DELAY_SECS,
        VaultError::EpochTooSoon
    );
    require!(total_amount <= v.rewards_amount, VaultError::EpochAboveBucket);
    require!(
        total_amount <= mul_div(v.rewards_amount, MAX_EPOCH_BUCKET_BPS, BPS_DENOMINATOR)?,
        VaultError::EpochAboveCap
    );
    // SOL: a leaf must be able to open an empty account. Token quote: the
    // poster's floor, at least total / 64_000 and at least 1.
    let min_leaf = if v.is_sol() {
        Rent::get()?.minimum_balance(0)
    } else {
        require!(
            min_leaf_amount >= (total_amount / MAX_REWARD_LEAVES as u64).max(1),
            VaultError::InvalidEpochParams
        );
        min_leaf_amount
    };
    v.last_epoch_posted_at = now;
    let bucket_before = v.rewards_amount;
    v.rewards_amount = v.rewards_amount.checked_sub(total_amount).ok_or(VaultError::EpochAboveBucket)?;
    v.rewards_reserved_amount = add(v.rewards_reserved_amount, total_amount)?;
    // F1: a real round restarts the stall clock; a dust round leaves it alone,
    // so posting crumbs cannot hold the fallback off for ever.
    if stall_reset_by_round(bucket_before, total_amount) {
        v.rewards_due_since = 0;
        touch_rewards_due(v, now);
    }
    let epoch_id = v.next_epoch;
    v.next_epoch = add(v.next_epoch, 1)?;

    let epoch_key = ctx.accounts.epoch.key();
    let e = &mut ctx.accounts.epoch;
    fill_epoch(
        e,
        vault_key,
        epoch_id,
        merkle_root,
        total_amount,
        num_leaves,
        now,
        claim_window_secs,
        min_leaf,
        ctx.accounts.rewards_authority.key(),
        ctx.bumps.epoch,
        ASSET_QUOTE,
        commitment,
        v.loyalty_mode,
        0,
    )?;
    emit!(RewardsEpochPosted {
        mint: v.mint,
        epoch: epoch_key,
        epoch_id,
        merkle_root,
        total_amount,
        num_leaves,
        claim_start: e.claim_start,
        expires_at: e.expires_at,
        min_leaf_amount: e.min_leaf_amount,
        commitment,
        weighting: e.weighting,
        asset: ASSET_QUOTE,
    });
    Ok(())
}

/// Permissionless: anyone may submit a holder's proof, the lamports always go
/// to the holder named in the leaf. SOL coins.
pub fn claim_reward(ctx: Context<ClaimReward>, index: u32, amount: u64, proof: Vec<[u8; 32]>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(ctx.accounts.vault.is_sol(), VaultError::QuoteNotSol);
    let epoch_key = ctx.accounts.epoch.key();
    let holder = ctx.accounts.holder.key();
    let e = &mut ctx.accounts.epoch;
    consume_leaf(e, &epoch_key, ASSET_QUOTE, now, index, &holder, amount, &proof)?;
    let epoch_id = e.epoch_id;

    let v = &mut ctx.accounts.vault;
    v.rewards_reserved_amount = sub(v.rewards_reserved_amount, amount)?;
    v.total_rewards_claimed = add(v.total_rewards_claimed, amount)?;
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    inbox_pay(&ctx.accounts.inbox, &ctx.accounts.holder, &ctx.accounts.system_program, seeds, amount)?;
    assert_solvent(&ctx.accounts.vault, &ctx.accounts.inbox, None)?;
    emit!(RewardClaimed { mint: mint_key, epoch_id, index, holder, amount });
    Ok(())
}

/// Permissionless, token quotes. The holder's associated token account is
/// created at the payer's cost only when `create_if_missing`; otherwise a
/// missing account fails the claim and the leaf stays claimable.
pub fn claim_reward_token(
    ctx: Context<ClaimRewardToken>,
    index: u32,
    amount: u64,
    proof: Vec<[u8; 32]>,
    create_if_missing: bool,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(!ctx.accounts.vault.is_sol(), VaultError::WrongQuoteAccount);
    let epoch_key = ctx.accounts.epoch.key();
    let holder = ctx.accounts.holder.key();
    let e = &mut ctx.accounts.epoch;
    consume_leaf(e, &epoch_key, ASSET_QUOTE, now, index, &holder, amount, &proof)?;
    let epoch_id = e.epoch_id;

    let v = &mut ctx.accounts.vault;
    v.rewards_reserved_amount = sub(v.rewards_reserved_amount, amount)?;
    v.total_rewards_claimed = add(v.total_rewards_claimed, amount)?;
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    let a = &ctx.accounts;
    check_inbox_quote(&a.vault, a.inbox.key, &a.inbox_quote_account)?;
    let tp = a.quote_token_program.to_account_info();
    ensure_recipient_ata(
        &a.payer,
        &a.holder,
        &a.quote_mint,
        &a.holder_token_account,
        &tp,
        &a.associated_token_program,
        &a.system_program,
        create_if_missing,
    )?;
    inbox_token_transfer(
        &tp,
        &a.inbox_quote_account,
        &a.quote_mint,
        &a.holder_token_account,
        &a.inbox,
        seeds,
        amount,
        mint_decimals(&a.quote_mint)?,
    )?;
    assert_solvent(&a.vault, &a.inbox, Some(&a.inbox_quote_account))?;
    emit!(RewardClaimed { mint: mint_key, epoch_id, index, holder, amount });
    Ok(())
}

/// Permissionless, after the epoch's expiry: unclaimed amounts go back to the
/// holder bucket and the epoch account's rent returns to its payer.
pub fn expire_rewards_epoch(ctx: Context<ExpireRewardsEpoch>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let e = &ctx.accounts.epoch;
    require!(e.asset == ASSET_QUOTE, VaultError::WrongEpochAsset);
    require!(now >= e.expires_at, VaultError::EpochNotExpired);
    let unclaimed = sub(e.total_amount, e.claimed_amount)?;
    let v = &mut ctx.accounts.vault;
    v.rewards_reserved_amount = sub(v.rewards_reserved_amount, unclaimed)?;
    v.rewards_amount = add(v.rewards_amount, unclaimed)?;
    // F1: money coming back may make the bucket due, but never moves a date
    // that is already running forward.
    touch_rewards_due(v, now);
    emit!(RewardsEpochExpired {
        mint: v.mint,
        epoch_id: e.epoch_id,
        claimed_amount: e.claimed_amount,
        returned_amount: unclaimed,
    });
    Ok(())
}

/// Guardian only: cancels a rewards epoch. Everything not yet claimed goes
/// back to the holder bucket and the epoch account is closed.
pub fn cancel_rewards_epoch(ctx: Context<CancelRewardsEpoch>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let e = &ctx.accounts.epoch;
    require!(e.asset == ASSET_QUOTE, VaultError::WrongEpochAsset);
    // After expiry only expire_rewards_epoch applies.
    require!(now < e.expires_at, VaultError::EpochExpired);
    let unclaimed = sub(e.total_amount, e.claimed_amount)?;
    let v = &mut ctx.accounts.vault;
    v.rewards_reserved_amount = sub(v.rewards_reserved_amount, unclaimed)?;
    v.rewards_amount = add(v.rewards_amount, unclaimed)?;
    // F1: a cancel never resets the clock (the guardian cancelling a bad round
    // must not buy the operator another whole period).
    touch_rewards_due(v, now);
    emit!(RewardsEpochCancelled {
        mint: v.mint,
        epoch_id: e.epoch_id,
        claimed_amount: e.claimed_amount,
        returned_amount: unclaimed,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// dev-token epochs (F5)
// ---------------------------------------------------------------------------

/// Rewards authority only. Hands ONE fired milestone's dev tokens to a merkle
/// tree of holders. Same delay, veto and one-per-delay rate limit as fee
/// rewards. An epoch names its milestone and can take at most what that
/// milestone released and no epoch holds yet: at most a quarter of the dev
/// lock per epoch, however many milestones have fired.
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
    let now = Clock::get()?.unix_timestamp;
    require!(
        total_tokens > 0 && num_leaves > 0 && num_leaves <= MAX_DEV_LEAVES,
        VaultError::InvalidEpochParams
    );
    check_claim_window(&ctx.accounts.platform, claim_window_secs)?;
    // The epoch pays a milestone that has fired, out of that milestone's own
    // tranche.
    let ms = &mut ctx.accounts.milestones;
    let k = milestone_index as usize;
    require!(milestone_index < ms.next && k < MAX_MILESTONES, VaultError::InvalidEpochParams);
    require!(
        ms.items[k].dev_release_bps > 0 && total_tokens <= ms.dev_pending[k],
        VaultError::DevEpochAboveTranche
    );
    ms.dev_pending[k] = sub(ms.dev_pending[k], total_tokens)?;
    let vault_key = ctx.accounts.vault.key();
    let v = &mut ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    require!(total_tokens <= v.dev_dist_pending_tokens, VaultError::DevEpochAbovePending);
    require!(
        min_leaf_amount >= (total_tokens / DEV_MIN_LEAF_DIVISOR).max(1),
        VaultError::DevLeafBelowMinimum
    );
    require!(
        now.checked_sub(v.last_dev_epoch_posted_at).ok_or(VaultError::MathOverflow)? >= REWARDS_CLAIM_DELAY_SECS,
        VaultError::EpochTooSoon
    );
    v.last_dev_epoch_posted_at = now;
    // F1: a dev round moves no quote, so this never starts or moves the
    // rewards clock; it is here so every handler that touches a bucket does
    // the same thing (plan 4.5).
    touch_rewards_due(v, now);
    v.dev_dist_pending_tokens = sub(v.dev_dist_pending_tokens, total_tokens)?;
    v.dev_dist_reserved_tokens = add(v.dev_dist_reserved_tokens, total_tokens)?;
    let epoch_id = v.next_dev_epoch;
    v.next_dev_epoch = add(v.next_dev_epoch, 1)?;

    let epoch_key = ctx.accounts.epoch.key();
    let e = &mut ctx.accounts.epoch;
    fill_epoch(
        e,
        vault_key,
        epoch_id,
        merkle_root,
        total_tokens,
        num_leaves,
        now,
        claim_window_secs,
        min_leaf_amount,
        ctx.accounts.rewards_authority.key(),
        ctx.bumps.epoch,
        ASSET_COIN,
        commitment,
        v.loyalty_mode,
        milestone_index,
    )?;
    emit!(DevEpochPosted {
        mint: v.mint,
        epoch: epoch_key,
        epoch_id,
        merkle_root,
        total_tokens,
        num_leaves,
        claim_start: e.claim_start,
        expires_at: e.expires_at,
        min_leaf_amount,
        commitment,
        weighting: e.weighting,
        milestone_index,
    });
    Ok(())
}

/// Permissionless: the tokens go to the holder named in the leaf.
pub fn claim_dev_tokens(
    ctx: Context<ClaimDevTokens>,
    index: u32,
    amount: u64,
    proof: Vec<[u8; 32]>,
    create_if_missing: bool,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let epoch_key = ctx.accounts.epoch.key();
    let holder = ctx.accounts.holder.key();
    let e = &mut ctx.accounts.epoch;
    consume_leaf(e, &epoch_key, ASSET_COIN, now, index, &holder, amount, &proof)?;
    let epoch_id = e.epoch_id;

    let v = &mut ctx.accounts.vault;
    v.dev_dist_reserved_tokens = sub(v.dev_dist_reserved_tokens, amount)?;
    v.dev_dist_claimed_tokens = add(v.dev_dist_claimed_tokens, amount)?;
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    let a = &ctx.accounts;
    let tp = a.token_program.to_account_info();
    let mint_ai = a.mint.to_account_info();
    ensure_recipient_ata(
        &a.payer,
        &a.holder,
        &mint_ai,
        &a.holder_token_account,
        &tp,
        &a.associated_token_program,
        &a.system_program,
        create_if_missing,
    )?;
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            tp,
            TransferChecked {
                from: a.dev_lock_token_account.to_account_info(),
                mint: mint_ai,
                to: a.holder_token_account.to_account_info(),
                authority: a.inbox.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        a.mint.decimals,
    )?;
    ctx.accounts.dev_lock_token_account.reload()?;
    require!(
        ctx.accounts.dev_lock_token_account.amount >= ctx.accounts.vault.dev_lock_owed()?,
        VaultError::DevLockUnderfunded
    );
    emit!(DevTokensClaimed { mint: mint_key, epoch_id, index, holder, amount });
    Ok(())
}

/// Permissionless, after expiry: unclaimed tokens are burned. They do not
/// return to the lock, do not go to the creator and do not roll over.
pub fn expire_dev_epoch(ctx: Context<ExpireDevEpoch>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let e = &ctx.accounts.epoch;
    require!(e.asset == ASSET_COIN, VaultError::WrongEpochAsset);
    require!(now >= e.expires_at, VaultError::EpochNotExpired);
    let unclaimed = sub(e.total_amount, e.claimed_amount)?;
    let (epoch_id, claimed) = (e.epoch_id, e.claimed_amount);
    let mint_key = ctx.accounts.vault.mint;
    let bump = [ctx.accounts.vault.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    if unclaimed > 0 {
        token_interface::burn(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Burn {
                    mint: ctx.accounts.mint.to_account_info(),
                    from: ctx.accounts.dev_lock_token_account.to_account_info(),
                    authority: ctx.accounts.inbox.to_account_info(),
                },
                &[seeds],
            ),
            unclaimed,
        )?;
    }
    ctx.accounts.dev_lock_token_account.reload()?;
    let v = &mut ctx.accounts.vault;
    v.dev_dist_reserved_tokens = sub(v.dev_dist_reserved_tokens, unclaimed)?;
    v.dev_dist_burned_tokens = add(v.dev_dist_burned_tokens, unclaimed)?;
    v.total_tokens_burned = add(v.total_tokens_burned, unclaimed)?;
    require!(
        ctx.accounts.dev_lock_token_account.amount >= v.dev_lock_owed()?,
        VaultError::DevLockUnderfunded
    );
    emit!(DevEpochExpired { mint: mint_key, epoch_id, claimed, burned: unclaimed });
    Ok(())
}

/// Guardian only, before the epoch expires: unclaimed tokens go back to the
/// pending amount of the SAME milestone for a later, corrected epoch. After
/// expiry only expire_dev_epoch applies (the tokens burn).
pub fn cancel_dev_epoch(ctx: Context<CancelDevEpoch>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let e = &ctx.accounts.epoch;
    require!(e.asset == ASSET_COIN, VaultError::WrongEpochAsset);
    require!(now < e.expires_at, VaultError::EpochExpired);
    let unclaimed = sub(e.total_amount, e.claimed_amount)?;
    let k = e.milestone_index as usize;
    require!(k < MAX_MILESTONES, VaultError::InvalidEpochParams);
    let ms = &mut ctx.accounts.milestones;
    ms.dev_pending[k] = add(ms.dev_pending[k], unclaimed)?;
    let v = &mut ctx.accounts.vault;
    v.dev_dist_reserved_tokens = sub(v.dev_dist_reserved_tokens, unclaimed)?;
    v.dev_dist_pending_tokens = add(v.dev_dist_pending_tokens, unclaimed)?;
    // F1: the returned tranche gets a full stall period of its own, so a late
    // cancel cannot be followed by a burn in the same breath.
    v.stall_anchor_ts = now;
    emit!(DevEpochCancelled {
        mint: v.mint,
        epoch_id: e.epoch_id,
        claimed: e.claimed_amount,
        returned_to_pending: unclaimed,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// payouts
// ---------------------------------------------------------------------------

/// Permissionless: pays everything owed to team member `index`. One member's
/// failure never blocks another: each has their own balance.
pub fn pay_team_member(ctx: Context<PayTeamMember>, index: u8, create_if_missing: bool) -> Result<()> {
    let v = &mut ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    let idx = index as usize;
    require!(idx < (v.team_len as usize).min(MAX_TEAM), VaultError::InvalidTeam);
    require_keys_eq!(ctx.accounts.member_wallet.key(), v.team[idx].wallet, VaultError::WrongRecipient);
    // F7: the only wallet this refuses is a claim link of THIS slot that is
    // still open. Every other wallet is paid as in version 2, program-owned or
    // not, so a version 2 vault whose team wallet happens to be an account of
    // ours keeps working.
    {
        let w = ctx.accounts.member_wallet.to_account_info();
        if is_ours::<HeldShare>(&w) {
            let data = w.try_borrow_data()?;
            let hs = HeldShare::try_deserialize(&mut &data[..])?;
            require!(
                !(hs.mint == v.mint && hs.slot == index && hs.status == HELD_STATUS_OPEN),
                VaultError::HeldShareNotClaimed
            );
        }
    }
    let amount = v.team_owed[idx];
    require!(amount > 0, VaultError::NothingToPay);
    v.team_owed[idx] = 0;
    v.total_team_paid = add(v.total_team_paid, amount)?;
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    let a = &ctx.accounts;
    if a.vault.is_sol() {
        inbox_pay(&a.inbox, &a.member_wallet, &a.system_program, seeds, amount)?;
        assert_solvent(&a.vault, &a.inbox, None)?;
    } else {
        let payer = a.payer.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let iq = a.inbox_quote_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let qm = a.quote_mint.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let dest = a.member_token_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let tp = a.quote_token_program.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let atp = a.associated_token_program.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        require_keys_eq!(qm.key(), a.vault.quote_mint, VaultError::QuoteMintMismatch);
        require_keys_eq!(tp.key(), a.vault.quote_token_program, VaultError::WrongQuoteAccount);
        check_inbox_quote(&a.vault, a.inbox.key, iq)?;
        let tp_ai = tp.to_account_info();
        ensure_recipient_ata(payer, &a.member_wallet, qm, dest, &tp_ai, atp, &a.system_program, create_if_missing)?;
        inbox_token_transfer(&tp_ai, iq, qm, dest, &a.inbox, seeds, amount, mint_decimals(qm)?)?;
        assert_solvent(&a.vault, &a.inbox, Some(iq))?;
    }
    emit!(TeamMemberPaid { mint: mint_key, index, wallet: a.member_wallet.key(), amount });
    Ok(())
}

/// Permissionless: pays the whole platform bucket to the treasury (its
/// associated token account for a token quote, which must exist).
pub fn pay_platform(ctx: Context<PayPlatform>) -> Result<()> {
    let v = &mut ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    let amount = v.platform_amount;
    require!(amount > 0, VaultError::NothingToPay);
    v.platform_amount = 0;
    v.total_platform_paid = add(v.total_platform_paid, amount)?;
    let mint_key = v.mint;
    let bump = [v.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
    let a = &ctx.accounts;
    if a.vault.is_sol() {
        inbox_pay(&a.inbox, &a.treasury, &a.system_program, seeds, amount)?;
        assert_solvent(&a.vault, &a.inbox, None)?;
    } else {
        let iq = a.inbox_quote_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let qm = a.quote_mint.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let dest = a.treasury_token_account.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        let tp = a.quote_token_program.as_ref().ok_or(VaultError::WrongQuoteAccount)?;
        require_keys_eq!(qm.key(), a.vault.quote_mint, VaultError::QuoteMintMismatch);
        require_keys_eq!(tp.key(), a.vault.quote_token_program, VaultError::WrongQuoteAccount);
        check_inbox_quote(&a.vault, a.inbox.key, iq)?;
        require_keys_eq!(
            dest.key(),
            ata_address(a.treasury.key, qm.key, &tp.key()),
            VaultError::WrongRecipient
        );
        require!(!dest.data_is_empty(), VaultError::RecipientAccountMissing);
        inbox_token_transfer(&tp.to_account_info(), iq, qm, dest, &a.inbox, seeds, amount, mint_decimals(qm)?)?;
        assert_solvent(&a.vault, &a.inbox, Some(iq))?;
    }
    emit!(PlatformPaid { mint: mint_key, treasury: a.treasury.key(), amount });
    Ok(())
}
