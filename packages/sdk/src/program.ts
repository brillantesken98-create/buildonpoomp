import { Program, type Idl, type IdlAccounts, type IdlEvents, type IdlTypes } from "@coral-xyz/anchor";
import type { Connection, PublicKey } from "@solana/web3.js";
import { BOP_VAULT_IDL_JSON, type BopVault } from "./generated/idl.js";

export type { BopVault };
export type BopVaultProgram = Program<BopVault>;
export type RawVaultAccount = IdlAccounts<BopVault>["vault"];
export type RawPlatformAccount = IdlAccounts<BopVault>["platform"];
export type RawRewardEpochAccount = IdlAccounts<BopVault>["rewardEpoch"];
export type RawMilestonesAccount = IdlAccounts<BopVault>["milestones"];
export type RawHeldShareAccount = IdlAccounts<BopVault>["heldShare"];
export type RawRulesArgs = IdlTypes<BopVault>["rulesArgs"];
export type RawInitVaultArgs = IdlTypes<BopVault>["initVaultArgs"];
export type RawVaultEvents = IdlEvents<BopVault>;

/** The IDL with the caller's program id in place of the one it was built with. */
export function bopVaultIdl(programId: PublicKey): BopVault {
  return { ...(BOP_VAULT_IDL_JSON as Record<string, unknown>), address: programId.toBase58() } as unknown as BopVault;
}

const cache = new WeakMap<Connection, Map<string, BopVaultProgram>>();

/**
 * Typed Anchor client for bop_vault at `programId` on whatever cluster
 * `connection` points at. Read-only provider: it never signs or sends.
 */
export function getProgram(connection: Connection, programId: PublicKey): BopVaultProgram {
  let byId = cache.get(connection);
  if (!byId) cache.set(connection, (byId = new Map()));
  const key = programId.toBase58();
  let program = byId.get(key);
  if (!program) {
    program = new Program<BopVault>(bopVaultIdl(programId) as unknown as Idl as BopVault, { connection });
    byId.set(key, program);
  }
  return program;
}
