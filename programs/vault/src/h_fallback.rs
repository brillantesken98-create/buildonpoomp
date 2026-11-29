//! F1: the two stall fallbacks. Both are the creator's own opt-in rule
//! (`rewards_stall_secs`, 0 by default) and both are permissionless, so a coin
//! does not depend on one operator staying alive. Neither moves money out of
//! the vault: the holder bucket goes to buy and burn, the dev tranche burns.
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Burn};

use crate::constants::*;
use crate::ctx::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::util::*;

/// Permissionless. The holder bucket sat at or above the floor for a whole
/// stall period with nothing shared out, so it is bought and burned instead:
/// the only destination the program can reach with no list and no trusted key,
/// and it reaches every holder in proportion to what they hold.
///
/// Rounds already posted are untouched (`rewards_reserved_amount` is not
/// read here), so every claim that is open stays claimable.
pub fn release_stalled_rewards(ctx: Context<VaultOnly>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let v = &mut ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    require!(v.rewards_stall_secs > 0, VaultError::RewardsStallOff);
    require!(v.rewards_due_since != 0, VaultError::RewardsNotStalled);
    require!(v.rewards_amount >= rewards_stall_floor(v), VaultError::RewardsNotStalled);
    require!(
        now.checked_sub(v.rewards_due_since).ok_or(VaultError::MathOverflow)?
            >= v.rewards_stall_secs as i64,
        VaultError::RewardsNotStalled
    );
    let amount = v.rewards_amount;
    let due_since = v.rewards_due_since;
    v.rewards_amount = 0;
    v.buyback_amount = add(v.buyback_amount, amount)?;
    v.rewards_due_since = 0;
    // A move between two buckets: accounted() is unchanged, so no transfer and
    // no solvency check are needed.
    emit!(StalledRewardsReleased {
        mint: v.mint,
        amount,
        due_since,
        stall_secs: v.rewards_stall_secs,
    });
    Ok(())
}

/// Permissionless. A fired dev-token milestone whose tranche nobody ever
/// shared out would otherwise sit in the dev lock for ever. Same rule, same
/// end as an expired dev epoch: the tokens burn.
///
/// The wait runs from the latest of the fire, the last dev round and the
/// notice anchor, so switching the rule on, changing its period or cancelling
/// a round all buy a full period before anything can burn.
pub fn burn_stalled_dev_tokens(ctx: Context<BurnStalledDevTokens>, milestone_index: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let k = milestone_index as usize;
    require!(k < MAX_MILESTONES, VaultError::InvalidEpochParams);
    require!(ctx.accounts.vault.active, VaultError::VaultNotActive);
    require!(ctx.accounts.vault.rewards_stall_secs > 0, VaultError::RewardsStallOff);
    let ms = &ctx.accounts.milestones;
    require!(k < ms.next as usize, VaultError::MilestoneNotReady);
    let tokens = ms.dev_pending[k];
    require!(tokens > 0, VaultError::DevNotStalled);
    let since = ms.items[k]
        .fired_at
        .max(ctx.accounts.vault.last_dev_epoch_posted_at)
        .max(ctx.accounts.vault.stall_anchor_ts);
    require!(
        now.checked_sub(since).ok_or(VaultError::MathOverflow)?
            >= ctx.accounts.vault.rewards_stall_secs as i64,
        VaultError::DevNotStalled
    );

    let mint_key = ctx.accounts.vault.mint;
    let bump = [ctx.accounts.vault.inbox_bump];
    let seeds: &[&[u8]] = &[INBOX_SEED, mint_key.as_ref(), &bump];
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
        tokens,
    )?;
    ctx.accounts.dev_lock_token_account.reload()?;
    ctx.accounts.milestones.dev_pending[k] = 0;
    let v = &mut ctx.accounts.vault;
    v.dev_dist_pending_tokens = sub(v.dev_dist_pending_tokens, tokens)?;
    v.dev_dist_burned_tokens = add(v.dev_dist_burned_tokens, tokens)?;
    v.total_tokens_burned = add(v.total_tokens_burned, tokens)?;
    // The lock must still cover the creator's unreleased portion and every
    // holder token an open epoch has reserved.
    require!(
        ctx.accounts.dev_lock_token_account.amount >= v.dev_lock_owed()?,
        VaultError::DevLockUnderfunded
    );
    emit!(StalledDevTokensBurned { mint: mint_key, milestone_index, tokens });
    Ok(())
}
