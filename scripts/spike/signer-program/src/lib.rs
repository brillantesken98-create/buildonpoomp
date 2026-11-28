//! Test-only CPI proxy used by scripts/spike/05-pda-signer.ts.
//!
//! Accounts: [0] target program, [1..] the inner instruction's accounts, in order.
//! Data:     [bump: u8][mint: 32 bytes][inner instruction data...]
//!
//! The proxy forwards the inner instruction to the target program and signs for
//! the PDA `["inbox", mint]` of this program with `invoke_signed`. Signer and
//! writable flags of the other accounts are passed through unchanged.
//!
//! NO ACCESS CONTROL. Local validator only.
use solana_program::{
    account_info::AccountInfo,
    entrypoint,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    program_error::ProgramError,
    pubkey::Pubkey,
};

entrypoint!(process);

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if data.len() < 33 || accounts.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }
    let bump = data[0];
    let mint = &data[1..33];
    let inner_data = data[33..].to_vec();
    let seeds: &[&[u8]] = &[b"inbox", mint, &[bump]];
    let inbox = Pubkey::create_program_address(seeds, program_id)
        .map_err(|_| ProgramError::InvalidSeeds)?;

    let target = &accounts[0];
    let metas = accounts[1..]
        .iter()
        .map(|a| AccountMeta {
            pubkey: *a.key,
            is_signer: a.is_signer || *a.key == inbox,
            is_writable: a.is_writable,
        })
        .collect::<Vec<_>>();
    let ix = Instruction { program_id: *target.key, accounts: metas, data: inner_data };
    invoke_signed(&ix, accounts, &[seeds])
}
