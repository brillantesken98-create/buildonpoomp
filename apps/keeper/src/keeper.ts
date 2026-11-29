// The worker itself: ten tasks, each of which re-reads the chain, decides
// what is due, and sends at most a few transactions. Nothing is remembered
// between ticks that the chain or the database does not also hold, so a crash
// or a retry can only repeat a decision, never an effect.
//
// Version 2: every amount is in the coin's QUOTE units (lamports for a SOL
// coin, the quote token's smallest units otherwise); thresholds for token
// quotes are fractions of the coin's seed. The keeper never pays
// account-creation rent for a third party: payouts and claims in a token are
// sent only when the recipient's token account exists.
import { type Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import {
  MAX_REWARD_LEAVES,
  PUMP_AMM_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  RENT_CUSHION_LAMPORTS,
  SAMPLES_PER_PERIOD,
  WSOL_MINT,
  activateInstruction,
  abandonSamplesInstruction,
  buildRewardTree,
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
  decodeSampleFile,
  deriveSampleSeed,
  encodeSampleFile,
  epochAddress,
  epochFileCommitment,
  eventDataToJson,
  expireDevEpochInstruction,
  expireRewardsEpochInstruction,
  fetchPumpFees,
  fireMilestoneInstruction,
  fromHex,
  getCoinMarket,
  getCoinMetadata,
  getMilestones,
  getPendingCreatorFees,
  getPlatformState,
  getRewardEpoch,
  getVaultState,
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
  releaseReserveInstruction,
  rollSamplesInstruction,
  sampleCommitment,
  sampleFileRoot,
  sampleTargetSlots,
  toHex,
  tokenAccountAmount,
  tokenAta,
  unwrapQuoteInstruction,
  type BuybackPlan,
  type CoinMarket,
  type Ctx,
  type EpochAsset,
  type EpochFile,
  type EpochFilePeriod,
  type EpochFileSample,
  type HolderWeight,
  type MilestonesState,
  type PlatformState,
  type VaultEvent,
  type VaultState,
} from "@bop/sdk";
import type { Chain, TxResult } from "./chain.js";
import type { Config } from "./config.js";
import type { FileLookup } from "./health.js";
import { errorMessage, type Logger } from "./log.js";
import type { ClaimRow, EventKind, EventRow, Repo, SamplePeriodRow, SampleRow } from "./repo.js";
import { applyMinimumBalance, eligibleBalances, planDevShares, planEpoch, type PlannedLeaf } from "./rewards-plan.js";
import { exclusionsFor, fetchTokenAccounts, findProgramOwned } from "./snapshot.js";
import { checkUpstream, type UpstreamStatus } from "./upstream.js";

export const TASKS = ["discover", "index", "trades", "collect", "buyback", "payout", "sampling", "milestones", "rewards", "claims", "upstream"] as const;
export type TaskName = (typeof TASKS)[number];

export interface TaskStatus {
  runs: number;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  lastDurationMs: number | null;
}

interface Coin {
  mint: PublicKey;
  vault: VaultState;
  market: CoinMarket | null;
  milestones: MilestonesState | null;
}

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
};
/** Events that are not stored: one per market reading would swamp the table (the milestones rows carry the latest reading). */
const SKIPPED_EVENTS = new Set(["MarketObserved"]);

export function eventToRow(e: VaultEvent, signature: string, slot: number, blockTime: number | null): EventRow {
  const d = e.data;
  const n = (k: string) => (typeof d[k] === "bigint" ? (d[k] as bigint) : null);
  const kind = KINDS[e.name] ?? "other";
  let lamports: bigint | null = null;
  let tokensBought: bigint | null = null;
  let tokensBurned: bigint | null = null;
  if (kind === "buyback_burn") {
    lamports = n("quoteSpent");
    tokensBought = n("tokensBought");
    tokensBurned = n("tokensBurned");
  } else if (["collect", "pay_creator", "pay_platform", "reward_claim", "reserve_release"].includes(kind)) lamports = n("amount");
  else if (e.name === "DevEpochExpired") tokensBurned = n("burned");
  return { signature, eventIndex: e.index, eventName: e.name, kind, slot, blockTime, lamports, tokensBought, tokensBurned, data: eventDataToJson(d) };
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
   */
  async discover(): Promise<void> {
    const conn = this.chain.connection;
    this.platform = await getPlatformState(conn, { programId: this.cfg.programId });
    if (!this.platform) {
      this.log.warn("platform config not found: is BOP_VAULT_PROGRAM_ID right for this cluster?");
      return;
    }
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
          const r = await this.act("discover", v.mint, "collect", [await collectInstruction(this.ctx, { mint: v.mint, cranker: this.keeperKey, quote: coin.vault.quote })], { cu: 400_000, detail: { latching: true } });
          if (!r.ok && !r.simulated) {
            // pump.fun's sweep is failing on a complete curve: start (or finish) the fallback that needs no pump.fun call
            if (coin.vault.completionNotedAt === 0n) await this.act("discover", v.mint, "note_completion", [await noteCompletionInstruction(this.ctx, { mint: v.mint })], { cu: 60_000 });
            else if (BigInt(now) - coin.vault.completionNotedAt >= BigInt(this.cfg.latchFallbackSecs)) await this.act("discover", v.mint, "latch_graduation", [await latchGraduationInstruction(this.ctx, { mint: v.mint, quote: coin.vault.quote })], { cu: 100_000 });
          }
          if (!r.simulated) await reread();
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
        // token quotes: which team members can be paid (the keeper never creates their account)
        let team: { hasQuoteAccount: (boolean | null)[] } | undefined;
        if (!isSolQuote(cv.quote) && this.repo.writable) team = { hasQuoteAccount: await Promise.all(coin.vault.team.map((t) => this.accountExists(tokenAta(cv.quote.mint, t.wallet, cv.quote.tokenProgram)))) };
        await this.repo.upsertCoin(coin.vault, this.flags(coin), team);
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

  // ---- collect --------------------------------------------------------------------
  /** Sweeps and collects creator fees when a simulation says at least the coin's threshold would be booked. */
  async collect(): Promise<void> {
    const conn = this.chain.connection;
    await this.eachCoin("collect", this.usable, async (c) => {
      const m = (c.market = await this.market(c));
      const v = c.vault;
      const min = this.threshold(v, this.cfg.minCollectLamports);
      const tryCollect = async (label: string, ix: TransactionInstruction, cu: number) => {
        const sim = await this.chain.simulate([ix], cu);
        const booked = sim.events.find((e) => e.name === "FeesCollected")?.data.amount;
        if (!sim.ok) {
          this.log.debug("collect simulation failed", { mint: c.mint.toBase58(), label, error: sim.error, errorCode: sim.errorCode });
          return;
        }
        if (typeof booked !== "bigint" || booked < min) return;
        if (this.chain.dryRun) {
          this.log.info("would send", { task: "collect", label, mint: c.mint.toBase58(), amount: booked });
          return;
        }
        await this.act("collect", c.mint, label, [ix], { cu, detail: { expectedAmount: booked } });
      };
      if (m.pool && v.graduated) {
        if (isSolQuote(v.quote)) {
          const wsol = await conn.getAccountInfo(tokenAta(WSOL_MINT, v.inbox, TOKEN_PROGRAM_ID), "confirmed");
          if (wsol && tokenAccountAmount(wsol.data) >= min) await this.act("collect", c.mint, "unwrap_quote", [await unwrapQuoteInstruction(this.ctx, { mint: c.mint })], { cu: 100_000 });
        }
        await tryCollect("collect_amm", await collectAmmInstruction(this.ctx, { mint: c.mint, cranker: this.keeperKey, quote: v.quote }), 400_000);
      }
      // the curve keeps its own creator-fee bucket until it is swept, also after graduation
      await tryCollect("collect", await collectInstruction(this.ctx, { mint: c.mint, cranker: this.keeperKey, quote: v.quote }), 400_000);
      await this.refresh(c);
    });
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
    await this.eachCoin("payout", this.usable, async (c) => {
      const v = await this.refresh(c);
      const q = v.quote;
      const token = !isSolQuote(q);
      const min = this.threshold(v, this.cfg.minPayoutLamports);
      for (const [index, member] of v.team.entries()) {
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
      await this.refresh(c);
    });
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
  private async storeSample(c: Coin, id: string, periodIdx: bigint | null, i: number | null, targetSlot: bigint): Promise<{ row: SampleRow; balances: Map<string, bigint>; excludedOwners: string[]; excludedTokenAccounts: string[] }> {
    const snap = await this.snapshot(c);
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
  private async usableSamples(key: string, periods: SamplePeriodRow[], filter: (s: SampleRow) => boolean): Promise<{ row: SampleRow; balances: Map<string, bigint> }[]> {
    const revealed = new Set(periods.filter((p) => p.status === "revealed").map((p) => p.idx));
    const out: { row: SampleRow; balances: Map<string, bigint> }[] = [];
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

  /** Builds the published file of an epoch and the claim rows for its leaves. */
  private buildEpoch(c: Coin, asset: EpochAsset, epochId: bigint, o: { bucket: bigint; minLeaf: bigint; leaves: PlannedLeaf[]; weights: Map<string, HolderWeight>; window: SampleRow[]; lookback: SampleRow[]; periods: SamplePeriodRow[]; accrualsBefore: ReadonlyMap<string, bigint>; excludedOwners: string[]; excludedTokenAccounts: string[]; milestoneIndex: number | null; windowStartSlot: bigint | null }) {
    const v = c.vault;
    const key = c.mint.toBase58();
    const epoch = epochAddress(this.cfg.programId, c.mint, epochId, asset);
    const tree = buildRewardTree(epoch, o.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: l.amount })));
    const all = [...new Map([...o.lookback, ...o.window].map((s) => [s.id, s])).values()].sort((a, b) => (a.actualSlot < b.actualSlot ? -1 : a.actualSlot > b.actualSlot ? 1 : a.id < b.id ? -1 : 1));
    const file: EpochFile = {
      version: 1,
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
      weights: [...o.weights].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([wallet, w]) => ({ wallet, avg: w.avg.toString(), floor: w.floor.toString(), weight: w.weight.toString() })),
      leaves: o.leaves.map((l) => ({ index: l.index, holder: l.holder, amount: l.amount.toString() })),
      merkleRoot: toHex(tree.root),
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
        let input: { weights: Map<string, HolderWeight>; window: SampleRow[]; lookback: SampleRow[]; excludedOwners: string[]; excludedTokenAccounts: string[]; snapshotSlot: number } | null = null;
        if (v.loyaltyMode === 0) {
          if (this.repo.writable) {
            const s = await this.storeSample(c, `cut-0-${epochId}`, null, null, BigInt(await conn.getSlot("confirmed")));
            input = { weights: computeLoyaltyWeights([s.balances], [s.balances], 0), window: [s.row], lookback: [s.row], excludedOwners: s.excludedOwners, excludedTokenAccounts: s.excludedTokenAccounts, snapshotSlot: Number(s.row.actualSlot) };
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
            input = { weights: computeLoyaltyWeights(window.map((s) => s.balances), lookback.map((s) => s.balances), v.loyaltyBoostBps), window: window.map((s) => s.row), lookback: lookback.map((s) => s.row), excludedOwners: [...ex.owners].sort(), excludedTokenAccounts: [...ex.tokenAccounts].sort(), snapshotSlot: Number(end.actualSlot) };
          }
        }
        if (input) {
          const accruals = await this.repo.getAccruals(key);
          const plain = new Map([...input.weights].map(([w, x]) => [w, x.weight]));
          const plan = planEpoch({ bucket: v.rewardsAmount, balances: plain, accruals, minLeaf });
          if (plan.accrualsReset) this.log.warn("stored accruals exceeded the holder bucket and were discarded", { mint: key });
          if (plan.leaves.length === 0 || plan.total < minLeaf) this.log.debug("no holder is owed a payable amount yet", { mint: key, holders: plain.size, bucket: v.rewardsAmount });
          else {
            const built = this.buildEpoch(c, 0, epochId, { bucket: v.rewardsAmount, minLeaf, leaves: plan.leaves, weights: input.weights, window: input.window, lookback: input.lookback, periods, accrualsBefore: plan.accrualsReset ? new Map() : accruals, excludedOwners: input.excludedOwners, excludedTokenAccounts: input.excludedTokenAccounts, milestoneIndex: null, windowStartSlot: null });
            const root = toHex(built.tree.root);
            const detail = { epochId, leaves: plan.leaves.length, totalAmount: plan.total, holders: plain.size, weighting: v.loyaltyMode, samples: input.window.length, forfeited: plan.forfeited, root, commitment: toHex(built.commitment) };
            // written before sending: if the process dies mid-send, the next run finds this row and checks the chain
            await this.repo.createPendingEpoch(
              { mint: key, asset: 0, epochId, epochAddress: built.epoch.toBase58(), merkleRoot: root, totalAmount: plan.total, numLeaves: plan.leaves.length, claimWindowSecs, snapshotSlot: input.snapshotSlot, commitment: toHex(built.commitment), weighting: v.loyaltyMode, minLeafAmount: minLeaf, milestoneIdx: null },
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
          const weights = computeLoyaltyWeights(chosen.map((s) => s.balances), chosen.map((s) => s.balances), vNow.loyaltyMode === 1 ? vNow.loyaltyBoostBps : 0);
          const plan = planDevShares(due.devPendingTokens, new Map([...weights].map(([w, x]) => [w, x.weight])));
          if (plan.leaves.length === 0) this.log.error("ALERT: no eligible holder for a fired dev-token milestone; its tokens stay locked", { mint: key, milestone: due.index });
          else {
            const epochId = vNow.nextDevEpoch;
            const ex = exclusionsFor(this.cfg.programId, c.mint, c.market, [...this.cfg.extraExcludedOwners, ...[...this.coins.values()].map((x) => x.vault.inbox.toBase58())]);
            const rows = chosen.map((s) => s.row);
            const built = this.buildEpoch(c, 1, epochId, { bucket: plan.total, minLeaf: plan.minLeaf, leaves: plan.leaves, weights, window: rows, lookback: rows, periods, accrualsBefore: new Map(), excludedOwners: [...ex.owners].sort(), excludedTokenAccounts: [...ex.tokenAccounts].sort(), milestoneIndex: due.index, windowStartSlot: due.windowStartSlotAtFire });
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

  // ---- index --------------------------------------------------------------------------------
  /** Reads every new transaction that touched a coin's vault account and stores its bop_vault events. */
  async index(): Promise<void> {
    if (!this.repo.writable) return;
    const conn = this.chain.connection;
    const cursors = new Map((await this.repo.listCoins()).map((r) => [r.mint, r.lastIndexedSignature]));
    await this.eachCoin("index", (c) => cursors.has(c.mint.toBase58()), async (c) => {
      const key = c.mint.toBase58();
      const until = cursors.get(key) ?? undefined;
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
            for (const e of parseVaultEvents(this.cfg.programId, t.meta?.logMessages ?? [])) {
              const m = e.data.mint;
              if (m instanceof PublicKey && m.equals(c.mint) && !SKIPPED_EVENTS.has(e.name)) rows.push(eventToRow(e, sg.signature, t.slot, t.blockTime ?? sg.blockTime ?? null));
            }
          }
          last = { signature: sg.signature, slot: sg.slot };
        }
        if (!last) break;
        stored += await this.repo.indexBatch(key, rows, last);
        if (last.signature !== chunk[chunk.length - 1]?.signature) break;
      }
      if (stored > 0) {
        this.log.info("events indexed", { mint: key, events: stored, transactions: sigs.length });
        await this.refresh(c);
      }
    });
    await this.writePendingFees();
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
    let m = /^\/epoch-files\/([1-9A-HJ-NP-Za-km-z]{32,44})\/([01])\/(\d{1,20})\.json$/.exec(path);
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

  // ---- scheduling -----------------------------------------------------------------------------
  async runTask(name: TaskName): Promise<boolean> {
    const st = this.status[name];
    const t0 = Date.now();
    st.runs++;
    st.lastStartedAt = new Date(t0).toISOString();
    try {
      await this[name]();
      st.lastOkAt = new Date().toISOString();
      st.lastError = null;
      return true;
    } catch (e) {
      st.lastError = errorMessage(e);
      this.log.error("task failed", { task: name, error: st.lastError });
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
