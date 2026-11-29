//! F5: the creator holds its fee share first.
//!
//! While the hold runs, every creator share is booked into
//! `trial_escrow_amount` instead of the team's balances. When the hold ends
//! the creator has one window to collect it; if that window passes, or the
//! creator walks away, the whole escrow goes to buy and burn and the rules
//! lock for good.
//!
//! The three windows never overlap: collecting is valid only in
//! `[trial_end_ts, trial_commit_by())`, walking away only before
//! `trial_commit_by()`, the lapse only from `trial_commit_by()`. So there is
//! no moment where a stranger's transaction and the creator's own are both
//! valid.
use anchor_lang::prelude::*;

use crate::constants::*;
use crate::ctx::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::util::*;

/// Vault authority only, in the window after the hold ends. Credits the escrow
/// to the team by their shares. It does NOT lock the rules; a creator who
/// wants that uses the existing lock.
pub fn commit_trial(ctx: Context<TrialAuthority>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let v = &mut ctx.accounts.vault;
    require!(v.trial_state == TRIAL_RUNNING, VaultError::TrialNotRunning);
    require!(now >= v.trial_end_ts, VaultError::TrialNotOver);
    require!(now < v.trial_commit_by(), VaultError::TrialLapsed);
    let escrow = v.trial_escrow_amount;
    let mut released: u64 = 0;
    let mut to_buyback: u64 = 0;
    for idx in 0..(v.team_len as usize).min(MAX_TEAM) {
        let credit = mul_div(escrow, v.team[idx].bps as u64, BPS_DENOMINATOR)?;
        // An expired claim link's slot takes the same route it takes in
        // `allocate`: buy and burn, never the creator.
        if v.held_expired & (1u8 << idx) != 0 {
            to_buyback = add(to_buyback, credit)?;
        } else {
            v.team_owed[idx] = add(v.team_owed[idx], credit)?;
            released = add(released, credit)?;
        }
    }
    v.buyback_amount = add(v.buyback_amount, to_buyback)?;
    // Rounding dust stops being accounted for and becomes income of the next
    // booking, which is the existing dust rule.
    v.trial_escrow_amount = 0;
    v.trial_state = TRIAL_COLLECTED;
    emit!(TrialCommitted { mint: v.mint, released, team_len: v.team_len, at: now });
    Ok(())
}

/// Vault authority only. Gives the held share up before the window closes.
pub fn walk_away(ctx: Context<TrialAuthority>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let v = &mut ctx.accounts.vault;
    require!(v.trial_state == TRIAL_RUNNING, VaultError::TrialNotRunning);
    require!(now < v.trial_commit_by(), VaultError::TrialLapsed);
    forfeit(v, now, FORFEIT_WALKED)
}

/// Permissionless. Settles a hold the creator never came back for. `allocate`
/// does the same thing on its own, but a coin with no fee flow never books, so
/// this exists to settle that one too.
pub fn settle_trial(ctx: Context<VaultOnly>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let v = &mut ctx.accounts.vault;
    require!(v.trial_state == TRIAL_RUNNING, VaultError::TrialNotRunning);
    require!(now >= v.trial_commit_by(), VaultError::TrialNotLapsed);
    forfeit(v, now, FORFEIT_LAPSED)
}
