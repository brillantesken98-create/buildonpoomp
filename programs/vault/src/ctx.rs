//! Account lists of every instruction. Optional accounts (`Option<..>`) are
//! passed as the program id when unused, which is what Anchor clients do for
//! `null`.
use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Token};
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::constants::*;
use crate::errors::VaultError;
use crate::pump;
use crate::state::*;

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

/// Remaining accounts: the team wallets, in order.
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
    /// CHECK: pump.fun bonding curve address of the mint. It must not exist
    /// yet: a vault is made before pump.fun creates the coin, never after.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, mint.key().as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
    /// Created only when the launch has a milestone table.
    #[account(
        init,
        payer = launcher,
        space = 8 + Milestones::INIT_SPACE,
        seeds = [MILESTONES_SEED, mint.key().as_ref()],
        bump
    )]
    pub milestones: Option<Box<Account<'info, Milestones>>>,
    /// CHECK: wrapped SOL for a SOL coin; otherwise the quote token's mint
    /// (kind and contents are checked here and again at binding).
    pub quote_mint: UncheckedAccount<'info>,
    /// Token quote only.
    pub quote_token_program: Option<Interface<'info, TokenInterface>>,
    /// CHECK: token quote only: the inbox's associated token account for the
    /// quote mint; address checked, created here.
    #[account(mut)]
    pub inbox_quote_account: Option<UncheckedAccount<'info>>,
    /// CHECK: token quote with a dev buy only: the deposit's source; the token
    /// program checks that the launcher may spend it.
    #[account(mut)]
    pub launcher_quote_account: Option<UncheckedAccount<'info>>,
    pub associated_token_program: Option<Program<'info, AssociatedToken>>,
    pub system_program: Program<'info, System>,
}

/// Remaining accounts (update_rules only): the team wallets, in order.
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
    /// CHECK: the vault's quote mint; contents checked at binding.
    #[account(address = vault.quote_mint @ VaultError::QuoteMintMismatch)]
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: quote kind 3 only: pump.fun bonding curve of the quote coin.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.quote_mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub quote_bonding_curve: Option<UncheckedAccount<'info>>,
    /// Custom pairs (quote kinds 2 and 3) only: the vault authority must sign,
    /// because the seed range it passes is its own protection.
    pub authority: Option<Signer<'info>>,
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
    /// CHECK: the vault's quote mint.
    #[account(address = vault.quote_mint @ VaultError::QuoteMintMismatch)]
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: quote kind 3 only: pump.fun bonding curve of the quote coin.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.quote_mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub quote_bonding_curve: Option<UncheckedAccount<'info>>,
    /// Required when the vault has a milestone table; closed with the vault.
    #[account(
        mut,
        close = authority,
        seeds = [MILESTONES_SEED, vault.mint.as_ref()],
        bump = milestones.bump
    )]
    pub milestones: Option<Box<Account<'info, Milestones>>>,
    /// CHECK: token quote only: the inbox quote account (address checked); emptied and closed.
    #[account(mut)]
    pub inbox_quote_account: Option<UncheckedAccount<'info>>,
    /// CHECK: token quote only: where the deposit goes back; the authority signs.
    #[account(mut)]
    pub authority_quote_account: Option<UncheckedAccount<'info>>,
    pub quote_token_program: Option<Interface<'info, TokenInterface>>,
    pub system_program: Program<'info, System>,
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
    /// CHECK: the vault's quote mint (wrapped SOL for a SOL coin).
    #[account(address = vault.quote_mint @ VaultError::UnsupportedQuoteMint)]
    pub quote_mint: UncheckedAccount<'info>,
    #[account(address = vault.quote_token_program @ VaultError::WrongQuoteAccount)]
    pub quote_token_program: Interface<'info, TokenInterface>,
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
    /// CHECK: curve's quote ATA address (unused for SOL coins); pump.fun checks it.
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
    /// CHECK: creator vault's quote ATA address; pump.fun checks it.
    #[account(mut)]
    pub creator_vault_quote_account: UncheckedAccount<'info>,
    /// CHECK: the inbox's quote ATA. Token quote: address checked in the
    /// handler, it holds the buckets. SOL coin: unused, pump.fun checks it.
    #[account(mut)]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: pump.fun event authority PDA, validated by pump.fun.
    pub pump_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's program id.
    #[account(address = pump::PUMP_PROGRAM_ID)]
    pub pump_program: UncheckedAccount<'info>,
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
    /// CHECK: the vault's quote mint.
    #[account(address = vault.quote_mint @ VaultError::UnsupportedQuoteMint)]
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: must be the coin's canonical PumpSwap pool; checked in the handler.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: the pool's quote account; PumpSwap checks it.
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
    /// CHECK: quote account of that authority; PumpSwap checks it.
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
    /// CHECK: creator vault's quote ATA address; pump.fun checks it.
    #[account(mut)]
    pub creator_vault_quote_account: UncheckedAccount<'info>,
    /// CHECK: the inbox's quote ATA (see Collect).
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
    #[account(address = vault.quote_token_program @ VaultError::WrongQuoteAccount)]
    pub quote_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// note_completion, check_binding.
#[derive(Accounts)]
pub struct CurveWatch<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: pump.fun bonding curve of the mint; owner checked when read.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CheckBinding<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: pump.fun bonding curve of the mint; owner checked when read.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
    /// CHECK: after graduation: the coin's canonical PumpSwap pool (address
    /// checked in the handler), so a takeover made on the pool is seen too.
    pub pool: Option<UncheckedAccount<'info>>,
}

/// sync, latch_graduation.
#[derive(Accounts)]
pub struct Sync<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: pump.fun bonding curve of the mint; owner checked when read.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
    /// CHECK: token quote only: the inbox quote account; address checked in the handler.
    pub inbox_quote_account: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct SweepInboxLamports<'info> {
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: must be the treasury stored in the platform config.
    #[account(mut, address = platform.treasury @ VaultError::WrongRecipient)]
    pub treasury: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Remaining account 0 (token quote, optional): the wallet of pump.fun's
/// buyback fee recipient whose quote account is `buyback_fee_recipient`; its
/// account is then created when missing.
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
    /// CHECK: the vault's quote mint.
    #[account(address = vault.quote_mint @ VaultError::UnsupportedQuoteMint)]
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
    /// CHECK: curve's quote ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub associated_quote_bonding_curve: UncheckedAccount<'info>,
    /// CHECK: the inbox's quote ATA (see Collect).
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
    /// CHECK: a pump.fun buyback fee recipient (SOL coin) or its quote
    /// account (token quote); pump.fun checks it.
    #[account(mut)]
    pub buyback_fee_recipient: UncheckedAccount<'info>,
    /// CHECK: pump.fun event authority PDA, validated by pump.fun.
    pub pump_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's program id.
    #[account(address = pump::PUMP_PROGRAM_ID)]
    pub pump_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    #[account(address = vault.quote_token_program @ VaultError::WrongQuoteAccount)]
    pub quote_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// Remaining account 0: as in BuybackAndBurn.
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
    /// CHECK: the inbox's associated token account for the quote mint.
    /// SOL coin: wrapped SOL, created and closed inside the instruction.
    /// Token quote: the account that holds the buckets.
    #[account(
        mut,
        address = anchor_spl::associated_token::get_associated_token_address_with_program_id(
            &inbox.key(), &vault.quote_mint, &quote_token_program.key()
        ) @ VaultError::WrongRecipient
    )]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: the vault's quote mint.
    #[account(address = vault.quote_mint @ VaultError::UnsupportedQuoteMint)]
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
    /// CHECK: quote account of a pump.fun buyback fee recipient; PumpSwap checks it.
    #[account(mut)]
    pub buyback_fee_recipient: UncheckedAccount<'info>,
    /// CHECK: PumpSwap event authority PDA, validated by PumpSwap.
    pub amm_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to PumpSwap's program id.
    #[account(address = pump::PUMP_AMM_PROGRAM_ID)]
    pub amm_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    #[account(address = vault.quote_token_program @ VaultError::WrongQuoteAccount)]
    pub quote_token_program: Interface<'info, TokenInterface>,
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
    /// CHECK: pump.fun bonding curve of the mint; owner checked when read.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
}

/// Remaining account 0: as in BuybackAndBurn.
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
    /// CHECK: the vault's quote mint.
    #[account(address = vault.quote_mint @ VaultError::UnsupportedQuoteMint)]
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
    /// CHECK: curve's quote ATA address (unused for SOL coins); pump.fun checks it.
    #[account(mut)]
    pub associated_quote_bonding_curve: UncheckedAccount<'info>,
    /// CHECK: the inbox's quote ATA (see Collect).
    #[account(mut)]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: pump.fun volume accumulator of the inbox; pump.fun checks it.
    #[account(mut)]
    pub user_volume_accumulator: UncheckedAccount<'info>,
    /// CHECK: pump fees program FeeConfig; pump.fun checks it.
    pub pump_fee_config: UncheckedAccount<'info>,
    /// CHECK: a pump.fun buyback fee recipient (or its quote account); pump.fun checks it.
    #[account(mut)]
    pub buyback_fee_recipient: UncheckedAccount<'info>,
    /// CHECK: pump.fun event authority PDA, validated by pump.fun.
    pub pump_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to pump.fun's program id.
    #[account(address = pump::PUMP_PROGRAM_ID)]
    pub pump_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    #[account(address = vault.quote_token_program @ VaultError::WrongQuoteAccount)]
    pub quote_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    /// CHECK: quote kind 3 only: pump.fun bonding curve of the quote coin.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.quote_mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub quote_bonding_curve: Option<UncheckedAccount<'info>>,
    /// Required when the vault has dev-token milestones.
    #[account(seeds = [MILESTONES_SEED, vault.mint.as_ref()], bump = milestones.bump)]
    pub milestones: Option<Box<Account<'info, Milestones>>>,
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
    /// CHECK: token quote only: the inbox quote account; address checked in the handler.
    #[account(mut)]
    pub inbox_quote_account: Option<UncheckedAccount<'info>>,
    /// CHECK: token quote only: where the deposit goes back; the authority signs.
    #[account(mut)]
    pub authority_quote_account: Option<UncheckedAccount<'info>>,
    /// CHECK: token quote only: the vault's quote mint; checked in the handler.
    pub quote_mint: Option<UncheckedAccount<'info>>,
    pub quote_token_program: Option<Interface<'info, TokenInterface>>,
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
pub struct ObserveMarket<'info> {
    /// Read-only: readings never compete with collects and buybacks.
    #[account(seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut,
        seeds = [MILESTONES_SEED, vault.mint.as_ref()],
        bump = milestones.bump,
        has_one = vault @ VaultError::WrongMint
    )]
    pub milestones: Box<Account<'info, Milestones>>,
    /// CHECK: pump.fun bonding curve of the mint; owner checked when read.
    #[account(
        seeds = [pump::BONDING_CURVE_SEED, vault.mint.as_ref()],
        bump,
        seeds::program = pump::PUMP_PROGRAM_ID
    )]
    pub bonding_curve: UncheckedAccount<'info>,
    /// CHECK: the instructions sysvar.
    #[account(address = anchor_lang::solana_program::sysvar::instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
    /// CHECK: once the curve is complete: the canonical pool; checked in the handler.
    pub pool: Option<UncheckedAccount<'info>>,
    /// CHECK: must equal pool.pool_base_token_account.
    pub pool_base_token_account: Option<UncheckedAccount<'info>>,
    /// CHECK: must equal pool.pool_quote_token_account.
    pub pool_quote_token_account: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct FireMilestone<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut,
        seeds = [MILESTONES_SEED, vault.mint.as_ref()],
        bump = milestones.bump,
        has_one = vault @ VaultError::WrongMint
    )]
    pub milestones: Box<Account<'info, Milestones>>,
}

#[derive(Accounts)]
pub struct VaultOnly<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
}

/// commit_samples, reveal_samples, roll_samples.
#[derive(Accounts)]
pub struct Samples<'info> {
    pub rewards_authority: Signer<'info>,
    #[account(
        seeds = [PLATFORM_SEED],
        bump = platform.bump,
        has_one = rewards_authority @ VaultError::NotRewardsAuthority
    )]
    pub platform: Account<'info, Platform>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
}

#[derive(Accounts)]
pub struct AbandonSamples<'info> {
    /// The guardian, or the rewards authority after the grace.
    pub signer: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
}

#[derive(Accounts)]
#[instruction(merkle_root: [u8; 32], total_amount: u64, num_leaves: u32)]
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
pub struct ClaimRewardToken<'info> {
    /// Pays for the holder's token account only when `create_if_missing`.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: the inbox quote account; address checked in the handler.
    #[account(mut)]
    pub inbox_quote_account: UncheckedAccount<'info>,
    /// CHECK: the vault's quote mint.
    #[account(address = vault.quote_mint @ VaultError::QuoteMintMismatch)]
    pub quote_mint: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [EPOCH_SEED, vault.key().as_ref(), &epoch.epoch_id.to_le_bytes()],
        bump = epoch.bump,
        has_one = vault @ VaultError::WrongMint
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    /// CHECK: the wallet named in the merkle leaf; it is part of the proof.
    pub holder: UncheckedAccount<'info>,
    /// CHECK: the holder's associated token account for the quote mint; address checked.
    #[account(mut)]
    pub holder_token_account: UncheckedAccount<'info>,
    #[account(address = vault.quote_token_program @ VaultError::WrongQuoteAccount)]
    pub quote_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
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
#[instruction(merkle_root: [u8; 32], total_tokens: u64, num_leaves: u32)]
pub struct PostDevEpoch<'info> {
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
        mut,
        seeds = [MILESTONES_SEED, vault.mint.as_ref()],
        bump = milestones.bump,
        has_one = vault @ VaultError::WrongMint
    )]
    pub milestones: Box<Account<'info, Milestones>>,
    #[account(
        init,
        payer = rewards_authority,
        space = RewardEpoch::space(num_leaves.min(MAX_DEV_LEAVES)),
        seeds = [DEV_EPOCH_SEED, vault.key().as_ref(), &vault.next_dev_epoch.to_le_bytes()],
        bump
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimDevTokens<'info> {
    /// Pays for the holder's token account only when `create_if_missing`.
    #[account(mut)]
    pub payer: Signer<'info>,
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
        seeds = [DEV_EPOCH_SEED, vault.key().as_ref(), &epoch.epoch_id.to_le_bytes()],
        bump = epoch.bump,
        has_one = vault @ VaultError::WrongMint
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    /// CHECK: the wallet named in the merkle leaf; it is part of the proof.
    pub holder: UncheckedAccount<'info>,
    /// CHECK: the holder's associated token account for the coin; address checked.
    #[account(mut)]
    pub holder_token_account: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExpireDevEpoch<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA; token authority of the lock account.
    #[account(seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    #[account(mut, address = vault.mint @ VaultError::WrongMint)]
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
        close = payer,
        seeds = [DEV_EPOCH_SEED, vault.key().as_ref(), &epoch.epoch_id.to_le_bytes()],
        bump = epoch.bump,
        has_one = vault @ VaultError::WrongMint,
        has_one = payer @ VaultError::WrongRecipient
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    /// CHECK: whoever paid the epoch account's rent; gets it back.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
}

#[derive(Accounts)]
pub struct CancelDevEpoch<'info> {
    pub guardian: Signer<'info>,
    #[account(
        seeds = [PLATFORM_SEED],
        bump = platform.bump,
        has_one = guardian @ VaultError::NotGuardian
    )]
    pub platform: Account<'info, Platform>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// The cancelled tokens return to the pending amount of the epoch's milestone.
    #[account(
        mut,
        seeds = [MILESTONES_SEED, vault.mint.as_ref()],
        bump = milestones.bump,
        has_one = vault @ VaultError::WrongMint
    )]
    pub milestones: Box<Account<'info, Milestones>>,
    #[account(
        mut,
        close = payer,
        seeds = [DEV_EPOCH_SEED, vault.key().as_ref(), &epoch.epoch_id.to_le_bytes()],
        bump = epoch.bump,
        has_one = vault @ VaultError::WrongMint,
        has_one = payer @ VaultError::WrongRecipient
    )]
    pub epoch: Box<Account<'info, RewardEpoch>>,
    /// CHECK: whoever paid the epoch account's rent; gets it back.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

/// SOL coin: vault, inbox, member wallet, system program (the rest None).
/// Token quote: all of them.
#[derive(Accounts)]
pub struct PayTeamMember<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the vault's inbox PDA.
    #[account(mut, seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    /// CHECK: must be team[index].wallet; checked in the handler.
    #[account(mut)]
    pub member_wallet: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// Token quote: pays for the member's token account only when `create_if_missing`.
    #[account(mut)]
    pub payer: Option<Signer<'info>>,
    /// CHECK: token quote: the inbox quote account; address checked in the handler.
    #[account(mut)]
    pub inbox_quote_account: Option<UncheckedAccount<'info>>,
    /// CHECK: token quote: the vault's quote mint; checked in the handler.
    pub quote_mint: Option<UncheckedAccount<'info>>,
    /// CHECK: token quote: the member's associated token account; address checked.
    #[account(mut)]
    pub member_token_account: Option<UncheckedAccount<'info>>,
    pub quote_token_program: Option<Interface<'info, TokenInterface>>,
    pub associated_token_program: Option<Program<'info, AssociatedToken>>,
}

// ---------------------------------------------------------------------------
// version 3
// ---------------------------------------------------------------------------

/// F1: `burn_stalled_dev_tokens`. No signer: the rule is the creator's own,
/// and the wait is the notice.
#[derive(Accounts)]
pub struct BurnStalledDevTokens<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut,
        seeds = [MILESTONES_SEED, vault.mint.as_ref()],
        bump = milestones.bump,
        has_one = vault @ VaultError::WrongMint
    )]
    pub milestones: Box<Account<'info, Milestones>>,
    /// CHECK: the vault's inbox PDA; token authority of the lock account.
    #[account(seeds = [INBOX_SEED, vault.mint.as_ref()], bump = vault.inbox_bump)]
    pub inbox: UncheckedAccount<'info>,
    #[account(mut, address = vault.mint @ VaultError::WrongMint)]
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
    pub token_program: Program<'info, Token2022>,
}

/// F5: `commit_trial`, `walk_away`. Only the launcher decides those.
#[derive(Accounts)]
pub struct TrialAuthority<'info> {
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.mint.as_ref()],
        bump = vault.bump,
        has_one = authority @ VaultError::NotVaultAuthority
    )]
    pub vault: Box<Account<'info, Vault>>,
}

/// F7: `register_held_share`. Runs BEFORE the vault exists, so the coin's mint
/// keypair is the proof of "this is the launcher", exactly as in `init_vault`.
#[derive(Accounts)]
#[instruction(slot: u8)]
pub struct RegisterHeldShare<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// The coin's mint keypair, which also signs pump.fun's create_v2.
    pub mint: Signer<'info>,
    /// CHECK: the vault address of this mint. It must NOT exist yet (checked
    /// in the handler with `is_ours`), so a share can never be registered for
    /// a coin that already trades.
    #[account(seeds = [VAULT_SEED, mint.key().as_ref()], bump)]
    pub vault: UncheckedAccount<'info>,
    #[account(
        init,
        payer = payer,
        space = 8 + HeldShare::INIT_SPACE,
        seeds = [HELD_SEED, mint.key().as_ref(), &[slot]],
        bump
    )]
    pub held_share: Box<Account<'info, HeldShare>>,
    pub system_program: Program<'info, System>,
}

/// F7: `claim_held_share`. Only the one-off key inside the claim link.
#[derive(Accounts)]
#[instruction(slot: u8)]
pub struct ClaimHeldShare<'info> {
    pub claim_key: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut,
        seeds = [HELD_SEED, vault.mint.as_ref(), &[slot]],
        bump = held_share.bump
    )]
    pub held_share: Box<Account<'info, HeldShare>>,
    /// CHECK: the wallet the share is pointed at. It is inside the message the
    /// claim key signs, so the transaction cannot be re-pointed in flight.
    pub new_wallet: UncheckedAccount<'info>,
}

/// F7: `expire_held_share`. Permissionless once the deadline has passed.
#[derive(Accounts)]
#[instruction(slot: u8)]
pub struct ExpireHeldShare<'info> {
    #[account(mut, seeds = [VAULT_SEED, vault.mint.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut,
        seeds = [HELD_SEED, vault.mint.as_ref(), &[slot]],
        bump = held_share.bump
    )]
    pub held_share: Box<Account<'info, HeldShare>>,
}

/// F7: `close_held_share`, which returns the rent of a share nobody is using.
/// The vault may or may not exist, so its address is derived from the share.
#[derive(Accounts)]
pub struct CloseHeldShare<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the vault address of the share's mint; it may not exist.
    #[account(seeds = [VAULT_SEED, held_share.mint.as_ref()], bump)]
    pub vault: UncheckedAccount<'info>,
    #[account(
        mut,
        close = payer,
        seeds = [HELD_SEED, held_share.mint.as_ref(), &[held_share.slot]],
        bump = held_share.bump,
        has_one = payer @ VaultError::WrongRecipient
    )]
    pub held_share: Box<Account<'info, HeldShare>>,
}

/// SOL coin: platform, vault, inbox, treasury, system program (the rest None).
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
    /// CHECK: token quote: the inbox quote account; address checked in the handler.
    #[account(mut)]
    pub inbox_quote_account: Option<UncheckedAccount<'info>>,
    /// CHECK: token quote: the vault's quote mint; checked in the handler.
    pub quote_mint: Option<UncheckedAccount<'info>>,
    /// CHECK: token quote: the treasury's associated token account; must exist.
    #[account(mut)]
    pub treasury_token_account: Option<UncheckedAccount<'info>>,
    pub quote_token_program: Option<Interface<'info, TokenInterface>>,
}
