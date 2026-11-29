// pump.fun account sets for the vault's CPI instructions, for any quote. They
// are read off the instructions pump's own SDK builds wherever it offers one,
// so pump's PDAs are not re-derived by hand; the few derived here are
// cross-checked against them.
import BN from "bn.js";
import { type AccountMeta, type Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import { PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID } from "./constants.js";
import {
  ammCreatorVaultAuthorityPda,
  ammEventAuthorityPda,
  ammGlobalConfigPda,
  bondingCurvePda,
  canonicalPoolPda,
  inboxPda,
  pumpCreatorVaultPda,
  pumpEventAuthorityPda,
  vaultPda,
} from "./pda.js";
import { SOL_QUOTE, isSolQuote, type QuoteRef } from "./quote.js";
import { decodePool } from "./state.js";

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
const quoteArgs = (q: QuoteRef) => (isSolQuote(q) ? {} : { quoteMint: q.mint, quoteTokenProgram: q.tokenProgram });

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
export async function pumpBuyAccounts(programId: PublicKey, mint: PublicKey, quote: QuoteRef = SOL_QUOTE): Promise<PumpBuyAccounts> {
  const inbox = inboxPda(programId, mint);
  const ix = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: inbox, mint, spendableQuoteIn: new BN(1), minTokensOut: new BN(1), ...quoteArgs(quote) });
  const k = ix.keys.map((x) => x.pubkey);
  expectKey(at(k, 5), bondingCurvePda(mint), "bonding curve");
  expectKey(at(k, 6), tokenAta(mint, bondingCurvePda(mint)), "bonding curve token account");
  if (!isSolQuote(quote)) expectKey(at(k, 10), tokenAta(quote.mint, inbox, quote.tokenProgram), "buyer quote account");
  return {
    vault: vaultPda(programId, mint),
    inbox,
    mint,
    inboxTokenAccount: tokenAta(mint, inbox),
    pumpGlobal: at(k, 0),
    quoteMint: quote.mint,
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
    quoteTokenProgram: quote.tokenProgram,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };
}

/**
 * Token quotes: the wallet among pump.fun's buyback fee recipients (read live:
 * pump.fun can replace them) whose quote token account is `recipientAta`, as
 * the one remaining account the vault's buy instructions take so they can
 * create that account when it is missing. Empty for SOL or when no listed
 * wallet matches.
 */
export async function feeRecipientRemainingAccounts(connection: Connection, quote: QuoteRef, recipientAta: PublicKey, venue: "curve" | "pool"): Promise<AccountMeta[]> {
  if (isSolQuote(quote)) return [];
  let list: PublicKey[];
  if (venue === "curve") list = (await new OnlinePumpSdk(connection).fetchGlobal()).buybackFeeRecipients;
  else {
    const info = await connection.getAccountInfo(ammGlobalConfigPda(), "confirmed");
    if (!info) return [];
    list = PUMP_AMM_SDK.decodeGlobalConfig(info).buybackFeeRecipients;
  }
  const w = list.find((x) => !x.equals(PublicKey.default) && tokenAta(quote.mint, x, quote.tokenProgram).equals(recipientAta));
  return w ? [{ pubkey: w, isSigner: false, isWritable: false }] : [];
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
export async function collectAccounts(programId: PublicKey, mint: PublicKey, cranker: PublicKey, quote: QuoteRef = SOL_QUOTE): Promise<CollectAccounts> {
  const inbox = inboxPda(programId, mint);
  const sweep = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker, mint, creator: inbox, quoteMint: quote.mint, ...(isSolQuote(quote) ? {} : { quoteTokenProgram: quote.tokenProgram }) });
  const k = sweep.keys.map((x) => x.pubkey);
  expectKey(at(k, 7), bondingCurvePda(mint), "bonding curve");
  const creatorVault = pumpCreatorVaultPda(inbox);
  return {
    cranker,
    vault: vaultPda(programId, mint),
    inbox,
    mint,
    pumpGlobal: at(k, 1),
    quoteMint: quote.mint,
    quoteTokenProgram: quote.tokenProgram,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
    bondingCurve: at(k, 7),
    associatedQuoteBondingCurve: at(k, 8),
    creatorVault,
    creatorVaultQuoteAccount: tokenAta(quote.mint, creatorVault, quote.tokenProgram),
    inboxQuoteAccount: tokenAta(quote.mint, inbox, quote.tokenProgram),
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
export async function collectAmmAccounts(connection: Connection, programId: PublicKey, mint: PublicKey, cranker: PublicKey, quote: QuoteRef = SOL_QUOTE): Promise<CollectAmmAccounts> {
  const inbox = inboxPda(programId, mint);
  const pool = canonicalPoolPda(mint, quote.mint);
  const info = await connection.getAccountInfo(pool, "confirmed");
  if (!info || !info.owner.equals(PUMP_AMM_PROGRAM_ID)) throw new Error("the coin's PumpSwap pool does not exist yet");
  const p = decodePool(pool, info.data);
  const authority = ammCreatorVaultAuthorityPda(inbox);
  const creatorVault = pumpCreatorVaultPda(inbox);
  return {
    cranker,
    vault: vaultPda(programId, mint),
    inbox,
    quoteMint: quote.mint,
    pool,
    poolQuoteTokenAccount: p.poolQuoteTokenAccount,
    ammGlobalConfig: ammGlobalConfigPda(),
    coinCreatorVaultAuthority: authority,
    coinCreatorVaultAta: tokenAta(quote.mint, authority, quote.tokenProgram),
    creatorVault,
    creatorVaultQuoteAccount: tokenAta(quote.mint, creatorVault, quote.tokenProgram),
    inboxQuoteAccount: tokenAta(quote.mint, inbox, quote.tokenProgram),
    ammEventAuthority: ammEventAuthorityPda(),
    ammProgram: PUMP_AMM_PROGRAM_ID,
    pumpEventAuthority: pumpEventAuthorityPda(),
    pumpProgram: PUMP_PROGRAM_ID,
    quoteTokenProgram: quote.tokenProgram,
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
export async function buybackAmmAccounts(connection: Connection, programId: PublicKey, mint: PublicKey, cranker: PublicKey, quote: QuoteRef = SOL_QUOTE): Promise<BuybackAmmAccounts> {
  const inbox = inboxPda(programId, mint);
  const pool = canonicalPoolPda(mint, quote.mint);
  const amm = new OnlinePumpAmmSdk(connection);
  const state = await amm.swapSolanaState(pool, inbox);
  const ixs = await PUMP_AMM_SDK.buyExactQuoteInV2Instructions(state, new BN(1), new BN(1));
  const buy = ixs.find((ix) => ix.programId.equals(PUMP_AMM_PROGRAM_ID));
  if (!buy) throw new Error("pump-swap SDK built no PumpSwap instruction");
  const k = buy.keys.map((x) => x.pubkey);
  expectKey(at(k, 0), pool, "pool");
  expectKey(at(k, 2), ammGlobalConfigPda(), "PumpSwap global config");
  return {
    cranker,
    vault: vaultPda(programId, mint),
    inbox,
    mint,
    inboxTokenAccount: tokenAta(mint, inbox),
    inboxQuoteAccount: tokenAta(quote.mint, inbox, quote.tokenProgram),
    quoteMint: quote.mint,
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
    quoteTokenProgram: quote.tokenProgram,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };
}
