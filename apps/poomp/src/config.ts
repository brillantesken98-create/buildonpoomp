// Every setting comes from the environment and is parsed here, once.
// Defaults are the safe ones: dry run on, approval mode, replies off.

import { renderKey } from "./sources/render.ts";

export type PostMode = "approval" | "auto";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface Config {
  dryRun: boolean;
  postMode: PostMode;
  killSwitch: boolean;
  maxPostsPerDay: number;
  minMinutesBetweenPosts: number;
  maxDraftsPerTick: number;
  maxQueuedDrafts: number;
  similarityThreshold: number;
  allowLinks: boolean;
  siteDomain: string;
  /** "owner/repo" or null when the GitHub collector is not configured. */
  githubRepo: string | null;
  githubBranch: string | null;
  githubToken: string | null;
  lookbackHours: number;
  databaseUrl: string | null;
  platformDatabaseUrl: string | null;
  platformNetwork: string;
  model: string;
  factCheckModel: string;
  effort: Effort;
  refusalFallbacks: boolean;
  renderWebhookSecret: string | null;
  renderServices: string[];
  port: number | null;
  tickIntervalMinutes: number;
  /** Drafts older than this are rejected as stale instead of posted. */
  maxDraftAgeHours: number;
  /** Memory notes older than this are no longer shown to the model. */
  memoryDays: number;
  /** Extra site paths that may be linked (the bare domain always may). */
  sitePaths: string[];
  /** Signs events, approvals and claim grants. Required when DRY_RUN is off. Never printed. */
  operatorSecret: string | null;
  x: { apiKey: string; apiSecret: string; accessToken: string; accessTokenSecret: string } | null;
}

type Env = Record<string, string | undefined>;

const TRUE = new Set(["1", "true", "yes", "on"]);
const FALSE = new Set(["0", "false", "no", "off"]);

function str(env: Env, key: string): string | null {
  const v = env[key]?.trim();
  return v ? v : null;
}

function int(env: Env, key: string, def: number, min: number, max: number): number {
  const raw = str(env, key);
  if (raw === null) return def;
  if (!/^\d+$/.test(raw)) throw new Error(`${key} must be a whole number`);
  const n = Number(raw);
  if (n < min || n > max) throw new Error(`${key} must be between ${min} and ${max}`);
  return n;
}

/** The most capable widely released Claude model at the time of writing (claude-api skill, cached 2026-11-03). */
export const DEFAULT_MODEL = "claude-fable-5-2";

export function loadConfig(env: Env = process.env): Config {
  // DRY_RUN is on unless it is switched off with an explicit false value.
  // A typo ("flase", "") therefore keeps poomp silent.
  const dryRaw = (env.DRY_RUN ?? "true").trim().toLowerCase();
  const dryRun = !FALSE.has(dryRaw);

  // The kill switch is the opposite: anything that is not an explicit "off" value turns it on.
  const killRaw = (env.POOMP_KILL_SWITCH ?? "false").trim().toLowerCase();
  const killSwitch = !(FALSE.has(killRaw) || killRaw === "");

  const modeRaw = (env.POST_MODE ?? "approval").trim().toLowerCase();
  if (modeRaw !== "approval" && modeRaw !== "auto") throw new Error('POST_MODE must be "approval" or "auto"');

  if (TRUE.has((env.REPLIES_ENABLED ?? "false").trim().toLowerCase())) {
    throw new Error("REPLIES_ENABLED=true is not supported: poomp has no reply code path. Leave it unset.");
  }

  const effort = (str(env, "POOMP_EFFORT") ?? "medium") as Effort;
  if (!["low", "medium", "high", "xhigh", "max"].includes(effort)) throw new Error("POOMP_EFFORT must be low, medium, high, xhigh or max");

  const threshold = Number(str(env, "POOMP_SIMILARITY_THRESHOLD") ?? "0.6");
  if (!(threshold > 0 && threshold <= 1)) throw new Error("POOMP_SIMILARITY_THRESHOLD must be in (0, 1]");

  const repo = str(env, "POOMP_GITHUB_REPO");
  if (repo !== null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error('POOMP_GITHUB_REPO must look like "owner/repo"');

  const siteDomain = (str(env, "POOMP_SITE_DOMAIN") ?? "buildonpoomp.fun").toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(siteDomain)) throw new Error("POOMP_SITE_DOMAIN must be a bare domain");

  const xKeys = ["X_API_KEY", "X_API_SECRET", "X_ACCESS_TOKEN", "X_ACCESS_TOKEN_SECRET"] as const;
  const xVals = xKeys.map((k) => str(env, k));
  const haveAllX = xVals.every((v) => v !== null);
  if (!dryRun && !haveAllX) {
    throw new Error(`DRY_RUN=false needs all of ${xKeys.join(", ")}. Refusing to start half-configured.`);
  }

  // The operator secret is the trust root for approvals and owner notes (see trust.ts).
  const operatorSecret = str(env, "POOMP_OPERATOR_SECRET");
  if (operatorSecret !== null && operatorSecret.length < 32) throw new Error("POOMP_OPERATOR_SECRET must be at least 32 characters (for example: openssl rand -hex 32)");
  if (!dryRun && operatorSecret === null) throw new Error("DRY_RUN=false needs POOMP_OPERATOR_SECRET: live approvals and owner notes must be signed.");

  // A signing secret that decodes to a short or empty key would let anyone forge deploy events.
  const renderWebhookSecret = str(env, "RENDER_WEBHOOK_SECRET");
  if (renderWebhookSecret !== null && renderKey(renderWebhookSecret) === null) {
    throw new Error("RENDER_WEBHOOK_SECRET must look like whsec_<base64> and decode to at least 24 bytes");
  }
  const renderServices = (str(env, "POOMP_RENDER_SERVICES") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const portRaw0 = str(env, "PORT");
  if (portRaw0 !== null && renderWebhookSecret !== null && renderServices.length === 0) {
    throw new Error("the webhook receiver needs POOMP_RENDER_SERVICES: list the platform's services (not poomp's own), or every redeploy in the workspace becomes an event");
  }

  const sitePaths = (str(env, "POOMP_SITE_PATHS") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const p of sitePaths) if (!/^\/[a-z0-9\/-]*$/.test(p)) throw new Error("POOMP_SITE_PATHS entries must look like /docs");

  const model = str(env, "POOMP_MODEL") ?? DEFAULT_MODEL;
  const portRaw = str(env, "PORT");

  return {
    dryRun,
    postMode: modeRaw,
    killSwitch,
    maxPostsPerDay: int(env, "POOMP_MAX_POSTS_PER_DAY", 4, 0, 48),
    minMinutesBetweenPosts: int(env, "POOMP_MIN_MINUTES_BETWEEN_POSTS", 120, 1, 10080),
    maxDraftsPerTick: int(env, "POOMP_MAX_DRAFTS_PER_TICK", 3, 1, 10),
    maxQueuedDrafts: int(env, "POOMP_MAX_QUEUED_DRAFTS", 20, 1, 500),
    similarityThreshold: threshold,
    allowLinks: !FALSE.has((env.POOMP_ALLOW_LINKS ?? "true").trim().toLowerCase()),
    siteDomain,
    githubRepo: repo,
    githubBranch: str(env, "POOMP_GITHUB_BRANCH"),
    githubToken: str(env, "POOMP_GITHUB_TOKEN") ?? str(env, "GITHUB_TOKEN"),
    lookbackHours: int(env, "POOMP_LOOKBACK_HOURS", 48, 1, 720),
    databaseUrl: str(env, "DATABASE_URL"),
    // No default on purpose: the platform's database is a different trust zone (see README).
    platformDatabaseUrl: str(env, "PLATFORM_DATABASE_URL"),
    platformNetwork: (str(env, "PLATFORM_NETWORK") ?? "devnet").toLowerCase(),
    model,
    factCheckModel: str(env, "POOMP_FACTCHECK_MODEL") ?? model,
    effort,
    refusalFallbacks: !FALSE.has((env.POOMP_REFUSAL_FALLBACKS ?? "true").trim().toLowerCase()),
    renderWebhookSecret,
    renderServices,
    port: portRaw === null ? null : int(env, "PORT", 0, 1, 65535),
    tickIntervalMinutes: int(env, "POOMP_TICK_INTERVAL_MINUTES", 0, 0, 1440),
    maxDraftAgeHours: int(env, "POOMP_MAX_DRAFT_AGE_HOURS", 24, 1, 720),
    memoryDays: int(env, "POOMP_MEMORY_DAYS", 30, 1, 365),
    sitePaths,
    operatorSecret,
    x: haveAllX
      ? { apiKey: xVals[0]!, apiSecret: xVals[1]!, accessToken: xVals[2]!, accessTokenSecret: xVals[3]! }
      : null,
  };
}

/** A copy that is safe to print: no secret values, only whether they are set. */
export function describeConfig(c: Config): Record<string, unknown> {
  return {
    dryRun: c.dryRun,
    postMode: c.postMode,
    killSwitch: c.killSwitch,
    maxPostsPerDay: c.maxPostsPerDay,
    minMinutesBetweenPosts: c.minMinutesBetweenPosts,
    model: c.model,
    factCheckModel: c.factCheckModel,
    effort: c.effort,
    githubRepo: c.githubRepo,
    githubToken: c.githubToken ? "set" : "not set",
    database: c.databaseUrl ? "set" : "not set",
    renderWebhookSecret: c.renderWebhookSecret ? "set" : "not set",
    xCredentials: c.x ? "set" : "not set",
    operatorSecret: c.operatorSecret ? "set" : "not set",
    platformDatabase: c.platformDatabaseUrl ? "set" : "not set",
    renderServices: c.renderServices,
    maxDraftAgeHours: c.maxDraftAgeHours,
    platformNetwork: c.platformNetwork,
    siteDomain: c.siteDomain,
    allowLinks: c.allowLinks,
  };
}
