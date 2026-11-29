//! Milestone trigger (V2 spec section 6), the burn reserve (8.2) and the
//! sampling periods of loyalty weighting (7.2).
use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{get_stack_height, TRANSACTION_LEVEL_STACK_HEIGHT};
use anchor_lang::solana_program::keccak;
use anchor_lang::solana_program::sysvar::instructions as ix_sysvar;

use crate::constants::*;
use crate::ctx::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::pump;
use crate::state::*;
use crate::util::*;

const DISARM_BELOW: u8 = 0;
const DISARM_UNWATCHED: u8 = 1;
const DISARM_EXPIRED: u8 = 2;
pub const RELEASE_DEADLINE: u8 = 254;
pub const RELEASE_DETACHED: u8 = 255;

/// A reading can never share a transaction with a trade: the instruction
/// must be top level, and every other instruction of the transaction must
/// belong to the compute budget program. (A bundle can still wrap it; this
/// only makes a sandwich need a bundle. Honest readings are the defence.)
fn require_alone(instructions: &AccountInfo) -> Result<()> {
    require!(
        get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT,
        VaultError::ObserveNotAlone
    );
    let current = ix_sysvar::load_current_index_checked(instructions)? as usize;
    let mut i = 0usize;
    while let Ok(ix) = ix_sysvar::load_instruction_at_checked(i, instructions) {
        if i == current {
            require_keys_eq!(ix.program_id, crate::ID, VaultError::ObserveNotAlone);
        } else {
            require_keys_eq!(ix.program_id, COMPUTE_BUDGET_ID, VaultError::ObserveNotAlone);
        }
        i += 1;
    }
    Ok(())
}

pub fn observe_market(ctx: Context<ObserveMarket>) -> Result<()> {
    require_alone(&ctx.accounts.instructions)?;
    let clock = Clock::get()?;
    let (now, slot) = (clock.unix_timestamp, clock.slot);
    let a = &ctx.accounts;
    let v = &a.vault;
    require!(v.active, VaultError::VaultNotActive);

    // Venue: the curve while it is not complete, the canonical pool after.
    let curve = pump::read_curve(&a.bonding_curve)?;
    let (cap, depth, on_pool) = if !curve.complete {
        require!(
            curve.virtual_quote_reserves > 0 && curve.virtual_token_reserves > 0,
            VaultError::MarketUnavailable
        );
        (
            reading(curve.virtual_quote_reserves, curve.virtual_token_reserves)?,
            curve.virtual_quote_reserves,
            false,
        )
    } else {
        let (pool, base, quote) = match (&a.pool, &a.pool_base_token_account, &a.pool_quote_token_account) {
            (Some(p), Some(b), Some(q)) => (p, b, q),
            _ => return err!(VaultError::MarketUnavailable),
        };
        // Between completion and migration there is no venue.
        require_keys_eq!(*pool.owner, pump::PUMP_AMM_PROGRAM_ID, VaultError::MarketUnavailable);
        let ps = read_pool_state(v, pool, base, quote)?;
        (reading(ps.quote_reserves, ps.base_reserves)?, ps.quote_reserves, true)
    };

    let mint = v.mint;
    let seed = v.seed;
    let dev_arm_ok = v.graduated
        && v.dev_buy_done
        && v.sample_periods_revealed >= 1
        && slot.saturating_sub(v.last_revealed_end_slot) <= MAX_SAMPLE_AGE_SLOTS;

    let ms = &mut ctx.accounts.milestones;
    let head = (ms.ring_head as usize) % RING_LEN;
    ms.ring[head] = Observation { slot, ts: now, market_cap: cap, depth, on_pool };
    ms.ring_head = ((head + 1) % RING_LEN) as u8;
    ms.last_reading_ts = now;
    emit!(MarketObserved { mint, slot, ts: now, market_cap: cap, depth, on_pool });

    if ms.next >= ms.count || ms.ready {
        return Ok(());
    }
    let index = ms.next;
    let m = ms.items[index as usize];
    let ok = cap >= m.threshold && depth >= seed && (m.dev_release_bps == 0 || on_pool);

    if !ms.window_open {
        let mut can_arm = ok
            && now.checked_sub(ms.last_disarm_ts).ok_or(VaultError::MathOverflow)? >= REARM_COOLDOWN_SECS;
        if m.dev_release_bps > 0 {
            can_arm = can_arm && dev_arm_ok;
        }
        if can_arm {
            ms.window_open = true;
            ms.window_start_ts = now;
            ms.window_start_slot = slot;
            ms.good = 0;
            ms.bad = 0;
            ms.cur_idx = 0;
            ms.cur_bad = false;
            ms.cur_first_ok_slot = slot;
            ms.cur_last_ok_slot = slot;
            ms.cur_min = cap;
            emit!(MilestoneArmed {
                mint,
                index,
                threshold: m.threshold,
                window_start_ts: now,
                window_start_slot: slot,
            });
        }
        return Ok(());
    }

    let n = ms.intervals;
    let elapsed = now.checked_sub(ms.window_start_ts).ok_or(VaultError::MathOverflow)?.max(0);
    let idx = ((elapsed / INTERVAL_SECS) as u64).min(n as u64) as u16;
    if idx > ms.cur_idx {
        // Close the interval the last reading was in. Intervals in between
        // had no reading: neither good nor bad.
        if !ms.cur_bad
            && ms.cur_first_ok_slot != 0
            && ms.cur_last_ok_slot.saturating_sub(ms.cur_first_ok_slot) >= PAIR_MIN_SLOTS
        {
            ms.good = ms.good.saturating_add(1);
        }
        ms.cur_idx = idx;
        ms.cur_bad = false;
        ms.cur_first_ok_slot = 0;
        ms.cur_last_ok_slot = 0;
        ms.cur_min = u64::MAX;
    }
    if idx < n {
        // Fold this reading into the current interval. One reading below the
        // threshold makes the interval bad, and nothing later can undo that.
        ms.cur_min = ms.cur_min.min(cap);
        if ok {
            if ms.cur_first_ok_slot == 0 {
                ms.cur_first_ok_slot = slot;
            }
            ms.cur_last_ok_slot = slot;
        } else if !ms.cur_bad {
            ms.cur_bad = true;
            ms.bad = ms.bad.saturating_add(1);
        }
    } else {
        // The window's time is over. It can be confirmed only by a reading
        // that arrives within one interval of its end; later, nothing is known
        // about the price since, and the window lapses (no cooldown).
        let end_ts = ms
            .window_start_ts
            .checked_add((n as i64).checked_mul(INTERVAL_SECS).ok_or(VaultError::MathOverflow)?)
            .ok_or(VaultError::MathOverflow)?;
        if now.checked_sub(end_ts).ok_or(VaultError::MathOverflow)? > INTERVAL_SECS {
            ms.window_open = false;
            emit!(MilestoneDisarmed { mint, index, reason: DISARM_EXPIRED, good: ms.good, bad: ms.bad });
            return Ok(());
        }
        // Readings in that last stretch are judged like one more interval: a
        // reading below the threshold counts as bad.
        ms.cur_min = ms.cur_min.min(cap);
        if !ok && !ms.cur_bad {
            ms.cur_bad = true;
            ms.bad = ms.bad.saturating_add(1);
        }
    }

    let max_bad = n / MAX_BAD_DIVISOR;
    let need_good = n - 2 * max_bad;
    if ms.bad > max_bad {
        ms.window_open = false;
        ms.last_disarm_ts = now;
        emit!(MilestoneDisarmed { mint, index, reason: DISARM_BELOW, good: ms.good, bad: ms.bad });
        return Ok(());
    }
    if ms.good + (n - idx) < need_good {
        // Too few intervals left to reach 80%: nobody watched. No cooldown.
        ms.window_open = false;
        emit!(MilestoneDisarmed { mint, index, reason: DISARM_UNWATCHED, good: ms.good, bad: ms.bad });
        return Ok(());
    }
    // The confirming reading must itself be at or above the threshold (with
    // the depth and venue conditions).
    if idx == n && ok && slot.saturating_sub(ms.window_start_slot) >= min_confirm_slots(ms.confirm_secs) {
        ms.ready = true;
        emit!(MilestoneConfirmed { mint, index, good: ms.good, bad: ms.bad });
    }
    Ok(())
}

/// Applies the confirmed milestone, once, never undone. One milestone per
/// window: the next one needs its own full window.
pub fn fire_milestone(ctx: Context<FireMilestone>) -> Result<()> {
    let clock = Clock::get()?;
    let ms = &mut ctx.accounts.milestones;
    let v = &mut ctx.accounts.vault;
    require!(ms.ready && ms.next < ms.count, VaultError::MilestoneNotReady);
    let k = ms.next as usize;
    let is_last = k + 1 == ms.count as usize;
    let (window_start_ts, window_start_slot, good, bad) =
        (ms.window_start_ts, ms.window_start_slot, ms.good, ms.bad);
    let item = &mut ms.items[k];
    item.fired_at = clock.unix_timestamp;
    item.fired_slot = clock.slot;
    item.window_start_slot_at_fire = window_start_slot;
    item.good_at_fire = good;
    item.bad_at_fire = bad;
    let item = *item;

    // F4: cumulative release. Once milestones with a cumulative share of X
    // have fired, X of every reserve fee already booked has gone to the
    // buyback bucket and X of every later one goes there directly.
    let cum = if is_last {
        BPS_DENOMINATOR
    } else {
        (v.reserve_cum_bps as u64 + item.reserve_release_bps as u64).min(BPS_DENOMINATOR)
    };
    let cum = cum.max(v.reserve_cum_bps as u64);
    v.reserve_cum_bps = cum as u16;
    let target = mul_div(v.total_reserve_booked, BPS_DENOMINATOR - cum, BPS_DENOMINATOR)?;
    let release = v.reserve_amount.saturating_sub(target);
    if release > 0 {
        v.reserve_amount = sub(v.reserve_amount, release)?;
        v.buyback_amount = add(v.buyback_amount, release)?;
        v.total_reserve_released = add(v.total_reserve_released, release)?;
    }
    if release > 0 || item.reserve_release_bps > 0 {
        emit!(ReserveReleased {
            mint: v.mint,
            amount: release,
            reason: k as u8,
            reserve_cum_bps: v.reserve_cum_bps,
            reserve_left: v.reserve_amount,
        });
    }

    // F5: this milestone's share of the dev lock becomes distributable.
    let dev_tokens = mul_div(v.dev_locked_tokens, item.dev_release_bps as u64, BPS_DENOMINATOR)?;
    v.dev_dist_pending_tokens = add(v.dev_dist_pending_tokens, dev_tokens)?;
    ms.dev_pending[k] = add(ms.dev_pending[k], dev_tokens)?;

    ms.ready = false;
    ms.window_open = false;
    ms.next += 1;
    emit!(MilestoneFired {
        mint: v.mint,
        index: k as u8,
        threshold: item.threshold,
        window_start_ts,
        window_start_slot,
        good,
        bad,
        fired_at: clock.unix_timestamp,
        reserve_released: release,
        dev_tokens_released: dev_tokens,
    });
    Ok(())
}

pub fn release_reserve(ctx: Context<VaultOnly>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let v = &mut ctx.accounts.vault;
    require!(v.active, VaultError::VaultNotActive);
    let reason = if v.detached_at != 0 {
        RELEASE_DETACHED
    } else if v.reserve_deadline_ts != 0 && now >= v.reserve_deadline_ts {
        RELEASE_DEADLINE
    } else {
        return err!(VaultError::ReserveNotReleasable);
    };
    release_all_reserve(v, reason)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// sampling periods (F2)
// ---------------------------------------------------------------------------

fn commit(v: &mut Vault, commitment: [u8; 32], period_slots: u64, slot: u64) -> Result<()> {
    require!(v.active, VaultError::VaultNotActive);
    require!(v.sample_commitment == [0u8; 32], VaultError::SampleCommitmentOpen);
    require!(commitment != [0u8; 32], VaultError::InvalidSampleSeed);
    require!(
        (MIN_SAMPLE_PERIOD_SLOTS..=MAX_SAMPLE_PERIOD_SLOTS).contains(&period_slots),
        VaultError::InvalidEpochParams
    );
    v.sample_commitment = commitment;
    v.sample_period_slots = period_slots;
    v.sample_period_start_slot = slot;
    v.sample_period_index = add(v.sample_period_index, 1)?;
    emit!(SamplesCommitted {
        mint: v.mint,
        index: v.sample_period_index,
        commitment,
        start_slot: slot,
        period_slots,
    });
    Ok(())
}

/// commitment = keccak(seed || vault || index u64 LE)
fn reveal(v: &mut Vault, vault_key: &Pubkey, seed: [u8; 32], slot: u64) -> Result<()> {
    require!(v.sample_commitment != [0u8; 32], VaultError::NoSampleCommitment);
    let end = add(v.sample_period_start_slot, v.sample_period_slots)?;
    require!(slot >= end, VaultError::SamplePeriodNotOver);
    let h = keccak::hashv(&[&seed, vault_key.as_ref(), &v.sample_period_index.to_le_bytes()]).to_bytes();
    require!(h == v.sample_commitment, VaultError::InvalidSampleSeed);
    v.sample_commitment = [0u8; 32];
    v.sample_periods_revealed = add(v.sample_periods_revealed, 1)?;
    v.last_revealed_end_slot = end;
    emit!(SamplesRevealed {
        mint: v.mint,
        index: v.sample_period_index,
        seed,
        start_slot: v.sample_period_start_slot,
        period_slots: v.sample_period_slots,
    });
    Ok(())
}

pub fn commit_samples(ctx: Context<Samples>, commitment: [u8; 32], period_slots: u64) -> Result<()> {
    let slot = Clock::get()?.slot;
    commit(&mut ctx.accounts.vault, commitment, period_slots, slot)
}

pub fn reveal_samples(ctx: Context<Samples>, seed: [u8; 32]) -> Result<()> {
    let slot = Clock::get()?.slot;
    let key = ctx.accounts.vault.key();
    reveal(&mut ctx.accounts.vault, &key, seed, slot)
}

pub fn roll_samples(
    ctx: Context<Samples>,
    seed: [u8; 32],
    next_commitment: [u8; 32],
    next_period_slots: u64,
) -> Result<()> {
    let slot = Clock::get()?.slot;
    let key = ctx.accounts.vault.key();
    reveal(&mut ctx.accounts.vault, &key, seed, slot)?;
    commit(&mut ctx.accounts.vault, next_commitment, next_period_slots, slot)
}

/// A period that cannot be revealed (lost seed, garbage commitment) is
/// abandoned so the next one can start. The guardian may do it at once; the
/// rewards authority must wait one extra period, so it cannot quietly drop a
/// period whose sample slots it dislikes.
pub fn abandon_samples(ctx: Context<AbandonSamples>) -> Result<()> {
    let slot = Clock::get()?.slot;
    let p = &ctx.accounts.platform;
    let signer = ctx.accounts.signer.key();
    let v = &mut ctx.accounts.vault;
    require!(v.sample_commitment != [0u8; 32], VaultError::NoSampleCommitment);
    if signer == p.guardian {
        // at any time
    } else if signer == p.rewards_authority {
        let grace_end = v
            .sample_period_start_slot
            .checked_add(v.sample_period_slots.checked_mul(2).ok_or(VaultError::MathOverflow)?)
            .ok_or(VaultError::MathOverflow)?;
        require!(slot >= grace_end, VaultError::AbandonTooEarly);
    } else {
        return err!(VaultError::NotGuardian);
    }
    v.sample_commitment = [0u8; 32];
    emit!(SamplesAbandoned {
        mint: v.mint,
        index: v.sample_period_index,
        start_slot: v.sample_period_start_slot,
        period_slots: v.sample_period_slots,
        by: signer,
    });
    Ok(())
}
