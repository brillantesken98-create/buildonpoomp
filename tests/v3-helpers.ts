// Instruction builders for version 3's nine new instructions (growth plan
// 4.5), plus the small amount of state the tests read back.
//
// Local validator only: every send goes through v2-helpers, whose connection
// refuses anything but 127.0.0.1.
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import BN from "bn.js";
import { devLockPda, heldSharePda, inboxPda, milestonesPda, vaultPda } from "./helpers";
import { acc, m } from "./v2-helpers";

export { heldSharePda };

// ---- F1: the stall fallbacks ----------------------------------------------

/** Permissionless: the stalled holder bucket goes to buy and burn. */
export const releaseStalledRewardsIx = (mint: PublicKey) =>
  m.releaseStalledRewards().accountsPartial({ vault: vaultPda(mint) }).instruction();

/** Permissionless: a fired dev tranche nobody shared out burns. */
export const burnStalledDevTokensIx = (mint: PublicKey, milestoneIndex: number) =>
  m
    .burnStalledDevTokens(milestoneIndex)
    .accountsPartial({
      vault: vaultPda(mint),
      milestones: milestonesPda(mint),
      inbox: inboxPda(mint),
      mint,
      devLockTokenAccount: devLockPda(mint),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    })
    .instruction();

// ---- F5: the creator holds its share first --------------------------------

/** Vault authority: credit the held share to the team. */
export const commitTrialIx = (mint: PublicKey, authority: PublicKey) =>
  m.commitTrial().accountsPartial({ authority, vault: vaultPda(mint) }).instruction();

/** Vault authority: give the held share up to buy and burn. */
export const walkAwayIx = (mint: PublicKey, authority: PublicKey) =>
  m.walkAway().accountsPartial({ authority, vault: vaultPda(mint) }).instruction();

/** Permissionless, after the collect window: the same end as walking away. */
export const settleTrialIx = (mint: PublicKey) =>
  m.settleTrial().accountsPartial({ vault: vaultPda(mint) }).instruction();

// ---- F7: team shares held for a claim link --------------------------------

/**
 * Registers team slot `slot` for a one-off claim key. Runs BEFORE init_vault,
 * and the coin's mint keypair must sign (there is no vault authority yet), so
 * both the payer and the mint keypair sign the transaction.
 */
export const registerHeldShareIx = (
  mint: PublicKey,
  slot: number,
  claimKey: PublicKey,
  deadlineTs: number | bigint,
  payer: PublicKey,
) =>
  m
    .registerHeldShare(slot, claimKey, new BN(deadlineTs.toString()))
    .accountsPartial({
      payer,
      mint,
      vault: vaultPda(mint),
      heldShare: heldSharePda(mint, slot),
      systemProgram: SystemProgram.programId,
    })
    .instruction();

/** The claim key points the slot at a wallet. Once. */
export const claimHeldShareIx = (mint: PublicKey, slot: number, claimKey: PublicKey, newWallet: PublicKey) =>
  m
    .claimHeldShare(slot)
    .accountsPartial({
      claimKey,
      vault: vaultPda(mint),
      heldShare: heldSharePda(mint, slot),
      newWallet,
    })
    .instruction();

/** Permissionless once the deadline has passed. */
export const expireHeldShareIx = (mint: PublicKey, slot: number) =>
  m
    .expireHeldShare(slot)
    .accountsPartial({ vault: vaultPda(mint), heldShare: heldSharePda(mint, slot) })
    .instruction();

/** The payer takes the rent back from a share nobody is using. */
export const closeHeldShareIx = (mint: PublicKey, slot: number, payer: PublicKey) =>
  m
    .closeHeldShare(slot)
    .accountsPartial({ payer, vault: vaultPda(mint), heldShare: heldSharePda(mint, slot) })
    .instruction();

// ---- reading state back ---------------------------------------------------

export const fetchHeldShare = (mint: PublicKey, slot: number) => acc.heldShare.fetch(heldSharePda(mint, slot));

/** A fresh random claim key, the way the site makes them: one per row. */
export const newClaimKey = () => Keypair.generate();
