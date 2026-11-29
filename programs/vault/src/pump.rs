//! Hand-written CPI bindings for the seven instructions of pump.fun's programs
//! the vault uses: pump `sweep_creator_fee`, `collect_creator_fee_v2` and
//! `buy_exact_quote_in_v3`; PumpSwap `buy_exact_quote_in_v2`,
//! `sweep_creator_fee` and `transfer_creator_fees_to_pump_v2`; and the fee
//! program's `get_fees_with_quote_mint` view. Discriminators, account orders
//! and account offsets come from pump.fun's public IDLs (the docs repository
//! github.com/pump-fun/pump-public-docs, checked against commit
//! e244b35ba70864c029411e81ed1bbd4dee4d2926; the on-chain Anchor IDL accounts
//! are never used). pump.fun validates its own accounts; the vault pins the
//! program id and the accounts that decide where money goes.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{get_return_data, invoke, invoke_signed},
};

use crate::errors::VaultError;

/// The associated token account of `wallet` for `mint` under `token_program`.
pub fn ata_address(wallet: &Pubkey, mint: &Pubkey, token_program: &Pubkey) -> Pubkey {
    anchor_spl::associated_token::get_associated_token_address_with_program_id(wallet, mint, token_program)
}

/// True when `ai` is a live token account of `token_program` (165 bytes or
/// more: SPL Token accounts are 165 bytes, Token-2022 ones 165 plus extensions).
pub fn token_account_ready(ai: &AccountInfo, token_program: &Pubkey) -> bool {
    ai.owner == token_program && ai.data_len() >= 165
}

pub const PUMP_PROGRAM_ID: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");

pub const BONDING_CURVE_SEED: &[u8] = b"bonding-curve";
pub const CREATOR_VAULT_SEED: &[u8] = b"creator-vault";

const IX_SWEEP_CREATOR_FEE: [u8; 8] = [32, 246, 191, 52, 8, 201, 73, 186];
const IX_COLLECT_CREATOR_FEE_V2: [u8; 8] = [207, 17, 138, 242, 4, 34, 19, 56];
const IX_BUY_EXACT_QUOTE_IN_V3: [u8; 8] = [225, 247, 80, 30, 213, 179, 132, 136];

/// The fields of pump.fun's BondingCurve account the vault reads.
pub struct Curve {
    pub virtual_token_reserves: u64,
    pub virtual_quote_reserves: u64,
    /// Tokens the curve still has for sale.
    pub real_token_reserves: u64,
    pub complete: bool,
    pub creator: Pubkey,
    /// false on layouts that predate the fields.
    pub is_mayhem_mode: bool,
    pub is_cashback_coin: bool,
    pub is_holder_reward: bool,
    /// None on layouts that predate the field.
    pub quote_mint: Option<Pubkey>,
    /// Quote the curve has actually received (0 = nobody has traded yet).
    pub real_quote_reserves: u64,
    /// The coin's own creator rate (0 = fee schedule). 0 on older layouts.
    pub creator_fee_bps: u64,
    /// How many pump.fun coins deep the quote is (0 = SOL, USDC or a listed mint).
    pub depth: u8,
    /// The seed. 0 on layouts that predate the field.
    pub initial_virtual_quote_reserves: u64,
    /// `BondingCurve.creator_fee`: creator fees the v3 trades parked on the
    /// curve, waiting for `sweep_creator_fee`. 0 on layouts that predate it.
    pub creator_fee_waiting: u64,
}

impl Curve {
    /// The creator-fee route still pays this inbox.
    pub fn attached(&self, inbox: &Pubkey) -> bool {
        self.creator == *inbox && !self.is_holder_reward
    }
}

fn u64_or_zero(d: &[u8], o: usize) -> u64 {
    d.get(o..o + 8)
        .and_then(|s| <[u8; 8]>::try_from(s).ok())
        .map(u64::from_le_bytes)
        .unwrap_or(0)
}

fn u64_at(d: &[u8], o: usize) -> Result<u64> {
    let b: [u8; 8] = d
        .get(o..o + 8)
        .and_then(|s| s.try_into().ok())
        .ok_or(VaultError::InvalidBondingCurve)?;
    Ok(u64::from_le_bytes(b))
}

fn pubkey_at(d: &[u8], o: usize) -> Option<Pubkey> {
    d.get(o..o + 32)
        .and_then(|s| <[u8; 32]>::try_from(s).ok())
        .map(Pubkey::new_from_array)
}

/// Layout: 8 discriminator, virtual_token_reserves, virtual_quote_reserves,
/// real_token_reserves, real_quote_reserves, token_total_supply (u64 each),
/// complete (bool) @48, creator @49, is_mayhem_mode @81, is_cashback_coin @82,
/// quote_mint @83, creator_fee_bps u64 @115, can_edit_creator_fee @123,
/// is_holder_reward @124, creator_fee u64 @125, protocol_fees u64 @133,
/// depth @141, initial_virtual_quote_reserves u64 @142.
pub fn read_curve(ai: &AccountInfo) -> Result<Curve> {
    require_keys_eq!(*ai.owner, PUMP_PROGRAM_ID, VaultError::InvalidBondingCurve);
    let d = ai.try_borrow_data()?;
    require!(d.len() >= 81, VaultError::InvalidBondingCurve);
    Ok(Curve {
        virtual_token_reserves: u64_at(&d, 8)?,
        virtual_quote_reserves: u64_at(&d, 16)?,
        real_token_reserves: u64_at(&d, 24)?,
        complete: d[48] != 0,
        creator: pubkey_at(&d, 49).ok_or(VaultError::InvalidBondingCurve)?,
        is_mayhem_mode: d.get(81).is_some_and(|b| *b != 0),
        is_cashback_coin: d.get(82).is_some_and(|b| *b != 0),
        is_holder_reward: d.get(124).is_some_and(|b| *b != 0),
        quote_mint: pubkey_at(&d, 83),
        real_quote_reserves: u64_at(&d, 32)?,
        creator_fee_bps: u64_or_zero(&d, 115),
        depth: d.get(141).copied().unwrap_or(0),
        initial_virtual_quote_reserves: u64_or_zero(&d, 142),
        creator_fee_waiting: u64_or_zero(&d, 125),
    })
}

/// Accounts of pump `sweep_creator_fee`, in IDL order.
pub struct SweepCreatorFee<'a, 'info> {
    pub payer: &'a AccountInfo<'info>,
    pub global: &'a AccountInfo<'info>,
    pub base_mint: &'a AccountInfo<'info>,
    pub quote_mint: &'a AccountInfo<'info>,
    pub quote_token_program: &'a AccountInfo<'info>,
    pub associated_token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub bonding_curve: &'a AccountInfo<'info>,
    pub associated_quote_bonding_curve: &'a AccountInfo<'info>,
    pub recipient: &'a AccountInfo<'info>,
    pub associated_quote_recipient: &'a AccountInfo<'info>,
    pub event_authority: &'a AccountInfo<'info>,
    pub program: &'a AccountInfo<'info>,
}

pub fn sweep_creator_fee(a: SweepCreatorFee) -> Result<()> {
    let ix = Instruction {
        program_id: PUMP_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(a.payer.key(), true),
            AccountMeta::new_readonly(a.global.key(), false),
            AccountMeta::new_readonly(a.base_mint.key(), false),
            AccountMeta::new_readonly(a.quote_mint.key(), false),
            AccountMeta::new_readonly(a.quote_token_program.key(), false),
            AccountMeta::new_readonly(a.associated_token_program.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
            AccountMeta::new(a.bonding_curve.key(), false),
            AccountMeta::new(a.associated_quote_bonding_curve.key(), false),
            AccountMeta::new(a.recipient.key(), false),
            AccountMeta::new(a.associated_quote_recipient.key(), false),
            AccountMeta::new_readonly(a.event_authority.key(), false),
            AccountMeta::new_readonly(a.program.key(), false),
        ],
        data: IX_SWEEP_CREATOR_FEE.to_vec(),
    };
    invoke(
        &ix,
        &[
            a.payer.clone(),
            a.global.clone(),
            a.base_mint.clone(),
            a.quote_mint.clone(),
            a.quote_token_program.clone(),
            a.associated_token_program.clone(),
            a.system_program.clone(),
            a.bonding_curve.clone(),
            a.associated_quote_bonding_curve.clone(),
            a.recipient.clone(),
            a.associated_quote_recipient.clone(),
            a.event_authority.clone(),
            a.program.clone(),
        ],
    )?;
    Ok(())
}

/// Accounts of pump `collect_creator_fee_v2`, in IDL order. Nobody signs.
pub struct CollectCreatorFeeV2<'a, 'info> {
    pub creator: &'a AccountInfo<'info>,
    pub creator_token_account: &'a AccountInfo<'info>,
    pub creator_vault: &'a AccountInfo<'info>,
    pub creator_vault_token_account: &'a AccountInfo<'info>,
    pub quote_mint: &'a AccountInfo<'info>,
    pub quote_token_program: &'a AccountInfo<'info>,
    pub associated_token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub event_authority: &'a AccountInfo<'info>,
    pub program: &'a AccountInfo<'info>,
}

pub fn collect_creator_fee_v2(a: CollectCreatorFeeV2) -> Result<()> {
    let ix = Instruction {
        program_id: PUMP_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(a.creator.key(), false),
            AccountMeta::new(a.creator_token_account.key(), false),
            AccountMeta::new(a.creator_vault.key(), false),
            AccountMeta::new(a.creator_vault_token_account.key(), false),
            AccountMeta::new_readonly(a.quote_mint.key(), false),
            AccountMeta::new_readonly(a.quote_token_program.key(), false),
            AccountMeta::new_readonly(a.associated_token_program.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
            AccountMeta::new_readonly(a.event_authority.key(), false),
            AccountMeta::new_readonly(a.program.key(), false),
        ],
        data: IX_COLLECT_CREATOR_FEE_V2.to_vec(),
    };
    invoke(
        &ix,
        &[
            a.creator.clone(),
            a.creator_token_account.clone(),
            a.creator_vault.clone(),
            a.creator_vault_token_account.clone(),
            a.quote_mint.clone(),
            a.quote_token_program.clone(),
            a.associated_token_program.clone(),
            a.system_program.clone(),
            a.event_authority.clone(),
            a.program.clone(),
        ],
    )?;
    Ok(())
}

/// Accounts of pump `buy_exact_quote_in_v3`, in IDL order. `user` signs (here:
/// the inbox PDA through `signer_seeds`).
pub struct BuyExactQuoteInV3<'a, 'info> {
    pub global: &'a AccountInfo<'info>,
    pub base_mint: &'a AccountInfo<'info>,
    pub quote_mint: &'a AccountInfo<'info>,
    pub base_token_program: &'a AccountInfo<'info>,
    pub quote_token_program: &'a AccountInfo<'info>,
    pub bonding_curve: &'a AccountInfo<'info>,
    pub associated_base_bonding_curve: &'a AccountInfo<'info>,
    pub associated_quote_bonding_curve: &'a AccountInfo<'info>,
    pub user: &'a AccountInfo<'info>,
    pub associated_base_user: &'a AccountInfo<'info>,
    pub associated_quote_user: &'a AccountInfo<'info>,
    pub user_volume_accumulator: &'a AccountInfo<'info>,
    pub fee_config: &'a AccountInfo<'info>,
    pub buyback_fee_recipient: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub event_authority: &'a AccountInfo<'info>,
    pub program: &'a AccountInfo<'info>,
}

pub fn buy_exact_quote_in_v3(
    a: BuyExactQuoteInV3,
    spendable_quote_in: u64,
    min_tokens_out: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    let mut data = Vec::with_capacity(24);
    data.extend_from_slice(&IX_BUY_EXACT_QUOTE_IN_V3);
    data.extend_from_slice(&spendable_quote_in.to_le_bytes());
    data.extend_from_slice(&min_tokens_out.to_le_bytes());
    // partial_fill (OptionBool) is left off on purpose. pump.fun's docs
    // (docs/instructions/TRADE_V3.md): "Only used on mayhem coins [...] May be
    // left off the end of the instruction data." The vault never trades
    // mayhem coins. Do not add it.
    let ix = Instruction {
        program_id: PUMP_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(a.global.key(), false),
            AccountMeta::new_readonly(a.base_mint.key(), false),
            AccountMeta::new_readonly(a.quote_mint.key(), false),
            AccountMeta::new_readonly(a.base_token_program.key(), false),
            AccountMeta::new_readonly(a.quote_token_program.key(), false),
            AccountMeta::new(a.bonding_curve.key(), false),
            AccountMeta::new(a.associated_base_bonding_curve.key(), false),
            AccountMeta::new(a.associated_quote_bonding_curve.key(), false),
            AccountMeta::new(a.user.key(), true),
            AccountMeta::new(a.associated_base_user.key(), false),
            AccountMeta::new(a.associated_quote_user.key(), false),
            AccountMeta::new(a.user_volume_accumulator.key(), false),
            AccountMeta::new_readonly(a.fee_config.key(), false),
            AccountMeta::new(a.buyback_fee_recipient.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
            AccountMeta::new_readonly(a.event_authority.key(), false),
            AccountMeta::new_readonly(a.program.key(), false),
        ],
        data,
    };
    invoke_signed(
        &ix,
        &[
            a.global.clone(),
            a.base_mint.clone(),
            a.quote_mint.clone(),
            a.base_token_program.clone(),
            a.quote_token_program.clone(),
            a.bonding_curve.clone(),
            a.associated_base_bonding_curve.clone(),
            a.associated_quote_bonding_curve.clone(),
            a.user.clone(),
            a.associated_base_user.clone(),
            a.associated_quote_user.clone(),
            a.user_volume_accumulator.clone(),
            a.fee_config.clone(),
            a.buyback_fee_recipient.clone(),
            a.system_program.clone(),
            a.event_authority.clone(),
            a.program.clone(),
        ],
        signer_seeds,
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// PumpSwap (the AMM a coin trades on after graduation)
// ---------------------------------------------------------------------------

pub const PUMP_AMM_PROGRAM_ID: Pubkey = pubkey!("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
pub const POOL_SEED: &[u8] = b"pool";
pub const POOL_AUTHORITY_SEED: &[u8] = b"pool-authority";
/// PumpSwap PDA holding a coin creator's fees: ["creator_vault", coin_creator].
pub const AMM_CREATOR_VAULT_SEED: &[u8] = b"creator_vault";
/// pump.fun migrates every coin into pool index 0.
pub const CANONICAL_POOL_INDEX: u16 = 0;

const IX_AMM_BUY_EXACT_QUOTE_IN_V2: [u8; 8] = [194, 171, 28, 70, 104, 77, 91, 47];

/// The pool pump.fun's migration creates for `mint` against wrapped SOL:
/// PumpSwap PDA ["pool", 0u16 LE, pump PDA ["pool-authority", mint], mint, WSOL].
/// Anyone can open other pools for the same coin; the vault only ever trades
/// on this one.
pub fn canonical_pool(mint: &Pubkey, quote_mint: &Pubkey) -> Pubkey {
    let (authority, _) =
        Pubkey::find_program_address(&[POOL_AUTHORITY_SEED, mint.as_ref()], &PUMP_PROGRAM_ID);
    Pubkey::find_program_address(
        &[
            POOL_SEED,
            &CANONICAL_POOL_INDEX.to_le_bytes(),
            authority.as_ref(),
            mint.as_ref(),
            quote_mint.as_ref(),
        ],
        &PUMP_AMM_PROGRAM_ID,
    )
    .0
}

/// The fields of PumpSwap's Pool account the vault reads.
pub struct Pool {
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub pool_base_token_account: Pubkey,
    pub pool_quote_token_account: Pubkey,
    /// Signed; 0 on layouts that predate the field.
    pub virtual_quote_reserves: i128,
    /// Who PumpSwap pays the coin's creator fees to.
    pub coin_creator: Pubkey,
    /// The pool's own creator rate (0 = fee schedule).
    pub creator_fee_bps: u64,
    /// Creator fees waiting inside the pool.
    pub creator_fees: u64,
}

/// Layout: 8 discriminator, pool_bump u8 @8, index u16 @9, creator @11,
/// base_mint @43, quote_mint @75, lp_mint @107, pool_base_token_account @139,
/// pool_quote_token_account @171, lp_supply u64 @203, coin_creator @211,
/// is_mayhem_mode @243, is_cashback_coin @244, virtual_quote_reserves i128 @245.
pub fn read_pool(ai: &AccountInfo) -> Result<Pool> {
    require_keys_eq!(*ai.owner, PUMP_AMM_PROGRAM_ID, VaultError::InvalidPool);
    let d = ai.try_borrow_data()?;
    require!(d.len() >= 211, VaultError::InvalidPool);
    let key = |o: usize| pubkey_at(&d, o).ok_or(error!(VaultError::InvalidPool));
    let virtual_quote_reserves = d
        .get(245..261)
        .and_then(|s| <[u8; 16]>::try_from(s).ok())
        .map(i128::from_le_bytes)
        .unwrap_or(0);
    Ok(Pool {
        base_mint: key(43)?,
        quote_mint: key(75)?,
        pool_base_token_account: key(139)?,
        pool_quote_token_account: key(171)?,
        virtual_quote_reserves,
        coin_creator: pubkey_at(&d, 211).unwrap_or_default(),
        creator_fee_bps: u64_or_zero(&d, 261),
        creator_fees: u64_or_zero(&d, 279),
    })
}

/// `amount` of an SPL Token / Token-2022 token account (offset 64).
pub fn token_account_amount(ai: &AccountInfo) -> Result<u64> {
    require!(
        *ai.owner == anchor_spl::token::ID || *ai.owner == anchor_spl::token_2022::ID,
        VaultError::InvalidPool
    );
    let d = ai.try_borrow_data()?;
    let b: [u8; 8] = d
        .get(64..72)
        .and_then(|s| s.try_into().ok())
        .ok_or(VaultError::InvalidPool)?;
    Ok(u64::from_le_bytes(b))
}

/// Accounts of PumpSwap `buy_exact_quote_in_v2`, in IDL order.
pub struct AmmBuyExactQuoteInV2<'a, 'info> {
    pub pool: &'a AccountInfo<'info>,
    pub user: &'a AccountInfo<'info>,
    pub global_config: &'a AccountInfo<'info>,
    pub base_mint: &'a AccountInfo<'info>,
    pub quote_mint: &'a AccountInfo<'info>,
    pub user_base_token_account: &'a AccountInfo<'info>,
    pub user_quote_token_account: &'a AccountInfo<'info>,
    pub pool_base_token_account: &'a AccountInfo<'info>,
    pub pool_quote_token_account: &'a AccountInfo<'info>,
    pub base_token_program: &'a AccountInfo<'info>,
    pub quote_token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub user_volume_accumulator: &'a AccountInfo<'info>,
    pub fee_config: &'a AccountInfo<'info>,
    pub buyback_fee_recipient: &'a AccountInfo<'info>,
    pub event_authority: &'a AccountInfo<'info>,
    pub program: &'a AccountInfo<'info>,
}

pub fn amm_buy_exact_quote_in_v2(
    a: AmmBuyExactQuoteInV2,
    spendable_quote_in: u64,
    min_base_amount_out: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    let mut data = Vec::with_capacity(24);
    data.extend_from_slice(&IX_AMM_BUY_EXACT_QUOTE_IN_V2);
    data.extend_from_slice(&spendable_quote_in.to_le_bytes());
    data.extend_from_slice(&min_base_amount_out.to_le_bytes());
    let ix = Instruction {
        program_id: PUMP_AMM_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(a.pool.key(), false),
            AccountMeta::new(a.user.key(), true),
            AccountMeta::new_readonly(a.global_config.key(), false),
            AccountMeta::new_readonly(a.base_mint.key(), false),
            AccountMeta::new_readonly(a.quote_mint.key(), false),
            AccountMeta::new(a.user_base_token_account.key(), false),
            AccountMeta::new(a.user_quote_token_account.key(), false),
            AccountMeta::new(a.pool_base_token_account.key(), false),
            AccountMeta::new(a.pool_quote_token_account.key(), false),
            AccountMeta::new_readonly(a.base_token_program.key(), false),
            AccountMeta::new_readonly(a.quote_token_program.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
            AccountMeta::new(a.user_volume_accumulator.key(), false),
            AccountMeta::new_readonly(a.fee_config.key(), false),
            AccountMeta::new(a.buyback_fee_recipient.key(), false),
            AccountMeta::new_readonly(a.event_authority.key(), false),
            AccountMeta::new_readonly(a.program.key(), false),
        ],
        data,
    };
    invoke_signed(
        &ix,
        &[
            a.pool.clone(),
            a.user.clone(),
            a.global_config.clone(),
            a.base_mint.clone(),
            a.quote_mint.clone(),
            a.user_base_token_account.clone(),
            a.user_quote_token_account.clone(),
            a.pool_base_token_account.clone(),
            a.pool_quote_token_account.clone(),
            a.base_token_program.clone(),
            a.quote_token_program.clone(),
            a.system_program.clone(),
            a.user_volume_accumulator.clone(),
            a.fee_config.clone(),
            a.buyback_fee_recipient.clone(),
            a.event_authority.clone(),
            a.program.clone(),
        ],
        signer_seeds,
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// pump fees program: the fee schedule pump.fun and PumpSwap charge
// ---------------------------------------------------------------------------

pub const PUMP_FEE_PROGRAM_ID: Pubkey = pubkey!("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
pub const FEE_CONFIG_SEED: &[u8] = b"fee_config";
/// pump.fun prices a non-mayhem curve's market cap on a fixed 1e9 * 1e6 supply.
pub const CURVE_MARKET_CAP_SUPPLY: u64 = 1_000_000_000_000_000;

const IX_GET_FEES_WITH_QUOTE_MINT: [u8; 8] = [154, 237, 138, 92, 162, 2, 162, 187];

/// Fees in basis points, as returned by the fee program.
#[derive(Clone, Copy, Debug)]
pub struct Fees {
    pub lp_fee_bps: u64,
    pub protocol_fee_bps: u64,
    pub creator_fee_bps: u64,
}

impl Fees {
    pub fn total_bps(&self) -> u64 {
        self.lp_fee_bps
            .saturating_add(self.protocol_fee_bps)
            .saturating_add(self.creator_fee_bps)
    }
    /// What a sandwicher cannot get back by also being a liquidity provider.
    pub fn non_lp_bps(&self) -> u64 {
        self.protocol_fee_bps.saturating_add(self.creator_fee_bps)
    }
}

/// The FeeConfig PDA of the fee program for `config_program` (pump or PumpSwap).
pub fn fee_config_address(config_program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[FEE_CONFIG_SEED, config_program.as_ref()], &PUMP_FEE_PROGRAM_ID).0
}

/// CPI into the fee program's `get_fees_with_quote_mint` (a read-only view)
/// for a canonical curve / pool at `market_cap_lamports`, and decode the
/// returned Fees. This is the same tier lookup pump.fun's trades use, so the
/// vault does not depend on FeeConfig's byte layout.
pub fn get_fees<'info>(
    fee_program: &AccountInfo<'info>,
    fee_config: &AccountInfo<'info>,
    config_program: &AccountInfo<'info>,
    market_cap_lamports: u128,
    quote_mint: &Pubkey,
) -> Result<Fees> {
    let mut data = Vec::with_capacity(8 + 1 + 16 + 32);
    data.extend_from_slice(&IX_GET_FEES_WITH_QUOTE_MINT);
    data.push(1); // is_pump_pool: canonical curve / pool -> tiered schedule
    data.extend_from_slice(&market_cap_lamports.to_le_bytes());
    data.extend_from_slice(quote_mint.as_ref());
    let ix = Instruction {
        program_id: PUMP_FEE_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(fee_config.key(), false),
            AccountMeta::new_readonly(config_program.key(), false),
        ],
        data,
    };
    invoke(
        &ix,
        &[fee_config.clone(), config_program.clone(), fee_program.clone()],
    )?;
    let (program, ret) = get_return_data().ok_or(VaultError::InvalidFeeData)?;
    require_keys_eq!(program, PUMP_FEE_PROGRAM_ID, VaultError::InvalidFeeData);
    require!(ret.len() >= 24, VaultError::InvalidFeeData);
    let u = |o: usize| -> u64 {
        let mut b = [0u8; 8];
        b.copy_from_slice(&ret[o..o + 8]);
        u64::from_le_bytes(b)
    };
    Ok(Fees {
        lp_fee_bps: u(0),
        protocol_fee_bps: u(8),
        creator_fee_bps: u(16),
    })
}

// ---------------------------------------------------------------------------
// PumpSwap creator-fee route (after graduation)
// ---------------------------------------------------------------------------

const IX_AMM_SWEEP_CREATOR_FEE: [u8; 8] = [32, 246, 191, 52, 8, 201, 73, 186];
const IX_AMM_TRANSFER_CREATOR_FEES_TO_PUMP_V2: [u8; 8] = [1, 33, 78, 185, 33, 67, 44, 92];

/// `Pool.creator_fees` (u64 @279): creator fees waiting inside the pool.
/// 0 on layouts that predate the field.
pub fn pool_creator_fees(ai: &AccountInfo) -> Result<u64> {
    require_keys_eq!(*ai.owner, PUMP_AMM_PROGRAM_ID, VaultError::InvalidPool);
    let d = ai.try_borrow_data()?;
    Ok(d.get(279..287)
        .and_then(|s| <[u8; 8]>::try_from(s).ok())
        .map(u64::from_le_bytes)
        .unwrap_or(0))
}

/// Accounts of PumpSwap `sweep_creator_fee`, in IDL order.
pub struct AmmSweepCreatorFee<'a, 'info> {
    pub payer: &'a AccountInfo<'info>,
    pub global_config: &'a AccountInfo<'info>,
    pub pool: &'a AccountInfo<'info>,
    pub quote_mint: &'a AccountInfo<'info>,
    pub quote_token_program: &'a AccountInfo<'info>,
    pub pool_quote_token_account: &'a AccountInfo<'info>,
    pub recipient: &'a AccountInfo<'info>,
    pub recipient_token_account: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub associated_token_program: &'a AccountInfo<'info>,
    pub event_authority: &'a AccountInfo<'info>,
    pub program: &'a AccountInfo<'info>,
}

pub fn amm_sweep_creator_fee(a: AmmSweepCreatorFee) -> Result<()> {
    let ix = Instruction {
        program_id: PUMP_AMM_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(a.payer.key(), true),
            AccountMeta::new_readonly(a.global_config.key(), false),
            AccountMeta::new(a.pool.key(), false),
            AccountMeta::new_readonly(a.quote_mint.key(), false),
            AccountMeta::new_readonly(a.quote_token_program.key(), false),
            AccountMeta::new(a.pool_quote_token_account.key(), false),
            AccountMeta::new_readonly(a.recipient.key(), false),
            AccountMeta::new(a.recipient_token_account.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
            AccountMeta::new_readonly(a.associated_token_program.key(), false),
            AccountMeta::new_readonly(a.event_authority.key(), false),
            AccountMeta::new_readonly(a.program.key(), false),
        ],
        data: IX_AMM_SWEEP_CREATOR_FEE.to_vec(),
    };
    invoke(
        &ix,
        &[
            a.payer.clone(),
            a.global_config.clone(),
            a.pool.clone(),
            a.quote_mint.clone(),
            a.quote_token_program.clone(),
            a.pool_quote_token_account.clone(),
            a.recipient.clone(),
            a.recipient_token_account.clone(),
            a.system_program.clone(),
            a.associated_token_program.clone(),
            a.event_authority.clone(),
            a.program.clone(),
        ],
    )?;
    Ok(())
}

/// Accounts of PumpSwap `transfer_creator_fees_to_pump_v2`, in IDL order.
pub struct AmmTransferCreatorFeesToPumpV2<'a, 'info> {
    pub payer: &'a AccountInfo<'info>,
    pub quote_mint: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub associated_token_program: &'a AccountInfo<'info>,
    pub coin_creator: &'a AccountInfo<'info>,
    pub coin_creator_vault_authority: &'a AccountInfo<'info>,
    pub coin_creator_vault_ata: &'a AccountInfo<'info>,
    pub pump_creator_vault: &'a AccountInfo<'info>,
    pub pump_creator_vault_ata: &'a AccountInfo<'info>,
    pub event_authority: &'a AccountInfo<'info>,
    pub program: &'a AccountInfo<'info>,
}

pub fn amm_transfer_creator_fees_to_pump_v2(a: AmmTransferCreatorFeesToPumpV2) -> Result<()> {
    let ix = Instruction {
        program_id: PUMP_AMM_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(a.payer.key(), true),
            AccountMeta::new_readonly(a.quote_mint.key(), false),
            AccountMeta::new_readonly(a.token_program.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
            AccountMeta::new_readonly(a.associated_token_program.key(), false),
            AccountMeta::new_readonly(a.coin_creator.key(), false),
            AccountMeta::new(a.coin_creator_vault_authority.key(), false),
            AccountMeta::new(a.coin_creator_vault_ata.key(), false),
            AccountMeta::new(a.pump_creator_vault.key(), false),
            AccountMeta::new(a.pump_creator_vault_ata.key(), false),
            AccountMeta::new_readonly(a.event_authority.key(), false),
            AccountMeta::new_readonly(a.program.key(), false),
        ],
        data: IX_AMM_TRANSFER_CREATOR_FEES_TO_PUMP_V2.to_vec(),
    };
    invoke(
        &ix,
        &[
            a.payer.clone(),
            a.quote_mint.clone(),
            a.token_program.clone(),
            a.system_program.clone(),
            a.associated_token_program.clone(),
            a.coin_creator.clone(),
            a.coin_creator_vault_authority.clone(),
            a.coin_creator_vault_ata.clone(),
            a.pump_creator_vault.clone(),
            a.pump_creator_vault_ata.clone(),
            a.event_authority.clone(),
            a.program.clone(),
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info<'a>(key: &'a Pubkey, owner: &'a Pubkey, lamports: &'a mut u64, data: &'a mut [u8]) -> AccountInfo<'a> {
        AccountInfo::new(key, false, false, lamports, data, owner, false, 0)
    }

    /// R1: only a live token account of the right token program is ready.
    #[test]
    fn token_account_ready_cases() {
        let key = Pubkey::new_unique();
        let token = anchor_spl::token::ID;
        let token_2022 = anchor_spl::token_2022::ID;
        let system = anchor_lang::system_program::ID;
        let ready = |owner: &Pubkey, len: usize, program: &Pubkey| {
            let mut lamports = 2_039_280u64;
            let mut data = vec![0u8; len];
            token_account_ready(&info(&key, owner, &mut lamports, &mut data), program)
        };
        // a 165 byte SPL Token account and a 182 byte Token-2022 account
        assert!(ready(&token, 165, &token));
        assert!(ready(&token_2022, 182, &token_2022));
        assert!(ready(&token, 182, &token));
        // an address nobody has created: system-owned, no data (lamports play no part)
        assert!(!ready(&system, 0, &token));
        assert!(!ready(&system, 165, &token));
        // the other token program's account, or any other owner
        assert!(!ready(&token_2022, 182, &token));
        assert!(!ready(&token, 165, &token_2022));
        assert!(!ready(&Pubkey::new_unique(), 165, &token));
        // too short to be a token account (a mint is 82 bytes)
        assert!(!ready(&token, 82, &token));
        assert!(!ready(&token, 164, &token));
    }

    /// R1: `ata_address` is the associated token program's own derivation.
    #[test]
    fn ata_address_is_the_associated_token_pda() {
        let wallet = Pubkey::new_unique();
        let mint = Pubkey::new_unique();
        for program in [anchor_spl::token::ID, anchor_spl::token_2022::ID] {
            let (expected, _) = Pubkey::find_program_address(
                &[wallet.as_ref(), program.as_ref(), mint.as_ref()],
                &anchor_spl::associated_token::ID,
            );
            assert_eq!(ata_address(&wallet, &mint, &program), expected);
        }
        // the token program is part of the address
        assert_ne!(
            ata_address(&wallet, &mint, &anchor_spl::token::ID),
            ata_address(&wallet, &mint, &anchor_spl::token_2022::ID)
        );
        // a known pair: wrapped SOL account of the system program id under SPL Token
        let wsol = pubkey!("So11111111111111111111111111111111111111112");
        let a = ata_address(&anchor_lang::system_program::ID, &wsol, &anchor_spl::token::ID);
        assert_eq!(a, ata_address(&anchor_lang::system_program::ID, &wsol, &anchor_spl::token::ID));
        assert_ne!(a, ata_address(&wsol, &anchor_lang::system_program::ID, &anchor_spl::token::ID));
    }

    /// The curve reader takes `creator_fee` from offset 125 and reads 0 on a shorter account.
    #[test]
    fn curve_creator_fee_waiting_offset() {
        let key = Pubkey::new_unique();
        let read = |len: usize| {
            let mut lamports = 1u64;
            let mut data = vec![0u8; len];
            if len >= 133 {
                data[125..133].copy_from_slice(&777u64.to_le_bytes());
            }
            read_curve(&info(&key, &PUMP_PROGRAM_ID, &mut lamports, &mut data)).unwrap().creator_fee_waiting
        };
        assert_eq!(read(206), 777);
        assert_eq!(read(133), 777);
        assert_eq!(read(132), 0);
        assert_eq!(read(81), 0);
    }
}
