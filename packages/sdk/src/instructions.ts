// One builder per bop_vault instruction a wallet or a keeper sends. All of them
// only build instructions: nothing here signs or sends.
import BN from "bn.js";
import { type Connection, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_FEE_PROGRAM_ID, WSOL_MINT } from "./constants.js";
import { bondingCurvePda, devLockPda, epochPda, inboxPda, platformPda, programDataPda, vaultPda } from "./pda.js";
import { getProgram } from "./program.js";
import { buybackAmmAccounts, collectAccounts, collectAmmAccounts, pumpBuyAccounts, tokenAta } from "./pump.js";

const bn = (n: bigint | number) => new BN(n.toString());

export interface Ctx {
  connection: Connection;
  programId: PublicKey;
}

export interface VaultRules {
  creatorWallet: PublicKey;
  buybackBps: number;
  holdersBps: number;
  creatorBps: number;
  buybackMaxSpendLamports: bigint;
  buybackMinIntervalSecs: number;
  buybackMaxSlippageBps: number;
  /** True makes the rules final: they can never change again. */
  lock: boolean;
}
const rulesArgs = (r: VaultRules) => ({
  creatorWallet: r.creatorWallet,
  buybackBps: r.buybackBps,
  holdersBps: r.holdersBps,
  creatorBps: r.creatorBps,
  buybackMaxSpendLamports: bn(r.buybackMaxSpendLamports),
  buybackMinIntervalSecs: bn(r.buybackMinIntervalSecs),
  buybackMaxSlippageBps: r.buybackMaxSlippageBps,
  lock: r.lock,
});

export interface InitializePlatformParams {
  /** The program's upgrade authority: the only key that may run this, once. */
  upgradeAuthority: PublicKey;
  admin: PublicKey;
  /** Independent veto key; must differ from the admin and the rewards authority. */
  guardian: PublicKey;
  treasury: PublicKey;
  /** The key that posts holder-reward roots (the keeper's rewards key). */
  rewardsAuthority: PublicKey;
  /** At most 1000. */
  platformFeeBps: number;
  /** At least 3 days on a production build. */
  minClaimWindowSecs: number;
}
/** One-time platform setup after deploying the program. Every address is the caller's choice; nothing is defaulted. */
export function initializePlatformInstruction({ connection, programId }: Ctx, p: InitializePlatformParams): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.initializePlatform({
      admin: p.admin,
      guardian: p.guardian,
      treasury: p.treasury,
      rewardsAuthority: p.rewardsAuthority,
      platformFeeBps: p.platformFeeBps,
      minClaimWindowSecs: bn(p.minClaimWindowSecs),
    })
    .accountsStrict({
      upgradeAuthority: p.upgradeAuthority,
      platform: platformPda(programId),
      program: programId,
      programData: programDataPda(programId),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

export interface InitVaultParams {
  launcher: PublicKey;
  /** The new coin's mint. Its keypair must sign the transaction. */
  mint: PublicKey;
  rules: VaultRules;
  /** The launch fails if the platform fee in force is higher than this. */
  maxPlatformFeeBps: number;
  /** 0 for no dev buy. Deposited on the inbox by the launcher in this instruction. */
  devBuyLamports: bigint;
  devCliffSecs: number;
  devVestingSecs: number;
}
export function initVaultInstruction({ connection, programId }: Ctx, p: InitVaultParams): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.initVault({
      rules: rulesArgs(p.rules),
      maxPlatformFeeBps: p.maxPlatformFeeBps,
      devBuyLamports: bn(p.devBuyLamports),
      devCliffSecs: bn(p.devCliffSecs),
      devVestingSecs: bn(p.devVestingSecs),
    })
    .accountsStrict({
      launcher: p.launcher,
      mint: p.mint,
      platform: platformPda(programId),
      vault: vaultPda(programId, p.mint),
      inbox: inboxPda(programId, p.mint),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

/** The locked dev buy. `authority` is the launcher; it needs 0.01 SOL spare (lent to the inbox and returned less pump's rent). */
export async function devBuyInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey; minTokensOut: bigint }): Promise<TransactionInstruction> {
  const a = await pumpBuyAccounts(programId, p.mint);
  return getProgram(connection, programId)
    .methods.devBuy(bn(p.minTokensOut))
    .accountsStrict({ ...a, authority: p.authority, devLockTokenAccount: devLockPda(programId, p.mint) })
    .instruction();
}

/** Refunds a dev-buy deposit that was never spent. */
export function cancelDevBuyInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.cancelDevBuy()
    .accountsStrict({ authority: p.authority, vault: vaultPda(programId, p.mint), inbox: inboxPda(programId, p.mint), systemProgram: SystemProgram.programId })
    .instruction();
}

/** Changes the rules. Fails once the vault is locked. */
export function updateRulesInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey; rules: VaultRules }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.updateRules(rulesArgs(p.rules))
    .accountsStrict({ authority: p.authority, vault: vaultPda(programId, p.mint) })
    .instruction();
}

/** The one knob left on a locked vault: buyback slippage, upward only (max 1000). */
export function raiseBuybackSlippageInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey; newSlippageBps: number }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.raiseBuybackSlippage(p.newSlippageBps)
    .accountsStrict({ authority: p.authority, vault: vaultPda(programId, p.mint) })
    .instruction();
}

/** Binds the vault to its coin. Permissionless. */
export function activateInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.activate()
    .accountsStrict({ vault: vaultPda(programId, p.mint), inbox: inboxPda(programId, p.mint), mint: p.mint, bondingCurve: bondingCurvePda(p.mint) })
    .instruction();
}

/** Recovers the launcher's deposit from a vault whose coin can never be bound. */
export function closeUnboundVaultInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.closeUnboundVault()
    .accountsStrict({
      authority: p.authority,
      vault: vaultPda(programId, p.mint),
      inbox: inboxPda(programId, p.mint),
      mint: p.mint,
      bondingCurve: bondingCurvePda(p.mint),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

/** Sweeps and collects bonding-curve creator fees into the inbox and splits them. Permissionless. */
export async function collectInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; cranker: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.collect()
    .accountsStrict(await collectAccounts(programId, p.mint, p.cranker))
    .instruction();
}

/** The same for a graduated coin: PumpSwap sweep, transfer to pump, collect, split. About 130k compute units. */
export async function collectAmmInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; cranker: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.collectAmm()
    .accountsStrict(await collectAmmAccounts(connection, programId, p.mint, p.cranker))
    .instruction();
}

/** Splits lamports that reached the inbox any other way. Permissionless. */
export function syncInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.sync()
    .accountsStrict({ vault: vaultPda(programId, p.mint), inbox: inboxPda(programId, p.mint) })
    .instruction();
}

/** Unwraps wrapped SOL that someone routed to the inbox's WSOL account, then books it. */
export function unwrapQuoteInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  const inbox = inboxPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.unwrapQuote()
    .accountsStrict({ vault: vaultPda(programId, p.mint), inbox, inboxQuoteAccount: tokenAta(WSOL_MINT, inbox, TOKEN_PROGRAM_ID), quoteTokenProgram: TOKEN_PROGRAM_ID })
    .instruction();
}

export interface BuybackParams {
  mint: PublicKey;
  /** Needs 0.01 SOL spare: lent to the inbox for pump's rent and returned in the same instruction. */
  cranker: PublicKey;
  spendLamports: bigint;
  minTokensOut: bigint;
}
/** Buys on the bonding curve with the buyback bucket and burns what it bought. About 106k compute units. */
export async function buybackAndBurnInstruction({ connection, programId }: Ctx, p: BuybackParams): Promise<TransactionInstruction> {
  const a = await pumpBuyAccounts(programId, p.mint);
  return getProgram(connection, programId)
    .methods.buybackAndBurn(bn(p.spendLamports), bn(p.minTokensOut))
    .accountsStrict({ ...a, cranker: p.cranker, pumpFeeProgram: PUMP_FEE_PROGRAM_ID })
    .instruction();
}
/** The same on the canonical PumpSwap pool of a graduated coin. About 160k compute units. */
export async function buybackAndBurnAmmInstruction({ connection, programId }: Ctx, p: BuybackParams): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.buybackAndBurnAmm(bn(p.spendLamports), bn(p.minTokensOut))
    .accountsStrict(await buybackAmmAccounts(connection, programId, p.mint, p.cranker))
    .instruction();
}

/** Pays the creator bucket to the vault's stored creator wallet. Permissionless. */
export function payCreatorInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; creatorWallet: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.payCreator()
    .accountsStrict({ vault: vaultPda(programId, p.mint), inbox: inboxPda(programId, p.mint), creatorWallet: p.creatorWallet, systemProgram: SystemProgram.programId })
    .instruction();
}

/** Pays the platform bucket to the treasury stored in the platform config. Permissionless. */
export function payPlatformInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; treasury: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.payPlatform()
    .accountsStrict({
      platform: platformPda(programId),
      vault: vaultPda(programId, p.mint),
      inbox: inboxPda(programId, p.mint),
      treasury: p.treasury,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

/** Sends vested dev tokens to the creator wallet's token account (which must exist). Permissionless. */
export function releaseDevTokensInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; creatorWallet: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.releaseDevTokens()
    .accountsStrict({
      vault: vaultPda(programId, p.mint),
      inbox: inboxPda(programId, p.mint),
      mint: p.mint,
      devLockTokenAccount: devLockPda(programId, p.mint),
      creatorTokenAccount: tokenAta(p.mint, p.creatorWallet),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    })
    .instruction();
}

export interface PostRewardsEpochParams {
  mint: PublicKey;
  /** Must be the platform's rewards authority; signs and pays the epoch account's rent. */
  rewardsAuthority: PublicKey;
  /** The vault's `nextEpoch` at the time of posting. */
  epochId: bigint;
  merkleRoot: Uint8Array;
  totalLamports: bigint;
  numLeaves: number;
  claimWindowSecs: number;
}
export function postRewardsEpochInstruction({ connection, programId }: Ctx, p: PostRewardsEpochParams): Promise<TransactionInstruction> {
  if (p.merkleRoot.length !== 32) throw new Error("merkle root must be 32 bytes");
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.postRewardsEpoch(Array.from(p.merkleRoot), bn(p.totalLamports), p.numLeaves, bn(p.claimWindowSecs))
    .accountsStrict({
      rewardsAuthority: p.rewardsAuthority,
      platform: platformPda(programId),
      vault,
      epoch: epochPda(programId, vault, p.epochId),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

export interface ClaimRewardParams {
  mint: PublicKey;
  epochId: bigint;
  index: number;
  /** The wallet in the leaf. It receives the lamports and does not have to sign: anyone may crank a claim. */
  holder: PublicKey;
  amount: bigint;
  proof: Uint8Array[];
}
export function claimRewardInstruction({ connection, programId }: Ctx, p: ClaimRewardParams): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.claimReward(
      p.index,
      bn(p.amount),
      p.proof.map((x) => Array.from(x)),
    )
    .accountsStrict({
      vault,
      inbox: inboxPda(programId, p.mint),
      epoch: epochPda(programId, vault, p.epochId),
      holder: p.holder,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

/** Closes an epoch after its window, returning unclaimed lamports to the holder bucket and the rent to `payer` (the key that posted it). Permissionless. */
export function expireRewardsEpochInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; epochId: bigint; payer: PublicKey }): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.expireRewardsEpoch()
    .accountsStrict({ vault, epoch: epochPda(programId, vault, p.epochId), payer: p.payer })
    .instruction();
}
