// F1: the crank planner. Everything a coin's vault needs done to it can be
// sent by any wallet, and this module is how a wallet with no role, no
// database and no key of ours finds out WHAT is ready and builds it.
//
// `planCranks` reads only the chain (and, for claims, the published epoch
// files, each checked against the chain before a proof is taken from it) and
// returns the actions whose program checks would pass now. It never signs and
// never sends, and it never returns an action that needs a signer other than
// `cranker`. The money always goes where the vault's rules say: a crank pays
// its sender nothing.
//
// Three rules live here and nowhere else (PLAN section 6):
//
//  1. The fallback latch waits for the normal route. `latch_graduation` is
//     never offered while a simulated `collect` succeeds (that collect sets
//     the latch itself and books the curve's fees under the bonding split),
//     nor while the curve still holds a creator fee of this coin.
//
//  2. `collect_amm_fallback` is pump.fun's documented single-creator route
//     (PumpSwap `sweep_creator_fee`, `collect_coin_creator_fee` into the
//     inbox's quote account, then our `unwrap_quote` or `sync`). It is offered
//     only when `collect_amm` fails simulation INSIDE PumpSwap and the pool
//     still names the inbox. A failure of our own checks never opens it.
//
//  3. Who pays rent on a SOL pool. MEASURED (tests/p0-compat.test.ts E1d,
//     local mainnet snapshot of 2026-11-28): the first PumpSwap sweep of a
//     coin's life creates PumpSwap's creator-vault wrapped-SOL account and the
//     SENDER pays its rent (2,039,280 lamports), once; PumpSwap does not close
//     it, so every later call costs the transaction fee only. So on a SOL pool
//     whose account does not exist yet, `collect_amm` is skipped until what it
//     would book reaches both the collect threshold and that rent, and the
//     action says what the sender gives up.
//
// Browser-safe: `connection` is always a parameter, `fetch` is the platform's.
import { Buffer } from "buffer";
import { ComputeBudgetProgram, type Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import {
  INBOX_RESERVE_LAMPORTS,
  MAX_BUYBACK_SLIPPAGE_BPS,
  MAX_TRANSACTION_BYTES,
  LATCH_FALLBACK_SECS,
  MILESTONE_REARM_COOLDOWN_SECS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  RENT_CUSHION_LAMPORTS,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  TRIAL_COMMIT_WINDOW_SECS,
  TRIAL_STATE,
  WSOL_MINT,
} from "./constants.js";
import { decodePumpError } from "./errors.js";
import { epochFileVersion, type EpochFile } from "./epoch-file.js";
import { parseVaultEvents } from "./events.js";
import { fetchPumpFees } from "./fees.js";
import { PUMP_DISCRIMINATORS } from "./generated/pump-layout.js";
import {
  activateInstruction,
  burnStalledDevTokensInstruction,
  buybackAndBurnAmmInstruction,
  buybackAndBurnInstruction,
  checkBindingInstruction,
  claimDevTokensInstruction,
  claimRewardInstruction,
  collectAmmInstruction,
  collectInstruction,
  expireDevEpochInstruction,
  expireHeldShareInstruction,
  expireRewardsEpochInstruction,
  fireMilestoneInstruction,
  latchGraduationInstruction,
  noteCompletionInstruction,
  observeMarketInstruction,
  payPlatformInstruction,
  payTeamMemberInstruction,
  releaseDevTokensInstruction,
  releaseReserveInstruction,
  releaseStalledRewardsInstruction,
  settleTrialInstruction,
  syncInstruction,
  unwrapQuoteInstruction,
  type Ctx,
} from "./instructions.js";
import { buybackSpendBounds, chooseBuybackSpend, curveBuybackPlan, curveMarketCap, devReleasable, devStallAt, devVested, maxBig, poolBuybackPlan, poolMarketCap, rewardsStallAt, type BuybackPlan } from "./math.js";
import { buildRewardTree, toHex } from "./merkle.js";
import { ammCreatorVaultAuthorityPda, ammEventAuthorityPda, heldSharePda, inboxPda, pumpGlobalPda } from "./pda.js";
import { tokenAta } from "./pump.js";
import { isCustomQuote, isSolQuote, type QuoteRef } from "./quote.js";
import { epochFileCommitment } from "./rewards.js";
import {
  getCoinMarket,
  getHeldShares,
  getMilestones,
  getPlatformState,
  getVaultState,
  isRewardClaimed,
  listRewardEpochs,
  tokenAccountAmount,
  type CoinMarket,
  type CurveState,
  type EpochAsset,
  type PoolState,
  type RewardEpochState,
  type VaultState,
} from "./state.js";

// ---- kinds and the action a plan returns --------------------------------------------

/** Every action the planner can offer, in the order a plan lists them. */
export const CRANK_KINDS = [
  "activate",
  "check_binding",
  "collect",
  "unwrap_quote",
  "collect_amm",
  "collect_amm_fallback",
  "note_completion",
  "latch_graduation",
  "migrate",
  "release_reserve",
  "settle_trial",
  "expire_held_share",
  "buyback",
  "buyback_amm",
  "pay_team_member",
  "pay_platform",
  "release_dev_tokens",
  "fire_milestone",
  "observe_market",
  "release_stalled_rewards",
  "burn_stalled_dev_tokens",
  "expire_epoch",
  "claim",
] as const;
export type CrankKind = (typeof CRANK_KINDS)[number];

export interface CrankThresholds {
  /** A collect is offered once it would book at least this (lamports, SOL coins). The latching collect ignores it. */
  minCollect: bigint;
  /** A team or platform payout is offered once the amount owed reaches this (lamports, SOL coins). */
  minPayout: bigint;
  /** Buyback slippage. The program clamps it to the vault's own tolerance, which is also the default. */
  slippageBps: number;
  /** Most reward leaves one plan pays out. */
  maxClaims: number;
  /** Token-quote coins: both thresholds are the coin's seed divided by this (never below 1 unit). */
  tokenQuoteDivisor: bigint;
}
export const DEFAULT_CRANK_THRESHOLDS: CrankThresholds = Object.freeze({
  minCollect: 5_000_000n,
  minPayout: 10_000_000n,
  slippageBps: MAX_BUYBACK_SLIPPAGE_BPS,
  maxClaims: 10,
  tokenQuoteDivisor: 3_000n,
});

/**
 * The program's waiting periods the planner mirrors. The defaults are the
 * production constants; a program built with other values (the local test
 * build) needs them passed, or the planner simply offers those actions later
 * than the program would allow.
 */
export interface CrankTimelocks {
  latchFallbackSecs: number;
  rearmCooldownSecs: number;
  trialCommitWindowSecs: number;
}
export const DEFAULT_CRANK_TIMELOCKS: CrankTimelocks = Object.freeze({
  latchFallbackSecs: LATCH_FALLBACK_SECS,
  rearmCooldownSecs: MILESTONE_REARM_COOLDOWN_SECS,
  trialCommitWindowSecs: TRIAL_COMMIT_WINDOW_SECS,
});

export interface CrankAction {
  kind: CrankKind;
  /** One transaction's worth, in order. No compute-budget instruction: `buildCrankTransaction` adds it. */
  instructions: TransactionInstruction[];
  computeUnits: number;
  /** `observe_market` must be the only instruction of its transaction (compute-budget instructions aside). */
  alone: boolean;
  /** Lamports the sender lends and gets back inside the same instruction (0.01 SOL on a buyback). */
  lends: bigint;
  /** Quote units or coin base units the action moves, for display. Null when it moves nothing or the figure is not known before sending. */
  amount: bigint | null;
  /** Plain facts for a row or a log line. Never a promise, never a price. */
  detail: Record<string, string>;
}

// ---- epoch files -----------------------------------------------------------------------

/** Returns the text of one published epoch file, or null when the source does not have it. */
export type EpochFileSource = (mint: PublicKey, asset: EpochAsset, epochId: bigint) => Promise<string | null>;

/**
 * Epoch files over HTTP: `GET <base>/epoch-files/<mint>/<asset>/<epoch id>.json`,
 * the path the keeper serves. Any mirror will do: `claimsFromEpochFile` checks
 * every file against the chain, so a source can withhold a file but cannot
 * hand out a wrong proof.
 */
export const httpEpochFiles = (baseUrl: string): EpochFileSource => {
  const base = baseUrl.replace(/\/+$/, "");
  return async (mint, asset, epochId) => {
    try {
      const r = await fetch(`${base}/epoch-files/${mint.toBase58()}/${asset}/${epochId.toString()}.json`);
      if (!r.ok) return null;
      const text = await r.text();
      // A mirror may wrap the file: `{ ..., body: "<the stored text>" }`, as the
      // site's own route does. The body is the file; it is still checked
      // against the chain by `claimsFromEpochFile`.
      try {
        const j = JSON.parse(text) as { body?: unknown; leaves?: unknown };
        if (j && typeof j === "object" && typeof j.body === "string" && j.leaves === undefined) return j.body;
      } catch {
        // not JSON: hand it on, the caller refuses it
      }
      return text;
    } catch {
      return null;
    }
  };
};

export interface EpochClaim {
  index: number;
  holder: PublicKey;
  amount: bigint;
  proof: Uint8Array[];
}

/**
 * The open claims of one reward round, with their proofs, taken from the
 * round's published file. Throws unless `keccak256(text)` is the epoch
 * account's `commitment` AND the tree rebuilt from the file's leaves has the
 * on-chain merkle root, so a mirror cannot hand out a wrong proof. Leaves the
 * chain already marks as claimed are left out.
 */
export function claimsFromEpochFile(text: string, epoch: RewardEpochState): EpochClaim[] {
  if (toHex(epochFileCommitment(text)) !== toHex(epoch.commitment)) throw new Error("this is not the file the epoch account commits to (its hash differs from the on-chain commitment)");
  let f: EpochFile;
  try {
    f = JSON.parse(text) as EpochFile;
  } catch {
    throw new Error("the epoch file is not JSON");
  }
  if (epochFileVersion(f) === null) throw new Error("the epoch file is of a version this build does not know");
  if (!Array.isArray(f.leaves) || f.leaves.length === 0) throw new Error("the epoch file lists no leaves");
  if (f.leaves.length !== epoch.numLeaves) throw new Error(`the epoch file lists ${f.leaves.length} leaves, the epoch account ${epoch.numLeaves}`);
  // the leaf hash covers the epoch account's own address: the one read from the chain, never the one the file names
  const leaves = f.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: BigInt(l.amount) }));
  const tree = buildRewardTree(epoch.address, leaves);
  if (toHex(tree.root) !== toHex(epoch.merkleRoot)) throw new Error("the leaves in the epoch file do not give the on-chain merkle root");
  return leaves.filter((l) => !isRewardClaimed(epoch, l.index)).map((l) => ({ index: l.index, holder: l.holder, amount: l.amount, proof: tree.proof(l.index) }));
}

// ---- the collect rules (pure) ----------------------------------------------------------

/** What simulating one collect instruction said. */
export interface CollectSimulation {
  /**
   * False when the simulation did not get as far as the program (the sender's
   * account does not exist, the RPC refused). Such a result decides nothing:
   * it is neither "collect works" nor "collect is broken".
   */
  ran: boolean;
  ok: boolean;
  /** `FeesCollected.amount` when it succeeded. */
  booked: bigint | null;
  logs: readonly string[];
}

export interface CollectRulesInput {
  vault: Pick<VaultState, "active" | "graduated" | "inbox" | "quote" | "completionNotedAt">;
  curve: Pick<CurveState, "complete" | "creator" | "isHolderReward" | "creatorFeeWaiting"> | null;
  pool: Pick<PoolState, "coinCreator" | "creatorFeesWaiting"> | null;
  /** Chain time, unix seconds. */
  now: bigint;
  /** The collect threshold in the coin's quote units. */
  minCollect: bigint;
  latchFallbackSecs: number;
  /** Null: not simulated (the instruction does not apply, or the caller did not ask). */
  collect: CollectSimulation | null;
  collectAmm: CollectSimulation | null;
  /** Whether PumpSwap's creator-vault quote account of the inbox exists (rule 3 of the header). */
  ammCreatorVaultAccountExists: boolean;
  /** Wrapped SOL sitting on the inbox's own token account (SOL coins), 0 when there is none. */
  inboxWrappedSol: bigint;
}

export interface CollectDecision {
  kind: "collect" | "unwrap_quote" | "collect_amm" | "collect_amm_fallback" | "note_completion" | "latch_graduation";
  /** What it would book, when a simulation said. */
  amount: bigint | null;
  /** Lamports of account rent the sender pays and does not get back. */
  senderRent: bigint;
  /** Why it is offered, in a few plain words. */
  why: string;
}

/**
 * Which of the six collect-side actions are due, from accounts already read
 * and simulations already run. Pure, so the three rules of the header can be
 * tested without a chain and so the keeper can apply the very same rule.
 *
 * `collect_amm_fallback` is a CANDIDATE here: the caller simulates the
 * fallback sequence too and drops it when that fails.
 */
export function decideCollectCranks(i: CollectRulesInput): CollectDecision[] {
  const out: CollectDecision[] = [];
  const v = i.vault;
  if (!v.active) return out;
  const curveComplete = !!i.curve?.complete;
  const latching = curveComplete && !v.graduated;
  const attached = !!i.curve && i.curve.creator.equals(v.inbox) && !i.curve.isHolderReward;

  // collect: the curve keeps its own creator-fee bucket until it is swept, also after graduation
  const c = i.collect;
  if (c?.ran && c.ok) {
    if (latching) out.push({ kind: "collect", amount: c.booked, senderRent: 0n, why: "the curve is complete: this collect books its fees under the bonding split and sets the graduation latch" });
    else if (c.booked !== null && c.booked >= i.minCollect) out.push({ kind: "collect", amount: c.booked, senderRent: 0n, why: "creator fees are waiting" });
  }

  // wrapped SOL somebody routed to the inbox's own token account
  if (isSolQuote(v.quote) && i.inboxWrappedSol >= i.minCollect && i.inboxWrappedSol > 0n && !latching) {
    out.push({ kind: "unwrap_quote", amount: null, senderRent: 0n, why: "wrapped SOL is sitting on the vault's token account" });
  }

  // collect_amm, or the documented route when PumpSwap itself refuses ours
  const a = i.collectAmm;
  if (v.graduated && i.pool && a?.ran) {
    const firstSweepRent = isSolQuote(v.quote) && !i.ammCreatorVaultAccountExists && i.pool.creatorFeesWaiting > 0n && !!i.pool.coinCreator?.equals(v.inbox) ? TOKEN_ACCOUNT_RENT_LAMPORTS : 0n;
    if (a.ok) {
      if (a.booked !== null && a.booked >= maxBig(i.minCollect, firstSweepRent)) {
        out.push({
          kind: "collect_amm",
          amount: a.booked,
          senderRent: firstSweepRent,
          why: firstSweepRent > 0n ? "pool creator fees are waiting; this first sweep also pays for pump.fun's creator vault account, once" : "pool creator fees are waiting",
        });
      }
    } else if (decodePumpError([...a.logs]).program === "pumpswap" && !!i.pool.coinCreator?.equals(v.inbox)) {
      out.push({ kind: "collect_amm_fallback", amount: null, senderRent: 0n, why: "PumpSwap refused the usual route: pump.fun's documented single-creator route instead" });
    }
  }

  // the latch without pump.fun: only once the normal route has really failed
  if (latching && c?.ran && !c.ok) {
    if (!attached) {
      out.push({ kind: "latch_graduation", amount: null, senderRent: 0n, why: "pump.fun pays this coin's creator fees elsewhere now: the latch needs no wait" });
    } else if (v.completionNotedAt === 0n) {
      out.push({ kind: "note_completion", amount: null, senderRent: 0n, why: "the collect that should latch graduation is failing: this starts the wait for the fallback latch" });
    } else if (i.now - v.completionNotedAt >= BigInt(i.latchFallbackSecs) && (i.curve?.creatorFeeWaiting ?? 0n) === 0n) {
      out.push({ kind: "latch_graduation", amount: null, senderRent: 0n, why: "the wait is over and nothing is parked on the curve" });
    }
  }
  return out;
}

// ---- PumpSwap's documented single-creator route ---------------------------------------

/** PumpSwap `collect_coin_creator_fee`: the inbox's creator vault account to the inbox's own quote account. Nobody but the fee payer signs, and it names no protocol fee recipient. */
function collectCoinCreatorFeeInstruction(inbox: PublicKey, q: QuoteRef): TransactionInstruction {
  const authority = ammCreatorVaultAuthorityPda(inbox);
  const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  const rw = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  return new TransactionInstruction({
    programId: PUMP_AMM_PROGRAM_ID,
    keys: [ro(q.mint), ro(q.tokenProgram), ro(inbox), ro(authority), rw(tokenAta(q.mint, authority, q.tokenProgram)), rw(tokenAta(q.mint, inbox, q.tokenProgram)), ro(ammEventAuthorityPda()), ro(PUMP_AMM_PROGRAM_ID)],
    data: Buffer.from(PUMP_DISCRIMINATORS.pumpAmm.instructions.collectCoinCreatorFee),
  });
}

/**
 * The fallback for a graduated coin whose `collect_amm` PumpSwap refuses, as
 * one transaction: PumpSwap's own sweep, `collect_coin_creator_fee` into the
 * inbox's quote account, then the vault's `unwrap_quote` (SOL) or `sync`
 * (token quote), which books it under the graduated split. Measured in
 * tests/p0-compat.test.ts E1e. On a SOL coin the sender pays the rent of the
 * inbox's wrapped-SOL account and the vault keeps it when the account closes.
 */
export async function collectAmmFallbackInstructions(ctx: Ctx, p: { mint: PublicKey; cranker: PublicKey; quote: QuoteRef }): Promise<TransactionInstruction[]> {
  const inbox = inboxPda(ctx.programId, p.mint);
  const q = p.quote;
  const out: TransactionInstruction[] = [await PUMP_SDK.sweepPoolCreatorFeeInstruction({ payer: p.cranker, mint: p.mint, coinCreator: inbox, quoteMint: q.mint, quoteTokenProgram: q.tokenProgram })];
  if (isSolQuote(q)) out.push(createAssociatedTokenAccountIdempotentInstruction(p.cranker, tokenAta(WSOL_MINT, inbox, TOKEN_PROGRAM_ID), inbox, WSOL_MINT, TOKEN_PROGRAM_ID));
  out.push(collectCoinCreatorFeeInstruction(inbox, q));
  out.push(isSolQuote(q) ? await unwrapQuoteInstruction(ctx, { mint: p.mint }) : await syncInstruction(ctx, { mint: p.mint, quote: q }));
  return out;
}

// ---- simulation ------------------------------------------------------------------------

const budget = (units: number, microLamports?: number): TransactionInstruction[] => {
  const pre = [ComputeBudgetProgram.setComputeUnitLimit({ units })];
  if (microLamports && microLamports > 0) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports }));
  return pre;
};
const compile = (payer: PublicKey, blockhash: string, ixs: TransactionInstruction[]) => new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
// a placeholder the node replaces (simulation) or that only has to be 32 bytes (size checks)
const NO_BLOCKHASH = PublicKey.default.toBase58();
const size = (payer: PublicKey, ixs: TransactionInstruction[]): number => {
  try {
    return compile(payer, NO_BLOCKHASH, [...budget(200_000), ...ixs]).serialize().length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

async function simulateInstructions(connection: Connection, programId: PublicKey, payer: PublicKey, ixs: TransactionInstruction[], cu: number): Promise<CollectSimulation> {
  try {
    const r = await connection.simulateTransaction(compile(payer, NO_BLOCKHASH, [...budget(cu), ...ixs]), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
    const logs = r.value.logs ?? [];
    const err = r.value.err;
    if (!err) {
      const booked = parseVaultEvents(programId, logs)
        .filter((e) => e.name === "FeesCollected")
        .pop()?.data.amount;
      return { ran: true, ok: true, booked: typeof booked === "bigint" ? booked : null, logs };
    }
    // only a failure of an instruction says something about the program; anything else (no fee payer, say) says nothing
    const ran = typeof err === "object" && err !== null && "InstructionError" in err;
    return { ran, ok: false, booked: null, logs };
  } catch {
    return { ran: false, ok: false, booked: null, logs: [] };
  }
}

/**
 * Runs a built crank in simulation only. `payerDelta` is what the sender's
 * lamports would change by, fee and any rent included (negative = it costs),
 * so a site can show the cost before a wallet opens. `events` are the vault
 * program's event names, read only when `programId` is passed.
 */
export async function simulateCrank(connection: Connection, tx: VersionedTransaction, payer: PublicKey, programId?: PublicKey): Promise<{ ok: boolean; payerDelta: bigint; events: string[]; error: string | null }> {
  try {
    const before = BigInt(await connection.getBalance(payer, "confirmed"));
    const r = await connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [payer.toBase58()] } });
    const after = r.value.accounts?.[0];
    const logs = r.value.logs ?? [];
    return {
      ok: !r.value.err,
      payerDelta: after ? BigInt(after.lamports) - before : 0n,
      events: programId ? parseVaultEvents(programId, logs).map((e) => e.name) : [],
      error: r.value.err ? JSON.stringify(r.value.err) : null,
    };
  } catch (e) {
    return { ok: false, payerDelta: 0n, events: [], error: e instanceof Error ? e.message : String(e) };
  }
}

/** One crank as an unsigned v0 transaction: the compute limit the action asks for, an optional priority fee, then the action's instructions and nothing else. */
export async function buildCrankTransaction(connection: Connection, o: { payer: PublicKey; action: CrankAction; priorityFeeMicroLamports?: number; recentBlockhash?: string }): Promise<VersionedTransaction> {
  const blockhash = o.recentBlockhash ?? (await connection.getLatestBlockhash("confirmed")).blockhash;
  const tx = compile(o.payer, blockhash, [...budget(o.action.computeUnits, o.priorityFeeMicroLamports), ...o.action.instructions]);
  const bytes = tx.serialize().length;
  if (bytes > MAX_TRANSACTION_BYTES) throw new Error(`transaction is ${bytes} bytes, over the ${MAX_TRANSACTION_BYTES}-byte limit`);
  return tx;
}

// ---- the planner -----------------------------------------------------------------------

export interface PlanCranksOptions {
  programId: PublicKey;
  mint: PublicKey;
  /** The wallet that will sign and pay. The only signer any returned action needs. */
  cranker: PublicKey;
  /** Chain time in unix seconds. Default: read from the cluster. */
  now?: number;
  /** Picks the buyback spend inside the band the program allows. Never chosen by the caller of a site button. */
  rand?: () => number;
  thresholds?: Partial<CrankThresholds>;
  timelocks?: Partial<CrankTimelocks>;
  /** Where reward-round files come from. Without it no claim is planned. */
  epochFiles?: EpochFileSource;
  /** Limit the plan to these kinds. */
  kinds?: readonly CrankKind[];
  /** Told about every part of the plan that could not be worked out (an RPC error, a file that fails its check). The plan goes on without it. */
  onSkip?: (kind: CrankKind, reason: string) => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function chainNow(connection: Connection): Promise<number> {
  const slot = await connection.getSlot("confirmed");
  const t = await connection.getBlockTime(slot).catch(() => null);
  return t ?? Math.floor(Date.now() / 1000);
}

async function exists(connection: Connection, keys: PublicKey[]): Promise<boolean[]> {
  const out: boolean[] = [];
  for (let i = 0; i < keys.length; i += 100) out.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + 100), { commitment: "confirmed", dataSlice: { offset: 0, length: 0 } })).map((a) => a !== null));
  return out;
}

/** The program's view of a buyback for this coin right now, or null when it has nowhere to trade. The keeper's own planning, moved here. */
async function buybackPlanFor(connection: Connection, v: VaultState, m: CoinMarket, payer: PublicKey): Promise<BuybackPlan | null> {
  const quoteMint = v.quote.mint;
  if (m.venue === "curve" && m.curve) {
    const fees = await fetchPumpFees(connection, { configProgram: PUMP_PROGRAM_ID, marketCap: curveMarketCap(m.curve), payer, quoteMint });
    return curveBuybackPlan(m.curve, fees, v);
  }
  if (m.venue === "pool" && v.graduated && m.pool && m.pool.baseReserves > 0n && m.pool.quoteReserves > 0n && m.supply !== null) {
    const fees = await fetchPumpFees(connection, { configProgram: PUMP_AMM_PROGRAM_ID, marketCap: poolMarketCap(m.pool.baseReserves, m.pool.quoteReserves, m.supply), payer, quoteMint });
    return poolBuybackPlan(m.pool.baseReserves, m.pool.quoteReserves, fees, v, m.pool.creatorFeeBps);
  }
  return null;
}

/**
 * What a coin's vault needs done to it right now, as actions any wallet can
 * send. Reads the chain only; returns only actions whose program checks would
 * pass now and that need no signer but `cranker`. Each action is planned
 * against the state as read: send one, then plan again.
 *
 * Throws when the coin has no vault under `programId`.
 */
export async function planCranks(connection: Connection, o: PlanCranksOptions): Promise<CrankAction[]> {
  const ctx: Ctx = { connection, programId: o.programId };
  const { mint, cranker } = o;
  const th: CrankThresholds = { ...DEFAULT_CRANK_THRESHOLDS, ...o.thresholds };
  const tl: CrankTimelocks = { ...DEFAULT_CRANK_TIMELOCKS, ...o.timelocks };
  const rand = o.rand ?? Math.random;
  const wants = (k: CrankKind) => !o.kinds || o.kinds.includes(k);
  const skip = (k: CrankKind, reason: string) => o.onSkip?.(k, reason);

  const v = await getVaultState(connection, mint, { programId: o.programId });
  if (!v) throw new Error("this coin has no vault under that program id");
  const q = v.quote;
  const sol = isSolQuote(q);
  const [m, nowNum] = await Promise.all([getCoinMarket(connection, mint, { programId: o.programId, quoteMint: q.mint }), o.now ?? chainNow(connection)]);
  const now = BigInt(nowNum);
  const threshold = (solSetting: bigint) => (sol ? solSetting : maxBig(v.seed / th.tokenQuoteDivisor, 1n));
  const actions: CrankAction[] = [];
  const add = (kind: CrankKind, instructions: TransactionInstruction[], computeUnits: number, extra: Partial<Pick<CrankAction, "alone" | "lends" | "amount" | "detail">> = {}) =>
    actions.push({ kind, instructions, computeUnits, alone: extra.alone ?? false, lends: extra.lends ?? 0n, amount: extra.amount ?? null, detail: extra.detail ?? {} });
  /** One section of the plan: a failure in it is reported and the plan goes on. */
  const section = async (kind: CrankKind, fn: () => Promise<void>) => {
    if (!wants(kind)) return;
    try {
      await fn();
    } catch (e) {
      skip(kind, message(e));
    }
  };

  // ---- binding -------------------------------------------------------------------------
  // Custom pairs and vaults with dev-token milestones can only be bound by their launcher.
  await section("activate", async () => {
    if (v.active || !m.curve || m.unsupportedReason || v.devHasShares || isCustomQuote(q) || m.curve.seed <= 0n) return;
    add("activate", [await activateInstruction(ctx, { mint, quote: q, minSeed: m.curve.seed, maxSeed: m.curve.seed })], 100_000, { detail: { seed: m.curve.seed.toString() } });
  });
  // pump.fun no longer pays this coin's creator fees to the inbox: say so on chain
  await section("check_binding", async () => {
    if (!v.active || v.detachedAt !== 0n || !m.curve) return;
    const curveGone = !m.curve.creator.equals(v.inbox) || m.curve.isHolderReward;
    const poolGone = v.graduated && !!m.pool?.coinCreator && !m.pool.coinCreator.equals(v.inbox);
    if (!curveGone && !poolGone) return;
    add("check_binding", [await checkBindingInstruction(ctx, { mint, pool: v.graduated && !!m.pool, quote: q })], 60_000, { detail: { creatorNow: (poolGone && !curveGone ? m.pool!.coinCreator! : m.curve.creator).toBase58() } });
  });

  // ---- collecting, and the graduation latch ---------------------------------------------
  const collectKinds: CrankKind[] = ["collect", "unwrap_quote", "collect_amm", "collect_amm_fallback", "note_completion", "latch_graduation"];
  if (v.active && m.curve && collectKinds.some(wants)) {
    try {
      const minCollect = threshold(th.minCollect);
      const hasPool = !!m.pool && v.graduated;
      const inboxWsol = tokenAta(WSOL_MINT, v.inbox, TOKEN_PROGRAM_ID);
      const ammVaultAta = tokenAta(q.mint, ammCreatorVaultAuthorityPda(v.inbox), q.tokenProgram);
      const collectIx = await collectInstruction(ctx, { mint, cranker, quote: q });
      const collectAmmIx = hasPool ? await collectAmmInstruction(ctx, { mint, cranker, quote: q }) : null;
      const [collectSim, collectAmmSim, infos] = await Promise.all([
        simulateInstructions(connection, o.programId, cranker, [collectIx], 400_000),
        collectAmmIx ? simulateInstructions(connection, o.programId, cranker, [collectAmmIx], 400_000) : null,
        connection.getMultipleAccountsInfo([inboxWsol, ammVaultAta], "confirmed"),
      ]);
      if (!collectSim.ran) skip("collect", "the collect could not be simulated (does the sending wallet hold any SOL?)");
      const decisions = decideCollectCranks({
        vault: v,
        curve: m.curve,
        pool: m.pool,
        now,
        minCollect,
        latchFallbackSecs: tl.latchFallbackSecs,
        collect: collectSim,
        collectAmm: collectAmmSim,
        ammCreatorVaultAccountExists: !!infos[1],
        inboxWrappedSol: sol && infos[0] ? tokenAccountAmount(infos[0].data) : 0n,
      });
      for (const d of decisions) {
        if (!wants(d.kind)) continue;
        const detail: Record<string, string> = { why: d.why };
        if (d.senderRent > 0n) detail.senderRent = d.senderRent.toString();
        if (d.kind === "collect") add("collect", [collectIx], 400_000, { amount: d.amount, detail });
        else if (d.kind === "collect_amm") add("collect_amm", [collectAmmIx!], 400_000, { amount: d.amount, detail });
        else if (d.kind === "unwrap_quote") add("unwrap_quote", [await unwrapQuoteInstruction(ctx, { mint })], 100_000, { detail });
        else if (d.kind === "note_completion") add("note_completion", [await noteCompletionInstruction(ctx, { mint })], 60_000, { detail });
        else if (d.kind === "latch_graduation") add("latch_graduation", [await latchGraduationInstruction(ctx, { mint, quote: q })], 100_000, { detail });
        else {
          // the documented route must itself pass, and be worth sending
          const ixs = await collectAmmFallbackInstructions(ctx, { mint, cranker, quote: q });
          const sim = await simulateInstructions(connection, o.programId, cranker, ixs, 600_000);
          if (!sim.ran || !sim.ok) skip("collect_amm_fallback", "the documented route fails simulation too");
          else if (sim.booked === null || sim.booked < minCollect) skip("collect_amm_fallback", "the documented route would book less than the collect threshold");
          else {
            // SOL: the inbox's wrapped-SOL account is paid for by the sender and its rent stays with the vault
            if (sol) detail.senderRent = TOKEN_ACCOUNT_RENT_LAMPORTS.toString();
            add("collect_amm_fallback", ixs, 600_000, { amount: sim.booked, detail });
          }
        }
      }
    } catch (e) {
      skip("collect", message(e));
    }
  }

  // ---- pump.fun's own permissionless migration: between completion and it there is no market --------
  await section("migrate", async () => {
    if (!v.active || !m.curve?.complete || m.pool || !m.quoteTokenProgram) return;
    const g = await connection.getAccountInfo(pumpGlobalPda(), "confirmed");
    if (!g) return;
    const ix = await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: PUMP_SDK.decodeGlobal(g).withdrawAuthority, mint, user: cranker, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: q.tokenProgram, ...(sol ? {} : { quoteMint: q.mint }) });
    add("migrate", [ix], 1_000_000);
  });

  // ---- nothing may be stranded ------------------------------------------------------------
  await section("release_reserve", async () => {
    if (!v.active || v.reserveAmount <= 0n) return;
    if (v.detachedAt === 0n && !(v.reserveDeadlineTs !== 0n && now >= v.reserveDeadlineTs)) return;
    add("release_reserve", [await releaseReserveInstruction(ctx, { mint })], 60_000, { amount: v.reserveAmount, detail: { reason: v.detachedAt !== 0n ? "detached" : "deadline" } });
  });
  await section("settle_trial", async () => {
    if (v.trialState !== TRIAL_STATE.running || now < v.trialEndTs + BigInt(tl.trialCommitWindowSecs)) return;
    add("settle_trial", [await settleTrialInstruction(ctx, { mint })], 60_000, { amount: v.trialEscrowAmount });
  });
  // held team shares: one read finds both the links to expire and the slots a payout must leave alone
  const openHeldSlots = new Set<number>();
  const hasHeldSlot = v.team.some((t, i) => t.wallet.equals(heldSharePda(o.programId, mint, i)));
  if (hasHeldSlot && (wants("expire_held_share") || wants("pay_team_member"))) {
    try {
      for (const h of await getHeldShares(connection, mint, { programId: o.programId })) {
        const member = v.team[h.slot];
        if (!h.open || !member || !h.vault.equals(v.address) || !member.wallet.equals(h.address)) continue;
        openHeldSlots.add(h.slot);
        if (wants("expire_held_share") && now >= h.deadlineTs) add("expire_held_share", [await expireHeldShareInstruction(ctx, { mint, slot: h.slot })], 60_000, { amount: member.owed, detail: { slot: h.slot.toString() } });
      }
    } catch (e) {
      // without the read no held slot is known to be open, so none of them is paid
      v.team.forEach((t, i) => t.wallet.equals(heldSharePda(o.programId, mint, i)) && openHeldSlots.add(i));
      skip("expire_held_share", message(e));
    }
  }

  // ---- buy and burn: one chunk, its size random inside the band the program accepts -------------
  await section(m.venue === "pool" ? "buyback_amm" : "buyback", async () => {
    if (!v.active || v.buybackAmount < buybackSpendBounds(v).min || now < v.lastBuybackTs + v.buybackMinIntervalSecs) return;
    const kind: CrankKind = m.venue === "pool" ? "buyback_amm" : "buyback";
    const balance = BigInt(await connection.getBalance(cranker, "confirmed"));
    if (balance < RENT_CUSHION_LAMPORTS + 1_000_000n) return skip(kind, "the sending wallet cannot lend the 0.01 SOL a buyback borrows and returns");
    const plan = await buybackPlanFor(connection, v, m, cranker);
    if (!plan) return; // between curve completion and migration, or before the latch: nowhere to buy
    const spend = chooseBuybackSpend(plan, rand);
    if (spend === null) return;
    const minTokensOut = plan.minTokensOut(spend, th.slippageBps);
    const params = { mint, cranker, quote: q, spend, minTokensOut };
    const ix = plan.venue === "curve" ? await buybackAndBurnInstruction(ctx, params) : await buybackAndBurnAmmInstruction(ctx, params);
    add(kind, [ix], 500_000, {
      lends: RENT_CUSHION_LAMPORTS,
      amount: spend,
      detail: { venue: plan.venue, allowed: plan.allowed.toString(), minSpend: plan.minSpend.toString(), minTokensOut: minTokensOut.toString(), impactCapCentiBps: plan.capCentiBps.toString(), bucket: v.buybackAmount.toString() },
    });
  });

  // ---- payouts: recipients are the ones stored on chain ------------------------------------
  const minPayout = threshold(th.minPayout);
  await section("pay_team_member", async () => {
    if (!v.active) return;
    const due = v.team.map((member, index) => ({ member, index })).filter(({ member, index }) => member.owed >= minPayout && member.owed > 0n && !openHeldSlots.has(index));
    if (due.length === 0) return;
    // a token payout never pays a third party's account rent: the member makes their token account once.
    // SOL: a transfer under the rent floor cannot open an account, so such a payout needs the wallet to exist.
    const has = sol
      ? due.some(({ member }) => member.owed < INBOX_RESERVE_LAMPORTS)
        ? (await exists(connection, due.map(({ member }) => member.wallet))).map((x, i) => x || due[i]!.member.owed >= INBOX_RESERVE_LAMPORTS)
        : due.map(() => true)
      : await exists(connection, due.map(({ member }) => tokenAta(q.mint, member.wallet, q.tokenProgram)));
    for (const [i, { member, index }] of due.entries()) {
      const own = member.wallet.equals(cranker);
      if (!has[i] && (sol || !own)) continue;
      const ix = await payTeamMemberInstruction(ctx, { mint, index, memberWallet: member.wallet, quote: q, payer: cranker, createIfMissing: !sol && !has[i] && own });
      add("pay_team_member", [ix], 120_000, { amount: member.owed, detail: { index: index.toString(), to: member.wallet.toBase58() } });
    }
  });
  await section("pay_platform", async () => {
    if (!v.active || v.platformAmount < minPayout || v.platformAmount <= 0n) return;
    const platform = await getPlatformState(connection, { programId: o.programId });
    if (!platform) return;
    if (!sol && !(await exists(connection, [tokenAta(q.mint, platform.treasury, q.tokenProgram)]))[0]) return skip("pay_platform", "the treasury has no token account for this quote yet");
    if (sol && v.platformAmount < INBOX_RESERVE_LAMPORTS && !(await exists(connection, [platform.treasury]))[0]) return skip("pay_platform", "the amount is under the rent floor and the treasury account does not exist yet");
    add("pay_platform", [await payPlatformInstruction(ctx, { mint, treasury: platform.treasury, quote: q })], 120_000, { amount: v.platformAmount, detail: { to: platform.treasury.toBase58() } });
  });
  // the creator's vested dev tokens, in half-percent steps so nobody is asked to send crumbs
  await section("release_dev_tokens", async () => {
    const releasable = devReleasable(v, now);
    if (releasable <= 0n) return;
    const step = maxBig(v.devCreatorPortionTokens / 200n, 1n);
    if (releasable < step && devVested(v, now) < v.devCreatorPortionTokens) return;
    if (!(await exists(connection, [tokenAta(mint, v.creatorWallet)]))[0]) return skip("release_dev_tokens", "the creator wallet has no coin account yet");
    add("release_dev_tokens", [await releaseDevTokensInstruction(ctx, { mint, creatorWallet: v.creatorWallet })], 80_000, { amount: releasable, detail: { to: v.creatorWallet.toBase58() } });
  });

  // ---- milestones and the two stall fallbacks ------------------------------------------------
  const ms = v.hasMilestones && (wants("fire_milestone") || wants("observe_market") || wants("burn_stalled_dev_tokens")) ? await getMilestones(connection, mint, { programId: o.programId }).catch(() => null) : null;
  await section("fire_milestone", async () => {
    if (!v.active || !ms || !ms.ready || ms.next >= ms.count) return;
    add("fire_milestone", [await fireMilestoneInstruction(ctx, { mint })], 80_000, { detail: { index: ms.next.toString() } });
  });
  await section("observe_market", async () => {
    if (!v.active || !ms || ms.ready || ms.next >= ms.count) return;
    if (m.venue !== "curve" && m.venue !== "pool") return; // between completion and migration there is no market to read
    const item = ms.items[ms.next]!;
    const reading = m.marketCapFixedSupply ?? 0n;
    if (!ms.windowOpen) {
      // a reading that cannot open a window is not worth a fee
      const depth = m.venue === "pool" ? (m.pool?.quoteReserves ?? 0n) : (m.curve?.virtualQuote ?? 0n);
      let canArm = reading >= item.threshold && depth >= v.seed && now - ms.lastDisarmTs >= BigInt(tl.rearmCooldownSecs);
      if (item.devReleaseBps > 0) canArm = canArm && m.venue === "pool" && v.graduated && v.devBuyDone && v.samplePeriodsRevealed >= 1n;
      if (!canArm) return;
    }
    const ix = await observeMarketInstruction(ctx, { mint, quote: q, curveComplete: !!m.curve?.complete });
    // a distinct compute limit makes two readings in one slot two different transactions
    add("observe_market", [ix], 60_000 + Math.floor(Math.min(Math.max(rand(), 0), 0.999999) * 5_000), { alone: true, detail: { index: ms.next.toString(), reading: reading.toString(), threshold: item.threshold.toString(), windowOpen: String(ms.windowOpen) } });
  });
  await section("release_stalled_rewards", async () => {
    const at = v.active ? rewardsStallAt(v) : null;
    if (at === null || now < at) return;
    add("release_stalled_rewards", [await releaseStalledRewardsInstruction(ctx, { mint })], 60_000, { amount: v.rewardsAmount, detail: { dueSince: v.rewardsDueSince.toString() } });
  });
  await section("burn_stalled_dev_tokens", async () => {
    if (!v.active || !ms || v.rewardsStallSecs === 0) return;
    for (const item of ms.items.slice(0, ms.next)) {
      const at = devStallAt(v, { firedAt: item.firedAt, pendingTokens: item.devPendingTokens });
      if (at === null || now < at) continue;
      add("burn_stalled_dev_tokens", [await burnStalledDevTokensInstruction(ctx, { mint, milestoneIndex: item.index })], 100_000, { amount: item.devPendingTokens, detail: { index: item.index.toString() } });
    }
  });

  // ---- reward rounds: closing the finished, paying the open ---------------------------------
  if (wants("expire_epoch") || (wants("claim") && o.epochFiles)) {
    let epochs: RewardEpochState[] = [];
    try {
      epochs = await listRewardEpochs(connection, mint, { programId: o.programId });
    } catch (e) {
      skip("expire_epoch", message(e));
    }
    for (const e of epochs) {
      if (!wants("expire_epoch") || now < e.expiresAt) continue;
      const p = { mint, epochId: e.epochId, payer: e.payer };
      add("expire_epoch", [e.asset === 1 ? await expireDevEpochInstruction(ctx, p) : await expireRewardsEpochInstruction(ctx, p)], 120_000, {
        amount: e.totalAmount - e.claimedAmount,
        detail: { asset: e.asset.toString(), epochId: e.epochId.toString() },
      });
    }
    let left = Math.max(0, Math.trunc(th.maxClaims));
    for (const e of epochs) {
      if (!wants("claim") || !o.epochFiles || left <= 0) break;
      if (now < e.claimStart || now >= e.expiresAt || e.claimedCount >= e.numLeaves) continue;
      try {
        const text = await o.epochFiles(mint, e.asset, e.epochId);
        if (text === null) {
          skip("claim", `no epoch file for round ${e.epochId} (asset ${e.asset})`);
          continue;
        }
        let open = claimsFromEpochFile(text, e).filter((c) => c.amount >= e.minLeafAmount);
        const inToken = e.asset === 1 || !sol;
        // a token claim never pays a third party's account rent; the sender's own account is made on the way
        let missing = open.map(() => false);
        if (inToken && open.length) {
          const has = await exists(connection, open.map((c) => (e.asset === 1 ? tokenAta(mint, c.holder) : tokenAta(q.mint, c.holder, q.tokenProgram))));
          missing = has.map((x) => !x);
          const keep = open.map((c, i) => !missing[i] || c.holder.equals(cranker));
          missing = missing.filter((_x, i) => keep[i]);
          open = open.filter((_c, i) => keep[i]);
        }
        let batch: { ix: TransactionInstruction; claim: EpochClaim }[] = [];
        const flush = () => {
          if (batch.length === 0) return;
          add("claim", batch.map((b) => b.ix), Math.min(1_000_000, 90_000 * batch.length + 50_000), {
            amount: batch.reduce((s, b) => s + b.claim.amount, 0n),
            detail: { asset: e.asset.toString(), epochId: e.epochId.toString(), leaves: batch.map((b) => b.claim.index).join(","), holders: batch.map((b) => b.claim.holder.toBase58()).join(",") },
          });
          batch = [];
        };
        for (const [i, c] of open.entries()) {
          if (left <= 0) break;
          const base = { mint, epochId: e.epochId, index: c.index, holder: c.holder, amount: c.amount, proof: c.proof, payer: cranker, createIfMissing: missing[i] };
          const ix = e.asset === 1 ? await claimDevTokensInstruction(ctx, base) : await claimRewardInstruction(ctx, { ...base, quote: q });
          if (size(cranker, [ix]) > MAX_TRANSACTION_BYTES) {
            skip("claim", `leaf ${c.index} of round ${e.epochId} does not fit one transaction`);
            continue;
          }
          if (batch.length > 0 && size(cranker, [...batch.map((b) => b.ix), ix]) > MAX_TRANSACTION_BYTES) flush();
          batch.push({ ix, claim: c });
          left--;
        }
        flush();
      } catch (err) {
        skip("claim", `round ${e.epochId} (asset ${e.asset}): ${message(err)}`);
      }
    }
  }

  return actions.sort((a, b) => CRANK_KINDS.indexOf(a.kind) - CRANK_KINDS.indexOf(b.kind));
}
