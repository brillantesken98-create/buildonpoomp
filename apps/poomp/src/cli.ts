// The human's controls.  node src/cli.ts <command>
//
//   config                     print the settings in effect (no secret values)
//   migrate                    apply schema.sql and migrations
//   drafts [status|all]        list drafts (default: queued, approved and posting)
//   show <id>                  one draft in full, with the events behind it
//   approve <id>               queued -> approved; the next tick posts it (or dry-runs it).
//                              The approval is for the current mode only: one given while
//                              DRY_RUN is on is never posted for real.
//   reject <id> [reason]       queued/approved/posting -> rejected
//   requeue <id>               posting -> approved, after you checked X did NOT get it
//   note add [--claims a,b] <text>   add a fact for poomp to write about. --claims grants
//                              status words (live, audited, safe, mainnet) that nothing else can back
//   memory list | delete <id>  see or remove what he remembers (it is fed into later prompts)
//   kill on | off | status     database kill switch: stops ticks and posting without a redeploy
//   posts [n]                  the last n posts (default 10)
//   tick                       run one real tick now
//   dry-run [events.json]      run a tick against sample events in a throwaway
//                              in-memory store with the fake X client; touches nothing

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnthropicBrain, OfflineBrain, draftUserPrompt, type Brain } from "./brain.ts";
import { describeConfig, loadConfig, type Config } from "./config.ts";
import { migrate } from "./migrate.ts";
import { policyCheck } from "./policy.ts";
import { buildBrain, buildCollectors, buildXClient, openStore } from "./runtime.ts";
import { printable, safeError, sanitizeText } from "./sanitize.ts";
import { KILL_KEY, approveDraft, policyContext, tick } from "./scheduler.ts";
import { noteEvent, parseGrants } from "./sources/notes.ts";
import { eventSigValid, signEvent } from "./trust.ts";
import { MemoryStore, type Store } from "./store.ts";
import type { Draft, DraftStatus, Event } from "./types.ts";
import { FakeXClient } from "./x.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATUSES: DraftStatus[] = ["queued", "approved", "rejected", "posting", "posted", "failed"];

function who(): string {
  return sanitizeText(process.env.POOMP_OPERATOR ?? process.env.USER ?? "human", { maxLength: 40 }) || "human";
}

export function printDraft(d: Draft, out: (s: string) => void): void {
  // Everything a model wrote goes through printable(): no escape sequences reach the terminal.
  out(`#${d.id}  ${d.status.padEnd(8)}  ${d.category.padEnd(14)}  ${d.createdAt.toISOString().slice(0, 16)}${d.status === "approved" ? `  approved for: ${d.approvedMode ?? "?"}` : ""}`);
  out(`    ${printable(d.text).replace(/\n/g, "\n    ")}`);
  // The memory note is part of what an approval lets through: it is fed into later prompts.
  if (d.memoryNote) out(`    memory note (kept if posted): ${printable(d.memoryNote, 300, true)}`);
  if (d.reasons.length > 0) out(`    reasons: ${printable(d.reasons.join("; "), 900, true)}`);
}

function parseId(arg: string | undefined): number {
  if (!arg || !/^\d+$/.test(arg)) throw new Error("give a draft id (a number; see `drafts`)");
  return Number(arg);
}

/** Loads sample events from JSON and sanitises them exactly like a collector would. */
export function loadSampleEvents(file: string): Event[] {
  const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(raw)) throw new Error("the sample file must be a JSON array of events");
  return raw.map((r: Record<string, unknown>, i) => ({
    id: sanitizeText(r.id, { maxLength: 120 }) || `sample:${i}`,
    source: r.source as Event["source"],
    kind: r.kind as Event["kind"],
    title: sanitizeText(r.title, { maxLength: 200 }),
    body: sanitizeText(r.body, { maxLength: 600 }),
    url: null,
    occurredAt: new Date(String(r.occurredAt)),
    data: Object.fromEntries(
      Object.entries((r.data ?? {}) as Record<string, unknown>).map(([k, v]) => [k, typeof v === "number" || typeof v === "boolean" ? v : sanitizeText(v, { maxLength: 80 })]),
    ),
  }));
}

export async function dryRunSample(file: string, cfgIn: Config, out: (s: string) => void, brainOverride?: Brain): Promise<{ store: MemoryStore; x: FakeXClient }> {
  // Forced, whatever the environment says: a sample run never posts.
  const cfg: Config = { ...cfgIn, dryRun: true, killSwitch: false, operatorSecret: null };
  const events = loadSampleEvents(file);
  const store = new MemoryStore();
  const x = new FakeXClient();
  const haveKey = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  const brain = brainOverride ?? (haveKey ? new AnthropicBrain({ model: cfg.model, factCheckModel: cfg.factCheckModel, effort: cfg.effort, network: cfg.platformNetwork, refusalFallbacks: cfg.refusalFallbacks }) : new OfflineBrain());
  out(`dry run against ${events.length} sample events; brain: ${brain instanceof OfflineBrain ? "offline stand-in (no Anthropic key set)" : "model"}; store: in memory; X: fake`);
  out("--- what the drafting model is shown (after sanitising) ---");
  out(draftUserPrompt(events, { recentPosts: [], notes: [] }, cfg.maxDraftsPerTick, cfg.platformNetwork));
  out("--- tick ---");
  const summary = await tick({ cfg, store, brain, x, collectors: [{ name: "sample", collect: async () => events }], log: out });
  out("--- result ---");
  for (const d of store.drafts) printDraft(d, out);
  out(JSON.stringify({ ...summary, notes: undefined, sentToX: x.sent.length }));
  return { store, x };
}

async function withStore<T>(cfg: Config, fn: (store: Store) => Promise<T>): Promise<T> {
  const { store, close } = await openStore(cfg);
  try {
    return await fn(store);
  } finally {
    await close();
  }
}

export async function main(argv: string[], out: (s: string) => void = console.log): Promise<number> {
  const [cmd, ...rest] = argv;
  const cfg = loadConfig();

  switch (cmd) {
    case "config":
      out(JSON.stringify(describeConfig(cfg), null, 2));
      return 0;

    case "migrate": {
      if (!cfg.databaseUrl) throw new Error("DATABASE_URL is not set");
      const { default: pg } = await import("pg");
      const client = new pg.Client({ connectionString: cfg.databaseUrl });
      await client.connect();
      try {
        const r = await migrate(client);
        out(`applied: ${r.applied.join(", ") || "nothing"}; already applied: ${r.alreadyApplied.join(", ") || "nothing"}`);
      } finally {
        await client.end();
      }
      return 0;
    }

    case "drafts": {
      const arg = rest[0];
      const statuses: DraftStatus[] = !arg ? ["queued", "approved", "posting"] : arg === "all" ? STATUSES : STATUSES.includes(arg as DraftStatus) ? [arg as DraftStatus] : [];
      if (statuses.length === 0) throw new Error(`unknown status "${arg}". Use one of: all, ${STATUSES.join(", ")}`);
      return withStore(cfg, async (store) => {
        const drafts = await store.listDrafts(statuses, 100);
        if (drafts.length === 0) out("no drafts");
        for (const d of drafts) printDraft(d, out);
        return 0;
      });
    }

    case "show": {
      const id = parseId(rest[0]);
      return withStore(cfg, async (store) => {
        const d = await store.getDraft(id);
        if (!d) throw new Error(`no draft ${id}`);
        printDraft(d, out);
        for (const e of await store.getEvents(d.eventIds)) {
          const sig = cfg.operatorSecret ? (eventSigValid(e, cfg.operatorSecret) ? "" : "  UNSIGNED: ignored by the checks") : "";
          out(`    based on ${printable(e.id, 120, true)} [${e.kind}] written by ${printable(e.data.text_written_by ?? "the project", 80, true)}: ${printable(e.title, 300, true)}${sig}`);
        }
        return 0;
      });
    }

    case "approve": {
      const id = parseId(rest[0]);
      return withStore(cfg, async (store) => {
        const d = await store.getDraft(id);
        if (!d) throw new Error(`no draft ${id}`);
        // A human can approve a draft, not overrule the rules.
        const cited = (await store.getEvents(d.eventIds)).filter((e) => !cfg.operatorSecret || eventSigValid(e, cfg.operatorSecret));
        const policy = policyCheck(d.text, policyContext(cfg, cited));
        if (!policy.ok) throw new Error(`draft ${id} breaks the rules and cannot be approved: ${printable(policy.violations.join("; "), 600, true)}`);
        if (!(await approveDraft(store, cfg, d, who()))) throw new Error(`draft ${id} is "${d.status}", only a queued draft can be approved`);
        printDraft({ ...d, status: "approved", approvedMode: cfg.dryRun ? "dry" : "live" }, out);
        out(
          cfg.dryRun
            ? `approved #${id} FOR DRY RUN ONLY. The next tick logs it and nothing goes to X. This approval does not carry over: after DRY_RUN=false it has to be approved again.`
            : `approved #${id}. The next tick will post it to X, caps permitting.`,
        );
        return 0;
      });
    }

    case "reject": {
      const id = parseId(rest[0]);
      const reason = sanitizeText(rest.slice(1).join(" "), { maxLength: 200 }) || "rejected by a human";
      return withStore(cfg, async (store) => {
        if (!(await store.transition(id, ["queued", "approved", "posting"], "rejected", { by: who(), reason }))) throw new Error(`draft ${id} does not exist or is already finished`);
        out(`rejected #${id}`);
        return 0;
      });
    }

    case "requeue": {
      const id = parseId(rest[0]);
      return withStore(cfg, async (store) => {
        if (!(await store.transition(id, ["posting"], "approved", { by: who(), reason: "requeued by a human after checking X" }))) throw new Error(`draft ${id} is not stuck in "posting"`);
        out(`requeued #${id}`);
        return 0;
      });
    }

    case "note": {
      if (rest[0] !== "add") throw new Error('usage: note add [--claims live,audited,safe,mainnet] "<text>"');
      let words = rest.slice(1);
      let grants: ReturnType<typeof parseGrants> = [];
      if (words[0] === "--claims") {
        grants = parseGrants(words[1] ?? "");
        words = words.slice(2);
      }
      if (grants.length > 0 && !cfg.operatorSecret) throw new Error("--claims needs POOMP_OPERATOR_SECRET: a grant only counts when the note is signed");
      const event = signEvent(noteEvent(words.join(" "), new Date(), grants), cfg.operatorSecret);
      return withStore(cfg, async (store) => {
        await store.addEvents([event]);
        out(`noted${grants.length > 0 ? ` (grants: ${grants.join(", ")})` : ""}: ${event.title}`);
        return 0;
      });
    }

    case "memory": {
      if (rest[0] === "delete") {
        const id = parseId(rest[1]);
        return withStore(cfg, async (store) => {
          if (!(await store.deleteMemory(id))) throw new Error(`no memory entry ${id}`);
          out(`deleted memory #${id}`);
          return 0;
        });
      }
      if (rest[0] !== "list" && rest[0] !== undefined) throw new Error("usage: memory list | memory delete <id>");
      return withStore(cfg, async (store) => {
        const notes = await store.recentMemory(200);
        if (notes.length === 0) out("no memory yet");
        const cutoff = Date.now() - cfg.memoryDays * 86_400_000;
        for (const m of notes) out(`#${m.id}  ${m.kind.padEnd(6)}  ${m.createdAt.toISOString().slice(0, 16)}${m.createdAt.getTime() < cutoff ? "  (expired, no longer shown to the model)" : ""}  ${printable(m.note, 400, true)}`);
        return 0;
      });
    }

    case "kill": {
      const arg = rest[0];
      if (arg !== "on" && arg !== "off" && arg !== "status") throw new Error("usage: kill on | off | status");
      return withStore(cfg, async (store) => {
        if (arg !== "status") await store.setState(KILL_KEY, arg === "on");
        const db = (await store.getState<boolean>(KILL_KEY)) === true;
        out(`kill switch: database ${db ? "ON" : "off"}, environment (POOMP_KILL_SWITCH) ${cfg.killSwitch ? "ON" : "off"}. ${db || cfg.killSwitch ? "poomp is stopped." : "poomp may run."}`);
        return 0;
      });
    }

    case "posts": {
      const n = rest[0] ? parseId(rest[0]) : 10;
      return withStore(cfg, async (store) => {
        const posts = await store.recentPosts(Math.min(n, 200));
        if (posts.length === 0) out("no posts yet");
        for (const p of posts) out(`${p.postedAt.toISOString().slice(0, 16)}  ${p.dryRun ? "DRY RUN" : `x:${printable(p.xPostId, 40, true)}`}  ${printable(p.text, 600, true)}`);
        return 0;
      });
    }

    case "tick":
      return withStore(cfg, async (store) => {
        const s = await tick({ cfg, store, brain: buildBrain(cfg), x: buildXClient(cfg), collectors: buildCollectors(cfg), log: out });
        out(JSON.stringify({ ...s, notes: undefined }));
        return 0;
      });

    case "dry-run":
      await dryRunSample(rest[0] ?? path.join(HERE, "..", "samples", "events.json"), cfg, out);
      return 0;

    default:
      out("commands: config, migrate, drafts [status|all], show <id>, approve <id>, reject <id> [reason], requeue <id>, note add [--claims a,b] <text>, memory list|delete <id>, kill on|off|status, posts [n], tick, dry-run [events.json]");
      return cmd ? 1 : 0;
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${safeError(e)}`);
    process.exitCode = 1;
  }
}
