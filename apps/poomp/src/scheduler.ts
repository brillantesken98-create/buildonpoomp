// One tick: collect events, draft, check, then queue or post according to the
// mode and the caps. Safe to run from cron, safe to run twice at once (the
// second run skips), safe to kill at any line:
//   - events have stable ids, so collecting again adds nothing
//   - a draft's text hash is unique, so drafting again adds nothing
//   - a draft is claimed (approved -> posting) with one UPDATE before X is called,
//     and a post row is unique per draft, so nothing is ever posted twice
//   - a draft left in "posting" (crash, timeout, 5xx, a 2xx without an id) is NOT
//     retried: whether X got it is unknown, so a human decides (cli: requeue or
//     reject). Until then it counts toward the daily cap and the minimum gap.
//   - an approval says under which mode it was given and is signed by the
//     operator secret: approvals given while DRY_RUN was on are never posted
//     for real, and a row another database writer flipped to "approved" is not posted

import type { Brain } from "./brain.ts";
import type { Config } from "./config.ts";
import { policyCheck, type PolicyContext } from "./policy.ts";
import { printable, safeError, sanitizeText } from "./sanitize.ts";
import { findNearDuplicate } from "./similarity.ts";
import type { NewDraft, Store } from "./store.ts";
import { approvalSig, approvalSigValid, eventSigValid, eventTrusted, signEvent, type ApprovalMode } from "./trust.ts";
import { SHIPPED_KINDS, type Candidate, type Draft, type Event } from "./types.ts";
import type { XClient } from "./x.ts";

export interface Collector {
  name: string;
  collect(): Promise<Event[]>;
}

export interface TickDeps {
  cfg: Config;
  store: Store;
  brain: Brain;
  x: XClient;
  collectors: Collector[];
  now?: () => Date;
  log?: (line: string) => void;
}

export interface TickSummary {
  skipped: "kill_switch" | "locked" | null;
  newEvents: number;
  drafted: number;
  queued: number;
  rejected: number;
  posted: number;
  dryPosted: number;
  notes: string[];
}

const MAX_EVENTS_PER_DRAFT_CALL = 20;
const HISTORY_FOR_DUPLICATES = 200;
/** Attempts before a draft that X keeps refusing for auth reasons is parked as failed. */
const MAX_ATTEMPTS = 3;
/** Ticks a fact check may fail for transient reasons before the draft is given up on. */
const MAX_FACTCHECK_RETRIES = 3;
const MAX_STORED_TEXT = 600;
export const BACKOFF_KEY = "x_backoff_until";
/** Database kill switch, set with `poomp kill on`. Read at the start of a tick and again before every X call. */
export const KILL_KEY = "kill";
/** When the last real request to X was started, whatever came back. Counts toward the minimum gap. */
export const LAST_ATTEMPT_KEY = "x_last_attempt_at";
export const FACTCHECK_RETRY_KEY = "factcheck_retries";

export function policyContext(cfg: Config, events: readonly Event[]): PolicyContext {
  return { siteDomain: cfg.siteDomain, githubRepo: cfg.githubRepo, allowLinks: cfg.allowLinks, events, network: cfg.platformNetwork, sitePaths: cfg.sitePaths, operatorSecret: cfg.operatorSecret };
}

export async function killSwitchOn(cfg: Config, store: Pick<Store, "getState">): Promise<boolean> {
  return cfg.killSwitch || (await store.getState<boolean>(KILL_KEY)) === true;
}

/** With an operator secret configured, only events whose signature verifies count. */
function verified(cfg: Config, events: readonly Event[]): Event[] {
  return cfg.operatorSecret ? events.filter((e) => eventSigValid(e, cfg.operatorSecret)) : [...events];
}

/** queued -> approved, recording the mode the approval was given under and the operator's signature. */
export async function approveDraft(store: Store, cfg: Config, d: Pick<Draft, "id" | "text">, by: string, opts: { dropMemoryNote?: boolean } = {}): Promise<boolean> {
  const mode: ApprovalMode = cfg.dryRun ? "dry" : "live";
  return store.transition(d.id, ["queued"], "approved", { by, approval: { mode, sig: approvalSig(cfg.operatorSecret, d.id, d.text, mode) }, dropMemoryNote: opts.dropMemoryNote === true });
}

/** Runs the three checks on one candidate and returns the draft row to store. `transient` means the fact check could not run. */
export async function evaluateCandidate(c: Candidate, shown: readonly Event[], history: readonly string[], deps: Pick<TickDeps, "cfg" | "brain">): Promise<NewDraft & { transient: boolean }> {
  const raw = typeof c.text === "string" ? c.text.trim() : "";
  // What is stored and later printed is capped and has no control characters,
  // whatever the model wrote. The checks run on the raw text.
  const text = printable(raw, MAX_STORED_TEXT);
  const reasons: string[] = [];
  const byId = new Map(shown.map((e) => [e.id, e]));
  const ids = [...new Set(Array.isArray(c.eventIds) ? c.eventIds.filter((x) => typeof x === "string") : [])];
  const unknown = ids.filter((id) => !byId.has(id));
  if (unknown.length > 0) reasons.push("grounding: cites an event that was not supplied");
  const cited = ids.flatMap((id) => byId.get(id) ?? []);

  let category = c.category;
  if (category === "shipped_update" && !cited.some((e) => SHIPPED_KINDS.has(e.kind))) {
    // "Shipped" is the only category auto mode posts, so code decides what counts as shipped, not the model.
    category = "progress_note";
  }
  if ((category === "shipped_update" || category === "progress_note") && cited.length === 0) reasons.push("grounding: an update must cite at least one event");

  const policy = policyCheck(raw, policyContext(deps.cfg, cited));
  reasons.push(...policy.violations.map((v) => printable(`policy: ${v}`, 240, true)));
  if (text !== raw && policy.ok) reasons.push("policy: chars: control characters or far too long");

  const dup = text ? findNearDuplicate(text, history, deps.cfg.similarityThreshold) : null;
  if (dup !== null) reasons.push("duplicate: too close to something already posted or queued");

  // The model check runs last and only for drafts that survived the code checks.
  let transient = false;
  if (reasons.length === 0) {
    try {
      const fc = await deps.brain.factCheck(text, cited);
      if (fc.verdict !== "pass") reasons.push(...(fc.reasons.length > 0 ? fc.reasons : ["no reason given"]).map((r) => `fact check: ${sanitizeText(r, { maxLength: 200 })}`));
    } catch (e) {
      // No verdict is a failed verdict; the caller decides whether to try again next tick.
      transient = true;
      reasons.push(`fact check: could not be completed (${safeError(e)})`);
    }
  }

  // A memory note is fed back into later prompts, so it has to clear the same
  // bar as a post: the word rules AND the fact check against the same events.
  let memoryNote: string | undefined;
  if (reasons.length === 0 && typeof c.memoryNote === "string" && c.memoryNote.trim()) {
    const note = sanitizeText(c.memoryNote, { maxLength: 200 });
    if (note && policyCheck(note, policyContext(deps.cfg, cited)).ok) {
      try {
        if ((await deps.brain.factCheck(note, cited)).verdict === "pass") memoryNote = note;
      } catch {
        // no verdict, no note
      }
    }
  }

  return { text, category, eventIds: cited.map((e) => e.id), memoryNote, status: reasons.length === 0 ? "queued" : "rejected", reasons, transient };
}

export async function tick(deps: TickDeps): Promise<TickSummary> {
  const { cfg, store, brain, x } = deps;
  const now = deps.now ?? (() => new Date());
  const log = (s: string) => (deps.log ?? (() => {}))(printable(s, 900, true));
  const summary: TickSummary = { skipped: null, newEvents: 0, drafted: 0, queued: 0, rejected: 0, posted: 0, dryPosted: 0, notes: [] };
  const note = (s: string) => {
    summary.notes.push(s);
    log(s);
  };

  // The kill switch stops everything: no collecting, no model calls, no posting.
  if (await killSwitchOn(cfg, store)) {
    summary.skipped = "kill_switch";
    note("kill switch is on: doing nothing");
    return summary;
  }

  const ran = await store.withTickLock(async () => {
    // ---- 1. collect (and sign: from here on an event is only believed if it carries our signature)
    for (const c of deps.collectors) {
      try {
        summary.newEvents += await store.addEvents((await c.collect()).map((e) => signEvent(e, cfg.operatorSecret)));
      } catch (e) {
        note(`collector ${c.name} failed: ${safeError(e)}`);
      }
    }

    // ---- 2. draft and check
    const open = await store.listDrafts(["queued", "approved", "posting"], cfg.maxQueuedDrafts + 1);
    const allPending = await store.pendingEvents(MAX_EVENTS_PER_DRAFT_CALL);
    const pending = verified(cfg, allPending);
    if (pending.length < allPending.length) {
      const bad = allPending.filter((e) => !pending.includes(e));
      await store.markEventsConsumed(bad.map((e) => e.id));
      note(`ignored ${bad.length} event(s) without a valid signature: they were not written by poomp or the operator`);
    }
    if (open.length >= cfg.maxQueuedDrafts) {
      note(`queue is full (${open.length} open drafts): not drafting until some are approved or rejected`);
    } else if (pending.length > 0) {
      const posts = await store.recentPosts(HISTORY_FOR_DUPLICATES);
      const memory = await store.recentMemory(30, new Date(now().getTime() - cfg.memoryDays * 86_400_000));
      let candidates: Candidate[] | null = null;
      try {
        candidates = await brain.draft(pending, { recentPosts: posts.slice(0, 20).map((p) => p.text), notes: memory.map((m) => m.note) }, cfg.maxDraftsPerTick);
      } catch (e) {
        // Events stay pending and are tried again next tick.
        note(`drafting failed: ${safeError(e)}`);
      }
      if (candidates !== null) {
        const history = [...posts.map((p) => p.text), ...open.map((d) => d.text)];
        const retries = (await store.getState<number>(FACTCHECK_RETRY_KEY)) ?? 0;
        const keepPending = new Set<string>();
        for (const c of candidates.slice(0, cfg.maxDraftsPerTick)) {
          const { transient, ...row } = await evaluateCandidate(c, pending, history, deps);
          if (!row.text) continue;
          if (transient && retries + 1 < MAX_FACTCHECK_RETRIES) {
            // An outage is not a verdict: keep the events, store nothing, try again next tick.
            for (const id of row.eventIds) keepPending.add(id);
            note("fact check could not run: the draft was not stored and its events stay pending");
            continue;
          }
          const saved = await store.addDraft({ ...row, createdAt: now() });
          if (saved === null) continue; // drafted before
          summary.drafted++;
          if (saved.status === "queued") {
            summary.queued++;
            history.push(saved.text);
            log(`draft ${saved.id} queued [${saved.category}]: ${saved.text}`);
          } else {
            summary.rejected++;
            log(`draft ${saved.id} rejected: ${saved.reasons.join("; ")}`);
          }
        }
        await store.markEventsConsumed(pending.map((e) => e.id).filter((id) => !keepPending.has(id)));
        if (keepPending.size > 0) await store.setState(FACTCHECK_RETRY_KEY, retries + 1);
        else if (retries > 0) await store.setState(FACTCHECK_RETRY_KEY, 0);
      }
    }

    // ---- 3. post (or pretend to)
    // Old drafts say "today" about last week. They are dropped, not posted late.
    const maxAgeMs = cfg.maxDraftAgeHours * 3600_000;
    for (const d of await store.listDrafts(["queued", "approved"], cfg.maxQueuedDrafts + 50)) {
      if (now().getTime() - d.createdAt.getTime() > maxAgeMs) {
        await store.transition(d.id, ["queued", "approved"], "rejected", { reason: `stale: older than ${cfg.maxDraftAgeHours} hours`, by: "tick" });
        log(`draft ${d.id} rejected: stale`);
      }
    }

    const backoff = await store.getState<string>(BACKOFF_KEY);
    if (backoff && new Date(backoff).getTime() > now().getTime()) {
      note(`X asked us to wait until ${backoff}: not posting`);
      return;
    }

    if (cfg.postMode === "auto") {
      // Auto mode approves exactly one category on its own, and only when every
      // event behind the draft was written by the team. A draft that rests on an
      // outside contributor's words waits for a human like everything else.
      for (const d of await store.listDrafts(["queued"], cfg.maxQueuedDrafts)) {
        if (d.category !== "shipped_update") continue;
        const cited = verified(cfg, await store.getEvents(d.eventIds));
        if (cited.length === 0 || cited.length !== d.eventIds.length || !cited.every(eventTrusted)) continue;
        // Model-written memory notes are not kept in auto mode: nobody reads them.
        await approveDraft(store, cfg, d, "auto", { dropMemoryNote: true });
      }
    }

    for (const d of await store.listDrafts(["approved"], cfg.maxQueuedDrafts)) {
      const t = now();
      if (!cfg.dryRun) {
        // An approval counts only for the mode it was given under, and only with the operator's signature.
        if (d.approvedMode !== "live") {
          await store.transition(d.id, ["approved"], "queued", { reason: "approved while DRY_RUN was on: approve it again to post for real", by: "tick" });
          note(`draft ${d.id}: approved under dry run, moved back to the queue`);
          continue;
        }
        if (cfg.operatorSecret && !approvalSigValid(cfg.operatorSecret, d.approvalSig, d.id, d.text, "live")) {
          await store.transition(d.id, ["approved"], "queued", { reason: "approval signature missing or invalid: approve it again with the CLI", by: "tick" });
          note(`draft ${d.id}: approval is not signed by the operator, moved back to the queue`);
          continue;
        }
      }
      // Drafts parked in "posting" may have reached X, so they count as posts until a human resolves them.
      const parked = (await store.listDrafts(["posting"], 100)).length;
      if (cfg.maxPostsPerDay === 0 || (await store.countPostsSince(new Date(t.getTime() - 24 * 3600_000))) + parked >= cfg.maxPostsPerDay) {
        note("daily cap reached: not posting");
        break;
      }
      const posts = await store.recentPosts(HISTORY_FOR_DUPLICATES);
      const lastAttempt = await store.getState<string>(LAST_ATTEMPT_KEY);
      const lastMs = Math.max(posts[0]?.postedAt.getTime() ?? 0, lastAttempt ? new Date(lastAttempt).getTime() || 0 : 0);
      if (lastMs > 0 && t.getTime() - lastMs < cfg.minMinutesBetweenPosts * 60_000) {
        note("too soon after the last post: not posting");
        break;
      }

      // Check again right before sending: rules or history may have changed since the draft was queued.
      const cited = verified(cfg, await store.getEvents(d.eventIds));
      const policy = policyCheck(d.text, policyContext(cfg, cited));
      if (!policy.ok) {
        await store.transition(d.id, ["approved"], "rejected", { reason: printable(`policy at post time: ${policy.violations.join("; ")}`, 400, true), by: "tick" });
        continue;
      }
      if (findNearDuplicate(d.text, posts.map((p) => p.text), cfg.similarityThreshold) !== null) {
        await store.transition(d.id, ["approved"], "rejected", { reason: "duplicate at post time", by: "tick" });
        continue;
      }

      // The database kill switch is read again here, so `poomp kill on` stops a tick that is already running.
      if ((await store.getState<boolean>(KILL_KEY)) === true) {
        note("kill switch was turned on: stopped before posting");
        return;
      }

      // Claim it. If another process claimed it first, move on.
      if (!(await store.transition(d.id, ["approved"], "posting", { countAttempt: true }))) continue;

      if (cfg.dryRun) {
        // DRY_RUN: the X client is not called at all.
        await store.recordPost({ draftId: d.id, xPostId: null, text: d.text, dryRun: true, at: t });
        summary.dryPosted++;
        log(`DRY RUN, not sent to X. draft ${d.id}: ${d.text}`);
      } else {
        await store.setState(LAST_ATTEMPT_KEY, t.toISOString());
        const res = await x.post(d.text);
        if (!res.ok) {
          const why = printable(`x ${res.kind}${res.status ? ` ${res.status}` : ""}: ${res.message}`, 240, true);
          if (res.kind === "network" || res.kind === "unknown" || res.kind === "server") {
            // Unknown outcome: a timeout, a 5xx or a success without an id can all mean X created the post.
            // Leave it in "posting" for a human; never resend blindly.
            note(`draft ${d.id}: ${why}. Left in "posting": check the account, then requeue or reject it.`);
          } else if (res.kind === "duplicate") {
            await store.transition(d.id, ["posting"], "rejected", { reason: why, by: "tick" });
          } else if (res.kind === "rejected") {
            // X said no to this text (4xx). Sending it again will not change that.
            await store.transition(d.id, ["posting"], "failed", { reason: why, by: "tick" });
            note(`draft ${d.id}: ${why} (not retried)`);
          } else {
            if (res.kind === "rate_limited" && res.retryAt) await store.setState(BACKOFF_KEY, res.retryAt.toISOString());
            if (res.kind === "auth") await store.setState(BACKOFF_KEY, new Date(t.getTime() + 3600_000).toISOString());
            const giveUp = d.attempts + 1 >= MAX_ATTEMPTS && res.kind !== "rate_limited";
            await store.transition(d.id, ["posting"], giveUp ? "failed" : "approved", { reason: why, by: "tick" });
            note(`draft ${d.id}: ${why}${giveUp ? " (giving up)" : ""}`);
          }
          break; // one failure ends posting for this tick
        }
        await store.recordPost({ draftId: d.id, xPostId: res.id, text: d.text, dryRun: false, at: t });
        summary.posted++;
        log(`posted draft ${d.id} as ${printable(res.id, 40, true)}`);
      }
      await store.addMemory("posted", `${d.category}: ${d.text}`);
      if (d.memoryNote) await store.addMemory("note", d.memoryNote);
    }
  });

  if (ran === null) {
    summary.skipped = "locked";
    note("another tick is running: skipped");
  }
  return summary;
}
