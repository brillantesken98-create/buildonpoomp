import type { Brain, BrainMemory } from "../src/brain.ts";
import { loadConfig, type Config } from "../src/config.ts";
import type { PolicyContext } from "../src/policy.ts";
import { approveDraft } from "../src/scheduler.ts";
import { noteEvent } from "../src/sources/notes.ts";
import type { Store } from "../src/store.ts";
import { signEvent, type Grant } from "../src/trust.ts";
import type { Candidate, Event, FactCheckResult } from "../src/types.ts";
import type { XClient, XPostResult } from "../src/x.ts";

export function cfg(over: Partial<Config> = {}): Config {
  return { ...loadConfig({ POOMP_GITHUB_REPO: "bop/platform" }), ...over };
}

export function ctx(events: Event[] = [], over: Partial<PolicyContext> = {}): PolicyContext {
  return { siteDomain: "buildonpoomp.fun", githubRepo: "bop/platform", allowLinks: true, events, ...over };
}

/** A test operator secret (never a real one). */
export const OP_SECRET = "test-operator-secret-0123456789abcdef";

/** An owner note signed with the test secret, optionally granting claims. */
export function signedNote(text: string, grants: Grant[] = []): Event {
  return signEvent(noteEvent(text, new Date("2026-11-28T09:00:00Z"), grants), OP_SECRET);
}

/** What `poomp approve` does: approve for the mode in `c`, signed if `c` has a secret. */
export async function approve(store: Store, c: Config, id: number, by = "owner"): Promise<boolean> {
  const d = await store.getDraft(id);
  return d ? approveDraft(store, c, d, by) : false;
}

let n = 0;
export function ev(over: Partial<Event> = {}): Event {
  n++;
  return { id: `test:${n}`, source: "github", kind: "pr_merged", title: `vault: tidy the lock step ${n}`, body: "", url: null, occurredAt: new Date(Date.UTC(2026, 10, 28, 9, 0, n)), data: { trusted: true }, ...over };
}

/** A model stand-in. `script` decides what it "writes"; calls are recorded. */
export class FakeBrain implements Brain {
  draftCalls: { events: Event[]; memory: BrainMemory }[] = [];
  factCalls: { text: string; events: Event[] }[] = [];
  script: (events: Event[], memory: BrainMemory) => Candidate[];
  verdict: (text: string, events: Event[]) => FactCheckResult = () => ({ verdict: "pass", reasons: [] });
  constructor(script: (events: Event[], memory: BrainMemory) => Candidate[]) {
    this.script = script;
  }
  async draft(events: Event[], memory: BrainMemory, max: number): Promise<Candidate[]> {
    this.draftCalls.push({ events, memory });
    return this.script(events, memory).slice(0, max);
  }
  async factCheck(text: string, events: Event[]): Promise<FactCheckResult> {
    this.factCalls.push({ text, events });
    return this.verdict(text, events);
  }
}

/** Stands in for the REAL X client: every call is recorded so tests can prove there were none. */
export class SpyX implements XClient {
  calls: string[] = [];
  next: XPostResult | null = null;
  async post(text: string): Promise<XPostResult> {
    this.calls.push(text);
    return this.next ?? { ok: true, id: `x-${this.calls.length}` };
  }
}

export const clock = (iso: string) => {
  let t = new Date(iso).getTime();
  return { now: () => new Date(t), advance: (minutes: number) => void (t += minutes * 60_000) };
};
