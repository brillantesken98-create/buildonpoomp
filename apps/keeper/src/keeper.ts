// The worker itself: fourteen tasks, each of which re-reads the chain, decides
// what is due, and sends at most a few transactions. Nothing is remembered
// between ticks that the chain or the database does not also hold, so a crash
// or a retry can only repeat a decision, never an effect.
//
// Version 2: every amount is in the coin's QUOTE units (lamports for a SOL
// coin, the quote token's smallest units otherwise); thresholds for token
// quotes are fractions of the coin's seed. The keeper never pays
// account-creation rent for a third party: payouts and claims in a token are
// sent only when the recipient's token account exists.
//
// Version 3: nothing here needs a platform role except the two things that
// always did (reward rounds and balance samples, signed by the rewards key).
// Every other transaction this file sends, any wallet could send. New cranks
// (the hold that lapsed, the claim link past its deadline, the dev lock's
// release, the two stall fallbacks) are simulated first and sent only when the
// simulation passes, so a race lost to somebody else's crank costs nothing.
import { type Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import {
  HELD_STATUS,
  MAX_REWARD_LEAVES,
  PUMP_AMM_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  RENT_CUSHION_LAMPORTS,
  SAMPLES_PER_PERIOD,
  WSOL_MINT,
  activateInstruction,
  abandonSamplesInstruction,
  buildRewardTree,
  burnStalledDevTokensInstruction,
  buybackAndBurnAmmInstruction,
  buybackAndBurnInstruction,
  buybackSpendBounds,
  canonicalJson,
  canonicalPoolPda,
  checkBindingInstruction,
  chooseBuybackSpend,
  claimDevTokensInstruction,
  claimRewardInstruction,
  collectAmmInstruction,
  collectInstruction,
  commitSamplesInstruction,
  computeLoyaltyWeights,
  curveBuybackPlan,
  curveMarketCap,
  decodePumpError,
  decodeSampleFile,
  deriveSampleSeed,
  devLockStatus,
  devStallAt,
  encodeSampleFile,
  epochAddress,
  epochFileCommitment,
  eventDataToJson,
  expireDevEpochInstruction,
  expireHeldShareInstruction,
  expireRewardsEpochInstruction,
  fetchPumpFees,
  fireMilestoneInstruction,
  fromHex,
  getCoinMarket,
  getCoinMetadata,
  getHeldShares,
  getMilestones,
  getPendingCreatorFees,
  getPlatformState,
  getRewardEpoch,
  getVaultState,
  heldSharePda,
  isCustomQuote,
  isRewardClaimed,
  isSolQuote,
  latchGraduationInstruction,
  listVaults,
  noteCompletionInstruction,
  observeMarketInstruction,
  parseTradeEvents,
  parseVaultEvents,
  payPlatformInstruction,
  payTeamMemberInstruction,
  poolBuybackPlan,
  poolMarketCap,
  postDevEpochInstruction,
  postRewardsEpochInstruction,
  releaseDevTokensInstruction,
  releaseReserveInstruction,
  releaseStalledRewardsInstruction,
  rewardsStallAt,
  rollSamplesInstruction,
  sampleCommitment,
  sampleFileRoot,
  sampleTargetSlots,
  settleTrialInstruction,
  syncInstruction,
  toHex,
  tokenAccountAmount,
  tokenAta,
  trialStatus,
  unwrapQuoteInstruction,
  type BuybackPlan,
  type CoinMarket,
  type Ctx,
  type EpochAsset,
  type EpochFile,
  type EpochFileEarly,
  type EpochFilePeriod,
  type EpochFileSample,
  type HolderWeight,
  type MilestonesState,
  type PlatformState,
  type VaultEvent,
  type VaultState,
} from "@bop/sdk";
import { NOTICE, ammFallbackInstructions, classifyAddresses, clusterLabel, feePayerOf, readCreatedSlot, readUpgradeRecord, type Chain, type TxResult } from "./chain.js";
import type { Config } from "./config.js";
import type { FileLookup } from "./health.js";
import { errorMessage, type Logger } from "./log.js";
import type { ClaimRow, EventKind, EventRow, HeldShareRow, Repo, SamplePeriodRow, SampleRow } from "./repo.js";
import { applyMinimumBalance, eligibleBalances, planDevShares, planEpoch, type PlannedLeaf } from "./rewards-plan.js";
import { exclusionsFor, fetchTokenAccounts, findProgramOwned } from "./snapshot.js";
import { early as earlyTask, earlyRound } from "./tasks/early.js";
import { holders as holdersTask } from "./tasks/holders.js";
import { checkUpstream, type UpstreamStatus } from "./upstream.js";

/** In the order one pass runs them. */
export const TASKS = ["discover", "index", "trades", "early", "collect", "buyback", "payout", "sampling", "milestones", "rewards", "claims", "holders", "stall", "upstream"] as const;
export type TaskName = (typeof TASKS)[number];

/** What a task that lives in its own file (`src/tasks/*.ts`) is handed. It can read everything and send nothing. */
export interface TaskDeps {
  cfg: Config;
  /** Read-only use: `chain.connection` and `chain.now()`. */
  chain: Chain;
  repo: Repo;
  log: Logger;
  /** The coins the last `discover` pass found. */
  coins(): readonly TaskCoin[];
  /** True once the keeper was asked to stop: a long task should return. */
  stopping(): boolean;
}
export interface TaskCoin {
  mint: PublicKey;
  vault: VaultState;
  market: CoinMarket | null;
}

export interface TaskStatus {
  runs: number;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  lastDurationMs: number | null;
}

interface Coin extends TaskCoin {
  milestones: MilestonesState | null;
}

/** The dev lock is released to the creator in steps of this fraction of the creator's portion (half a percent: at most 200 transactions per lock). */
const DEV_RELEASE_STEP_DIVISOR = 200n;

/** A wallet's line of a round. `countable` is set only on a coin with the early rule: the part of `avg` the weight is taken from. */
type RoundWeight = HolderWeight & { countable?: bigint };
/** A stored balance sample with its balances loaded. */
type Sampled = { row: SampleRow; balances: Map<string, bigint> };

/** How long a `pending` epoch row may wait for its transaction before it is given up (seconds). */
const PENDING_EPOCH_GRACE_SECS = 180;
const ZERO32 = new Uint8Array(32);
const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);

const KINDS: Record<string, EventKind> = {
  FeesCollected: "collect",
  BuybackBurned: "buyback_burn",
  TeamMemberPaid: "pay_creator",
  PlatformPaid: "pay_platform",
  RewardClaimed: "reward_claim",
  DevTokensClaimed: "dev_claim",
  Graduated: "graduated",
  MilestoneArmed: "milestone",
  MilestoneConfirmed: "milestone",
  MilestoneDisarmed: "milestone",
  MilestoneFired: "milestone",
  ReserveReleased: "reserve_release",
  VaultDetached: "detached",
  // ---- version 3 ----
  StalledRewardsReleased: "stalled_release",
  StalledDevTokensBurned: "dev_stall_burn",
  DevTokensReleased: "dev_release",
  TrialStarted: "trial",
  TrialCommitted: "trial",
  TrialForfeited: "trial",
  HeldShareRegistered: "held_share",
  HeldShareClaimed: "held_share",
  HeldShareExpired: "held_share",
  HeldShareClosed: "held_share",
  // DevVestingStarted stays "other": it happens in the transaction that latches, and `Graduated` is that moment's row
};
/** Events that are not stored: one per market reading would swamp the table (the milestones rows carry the latest reading). */
const SKIPPED_EVENTS = new Set(["MarketObserved"]);

export function eventToRow(e: VaultEvent, signature: string, slot: number, blockTime: number | null, feePayer: string | null = null): EventRow {
  let d = e.data;
  // Claim keys are never stored. This one is only the public half and is on
  // chain anyway, but leaving it out keeps the sentence true without a footnote.
  if (e.name === "HeldShareRegistered") {
    const { claimKey: _claimKey, ...rest } = d;
    d = rest;
  }
  const n = (k: string) => (typeof d[k] === "bigint" ? (d[k] as bigint) : null);
  const kind = KINDS[e.name] ?? "other";
  let lamports: bigint | null = null;
  let tokensBought: bigint | null = null;
  let tokensBurned: bigint | null = null;
  if (kind === "buyback_burn") {
    lamports = n("quoteSpent");
    tokensBought = n("tokensBought");
    tokensBurned = n("tokensBurned");
  } else if (["collect", "pay_creator", "pay_platform", "reward_claim", "reserve_release", "stalled_release"].includes(kind)) lamports = n("amount");
  else if (e.name === "DevEpochExpired") tokensBurned = n("burned");
  else if (e.name === "StalledDevTokensBurned") tokensBurned = n("tokens");
  // quote units that moved: what the creator collected from a hold, what a hold or an expired claim link sent to buy and burn
  else if (e.name === "TrialCommitted") lamports = n("released");
  else if (e.name === "TrialForfeited") lamports = n("amount");
  else if (e.name === "HeldShareExpired") lamports = n("moved");
  return { signature, eventIndex: e.index, eventName: e.name, kind, slot, blockTime, lamports, tokensBought, tokensBurned, data: eventDataToJson(d), feePayer };
}

export class Keeper {
  readonly status: Record<TaskName, TaskStatus>;
  private readonly ctx: Ctx;
  private coins = new Map<string, Coin>();
  private platform: PlatformState | null = null;
  private nextBuybackAt = new Map<string, number>();
  private nextObserveAt = new Map<string, number>();
  private observeNonce = 0;
  private minLeafLamports: bigint | null = null;
  private upstreamState: UpstreamStatus | null = null;
  /** F7: the eight HeldShare addresses of a coin, derived once. */
  private heldAddresses = new Map<string, string[]>();
  /** Coins whose rounds are waiting for the early-window reader, so the reason is logged once and not every pass. */
  private earlyWaiting = new Map<string, string>();
  private cluster: string | null = null;
  /** Coins whose creation slot could not be read in this process: tried once, not every pass. */
  private createdSlotSkipped = new Set<string>();
  private stopping = false;
  private wake: (() => void) | null = null;
  private loop: Promise<void> | null = null;
  lastLoopAt = Date.now();

  constructor(
    private readonly cfg: Config,
    private readonly chain: Chain,
    private readonly repo: Repo,
    private readonly log: Logger,
    private readonly rand: () => number = Math.random,
  ) {
    this.ctx = { connection: chain.connection, programId: cfg.programId };
    this.status = Object.fromEntries(TASKS.map((t) => [t, { runs: 0, lastStartedAt: null, lastFinishedAt: null, lastOkAt: null, lastError: null, lastDurationMs: null }])) as Record<TaskName, TaskStatus>;
  }

  private get keeperKey(): PublicKey {
    return this.cfg.keeper.publicKey;
  }
  private get mayPost(): boolean {
    return !!this.platform && this.platform.rewardsAuthority.equals(this.cfg.rewardsKey.publicKey);
  }

  // ---- plumbing ---------------------------------------------------------------
  /** Sends (or simulates) one transaction for a task and records the attempt. */
  private async act(task: TaskName, mint: PublicKey | null, label: string, ixs: TransactionInstruction[], opts: { cu?: number; signers?: Keypair[]; detail?: Record<string, unknown>; quiet?: boolean } = {}): Promise<TxResult> {
    const startedAt = new Date();
    const r = await this.chain.send(label, ixs, opts.signers ?? [], opts.cu ?? 400_000);
    const fields = { task, label, mint: mint?.toBase58() ?? null, signature: r.signature, simulated: r.simulated, ...opts.detail };
    if (r.ok) this.log[opts.quiet ? "debug" : "info"](r.simulated ? "would send" : "sent", { ...fields, events: r.events.map((e) => e.name) });
    else this.log.warn("transaction failed", { ...fields, error: r.error, errorCode: r.errorCode });
    if (!r.simulated && !(opts.quiet && r.ok)) {
      await this.repo
        .recordRun({ task: label, mint: mint?.toBase58() ?? null, status: r.ok ? "ok" : "error", signature: r.signature, detail: opts.detail, error: r.ok ? null : `${r.errorCode ?? ""} ${r.error ?? ""}`.trim(), startedAt })
        .catch((e) => this.log.warn("could not record run", { error: errorMessage(e) }));
    }
    return r;
  }

  private async eachCoin(task: TaskName, filter: (c: Coin) => boolean, fn: (c: Coin) => Promise<void>): Promise<void> {
    for (const c of [...this.coins.values()]) {
      if (this.stopping) return;
      if (!filter(c)) continue;
      const startedAt = new Date();
      try {
        await fn(c);
      } catch (e) {
        this.log.error("task failed for coin", { task, mint: c.mint.toBase58(), error: errorMessage(e) });
        await this.repo.recordRun({ task, mint: c.mint.toBase58(), status: "error", error: errorMessage(e), startedAt }).catch(() => {});
      }
    }
  }

  /**
   * A crank anyone may send: simulated first, sent only when the simulation
   * passes. Returns null when it would fail (already done by somebody else, or
   * not due by the program's clock yet), and that is not an error.
   */
  private async crank(task: TaskName, mint: PublicKey, label: string, ixs: TransactionInstruction[], opts: { cu?: number; detail?: Record<string, unknown> } = {}): Promise<TxResult | null> {
    if (!this.chain.dryRun) {
      const sim = await this.chain.simulate(ixs, opts.cu ?? 400_000);
      if (!sim.ok) {
        this.log.debug("crank would fail, not sent", { task, label, mint: mint.toBase58(), error: sim.error, errorCode: sim.errorCode });
        return null;
      }
    }
    return this.act(task, mint, label, ixs, opts);
  }

  /** F7: the team slots of this vault that are (or were) held for a claim link: the slot's wallet is its own HeldShare address. */
  private heldSlots(v: VaultState): number[] {
    const key = v.mint.toBase58();
    let addrs = this.heldAddresses.get(key);
    if (!addrs) {
      addrs = Array.from({ length: 8 }, (_x, i) => heldSharePda(this.cfg.programId, v.mint, i).toBase58());
      this.heldAddresses.set(key, addrs);
    }
    const out: number[] = [];
    for (const [i, t] of v.team.entries()) if (i < 8 && t.wallet.toBase58() === addrs[i]) out.push(i);
    return out;
  }

  /** What the tasks in `src/tasks/` are handed. */
  private get deps(): TaskDeps {
    return { cfg: this.cfg, chain: this.chain, repo: this.repo, log: this.log, coins: () => [...this.coins.values()], stopping: () => this.stopping };
  }

  private flags(c: Coin) {
    return { curveComplete: !!c.market?.curve?.complete, graduated: !!c.market?.graduated, unsupportedReason: c.vault.active ? null : (c.market?.unsupportedReason ?? null) };
  }

  /** Re-reads the vault and writes the coin row. */
  private async refresh(c: Coin): Promise<VaultState> {
    const v = await getVaultState(this.chain.connection, c.mint, { programId: this.cfg.programId });
    if (!v) throw new Error("vault account disappeared");
    c.vault = v;
    await this.repo.upsertCoin(v, this.flags(c));
    return v;
  }
  private async refreshMilestones(c: Coin): Promise<MilestonesState | null> {
    if (!c.vault.hasMilestones) return (c.milestones = null);
    c.milestones = await getMilestones(this.chain.connection, c.mint, { programId: this.cfg.programId });
    if (c.milestones) await this.repo.upsertMilestones(c.mint.toBase58(), c.milestones);
    return c.milestones;
  }
  private market(c: Coin): Promise<CoinMarket> {
    return getCoinMarket(this.chain.connection, c.mint, { programId: this.cfg.programId, quoteMint: c.vault.quote.mint });
  }

  /** A bound vault passed every check at binding; an unbound one enforces nothing and is left alone. */
  private usable = (c: Coin) => c.vault.active;

  /** Collect / payout threshold for this coin, in its quote units. */
  private threshold(v: VaultState, solSetting: bigint): bigint {
    return isSolQuote(v.quote) ? solSetting : maxBig(v.seed / this.cfg.tokenQuoteThresholdDivisor, 1n);
  }
  private async accountExists(key: PublicKey): Promise<boolean> {
    return (await this.chain.connection.getAccountInfo(key, { commitment: "confirmed", dataSlice: { offset: 0, length: 0 } })) !== null;
  }

  // ---- discover -----------------------------------------------------------------
  /**
   * Finds every vault; binds new SOL and USDC ones; on a completed curve sends
   * the latching collect and pump's permissionless migration; notices a coin
   * pump.fun has taken over; releases a burn reserve past its deadline; and
   * refreshes the coin, team and milestone rows.
   *
   * Version 3: also writes the platform account and its keys (F2), settles a
   * hold whose collect window has passed (F5), closes off a claim link past
   * its deadline (F7), and records the slot each coin was created in (F3).
   */
  async discover(): Promise<void> {
    const conn = this.chain.connection;
    this.platform = await getPlatformState(conn, { programId: this.cfg.programId });
    if (!this.platform) {
      this.log.warn("platform config not found: is BOP_VAULT_PROGRAM_ID right for this cluster?");
      return;
    }
    await this.writePlatformState(this.platform);
    const known = new Map((await this.repo.listCoins()).map((r) => [r.mint, r]));
    const vaults = await listVaults(conn, { programId: this.cfg.programId });
    const now = await this.chain.now();
    const seen = new Map<string, Coin>();
    for (const v of vaults) {
      if (this.stopping) return;
      const key = v.mint.toBase58();
      const coin: Coin = { mint: v.mint, vault: v, market: null, milestones: this.coins.get(key)?.milestones ?? null };
      seen.set(key, coin);
      const startedAt = new Date();
      try {
        let m = (coin.market = await this.market(coin));
        const reread = async () => {
          coin.vault = (await getVaultState(conn, v.mint, { programId: this.cfg.programId })) ?? coin.vault;
        };
        // Binding. Custom pairs and vaults with dev-token milestones can only be bound by their launcher (dev_buy / a signed activate).
        if (!coin.vault.active && m.curve && !m.unsupportedReason && !coin.vault.devHasShares && !isCustomQuote(coin.vault.quote) && m.curve.seed > 0n) {
          const r = await this.act("discover", v.mint, "activate", [await activateInstruction(this.ctx, { mint: v.mint, quote: coin.vault.quote, minSeed: m.curve.seed, maxSeed: m.curve.seed })], { cu: 100_000 });
          if (r.ok && !r.simulated) await reread();
        }
        // F1: the curve is complete and the latch is not set: the latching collect, at once.
        if (coin.vault.active && m.curve?.complete && !coin.vault.graduated) {
          const ix = await collectInstruction(this.ctx, { mint: v.mint, cranker: this.keeperKey, quote: coin.vault.quote });
          // The fallback latch books nothing from the curve, so it is never
          // sent while the latching collect would work: simulate first.
          const sim = this.chain.dryRun ? null : await this.chain.simulate([ix], 400_000);
          const r = !sim || sim.ok ? await this.act("discover", v.mint, "collect", [ix], { cu: 400_000, detail: { latching: true } }) : null;
          if (sim && !sim.ok) {
            // pump.fun's sweep is failing on a complete curve: start (or finish) the fallback that needs no pump.fun call
            this.log.warn("the latching collect fails in simulation; using the fallback that needs no pump.fun call", { mint: key, error: sim.error, errorCode: sim.errorCode });
            if (coin.vault.completionNotedAt === 0n) await this.act("discover", v.mint, "note_completion", [await noteCompletionInstruction(this.ctx, { mint: v.mint })], { cu: 60_000 });
            else if (BigInt(now) - coin.vault.completionNotedAt >= BigInt(this.cfg.latchFallbackSecs)) {
              // the program refuses the latch while a creator fee is parked on the curve (CurveFeesNotSwept): do not pay to hear it
              if (m.curve.creatorFeeWaiting > 0n) this.log.warn("the fallback latch waits: a creator fee is still parked on the curve and only a working collect brings it in", { mint: key, parked: m.curve.creatorFeeWaiting });
              else await this.act("discover", v.mint, "latch_graduation", [await latchGraduationInstruction(this.ctx, { mint: v.mint, quote: coin.vault.quote })], { cu: 100_000 });
            }
          }
          if (!r?.simulated) await reread();
        }
        if (this.cfg.migrateGraduated && m.curve?.complete && !m.pool && coin.vault.active && m.quoteTokenProgram) {
          const g = await conn.getAccountInfo(PublicKey.findProgramAddressSync([Buffer.from("global")], PUMP_PROGRAM_ID)[0], "confirmed");
          if (g) {
            const q = coin.vault.quote;
            const ix = await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: PUMP_SDK.decodeGlobal(g).withdrawAuthority, mint: v.mint, user: this.keeperKey, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: q.tokenProgram, ...(isSolQuote(q) ? {} : { quoteMint: q.mint }) });
            const r = await this.act("discover", v.mint, "migrate", [ix], { cu: 1_000_000 });
            if (r.ok && !r.simulated) m = coin.market = await this.market(coin);
          }
        }
        // pump-watch: pump.fun no longer pays this coin's creator fees to the inbox
        if (coin.vault.active && coin.vault.detachedAt === 0n && m.curve) {
          const curveGone = !m.curve.creator.equals(coin.vault.inbox) || m.curve.isHolderReward;
          const poolGone = coin.vault.graduated && !!m.pool?.coinCreator && !m.pool.coinCreator.equals(coin.vault.inbox);
          if (curveGone || poolGone) {
            this.log.error("ALERT: pump.fun has redirected this coin's creator fees; marking the vault detached", { mint: key, creatorNow: m.curve.creator.toBase58(), holderRewardCoin: m.curve.isHolderReward });
            const r = await this.act("discover", v.mint, "check_binding", [await checkBindingInstruction(this.ctx, { mint: v.mint, pool: coin.vault.graduated && !!m.pool, quote: coin.vault.quote })], { cu: 60_000 });
            if (r.ok && !r.simulated) await reread();
          }
        }
        // F4: nothing may be stranded in the reserve past its deadline or on a detached vault
        const cv = coin.vault;
        if (cv.active && cv.reserveAmount > 0n && (cv.detachedAt !== 0n || (cv.reserveDeadlineTs !== 0n && BigInt(now) >= cv.reserveDeadlineTs))) {
          const r = await this.act("discover", v.mint, "release_reserve", [await releaseReserveInstruction(this.ctx, { mint: v.mint })], { cu: 60_000 });
          if (r.ok && !r.simulated) await reread();
        }
        // F5: a hold whose collect window has passed and that no booking has settled yet. The next
        // collect would settle it anyway; this makes the vault's state true without waiting for income.
        if (coin.vault.active && trialStatus(coin.vault, BigInt(now), this.cfg.trialCommitWindowSecs).phase === "lapsed-unsettled") {
          const r = await this.crank("discover", v.mint, "settle_trial", [await settleTrialInstruction(this.ctx, { mint: v.mint })], { cu: 60_000, detail: { held: coin.vault.trialEscrowAmount } });
          if (r?.ok && !r.simulated) await reread();
        }
        // F7: team shares held for a claim link. Past its deadline an open one is closed off (its share goes to buy and burn).
        let heldRows: HeldShareRow[] | null = null;
        const heldSlots = this.heldSlots(coin.vault);
        if (heldSlots.length > 0) {
          heldRows = [];
          for (const h of await getHeldShares(conn, v.mint, { programId: this.cfg.programId })) {
            if (!heldSlots.includes(h.slot)) continue; // registered and then left off the team: not a slot of this vault
            let status: HeldShareRow["status"] = h.claimed ? "claimed" : h.expired ? "expired" : "open";
            if (h.status === HELD_STATUS.open && BigInt(now) >= h.deadlineTs) {
              const r = await this.crank("discover", v.mint, "expire_held_share", [await expireHeldShareInstruction(this.ctx, { mint: v.mint, slot: h.slot })], { cu: 60_000, detail: { slot: h.slot, deadline: h.deadlineTs } });
              if (r?.ok && !r.simulated) {
                status = "expired";
                await reread();
              }
            }
            heldRows.push({ idx: h.slot, address: h.address.toBase58(), status, deadline: Number(h.deadlineTs), wallet: h.claimed ? h.wallet.toBase58() : null, claimedAt: h.claimedAt > 0n ? Number(h.claimedAt) : null });
          }
        }
        // token quotes: which team members can be paid (the keeper never creates their account)
        let team: { hasQuoteAccount: (boolean | null)[] } | undefined;
        if (!isSolQuote(cv.quote) && this.repo.writable) team = { hasQuoteAccount: await Promise.all(coin.vault.team.map((t) => this.accountExists(tokenAta(cv.quote.mint, t.wallet, cv.quote.tokenProgram)))) };
        await this.repo.upsertCoin(coin.vault, this.flags(coin), team);
        if (heldRows && heldRows.length > 0) await this.repo.upsertHeldShares(key, heldRows);
        // F3: the slot the coin was created in, read once (the early window is counted from it)
        if (this.repo.writable && m.curve && !known.get(key)?.createdSlot && !this.createdSlotSkipped.has(key)) {
          const created = await readCreatedSlot(conn, v.mint, m.curve.createdAtSlot);
          if (created) await this.repo.setCreatedSlot(key, created.slot, created.source);
          else {
            this.createdSlotSkipped.add(key);
            this.log.warn("could not find the slot this coin was created in: its curve does not carry it and its history is too long to walk here", { mint: key });
          }
        }
        await this.refreshMilestones(coin);
        if (!known.get(key)?.name && this.repo.writable) {
          const meta = await getCoinMetadata(conn, v.mint);
          if (meta) await this.repo.setCoinMetadata(key, meta);
        }
        if (!known.has(key)) this.log.info("coin discovered", { mint: key, active: coin.vault.active, locked: v.locked, quoteKind: v.quote.kind, unsupported: coin.market.unsupportedReason });
      } catch (e) {
        this.log.error("discover failed for coin", { mint: key, error: errorMessage(e) });
        await this.repo.recordRun({ task: "discover", mint: key, status: "error", error: errorMessage(e), startedAt }).catch(() => {});
      }
    }
    this.coins = seen;
  }

  /**
   * F2: the platform account as read just now, who can replace the program,
   * and what kind of account each of those addresses is. One row, overwritten;
   * an address that differs from the stored row also gets a history row.
   * Read-only on the chain, and a failure here never stops `discover`.
   */
  private async writePlatformState(p: PlatformState): Promise<void> {
    if (!this.repo.writable) return;
    try {
      const conn = this.chain.connection;
      const opt = (k: PublicKey) => (k.equals(PublicKey.default) ? null : k.toBase58());
      const upgrade = await readUpgradeRecord(conn, this.cfg.programId);
      const row = {
        programId: this.cfg.programId.toBase58(),
        admin: p.admin.toBase58(),
        pendingAdmin: opt(p.pendingAdmin),
        guardian: p.guardian.toBase58(),
        rewardsAuthority: p.rewardsAuthority.toBase58(),
        pendingRewardsAuthority: opt(p.pendingRewardsAuthority),
        rewardsAuthorityEffectiveAt: p.rewardsAuthorityEffectiveAt > 0n ? Number(p.rewardsAuthorityEffectiveAt) : null,
        treasury: p.treasury.toBase58(),
        platformFeeBps: p.platformFeeBps,
        minClaimWindowSecs: p.minClaimWindowSecs,
        allowedQuoteKinds: p.allowedQuoteKinds,
        upgradeAuthority: upgrade.authority,
        upgradeAuthorityKnown: upgrade.known,
        programLastDeployedSlot: upgrade.lastDeployedSlot,
      };
      const addresses = [row.admin, row.pendingAdmin, row.guardian, row.rewardsAuthority, row.pendingRewardsAuthority, row.treasury, row.upgradeAuthority].filter((a): a is string => !!a);
      const keyKinds = await classifyAddresses(conn, addresses);
      const changes = await this.repo.savePlatformState({ ...row, keyKinds, readSlot: await conn.getSlot("confirmed") });
      if (changes > 0) this.log.warn("ALERT: one of the platform's addresses is not the one stored before; the change is on record in platform_key_changes", { changes });
    } catch (e) {
      this.log.warn("could not write the platform state", { error: errorMessage(e) });
    }
  }

  // ---- collect --------------------------------------------------------------------
  /** Sweeps and collects creator fees when a simulation says at least the coin's threshold would be booked. */
  async collect(): Promise<void> {
    const conn = this.chain.connection;
    await this.eachCoin("collect", this.usable, async (c) => {
      const m = (c.market = await this.market(c));
      const v = c.vault;
      const min = this.threshold(v, this.cfg.minCollectLamports);
      /** Returns the failed simulation when the collect cannot run at all, else null. */
      const tryCollect = async (label: string, ix: TransactionInstruction, cu: number): Promise<TxResult | null> => {
        const sim = await this.chain.simulate([ix], cu);
        const booked = sim.events.find((e) => e.name === "FeesCollected")?.data.amount;
        if (!sim.ok) {
          this.log.debug("collect simulation failed", { mint: c.mint.toBase58(), label, error: sim.error, errorCode: sim.errorCode });
          return sim;
        }
        if (typeof booked !== "bigint" || booked < min) return null;
        if (this.chain.dryRun) {
          this.log.info("would send", { task: "collect", label, mint: c.mint.toBase58(), amount: booked });
          return null;
        }
        await this.act("collect", c.mint, label, [ix], { cu, detail: { expectedAmount: booked } });
        return null;
      };
      if (m.pool && v.graduated) {
        if (isSolQuote(v.quote)) {
          const wsol = await conn.getAccountInfo(tokenAta(WSOL_MINT, v.inbox, TOKEN_PROGRAM_ID), "confirmed");
          if (wsol && tokenAccountAmount(wsol.data) >= min) await this.act("collect", c.mint, "unwrap_quote", [await unwrapQuoteInstruction(this.ctx, { mint: c.mint })], { cu: 100_000 });
        }
        const failed = await tryCollect("collect_amm", await collectAmmInstruction(this.ctx, { mint: c.mint, cranker: this.keeperKey, quote: v.quote }), 400_000);
        if (failed) await this.collectAmmFallback(c, failed, min);
      }
      // the curve keeps its own creator-fee bucket until it is swept, also after graduation
      await tryCollect("collect", await collectInstruction(this.ctx, { mint: c.mint, cranker: this.keeperKey, quote: v.quote }), 400_000);
      await this.refresh(c);
    });
  }

  /**
   * P0: `collect_amm` cannot run. Only when the failure came from PumpSwap
   * itself, the pool still names the inbox as the coin's creator and at least
   * a threshold is waiting in the pool, the keeper takes pump.fun's documented
   * single-creator route instead: PumpSwap's sweep and
   * `collect_coin_creator_fee` into the inbox's own quote account, then the
   * vault's `unwrap_quote` (SOL) or `sync` (token), which splits the money by
   * the coin's rules exactly as `collect_amm` would have. Any other failure
   * (the vault's own check, a full transaction, the RPC) is left alone.
   */
  private async collectAmmFallback(c: Coin, failed: TxResult, min: bigint): Promise<void> {
    const v = c.vault;
    const pool = c.market?.pool;
    const key = c.mint.toBase58();
    if (!pool || !pool.coinCreator?.equals(v.inbox) || pool.creatorFeesWaiting < min) return;
    const why = decodePumpError(failed.logs.length > 0 ? failed.logs : (failed.error ?? ""), { vaultProgramId: this.cfg.programId });
    if (why.program !== "pumpswap") return;
    const ixs = await ammFallbackInstructions({ mint: c.mint, inbox: v.inbox, payer: this.keeperKey, quote: v.quote });
    const detail = { waiting: pool.creatorFeesWaiting, pumpSwapError: why.name ?? why.code };
    this.log.warn("collect_amm fails inside PumpSwap; taking pump.fun's single-creator route to the inbox instead", { mint: key, ...detail });
    const r = await this.crank("collect", c.mint, "collect_amm_fallback", ixs, { cu: 400_000, detail });
    if (!r?.ok || r.simulated) return;
    // SOL arrives wrapped and is unwrapped into the vault; a token is already on the inbox's account and only needs booking
    if (isSolQuote(v.quote)) await this.crank("collect", c.mint, "unwrap_quote", [await unwrapQuoteInstruction(this.ctx, { mint: c.mint })], { cu: 100_000 });
    else await this.crank("collect", c.mint, "sync", [await syncInstruction(this.ctx, { mint: c.mint, quote: v.quote })], { cu: 200_000 });
  }

  // ---- buyback ----------------------------------------------------------------------
  /** The program's view of a buyback for this coin right now, or null when it has nowhere to trade. */
  private async buybackPlan(c: Coin): Promise<BuybackPlan | null> {
    const conn = this.chain.connection;
    const m = (c.market = await this.market(c));
    const quoteMint = c.vault.quote.mint;
    if (m.venue === "curve" && m.curve) {
      const fees = await fetchPumpFees(conn, { configProgram: PUMP_PROGRAM_ID, marketCap: curveMarketCap(m.curve), payer: this.keeperKey, quoteMint });
      return curveBuybackPlan(m.curve, fees, c.vault);
    }
    if (m.venue === "pool" && c.vault.graduated && m.pool && m.pool.baseReserves > 0n && m.pool.quoteReserves > 0n && m.supply !== null) {
      const fees = await fetchPumpFees(conn, { configProgram: PUMP_AMM_PROGRAM_ID, marketCap: poolMarketCap(m.pool.baseReserves, m.pool.quoteReserves, m.supply), payer: this.keeperKey, quoteMint });
      return poolBuybackPlan(m.pool.baseReserves, m.pool.quoteReserves, fees, c.vault, m.pool.creatorFeeBps);
    }
    return null;
  }

  /** One randomised chunk per coin per tick, with min_tokens_out computed from the reserves read just before. */
  async buyback(): Promise<void> {
    const conn = this.chain.connection;
    const wants = (c: Coin) => this.usable(c) && c.vault.buybackAmount >= buybackSpendBounds(c.vault).min;
    if (![...this.coins.values()].some(wants)) return;
    const balance = BigInt(await conn.getBalance(this.keeperKey, "confirmed"));
    if (balance < RENT_CUSHION_LAMPORTS + 1_000_000n) {
      this.log.warn("keeper balance too low to lend the buyback rent cushion", { balance, needed: RENT_CUSHION_LAMPORTS + 1_000_000n });
      return;
    }
    const now = await this.chain.now();
    await this.eachCoin("buyback", wants, async (c) => {
      const key = c.mint.toBase58();
      if ((this.nextBuybackAt.get(key) ?? 0) > now) return;
      const v = await this.refresh(c);
      if (!wants(c) || BigInt(now) < v.lastBuybackTs + v.buybackMinIntervalSecs) return;
      const plan = await this.buybackPlan(c);
      if (!plan) return; // between curve completion and migration, or before the latch: nowhere to buy
      const spend = chooseBuybackSpend(plan, this.rand);
      if (spend === null) {
        this.log.debug("buyback not available", { mint: key, allowed: plan.allowed, impactCap: plan.impactCap, bucket: v.buybackAmount });
        return;
      }
      const minTokensOut = plan.minTokensOut(spend, this.cfg.buybackSlippageBps);
      const params = { mint: c.mint, cranker: this.keeperKey, quote: v.quote, spend, minTokensOut };
      const ix = plan.venue === "curve" ? await buybackAndBurnInstruction(this.ctx, params) : await buybackAndBurnAmmInstruction(this.ctx, params);
      const r = await this.act("buyback", c.mint, plan.venue === "curve" ? "buyback_and_burn" : "buyback_and_burn_amm", [ix], {
        cu: 500_000,
        detail: { venue: plan.venue, spend, minTokensOut, allowed: plan.allowed, impactCapCentiBps: plan.capCentiBps, bucket: v.buybackAmount },
      });
      // next chunk: the vault's own interval plus a random extra, so the timing is not a fixed beat
      const jitter = Math.floor(this.rand() * (this.cfg.buybackJitterSecs + 1));
      if (r.ok && !r.simulated) {
        this.nextBuybackAt.set(key, now + Number(v.buybackMinIntervalSecs) + jitter);
        await this.refresh(c);
      } else if (!r.ok) {
        this.nextBuybackAt.set(key, now + 5 + jitter);
      }
    });
  }

  // ---- payouts ------------------------------------------------------------------------
  /** Pays every team member and the platform once their amount reaches the threshold. Recipients are the ones stored on-chain. */
  async payout(): Promise<void> {
    const now = await this.chain.now();
    await this.eachCoin("payout", this.usable, async (c) => {
      const v = await this.refresh(c);
      const q = v.quote;
      const token = !isSolQuote(q);
      const min = this.threshold(v, this.cfg.minPayoutLamports);
      // F7: a slot still held for its claim link has no wallet to pay (the program refuses with HeldShareNotClaimed).
      // An expired one keeps the same address and is never owed anything again. Either way: not ours to send.
      const held = new Set(this.heldSlots(v));
      for (const [index, member] of v.team.entries()) {
        if (held.has(index)) {
          if (member.owed > 0n) this.log.debug("team share is held for a claim link; nothing is paid until the link names a wallet", { mint: c.mint.toBase58(), index, owed: member.owed });
          continue;
        }
        if (member.owed < min) continue;
        // never pay a third party's account rent: the member creates their token account once
        if (token && !(await this.accountExists(tokenAta(q.mint, member.wallet, q.tokenProgram)))) {
          this.log.debug("team member has no quote token account yet; the amount stays owed", { mint: c.mint.toBase58(), index, wallet: member.wallet.toBase58() });
          continue;
        }
        const ix = await payTeamMemberInstruction(this.ctx, { mint: c.mint, index, memberWallet: member.wallet, quote: q, payer: this.keeperKey, createIfMissing: false });
        await this.act("payout", c.mint, "pay_team_member", [ix], { cu: 120_000, detail: { index, amount: member.owed, to: member.wallet.toBase58() } });
      }
      if (this.platform && v.platformAmount >= min) {
        if (token && !(await this.accountExists(tokenAta(q.mint, this.platform.treasury, q.tokenProgram)))) this.log.warn("the treasury has no token account for this quote: create it once so platform fees can be paid", { mint: c.mint.toBase58(), quoteMint: q.mint.toBase58() });
        else await this.act("payout", c.mint, "pay_platform", [await payPlatformInstruction(this.ctx, { mint: c.mint, treasury: this.platform.treasury, quote: q })], { cu: 120_000, detail: { amount: v.platformAmount, to: this.platform.treasury.toBase58() } });
      }
      await this.releaseDevTokens(c, v, now);
      await this.refresh(c);
    });
  }

  /**
   * F6: sends the dev lock's vested tokens to the creator wallet. Anyone may;
   * nobody did before version 3. In steps of half a percent of the creator's
   * portion, so a lock costs at most 200 transactions, plus whatever is left
   * once the schedule has run out. The keeper never pays the creator's token
   * account rent: no account, no send.
   */
  private async releaseDevTokens(c: Coin, v: VaultState, now: number): Promise<void> {
    if (!v.devBuyDone) return;
    const lock = devLockStatus(v, BigInt(now));
    if (lock.releasable <= 0n) return;
    const step = maxBig(lock.creatorPortion / DEV_RELEASE_STEP_DIVISOR, 1n);
    if (lock.releasable < step && lock.phase !== "done") return;
    if (!(await this.accountExists(tokenAta(c.mint, v.creatorWallet)))) {
      this.log.debug("the creator wallet has no token account for the coin yet; vested dev tokens stay in the lock", { mint: c.mint.toBase58(), creator: v.creatorWallet.toBase58() });
      return;
    }
    await this.crank("payout", c.mint, "release_dev_tokens", [await releaseDevTokensInstruction(this.ctx, { mint: c.mint, creatorWallet: v.creatorWallet })], { cu: 120_000, detail: { releasable: lock.releasable, to: v.creatorWallet.toBase58() } });
  }

  // ---- F2: sampling ---------------------------------------------------------------------
  /** Eligible wallets and balances right now: token accounts summed per owner, exclusions, program-owned owners and the vault's minimum balance applied. */
  private async snapshot(c: Coin): Promise<{ balances: Map<string, bigint>; slot: number; excludedOwners: string[]; excludedTokenAccounts: string[] }> {
    const conn = this.chain.connection;
    c.market = await this.market(c);
    const snap = await fetchTokenAccounts(conn, c.mint);
    // every inbox of this program is system-owned and can hold a coin that is another coin's quote
    const inboxes = [...this.coins.values()].map((x) => x.vault.inbox.toBase58());
    const exclude = exclusionsFor(this.cfg.programId, c.mint, c.market, [...this.cfg.extraExcludedOwners, ...inboxes]);
    const candidates = [...eligibleBalances(snap.rows, exclude).keys()];
    const programOwned = await findProgramOwned(conn, candidates);
    const balances = applyMinimumBalance(eligibleBalances(snap.rows, exclude, programOwned), c.vault.minEligibleBalance);
    return { balances, slot: snap.slot, excludedOwners: [...exclude.owners, ...programOwned].sort(), excludedTokenAccounts: [...exclude.tokenAccounts].sort() };
  }
  private async storeSample(c: Coin, id: string, periodIdx: bigint | null, i: number | null, targetSlot: bigint, taken?: Awaited<ReturnType<Keeper["snapshot"]>>): Promise<{ row: SampleRow; balances: Map<string, bigint>; excludedOwners: string[]; excludedTokenAccounts: string[] }> {
    const snap = taken ?? (await this.snapshot(c));
    const body = encodeSampleFile(snap.balances);
    const row: SampleRow = { mint: c.mint.toBase58(), id, periodIdx, i, targetSlot, actualSlot: BigInt(snap.slot), takenAt: await this.chain.now(), late: BigInt(snap.slot) - targetSlot > BigInt(this.cfg.sampleLateSlots), wallets: snap.balances.size, root: toHex(sampleFileRoot(body)) };
    await this.repo.insertSample(row, body);
    return { row, balances: snap.balances, excludedOwners: snap.excludedOwners, excludedTokenAccounts: snap.excludedTokenAccounts };
  }
  /** A vault is sampled when its holder rewards are loyalty weighted, or when a milestone still has dev tokens to hand out. */
  private needsSampling(c: Coin): boolean {
    const v = c.vault;
    if (!v.active) return false;
    if (v.loyaltyMode === 1 && v.splits.some((s) => s.holdersBps > 0)) return true;
    return v.devHasShares && (!c.milestones || c.milestones.items.some((m) => m.devReleaseBps > 0 && (!m.fired || m.devPendingTokens > 0n)));
  }

  /**
   * Commits a sampling period per vault, takes the balance samples at slots
   * only the period's secret seed determines, and rolls the period (reveal the
   * seed, commit the next) when it ends. Seeds are derived from the master
   * secret, so a lost database never strands a period.
   */
  async sampling(): Promise<void> {
    if (!this.platform) return;
    if (!this.mayPost) {
      if ([...this.coins.values()].some((c) => this.needsSampling(c))) this.log.warn("this keeper's rewards key is not the platform's rewards authority: sampling periods cannot be committed");
      return;
    }
    const conn = this.chain.connection;
    const signers = [this.cfg.rewardsKey];
    const rewardsAuthority = this.cfg.rewardsKey.publicKey;
    await this.eachCoin("sampling", (c) => this.needsSampling(c), async (c) => {
      const key = c.mint.toBase58();
      const v = await this.refresh(c);
      const slot = BigInt(await conn.getSlot("confirmed"));
      const periodSlots = BigInt(this.cfg.samplePeriodSlots);
      if (!v.samplePeriodOpen) {
        const index = v.samplePeriodIndex + 1n;
        const commitment = sampleCommitment(deriveSampleSeed(this.cfg.sampleMasterSecret, v.address, index), v.address, index);
        const r = await this.act("sampling", c.mint, "commit_samples", [await commitSamplesInstruction(this.ctx, { mint: c.mint, rewardsAuthority, commitment, periodSlots })], { cu: 60_000, signers, detail: { index } });
        if (r.ok && !r.simulated) {
          const after = await this.refresh(c);
          await this.repo.upsertSamplePeriod({ mint: key, idx: index, commitment: toHex(commitment), startSlot: after.samplePeriodStartSlot, periodSlots: after.samplePeriodSlots, status: "open", seed: null, commitSignature: r.signature });
        }
        return;
      }
      const index = v.samplePeriodIndex;
      const seed = deriveSampleSeed(this.cfg.sampleMasterSecret, v.address, index);
      const end = v.samplePeriodStartSlot + v.samplePeriodSlots;
      if (toHex(sampleCommitment(seed, v.address, index)) !== toHex(v.sampleCommitment)) {
        // not a commitment this keeper can reveal (another key posted it, or the master secret changed)
        this.log.error("ALERT: an open sampling period was not committed with this keeper's secret", { mint: key, index });
        if (slot >= end + v.samplePeriodSlots) {
          const r = await this.act("sampling", c.mint, "abandon_samples", [await abandonSamplesInstruction(this.ctx, { mint: c.mint, signer: rewardsAuthority })], { cu: 60_000, signers, detail: { index } });
          if (r.ok && !r.simulated) await this.repo.upsertSamplePeriod({ mint: key, idx: index, commitment: toHex(v.sampleCommitment), startSlot: v.samplePeriodStartSlot, periodSlots: v.samplePeriodSlots, status: "abandoned", seed: null, closeSignature: r.signature });
        }
        return;
      }
      await this.repo.upsertSamplePeriod({ mint: key, idx: index, commitment: toHex(v.sampleCommitment), startSlot: v.samplePeriodStartSlot, periodSlots: v.samplePeriodSlots, status: "open", seed: null });
      // the newest target that has passed and has no sample yet; older ones that were missed stay missed
      const targets = sampleTargetSlots(seed, v.samplePeriodStartSlot, v.samplePeriodSlots, SAMPLES_PER_PERIOD);
      const have = new Set((await this.repo.listSamples(key)).filter((s) => s.periodIdx === index).map((s) => s.i));
      for (let i = targets.length - 1; i >= 0; i--) {
        const target = targets[i]!;
        if (target > slot || target >= end) continue;
        if (!have.has(i) && this.repo.writable) {
          const s = await this.storeSample(c, `p${index}-${i}`, index, i, target);
          this.log.info("balance sample taken", { mint: key, period: index, i, targetSlot: target, slot: s.row.actualSlot, wallets: s.row.wallets, late: s.row.late });
        }
        break;
      }
      if (slot >= end) {
        const next = index + 1n;
        const nextCommitment = sampleCommitment(deriveSampleSeed(this.cfg.sampleMasterSecret, v.address, next), v.address, next);
        const r = await this.act("sampling", c.mint, "roll_samples", [await rollSamplesInstruction(this.ctx, { mint: c.mint, rewardsAuthority, seed, nextCommitment, nextPeriodSlots: periodSlots })], { cu: 80_000, signers, detail: { revealed: index, committed: next } });
        if (r.ok && !r.simulated) {
          const after = await this.refresh(c);
          await this.repo.upsertSamplePeriod({ mint: key, idx: index, commitment: toHex(v.sampleCommitment), startSlot: v.samplePeriodStartSlot, periodSlots: v.samplePeriodSlots, status: "revealed", seed: toHex(seed), closeSignature: r.signature });
          await this.repo.upsertSamplePeriod({ mint: key, idx: next, commitment: toHex(nextCommitment), startSlot: after.samplePeriodStartSlot, periodSlots: after.samplePeriodSlots, status: "open", seed: null, commitSignature: r.signature });
        }
      }
    });
  }

  // ---- F4 / F5: milestones ------------------------------------------------------------------
  /**
   * Sends market readings for coins whose next milestone is reached (to arm a
   * confirmation window) or whose window is open (at random moments, at once
   * when the price is below the threshold), and fires a confirmed milestone.
   */
  async milestones(): Promise<void> {
    const conn = this.chain.connection;
    const now = await this.chain.now();
    await this.eachCoin("milestones", (c) => this.usable(c) && c.vault.hasMilestones && (!c.milestones || c.milestones.next < c.milestones.count), async (c) => {
      const key = c.mint.toBase58();
      let ms = await this.refreshMilestones(c);
      if (!ms || ms.next >= ms.count) return;
      const fire = async () => {
        const r = await this.act("milestones", c.mint, "fire_milestone", [await fireMilestoneInstruction(this.ctx, { mint: c.mint })], { cu: 80_000, detail: { index: ms!.next } });
        if (r.ok && !r.simulated) {
          await this.refresh(c);
          await this.refreshMilestones(c);
        }
      };
      if (ms.ready) return fire();
      const item = ms.items[ms.next]!;
      const m = (c.market = await this.market(c));
      if (m.venue !== "curve" && m.venue !== "pool") return; // between completion and migration there is no market to read
      const reading = m.marketCapFixedSupply ?? 0n;
      const v = c.vault;
      if (!ms.windowOpen) {
        // readings below the threshold cannot arm anything: do not pay for them
        let canArm = reading >= item.threshold && BigInt(now) - ms.lastDisarmTs >= BigInt(this.cfg.rearmCooldownSecs);
        if (item.devReleaseBps > 0) canArm = canArm && m.venue === "pool" && v.graduated && v.devBuyDone && v.samplePeriodsRevealed >= 1n;
        if (!canArm) return;
      } else if (reading >= item.threshold && (this.nextObserveAt.get(key) ?? 0) > Date.now()) return;
      const ix = await observeMarketInstruction(this.ctx, { mint: c.mint, quote: v.quote, curveComplete: !!m.curve?.complete });
      // a distinct compute limit makes two readings in one slot two different transactions
      const r = await this.act("milestones", c.mint, "observe_market", [ix], { cu: 60_000 + (this.observeNonce++ % 5_000), quiet: true, detail: { reading, threshold: item.threshold } });
      const spread = this.cfg.observeMaxDelaySecs - this.cfg.observeMinDelaySecs;
      this.nextObserveAt.set(key, Date.now() + (this.cfg.observeMinDelaySecs + this.rand() * spread) * 1000);
      for (const e of r.events) {
        if (e.name === "MilestoneArmed") this.log.info("milestone window opened", { mint: key, index: ms.next, threshold: item.threshold, reading });
        if (e.name === "MilestoneDisarmed") this.log.warn("milestone window closed without confirming", { mint: key, index: ms.next, reason: ["below", "unwatched", "expired"][Number(e.data.reason)] ?? e.data.reason, good: e.data.good, bad: e.data.bad });
        if (e.name === "MilestoneConfirmed") this.log.info("milestone confirmed", { mint: key, index: ms.next, good: e.data.good, bad: e.data.bad });
      }
      if (r.simulated) return;
      ms = await this.refreshMilestones(c);
      if (ms?.ready) await fire();
    });
  }

  // ---- holder rewards -------------------------------------------------------------------
  /** Brings the database's open epochs (both kinds) in line with the chain. Returns true when a pending epoch of `asset` is still waiting for its transaction. */
  private async reconcileEpochs(c: Coin, now: number): Promise<{ waiting: Record<EpochAsset, boolean> }> {
    const conn = this.chain.connection;
    const key = c.mint.toBase58();
    const waiting: Record<EpochAsset, boolean> = { 0: false, 1: false };
    for (const e of await this.repo.listOpenEpochs(key)) {
      const onchain = await getRewardEpoch(conn, c.mint, e.epochId, { programId: this.cfg.programId, asset: e.asset });
      const next = e.asset === 0 ? c.vault.nextEpoch : c.vault.nextDevEpoch;
      if (e.status === "pending") {
        if (onchain && toHex(onchain.merkleRoot) === e.merkleRoot) {
          await this.repo.confirmEpoch(key, e.asset, e.epochId, { signature: null, postedAt: Number(onchain.postedAt), claimStart: Number(onchain.claimStart), expiresAt: Number(onchain.expiresAt) });
          this.log.info("pending epoch found on-chain, confirmed", { mint: key, asset: e.asset, epochId: e.epochId });
        } else if (onchain || next > e.epochId || Math.floor(Date.now() / 1000) - e.createdAt > PENDING_EPOCH_GRACE_SECS) {
          await this.repo.abandonEpoch(key, e.asset, e.epochId);
          this.log.warn("pending epoch never landed, abandoned", { mint: key, asset: e.asset, epochId: e.epochId });
        } else waiting[e.asset] = true;
        continue;
      }
      if (!onchain) continue; // closed on-chain: the indexer sets the final status from the event
      const unclaimed = await this.repo.listUnclaimed(key, e.asset, e.epochId, 100_000);
      await this.repo.markClaimed(key, e.asset, e.epochId, unclaimed.filter((u) => isRewardClaimed(onchain, u.leafIndex)).map((u) => u.leafIndex));
      if (BigInt(now) >= onchain.expiresAt) {
        const ix = e.asset === 0 ? await expireRewardsEpochInstruction(this.ctx, { mint: c.mint, epochId: e.epochId, payer: onchain.payer }) : await expireDevEpochInstruction(this.ctx, { mint: c.mint, epochId: e.epochId, payer: onchain.payer });
        const r = await this.act("rewards", c.mint, e.asset === 0 ? "expire_rewards_epoch" : "expire_dev_epoch", [ix], { cu: 120_000, detail: { epochId: e.epochId } });
        if (r.ok && !r.simulated) await this.repo.closeEpoch(key, e.asset, e.epochId, "expired", r.signature);
      }
    }
    return { waiting };
  }

  /** Samples of revealed periods with their balances loaded, oldest first. */
  private async usableSamples(key: string, periods: SamplePeriodRow[], filter: (s: SampleRow) => boolean): Promise<Sampled[]> {
    const revealed = new Set(periods.filter((p) => p.status === "revealed").map((p) => p.idx));
    const out: Sampled[] = [];
    for (const row of await this.repo.listSamples(key)) {
      if (row.periodIdx === null || !revealed.has(row.periodIdx) || !filter(row)) continue;
      const body = await this.repo.getSampleBody(key, row.id);
      if (body) out.push({ row, balances: decodeSampleFile(body) });
    }
    return out;
  }

  private fileSample = (mint: string, s: SampleRow): EpochFileSample => ({ id: s.id, slot: s.actualSlot.toString(), targetSlot: s.targetSlot.toString(), late: s.late, wallets: s.wallets, root: s.root, path: `/samples/${mint}/${s.id}.bin` });
  private filePeriods = (periods: SamplePeriodRow[], used: SampleRow[]): EpochFilePeriod[] =>
    periods.filter((p) => used.some((s) => s.periodIdx === p.idx)).map((p) => ({ index: p.idx.toString(), status: p.status, seed: p.status === "revealed" ? p.seed : null, commitment: p.commitment, startSlot: p.startSlot.toString(), periodSlots: p.periodSlots.toString() }));

  /**
   * F3: the early rule for one round. Null: the coin has no rule and the
   * samples count as they are. "wait": the round is not cut now (the trade
   * history the rule is worked out from has not caught up, or the window has
   * not been read). The arithmetic is not here: see `tasks/early.ts`.
   */
  private async earlyRule(c: Coin, window: readonly Sampled[], lookback: readonly Sampled[], boostBps: number): Promise<null | "wait" | { early: EpochFileEarly; weights: Map<string, RoundWeight> }> {
    if (c.vault.sniperWindowSlots === 0) return null;
    const key = c.mint.toBase58();
    const pick = (x: Sampled) => ({ id: x.row.id, slot: x.row.actualSlot, balances: x.balances });
    const g = await earlyRound(this.deps, { mint: key, windowSlots: c.vault.sniperWindowSlots, window: window.map(pick), lookback: lookback.map(pick), boostBps });
    if (!g.ready) {
      if (this.earlyWaiting.get(key) !== g.reason) {
        this.earlyWaiting.set(key, g.reason);
        this.log.info("this coin has the early rule and its reward round waits", { mint: key, reason: g.reason });
      }
      return "wait";
    }
    this.earlyWaiting.delete(key);
    return { early: g.early, weights: new Map(g.weights) };
  }

  /** Builds the published file of an epoch and the claim rows for its leaves. */
  private buildEpoch(c: Coin, asset: EpochAsset, epochId: bigint, o: { bucket: bigint; minLeaf: bigint; leaves: PlannedLeaf[]; weights: Map<string, RoundWeight>; window: SampleRow[]; lookback: SampleRow[]; periods: SamplePeriodRow[]; accrualsBefore: ReadonlyMap<string, bigint>; excludedOwners: string[]; excludedTokenAccounts: string[]; milestoneIndex: number | null; windowStartSlot: bigint | null; early?: EpochFileEarly | null; resets?: readonly string[] }) {
    const v = c.vault;
    const key = c.mint.toBase58();
    const epoch = epochAddress(this.cfg.programId, c.mint, epochId, asset);
    const tree = buildRewardTree(epoch, o.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: l.amount })));
    const all = [...new Map([...o.lookback, ...o.window].map((s) => [s.id, s])).values()].sort((a, b) => (a.actualSlot < b.actualSlot ? -1 : a.actualSlot > b.actualSlot ? 1 : a.id < b.id ? -1 : 1));
    // Version 2 only when there is something version 1 cannot say: the early
    // rule, or a stall release since the last round. Every other file is
    // written exactly as before, byte for byte.
    const resets = o.resets ?? [];
    const v2 = !!o.early || resets.length > 0;
    const file: EpochFile = {
      version: v2 ? 2 : 1,
      programId: this.cfg.programId.toBase58(),
      mint: key,
      vault: v.address.toBase58(),
      epoch: epoch.toBase58(),
      epochId: epochId.toString(),
      asset,
      quoteMint: v.quote.mint.toBase58(),
      loyaltyMode: v.loyaltyMode,
      loyaltyBoostBps: v.loyaltyBoostBps,
      loyaltyLookbackSecs: v.loyaltyLookbackSecs.toString(),
      minEligibleBalance: v.minEligibleBalance.toString(),
      bucket: o.bucket.toString(),
      minLeaf: o.minLeaf.toString(),
      milestoneIndex: o.milestoneIndex,
      windowStartSlot: o.windowStartSlot?.toString() ?? null,
      periods: this.filePeriods(o.periods, all),
      excludedOwners: o.excludedOwners,
      excludedTokenAccounts: o.excludedTokenAccounts,
      samples: all.map((s) => this.fileSample(key, s)),
      window: o.window.map((s) => s.id),
      lookback: o.lookback.map((s) => s.id),
      accrualsBefore: Object.fromEntries([...o.accrualsBefore].filter(([, a]) => a > 0n).map(([w, a]) => [w, a.toString()])),
      weights: [...o.weights].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([wallet, w]) => ({ wallet, avg: w.avg.toString(), floor: w.floor.toString(), weight: w.weight.toString(), ...(o.early && w.countable !== undefined ? { countable: w.countable.toString() } : {}) })),
      leaves: o.leaves.map((l) => ({ index: l.index, holder: l.holder, amount: l.amount.toString() })),
      merkleRoot: toHex(tree.root),
      ...(o.early ? { early: o.early } : {}),
      // S5: why this round starts from no accruals. Anyone can look the signature up: it holds a StalledRewardsReleased of this coin.
      ...(resets.length > 0 ? { resets: resets.map((signature) => ({ kind: "stall_release" as const, signature })) } : {}),
    };
    const body = canonicalJson(file);
    const commitment = epochFileCommitment(body);
    const claims: ClaimRow[] = o.leaves.map((l) => {
      const w = o.weights.get(l.holder);
      return { leafIndex: l.index, holder: l.holder, amount: l.amount, proof: tree.proof(l.index).map(toHex), weight: w?.weight ?? null, avgBalance: w?.avg ?? null, floorBalance: w?.floor ?? null };
    });
    return { epoch, tree, body, commitment, claims };
  }

  /** Posts one fee epoch per coin (one snapshot, or loyalty weighted from the samples of revealed periods) and one dev-token epoch per fired milestone, when the bucket, the rate limit and the authority allow it. */
  async rewards(): Promise<void> {
    const conn = this.chain.connection;
    const platform = this.platform;
    if (!platform) return;
    if (!this.mayPost) this.log.warn("this keeper's rewards key is not the platform's rewards authority: epochs will not be posted", { rewardsKey: this.cfg.rewardsKey.publicKey.toBase58(), rewardsAuthority: platform.rewardsAuthority.toBase58() });
    this.minLeafLamports ??= BigInt(await conn.getMinimumBalanceForRentExemption(0));
    const now = await this.chain.now();
    const claimWindowSecs = Math.max(this.cfg.rewardsClaimWindowSecs, Number(platform.minClaimWindowSecs));
    await this.eachCoin("rewards", this.usable, async (c) => {
      const key = c.mint.toBase58();
      // S5: on a coin with the stall rule, bring the event index up to now before anything is planned, so a
      // stall release that just landed has already emptied the accruals this round would otherwise start from.
      if (c.vault.rewardsStallSecs > 0 && this.repo.writable) await this.indexCoin(c, (await this.repo.listCoins()).find((r) => r.mint === key)?.lastIndexedSignature ?? undefined);
      const v = await this.refresh(c);
      const { waiting } = await this.reconcileEpochs(c, now);
      if (!this.mayPost || !this.repo.writable && !this.chain.dryRun) return;
      const delay = BigInt(this.cfg.rewardsClaimDelaySecs);
      const periods = v.loyaltyMode === 1 || v.devHasShares ? await this.repo.listSamplePeriods(key) : [];

      // ---- fee epoch (asset 0) ----
      const sol = isSolQuote(v.quote);
      const minEpoch = sol ? this.cfg.minRewardsEpochLamports : this.threshold(v, 0n) * 5n;
      if (!waiting[0] && v.rewardsAmount >= minEpoch && BigInt(now) - v.lastEpochPostedAt >= delay) {
        const epochId = v.nextEpoch;
        // the smallest leaf: SOL must be able to open an empty account; a token leaf must be worth a claim and satisfy the program's floor
        const minLeaf = sol ? this.minLeafLamports! : maxBig(maxBig(this.threshold(v, 0n) / 10n, v.rewardsAmount / 2n / BigInt(MAX_REWARD_LEAVES) + 1n), 1n);
        let input: { weights: Map<string, RoundWeight>; window: SampleRow[]; lookback: SampleRow[]; excludedOwners: string[]; excludedTokenAccounts: string[]; snapshotSlot: number; early: EpochFileEarly | null } | null = null;
        if (v.loyaltyMode === 0) {
          if (this.repo.writable && v.sniperWindowSlots > 0) {
            // the early rule: look first, and keep the snapshot only when the round can be cut from it
            const id = `cut-0-${epochId}`;
            const target = BigInt(await conn.getSlot("confirmed"));
            const taken = await this.snapshot(c);
            const one: Sampled = { row: { mint: key, id, periodIdx: null, i: null, targetSlot: target, actualSlot: BigInt(taken.slot), takenAt: now, late: false, wallets: taken.balances.size, root: "" }, balances: taken.balances };
            const rule = await this.earlyRule(c, [one], [one], 0);
            if (rule && rule !== "wait") {
              const s = await this.storeSample(c, id, null, null, target, taken);
              input = { weights: rule.weights, window: [s.row], lookback: [s.row], excludedOwners: s.excludedOwners, excludedTokenAccounts: s.excludedTokenAccounts, snapshotSlot: Number(s.row.actualSlot), early: rule.early };
            }
          } else if (this.repo.writable) {
            const s = await this.storeSample(c, `cut-0-${epochId}`, null, null, BigInt(await conn.getSlot("confirmed")));
            input = { weights: computeLoyaltyWeights([s.balances], [s.balances], 0), window: [s.row], lookback: [s.row], excludedOwners: s.excludedOwners, excludedTokenAccounts: s.excludedTokenAccounts, snapshotSlot: Number(s.row.actualSlot), early: null };
          } else {
            const s = await this.snapshot(c);
            this.log.info("would post a fee epoch", { mint: key, holders: s.balances.size, bucket: v.rewardsAmount });
          }
        } else {
          // window: every sample of the revealed periods no fee epoch has used yet
          const fresh = new Set(periods.filter((p) => p.status === "revealed" && p.feeEpochId === null).map((p) => p.idx));
          const all = await this.usableSamples(key, periods, () => true);
          const window = all.filter((s) => fresh.has(s.row.periodIdx!));
          if (window.length < this.cfg.minWindowSamples) this.log.debug("not enough samples for a loyalty-weighted epoch yet", { mint: key, samples: window.length, needed: this.cfg.minWindowSamples });
          else {
            const end = window[window.length - 1]!.row;
            const from = BigInt(end.takenAt) - v.loyaltyLookbackSecs;
            const inWindow = new Set(window.map((s) => s.row.id));
            const lookback = all.filter((s) => inWindow.has(s.row.id) || (BigInt(s.row.takenAt) >= from && s.row.actualSlot <= end.actualSlot));
            const ex = exclusionsFor(this.cfg.programId, c.mint, c.market, [...this.cfg.extraExcludedOwners, ...[...this.coins.values()].map((x) => x.vault.inbox.toBase58())]);
            const rule = await this.earlyRule(c, window, lookback, v.loyaltyBoostBps);
            if (rule !== "wait") {
              const weights = rule ? rule.weights : computeLoyaltyWeights(window.map((s) => s.balances), lookback.map((s) => s.balances), v.loyaltyBoostBps);
              input = { weights, window: window.map((s) => s.row), lookback: lookback.map((s) => s.row), excludedOwners: [...ex.owners].sort(), excludedTokenAccounts: [...ex.tokenAccounts].sort(), snapshotSlot: Number(end.actualSlot), early: rule?.early ?? null };
            }
          }
        }
        if (input) {
          // S5: stall releases since the last round. The indexer emptied the accruals in the transaction that stored
          // the event; the round says so in its file, and plans from nothing whatever the table holds.
          const resets = await this.repo.pendingResets(key);
          const accruals = resets.length > 0 ? new Map<string, bigint>() : await this.repo.getAccruals(key);
          if (resets.length > 0) this.log.warn("a stall release emptied this coin's holder bucket since its last round: the round starts from no accruals and names the release", { mint: key, resets });
          const plain = new Map([...input.weights].map(([w, x]) => [w, x.weight]));
          const plan = planEpoch({ bucket: v.rewardsAmount, balances: plain, accruals, minLeaf });
          if (plan.accrualsReset) this.log.warn("stored accruals exceeded the holder bucket and were discarded", { mint: key });
          if (plan.leaves.length === 0 || plan.total < minLeaf) this.log.debug("no holder is owed a payable amount yet", { mint: key, holders: plain.size, bucket: v.rewardsAmount });
          else {
            const built = this.buildEpoch(c, 0, epochId, { bucket: v.rewardsAmount, minLeaf, leaves: plan.leaves, weights: input.weights, window: input.window, lookback: input.lookback, periods, accrualsBefore: plan.accrualsReset ? new Map() : accruals, excludedOwners: input.excludedOwners, excludedTokenAccounts: input.excludedTokenAccounts, milestoneIndex: null, windowStartSlot: null, early: input.early, resets });
            const root = toHex(built.tree.root);
            const detail = { epochId, leaves: plan.leaves.length, totalAmount: plan.total, holders: plain.size, weighting: v.loyaltyMode, samples: input.window.length, forfeited: plan.forfeited, root, commitment: toHex(built.commitment), ...(resets.length > 0 ? { resets } : {}), ...(input.early ? { earlyWindowSlots: input.early.windowSlots } : {}) };
            // written before sending: if the process dies mid-send, the next run finds this row and checks the chain
            await this.repo.createPendingEpoch(
              { mint: key, asset: 0, epochId, epochAddress: built.epoch.toBase58(), merkleRoot: root, totalAmount: plan.total, numLeaves: plan.leaves.length, claimWindowSecs, snapshotSlot: input.snapshotSlot, commitment: toHex(built.commitment), weighting: v.loyaltyMode, minLeafAmount: minLeaf, milestoneIdx: null, resetSignature: resets[resets.length - 1] ?? null },
              built.claims,
              plan.accrualsAfter,
              { commitment: toHex(built.commitment), body: built.body },
            );
            const ix = await postRewardsEpochInstruction(this.ctx, { mint: c.mint, rewardsAuthority: this.cfg.rewardsKey.publicKey, epochId, merkleRoot: built.tree.root, totalAmount: plan.total, numLeaves: plan.leaves.length, claimWindowSecs, commitment: built.commitment, minLeafAmount: sol ? 0n : minLeaf });
            await this.finishPost(c, 0, epochId, root, await this.act("rewards", c.mint, "post_rewards_epoch", [ix], { cu: 200_000, signers: [this.cfg.rewardsKey], detail }));
          }
        }
      }

      // ---- dev-token epoch (asset 1): one fired milestone at a time ----
      const ms = v.devHasShares ? await this.refreshMilestones(c) : null;
      const due = ms?.items.find((m) => m.fired && m.devPendingTokens > 0n);
      const vNow = c.vault;
      if (ms && due && !waiting[1] && this.repo.writable && BigInt(now) - vNow.lastDevEpochPostedAt >= delay) {
        // balances acquired after the window opened never count: an armed window's progress is public
        const before = await this.usableSamples(key, periods, (s) => s.actualSlot < due.windowStartSlotAtFire);
        let chosen = before;
        if (vNow.loyaltyMode === 0) chosen = before.slice(-1);
        else if (before.length) {
          const t0 = (await conn.getBlockTime(Number(due.windowStartSlotAtFire)).catch(() => null)) ?? before[before.length - 1]!.row.takenAt;
          chosen = before.filter((s) => BigInt(s.row.takenAt) >= BigInt(t0) - vNow.loyaltyLookbackSecs);
          if (chosen.length === 0) chosen = before.slice(-1);
        }
        if (chosen.length === 0) this.log.error("ALERT: a fired dev-token milestone has no balance sample from before its window; its tokens stay locked until a person decides", { mint: key, milestone: due.index });
        else {
          const boost = vNow.loyaltyMode === 1 ? vNow.loyaltyBoostBps : 0;
          const rule = await this.earlyRule(c, chosen, chosen, boost);
          if (rule === "wait") return;
          const weights: Map<string, RoundWeight> = rule ? rule.weights : computeLoyaltyWeights(chosen.map((s) => s.balances), chosen.map((s) => s.balances), boost);
          const plan = planDevShares(due.devPendingTokens, new Map([...weights].map(([w, x]) => [w, x.weight])));
          if (plan.leaves.length === 0) this.log.error("ALERT: no eligible holder for a fired dev-token milestone; its tokens stay locked", { mint: key, milestone: due.index });
          else {
            const epochId = vNow.nextDevEpoch;
            const ex = exclusionsFor(this.cfg.programId, c.mint, c.market, [...this.cfg.extraExcludedOwners, ...[...this.coins.values()].map((x) => x.vault.inbox.toBase58())]);
            const rows = chosen.map((s) => s.row);
            const built = this.buildEpoch(c, 1, epochId, { bucket: plan.total, minLeaf: plan.minLeaf, leaves: plan.leaves, weights, window: rows, lookback: rows, periods, accrualsBefore: new Map(), excludedOwners: [...ex.owners].sort(), excludedTokenAccounts: [...ex.tokenAccounts].sort(), milestoneIndex: due.index, windowStartSlot: due.windowStartSlotAtFire, early: rule?.early ?? null });
            const root = toHex(built.tree.root);
            await this.repo.createPendingEpoch(
              { mint: key, asset: 1, epochId, epochAddress: built.epoch.toBase58(), merkleRoot: root, totalAmount: plan.total, numLeaves: plan.leaves.length, claimWindowSecs, snapshotSlot: Number(rows[rows.length - 1]!.actualSlot), commitment: toHex(built.commitment), weighting: vNow.loyaltyMode, minLeafAmount: plan.minLeaf, milestoneIdx: due.index },
              built.claims,
              null,
              { commitment: toHex(built.commitment), body: built.body },
            );
            const ix = await postDevEpochInstruction(this.ctx, { mint: c.mint, rewardsAuthority: this.cfg.rewardsKey.publicKey, epochId, merkleRoot: built.tree.root, totalTokens: plan.total, numLeaves: plan.leaves.length, minLeafAmount: plan.minLeaf, claimWindowSecs, commitment: built.commitment, milestoneIndex: due.index });
            const detail = { epochId, milestone: due.index, leaves: plan.leaves.length, totalTokens: plan.total, samples: rows.length, dropped: plan.dropped, root, commitment: toHex(built.commitment) };
            await this.finishPost(c, 1, epochId, root, await this.act("rewards", c.mint, "post_dev_epoch", [ix], { cu: 200_000, signers: [this.cfg.rewardsKey], detail }));
            await this.refreshMilestones(c);
          }
        }
      }
    });
  }

  private async finishPost(c: Coin, asset: EpochAsset, epochId: bigint, root: string, r: TxResult): Promise<void> {
    if (r.simulated) return;
    const key = c.mint.toBase58();
    const onchain = await getRewardEpoch(this.chain.connection, c.mint, epochId, { programId: this.cfg.programId, asset });
    if (onchain && toHex(onchain.merkleRoot) === root) {
      await this.repo.confirmEpoch(key, asset, epochId, { signature: r.signature, postedAt: Number(onchain.postedAt), claimStart: Number(onchain.claimStart), expiresAt: Number(onchain.expiresAt) });
      await this.refresh(c);
    } else if (!r.ok && !/timed out/.test(r.error ?? "")) {
      // failed on-chain, rejected by preflight, or its blockhash expired: it can never land
      await this.repo.abandonEpoch(key, asset, epochId);
    }
  }

  // ---- claims -----------------------------------------------------------------------------
  /**
   * Cranks open claims so holders are paid without having to come and ask.
   * Anyone may do this; the payout goes to the wallet in the leaf. A claim in
   * a token (quote token or dev tokens) is sent only when the holder's token
   * account exists: the keeper never pays that rent.
   */
  async claims(): Promise<void> {
    if (!this.cfg.crankClaims) return;
    const conn = this.chain.connection;
    const now = await this.chain.now();
    await this.eachCoin("claims", this.usable, async (c) => {
      const key = c.mint.toBase58();
      const q = c.vault.quote;
      let budget = this.cfg.maxClaimsPerTick;
      for (const e of await this.repo.listOpenEpochs(key)) {
        if (budget <= 0 || this.stopping) return;
        if (e.status !== "posted" || e.claimStart === null || e.expiresAt === null || now < e.claimStart || now >= e.expiresAt) continue;
        const onchain = await getRewardEpoch(conn, c.mint, e.epochId, { programId: this.cfg.programId, asset: e.asset });
        if (!onchain) continue;
        const rows = await this.repo.listUnclaimed(key, e.asset, e.epochId, budget);
        await this.repo.markClaimed(key, e.asset, e.epochId, rows.filter((x) => isRewardClaimed(onchain, x.leafIndex)).map((x) => x.leafIndex));
        let open = rows.filter((x) => !isRewardClaimed(onchain, x.leafIndex));
        const inToken = e.asset === 1 || !isSolQuote(q);
        if (inToken && open.length) {
          const accounts = open.map((x) => (e.asset === 1 ? tokenAta(c.mint, new PublicKey(x.holder)) : tokenAta(q.mint, new PublicKey(x.holder), q.tokenProgram)));
          const exists: boolean[] = [];
          for (let i = 0; i < accounts.length; i += 100) exists.push(...(await conn.getMultipleAccountsInfo(accounts.slice(i, i + 100), { commitment: "confirmed", dataSlice: { offset: 0, length: 0 } })).map((a) => a !== null));
          open = open.filter((_x, i) => exists[i]);
        }
        const label = e.asset === 1 ? "claim_dev_tokens" : inToken ? "claim_reward_token" : "claim_reward";
        let batch: { ix: TransactionInstruction; leaf: number }[] = [];
        const flush = async () => {
          if (batch.length === 0) return;
          await this.act("claims", c.mint, label, batch.map((b) => b.ix), { cu: Math.min(1_000_000, 90_000 * batch.length + 50_000), detail: { epochId: e.epochId, asset: e.asset, leaves: batch.map((b) => b.leaf) } });
          batch = [];
        };
        for (const row of open) {
          const base = { mint: c.mint, epochId: e.epochId, index: row.leafIndex, holder: new PublicKey(row.holder), amount: row.amount, proof: row.proof.map(fromHex) };
          const ix = e.asset === 1 ? await claimDevTokensInstruction(this.ctx, { ...base, payer: this.keeperKey, createIfMissing: false }) : await claimRewardInstruction(this.ctx, { ...base, quote: q, payer: this.keeperKey, createIfMissing: false });
          if (batch.length > 0 && (await this.chain.size([...batch.map((b) => b.ix), ix])) > 1232) await flush();
          batch.push({ ix, leaf: row.leafIndex });
          budget--;
        }
        await flush();
      }
    });
  }

  // ---- F3: the early window and the holders figures (their own files) ---------------------------
  /** Reads a settled early window once per coin and writes the window file. Sends nothing, signs nothing. */
  async early(): Promise<void> {
    await earlyTask(this.deps);
  }
  /** Holders figures for the coin pop-up. Sends nothing, signs nothing. */
  async holders(): Promise<void> {
    await holdersTask(this.deps);
  }

  // ---- F1: the stall fallbacks --------------------------------------------------------------------
  /**
   * Sends the two stall instructions when the program's clock says they are
   * due: the holder bucket to buy and burn, and a fired milestone's dev
   * tranche to the burn. Both are open to any wallet and only exist on a coin
   * whose creator switched the rule on.
   *
   * In the operator's own keeper this can only fire after its `rewards` task
   * (which runs before this one, and restarts the clock every time it posts a
   * real round) has posted nothing for the whole stall period. So when it
   * fires, something is wrong with the rewards key or the sampling, and it
   * says so loudly. It still sends: the rule is the creator's promise to
   * holders, not ours to hold back.
   */
  async stall(): Promise<void> {
    const now = BigInt(await this.chain.now());
    await this.eachCoin("stall", (c) => this.usable(c) && c.vault.rewardsStallSecs > 0, async (c) => {
      const key = c.mint.toBase58();
      const v = await this.refresh(c);
      if (v.rewardsStallSecs === 0) return;
      const rewardsAt = rewardsStallAt(v);
      if (rewardsAt !== null && now >= rewardsAt) {
        this.log.error("ALERT: this coin's holder rewards went unposted for its whole stall period; sending them to buy and burn as the coin's rule says. Check the rewards key and the sampling", { mint: key, bucket: v.rewardsAmount, dueSince: v.rewardsDueSince, stallSecs: v.rewardsStallSecs });
        await this.crank("stall", c.mint, "release_stalled_rewards", [await releaseStalledRewardsInstruction(this.ctx, { mint: c.mint })], { cu: 60_000, detail: { amount: v.rewardsAmount, dueSince: v.rewardsDueSince } });
      }
      if (!v.devHasShares) return;
      const ms = await this.refreshMilestones(c);
      for (const item of ms?.items ?? []) {
        if (!item.fired || item.devPendingTokens === 0n) continue;
        const at = devStallAt(v, { firedAt: item.firedAt, pendingTokens: item.devPendingTokens });
        if (at === null || now < at) continue;
        this.log.error("ALERT: holder coins from a reached milestone were not handed out for the coin's whole stall period; burning them as the coin's rule says. Check the rewards key and the sampling", { mint: key, milestone: item.index, tokens: item.devPendingTokens });
        await this.crank("stall", c.mint, "burn_stalled_dev_tokens", [await burnStalledDevTokensInstruction(this.ctx, { mint: c.mint, milestoneIndex: item.index })], { cu: 120_000, detail: { milestone: item.index, tokens: item.devPendingTokens } });
      }
      await this.refresh(c);
      await this.refreshMilestones(c);
    });
  }

  // ---- index --------------------------------------------------------------------------------
  /**
   * Reads every new transaction that touched a coin's vault account and stores
   * its bop_vault events, each with the wallet that paid for the transaction
   * (F1: "sent by our keeper" or by somebody else).
   */
  async index(): Promise<void> {
    if (!this.repo.writable) return;
    const cursors = new Map((await this.repo.listCoins()).map((r) => [r.mint, r.lastIndexedSignature]));
    await this.eachCoin("index", (c) => cursors.has(c.mint.toBase58()), (c) => this.indexCoin(c, cursors.get(c.mint.toBase58()) ?? undefined));
    await this.writePendingFees();
  }

  /** One coin's new events, from the transaction after `until` to now. A cursor moves only past transactions that were read. */
  private async indexCoin(c: Coin, until: string | undefined): Promise<void> {
    const conn = this.chain.connection;
    const key = c.mint.toBase58();
    const sigs: { signature: string; slot: number; err: unknown; blockTime?: number | null }[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await conn.getSignaturesForAddress(c.vault.address, { until, before, limit: 1000 }, "confirmed");
      sigs.push(...page);
      if (page.length < 1000) break;
      before = page[page.length - 1]?.signature;
    }
    if (sigs.length === 0) return;
    sigs.reverse(); // oldest first
    let stored = 0;
    for (let i = 0; i < sigs.length && !this.stopping; i += 25) {
      const chunk = sigs.slice(i, i + 25);
      const rows: EventRow[] = [];
      let last: { signature: string; slot: number } | null = null;
      for (const sg of chunk) {
        if (!sg.err) {
          const t = await conn.getTransaction(sg.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
          if (!t) break; // not served yet: stop here and pick it up next tick, never skip it
          const feePayer = feePayerOf(t);
          for (const e of parseVaultEvents(this.cfg.programId, t.meta?.logMessages ?? [])) {
            const m = e.data.mint;
            if (m instanceof PublicKey && m.equals(c.mint) && !SKIPPED_EVENTS.has(e.name)) rows.push(eventToRow(e, sg.signature, t.slot, t.blockTime ?? sg.blockTime ?? null, feePayer));
          }
        }
        last = { signature: sg.signature, slot: sg.slot };
      }
      if (!last) break;
      stored += await this.repo.indexBatch(key, rows, last);
      for (const r of rows) if (r.eventName === "StalledRewardsReleased") this.log.error("ALERT: a stall release moved this coin's holder bucket to buy and burn; its stored accruals are now zero and the next round will say so", { mint: key, signature: r.signature, amount: r.lamports, sentBy: r.feePayer });
      if (last.signature !== chunk[chunk.length - 1]?.signature) break;
    }
    if (stored > 0) {
      this.log.info("events indexed", { mint: key, events: stored, transactions: sigs.length });
      await this.refresh(c);
    }
  }

  // ---- F8: trades -------------------------------------------------------------------------------
  /**
   * Indexes every trade of every platform coin into `trades`: the bonding
   * curve's transactions and, once it exists, the PumpSwap pool's, decoded
   * from pump.fun's own events. A coin with no cursor is read from its first
   * transaction (backfill); a cursor moves only past transactions that were
   * read, and a trade is stored once whatever happens.
   */
  async trades(): Promise<void> {
    if (!this.repo.writable) return;
    const conn = this.chain.connection;
    await this.eachCoin("trades", () => true, async (c) => {
      const key = c.mint.toBase58();
      const quoteMint = c.vault.quote.mint;
      const pool = canonicalPoolPda(c.mint, quoteMint);
      const venues: ["curve" | "pool", PublicKey][] = [["curve", PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), c.mint.toBuffer()], PUMP_PROGRAM_ID)[0]]];
      if (c.market?.pool) venues.push(["pool", pool]);
      for (const [venue, address] of venues) {
        const until = (await this.repo.getTradeCursor(key, venue)) ?? undefined;
        const sigs: { signature: string; slot: number; err: unknown }[] = [];
        let before: string | undefined;
        for (;;) {
          const page = await conn.getSignaturesForAddress(address, { until, before, limit: 1000 }, "confirmed");
          sigs.push(...page);
          if (page.length < 1000) break;
          before = page[page.length - 1]?.signature;
        }
        if (sigs.length === 0) continue;
        sigs.reverse(); // oldest first
        const todo = sigs.slice(0, this.cfg.maxTradeTxPerTick);
        let stored = 0;
        for (let i = 0; i < todo.length && !this.stopping; i += 25) {
          const chunk = todo.slice(i, i + 25);
          const rows = [];
          let last: { signature: string; slot: number } | null = null;
          for (const sg of chunk) {
            if (!sg.err) {
              const t = await conn.getTransaction(sg.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
              if (!t) break; // not served yet: pick it up next tick, never skip it
              rows.push(...parseTradeEvents(t, sg.signature, { mint: c.mint, pool, quoteMint }));
            }
            last = { signature: sg.signature, slot: sg.slot };
          }
          if (!last) break;
          stored += await this.repo.insertTrades(key, venue, rows, c.vault.inbox.toBase58(), last);
          if (last.signature !== chunk[chunk.length - 1]?.signature) break;
        }
        if (stored > 0) this.log.info("trades indexed", { mint: key, venue, trades: stored, transactions: todo.length, backlog: sigs.length - todo.length });
      }
    });
  }

  // ---- P0.12b: the pump.fun build we are cranking against ---------------------------------------
  /**
   * Hourly (and once at start): reads pump.fun's three programs and config
   * accounts, stores what it read, and says whether that differs from the build
   * an operator acknowledged. Sends nothing, signs nothing, and never stops a
   * crank: a real break shows up as a failed simulation, which every crank does
   * before it sends.
   */
  async upstream(): Promise<void> {
    // a bound coin of this cluster, the same one every tick, so its curve can be measured
    const bound = [...this.coins.values()].filter((c) => c.vault.active).map((c) => c.mint.toBase58()).sort()[0];
    const mint = this.cfg.upstreamSampleMint ?? (bound ? new PublicKey(bound) : undefined);
    this.upstreamState = await checkUpstream({ connection: this.chain.connection, repo: this.repo, log: this.log, mint });
  }

  /** What the last `upstream` run found, for /healthz. Null before the first run. */
  get upstreamStatus(): UpstreamStatus | null {
    return this.upstreamState;
  }

  /**
   * P0.7: what pump.fun is still holding for a coin (on the curve, in the pool,
   * in either creator vault, and on the inbox before the split). Read for up to
   * `MAX_PENDING_FEE_COINS_PER_TICK` coins per `index` tick, longest-unrefreshed
   * first, so a long coin list costs the same per tick. One multi-account read
   * per coin; nobody is promised when the next collect happens.
   */
  private async writePendingFees(): Promise<void> {
    if (!this.repo.writable || this.cfg.maxPendingFeeCoinsPerTick === 0) return;
    const order = await this.repo.pendingFeeCandidates(this.cfg.maxPendingFeeCoinsPerTick);
    const rows: { mint: string; amount: bigint }[] = [];
    for (const key of order) {
      if (this.stopping) break;
      const c = this.coins.get(key);
      if (!c) continue;
      try {
        const p = await getPendingCreatorFees(this.chain.connection, this.cfg.programId, c.mint, { vault: c.vault });
        rows.push({ mint: key, amount: p.total });
      } catch (e) {
        this.log.debug("could not read the fees waiting at pump.fun", { mint: key, error: errorMessage(e) });
      }
    }
    if (rows.length > 0) await this.repo.setPendingCreatorFees(rows);
  }

  // ---- published files ----------------------------------------------------------------------------
  /** Serves the inputs of every epoch from the database, so anyone can recompute it (see `verifyEpochFile` in @bop/sdk). */
  readonly files: FileLookup = async (path) => {
    let m = /^\/epoch-files\/([1-9A-HJ-NP-Za-km-z]{32,44})\/index\.json$/.exec(path);
    if (m) {
      // F1: everything a mirror needs to copy a coin's reward files without scanning the chain. Grows, so it is not cached for long.
      const files = (await this.repo.listEpochFiles(m[1]!)).map((f) => ({ asset: f.asset, epochId: f.epochId.toString(), commitment: f.commitment, path: `/epoch-files/${m![1]}/${f.asset}/${f.epochId}.json` }));
      return { contentType: "application/json", body: JSON.stringify({ cluster: await this.clusterName(), notice: NOTICE, mint: m[1], files }), cacheControl: "public, max-age=30" };
    }
    m = /^\/early\/([1-9A-HJ-NP-Za-km-z]{32,44})\.json$/.exec(path);
    if (m) {
      // F3: which buys fell in the coin's early window. `file` is the published record itself: writing it out in canonical
      // form gives back the exact text `commitment` is the hash of. 404 until the `early` task has read the window.
      const f = await this.repo.getEarlyFile(m[1]!);
      if (!f) return null;
      let file: unknown;
      try {
        file = JSON.parse(f.body);
      } catch {
        return null;
      }
      return { contentType: "application/json", body: JSON.stringify({ cluster: await this.clusterName(), notice: NOTICE, mint: m[1], commitment: f.commitment, file }), cacheControl: "public, max-age=60" };
    }
    m = /^\/epoch-files\/([1-9A-HJ-NP-Za-km-z]{32,44})\/([01])\/(\d{1,20})\.json$/.exec(path);
    if (m) {
      const f = await this.repo.getEpochFile(m[1]!, Number(m[2]) as EpochAsset, BigInt(m[3]!));
      return f ? { contentType: "application/json", body: f.body } : null;
    }
    m = /^\/samples\/([1-9A-HJ-NP-Za-km-z]{32,44})\/([a-z0-9-]{1,40})\.bin$/.exec(path);
    if (m) {
      const body = await this.repo.getSampleBody(m[1]!, m[2]!);
      return body ? { contentType: "application/octet-stream", body } : null;
    }
    return null;
  };

  /** The cluster this keeper is pointed at, by its genesis hash. Read once; "unknown" until the node answers. */
  private async clusterName(): Promise<string> {
    if (this.cluster) return this.cluster;
    try {
      this.cluster = clusterLabel(await this.chain.connection.getGenesisHash());
      return this.cluster;
    } catch {
      return clusterLabel(null);
    }
  }

  // ---- scheduling -----------------------------------------------------------------------------
  /** F1 / F2: one row per task, so the site can say when the keeper last checked in. Never a reason for a task to fail. */
  private async beat(task: TaskName, phase: "start" | "ok" | "error", error: string | null = null): Promise<void> {
    if (!this.repo.writable) return;
    try {
      await this.repo.heartbeat(task, this.keeperKey.toBase58(), phase, error);
    } catch (e) {
      this.log.debug("could not write the heartbeat", { task, error: errorMessage(e) });
    }
  }

  async runTask(name: TaskName): Promise<boolean> {
    const st = this.status[name];
    const t0 = Date.now();
    st.runs++;
    st.lastStartedAt = new Date(t0).toISOString();
    await this.beat(name, "start");
    try {
      await this[name]();
      st.lastOkAt = new Date().toISOString();
      st.lastError = null;
      await this.beat(name, "ok");
      return true;
    } catch (e) {
      st.lastError = errorMessage(e);
      this.log.error("task failed", { task: name, error: st.lastError });
      await this.beat(name, "error", st.lastError);
      return false;
    } finally {
      st.lastFinishedAt = new Date().toISOString();
      st.lastDurationMs = Date.now() - t0;
    }
  }

  /** One pass over every task, in dependency order. */
  async runOnce(): Promise<void> {
    for (const t of TASKS) {
      if (this.stopping) return;
      await this.runTask(t);
    }
  }

  private intervalOf(t: TaskName): number {
    return this.cfg.intervals[t];
  }

  /** Runs until stop() is called. Tasks never overlap: one key, one transaction at a time. */
  start(): void {
    if (this.loop) return;
    const nextAt = new Map<TaskName, number>(TASKS.map((t) => [t, 0]));
    this.loop = (async () => {
      while (!this.stopping) {
        this.lastLoopAt = Date.now();
        for (const t of TASKS) {
          if (this.stopping) break;
          if (Date.now() < (nextAt.get(t) ?? 0)) continue;
          await this.runTask(t);
          this.lastLoopAt = Date.now();
          nextAt.set(t, Date.now() + this.intervalOf(t) * 1000);
        }
        if (this.stopping) break;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1000);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = null;
      }
    })();
  }

  /** Asks the loop to stop and waits for the task in flight to finish (up to `timeoutMs`). */
  async stop(timeoutMs = 30_000): Promise<boolean> {
    this.stopping = true;
    this.wake?.();
    if (!this.loop) return true;
    const done = this.loop.then(() => true);
    const timeout = new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs).unref());
    return Promise.race([done, timeout]);
  }

  get isStopping(): boolean {
    return this.stopping;
  }
  get coinCount(): number {
    return this.coins.size;
  }
}
