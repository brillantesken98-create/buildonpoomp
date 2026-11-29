// One builder per bop_vault instruction: 51 of them, version 2's 42 and the
// nine of PLAN 4.5. All of them only build instructions: nothing here signs
// or sends. `init_vault` and `update_rules` carry version 3's args; left out,
// they encode as zero, so a launch with every option off is byte for byte the
// launch version 2 sent.
//
// Builders that touch the coin's quote token take an optional `quote`. Leave
// it out and the builder reads it from the vault account (one RPC call); pass
// it (for example `vault.quote` from getVaultState) to save that call.
import BN from "bn.js";
import { type AccountMeta, type Connection, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, QUOTE_PUMP_COIN } from "./constants.js";
import { bondingCurvePda, canonicalPoolPda, devEpochPda, devLockPda, epochPda, heldSharePda, inboxPda, milestonesPda, platformPda, programDataPda, vaultPda } from "./pda.js";
import { getProgram } from "./program.js";
import { buybackAmmAccounts, collectAccounts, collectAmmAccounts, feeRecipientRemainingAccounts, pumpBuyAccounts, tokenAta } from "./pump.js";
import { SOL_QUOTE, isCustomQuote, isSolQuote, type QuoteRef } from "./quote.js";
import { decodePool, getVaultState } from "./state.js";

const bn = (n: bigint | number) => new BN(n.toString());
const bytes32 = (b: Uint8Array, what: string): number[] => {
  if (b.length !== 32) throw new Error(`${what} must be 32 bytes`);
  return Array.from(b);
};

export interface Ctx {
  connection: Connection;
  programId: PublicKey;
}

/** The coin's quote: the one passed, or read from its vault. */
export async function resolveQuote({ connection, programId }: Ctx, mint: PublicKey, quote?: QuoteRef): Promise<QuoteRef> {
  if (quote) return quote;
  const v = await getVaultState(connection, mint, { programId });
  if (!v) throw new Error(`no vault for ${mint.toBase58()} under this program`);
  return v.quote;
}

export interface SplitInput {
  buybackBps: number;
  holdersBps: number;
  creatorBps: number;
  /** F4 burn reserve; 0 on custom pairs and whenever there are no milestones. */
  reserveBps: number;
}
/** F7: a team row whose share waits in the vault until a claim link points it at a wallet. */
export interface HeldClaimInput {
  /** The one-off key inside the claim link (`newClaimKey`). Never derived from a wallet signature. */
  claimKey: PublicKey;
  /** Unix seconds the link stays open until: 30 to 730 days from now. */
  deadline: number;
}
/**
 * One row of a coin's team: a real wallet, or a held slot. A held row's
 * wallet on the wire is that slot's HeldShare address, which the builder
 * derives itself (`teamWalletOf`), so no caller has to know the seeds.
 */
export type TeamMemberInput =
  | {
      wallet: PublicKey;
      /** Share of the creator share. The team sums to 10000. */
      bps: number;
    }
  | { held: HeldClaimInput; bps: number };
export const isHeldTeamMember = (t: TeamMemberInput): t is { held: HeldClaimInput; bps: number } => "held" in t;
/** The address a team row carries on the wire: its own wallet, or slot `index`'s HeldShare PDA. */
export const teamWalletOf = (programId: PublicKey, mint: PublicKey, t: TeamMemberInput, index: number): PublicKey =>
  isHeldTeamMember(t) ? heldSharePda(programId, mint, index) : t.wallet;
export interface VaultRules {
  /** Receives the vested (creator) part of the locked dev buy. */
  creatorWallet: PublicKey;
  /** [while on the bonding curve, after graduation]. Each sums to 10000. */
  splits: [SplitInput, SplitInput];
  /** 1 to 8 wallets that share the creator share. */
  team: TeamMemberInput[];
  /** In quote units. */
  buybackMaxSpend: bigint;
  buybackMinIntervalSecs: number;
  buybackMaxSlippageBps: number;
  /** 0 one snapshot, 1 loyalty weighting. */
  loyaltyMode: number;
  loyaltyBoostBps: number;
  loyaltyLookbackSecs: number;
  minEligibleBalance: bigint;
  /** Unix seconds; 0 when neither split has a reserve share. */
  reserveDeadlineTs: number;
  /**
   * F1 fallback: seconds the holder bucket may sit unpaid before anyone may
   * move it to the buyback. Leave out or 0 for no fallback (the default);
   * otherwise MIN_REWARDS_STALL_SECS..=MAX_REWARDS_STALL_SECS.
   */
  rewardsStallSecs?: number;
  /** True makes the rules final: they can never change again. */
  lock: boolean;
}
const rulesArgs = (r: VaultRules) => ({
  creatorWallet: r.creatorWallet,
  splits: r.splits.map((s) => ({ buybackBps: s.buybackBps, holdersBps: s.holdersBps, creatorBps: s.creatorBps, reserveBps: s.reserveBps })),
  teamBps: r.team.map((t) => t.bps),
  buybackMaxSpend: bn(r.buybackMaxSpend),
  buybackMinIntervalSecs: bn(r.buybackMinIntervalSecs),
  buybackMaxSlippageBps: r.buybackMaxSlippageBps,
  loyaltyMode: r.loyaltyMode,
  loyaltyBoostBps: r.loyaltyBoostBps,
  loyaltyLookbackSecs: bn(r.loyaltyLookbackSecs),
  minEligibleBalance: bn(r.minEligibleBalance),
  reserveDeadlineTs: bn(r.reserveDeadlineTs),
  rewardsStallSecs: r.rewardsStallSecs ?? 0,
  lock: r.lock,
});
/**
 * The team wallets, in slot order, as remaining accounts. A held row passes
 * its own HeldShare account, which `init_vault` reads to check that the slot
 * really was registered (an address a stranger pre-funded is refused, however
 * many lamports sit on it).
 */
const teamAccounts = (programId: PublicKey, mint: PublicKey, r: VaultRules): AccountMeta[] =>
  r.team.map((t, i) => ({ pubkey: teamWalletOf(programId, mint, t, i), isSigner: false, isWritable: false }));

// ---- platform ---------------------------------------------------------------------
export interface InitializePlatformParams {
  /** The program's upgrade authority: the only key that may run this, once. */
  upgradeAuthority: PublicKey;
  admin: PublicKey;
  /** Independent veto key; must differ from the admin and the rewards authority. */
  guardian: PublicKey;
  treasury: PublicKey;
  /** The key that posts holder-reward roots and sampling commitments (the keeper's rewards key). */
  rewardsAuthority: PublicKey;
  /** At most 1000. */
  platformFeeBps: number;
  /** At least 3 days on a production build. */
  minClaimWindowSecs: number;
}
/** One-time platform setup after deploying the program. Only SOL launches are allowed afterwards; switch other quotes on with `updatePlatformInstruction`. */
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
    .accountsStrict({ upgradeAuthority: p.upgradeAuthority, platform: platformPda(programId), program: programId, programData: programDataPda(programId), systemProgram: SystemProgram.programId })
    .instruction();
}

export interface UpdatePlatformParams {
  admin: PublicKey;
  /** Each field: leave out to keep the stored value. */
  newAdmin?: PublicKey;
  treasury?: PublicKey;
  rewardsAuthority?: PublicKey;
  platformFeeBps?: number;
  minClaimWindowSecs?: number;
  /** Bit 1 USDC, bit 2 quote-control tokens, bit 3 pump.fun coins (bit 0, SOL, is always on). Affects new launches only. */
  allowedQuoteKinds?: number;
}
/** Admin only. */
export function updatePlatformInstruction({ connection, programId }: Ctx, p: UpdatePlatformParams): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.updatePlatform({
      newAdmin: p.newAdmin ?? null,
      treasury: p.treasury ?? null,
      rewardsAuthority: p.rewardsAuthority ?? null,
      platformFeeBps: p.platformFeeBps ?? null,
      minClaimWindowSecs: p.minClaimWindowSecs === undefined ? null : bn(p.minClaimWindowSecs),
      allowedQuoteKinds: p.allowedQuoteKinds ?? null,
    })
    .accountsStrict({ admin: p.admin, platform: platformPda(programId) })
    .instruction();
}

// ---- launch -----------------------------------------------------------------------
export interface MilestoneArgsInput {
  /** Price x 1,000,000,000 coins, in quote units. */
  threshold: bigint;
  reserveReleaseBps: number;
  devReleaseBps: number;
}
export interface InitVaultParams {
  launcher: PublicKey;
  /** The new coin's mint. Its keypair must sign the transaction. pump.fun must not have created the coin yet. */
  mint: PublicKey;
  quote: QuoteRef;
  rules: VaultRules;
  /** The launch fails if the platform fee in force is higher than this. */
  maxPlatformFeeBps: number;
  /** 0 for no dev buy. In quote units; deposited by the launcher in this instruction. */
  devBuyAmount: bigint;
  devCliffSecs: number;
  devVestingSecs: number;
  /** 0 to 8, SOL and USDC coins only. */
  milestones: MilestoneArgsInput[];
  /** 0 without milestones. */
  milestoneConfirmSecs: number;
  /** F3 early rule: slots after the coin's creation whose buyers are not counted. Leave out or 0 for no rule (the default); otherwise 1 to 150. Immutable. */
  sniperWindowSlots?: number;
  /** F6. 0 (the default) starts the dev-lock clock at the dev buy; 1 starts it at the graduation latch and needs a dev buy. Immutable. */
  devVestStart?: number;
  /** F5 hold: seconds the creator's fee share waits in escrow. Leave out or 0 for off (the default). Immutable. */
  trialSecs?: number;
}
export function initVaultInstruction({ connection, programId }: Ctx, p: InitVaultParams): Promise<TransactionInstruction> {
  const q = p.quote;
  const token = !isSolQuote(q);
  const inbox = inboxPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.initVault({
      rules: rulesArgs(p.rules),
      maxPlatformFeeBps: p.maxPlatformFeeBps,
      quoteKind: q.kind,
      devBuyAmount: bn(p.devBuyAmount),
      devCliffSecs: bn(p.devCliffSecs),
      devVestingSecs: bn(p.devVestingSecs),
      milestones: p.milestones.map((m) => ({ threshold: bn(m.threshold), reserveReleaseBps: m.reserveReleaseBps, devReleaseBps: m.devReleaseBps })),
      milestoneConfirmSecs: bn(p.milestones.length ? p.milestoneConfirmSecs : 0),
      sniperWindowSlots: p.sniperWindowSlots ?? 0,
      devVestStart: p.devVestStart ?? 0,
      trialSecs: p.trialSecs ?? 0,
    })
    .accountsStrict({
      launcher: p.launcher,
      mint: p.mint,
      platform: platformPda(programId),
      vault: vaultPda(programId, p.mint),
      inbox,
      bondingCurve: bondingCurvePda(p.mint),
      milestones: p.milestones.length ? milestonesPda(programId, p.mint) : null,
      quoteMint: q.mint,
      quoteTokenProgram: token ? q.tokenProgram : null,
      inboxQuoteAccount: token ? tokenAta(q.mint, inbox, q.tokenProgram) : null,
      launcherQuoteAccount: token && p.devBuyAmount > 0n ? tokenAta(q.mint, p.launcher, q.tokenProgram) : null,
      associatedTokenProgram: token ? ASSOCIATED_TOKEN_PROGRAM_ID : null,
      systemProgram: SystemProgram.programId,
    })
    .remainingAccounts(teamAccounts(programId, p.mint, p.rules))
    .instruction();
}

export interface ActivateParams {
  mint: PublicKey;
  quote?: QuoteRef;
  /** Binding fails unless the curve's seed is inside this range. SOL and USDC: pass the seed twice. Custom pairs: `maxSeed <= minSeed * 3 / 2`. */
  minSeed: bigint;
  maxSeed: bigint;
  /** Custom pairs only: the vault authority, which must sign. Leave out on SOL and USDC coins (anyone may bind those). */
  authority?: PublicKey;
}
/** Binds the vault to its coin. Refused on a vault with dev-token milestones (those bind through `dev_buy`). */
export async function activateInstruction(ctx: Ctx, p: ActivateParams): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  if (isCustomQuote(q) && !p.authority) throw new Error("on a custom pair only the vault authority can bind the vault: pass `authority`");
  return getProgram(ctx.connection, ctx.programId)
    .methods.activate(bn(p.minSeed), bn(p.maxSeed))
    .accountsStrict({
      vault: vaultPda(ctx.programId, p.mint),
      inbox: inboxPda(ctx.programId, p.mint),
      mint: p.mint,
      bondingCurve: bondingCurvePda(p.mint),
      quoteMint: q.mint,
      quoteBondingCurve: q.kind === QUOTE_PUMP_COIN ? bondingCurvePda(q.mint) : null,
      authority: isCustomQuote(q) ? p.authority! : null,
    })
    .instruction();
}

export interface DevBuyParams {
  mint: PublicKey;
  /** The launcher (vault authority). On a SOL coin it needs 0.01 SOL spare (lent to the inbox and returned less pump's rent). */
  authority: PublicKey;
  quote?: QuoteRef;
  minTokensOut: bigint;
  /** 0 = no maximum. */
  maxTokensOut?: bigint;
  minSeed: bigint;
  maxSeed: bigint;
  /** True when the vault has a milestones account (it is passed so the per-milestone amounts can be checked). */
  hasMilestones?: boolean;
}
/** The locked dev buy; also binds the vault. On a vault with dev-token milestones it must be the first trade on the curve. */
export async function devBuyInstruction(ctx: Ctx, p: DevBuyParams): Promise<TransactionInstruction> {
  const q = p.quote ?? SOL_QUOTE;
  const a = await pumpBuyAccounts(ctx.programId, p.mint, q);
  return getProgram(ctx.connection, ctx.programId)
    .methods.devBuy(bn(p.minTokensOut), bn(p.maxTokensOut ?? 0n), bn(p.minSeed), bn(p.maxSeed))
    .accountsStrict({
      ...a,
      authority: p.authority,
      devLockTokenAccount: devLockPda(ctx.programId, p.mint),
      quoteBondingCurve: q.kind === QUOTE_PUMP_COIN ? bondingCurvePda(q.mint) : null,
      milestones: p.hasMilestones ? milestonesPda(ctx.programId, p.mint) : null,
    })
    .remainingAccounts(await feeRecipientRemainingAccounts(ctx.connection, q, a.buybackFeeRecipient, "curve"))
    .instruction();
}

/** Refunds a dev-buy deposit that was never spent. Refused on a vault with dev-token milestones. */
export async function cancelDevBuyInstruction(ctx: Ctx, p: { mint: PublicKey; authority: PublicKey; quote?: QuoteRef }): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  const token = !isSolQuote(q);
  const inbox = inboxPda(ctx.programId, p.mint);
  return getProgram(ctx.connection, ctx.programId)
    .methods.cancelDevBuy()
    .accountsStrict({
      authority: p.authority,
      vault: vaultPda(ctx.programId, p.mint),
      inbox,
      systemProgram: SystemProgram.programId,
      inboxQuoteAccount: token ? tokenAta(q.mint, inbox, q.tokenProgram) : null,
      authorityQuoteAccount: token ? tokenAta(q.mint, p.authority, q.tokenProgram) : null,
      quoteMint: token ? q.mint : null,
      quoteTokenProgram: token ? q.tokenProgram : null,
    })
    .instruction();
}

/** Changes the rules (both splits, team, buyback limits, loyalty settings, reserve deadline). Fails once the vault is locked. A team slot whose wallet changes must be owed nothing. */
export function updateRulesInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey; rules: VaultRules }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.updateRules(rulesArgs(p.rules))
    .accountsStrict({ authority: p.authority, vault: vaultPda(programId, p.mint) })
    .remainingAccounts(teamAccounts(programId, p.mint, p.rules))
    .instruction();
}

/** The one knob left on a locked vault: buyback slippage, upward only (max 1000). */
export function raiseBuybackSlippageInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey; newSlippageBps: number }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.raiseBuybackSlippage(p.newSlippageBps)
    .accountsStrict({ authority: p.authority, vault: vaultPda(programId, p.mint) })
    .instruction();
}

/**
 * Recovers the launcher's own money from a vault whose coin can never be
 * bound. Before pump.fun has created the coin everything on the inbox comes
 * back; afterwards only the dev-buy deposit, the rent reserve and the rent
 * prepayment (creator fees that reached the inbox stay there for ever).
 */
export async function closeUnboundVaultInstruction(ctx: Ctx, p: { mint: PublicKey; authority: PublicKey; quote?: QuoteRef; hasMilestones?: boolean }): Promise<TransactionInstruction> {
  const v = p.quote && p.hasMilestones !== undefined ? null : await getVaultState(ctx.connection, p.mint, { programId: ctx.programId });
  const q = p.quote ?? v?.quote;
  if (!q) throw new Error(`no vault for ${p.mint.toBase58()} under this program`);
  const hasMs = p.hasMilestones ?? v?.hasMilestones ?? false;
  const token = !isSolQuote(q);
  const inbox = inboxPda(ctx.programId, p.mint);
  return getProgram(ctx.connection, ctx.programId)
    .methods.closeUnboundVault()
    .accountsStrict({
      authority: p.authority,
      vault: vaultPda(ctx.programId, p.mint),
      inbox,
      mint: p.mint,
      bondingCurve: bondingCurvePda(p.mint),
      quoteMint: q.mint,
      quoteBondingCurve: q.kind === QUOTE_PUMP_COIN ? bondingCurvePda(q.mint) : null,
      milestones: hasMs ? milestonesPda(ctx.programId, p.mint) : null,
      inboxQuoteAccount: token ? tokenAta(q.mint, inbox, q.tokenProgram) : null,
      authorityQuoteAccount: token ? tokenAta(q.mint, p.authority, q.tokenProgram) : null,
      quoteTokenProgram: token ? q.tokenProgram : null,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

// ---- fees in -----------------------------------------------------------------------
/**
 * Sweeps and collects bonding-curve creator fees and splits them. Permissionless.
 * The first collect that sees the curve complete books under the bonding split
 * and sets the graduation latch. On a coin pump.fun has taken over it makes no
 * pump.fun call and marks the vault detached.
 */
export async function collectInstruction(ctx: Ctx, p: { mint: PublicKey; cranker: PublicKey; quote?: QuoteRef }): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  return getProgram(ctx.connection, ctx.programId)
    .methods.collect()
    .accountsStrict(await collectAccounts(ctx.programId, p.mint, p.cranker, q))
    .instruction();
}

/** The same for a graduated coin: PumpSwap sweep, transfer to pump, collect, split. Needs the graduation latch (send `collect` first). */
export async function collectAmmInstruction(ctx: Ctx, p: { mint: PublicKey; cranker: PublicKey; quote?: QuoteRef }): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  return getProgram(ctx.connection, ctx.programId)
    .methods.collectAmm()
    .accountsStrict(await collectAmmAccounts(ctx.connection, ctx.programId, p.mint, p.cranker, q))
    .instruction();
}

const syncAccounts = (programId: PublicKey, mint: PublicKey, q: QuoteRef) => {
  const inbox = inboxPda(programId, mint);
  return { vault: vaultPda(programId, mint), inbox, bondingCurve: bondingCurvePda(mint), inboxQuoteAccount: isSolQuote(q) ? null : tokenAta(q.mint, inbox, q.tokenProgram) };
};
/** Splits quote that reached the vault any other way. Permissionless. Fails with `GraduationNotLatched` on a complete curve before the latch. */
export async function syncInstruction(ctx: Ctx, p: { mint: PublicKey; quote?: QuoteRef }): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  return getProgram(ctx.connection, ctx.programId).methods.sync().accountsStrict(syncAccounts(ctx.programId, p.mint, q)).instruction();
}

/** SOL coins only: unwraps wrapped SOL that someone routed to the inbox's WSOL account, then books it. */
export function unwrapQuoteInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  const inbox = inboxPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.unwrapQuote()
    .accountsStrict({ vault: vaultPda(programId, p.mint), inbox, inboxQuoteAccount: tokenAta(SOL_QUOTE.mint, inbox, TOKEN_PROGRAM_ID), quoteTokenProgram: TOKEN_PROGRAM_ID, bondingCurve: bondingCurvePda(p.mint) })
    .instruction();
}

/** Token-quote vaults only: sends lamports that strayed onto the inbox (above its reserve and rent prepayment) to the platform treasury. Permissionless. */
export function sweepInboxLamportsInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; treasury: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.sweepInboxLamports()
    .accountsStrict({ platform: platformPda(programId), vault: vaultPda(programId, p.mint), inbox: inboxPda(programId, p.mint), treasury: p.treasury, systemProgram: SystemProgram.programId })
    .instruction();
}

// ---- graduation and binding ---------------------------------------------------------
/** Records that the curve is complete; starts the waiting period of `latch_graduation`. Permissionless. */
export function noteCompletionInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.noteCompletion().accountsStrict({ vault: vaultPda(programId, p.mint), bondingCurve: bondingCurvePda(p.mint) }).instruction();
}
/** Sets the graduation latch without calling pump.fun: at once on a coin pump.fun took over, otherwise one hour after `note_completion`. Permissionless. */
export async function latchGraduationInstruction(ctx: Ctx, p: { mint: PublicKey; quote?: QuoteRef }): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  return getProgram(ctx.connection, ctx.programId).methods.latchGraduation().accountsStrict(syncAccounts(ctx.programId, p.mint, q)).instruction();
}
/** Marks the vault detached when pump.fun no longer pays the coin's creator fees to the inbox. Pass `pool: true` once the coin has graduated. Permissionless. */
export async function checkBindingInstruction(ctx: Ctx, p: { mint: PublicKey; pool?: boolean; quote?: QuoteRef }): Promise<TransactionInstruction> {
  const q = p.pool ? await resolveQuote(ctx, p.mint, p.quote) : SOL_QUOTE;
  return getProgram(ctx.connection, ctx.programId)
    .methods.checkBinding()
    .accountsStrict({ vault: vaultPda(ctx.programId, p.mint), bondingCurve: bondingCurvePda(p.mint), pool: p.pool ? canonicalPoolPda(p.mint, q.mint) : null })
    .instruction();
}

// ---- buyback ------------------------------------------------------------------------
export interface BuybackParams {
  mint: PublicKey;
  /** Needs 0.01 SOL spare: lent to the inbox for pump's rent and returned in the same instruction. */
  cranker: PublicKey;
  quote?: QuoteRef;
  /** In quote units. */
  spend: bigint;
  minTokensOut: bigint;
}
/** Buys on the bonding curve with the buyback bucket and burns what it bought. */
export async function buybackAndBurnInstruction(ctx: Ctx, p: BuybackParams): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  const a = await pumpBuyAccounts(ctx.programId, p.mint, q);
  return getProgram(ctx.connection, ctx.programId)
    .methods.buybackAndBurn(bn(p.spend), bn(p.minTokensOut))
    .accountsStrict({ ...a, cranker: p.cranker, pumpFeeProgram: PUMP_FEE_PROGRAM_ID })
    .remainingAccounts(await feeRecipientRemainingAccounts(ctx.connection, q, a.buybackFeeRecipient, "curve"))
    .instruction();
}
/** The same on the canonical PumpSwap pool of a graduated coin (needs the graduation latch). */
export async function buybackAndBurnAmmInstruction(ctx: Ctx, p: BuybackParams): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  const a = await buybackAmmAccounts(ctx.connection, ctx.programId, p.mint, p.cranker, q);
  return getProgram(ctx.connection, ctx.programId)
    .methods.buybackAndBurnAmm(bn(p.spend), bn(p.minTokensOut))
    .accountsStrict(a)
    .remainingAccounts(await feeRecipientRemainingAccounts(ctx.connection, q, a.buybackFeeRecipient, "pool"))
    .instruction();
}

// ---- payouts ------------------------------------------------------------------------
export interface PayTeamMemberParams {
  mint: PublicKey;
  /** Position in the vault's team list. */
  index: number;
  /** Must equal `vault.team[index].wallet`. */
  memberWallet: PublicKey;
  quote?: QuoteRef;
  /** Token quotes: signs and, with `createIfMissing`, pays the rent of the member's token account. */
  payer?: PublicKey;
  /** Token quotes: create the member's quote token account when it is missing (about 0.002 SOL from `payer`). Default false: the instruction then fails with `RecipientAccountMissing`. */
  createIfMissing?: boolean;
}
/** Pays one team member everything they are owed. Permissionless. */
export async function payTeamMemberInstruction(ctx: Ctx, p: PayTeamMemberParams): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  const token = !isSolQuote(q);
  if (token && !p.payer) throw new Error("a token-quote payout needs `payer`");
  const inbox = inboxPda(ctx.programId, p.mint);
  return getProgram(ctx.connection, ctx.programId)
    .methods.payTeamMember(p.index, p.createIfMissing ?? false)
    .accountsStrict({
      vault: vaultPda(ctx.programId, p.mint),
      inbox,
      memberWallet: p.memberWallet,
      systemProgram: SystemProgram.programId,
      payer: token ? p.payer! : null,
      inboxQuoteAccount: token ? tokenAta(q.mint, inbox, q.tokenProgram) : null,
      quoteMint: token ? q.mint : null,
      memberTokenAccount: token ? tokenAta(q.mint, p.memberWallet, q.tokenProgram) : null,
      quoteTokenProgram: token ? q.tokenProgram : null,
      associatedTokenProgram: token ? ASSOCIATED_TOKEN_PROGRAM_ID : null,
    })
    .instruction();
}

/** Pays the platform bucket to the treasury stored in the platform config (token quotes: into its quote token account, which must exist). Permissionless. */
export async function payPlatformInstruction(ctx: Ctx, p: { mint: PublicKey; treasury: PublicKey; quote?: QuoteRef }): Promise<TransactionInstruction> {
  const q = await resolveQuote(ctx, p.mint, p.quote);
  const token = !isSolQuote(q);
  const inbox = inboxPda(ctx.programId, p.mint);
  return getProgram(ctx.connection, ctx.programId)
    .methods.payPlatform()
    .accountsStrict({
      platform: platformPda(ctx.programId),
      vault: vaultPda(ctx.programId, p.mint),
      inbox,
      treasury: p.treasury,
      systemProgram: SystemProgram.programId,
      inboxQuoteAccount: token ? tokenAta(q.mint, inbox, q.tokenProgram) : null,
      quoteMint: token ? q.mint : null,
      treasuryTokenAccount: token ? tokenAta(q.mint, p.treasury, q.tokenProgram) : null,
      quoteTokenProgram: token ? q.tokenProgram : null,
    })
    .instruction();
}

/** Sends vested dev tokens (the creator portion only) to the creator wallet's token account, which must exist. Permissionless. */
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

// ---- milestones ---------------------------------------------------------------------
/**
 * One market reading for the coin's milestones. Permissionless, but it must be
 * ALONE in its transaction: only compute-budget instructions may accompany it,
 * and it cannot be called through another program.
 */
export async function observeMarketInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; quote?: QuoteRef; curveComplete?: boolean }): Promise<TransactionInstruction> {
  const curveKey = bondingCurvePda(p.mint);
  let complete = p.curveComplete;
  if (complete === undefined) {
    const info = await connection.getAccountInfo(curveKey, "confirmed");
    if (!info) throw new Error("the coin has no bonding curve");
    complete = info.data[48] !== 0;
  }
  let pool: { pool: PublicKey | null; poolBaseTokenAccount: PublicKey | null; poolQuoteTokenAccount: PublicKey | null } = { pool: null, poolBaseTokenAccount: null, poolQuoteTokenAccount: null };
  if (complete) {
    const q = await resolveQuote({ connection, programId }, p.mint, p.quote);
    const key = canonicalPoolPda(p.mint, q.mint);
    const info = await connection.getAccountInfo(key, "confirmed");
    if (!info || !info.owner.equals(PUMP_AMM_PROGRAM_ID)) throw new Error("the curve is complete and the pool does not exist yet: there is no market to read until pump.fun's migration runs");
    const d = decodePool(key, info.data);
    pool = { pool: key, poolBaseTokenAccount: d.poolBaseTokenAccount, poolQuoteTokenAccount: d.poolQuoteTokenAccount };
  }
  return getProgram(connection, programId)
    .methods.observeMarket()
    .accountsStrict({ vault: vaultPda(programId, p.mint), milestones: milestonesPda(programId, p.mint), bondingCurve: curveKey, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, ...pool })
    .instruction();
}
/** Fires the confirmed milestone: releases its burn-reserve share to the buyback bucket and its dev tokens to the pending pool. Permissionless. */
export function fireMilestoneInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.fireMilestone().accountsStrict({ vault: vaultPda(programId, p.mint), milestones: milestonesPda(programId, p.mint) }).instruction();
}
/** Moves the whole burn reserve to the buyback bucket once the deadline has passed or the vault is detached. Permissionless. */
export function releaseReserveInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.releaseReserve().accountsStrict({ vault: vaultPda(programId, p.mint) }).instruction();
}

// ---- loyalty sampling (rewards authority) ---------------------------------------------
const samplesAccounts = (programId: PublicKey, mint: PublicKey, rewardsAuthority: PublicKey) => ({ rewardsAuthority, platform: platformPda(programId), vault: vaultPda(programId, mint) });
/** Opens a sampling period: `commitment = keccak(seed || vault || index u64 LE)` with index = the vault's `samplePeriodIndex + 1` (see `sampleCommitment`). */
export function commitSamplesInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; rewardsAuthority: PublicKey; commitment: Uint8Array; periodSlots: bigint | number }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.commitSamples(bytes32(p.commitment, "commitment"), bn(p.periodSlots)).accountsStrict(samplesAccounts(programId, p.mint, p.rewardsAuthority)).instruction();
}
/** Closes the open period by revealing its seed (only after the period has ended). */
export function revealSamplesInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; rewardsAuthority: PublicKey; seed: Uint8Array }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.revealSamples(bytes32(p.seed, "seed")).accountsStrict(samplesAccounts(programId, p.mint, p.rewardsAuthority)).instruction();
}
/** Reveals the open period and commits the next one in one instruction. */
export function rollSamplesInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; rewardsAuthority: PublicKey; seed: Uint8Array; nextCommitment: Uint8Array; nextPeriodSlots: bigint | number }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.rollSamples(bytes32(p.seed, "seed"), bytes32(p.nextCommitment, "next commitment"), bn(p.nextPeriodSlots))
    .accountsStrict(samplesAccounts(programId, p.mint, p.rewardsAuthority))
    .instruction();
}
/** Abandons a period that cannot be revealed: the guardian at any time, the rewards authority one extra period after its end. */
export function abandonSamplesInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; signer: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.abandonSamples().accountsStrict({ signer: p.signer, platform: platformPda(programId), vault: vaultPda(programId, p.mint) }).instruction();
}

// ---- fee epochs (holder rewards in the quote token) -------------------------------------
export interface PostRewardsEpochParams {
  mint: PublicKey;
  /** Must be the platform's rewards authority; signs and pays the epoch account's rent. */
  rewardsAuthority: PublicKey;
  /** The vault's `nextEpoch` at the time of posting. */
  epochId: bigint;
  merkleRoot: Uint8Array;
  /** In quote units; at most half of the holder bucket. */
  totalAmount: bigint;
  numLeaves: number;
  claimWindowSecs: number;
  /** keccak256 of the published epoch file (`epochFileCommitment`); 32 zero bytes when none is published. */
  commitment: Uint8Array;
  /** Token quotes: the smallest leaf, at least `totalAmount / 64000` and at least 1. Ignored for SOL (the rent-exempt minimum applies). */
  minLeafAmount?: bigint;
}
export function postRewardsEpochInstruction({ connection, programId }: Ctx, p: PostRewardsEpochParams): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.postRewardsEpoch(bytes32(p.merkleRoot, "merkle root"), bn(p.totalAmount), p.numLeaves, bn(p.claimWindowSecs), bytes32(p.commitment, "commitment"), bn(p.minLeafAmount ?? 0n))
    .accountsStrict({ rewardsAuthority: p.rewardsAuthority, platform: platformPda(programId), vault, epoch: epochPda(programId, vault, p.epochId), systemProgram: SystemProgram.programId })
    .instruction();
}

export interface ClaimRewardParams {
  mint: PublicKey;
  epochId: bigint;
  index: number;
  /** The wallet in the leaf. It receives the payout and does not have to sign: anyone may crank a claim. */
  holder: PublicKey;
  amount: bigint;
  proof: Uint8Array[];
  quote?: QuoteRef;
  /** Token quotes: signs and, with `createIfMissing`, pays the rent of the holder's token account. */
  payer?: PublicKey;
  /** Token quotes: create the holder's quote token account when missing. Default false (`RecipientAccountMissing`). */
  createIfMissing?: boolean;
}
/** Pays one leaf of a fee epoch: lamports for a SOL coin (`claim_reward`), the quote token otherwise (`claim_reward_token`). */
export async function claimRewardInstruction(ctx: Ctx, p: ClaimRewardParams): Promise<TransactionInstruction> {
  const { connection, programId } = ctx;
  const q = await resolveQuote(ctx, p.mint, p.quote);
  const vault = vaultPda(programId, p.mint);
  const inbox = inboxPda(programId, p.mint);
  const proof = p.proof.map((x) => Array.from(x));
  if (isSolQuote(q)) {
    return getProgram(connection, programId)
      .methods.claimReward(p.index, bn(p.amount), proof)
      .accountsStrict({ vault, inbox, epoch: epochPda(programId, vault, p.epochId), holder: p.holder, systemProgram: SystemProgram.programId })
      .instruction();
  }
  if (!p.payer) throw new Error("a token-quote claim needs `payer`");
  return getProgram(connection, programId)
    .methods.claimRewardToken(p.index, bn(p.amount), proof, p.createIfMissing ?? false)
    .accountsStrict({
      payer: p.payer,
      vault,
      inbox,
      inboxQuoteAccount: tokenAta(q.mint, inbox, q.tokenProgram),
      quoteMint: q.mint,
      epoch: epochPda(programId, vault, p.epochId),
      holder: p.holder,
      holderTokenAccount: tokenAta(q.mint, p.holder, q.tokenProgram),
      quoteTokenProgram: q.tokenProgram,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

/** Closes a fee epoch after its window, returning unclaimed quote to the holder bucket and the rent to `payer` (the key that posted it). Permissionless. */
export function expireRewardsEpochInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; epochId: bigint; payer: PublicKey }): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId).methods.expireRewardsEpoch().accountsStrict({ vault, epoch: epochPda(programId, vault, p.epochId), payer: p.payer }).instruction();
}
/** Guardian veto of a fee epoch, before it expires. Unclaimed quote returns to the holder bucket. */
export function cancelRewardsEpochInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; epochId: bigint; guardian: PublicKey; payer: PublicKey }): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.cancelRewardsEpoch()
    .accountsStrict({ guardian: p.guardian, platform: platformPda(programId), vault, epoch: epochPda(programId, vault, p.epochId), payer: p.payer })
    .instruction();
}

// ---- dev-token epochs (F5) ----------------------------------------------------------------
export interface PostDevEpochParams {
  mint: PublicKey;
  rewardsAuthority: PublicKey;
  /** The vault's `nextDevEpoch` at the time of posting. */
  epochId: bigint;
  merkleRoot: Uint8Array;
  /** Coin base units; at most what the named milestone released and no epoch holds yet. */
  totalTokens: bigint;
  /** At most 10000. */
  numLeaves: number;
  /** At least max(totalTokens / 10000, 1). */
  minLeafAmount: bigint;
  claimWindowSecs: number;
  commitment: Uint8Array;
  /** The fired milestone this epoch pays. */
  milestoneIndex: number;
}
export function postDevEpochInstruction({ connection, programId }: Ctx, p: PostDevEpochParams): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.postDevEpoch(bytes32(p.merkleRoot, "merkle root"), bn(p.totalTokens), p.numLeaves, bn(p.minLeafAmount), bn(p.claimWindowSecs), bytes32(p.commitment, "commitment"), p.milestoneIndex)
    .accountsStrict({
      rewardsAuthority: p.rewardsAuthority,
      platform: platformPda(programId),
      vault,
      milestones: milestonesPda(programId, p.mint),
      epoch: devEpochPda(programId, vault, p.epochId),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

export interface ClaimDevTokensParams {
  mint: PublicKey;
  epochId: bigint;
  index: number;
  /** The wallet in the leaf; receives the coins and does not have to sign. */
  holder: PublicKey;
  amount: bigint;
  proof: Uint8Array[];
  /** Signs; with `createIfMissing` pays the rent of the holder's coin account. */
  payer: PublicKey;
  /** Default false: fails with `RecipientAccountMissing` when the holder has no coin account. */
  createIfMissing?: boolean;
}
/** Pays one leaf of a dev-token epoch from the dev lock into the holder's coin account. */
export function claimDevTokensInstruction({ connection, programId }: Ctx, p: ClaimDevTokensParams): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.claimDevTokens(
      p.index,
      bn(p.amount),
      p.proof.map((x) => Array.from(x)),
      p.createIfMissing ?? false,
    )
    .accountsStrict({
      payer: p.payer,
      vault,
      inbox: inboxPda(programId, p.mint),
      mint: p.mint,
      devLockTokenAccount: devLockPda(programId, p.mint),
      epoch: devEpochPda(programId, vault, p.epochId),
      holder: p.holder,
      holderTokenAccount: tokenAta(p.mint, p.holder),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}
/** Closes a dev-token epoch after its window. Unclaimed tokens are BURNED. Permissionless. */
export function expireDevEpochInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; epochId: bigint; payer: PublicKey }): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.expireDevEpoch()
    .accountsStrict({ vault, inbox: inboxPda(programId, p.mint), mint: p.mint, devLockTokenAccount: devLockPda(programId, p.mint), epoch: devEpochPda(programId, vault, p.epochId), payer: p.payer, tokenProgram: TOKEN_2022_PROGRAM_ID })
    .instruction();
}
/** Guardian veto of a dev-token epoch, before it expires. Unclaimed tokens return to the milestone's pending amount. */
export function cancelDevEpochInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; epochId: bigint; guardian: PublicKey; payer: PublicKey }): Promise<TransactionInstruction> {
  const vault = vaultPda(programId, p.mint);
  return getProgram(connection, programId)
    .methods.cancelDevEpoch()
    .accountsStrict({ guardian: p.guardian, platform: platformPda(programId), vault, milestones: milestonesPda(programId, p.mint), epoch: devEpochPda(programId, vault, p.epochId), payer: p.payer })
    .instruction();
}

// ---- platform roles -------------------------------------------------------------------------
/** The pending admin takes over. */
export function acceptAdminInstruction({ connection, programId }: Ctx, p: { pendingAdmin: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.acceptAdmin().accountsStrict({ pendingAdmin: p.pendingAdmin, platform: platformPda(programId) }).instruction();
}
/** Applies a pending rewards-authority change once its 48 hour time lock has passed. Permissionless. */
export function applyRewardsAuthorityInstruction({ connection, programId }: Ctx): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.applyRewardsAuthority().accountsStrict({ platform: platformPda(programId) }).instruction();
}
/** Guardian veto of a pending rewards-authority change. */
export function vetoRewardsAuthorityInstruction({ connection, programId }: Ctx, p: { guardian: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.vetoRewardsAuthority().accountsStrict({ guardian: p.guardian, platform: platformPda(programId) }).instruction();
}
/** Hands the guardian role to a new key; both sign. */
export function setGuardianInstruction({ connection, programId }: Ctx, p: { guardian: PublicKey; newGuardian: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.setGuardian().accountsStrict({ guardian: p.guardian, newGuardian: p.newGuardian, platform: platformPda(programId) }).instruction();
}

// ---- version 3: F1, the two stall fallbacks ---------------------------------------------------
/**
 * F1: moves the whole holder bucket to the buyback once it has sat unpaid for
 * the coin's stall period. Permissionless, and refused unless the creator
 * switched the rule on, the bucket is at or above its floor
 * (`rewardsStallFloor`) and the clock (`rewardsStallAt`) has run out.
 * `rewards_reserved_amount`, which belongs to rounds already posted, is never
 * touched.
 */
export function releaseStalledRewardsInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.releaseStalledRewards().accountsStrict({ vault: vaultPda(programId, p.mint) }).instruction();
}

/**
 * F1: burns one fired milestone's dev tranche when no dev round has handed it
 * out for a full stall period. Permissionless. The notice runs from the
 * latest of the firing, the last dev round and the notice anchor
 * (`devStallAt`), so a cancelled round cannot be burned in the same breath.
 * The coin's mint is Token-2022, so the token program is the 2022 one.
 */
export function burnStalledDevTokensInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; milestoneIndex: number }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.burnStalledDevTokens(p.milestoneIndex)
    .accountsStrict({
      vault: vaultPda(programId, p.mint),
      milestones: milestonesPda(programId, p.mint),
      inbox: inboxPda(programId, p.mint),
      mint: p.mint,
      devLockTokenAccount: devLockPda(programId, p.mint),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    })
    .instruction();
}

// ---- version 3: F5, the creator holds its fee share first --------------------------------------
/**
 * F5: the creator collects the held share and it is credited to the team by
 * their basis points. Only inside the collect window (the hold's end plus
 * TRIAL_COMMIT_WINDOW_SECS) and only by the vault authority. It does not lock
 * the rules.
 */
export function commitTrialInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.commitTrial()
    .accountsStrict({ authority: p.authority, vault: vaultPda(programId, p.mint) })
    .instruction();
}
/** F5: the creator gives the held share up early: it goes to buy and burn and the rules lock for good. Vault authority, inside the window. */
export function walkAwayInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; authority: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.walkAway()
    .accountsStrict({ authority: p.authority, vault: vaultPda(programId, p.mint) })
    .instruction();
}
/**
 * F5: settles a hold whose collect window has passed: the share goes to buy
 * and burn and the rules lock. Permissionless, and not needed for the money to
 * move, because the next booking settles a lapsed hold by itself; it is there
 * so the vault's state can be made true without waiting for income.
 */
export function settleTrialInstruction({ connection, programId }: Ctx, p: { mint: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId).methods.settleTrial().accountsStrict({ vault: vaultPda(programId, p.mint) }).instruction();
}

// ---- version 3: F7, team shares held for a claim link ------------------------------------------
export interface RegisterHeldShareParams {
  mint: PublicKey;
  /** Team index 0 to 7. The slot's HeldShare address becomes `team[slot].wallet` at `init_vault`. */
  slot: number;
  /** Pays the rent (about 0.0019 SOL) and is the only key that may close the account later. Signs. */
  payer: PublicKey;
  /** The one-off key inside the claim link (`newClaimKey`). Signs nothing here. */
  claimKey: PublicKey;
  /** Unix seconds: 30 to 730 days from now. */
  deadlineTs: number | bigint;
}
/**
 * F7: registers a held team slot. It must run BEFORE the vault exists, in the
 * same transaction as `init_vault`, and the coin's mint keypair has to sign:
 * that is the only proof of "this is the launcher" at that point, and it is
 * also why a share can never be registered for a coin that already trades.
 */
export function registerHeldShareInstruction({ connection, programId }: Ctx, p: RegisterHeldShareParams): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.registerHeldShare(p.slot, p.claimKey, bn(p.deadlineTs))
    .accountsStrict({
      payer: p.payer,
      mint: p.mint,
      vault: vaultPda(programId, p.mint),
      heldShare: heldSharePda(programId, p.mint, p.slot),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}
/**
 * F7: the claim link points a held slot at a real wallet, once. Signed by the
 * claim key alone, so no wallet has to prove anything. The new wallet must
 * pass the team rules and must not already be on the team.
 */
export function claimHeldShareInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; slot: number; claimKey: PublicKey; newWallet: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.claimHeldShare(p.slot)
    .accountsStrict({
      claimKey: p.claimKey,
      vault: vaultPda(programId, p.mint),
      heldShare: heldSharePda(programId, p.mint, p.slot),
      newWallet: p.newWallet,
    })
    .instruction();
}
/**
 * F7: after the deadline anyone may close the link off: what the slot is owed
 * moves to buy and burn, its `held_expired` bit is set, and every later fee
 * for that slot books to the buyback too. The slot keeps the HeldShare
 * address for good.
 */
export function expireHeldShareInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; slot: number }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.expireHeldShare(p.slot)
    .accountsStrict({ vault: vaultPda(programId, p.mint), heldShare: heldSharePda(programId, p.mint, p.slot) })
    .instruction();
}
/**
 * F7: gives the rent back to whoever paid it, once the share is spent (the
 * vault never came to exist, or the slot was claimed or expired). An address
 * closed this way can never be registered again while the vault exists.
 */
export function closeHeldShareInstruction({ connection, programId }: Ctx, p: { mint: PublicKey; slot: number; payer: PublicKey }): Promise<TransactionInstruction> {
  return getProgram(connection, programId)
    .methods.closeHeldShare(p.slot)
    .accountsStrict({ payer: p.payer, vault: vaultPda(programId, p.mint), heldShare: heldSharePda(programId, p.mint, p.slot) })
    .instruction();
}
