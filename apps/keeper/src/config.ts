// Everything the keeper reads from the environment, validated once at start.
import fs from "node:fs";
import bs58 from "bs58";
import { Keypair, PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";
import {
  INBOX_RESERVE_LAMPORTS,
  LATCH_FALLBACK_SECS,
  MAX_SAMPLE_PERIOD_SLOTS,
  MILESTONE_REARM_COOLDOWN_SECS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_FEE_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  REWARDS_CLAIM_DELAY_SECS,
  REWARDS_STALL_FLOOR_LAMPORTS,
  REWARDS_STALL_FLOOR_SEED_DIVISOR,
  SAMPLES_PER_PERIOD,
  TRIAL_COMMIT_WINDOW_SECS,
} from "@bop/sdk";
import type { Level } from "./log.js";

export interface Config {
  rpcUrl: string;
  /** Null only in DRY_RUN. */
  databaseUrl: string | null;
  /** False for no TLS; otherwise TLS, verifying the server certificate unless DATABASE_SSL_REJECT_UNAUTHORIZED=false. */
  databaseSsl: false | { rejectUnauthorized: boolean };
  programId: PublicKey;
  keeper: Keypair;
  /** Signs post_rewards_epoch. Defaults to the keeper key. */
  rewardsKey: Keypair;
  dryRun: boolean;
  port: number;
  logLevel: Level;
  intervals: { discover: number; collect: number; buyback: number; payout: number; rewards: number; index: number; claims: number; trades: number; sampling: number; milestones: number; upstream: number; early: number; holders: number; stall: number };
  /** Up to this many extra seconds, chosen at random, are added to a coin's pause between two buybacks. */
  buybackJitterSecs: number;
  /** Tolerance below the fee-adjusted spot quote; clamped to each vault's own maximum. */
  buybackSlippageBps: number;
  minCollectLamports: bigint;
  minPayoutLamports: bigint;
  minRewardsEpochLamports: bigint;
  rewardsClaimWindowSecs: number;
  /** The program's challenge delay (24 h in production; a test build uses seconds). */
  rewardsClaimDelaySecs: number;
  crankClaims: boolean;
  maxClaimsPerTick: number;
  migrateGraduated: boolean;
  priorityFeeMicroLamports: number;
  /** Extra token owners never paid holder rewards. */
  extraExcludedOwners: string[];
  /**
   * Below this the keeper logs a warning at start, for its fee wallet and for
   * the rewards key when that is another wallet (the rewards key pays the rent
   * of every reward round it posts, so a dry one posts nothing).
   */
  minKeeperBalanceLamports: bigint;
  // ---- version 2 ----
  /** Token-quote coins: the collect and payout thresholds are the coin's seed divided by this (SOL coins use the *_LAMPORTS settings). */
  tokenQuoteThresholdDivisor: bigint;
  /** The program's wait between note_completion and latch_graduation (1 h in production; a test build uses seconds). */
  latchFallbackSecs: number;
  /** F2: length of a sampling period in slots (the program allows 9000 to 432000 in production). */
  samplePeriodSlots: number;
  /** A sample taken more than this many slots after its target is marked late in the published file. */
  sampleLateSlots: number;
  /** Fewest samples a loyalty-weighted fee epoch's window may have. */
  minWindowSamples: number;
  /** HMAC key the sampling seeds are derived from. Never logged. */
  sampleMasterSecret: Uint8Array;
  /** F4 / F5: while a confirmation window is open the next reading is sent after a random delay in this range (seconds). */
  observeMinDelaySecs: number;
  observeMaxDelaySecs: number;
  /** The program's cooldown before a disarmed milestone may arm again (15 min in production). */
  rearmCooldownSecs: number;
  /** The program's collect window after a hold ends, before anyone may settle it (14 days in production; a test build uses seconds). */
  trialCommitWindowSecs: number;
  /** How often a sent transaction's status is polled (ms). */
  confirmPollMs: number;
  /** Trades indexer: most transactions read per coin, venue and tick (the rest waits for the next tick). */
  maxTradeTxPerTick: number;
  // ---- version 3 (P0) ----
  /** P0.7: coins whose fees waiting at pump.fun are read per `index` tick, longest-unrefreshed first. 0 turns the figure off. */
  maxPendingFeeCoinsPerTick: number;
  /**
   * P0.12b: a coin of this cluster whose bonding curve the hourly upstream
   * check measures (the only way to tell whether `created_at_slot` is there).
   * Null: the first coin the keeper knows, by address.
   */
  upstreamSampleMint: PublicKey | null;
  // ---- version 3 (F3) ----
  /** `early`: windows read per tick, and the most transactions of a curve or pool a window read walks. */
  earlyLimits: { maxCoinsPerTick: number; maxSignatures: number };
  /** `holders`: coins measured per tick, and the age (seconds) past which figures are measured again without a trade. */
  holdersLimits: { maxCoinsPerTick: number; maxAgeSecs: number };
}

/**
 * F1: a token-quote coin's smallest fee round is five collect thresholds,
 * that is 5 x seed / TOKEN_QUOTE_THRESHOLD_DIVISOR. The program's stall floor
 * is seed / REWARDS_STALL_FLOOR_SEED_DIVISOR. So the divisor may not go below
 * this, or the keeper would wait for more than the floor.
 */
export const MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR = REWARDS_STALL_FLOOR_SEED_DIVISOR * 5n;

/** What `ack-upstream` needs: the database, nothing else. No key, no RPC. */
export interface DbConfig {
  databaseUrl: string;
  databaseSsl: false | { rejectUnauthorized: boolean };
}

type Env = Record<string, string | undefined>;

function need(env: Env, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
}
function int(env: Env, name: string, def: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = env[name]?.trim();
  if (!raw) return def;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number, got "${raw}"`);
  const n = Number(raw);
  if (n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}, got ${n}`);
  return n;
}
function big(env: Env, name: string, def: bigint, min: bigint): bigint {
  const raw = env[name]?.trim();
  if (!raw) return def;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number of lamports, got "${raw}"`);
  const n = BigInt(raw);
  if (n < min) throw new Error(`${name} must be at least ${min}`);
  return n;
}
function bool(env: Env, name: string, def: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return def;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  throw new Error(`${name} must be true or false, got "${raw}"`);
}
function pubkey(env: Env, name: string): PublicKey {
  const v = need(env, name);
  try {
    return new PublicKey(v);
  } catch {
    throw new Error(`${name} is not a valid address`);
  }
}

/** A keypair from a file path, a JSON byte array, or a base58 secret key. The value itself is never logged. */
export function parseKeypair(value: string, name: string, readFile: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): Keypair {
  let text = value.trim();
  const fromBytes = (b: Uint8Array) => {
    if (b.length !== 64) throw new Error(`${name}: a secret key is 64 bytes, got ${b.length}`);
    return Keypair.fromSecretKey(b);
  };
  try {
    if (!text.startsWith("[") && (text.includes("/") || text.includes("\\") || text.endsWith(".json"))) text = readFile(text).trim();
    if (text.startsWith("[")) {
      const arr: unknown = JSON.parse(text);
      if (!Array.isArray(arr) || !arr.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) throw new Error("not a byte array");
      return fromBytes(Uint8Array.from(arr as number[]));
    }
    return fromBytes(bs58.decode(text));
  } catch (e) {
    const why = e instanceof Error && e.message.startsWith(name) ? e.message : `${name} is not a keypair file path, a JSON byte array or a base58 secret key`;
    throw new Error(why);
  }
}

function fixedProgram(env: Env, name: string, compiled: PublicKey) {
  const v = env[name]?.trim();
  if (v && v !== compiled.toBase58()) {
    throw new Error(`${name} is ${v}, but the vault program and @bop/sdk are built for ${compiled.toBase58()}. This id cannot be changed by configuration.`);
  }
}

export function loadConfig(env: Env = process.env): Config {
  const dryRun = bool(env, "DRY_RUN", false);
  const rpcUrl = need(env, "RPC_URL");
  try {
    const u = new URL(rpcUrl);
    if (!["http:", "https:"].includes(u.protocol)) throw new Error();
  } catch {
    throw new Error("RPC_URL must be an http(s) URL");
  }
  const databaseUrl = env.DATABASE_URL?.trim() || null;
  if (!databaseUrl && !dryRun) throw new Error("DATABASE_URL is required (it may be left out only with DRY_RUN=true)");
  fixedProgram(env, "PUMP_PROGRAM_ID", PUMP_PROGRAM_ID);
  fixedProgram(env, "PUMP_AMM_PROGRAM_ID", PUMP_AMM_PROGRAM_ID);
  fixedProgram(env, "PUMP_FEE_PROGRAM_ID", PUMP_FEE_PROGRAM_ID);
  const keeper = parseKeypair(need(env, "KEEPER_KEYPAIR"), "KEEPER_KEYPAIR");
  const rewardsKey = env.REWARDS_KEYPAIR?.trim() ? parseKeypair(env.REWARDS_KEYPAIR, "REWARDS_KEYPAIR") : keeper;
  const level = (env.LOG_LEVEL?.trim().toLowerCase() || "info") as Level;
  if (!["debug", "info", "warn", "error"].includes(level)) throw new Error("LOG_LEVEL must be debug, info, warn or error");
  // "The master secret lives with the rewards key": derived from it unless one is configured.
  const secretText = env.SAMPLE_MASTER_SECRET?.trim();
  if (secretText && secretText.length < 32) throw new Error("SAMPLE_MASTER_SECRET must be at least 32 characters");
  const sampleMasterSecret = Uint8Array.from(createHash("sha256").update(secretText ? `bop-sample-master:${secretText}` : Buffer.concat([Buffer.from("bop-sample-master-key:"), Buffer.from(rewardsKey.secretKey)])).digest());
  const observeMin = int(env, "OBSERVE_MIN_DELAY_SECS", 40, 0, 3600);
  const observeMax = int(env, "OBSERVE_MAX_DELAY_SECS", 80, 0, 3600);
  if (observeMax < observeMin) throw new Error("OBSERVE_MAX_DELAY_SECS must not be below OBSERVE_MIN_DELAY_SECS");
  // F1, the stall rule: a creator may switch on "rewards not posted for N days
  // go to buy and burn", and its clock runs once the holder bucket reaches the
  // program's floor. A keeper that waits for MORE than the floor before it
  // posts a round would let that clock run while it sits on its hands, and
  // anyone could then take the holders' money to the burn. So these two
  // settings may never put the keeper's own threshold above the floor.
  const minRewardsEpochLamports = big(env, "MIN_REWARDS_EPOCH_LAMPORTS", 50_000_000n, INBOX_RESERVE_LAMPORTS);
  if (minRewardsEpochLamports > REWARDS_STALL_FLOOR_LAMPORTS) {
    throw new Error(`MIN_REWARDS_EPOCH_LAMPORTS must not be above ${REWARDS_STALL_FLOOR_LAMPORTS} (the program's stall floor for SOL coins): a keeper that waits for more could be raced by the stall release`);
  }
  const tokenQuoteThresholdDivisor = big(env, "TOKEN_QUOTE_THRESHOLD_DIVISOR", 3_000n, 1n);
  if (tokenQuoteThresholdDivisor < MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR) {
    throw new Error(`TOKEN_QUOTE_THRESHOLD_DIVISOR must be at least ${MIN_TOKEN_QUOTE_THRESHOLD_DIVISOR}: below it the keeper's smallest fee round on a token-quote coin is above the program's stall floor (seed / ${REWARDS_STALL_FLOOR_SEED_DIVISOR})`);
  }
  const extra = (env.EXCLUDED_HOLDERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const e of extra) {
    try {
      new PublicKey(e);
    } catch {
      throw new Error(`EXCLUDED_HOLDERS contains an invalid address: ${e}`);
    }
  }
  return {
    rpcUrl,
    databaseUrl,
    databaseSsl: bool(env, "DATABASE_SSL", false) ? { rejectUnauthorized: bool(env, "DATABASE_SSL_REJECT_UNAUTHORIZED", true) } : false,
    programId: pubkey(env, "BOP_VAULT_PROGRAM_ID"),
    keeper,
    rewardsKey,
    dryRun,
    port: int(env, "PORT", 8080, 0, 65535),
    logLevel: level,
    intervals: {
      discover: int(env, "DISCOVER_INTERVAL_SECS", 60, 1),
      collect: int(env, "COLLECT_INTERVAL_SECS", 120, 1),
      buyback: int(env, "BUYBACK_INTERVAL_SECS", 20, 1),
      payout: int(env, "PAYOUT_INTERVAL_SECS", 600, 1),
      rewards: int(env, "REWARDS_INTERVAL_SECS", 3600, 1),
      index: int(env, "INDEX_INTERVAL_SECS", 15, 1),
      claims: int(env, "CLAIMS_INTERVAL_SECS", 300, 1),
      trades: int(env, "TRADES_INTERVAL_SECS", 10, 1),
      sampling: int(env, "SAMPLING_INTERVAL_SECS", 20, 1),
      milestones: int(env, "MILESTONES_INTERVAL_SECS", 15, 1),
      upstream: int(env, "UPSTREAM_INTERVAL_SECS", 3600, 1),
      early: int(env, "EARLY_INTERVAL_SECS", 30, 1),
      holders: int(env, "HOLDERS_INTERVAL_SECS", 120, 1),
      stall: int(env, "STALL_INTERVAL_SECS", 3600, 1),
    },
    buybackJitterSecs: int(env, "BUYBACK_JITTER_SECS", 45, 0, 86_400),
    buybackSlippageBps: int(env, "BUYBACK_SLIPPAGE_BPS", 100, 1, 1000),
    minCollectLamports: big(env, "MIN_COLLECT_LAMPORTS", 5_000_000n, 1n),
    // a payout below the rent-exempt minimum cannot land on an empty wallet
    minPayoutLamports: big(env, "MIN_PAYOUT_LAMPORTS", 10_000_000n, INBOX_RESERVE_LAMPORTS),
    minRewardsEpochLamports,
    rewardsClaimWindowSecs: int(env, "REWARDS_CLAIM_WINDOW_SECS", 7 * 24 * 60 * 60, 1, 365 * 24 * 60 * 60),
    rewardsClaimDelaySecs: int(env, "REWARDS_CLAIM_DELAY_SECS", REWARDS_CLAIM_DELAY_SECS, 1),
    crankClaims: bool(env, "CRANK_CLAIMS", true),
    maxClaimsPerTick: int(env, "MAX_CLAIMS_PER_TICK", 25, 1, 1000),
    migrateGraduated: bool(env, "MIGRATE_GRADUATED", true),
    priorityFeeMicroLamports: int(env, "PRIORITY_FEE_MICROLAMPORTS", 0, 0),
    extraExcludedOwners: extra,
    minKeeperBalanceLamports: big(env, "MIN_KEEPER_BALANCE_LAMPORTS", 50_000_000n, 0n),
    tokenQuoteThresholdDivisor,
    latchFallbackSecs: int(env, "LATCH_FALLBACK_SECS", LATCH_FALLBACK_SECS, 1),
    samplePeriodSlots: int(env, "SAMPLE_PERIOD_SLOTS", 54_000, SAMPLES_PER_PERIOD, MAX_SAMPLE_PERIOD_SLOTS),
    sampleLateSlots: int(env, "SAMPLE_LATE_SLOTS", 150, 1),
    minWindowSamples: int(env, "MIN_WINDOW_SAMPLES", SAMPLES_PER_PERIOD, 1, 10_000),
    sampleMasterSecret,
    observeMinDelaySecs: observeMin,
    observeMaxDelaySecs: observeMax,
    rearmCooldownSecs: int(env, "REARM_COOLDOWN_SECS", MILESTONE_REARM_COOLDOWN_SECS, 0),
    trialCommitWindowSecs: int(env, "TRIAL_COMMIT_WINDOW_SECS", TRIAL_COMMIT_WINDOW_SECS, 1),
    confirmPollMs: int(env, "CONFIRM_POLL_MS", 400, 50, 10_000),
    maxTradeTxPerTick: int(env, "MAX_TRADE_TX_PER_TICK", 500, 1, 100_000),
    maxPendingFeeCoinsPerTick: int(env, "MAX_PENDING_FEE_COINS_PER_TICK", 100, 0, 10_000),
    upstreamSampleMint: env.UPSTREAM_SAMPLE_MINT?.trim() ? pubkey(env, "UPSTREAM_SAMPLE_MINT") : null,
    earlyLimits: { maxCoinsPerTick: int(env, "EARLY_MAX_COINS_PER_TICK", 5, 1), maxSignatures: int(env, "EARLY_MAX_SIGNATURES", 20_000, 1000) },
    holdersLimits: { maxCoinsPerTick: int(env, "HOLDERS_MAX_COINS_PER_TICK", 20, 1), maxAgeSecs: int(env, "HOLDERS_MAX_AGE_SECS", 3600, 1) },
  };
}

/**
 * The database alone, for `ack-upstream`: that CLI reads no key, talks to no
 * cluster and needs neither `RPC_URL` nor a program id.
 */
export function loadDbConfig(env: Env = process.env): DbConfig {
  return {
    databaseUrl: need(env, "DATABASE_URL"),
    databaseSsl: bool(env, "DATABASE_SSL", false) ? { rejectUnauthorized: bool(env, "DATABASE_SSL_REJECT_UNAUTHORIZED", true) } : false,
  };
}

/** What may be logged about the configuration: no secret material. */
export function describeConfig(c: Config): Record<string, unknown> {
  let rpcHost = "?";
  try {
    rpcHost = new URL(c.rpcUrl).host; // the path or query may carry an API key
  } catch {
    /* validated earlier */
  }
  return {
    rpcHost,
    database: c.databaseUrl ? "configured" : "none",
    programId: c.programId.toBase58(),
    keeper: c.keeper.publicKey.toBase58(),
    rewardsKey: c.rewardsKey.publicKey.toBase58(),
    dryRun: c.dryRun,
    port: c.port,
    intervals: c.intervals,
    buybackJitterSecs: c.buybackJitterSecs,
    buybackSlippageBps: c.buybackSlippageBps,
    minCollectLamports: c.minCollectLamports.toString(),
    minPayoutLamports: c.minPayoutLamports.toString(),
    minRewardsEpochLamports: c.minRewardsEpochLamports.toString(),
    rewardsClaimWindowSecs: c.rewardsClaimWindowSecs,
    rewardsClaimDelaySecs: c.rewardsClaimDelaySecs,
    crankClaims: c.crankClaims,
    migrateGraduated: c.migrateGraduated,
    tokenQuoteThresholdDivisor: c.tokenQuoteThresholdDivisor.toString(),
    samplePeriodSlots: c.samplePeriodSlots,
    minWindowSamples: c.minWindowSamples,
    observeDelaySecs: [c.observeMinDelaySecs, c.observeMaxDelaySecs],
    maxPendingFeeCoinsPerTick: c.maxPendingFeeCoinsPerTick,
    upstreamSampleMint: c.upstreamSampleMint?.toBase58() ?? null,
  };
}
