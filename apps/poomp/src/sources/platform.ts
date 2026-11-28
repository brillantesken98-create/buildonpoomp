// Platform facts, read from the platform's Postgres (tables owned by packages/db).
// Strictly read-only: the queries run inside a READ ONLY transaction, and only
// aggregate counts are read. Coin names, symbols and addresses are never
// selected, so the model cannot be handed an individual coin to talk about.
// If the tables do not exist yet (nothing migrated) the collector returns nothing.

import type { Queryable } from "../store.ts";
import type { Event } from "../types.ts";

const UNDEFINED_TABLE = "42P01";

const VAULT_KINDS: Record<string, string> = {
  collect: "fee_collections",
  buyback_burn: "buyback_and_burns",
  pay_creator: "creator_payouts",
  pay_platform: "platform_payouts",
  reward_claim: "reward_claims",
};

function isMissingTable(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === UNDEFINED_TABLE;
}

export interface PlatformFacts {
  coinsCreated: number;
  vaultEvents: Record<string, number>;
}

export async function readPlatformFacts(db: Queryable): Promise<PlatformFacts | null> {
  await db.query("BEGIN TRANSACTION READ ONLY");
  try {
    const coins = await db.query("SELECT count(*)::int AS n FROM coins");
    const kinds = await db.query("SELECT kind, count(*)::int AS n FROM vault_events GROUP BY kind");
    const vaultEvents: Record<string, number> = {};
    for (const r of kinds.rows) {
      const name = VAULT_KINDS[String(r.kind)];
      if (name) vaultEvents[name] = Number(r.n);
    }
    return { coinsCreated: Number(coins.rows[0]?.n ?? 0), vaultEvents };
  } catch (e) {
    if (isMissingTable(e)) return null;
    throw e;
  } finally {
    await db.query("ROLLBACK");
  }
}

/** One event per day and per distinct set of numbers; identical numbers on the same day collapse to one id. */
export function platformFactsEvent(f: PlatformFacts, network: string, now: Date): Event {
  const net = network.replace(/[^a-z0-9-]/g, "").slice(0, 20) || "devnet";
  const day = now.toISOString().slice(0, 10);
  // Worded without "launched" or "live": generated text must never look like backing for a status claim.
  const parts = [`coins created through the platform: ${f.coinsCreated}`];
  for (const [k, n] of Object.entries(f.vaultEvents).sort()) parts.push(`${k.replace(/_/g, " ")}: ${n}`);
  return {
    id: `platform:facts:${day}:${f.coinsCreated}:${Object.entries(f.vaultEvents).sort().map(([k, n]) => `${k}=${n}`).join(",")}`,
    source: "platform",
    kind: "platform_facts",
    title: `platform numbers on ${net} (${net === "mainnet" ? "the main network" : "a test network"})`,
    body: parts.join("; "),
    url: null,
    occurredAt: now,
    data: { network: net, coinsCreated: f.coinsCreated, ...f.vaultEvents },
  };
}

export async function collectPlatform(db: Queryable, network: string, now: Date): Promise<Event[]> {
  const facts = await readPlatformFacts(db);
  return facts ? [platformFactsEvent(facts, network, now)] : [];
}
