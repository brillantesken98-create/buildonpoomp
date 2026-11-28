// pump.fun account sets for the vault's CPI instructions. They are read off the
// instructions pump's own SDK builds, so pump's PDAs are never re-derived by
// hand here; the few we do derive ourselves are cross-checked against them.
import BN from "bn.js";
import { type Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import { PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID, WSOL_MINT } from "./constants.js";
import { bondingCurvePda, canonicalPoolPda, inboxPda, pumpCreatorVaultPda, vaultPda } from "./pda.js";

export const tokenAta = (mint: PublicKey, owner: PublicKey, tokenProgram: PublicKey = TOKEN_2022_PROGRAM_ID) =>
  getAssociatedTokenAddressSync(mint, owner, true, tokenProgram);

function at(keys: PublicKey[], i: number): PublicKey {
  const k = keys[i];
  if (!k) throw new Error(`pump SDK instruction has no account ${i}: its layout changed, update @bop/sdk`);
  return k;
}
function expectKey(actual: PublicKey, expected: PublicKey, what: string) {
  if (!actual.equals(expected)) throw new Error(`pump SDK account layout changed (${what}): update @bop/sdk before sending anything`);
}

export interface PumpBuyAccounts {
  vault: PublicKey;
  inbox: PublicKey;
  mint: PublicKey;
  inboxTokenAccount: PublicKey;
  pumpGlobal: PublicKey;
  quoteMint: PublicKey;
  bondingCurve: PublicKey;
  associatedBaseBondingCurve: PublicKey;
  associatedQuoteBondingCurve: PublicKey;
  inboxQuoteAccount: PublicKey;
  userVolumeAccumulator: PublicKey;
  pumpFeeConfig: PublicKey;
  buybackFeeRecipient: PublicKey;
  pumpEventAuthority: PublicKey;
  pumpProgram: PublicKey;
  tokenProgram: PublicKey;
  quoteTokenProgram: PublicKey;
  associatedTokenProgram: PublicKey;
  systemProgram: PublicKey;
}

/** Accounts shared by `dev_buy` and `buyback_and_burn` (pump's buy_exact_quote_in_v3 with the inbox as buyer). */
export async function pumpBuyAccounts(programId: PublicKey, mint: PublicKey): Promise<PumpBuyAccounts> {
  const inbox = inboxPda(programId, mint);
  const ix = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: inbox, mint, spendableQuoteIn: new BN(1), minTokensOut: new BN(1) });
  const k = ix.keys.map((x) => x.pubkey);
  expectKey(at(k, 5), bondingCurvePda(mint), "bonding curve");
  expectKey(at(k, 6), tokenAta(mint, bondingCurvePda(mint)), "bonding curve token account");
  return {
    vault: vaultPda(programId, mint),
    inbox,
    mint,
    inboxTokenAccount: tokenAta(mint, inbox),
    pumpGlobal: at(k, 0),
    quoteMint: WSOL_MINT,
    bondingCurve: at(k, 5),
    associatedBaseBondingCurve: at(k, 6),
    associatedQuoteBondingCurve: at(k, 7),
    inboxQuoteAccount: at(k, 10),
    userVolumeAccumulator: at(k, 11),
    pumpFeeConfig: at(k, 12),
    buybackFeeRecipient: at(k, 13),
    pumpEventAuthority: at(k, 15),
    pumpProgram: PUMP_PROGRAM_ID,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };
}

export interface CollectAccounts {
  cranker: PublicKey;
  vault: PublicKey;
  inbox: PublicKey;
  mint: PublicKey;
  pumpGlobal: PublicKey;
  quoteMint: PublicKey;
  quoteTokenProgram: PublicKey;
  associatedTokenProgram: PublicKey;
  systemProgram: PublicKey;
  bondingCurve: PublicKey;
  associatedQuoteBondingCurve: PublicKey;
  creatorVault: PublicKey;
  creatorVaultQuoteAccount: PublicKey;
  inboxQuoteAccount: PublicKey;
  pumpEventAuthority: PublicKey;
  pumpProgram: PublicKey;
}

/** Accounts of `collect` (pump sweep_creator_fee + collect_creator_fee_v2 through the vault). */
export async function collectAccounts(programId: PublicKey, mint: PublicKey, cranker: PublicKey): Promise<CollectAccounts> {
  const inbox = inboxPda(programId, mint);
  const sweep = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker, mint, creator: inbox, quoteMint: WSOL_MINT });
  const k = sweep.keys.map((x) => x.pubkey);
  expectKey(at(k, 7), bondingCurvePda(mint), "bonding curve");
  expectKey(at(k, 9), pumpCreatorVaultPda(inbox), "creator vault");
  return {
    cranker,
    vault: vaultPda(programId, mint),
    inbox,
    mint,
    pumpGlobal: at(k, 1),
    quoteMint: WSOL_MINT,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
    bondingCurve: at(k, 7),
    associatedQuoteBondingCurve: at(k, 8),
    creatorVault: at(k, 9),
    creatorVaultQuoteAccount: at(k, 10),
    inboxQuoteAccount: tokenAta(WSOL_MINT, inbox, TOKEN_PROGRAM_ID),
    pumpEventAuthority: at(k, 11),
    pumpProgram: PUMP_PROGRAM_ID,
  };
}

export interface CollectAmmAccounts {
  cranker: PublicKey;
  vault: PublicKey;
  inbox: PublicKey;
  quoteMint: PublicKey;
  pool: PublicKey;
  poolQuoteTokenAccount: PublicKey;
  ammGlobalConfig: PublicKey;
  coinCreatorVaultAuthority: PublicKey;
  coinCreatorVaultAta: PublicKey;
  creatorVault: PublicKey;
  creatorVaultQuoteAccount: PublicKey;
  inboxQuoteAccount: PublicKey;
  ammEventAuthority: PublicKey;
  ammProgram: PublicKey;
  pumpEventAuthority: PublicKey;
  pumpProgram: PublicKey;
  quoteTokenProgram: PublicKey;
  associatedTokenProgram: PublicKey;
  systemProgram: PublicKey;
}

/** Accounts of `collect_amm` (PumpSwap sweep + transfer to pump + collect). Reads the pool, so the coin must have graduated. */
export async function collectAmmAccounts(connection: Connection, programId: PublicKey, mint: PublicKey, cranker: PublicKey): Promise<CollectAmmAccounts> {
  const inbox = inboxPda(programId, mint);
  const pool = canonicalPoolPda(mint);
  const amm = new OnlinePumpAmmSdk(connection);
  const sweep = (await amm.sweepCreatorFeeInstruction(pool, cranker)).keys.map((x) => x.pubkey);
  const transfer = (await amm.transferCreatorFeesToPumpV2Instruction(cranker, inbox, WSOL_MINT)).keys.map((x) => x.pubkey);
  const base = await collectAccounts(programId, mint, cranker);
  expectKey(at(transfer, 8), base.creatorVault, "pump creator vault");
  return {
    cranker,
    vault: vaultPda(programId, mint),
    inbox,
    quoteMint: WSOL_MINT,
    pool,
    poolQuoteTokenAccount: at(sweep, 5),
    ammGlobalConfig: at(sweep, 1),
    coinCreatorVaultAuthority: at(sweep, 6),
    coinCreatorVaultAta: at(sweep, 7),
    creatorVault: at(transfer, 8),
    creatorVaultQuoteAccount: at(transfer, 9),
    inboxQuoteAccount: tokenAta(WSOL_MINT, inbox, TOKEN_PROGRAM_ID),
    ammEventAuthority: at(sweep, 10),
    ammProgram: PUMP_AMM_PROGRAM_ID,
    pumpEventAuthority: base.pumpEventAuthority,
    pumpProgram: PUMP_PROGRAM_ID,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };
}

export interface BuybackAmmAccounts {
  cranker: PublicKey;
  vault: PublicKey;
  inbox: PublicKey;
  mint: PublicKey;
  inboxTokenAccount: PublicKey;
  inboxQuoteAccount: PublicKey;
  quoteMint: PublicKey;
  pool: PublicKey;
  poolBaseTokenAccount: PublicKey;
  poolQuoteTokenAccount: PublicKey;
  ammGlobalConfig: PublicKey;
  userVolumeAccumulator: PublicKey;
  ammFeeConfig: PublicKey;
  pumpFeeProgram: PublicKey;
  buybackFeeRecipient: PublicKey;
  ammEventAuthority: PublicKey;
  ammProgram: PublicKey;
  tokenProgram: PublicKey;
  quoteTokenProgram: PublicKey;
  associatedTokenProgram: PublicKey;
  systemProgram: PublicKey;
}

/** Accounts of `buyback_and_burn_amm` (PumpSwap buy_exact_quote_in_v2 with the inbox as buyer). */
export async function buybackAmmAccounts(connection: Connection, programId: PublicKey, mint: PublicKey, cranker: PublicKey): Promise<BuybackAmmAccounts> {
  const inbox = inboxPda(programId, mint);
  const pool = canonicalPoolPda(mint);
  const amm = new OnlinePumpAmmSdk(connection);
  const state = await amm.swapSolanaState(pool, inbox);
  const ixs = await PUMP_AMM_SDK.buyExactQuoteInV2Instructions(state, new BN(1), new BN(1));
  const buy = ixs.find((ix) => ix.programId.equals(PUMP_AMM_PROGRAM_ID));
  if (!buy) throw new Error("pump-swap SDK built no PumpSwap instruction");
  const k = buy.keys.map((x) => x.pubkey);
  expectKey(at(k, 0), pool, "pool");
  return {
    cranker,
    vault: vaultPda(programId, mint),
    inbox,
    mint,
    inboxTokenAccount: tokenAta(mint, inbox),
    inboxQuoteAccount: tokenAta(WSOL_MINT, inbox, TOKEN_PROGRAM_ID),
    quoteMint: WSOL_MINT,
    pool,
    poolBaseTokenAccount: at(k, 7),
    poolQuoteTokenAccount: at(k, 8),
    ammGlobalConfig: at(k, 2),
    userVolumeAccumulator: at(k, 12),
    ammFeeConfig: at(k, 13),
    pumpFeeProgram: PUMP_FEE_PROGRAM_ID,
    buybackFeeRecipient: at(k, 14),
    ammEventAuthority: at(k, 15),
    ammProgram: PUMP_AMM_PROGRAM_ID,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
    quoteTokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };
}
