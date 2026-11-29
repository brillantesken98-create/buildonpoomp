//! Helpers shared by the instruction handlers: arithmetic, the binding check,
//! booking, quote-token plumbing, the buyback bounds.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::keccak;
use anchor_lang::system_program;
use anchor_spl::associated_token;
use anchor_spl::token_interface::{self, TransferChecked};

use crate::constants::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::pump;
use crate::state::*;

pub fn add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or_else(|| error!(VaultError::MathOverflow))
}

pub fn sub(a: u64, b: u64) -> Result<u64> {
    a.checked_sub(b).ok_or_else(|| error!(VaultError::MathOverflow))
}

pub fn mul_div(a: u64, b: u64, c: u64) -> Result<u64> {
    let v = (a as u128)
        .checked_mul(b as u128)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(c as u128)
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(v).map_err(|_| error!(VaultError::MathOverflow))
}

pub fn require_claim_window(secs: i64) -> Result<()> {
    require!(secs >= MIN_CLAIM_WINDOW_SECS, VaultError::ClaimWindowTooShort);
    require!(secs <= MAX_CLAIM_WINDOW_SECS, VaultError::InvalidEpochParams);
    Ok(())
}

// ---------------------------------------------------------------------------
// "is this one of our accounts?"
// ---------------------------------------------------------------------------

/// The one test for "this account is ours and holds a `T`". Nothing in version
/// 3 uses lamports or `data_is_empty()` to decide whether one of our accounts
/// exists: an address a stranger pre-funded is system-owned and therefore not
/// ours, however many lamports sit on it, and "the vault does not exist"
/// always means `vault.owner != crate::ID`.
pub fn is_ours<T: anchor_lang::Discriminator>(ai: &AccountInfo) -> bool {
    if ai.owner != &crate::ID {
        return false;
    }
    let want = T::DISCRIMINATOR;
    match ai.try_borrow_data() {
        Ok(data) => data.len() >= want.len() && data[..want.len()] == *want,
        Err(_) => false,
    }
}

/// The addresses of ours that are keyed by this mint, and so can never be a
/// team wallet of this coin: one HeldShare per slot, the milestones account and
/// the dev lock token account. Canonical bumps only: a bump a caller passed is
/// never trusted, because a wrong one would dodge the comparison.
pub struct ReservedAddresses {
    pub held: [Pubkey; MAX_TEAM],
    pub milestones: Pubkey,
    pub dev_lock: Pubkey,
}

pub fn reserved_addresses(mint: &Pubkey) -> ReservedAddresses {
    let mut held = [Pubkey::default(); MAX_TEAM];
    for (slot, h) in held.iter_mut().enumerate() {
        *h = held_share_address(mint, slot as u8);
    }
    ReservedAddresses {
        held,
        milestones: Pubkey::find_program_address(&[MILESTONES_SEED, mint.as_ref()], &crate::ID).0,
        dev_lock: Pubkey::find_program_address(&[DEV_LOCK_SEED, mint.as_ref()], &crate::ID).0,
    }
}

pub fn held_share_address(mint: &Pubkey, slot: u8) -> Pubkey {
    Pubkey::find_program_address(&[HELD_SEED, mint.as_ref(), &[slot]], &crate::ID).0
}

// ---------------------------------------------------------------------------
// F1: the rewards stall clock
// ---------------------------------------------------------------------------

/// How much the holder bucket must hold before the stall clock runs at all,
/// so dust can never trigger the fallback.
pub fn rewards_stall_floor(v: &Vault) -> u64 {
    if v.is_sol() {
        REWARDS_STALL_FLOOR_LAMPORTS
    } else {
        (v.seed / REWARDS_STALL_FLOOR_SEED_DIVISOR).max(1)
    }
}

/// F1: does a reward round restart the stall clock? Only a round that takes
/// at least a tenth of the bucket does, so posting crumbs cannot hold the
/// fallback off for ever. A bucket of 0 is always "a tenth or more".
pub fn stall_reset_by_round(bucket_before: u64, total_amount: u64) -> bool {
    total_amount >= bucket_before / STALL_RESET_DIVISOR
}

/// The clock is `rewards_due_since` alone: it starts when the bucket first
/// reaches the floor with the rule on, and it never moves forward on its own.
/// Rule off or bucket under the floor: no clock.
pub fn touch_rewards_due(v: &mut Vault, now: i64) {
    if v.rewards_stall_secs == 0 || v.rewards_amount < rewards_stall_floor(v) {
        v.rewards_due_since = 0;
    } else if v.rewards_due_since == 0 {
        v.rewards_due_since = now;
    }
}

// ---------------------------------------------------------------------------
// F5: the creator holds its share first
// ---------------------------------------------------------------------------

/// A hold whose collect window has passed settles itself inside the next
/// booking, so no crank is needed and nobody can hold it back.
pub fn trial_tick(v: &mut Vault, now: i64) -> Result<()> {
    if v.trial_state == TRIAL_RUNNING && now >= v.trial_commit_by() {
        forfeit(v, now, FORFEIT_LAPSED)?;
    }
    Ok(())
}

/// The held share goes to buy and burn and the rules lock, so "the creator
/// share now goes to the buyback" becomes a permanent, checkable fact.
pub fn forfeit(v: &mut Vault, now: i64, reason: u8) -> Result<()> {
    let amount = v.trial_escrow_amount;
    v.trial_escrow_amount = 0;
    v.buyback_amount = add(v.buyback_amount, amount)?;
    v.trial_state = if reason == FORFEIT_WALKED { TRIAL_WALKED } else { TRIAL_LAPSED };
    v.locked = true;
    emit!(TrialForfeited { mint: v.mint, amount, reason, at: now });
    emit_rules(v);
    Ok(())
}

/// The whole rule set, the team list included. Emitted whenever the rules
/// change, so an indexer never has to guess.
pub fn emit_rules(v: &Vault) {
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
        rewards_stall_secs: v.rewards_stall_secs,
    });
}

pub fn emit_platform_updated(p: &Platform) {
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
        allowed_quote_kinds: p.allowed_quote_kinds | 1,
    });
}

// ---------------------------------------------------------------------------
// token plumbing
// ---------------------------------------------------------------------------

pub use crate::pump::ata_address;

/// `decimals` of an SPL Token / Token-2022 mint (offset 44).
pub fn mint_decimals(ai: &AccountInfo) -> Result<u8> {
    let d = ai.try_borrow_data()?;
    d.get(44).copied().ok_or_else(|| error!(VaultError::UnsupportedQuoteMint))
}

/// The vault's quote account: must be the inbox's associated token account
/// for the vault's quote mint, owned by the vault's quote token program.
pub fn check_inbox_quote(v: &Vault, inbox: &Pubkey, q: &AccountInfo) -> Result<()> {
    require_keys_eq!(
        q.key(),
        ata_address(inbox, &v.quote_mint, &v.quote_token_program),
        VaultError::WrongQuoteAccount
    );
    Ok(())
}

/// Quote units the vault holds: lamports above the rent reserve for a SOL
/// coin, the inbox quote account's balance for a token quote.
pub fn held<'info>(
    v: &Vault,
    inbox: &AccountInfo<'info>,
    inbox_quote: Option<&AccountInfo<'info>>,
) -> Result<u64> {
    if v.is_sol() {
        inbox
            .lamports()
            .checked_sub(Rent::get()?.minimum_balance(0))
            .ok_or_else(|| error!(VaultError::InboxUnderfunded))
    } else {
        let q = inbox_quote.ok_or(VaultError::WrongQuoteAccount)?;
        check_inbox_quote(v, inbox.key, q)?;
        require_keys_eq!(*q.owner, v.quote_token_program, VaultError::WrongQuoteAccount);
        pump::token_account_amount(q)
    }
}

/// The vault must always hold every booked unit. A token-quote vault's inbox
/// must also keep its rent reserve and what is left of the rent prepayment.
pub fn assert_solvent<'info>(
    v: &Vault,
    inbox: &AccountInfo<'info>,
    inbox_quote: Option<&AccountInfo<'info>>,
) -> Result<()> {
    require!(held(v, inbox, inbox_quote)? >= v.accounted()?, VaultError::InboxUnderfunded);
    if !v.is_sol() {
        let need = add(Rent::get()?.minimum_balance(0), v.rent_prepaid_lamports)?;
        require!(inbox.lamports() >= need, VaultError::InboxUnderfunded);
    }
    Ok(())
}

/// System transfer out of the inbox, signed with its seeds.
pub fn inbox_pay<'info>(
    inbox: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    seeds: &[&[u8]],
    lamports: u64,
) -> Result<()> {
    system_program::transfer(
        CpiContext::new_with_signer(
            system_program.clone(),
            system_program::Transfer { from: inbox.clone(), to: to.clone() },
            &[seeds],
        ),
        lamports,
    )
}

/// Token transfer signed by the inbox PDA.
#[allow(clippy::too_many_arguments)]
pub fn inbox_token_transfer<'info>(
    token_program: &AccountInfo<'info>,
    from: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    inbox: &AccountInfo<'info>,
    seeds: &[&[u8]],
    amount: u64,
    decimals: u8,
) -> Result<()> {
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            token_program.clone(),
            TransferChecked {
                from: from.clone(),
                mint: mint.clone(),
                to: to.clone(),
                authority: inbox.clone(),
            },
            &[seeds],
        ),
        amount,
        decimals,
    )
}

/// The recipient's associated token account must be the right address. When
/// it does not exist it is created at `payer`'s cost only if the caller asked
/// for that; otherwise the instruction fails and the amount stays owed.
#[allow(clippy::too_many_arguments)]
pub fn ensure_recipient_ata<'info>(
    payer: &AccountInfo<'info>,
    wallet: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    ata: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    ata_program: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    create_if_missing: bool,
) -> Result<()> {
    require_keys_eq!(
        ata.key(),
        ata_address(wallet.key, mint.key, token_program.key),
        VaultError::WrongRecipient
    );
    if ata.data_is_empty() {
        require!(create_if_missing, VaultError::RecipientAccountMissing);
        associated_token::create_idempotent(CpiContext::new(
            ata_program.clone(),
            associated_token::Create {
                payer: payer.clone(),
                associated_token: ata.clone(),
                authority: wallet.clone(),
                mint: mint.clone(),
                system_program: system_program.clone(),
                token_program: token_program.clone(),
            },
        ))?;
    }
    Ok(())
}

/// Token quote: when the cranker passes the wallet of pump.fun's buyback fee
/// recipient as the first remaining account, its quote account is created if
/// it is missing (pump.fun's buy fails without it).
#[allow(clippy::too_many_arguments)]
pub fn ensure_fee_recipient_account<'info>(
    v: &Vault,
    remaining: &[AccountInfo<'info>],
    payer: &AccountInfo<'info>,
    quote_mint: &AccountInfo<'info>,
    recipient_account: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    ata_program: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
) -> Result<()> {
    if v.is_sol() {
        return Ok(());
    }
    if let Some(wallet) = remaining.first() {
        if recipient_account.data_is_empty() {
            ensure_recipient_ata(
                payer,
                wallet,
                quote_mint,
                recipient_account,
                token_program,
                ata_program,
                system_program,
                true,
            )?;
        }
    }
    Ok(())
}

/// Kinds 2 and 3: refunds the rents the payer was charged inside this
/// instruction out of the launcher's prepayment. The payer's lamports can only
/// fall here by rents pump.fun's programs and the token programs take in the
/// vault's own calls, so the refund cannot be inflated.
pub fn refund_rent<'info>(
    v: &mut Vault,
    inbox: &AccountInfo<'info>,
    payer: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    seeds: &[&[u8]],
    payer_lamports_at_entry: u64,
) -> Result<()> {
    if !v.is_custom_pair() || v.rent_prepaid_lamports == 0 {
        return Ok(());
    }
    let paid = payer_lamports_at_entry.saturating_sub(payer.lamports());
    let refund = paid.min(v.rent_prepaid_lamports);
    if refund > 0 {
        inbox_pay(inbox, payer, system_program, seeds, refund)?;
        v.rent_prepaid_lamports = sub(v.rent_prepaid_lamports, refund)?;
        emit!(RentRefunded {
            mint: v.mint,
            payer: payer.key(),
            lamports: refund,
            rent_prepaid_left: v.rent_prepaid_lamports,
        });
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// binding
// ---------------------------------------------------------------------------

pub struct BindInput<'a, 'info> {
    pub curve: &'a AccountInfo<'info>,
    pub mint: &'a AccountInfo<'info>,
    pub inbox: &'a Pubkey,
    pub quote_mint: &'a AccountInfo<'info>,
    pub quote_curve: Option<&'a AccountInfo<'info>>,
    /// None = do not check the seed range (close_unbound_vault, and the lazy
    /// binding of SOL and USDC vaults in collect / buyback_and_burn).
    pub seed_range: Option<(u64, u64)>,
    /// True for the lazy binding: a custom pair cannot bind without a range.
    pub range_required: bool,
}

pub struct Bound {
    pub curve: pump::Curve,
    pub seed: u64,
    pub grad_cap: u64,
    pub quote_decimals: u8,
    pub creator_fee_bps: u16,
}

fn coption_is_some(d: &[u8], o: usize) -> bool {
    d.get(o..o + 4).map(|t| t != [0, 0, 0, 0]).unwrap_or(true)
}

/// What a vault needs from the coin pump.fun created before it may handle
/// money for it (V2 spec 5.2).
pub fn bind_checks(v: &Vault, i: &BindInput) -> Result<Bound> {
    let curve = pump::read_curve(i.curve)?;
    require_keys_eq!(curve.creator, *i.inbox, VaultError::CreatorNotInbox);
    require!(
        !curve.is_mayhem_mode && !curve.is_cashback_coin && !curve.is_holder_reward,
        VaultError::UnsupportedCoinType
    );
    require_keys_eq!(*i.mint.owner, anchor_spl::token_2022::ID, VaultError::UnsupportedCoinType);
    require_keys_eq!(i.quote_mint.key(), v.quote_mint, VaultError::QuoteMintMismatch);

    let curve_quote = curve.quote_mint.unwrap_or_default();
    let curve_is_sol = curve_quote == WSOL_MINT || curve_quote == Pubkey::default();
    match v.quote_kind {
        QUOTE_SOL => {
            // SOL-paired curves carry wrapped SOL (older layouts: zeroes).
            require!(curve_is_sol, VaultError::QuoteMintMismatch);
        }
        QUOTE_USDC => {
            require_keys_eq!(v.quote_mint, USDC_MINT, VaultError::UnsupportedQuoteMint);
            require_keys_eq!(curve_quote, v.quote_mint, VaultError::QuoteMintMismatch);
            require_keys_eq!(*i.quote_mint.owner, anchor_spl::token::ID, VaultError::UnsupportedQuoteMint);
        }
        QUOTE_CONTROL => {
            require_keys_eq!(curve_quote, v.quote_mint, VaultError::QuoteMintMismatch);
            require_keys_eq!(*i.quote_mint.owner, anchor_spl::token::ID, VaultError::UnsupportedQuoteMint);
            let d = i.quote_mint.try_borrow_data()?;
            require!(d.len() == 82, VaultError::UnsupportedQuoteMint);
            require!(!coption_is_some(&d, 46), VaultError::UnsupportedQuoteMint);
        }
        QUOTE_PUMP_COIN => {
            require_keys_eq!(curve_quote, v.quote_mint, VaultError::QuoteMintMismatch);
            require_keys_eq!(
                *i.quote_mint.owner,
                anchor_spl::token_2022::ID,
                VaultError::UnsupportedQuoteMint
            );
            {
                let d = i.quote_mint.try_borrow_data()?;
                require!(d.len() >= 82, VaultError::UnsupportedQuoteMint);
                // no mint authority, no freeze authority
                require!(
                    !coption_is_some(&d, 0) && !coption_is_some(&d, 46),
                    VaultError::UnsupportedQuoteMint
                );
                // Token-2022 extensions: account type byte at 165, then TLV
                // entries (type u16, length u16). Only metadata pointer (18)
                // and token metadata (19) are accepted.
                if d.len() > 82 {
                    require!(d.len() > 166 && d[165] == 1, VaultError::UnsupportedQuoteMint);
                    let mut o = 166usize;
                    while o + 4 <= d.len() {
                        let ty = u16::from_le_bytes([d[o], d[o + 1]]);
                        let len = u16::from_le_bytes([d[o + 2], d[o + 3]]) as usize;
                        if ty == 0 {
                            break;
                        }
                        require!(ty == 18 || ty == 19, VaultError::UnsupportedQuoteMint);
                        o = o
                            .checked_add(4 + len)
                            .ok_or(VaultError::UnsupportedQuoteMint)?;
                    }
                }
            }
            // The quote coin must itself be a pump.fun coin paired with SOL,
            // USDC or a listed mint (one coin deep), and not mayhem mode.
            let qc_ai = i.quote_curve.ok_or(VaultError::QuoteCurveRequired)?;
            let qc = pump::read_curve(qc_ai).map_err(|_| error!(VaultError::UnsupportedQuoteMint))?;
            require!(!qc.is_mayhem_mode && qc.depth == 0, VaultError::UnsupportedQuoteMint);
        }
        _ => return err!(VaultError::UnsupportedQuoteMint),
    }

    let seed = curve.initial_virtual_quote_reserves;
    require!(seed > 0, VaultError::InvalidBondingCurve);
    if let Some((min_seed, max_seed)) = i.seed_range {
        if v.is_custom_pair() {
            // The range is mandatory and at most 1.5x wide.
            require!(
                min_seed > 0
                    && (max_seed as u128) <= (min_seed as u128) * 3 / 2,
                VaultError::SeedOutOfRange
            );
        }
        require!(min_seed <= seed && seed <= max_seed, VaultError::SeedOutOfRange);
    } else if i.range_required {
        require!(!v.is_custom_pair(), VaultError::SeedOutOfRange);
    }

    // The reading at which the curve completes: the product of the virtual
    // reserves is constant, and so is virtual_token - real_token.
    // pump.fun's migrate_v2 zeroes every reserve of the curve. A vault that
    // binds after that (nobody cranked before the coin graduated) must still
    // bind, or the coin's creator fees could never be split: the graduation
    // reading is then unknown and stored as 0. It is only needed by dev-token
    // milestones, and such a vault binds through dev_buy on a live curve.
    let vt_end = curve
        .virtual_token_reserves
        .checked_sub(curve.real_token_reserves)
        .ok_or(VaultError::InvalidBondingCurve)? as u128;
    let grad_cap = if vt_end == 0 {
        require!(curve.complete, VaultError::InvalidBondingCurve);
        0
    } else {
        let vq_end = (curve.virtual_quote_reserves as u128)
            .checked_mul(curve.virtual_token_reserves as u128)
            .ok_or(VaultError::MathOverflow)?
            / vt_end;
        u64::try_from(vq_end.checked_mul(FIXED_SUPPLY).ok_or(VaultError::MathOverflow)? / vt_end)
            .unwrap_or(u64::MAX)
    };

    if v.has_milestones {
        require!(
            (v.ms_first_threshold as u128) >= 2 * (seed as u128),
            VaultError::MilestoneBelowFloor
        );
        if v.ms_min_dev_threshold != 0 {
            require!(grad_cap != 0, VaultError::InvalidBondingCurve);
            require!(
                (v.ms_min_dev_threshold as u128) * 2 >= (grad_cap as u128) * 3,
                VaultError::DevMilestoneBelowGraduation
            );
        }
    }
    let quote_decimals = if v.is_sol() { 9 } else { mint_decimals(i.quote_mint)? };
    Ok(Bound {
        seed,
        grad_cap,
        quote_decimals,
        creator_fee_bps: u16::try_from(curve.creator_fee_bps).unwrap_or(u16::MAX),
        curve,
    })
}

/// True when the vault could still be bound to the coin at this curve (the
/// seed range aside). close_unbound_vault refuses such a vault. "Not
/// bindable" may only ever come from chain state: an account the check needs
/// and the caller left out is an error, not an answer.
pub fn bindable(v: &Vault, i: &BindInput) -> Result<bool> {
    if v.quote_kind == QUOTE_PUMP_COIN && i.quote_curve.is_none() {
        return err!(VaultError::QuoteCurveRequired);
    }
    Ok(match bind_checks(v, i) {
        // A dev-share vault binds only through dev_buy as the first trade on
        // a live curve.
        Ok(b) => !(v.dev_has_shares && (b.curve.real_quote_reserves != 0 || b.curve.complete)),
        Err(_) => false,
    })
}

/// Runs the binding check once and remembers the result. Every binding route
/// goes through here, which is also where a hold starts: its clock runs from
/// the moment the coin exists, so a launcher cannot shorten it by making the
/// vault early and the coin later.
pub fn ensure_active(v: &mut Vault, vault_key: Pubkey, now: i64, i: &BindInput) -> Result<()> {
    if v.active {
        return Ok(());
    }
    let b = bind_checks(v, i)?;
    v.active = true;
    v.seed = b.seed;
    v.grad_cap = b.grad_cap;
    v.quote_decimals = b.quote_decimals;
    v.pump_creator_fee_bps_at_launch = b.creator_fee_bps;
    emit!(VaultActivated {
        mint: v.mint,
        vault: vault_key,
        inbox: *i.inbox,
        quote_mint: v.quote_mint,
        quote_kind: v.quote_kind,
        quote_decimals: v.quote_decimals,
        seed: v.seed,
        grad_cap: v.grad_cap,
        pump_creator_fee_bps_at_launch: v.pump_creator_fee_bps_at_launch,
    });
    // F5: the hold starts now.
    if v.trial_secs > 0 {
        v.trial_state = TRIAL_RUNNING;
        v.trial_end_ts = now
            .checked_add(v.trial_secs as i64)
            .ok_or(VaultError::MathOverflow)?;
        emit!(TrialStarted {
            mint: v.mint,
            end_ts: v.trial_end_ts,
            commit_by_ts: v.trial_commit_by(),
        });
    }
    Ok(())
}

/// Latch: pump.fun has given the coin another creator or turned it into a
/// holder rewards coin. For display and for the reserve; whether pump.fun is
/// called is decided from the live `creator` field every time.
pub fn mark_detached(v: &mut Vault, now: i64, creator_now: Pubkey, is_holder_reward: bool) {
    if v.detached_at == 0 {
        v.detached_at = now;
        emit!(VaultDetached { mint: v.mint, creator_now, is_holder_reward, at: now });
    }
}

/// The curve is complete and the vault has not latched: nothing may be booked
/// under the graduated split, and nothing may be stranded (the latch can
/// always be set).
pub fn require_latched(v: &Vault, curve_ai: &AccountInfo) -> Result<()> {
    if !v.graduated {
        require!(!pump::read_curve(curve_ai)?.complete, VaultError::GraduationNotLatched);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// booking
// ---------------------------------------------------------------------------

pub struct BookFlags {
    pub pump_called: bool,
    pub via_pump_cpi: bool,
    pub via_amm_cpi: bool,
    pub curve_complete: bool,
}

/// Books whatever the vault holds above its buckets under the split of
/// `phase`. Each share is rounded down; the remainder (a few units at most)
/// stays unbooked and is part of the next call's income, so nothing is ever
/// lost or double counted. Returns what was booked.
pub fn allocate(v: &mut Vault, held_now: u64, phase: usize, now: i64, f: BookFlags) -> Result<u64> {
    // F5: a lapsed hold settles itself before anything new is booked, so this
    // income is already routed by the settled state.
    trial_tick(v, now)?;
    let fresh = held_now
        .checked_sub(v.accounted()?)
        .ok_or(VaultError::InboxUnderfunded)?;
    let split = v.splits[phase];
    let to_platform = mul_div(fresh, v.platform_fee_bps as u64, BPS_DENOMINATOR)?;
    let rest = fresh - to_platform;
    let to_buyback = mul_div(rest, split.buyback_bps as u64, BPS_DENOMINATOR)?;
    let to_holders = mul_div(rest, split.holders_bps as u64, BPS_DENOMINATOR)?;
    let creator_share = mul_div(rest, split.creator_bps as u64, BPS_DENOMINATOR)?;
    let reserve_share = mul_div(rest, split.reserve_bps as u64, BPS_DENOMINATOR)?;

    // The creator share, in one routing order (plan 4.5):
    //   (a) the hold was forfeited: all of it to buy and burn;
    //   (b) the hold is running: all of it held in the escrow bucket;
    //   (c) otherwise per team member, and a member whose claim link expired
    //       books to buy and burn instead.
    let mut to_creator: u64 = 0;
    let mut to_trial_escrow: u64 = 0;
    let mut creator_redirected: u64 = 0;
    if v.trial_forfeited() {
        creator_redirected = creator_share;
    } else if v.trial_state == TRIAL_RUNNING {
        to_trial_escrow = creator_share;
        v.trial_escrow_amount = add(v.trial_escrow_amount, creator_share)?;
    } else {
        for idx in 0..(v.team_len as usize).min(MAX_TEAM) {
            let credit = mul_div(creator_share, v.team[idx].bps as u64, BPS_DENOMINATOR)?;
            if v.held_expired & (1u8 << idx) != 0 {
                creator_redirected = add(creator_redirected, credit)?;
            } else {
                v.team_owed[idx] = add(v.team_owed[idx], credit)?;
                to_creator = add(to_creator, credit)?;
            }
        }
    }

    // F4: fired milestones release their cumulative share of every reserve
    // fee, past and future.
    let mut cum = v.reserve_cum_bps as u64;
    if v.detached_at != 0 || (v.reserve_deadline_ts != 0 && now >= v.reserve_deadline_ts) {
        cum = BPS_DENOMINATOR;
    }
    let reserve_to_buyback = mul_div(reserve_share, cum.min(BPS_DENOMINATOR), BPS_DENOMINATOR)?;
    let to_reserve = reserve_share - reserve_to_buyback;

    let booked = add(
        add(
            add(add(add(to_platform, to_buyback)?, to_holders)?, to_creator)?,
            reserve_share,
        )?,
        add(to_trial_escrow, creator_redirected)?,
    )?;
    let dust = sub(fresh, booked)?;

    v.platform_amount = add(v.platform_amount, to_platform)?;
    v.buyback_amount = add(
        add(add(v.buyback_amount, to_buyback)?, reserve_to_buyback)?,
        creator_redirected,
    )?;
    v.rewards_amount = add(v.rewards_amount, to_holders)?;
    v.reserve_amount = add(v.reserve_amount, to_reserve)?;
    v.total_reserve_booked = add(v.total_reserve_booked, reserve_share)?;
    v.total_reserve_released = add(v.total_reserve_released, reserve_to_buyback)?;
    v.total_collected = add(v.total_collected, booked)?;
    emit!(FeesCollected {
        mint: v.mint,
        quote_mint: v.quote_mint,
        amount: booked,
        to_platform,
        to_buyback,
        to_holders,
        to_creator,
        to_reserve,
        reserve_to_buyback,
        dust,
        phase: phase as u8,
        pump_called: f.pump_called,
        via_pump_cpi: f.via_pump_cpi,
        via_amm_cpi: f.via_amm_cpi,
        curve_complete: f.curve_complete,
        to_trial_escrow,
        creator_redirected,
    });
    // F1: the stall clock last, on the bucket as it now stands.
    touch_rewards_due(v, now);
    Ok(booked)
}

/// Sets the graduation latch.
pub fn latch(v: &mut Vault, now: i64, slot: u64, via: u8, booked: u64) {
    v.graduated = true;
    v.graduated_at = now;
    v.graduated_slot = slot;
    emit!(Graduated {
        mint: v.mint,
        graduated_at: now,
        slot,
        via,
        booked_under_bonding_split: booked,
    });
    // F6: mode 1's clock starts here, and only here.
    if v.dev_vest_start == DEV_VEST_FROM_GRADUATION && v.dev_buy_done {
        if let Some(start) = v.dev_clock_start() {
            let cliff_end = start.saturating_add(v.dev_cliff_secs);
            emit!(DevVestingStarted {
                mint: v.mint,
                start_ts: start,
                cliff_end_ts: cliff_end,
                vest_end_ts: cliff_end.saturating_add(v.dev_vesting_secs),
            });
        }
    }
}

/// Moves the whole reserve to the buyback bucket.
pub fn release_all_reserve(v: &mut Vault, reason: u8) -> Result<u64> {
    let amount = v.reserve_amount;
    v.reserve_cum_bps = BPS_DENOMINATOR as u16;
    v.reserve_amount = 0;
    v.buyback_amount = add(v.buyback_amount, amount)?;
    v.total_reserve_released = add(v.total_reserve_released, amount)?;
    emit!(ReserveReleased {
        mint: v.mint,
        amount,
        reason,
        reserve_cum_bps: v.reserve_cum_bps,
        reserve_left: 0,
    });
    Ok(amount)
}

// ---------------------------------------------------------------------------
// buyback bounds
// ---------------------------------------------------------------------------

/// Smallest spend worth an interval.
pub fn min_buyback_spend(v: &Vault) -> u64 {
    if v.is_sol() {
        MIN_BUYBACK_SPEND_LAMPORTS
    } else {
        (v.seed / SEED_MIN_SPEND_DIVISOR).max(1)
    }
}

/// The per-call maximum in force. Token quotes: never below seed / 3_000, so
/// a setting made before the seed was known cannot throttle the bucket.
pub fn max_buyback_spend(v: &Vault) -> u64 {
    if v.is_sol() {
        v.buyback_max_spend
    } else {
        v.buyback_max_spend.max(v.seed / SEED_MAX_SPEND_DIVISOR)
    }
}

/// The creator share the impact cap must assume (V2 spec 5.3). A sandwich's
/// creator fees are split when they are COLLECTED, not when the buyback runs:
/// while the rules can still change the authority could raise the creator
/// share between the two, so an unlocked vault is treated as if the whole
/// creator fee came back to the team. Locked: the larger share of the splits
/// those fees can still be booked under.
pub fn cap_creator_share(v: &Vault) -> u16 {
    if !v.locked {
        BPS_DENOMINATOR as u16
    } else if v.graduated {
        v.splits[1].creator_bps
    } else {
        v.splits[0].creator_bps.max(v.splits[1].creator_bps)
    }
}

/// Fee awareness (V2 spec 5.3). `fees` is pump.fun's schedule view,
/// `coin_rate` the coin's own stored creator rate (0 = schedule),
/// `creator_share_bps` the creator share of the split in force.
/// Returns (fee for the min-out floor in bps, impact cap in hundredths of a bp).
pub fn fee_awareness(fees: &pump::Fees, coin_rate: u64, creator_share_bps: u16, max_cap_bps: u64) -> (u64, u64) {
    let creator_hi = fees.creator_fee_bps.max(coin_rate);
    let creator_lo = if coin_rate == 0 {
        fees.creator_fee_bps
    } else {
        fees.creator_fee_bps.min(coin_rate)
    };
    let fee_for_floor = fees
        .lp_fee_bps
        .saturating_add(fees.protocol_fee_bps)
        .saturating_add(creator_hi);
    // Only the part of the creator fee the vault's own team cannot get back
    // counts against a sandwicher.
    let not_returned = BPS_DENOMINATOR.saturating_sub(creator_share_bps as u64);
    let fee_for_cap_centi = fees
        .protocol_fee_bps
        .saturating_mul(100)
        .saturating_add(creator_lo.saturating_mul(not_returned) / 100);
    let cap_centi = (fee_for_cap_centi / IMPACT_CAP_FEE_DIVISOR).min(max_cap_bps.saturating_mul(100));
    (fee_for_floor, cap_centi)
}

pub fn impact_cap_amount(reserves: u64, cap_centi_bps: u64) -> Result<u64> {
    mul_div(reserves, cap_centi_bps, BPS_DENOMINATOR * 100)
}

/// Quote (before fees) that buys everything the curve still has for sale.
pub fn curve_remaining_cost(c: &pump::Curve) -> Result<u64> {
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
pub fn check_min_fill(v: &Vault, spend: u64, allowed: u64) -> Result<()> {
    require!(allowed >= min_buyback_spend(v), VaultError::BuybackUnavailable);
    let min_spend = mul_div(allowed, MIN_BUYBACK_FILL_BPS, BPS_DENOMINATOR)?;
    require!(spend >= min_spend, VaultError::SpendBelowMinimum);
    Ok(())
}

/// Reads the curve and rejects what the vault cannot trade on.
pub fn checked_curve(ai: &AccountInfo) -> Result<pump::Curve> {
    let curve = pump::read_curve(ai)?;
    require!(!curve.complete, VaultError::CurveComplete);
    require!(
        curve.virtual_quote_reserves > 0 && curve.virtual_token_reserves > 0,
        VaultError::InvalidBondingCurve
    );
    Ok(curve)
}

/// Limits shared by both buyback paths, checked before any money moves.
pub fn check_buyback_limits(v: &Vault, now: i64, spend: u64) -> Result<()> {
    require!(spend > 0, VaultError::ZeroSpend);
    require!(v.buyback_amount >= min_buyback_spend(v), VaultError::BucketBelowMinimum);
    require!(spend <= max_buyback_spend(v), VaultError::SpendAboveMax);
    require!(spend <= v.buyback_amount, VaultError::SpendAboveBucket);
    require!(
        now.checked_sub(v.last_buyback_ts).ok_or(VaultError::MathOverflow)?
            >= v.buyback_min_interval_secs,
        VaultError::BuybackTooSoon
    );
    Ok(())
}

/// Lowest `min_tokens_out` the vault accepts for spending `spend`: the
/// constant-product quote at the current reserves, reduced by the trade fee
/// (`fee_bps`) and then by the vault's `slippage_bps`.
pub fn min_out_floor(token_reserves: u64, quote_reserves: u64, spend: u64, fee_bps: u64, slippage_bps: u16) -> Result<u64> {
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
    let floor = quote.checked_mul(keep).ok_or(VaultError::MathOverflow)? / (BPS_DENOMINATOR as u128);
    u64::try_from(floor).map_err(|_| error!(VaultError::MathOverflow))
}

/// The signer lends the inbox the rent cushion for a pump.fun trade.
pub fn lend_cushion<'info>(
    from: &AccountInfo<'info>,
    inbox: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
) -> Result<()> {
    system_program::transfer(
        CpiContext::new(
            system_program.clone(),
            system_program::Transfer { from: from.clone(), to: inbox.clone() },
        ),
        RENT_CUSHION_LAMPORTS,
    )
}

/// SOL coin: returns the cushion to the lender, minus whatever the trade cost
/// above `spend` (rent pump.fun charged the buyer). Result: (lamports to debit
/// from the bucket, rent the lender paid). The bucket never pays more than
/// `spend`, and less if pump.fun left part of the budget unspent.
pub fn settle_sol<'info>(
    inbox: &AccountInfo<'info>,
    lender: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    seeds: &[&[u8]],
    before: u64,
    spend: u64,
) -> Result<(u64, u64)> {
    let cost = before
        .checked_add(RENT_CUSHION_LAMPORTS)
        .and_then(|v| v.checked_sub(inbox.lamports()))
        .ok_or(VaultError::MathOverflow)?;
    let (debit, rent) = if cost > spend { (spend, cost - spend) } else { (cost, 0) };
    let refund = RENT_CUSHION_LAMPORTS
        .checked_sub(rent)
        .ok_or(VaultError::RentAboveCushion)?;
    if refund > 0 {
        inbox_pay(inbox, lender, system_program, seeds, refund)?;
    }
    Ok((debit, rent))
}

/// Token quote: the inbox's lamports must end where they started, so the
/// rent pump.fun charged the buyer comes out of the cushion. The bucket is
/// debited by the fall of the inbox quote account, never by more than `spend`.
/// Result: (quote units to debit, rent the lender paid).
#[allow(clippy::too_many_arguments)]
pub fn settle_token<'info>(
    inbox: &AccountInfo<'info>,
    inbox_quote: &AccountInfo<'info>,
    lender: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    seeds: &[&[u8]],
    lamports_before: u64,
    quote_before: u64,
    spend: u64,
) -> Result<(u64, u64)> {
    let rent = lamports_before
        .checked_add(RENT_CUSHION_LAMPORTS)
        .ok_or(VaultError::MathOverflow)?
        .saturating_sub(inbox.lamports());
    let refund = RENT_CUSHION_LAMPORTS
        .checked_sub(rent)
        .ok_or(VaultError::RentAboveCushion)?;
    if refund > 0 {
        inbox_pay(inbox, lender, system_program, seeds, refund)?;
    }
    let spent = quote_before.saturating_sub(pump::token_account_amount(inbox_quote)?);
    require!(spent <= spend, VaultError::BucketExceeded);
    Ok((spent, rent))
}

// ---------------------------------------------------------------------------
// market reading
// ---------------------------------------------------------------------------

/// price x the fixed 1e15 supply, saturated to u64.
pub fn reading(quote_reserves: u64, token_reserves: u64) -> Result<u64> {
    require!(token_reserves > 0, VaultError::MarketUnavailable);
    let v = (quote_reserves as u128)
        .checked_mul(FIXED_SUPPLY)
        .ok_or(VaultError::MathOverflow)?
        / (token_reserves as u128);
    Ok(u64::try_from(v).unwrap_or(u64::MAX))
}

pub struct PoolState {
    pub pool: pump::Pool,
    pub base_reserves: u64,
    /// Pool quote account + the signed virtual part.
    pub quote_reserves: u64,
}

/// Reads the coin's canonical PumpSwap pool and its reserves.
pub fn read_pool_state<'info>(
    v: &Vault,
    pool_ai: &AccountInfo<'info>,
    base_ai: &AccountInfo<'info>,
    quote_ai: &AccountInfo<'info>,
) -> Result<PoolState> {
    require_keys_eq!(
        pool_ai.key(),
        pump::canonical_pool(&v.mint, &v.quote_mint),
        VaultError::InvalidPool
    );
    let pool = pump::read_pool(pool_ai)?;
    require_keys_eq!(pool.base_mint, v.mint, VaultError::InvalidPool);
    require_keys_eq!(pool.quote_mint, v.quote_mint, VaultError::UnsupportedQuoteMint);
    require_keys_eq!(pool.pool_base_token_account, base_ai.key(), VaultError::InvalidPool);
    require_keys_eq!(pool.pool_quote_token_account, quote_ai.key(), VaultError::InvalidPool);
    let base_reserves = pump::token_account_amount(base_ai)?;
    let quote_vault = pump::token_account_amount(quote_ai)?;
    let quote_reserves = u64::try_from(
        (quote_vault as i128)
            .checked_add(pool.virtual_quote_reserves)
            .ok_or(VaultError::MathOverflow)?,
    )
    .map_err(|_| error!(VaultError::InvalidPool))?;
    require!(base_reserves > 0 && quote_reserves > 0, VaultError::InvalidPool);
    Ok(PoolState { pool, base_reserves, quote_reserves })
}

// ---------------------------------------------------------------------------
// merkle
// ---------------------------------------------------------------------------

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

/// Shared by claim_reward, claim_reward_token and claim_dev_tokens: checks the
/// window, the leaf and the proof and marks the leaf claimed.
pub fn consume_leaf(
    e: &mut RewardEpoch,
    epoch_key: &Pubkey,
    asset: u8,
    now: i64,
    index: u32,
    holder: &Pubkey,
    amount: u64,
    proof: &[[u8; 32]],
) -> Result<()> {
    require!(e.asset == asset, VaultError::WrongEpochAsset);
    require!(now >= e.claim_start, VaultError::ClaimNotOpen);
    require!(now < e.expires_at, VaultError::EpochExpired);
    if asset == ASSET_COIN {
        require!(amount >= e.min_leaf_amount, VaultError::DevLeafBelowMinimum);
    } else {
        require!(amount >= e.min_leaf_amount, VaultError::LeafBelowMinimum);
    }
    require!(index < e.num_leaves, VaultError::InvalidLeafIndex);
    require!(!e.is_claimed(index), VaultError::AlreadyClaimed);
    require!(proof.len() <= MAX_PROOF_LEN, VaultError::InvalidProof);
    let leaf = reward_leaf(epoch_key, index, holder, amount);
    require!(verify_proof(proof, &e.merkle_root, leaf), VaultError::InvalidProof);
    let claimed = add(e.claimed_amount, amount)?;
    require!(claimed <= e.total_amount, VaultError::EpochOverdrawn);
    e.claimed_amount = claimed;
    e.claimed_count = e.claimed_count.checked_add(1).ok_or(VaultError::MathOverflow)?;
    e.set_claimed(index);
    Ok(())
}

/// Fills a freshly created epoch account.
#[allow(clippy::too_many_arguments)]
pub fn fill_epoch(
    e: &mut RewardEpoch,
    vault: Pubkey,
    epoch_id: u64,
    merkle_root: [u8; 32],
    total: u64,
    num_leaves: u32,
    now: i64,
    claim_window_secs: i64,
    min_leaf: u64,
    payer: Pubkey,
    bump: u8,
    asset: u8,
    commitment: [u8; 32],
    weighting: u8,
    milestone_index: u8,
) -> Result<()> {
    e.vault = vault;
    e.epoch_id = epoch_id;
    e.merkle_root = merkle_root;
    e.total_amount = total;
    e.claimed_amount = 0;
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
    e.min_leaf_amount = min_leaf;
    e.payer = payer;
    e.bump = bump;
    e.asset = asset;
    e.commitment = commitment;
    e.weighting = weighting;
    e.milestone_index = milestone_index;
    e.claimed_bitmap = vec![0u8; (num_leaves as usize).div_ceil(8)];
    Ok(())
}

pub fn check_claim_window(platform: &Platform, claim_window_secs: i64) -> Result<()> {
    require!(
        claim_window_secs > 0 && claim_window_secs <= MAX_CLAIM_WINDOW_SECS,
        VaultError::InvalidEpochParams
    );
    require!(
        claim_window_secs >= platform.min_claim_window_secs.max(MIN_CLAIM_WINDOW_SECS),
        VaultError::ClaimWindowTooShort
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::blank_vault;

    fn info<'a>(key: &'a Pubkey, owner: &'a Pubkey, lamports: &'a mut u64, data: &'a mut [u8]) -> AccountInfo<'a> {
        AccountInfo::new(key, false, false, lamports, data, owner, false, 0)
    }

    /// A vault with the version 2 shape of a plain SOL coin: one split, one
    /// team member at 100 percent, and every version 3 byte zero.
    fn v2_vault(creator_bps: u16) -> Vault {
        let mut v = blank_vault();
        v.mint = Pubkey::new_unique();
        v.quote_kind = QUOTE_SOL;
        let s = Split {
            buyback_bps: 5_000,
            holders_bps: 3_000,
            creator_bps,
            reserve_bps: BPS_DENOMINATOR as u16 - 8_000 - creator_bps,
        };
        v.splits = [s, s];
        v.team[0] = TeamMember { wallet: Pubkey::new_unique(), bps: BPS_DENOMINATOR as u16 };
        v.team_len = 1;
        v.platform_fee_bps = 100;
        v
    }

    fn flags() -> BookFlags {
        BookFlags {
            pump_called: false,
            via_pump_cpi: false,
            via_amm_cpi: false,
            curve_complete: false,
        }
    }

    // ---- is_ours ---------------------------------------------------------

    /// R1 of the plan's rule 9: lamports and an empty data buffer never decide
    /// whether one of our accounts exists. A system-owned address someone
    /// pre-funded is not ours, however much sits on it.
    #[test]
    fn is_ours_ignores_lamports() {
        let key = Pubkey::new_unique();
        let system = anchor_lang::system_program::ID;
        let ours = crate::ID;

        // a system account with plenty of lamports and no data: not ours
        let mut lamports = 100_000_000u64;
        let mut data: Vec<u8> = vec![];
        assert!(!is_ours::<HeldShare>(&info(&key, &system, &mut lamports, &mut data)));
        // a system account someone wrote a copy of our discriminator into
        let mut data = HeldShare::DISCRIMINATOR.to_vec();
        assert!(!is_ours::<HeldShare>(&info(&key, &system, &mut lamports, &mut data)));
        // ours, with the right discriminator
        let mut data = vec![0u8; 8 + HeldShare::INIT_SPACE];
        data[..8].copy_from_slice(HeldShare::DISCRIMINATOR);
        assert!(is_ours::<HeldShare>(&info(&key, &ours, &mut lamports, &mut data)));
        // ours, but holding another account type
        assert!(!is_ours::<Vault>(&info(&key, &ours, &mut lamports, &mut data)));
        // ours, zero lamports and no data (closed or never created)
        let mut zero = 0u64;
        let mut empty: Vec<u8> = vec![];
        assert!(!is_ours::<HeldShare>(&info(&key, &ours, &mut zero, &mut empty)));
        // ours, truncated to fewer bytes than a discriminator
        let mut short = vec![0u8; 4];
        assert!(!is_ours::<HeldShare>(&info(&key, &ours, &mut zero, &mut short)));
    }

    #[test]
    fn reserved_addresses_are_the_canonical_pdas() {
        let mint = Pubkey::new_unique();
        let r = reserved_addresses(&mint);
        assert_eq!(
            r.milestones,
            Pubkey::find_program_address(&[MILESTONES_SEED, mint.as_ref()], &crate::ID).0
        );
        assert_eq!(
            r.dev_lock,
            Pubkey::find_program_address(&[DEV_LOCK_SEED, mint.as_ref()], &crate::ID).0
        );
        for slot in 0..MAX_TEAM {
            assert_eq!(
                r.held[slot],
                Pubkey::find_program_address(&[HELD_SEED, mint.as_ref(), &[slot as u8]], &crate::ID).0
            );
        }
        // all eight slots are different addresses, and none is the milestones
        // or the dev lock account
        for a in 0..MAX_TEAM {
            assert_ne!(r.held[a], r.milestones);
            assert_ne!(r.held[a], r.dev_lock);
            for b in 0..a {
                assert_ne!(r.held[a], r.held[b]);
            }
        }
        // the mint is part of every address
        let other = reserved_addresses(&Pubkey::new_unique());
        assert_ne!(r.held[0], other.held[0]);
    }

    // ---- F1: the stall clock ---------------------------------------------

    #[test]
    fn stall_floor_for_each_quote() {
        let mut v = blank_vault();
        v.quote_kind = QUOTE_SOL;
        assert_eq!(rewards_stall_floor(&v), REWARDS_STALL_FLOOR_LAMPORTS);
        // a token quote scales with the curve's seed, and never reaches 0
        v.quote_kind = QUOTE_USDC;
        v.seed = 600_000;
        assert_eq!(rewards_stall_floor(&v), 1_000);
        v.seed = 600;
        assert_eq!(rewards_stall_floor(&v), 1);
        v.seed = 599;
        assert_eq!(rewards_stall_floor(&v), 1);
        v.seed = 0;
        assert_eq!(rewards_stall_floor(&v), 1);
    }

    #[test]
    fn touch_rewards_due_starts_the_clock_once() {
        let mut v = blank_vault();
        v.quote_kind = QUOTE_SOL;

        // rule off: no clock, whatever the bucket holds
        v.rewards_amount = REWARDS_STALL_FLOOR_LAMPORTS * 10;
        touch_rewards_due(&mut v, 100);
        assert_eq!(v.rewards_due_since, 0);

        // rule on, bucket under the floor: still no clock
        v.rewards_stall_secs = MIN_REWARDS_STALL_SECS;
        v.rewards_amount = REWARDS_STALL_FLOOR_LAMPORTS - 1;
        touch_rewards_due(&mut v, 100);
        assert_eq!(v.rewards_due_since, 0);

        // at the floor: the clock starts
        v.rewards_amount = REWARDS_STALL_FLOOR_LAMPORTS;
        touch_rewards_due(&mut v, 100);
        assert_eq!(v.rewards_due_since, 100);

        // more income never moves a running clock forward
        v.rewards_amount += 1_000;
        touch_rewards_due(&mut v, 5_000);
        assert_eq!(v.rewards_due_since, 100);

        // falling under the floor clears it
        v.rewards_amount = 1;
        touch_rewards_due(&mut v, 6_000);
        assert_eq!(v.rewards_due_since, 0);

        // switching the rule off clears it too
        v.rewards_amount = REWARDS_STALL_FLOOR_LAMPORTS;
        touch_rewards_due(&mut v, 7_000);
        assert_eq!(v.rewards_due_since, 7_000);
        v.rewards_stall_secs = 0;
        touch_rewards_due(&mut v, 8_000);
        assert_eq!(v.rewards_due_since, 0);
    }

    /// The 10 percent rule: a real round restarts the clock, a dust round does
    /// not, so an operator cannot keep the fallback shut with crumbs.
    #[test]
    fn only_a_tenth_of_the_bucket_resets_the_clock() {
        assert!(stall_reset_by_round(1_000, 100));
        assert!(stall_reset_by_round(1_000, 101));
        assert!(!stall_reset_by_round(1_000, 99));
        assert!(!stall_reset_by_round(1_000, 1));
        assert!(!stall_reset_by_round(1_000, 0));
        // the division rounds down, so a round at the boundary counts
        assert!(stall_reset_by_round(109, 10));
        assert!(!stall_reset_by_round(110, 10));
        // an empty bucket: any round counts (nothing is being held back)
        assert!(stall_reset_by_round(0, 0));
        // no overflow at the top
        assert!(stall_reset_by_round(u64::MAX, u64::MAX / 10));
    }

    // ---- allocate --------------------------------------------------------

    /// R-COEX: with every version 3 byte zero, `allocate` books exactly what
    /// version 2 booked. The expected figures are computed here from version
    /// 2's own formula, over a sweep of incomes and splits.
    #[test]
    fn allocate_with_zero_v3_bytes_equals_v2() {
        for creator_bps in [0u16, 1, 2_000, 1_999, 10_000 - 8_000] {
            for fresh in [0u64, 1, 2, 7, 999, 1_000, 123_456, 10_000_001, u32::MAX as u64] {
                let mut v = v2_vault(creator_bps);
                let before = v.accounted().unwrap();
                let booked = allocate(&mut v, before + fresh, 0, 1_000, flags()).unwrap();

                // version 2's formula, independently
                let to_platform = fresh * 100 / 10_000;
                let rest = fresh - to_platform;
                let to_buyback = rest * 5_000 / 10_000;
                let to_holders = rest * 3_000 / 10_000;
                let creator_share = rest * creator_bps as u64 / 10_000;
                let reserve_share = rest * (10_000 - 8_000 - creator_bps as u64) / 10_000;
                let expect_booked = to_platform + to_buyback + to_holders + creator_share + reserve_share;

                assert_eq!(booked, expect_booked, "fresh {fresh} creator {creator_bps}");
                assert_eq!(v.platform_amount, to_platform);
                // nothing fired, so the whole reserve share is reserved
                assert_eq!(v.buyback_amount, to_buyback);
                assert_eq!(v.rewards_amount, to_holders);
                assert_eq!(v.reserve_amount, reserve_share);
                assert_eq!(v.team_owed[0], creator_share);
                assert_eq!(v.total_collected, expect_booked);
                // version 3's own state stays untouched
                assert_eq!(v.trial_escrow_amount, 0);
                assert_eq!(v.trial_state, TRIAL_OFF);
                assert_eq!(v.rewards_due_since, 0);
                // conservation: the buckets grew by exactly what was booked,
                // and the remainder is still unbooked income
                assert_eq!(v.accounted().unwrap(), before + expect_booked);
                assert!(fresh - expect_booked < 8, "dust must stay tiny");
            }
        }
    }

    /// F5: while the hold runs the creator share is held; when it is forfeited
    /// it goes to buy and burn. Nothing is created or lost on either route.
    #[test]
    fn trial_routing_and_conservation() {
        let fresh = 1_000_000u64;
        let to_platform = fresh * 100 / 10_000;
        let rest = fresh - to_platform;
        let creator_share = rest * 2_000 / 10_000;
        let to_buyback = rest * 5_000 / 10_000;

        // running: into the escrow, nothing to the team
        let mut v = v2_vault(2_000);
        v.trial_secs = MIN_TRIAL_SECS;
        v.trial_state = TRIAL_RUNNING;
        v.trial_end_ts = 1_000_000;
        let booked = allocate(&mut v, fresh, 0, 1_000, flags()).unwrap();
        assert_eq!(v.trial_escrow_amount, creator_share);
        assert_eq!(v.team_owed[0], 0);
        assert_eq!(v.buyback_amount, to_buyback);
        assert_eq!(v.accounted().unwrap(), booked);

        // forfeited (walked away or lapsed): to buy and burn
        for state in [TRIAL_WALKED, TRIAL_LAPSED] {
            let mut v = v2_vault(2_000);
            v.trial_secs = MIN_TRIAL_SECS;
            v.trial_state = state;
            let booked = allocate(&mut v, fresh, 0, 1_000, flags()).unwrap();
            assert_eq!(v.team_owed[0], 0);
            assert_eq!(v.trial_escrow_amount, 0);
            assert_eq!(v.buyback_amount, to_buyback + creator_share);
            assert_eq!(v.accounted().unwrap(), booked);
        }

        // collected: back to the ordinary per-member route
        let mut v = v2_vault(2_000);
        v.trial_secs = MIN_TRIAL_SECS;
        v.trial_state = TRIAL_COLLECTED;
        allocate(&mut v, fresh, 0, 1_000, flags()).unwrap();
        assert_eq!(v.team_owed[0], creator_share);
        assert_eq!(v.trial_escrow_amount, 0);
    }

    /// A hold whose collect window has passed settles itself inside the next
    /// booking: no crank is needed and nobody can hold it back.
    #[test]
    fn trial_tick_settles_a_lapsed_hold_inside_allocate() {
        let running = || {
            let mut v = v2_vault(2_000);
            v.trial_secs = MIN_TRIAL_SECS;
            v.trial_state = TRIAL_RUNNING;
            v.trial_end_ts = 1_000;
            v.trial_escrow_amount = 500;
            v
        };
        let mut v = running();
        let commit_by = v.trial_commit_by();

        // one second before the window closes: still running
        let mut early = running();
        allocate(&mut early, 500 + 1_000_000, 0, commit_by - 1, flags()).unwrap();
        assert_eq!(early.trial_state, TRIAL_RUNNING);
        assert!(early.trial_escrow_amount > 500);
        assert!(!early.locked);

        // at the moment it closes: forfeited, the escrow is in the buyback
        // bucket, the rules are locked, and this income is routed as forfeited
        allocate(&mut v, 500 + 1_000_000, 0, commit_by, flags()).unwrap();
        assert_eq!(v.trial_state, TRIAL_LAPSED);
        assert_eq!(v.trial_escrow_amount, 0);
        assert!(v.locked);
        let to_platform = 1_000_000 * 100 / 10_000;
        let rest = 1_000_000 - to_platform;
        assert_eq!(
            v.buyback_amount,
            500 + rest * 5_000 / 10_000 + rest * 2_000 / 10_000
        );
        assert_eq!(v.team_owed[0], 0);
    }

    /// F7: a slot whose claim link expired books to buy and burn from then on,
    /// and only that slot does.
    #[test]
    fn held_expired_routing() {
        let fresh = 1_000_000u64;
        let to_platform = fresh * 100 / 10_000;
        let rest = fresh - to_platform;
        let creator_share = rest * 2_000 / 10_000;

        let mut v = v2_vault(2_000);
        v.team[0].bps = 6_000;
        v.team[1] = TeamMember { wallet: Pubkey::new_unique(), bps: 4_000 };
        v.team_len = 2;
        // slot 1's link expired
        v.held_expired = 1 << 1;
        let booked = allocate(&mut v, fresh, 0, 1_000, flags()).unwrap();
        let slot0 = creator_share * 6_000 / 10_000;
        let slot1 = creator_share * 4_000 / 10_000;
        assert_eq!(v.team_owed[0], slot0);
        assert_eq!(v.team_owed[1], 0);
        assert_eq!(v.buyback_amount, rest * 5_000 / 10_000 + slot1);
        assert_eq!(v.accounted().unwrap(), booked);

        // a bit set for a slot the team does not have changes nothing
        let mut v = v2_vault(2_000);
        v.held_expired = 1 << 7;
        allocate(&mut v, fresh, 0, 1_000, flags()).unwrap();
        assert_eq!(v.team_owed[0], creator_share);
    }

    /// The stall clock is touched at the end of every booking, on the bucket
    /// as it then stands.
    #[test]
    fn allocate_touches_the_stall_clock() {
        let mut v = v2_vault(2_000);
        v.rewards_stall_secs = MIN_REWARDS_STALL_SECS;
        // a small income leaves the holder bucket under the floor
        allocate(&mut v, 1_000, 0, 4_242, flags()).unwrap();
        assert!(v.rewards_amount < REWARDS_STALL_FLOOR_LAMPORTS);
        assert_eq!(v.rewards_due_since, 0);
        // a large one puts it over, and the clock starts at that booking
        let held = v.accounted().unwrap() + 10 * REWARDS_STALL_FLOOR_LAMPORTS;
        allocate(&mut v, held, 0, 9_999, flags()).unwrap();
        assert!(v.rewards_amount >= REWARDS_STALL_FLOOR_LAMPORTS);
        assert_eq!(v.rewards_due_since, 9_999);
    }

    /// Forfeiting moves money between two buckets and locks the rules; it
    /// never changes what the vault is accounted for in total.
    #[test]
    fn forfeit_conserves_and_locks() {
        let mut v = v2_vault(2_000);
        v.trial_state = TRIAL_RUNNING;
        v.trial_escrow_amount = 777;
        v.buyback_amount = 23;
        let before = v.accounted().unwrap();
        forfeit(&mut v, 5, FORFEIT_WALKED).unwrap();
        assert_eq!(v.trial_state, TRIAL_WALKED);
        assert_eq!(v.trial_escrow_amount, 0);
        assert_eq!(v.buyback_amount, 800);
        assert_eq!(v.accounted().unwrap(), before);
        assert!(v.locked);
    }
}
