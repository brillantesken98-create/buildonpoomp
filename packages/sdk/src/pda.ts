import { PublicKey } from "@solana/web3.js";
import { BPF_UPGRADEABLE_LOADER_ID, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID, WSOL_MINT } from "./constants.js";

const enc = new TextEncoder();
const seed = (s: string) => enc.encode(s);
const find = (seeds: Uint8Array[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program);

function u64le(n: bigint | number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return out;
}

// ---- bop_vault ---------------------------------------------------------------
/** Singleton platform config: ["platform"]. */
export const platformPda = (programId: PublicKey) => find([seed("platform")], programId)[0];
/** Per-coin rules and accounting: ["vault", mint]. */
export const vaultPda = (programId: PublicKey, mint: PublicKey) => find([seed("vault"), mint.toBytes()], programId)[0];
/** System-owned account that is the coin's `creator` on pump.fun and holds the lamports: ["inbox", mint]. */
export const inboxPda = (programId: PublicKey, mint: PublicKey) => find([seed("inbox"), mint.toBytes()], programId)[0];
export const inboxPdaWithBump = (programId: PublicKey, mint: PublicKey) => find([seed("inbox"), mint.toBytes()], programId);
/** Token account that holds the locked dev buy: ["dev_lock", mint]. */
export const devLockPda = (programId: PublicKey, mint: PublicKey) => find([seed("dev_lock"), mint.toBytes()], programId)[0];
/** One holder-rewards distribution: ["epoch", vault, epoch id as u64 LE]. */
export const epochPda = (programId: PublicKey, vault: PublicKey, epochId: bigint | number) =>
  find([seed("epoch"), vault.toBytes(), u64le(epochId)], programId)[0];
/** ProgramData account of an upgradeable program (needed by initialize_platform). */
export const programDataPda = (programId: PublicKey) => find([programId.toBytes()], BPF_UPGRADEABLE_LOADER_ID)[0];

// ---- pump.fun ----------------------------------------------------------------
export const bondingCurvePda = (mint: PublicKey) => find([seed("bonding-curve"), mint.toBytes()], PUMP_PROGRAM_ID)[0];
/** pump.fun's creator vault for a creator address (here: the inbox). */
export const pumpCreatorVaultPda = (creator: PublicKey) => find([seed("creator-vault"), creator.toBytes()], PUMP_PROGRAM_ID)[0];
export const pumpPoolAuthorityPda = (mint: PublicKey) => find([seed("pool-authority"), mint.toBytes()], PUMP_PROGRAM_ID)[0];
/** The canonical PumpSwap pool a graduated coin trades in. */
export const canonicalPoolPda = (mint: PublicKey, quoteMint: PublicKey = WSOL_MINT) =>
  find([seed("pool"), new Uint8Array([0, 0]), pumpPoolAuthorityPda(mint).toBytes(), mint.toBytes(), quoteMint.toBytes()], PUMP_AMM_PROGRAM_ID)[0];
/** pump's fee config for the curve (configProgram = pump) or the pool (configProgram = PumpSwap). */
export const pumpFeeConfigPda = (configProgram: PublicKey) => find([seed("fee_config"), configProgram.toBytes()], PUMP_FEE_PROGRAM_ID)[0];
