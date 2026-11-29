//! F7: a team share held for a claim link.
//!
//! The HeldShare account's own address sits in `Vault.team[slot].wallet` until
//! the one-off key inside the link points the slot at a real wallet. Money
//! never leaves the vault for a second escrow: it is credited to the slot as
//! usual and simply cannot be paid out while the share is open.
//!
//! The link's key is random and shown once. Nothing here derives a key from a
//! wallet signature, so one leaked signature can never open another slot, and
//! the site cannot show a link again.
use anchor_lang::prelude::*;

use crate::constants::*;
use crate::ctx::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::state::*;
use crate::util::*;

/// Launcher and the coin's mint keypair, BEFORE the vault exists. That order
/// is the guarantee: a share can never be registered for a coin that already
/// trades, and `init_vault` is the only thing that can put it on a team.
pub fn register_held_share(
    ctx: Context<RegisterHeldShare>,
    slot: u8,
    claim_key: Pubkey,
    deadline_ts: i64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    // "The vault does not exist" is never lamports or an empty data buffer:
    // a stranger could pre-fund the address.
    require!(
        !is_ours::<Vault>(&ctx.accounts.vault.to_account_info()),
        VaultError::VaultAlreadyExists
    );
    require!((slot as usize) < MAX_TEAM, VaultError::InvalidHeldShare);
    require_keys_neq!(claim_key, Pubkey::default(), VaultError::InvalidHeldShare);
    let lo = now.checked_add(MIN_HELD_DEADLINE_SECS).ok_or(VaultError::MathOverflow)?;
    let hi = now.checked_add(MAX_HELD_DEADLINE_SECS).ok_or(VaultError::MathOverflow)?;
    require!(
        deadline_ts >= lo && deadline_ts <= hi,
        VaultError::InvalidHeldDeadline
    );

    let held_key = ctx.accounts.held_share.key();
    let mint = ctx.accounts.mint.key();
    let vault = ctx.accounts.vault.key();
    let hs = &mut ctx.accounts.held_share;
    hs.vault = vault;
    hs.mint = mint;
    hs.payer = ctx.accounts.payer.key();
    hs.claim_key = claim_key;
    hs.wallet = Pubkey::default();
    hs.slot = slot;
    hs.bump = ctx.bumps.held_share;
    hs.kind = HELD_KIND_LINK;
    hs.status = HELD_STATUS_OPEN;
    hs.deadline_ts = deadline_ts;
    hs.created_at = now;
    hs.claimed_at = 0;
    hs._reserved = [0; 64];
    emit!(HeldShareRegistered {
        mint,
        slot,
        held_share: held_key,
        claim_key,
        deadline_ts,
    });
    Ok(())
}

/// The claim key points the slot at a wallet. Once, and only while the link is
/// open and inside its deadline. The wallet is part of the message the key
/// signs, so the transaction cannot be re-pointed in flight.
pub fn claim_held_share(ctx: Context<ClaimHeldShare>, slot: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let held_key = ctx.accounts.held_share.key();
    let vault_key = ctx.accounts.vault.key();
    let new_wallet = ctx.accounts.new_wallet.key();
    let idx = slot as usize;
    {
        let v = &ctx.accounts.vault;
        let hs = &ctx.accounts.held_share;
        require!(idx < (v.team_len as usize).min(MAX_TEAM), VaultError::InvalidHeldShare);
        require_keys_eq!(hs.vault, vault_key, VaultError::InvalidHeldShare);
        require_keys_eq!(v.team[idx].wallet, held_key, VaultError::InvalidHeldShare);
        require!(hs.status == HELD_STATUS_OPEN, VaultError::HeldShareNotOpen);
        require!(now < hs.deadline_ts, VaultError::HeldDeadlinePassed);
        require_keys_eq!(ctx.accounts.claim_key.key(), hs.claim_key, VaultError::WrongClaimKey);

        // The new wallet must pass the same rules as any team wallet. An
        // account of ours is refused outright, and the mint-keyed addresses of
        // ours are refused even when nobody has created them yet, so a
        // pre-funded address cannot slip through.
        require_keys_neq!(*ctx.accounts.new_wallet.owner, crate::ID, VaultError::InvalidTeamWallet);
        require!(
            new_wallet != Pubkey::default() && !ctx.accounts.new_wallet.executable,
            VaultError::InvalidTeam
        );
        let inbox = Pubkey::create_program_address(
            &[INBOX_SEED, v.mint.as_ref(), &[v.inbox_bump]],
            &crate::ID,
        )
        .map_err(|_| error!(VaultError::InvalidAddress))?;
        require!(
            new_wallet != inbox && new_wallet != vault_key && new_wallet != v.mint,
            VaultError::InvalidTeam
        );
        let reserved = reserved_addresses(&v.mint);
        require!(
            new_wallet != reserved.milestones && new_wallet != reserved.dev_lock,
            VaultError::InvalidTeamWallet
        );
        for h in reserved.held.iter() {
            require_keys_neq!(new_wallet, *h, VaultError::InvalidTeamWallet);
        }
        for other in 0..(v.team_len as usize).min(MAX_TEAM) {
            require!(other == idx || v.team[other].wallet != new_wallet, VaultError::InvalidTeam);
        }
    }

    let hs = &mut ctx.accounts.held_share;
    hs.wallet = new_wallet;
    hs.status = HELD_STATUS_CLAIMED;
    hs.claimed_at = now;
    let v = &mut ctx.accounts.vault;
    v.team[idx].wallet = new_wallet;
    emit!(HeldShareClaimed { mint: v.mint, slot, wallet: new_wallet });
    Ok(())
}

/// Permissionless once the deadline has passed. What the slot was credited
/// goes to buy and burn, and every later credit goes there too: the slot keeps
/// its HeldShare address for good, with its `held_expired` bit set.
pub fn expire_held_share(ctx: Context<ExpireHeldShare>, slot: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let held_key = ctx.accounts.held_share.key();
    let vault_key = ctx.accounts.vault.key();
    let idx = slot as usize;
    {
        let v = &ctx.accounts.vault;
        let hs = &ctx.accounts.held_share;
        require!(idx < (v.team_len as usize).min(MAX_TEAM), VaultError::InvalidHeldShare);
        require_keys_eq!(hs.vault, vault_key, VaultError::InvalidHeldShare);
        require_keys_eq!(v.team[idx].wallet, held_key, VaultError::InvalidHeldShare);
        require!(hs.status == HELD_STATUS_OPEN, VaultError::HeldShareNotOpen);
        require!(now >= hs.deadline_ts, VaultError::HeldShareNotExpired);
    }
    ctx.accounts.held_share.status = HELD_STATUS_EXPIRED;
    let v = &mut ctx.accounts.vault;
    let moved = v.team_owed[idx];
    v.team_owed[idx] = 0;
    v.buyback_amount = add(v.buyback_amount, moved)?;
    v.held_expired |= 1u8 << idx;
    // A move between two buckets leaves accounted() unchanged, so no transfer
    // and no solvency check are needed.
    emit!(HeldShareExpired { mint: v.mint, slot, moved });
    Ok(())
}

/// The payer takes the rent back from a share nobody is using: the launch was
/// abandoned (no vault), or the share has been claimed or has expired. While a
/// vault exists the address can never be registered again, because
/// `register_held_share` refuses a coin that already has one.
pub fn close_held_share(ctx: Context<CloseHeldShare>, slot: u8) -> Result<()> {
    let hs = &ctx.accounts.held_share;
    require!(hs.slot == slot, VaultError::InvalidHeldShare);
    let vault_exists = is_ours::<Vault>(&ctx.accounts.vault.to_account_info());
    require!(
        !vault_exists || hs.status == HELD_STATUS_CLAIMED || hs.status == HELD_STATUS_EXPIRED,
        VaultError::HeldShareNotClaimed
    );
    emit!(HeldShareClosed { mint: hs.mint, slot });
    Ok(())
}
