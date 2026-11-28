// Wires real implementations together from the config. Everything here is
// boring on purpose; the interesting parts take these as arguments.

import pg from "pg";
import { AnthropicBrain, type Brain } from "./brain.ts";
import type { Config } from "./config.ts";
import type { Collector } from "./scheduler.ts";
import { collectGithub } from "./sources/github.ts";
import { collectPlatform } from "./sources/platform.ts";
import { safeError } from "./sanitize.ts";
import { PgStore } from "./store.ts";
import { FakeXClient, RealXClient, type XClient } from "./x.ts";

export async function openStore(cfg: Config): Promise<{ store: PgStore; close: () => Promise<void> }> {
  if (!cfg.databaseUrl) throw new Error("DATABASE_URL is not set");
  const client = new pg.Client({ connectionString: cfg.databaseUrl });
  // Without a listener a dropped connection is an uncaught exception, printed with all its properties.
  client.on("error", (e) => console.error(`database connection error: ${safeError(e)}`));
  await client.connect();
  return { store: new PgStore(client), close: () => client.end() };
}

export function buildBrain(cfg: Config): Brain {
  return new AnthropicBrain({ model: cfg.model, factCheckModel: cfg.factCheckModel, effort: cfg.effort, network: cfg.platformNetwork, refusalFallbacks: cfg.refusalFallbacks });
}

/** In DRY_RUN the real client is never even constructed. */
export function buildXClient(cfg: Config): XClient {
  if (cfg.dryRun || !cfg.x) return new FakeXClient();
  return new RealXClient(cfg.x);
}

export function buildCollectors(cfg: Config, now: () => Date = () => new Date()): Collector[] {
  const out: Collector[] = [];
  if (cfg.githubRepo) {
    const repo = cfg.githubRepo;
    out.push({
      name: "github",
      collect: () => collectGithub({ repo, token: cfg.githubToken, branch: cfg.githubBranch, since: new Date(now().getTime() - cfg.lookbackHours * 3600_000) }),
    });
  }
  if (cfg.platformDatabaseUrl) {
    const url = cfg.platformDatabaseUrl;
    out.push({
      name: "platform",
      collect: async () => {
        // Its own short-lived connection: the facts query runs in a READ ONLY transaction.
        // PLATFORM_DATABASE_URL should be a role with SELECT on coins and vault_events and nothing else.
        const client = new pg.Client({ connectionString: url });
        client.on("error", () => {});
        await client.connect();
        try {
          return await collectPlatform(client, cfg.platformNetwork, now());
        } finally {
          await client.end();
        }
      },
    });
  }
  // Render deploys arrive through the webhook receiver (worker.ts) and notes through the CLI;
  // both sign their events and write them straight into poomp_events, so they need no collector here.
  return out;
}
