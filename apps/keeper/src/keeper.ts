// The worker itself: seven tasks, each of which re-reads the chain, decides
// what is due, and sends at most a few permissionless transactions. Nothing is
// remembered between ticks that the chain or the database does not also hold,
// so a crash or a retry can only repeat a decision, never an effect.
import { type Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import {
  MIN_BUYBACK_SPEND_LAMPORTS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  RENT_CUSHION_LAMPORTS,
  WSOL_MINT,
  activateInstruction,
  buildRewardTree,
  buybackAndBurnAmmInstruction,
  buybackAndBurnInstruction,
  chooseBuybackSpend,
  claimRewardInstruction,
  collectAmmInstruction,
  collectInstruction,
  curveBuybackPlan,
  curveMarketCap,
  epochPda,
  eventDataToJson,
  expireRewardsEpochInstruction,
  fetchPumpFees,
  fromHex,
  getCoinMarket,
  getCoinMetadata,
  getPlatformState,
  getRewardEpoch,
  getVaultState,
  isRewardClaimed,
  listVaults,
  parseVaultEvents,
  payCreatorInstruction,
  payPlatformInstruction,
  poolBuybackPlan,
  poolMarketCap,
  postRewardsEpochInstruction,
  toHex,
  tokenAccountAmount,
  tokenAta,
  unwrapQuoteInstruction,
  type BuybackPlan,
  type CoinMarket,
  type Ctx,
  type PlatformState,
  type VaultEvent,
  type VaultState,
} from "@bop/sdk";
import type { Chain, TxResult } from "./chain.js";
import type { Config } from "./config.js";
import { errorMessage, type Logger } from "./log.js";
import type { EventRow, Repo } from "./repo.js";
import { eligibleBalances, planEpoch } from "./rewards-plan.js";
import { exclusionsFor, fetchTokenAccounts, findProgramOwned } from "./snapshot.js";

export const TASKS = ["discover", "index", "collect", "buyback", "payout", "rewards", "claims"] as const;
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
}

/** How long a `pending` epoch row may wait for its transaction before it is given up (seconds). */
const PENDING_EPOCH_GRACE_SECS = 180;

export function eventToRow(e: VaultEvent, signature: string, slot: number, blockTime: number | null): EventRow {
  const d = e.data;
  const n = (k: string) => (typeof d[k] === "bigint" ? (d[k] as bigint) : null);
  let kind: EventRow["kind"] = "other";
  let lamports: bigint | null = null;
  let tokensBought: bigint | null = null;
  let tokensBurned: bigint | null = null;
  switch (e.name) {
    case "FeesCollected":
      kind = "collect";
      lamports = n("amount");
      break;
    case "BuybackBurned":
      kind = "buyback_burn";
      lamports = n("lamportsSpent");
      tokensBought = n("tokensBought");
      tokensBurned = n("tokensBurned");
      break;
    case "CreatorPaid":
      kind = "pay_creator";
      lamports = n("amount");
      break;
    case "PlatformPaid":
      kind = "pay_platform";
      lamports = n("amount");
      break;
    case "RewardClaimed":
      kind = "reward_claim";
      lamports = n("amount");
      break;
    default:
      break;
  }
  return { signature, eventIndex: e.index, eventName: e.name, kind, slot, blockTime, lamports, tokensBought, tokensBurned, data: eventDataToJson(d) };
}

export class Keeper {
  readonly status: Record<TaskName, TaskStatus>;
  private readonly ctx: Ctx;
  private coins = new Map<string, Coin>();
  private platform: PlatformState | null = null;
  private nextBuybackAt = new Map<string, number>();
  private minLeafLamports: bigint | null = null;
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

  // ---- plumbing ---------------------------------------------------------------
  /** Sends (or simulates) one transaction for a task and records the attempt. */
  private async act(task: TaskName, mint: PublicKey | null, label: string, ixs: TransactionInstruction[], opts: { cu?: number; signers?: Keypair[]; detail?: Record<string, unknown> } = {}): Promise<TxResult> {
    const startedAt = new Date();
    const r = await this.chain.send(label, ixs, opts.signers ?? [], opts.cu ?? 400_000);
    const fields = { task, label, mint: mint?.toBase58() ?? null, signature: r.signature, simulated: r.simulated, ...opts.detail };
    if (r.ok) this.log.info(r.simulated ? "would send" : "sent", { ...fields, events: r.events.map((e) => e.name) });
    else this.log.warn("transaction failed", { ...fields, error: r.error, errorCode: r.errorCode });
    if (!r.simulated) {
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

  /** Re-reads the vault and writes the coin row. */
  private async refresh(c: Coin): Promise<VaultState> {
    const v = await getVaultState(this.chain.connection, c.mint, { programId: this.cfg.programId });
    if (!v) throw new Error("vault account disappeared");
    c.vault = v;
    await this.repo.upsertCoin(v, { curveComplete: !!c.market?.curve?.complete, graduated: !!c.market?.graduated, unsupportedReason: c.market?.unsupportedReason ?? null });
    return v;
  }

  private usable = (c: Coin) => c.vault.active && !c.market?.unsupportedReason;

  // ---- discover -----------------------------------------------------------------
  /** Finds every vault, binds new ones to their coin, runs pump's permissionless migration, and refreshes the coin rows. */
  async discover(): Promise<void> {
    const conn = this.chain.connection;
    this.platform = await getPlatformState(conn, { programId: this.cfg.programId });
    if (!this.platform) {
      this.log.warn("platform config not found: is BOP_VAULT_PROGRAM_ID right for this cluster?");
      return;
    }
    const known = new Map((await this.repo.listCoins()).map((r) => [r.mint, r]));
    const vaults = await listVaults(conn, { programId: this.cfg.programId });
    const seen = new Map<string, Coin>();
    for (const v of vaults) {
      if (this.stopping) return;
      const key = v.mint.toBase58();
      const coin: Coin = { mint: v.mint, vault: v, market: null };
      seen.set(key, coin);
      const startedAt = new Date();
      try {
        coin.market = await getCoinMarket(conn, v.mint, { programId: this.cfg.programId });
        const m = coin.market;
        if (!v.active && m.curve && !m.unsupportedReason) {
          const r = await this.act("discover", v.mint, "activate", [await activateInstruction(this.ctx, { mint: v.mint })], { cu: 100_000 });
          if (r.ok && !r.simulated) coin.vault = (await getVaultState(conn, v.mint, { programId: this.cfg.programId })) ?? v;
        }
        if (this.cfg.migrateGraduated && m.curve?.complete && !m.pool && !m.unsupportedReason) {
          const g = await conn.getAccountInfo(PublicKey.findProgramAddressSync([Buffer.from("global")], PUMP_PROGRAM_ID)[0], "confirmed");
          if (g) {
            const ix = await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: PUMP_SDK.decodeGlobal(g).withdrawAuthority, mint: v.mint, user: this.keeperKey, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: TOKEN_PROGRAM_ID });
            const r = await this.act("discover", v.mint, "migrate", [ix], { cu: 1_000_000 });
            if (r.ok && !r.simulated) coin.market = await getCoinMarket(conn, v.mint, { programId: this.cfg.programId });
          }
        }
        await this.repo.upsertCoin(coin.vault, { curveComplete: !!coin.market.curve?.complete, graduated: coin.market.graduated, unsupportedReason: coin.market.unsupportedReason });
        if (!known.get(key)?.name && this.repo.writable) {
          const meta = await getCoinMetadata(conn, v.mint);
          if (meta) await this.repo.setCoinMetadata(key, meta);
        }
        if (!known.has(key)) this.log.info("coin discovered", { mint: key, active: coin.vault.active, locked: v.locked, unsupported: coin.market.unsupportedReason });
      } catch (e) {
        this.log.error("discover failed for coin", { mint: key, error: errorMessage(e) });
        await this.repo.recordRun({ task: "discover", mint: key, status: "error", error: errorMessage(e), startedAt }).catch(() => {});
      }
    }
    this.coins = seen;
  }

  // ---- collect --------------------------------------------------------------------
  /** Sweeps and collects creator fees when a simulation says at least MIN_COLLECT_LAMPORTS would be booked. */
  async collect(): Promise<void> {
    const conn = this.chain.connection;
    await this.eachCoin("collect", this.usable, async (c) => {
      c.market = await getCoinMarket(conn, c.mint, { programId: this.cfg.programId });
      const tryCollect = async (label: string, ix: TransactionInstruction, cu: number) => {
        const sim = await this.chain.simulate([ix], cu);
        const booked = sim.events.find((e) => e.name === "FeesCollected")?.data.amount;
        if (!sim.ok) {
          this.log.debug("collect simulation failed", { mint: c.mint.toBase58(), label, error: sim.error, errorCode: sim.errorCode });
          return;
        }
        if (typeof booked !== "bigint" || booked < this.cfg.minCollectLamports) return;
        if (this.chain.dryRun) {
          this.log.info("would send", { task: "collect", label, mint: c.mint.toBase58(), lamports: booked });
          return;
        }
        await this.act("collect", c.mint, label, [ix], { cu, detail: { expectedLamports: booked } });
      };
      if (c.market.pool) {
        const wsol = await conn.getAccountInfo(tokenAta(WSOL_MINT, c.vault.inbox, TOKEN_PROGRAM_ID), "confirmed");
        if (wsol && tokenAccountAmount(wsol.data) >= this.cfg.minCollectLamports) {
          await this.act("collect", c.mint, "unwrap_quote", [await unwrapQuoteInstruction(this.ctx, { mint: c.mint })], { cu: 100_000 });
        }
        await tryCollect("collect_amm", await collectAmmInstruction(this.ctx, { mint: c.mint, cranker: this.keeperKey }), 400_000);
      }
      // the curve keeps its own creator-fee bucket until it is swept, also after graduation
      await tryCollect("collect", await collectInstruction(this.ctx, { mint: c.mint, cranker: this.keeperKey }), 300_000);
      await this.refresh(c);
    });
  }

  // ---- buyback ----------------------------------------------------------------------
  /** The program's view of a buyback for this coin right now, or null when it has nowhere to trade. */
  private async buybackPlan(c: Coin): Promise<BuybackPlan | null> {
    const conn = this.chain.connection;
    const m = (c.market = await getCoinMarket(conn, c.mint, { programId: this.cfg.programId }));
    if (m.venue === "curve" && m.curve) {
      const fees = await fetchPumpFees(conn, { configProgram: PUMP_PROGRAM_ID, marketCap: curveMarketCap(m.curve), payer: this.keeperKey });
      return curveBuybackPlan(m.curve, fees, c.vault);
    }
    if (m.venue === "pool" && m.pool && m.pool.baseReserves > 0n && m.pool.quoteReserves > 0n) {
      const supply = BigInt((await conn.getTokenSupply(c.mint, "confirmed")).value.amount);
      const fees = await fetchPumpFees(conn, { configProgram: PUMP_AMM_PROGRAM_ID, marketCap: poolMarketCap(m.pool.baseReserves, m.pool.quoteReserves, supply), payer: this.keeperKey });
      return poolBuybackPlan(m.pool.baseReserves, m.pool.quoteReserves, fees, c.vault);
    }
    return null;
  }

  /** One randomised chunk per coin per tick, with min_tokens_out computed from the reserves read just before. */
  async buyback(): Promise<void> {
    const conn = this.chain.connection;
    const due = [...this.coins.values()].some((c) => this.usable(c) && c.vault.buybackLamports >= MIN_BUYBACK_SPEND_LAMPORTS);
    if (!due) return;
    const balance = BigInt(await conn.getBalance(this.keeperKey, "confirmed"));
    if (balance < RENT_CUSHION_LAMPORTS + 1_000_000n) {
      this.log.warn("keeper balance too low to lend the buyback rent cushion", { balance, needed: RENT_CUSHION_LAMPORTS + 1_000_000n });
      return;
    }
    const now = await this.chain.now();
    await this.eachCoin("buyback", (c) => this.usable(c) && c.vault.buybackLamports >= MIN_BUYBACK_SPEND_LAMPORTS, async (c) => {
      const key = c.mint.toBase58();
      if ((this.nextBuybackAt.get(key) ?? 0) > now) return;
      const v = await this.refresh(c);
      if (v.buybackLamports < MIN_BUYBACK_SPEND_LAMPORTS || BigInt(now) < v.lastBuybackTs + v.buybackMinIntervalSecs) return;
      const plan = await this.buybackPlan(c);
      if (!plan) return; // between curve completion and migration: nowhere to buy
      const spend = chooseBuybackSpend(plan, this.rand);
      if (spend === null) {
        this.log.debug("buyback not available", { mint: key, allowed: plan.allowed, impactCap: plan.impactCap, bucket: v.buybackLamports });
        return;
      }
      const minTokensOut = plan.minTokensOut(spend, this.cfg.buybackSlippageBps);
      const params = { mint: c.mint, cranker: this.keeperKey, spendLamports: spend, minTokensOut };
      const ix = plan.venue === "curve" ? await buybackAndBurnInstruction(this.ctx, params) : await buybackAndBurnAmmInstruction(this.ctx, params);
      const r = await this.act("buyback", c.mint, plan.venue === "curve" ? "buyback_and_burn" : "buyback_and_burn_amm", [ix], {
        cu: 400_000,
        detail: { venue: plan.venue, spendLamports: spend, minTokensOut, allowed: plan.allowed, impactCapBps: plan.capBps, bucket: v.buybackLamports },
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
  /** Pays the creator and platform buckets once they reach MIN_PAYOUT_LAMPORTS. Recipients are the ones stored on-chain. */
  async payout(): Promise<void> {
    await this.eachCoin("payout", this.usable, async (c) => {
      const v = await this.refresh(c);
      if (v.creatorLamports >= this.cfg.minPayoutLamports) {
        await this.act("payout", c.mint, "pay_creator", [await payCreatorInstruction(this.ctx, { mint: c.mint, creatorWallet: v.creatorWallet })], { cu: 100_000, detail: { lamports: v.creatorLamports, to: v.creatorWallet.toBase58() } });
      }
      if (this.platform && v.platformLamports >= this.cfg.minPayoutLamports) {
        await this.act("payout", c.mint, "pay_platform", [await payPlatformInstruction(this.ctx, { mint: c.mint, treasury: this.platform.treasury })], { cu: 100_000, detail: { lamports: v.platformLamports, to: this.platform.treasury.toBase58() } });
      }
      await this.refresh(c);
    });
  }

  // ---- holder rewards -------------------------------------------------------------------
  /** Brings the database's open epochs in line with the chain. Returns true when a pending epoch is still waiting for its transaction. */
  private async reconcileEpochs(c: Coin, now: number): Promise<boolean> {
    const conn = this.chain.connection;
    const key = c.mint.toBase58();
    let waiting = false;
    for (const e of await this.repo.listOpenEpochs(key)) {
      const onchain = await getRewardEpoch(conn, c.mint, e.epochId, { programId: this.cfg.programId });
      if (e.status === "pending") {
        if (onchain && toHex(onchain.merkleRoot) === e.merkleRoot) {
          await this.repo.confirmEpoch(key, e.epochId, { signature: null, postedAt: Number(onchain.postedAt), claimStart: Number(onchain.claimStart), expiresAt: Number(onchain.expiresAt) });
          this.log.info("pending epoch found on-chain, confirmed", { mint: key, epochId: e.epochId });
        } else if (onchain || c.vault.nextEpoch > e.epochId || Math.floor(Date.now() / 1000) - e.createdAt > PENDING_EPOCH_GRACE_SECS) {
          await this.repo.abandonEpoch(key, e.epochId);
          this.log.warn("pending epoch never landed, abandoned", { mint: key, epochId: e.epochId });
        } else waiting = true;
        continue;
      }
      if (!onchain) continue; // closed on-chain: the indexer sets the final status from the event
      const unclaimed = await this.repo.listUnclaimed(key, e.epochId, 100_000);
      await this.repo.markClaimed(key, e.epochId, unclaimed.filter((u) => isRewardClaimed(onchain, u.leafIndex)).map((u) => u.leafIndex));
      if (BigInt(now) >= onchain.expiresAt) {
        const r = await this.act("rewards", c.mint, "expire_rewards_epoch", [await expireRewardsEpochInstruction(this.ctx, { mint: c.mint, epochId: e.epochId, payer: onchain.payer })], { cu: 100_000, detail: { epochId: e.epochId } });
        if (r.ok && !r.simulated) await this.repo.closeEpoch(key, e.epochId, "expired", r.signature);
      }
    }
    return waiting;
  }

  /** Snapshots holders and posts one epoch per coin when the bucket, the rate limit and the authority allow it. */
  async rewards(): Promise<void> {
    const conn = this.chain.connection;
    const platform = this.platform;
    if (!platform) return;
    const mayPost = platform.rewardsAuthority.equals(this.cfg.rewardsKey.publicKey);
    if (!mayPost) this.log.warn("this keeper's rewards key is not the platform's rewards authority: epochs will not be posted", { rewardsKey: this.cfg.rewardsKey.publicKey.toBase58(), rewardsAuthority: platform.rewardsAuthority.toBase58() });
    this.minLeafLamports ??= BigInt(await conn.getMinimumBalanceForRentExemption(0));
    const minLeaf = this.minLeafLamports;
    const now = await this.chain.now();
    await this.eachCoin("rewards", this.usable, async (c) => {
      const key = c.mint.toBase58();
      const v = await this.refresh(c);
      if (await this.reconcileEpochs(c, now)) return;
      if (!mayPost || v.rewardsLamports < this.cfg.minRewardsEpochLamports) return;
      if (BigInt(now) - v.lastEpochPostedAt < BigInt(this.cfg.rewardsClaimDelaySecs)) return;

      c.market = await getCoinMarket(conn, c.mint, { programId: this.cfg.programId });
      const snap = await fetchTokenAccounts(conn, c.mint);
      const exclude = exclusionsFor(this.cfg.programId, c.mint, c.market, this.cfg.extraExcludedOwners);
      const candidates = [...eligibleBalances(snap.rows, exclude).keys()];
      const balances = eligibleBalances(snap.rows, exclude, await findProgramOwned(conn, candidates));
      const plan = planEpoch({ bucket: v.rewardsLamports, balances, accruals: await this.repo.getAccruals(key), minLeafLamports: minLeaf });
      if (plan.accrualsReset) this.log.warn("stored accruals exceeded the holder bucket and were discarded", { mint: key });
      if (plan.leaves.length === 0 || plan.total < minLeaf) {
        this.log.debug("no holder is owed a payable amount yet", { mint: key, holders: balances.size, bucket: v.rewardsLamports });
        return;
      }
      const epochId = v.nextEpoch;
      const epoch = epochPda(this.cfg.programId, v.address, epochId);
      const tree = buildRewardTree(epoch, plan.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: l.amount })));
      const claimWindowSecs = Math.max(this.cfg.rewardsClaimWindowSecs, Number(platform.minClaimWindowSecs));
      const detail = { epochId, leaves: plan.leaves.length, totalLamports: plan.total, holders: balances.size, snapshotSlot: snap.slot, forfeited: plan.forfeited, root: toHex(tree.root) };
      // written before sending: if the process dies mid-send, the next run finds this row and checks the chain
      await this.repo.createPendingEpoch(
        { mint: key, epochId, epochAddress: epoch.toBase58(), merkleRoot: toHex(tree.root), totalLamports: plan.total, numLeaves: plan.leaves.length, claimWindowSecs, snapshotSlot: snap.slot },
        plan.leaves.map((l) => ({ leafIndex: l.index, holder: l.holder, amount: l.amount, proof: tree.proof(l.index).map(toHex) })),
        plan.accrualsAfter,
      );
      const ix = await postRewardsEpochInstruction(this.ctx, { mint: c.mint, rewardsAuthority: this.cfg.rewardsKey.publicKey, epochId, merkleRoot: tree.root, totalLamports: plan.total, numLeaves: plan.leaves.length, claimWindowSecs });
      const r = await this.act("rewards", c.mint, "post_rewards_epoch", [ix], { cu: 200_000, signers: [this.cfg.rewardsKey], detail });
      if (r.simulated) return;
      const onchain = await getRewardEpoch(conn, c.mint, epochId, { programId: this.cfg.programId });
      if (onchain && toHex(onchain.merkleRoot) === toHex(tree.root)) {
        await this.repo.confirmEpoch(key, epochId, { signature: r.signature, postedAt: Number(onchain.postedAt), claimStart: Number(onchain.claimStart), expiresAt: Number(onchain.expiresAt) });
        await this.refresh(c);
      } else if (!r.ok && !/timed out/.test(r.error ?? "")) {
        // failed on-chain, rejected by preflight, or its blockhash expired: it can never land
        await this.repo.abandonEpoch(key, epochId);
      }
    });
  }

  // ---- claims -----------------------------------------------------------------------------
  /** Cranks open claims so holders are paid without having to come and ask. Anyone may do this; the lamports go to the wallet in the leaf. */
  async claims(): Promise<void> {
    if (!this.cfg.crankClaims) return;
    const conn = this.chain.connection;
    const now = await this.chain.now();
    await this.eachCoin("claims", this.usable, async (c) => {
      const key = c.mint.toBase58();
      let budget = this.cfg.maxClaimsPerTick;
      for (const e of await this.repo.listOpenEpochs(key)) {
        if (budget <= 0 || this.stopping) return;
        if (e.status !== "posted" || e.claimStart === null || e.expiresAt === null || now < e.claimStart || now >= e.expiresAt) continue;
        const onchain = await getRewardEpoch(conn, c.mint, e.epochId, { programId: this.cfg.programId });
        if (!onchain) continue;
        const rows = await this.repo.listUnclaimed(key, e.epochId, budget);
        const already = rows.filter((x) => isRewardClaimed(onchain, x.leafIndex));
        await this.repo.markClaimed(key, e.epochId, already.map((x) => x.leafIndex));
        const open = rows.filter((x) => !isRewardClaimed(onchain, x.leafIndex));
        let batch: { ix: TransactionInstruction; leaf: number }[] = [];
        const flush = async () => {
          if (batch.length === 0) return;
          await this.act("claims", c.mint, "claim_reward", batch.map((b) => b.ix), { cu: Math.min(1_000_000, 80_000 * batch.length + 50_000), detail: { epochId: e.epochId, leaves: batch.map((b) => b.leaf) } });
          batch = [];
        };
        for (const row of open) {
          const ix = await claimRewardInstruction(this.ctx, { mint: c.mint, epochId: e.epochId, index: row.leafIndex, holder: new PublicKey(row.holder), amount: row.amount, proof: row.proof.map(fromHex) });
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
              if (m instanceof PublicKey && m.equals(c.mint)) rows.push(eventToRow(e, sg.signature, t.slot, t.blockTime ?? sg.blockTime ?? null));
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
  }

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
