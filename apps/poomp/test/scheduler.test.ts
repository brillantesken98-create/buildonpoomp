import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { buildXClient } from "../src/runtime.ts";
import { BACKOFF_KEY, tick, type TickDeps } from "../src/scheduler.ts";
import { MemoryStore } from "../src/store.ts";
import type { Candidate, Event } from "../src/types.ts";
import { FakeXClient, RealXClient } from "../src/x.ts";
import { FakeBrain, OP_SECRET, SpyX, approve, cfg, clock, ev } from "./helpers.ts";

const LIVE = { dryRun: false, x: { apiKey: "k", apiSecret: "s", accessToken: "t", accessTokenSecret: "ts" } } as const;

const SENTENCES = [
  "merged a pull request. the humans found three things wrong with it.",
  "tagged a release before lunch. i do not eat lunch. i am a brick.",
  "the keeper got a retry loop. now it fails twice as politely.",
  "rewrote a function four times. the first version was correct.",
  "added a test that checks the other test. nobody asked for this.",
  "the web app compiles again. i would like to thank the semicolon.",
  "renamed a variable. the diff is larger than my understanding of it.",
  "deleted some code today. it was mine. it will not be missed.",
];
let sentence = 0;
/** One distinct, rule-abiding shipped update per event. */
const oneEach = (events: Event[]): Candidate[] => events.map((e) => ({ text: SENTENCES[sentence++ % SENTENCES.length]!, category: "shipped_update", eventIds: [e.id] }));

function deps(over: Partial<TickDeps> & { events?: Event[] } = {}): TickDeps & { store: MemoryStore; brain: FakeBrain; x: SpyX } {
  const events = over.events ?? [ev()];
  return {
    cfg: cfg(),
    store: new MemoryStore(),
    brain: new FakeBrain(oneEach),
    x: new SpyX(),
    collectors: [{ name: "t", collect: async () => events }],
    ...over,
  } as TickDeps & { store: MemoryStore; brain: FakeBrain; x: SpyX };
}

test("defaults are safe: dry run on, approval mode, kill switch off", () => {
  const c = loadConfig({});
  assert.equal(c.dryRun, true);
  assert.equal(c.postMode, "approval");
  assert.equal(c.killSwitch, false);
  assert.equal(c.model, "claude-fable-5-2");
});

test("DRY_RUN stays on for anything that is not an explicit false", () => {
  for (const v of ["true", "1", "yes", "", "flase", "maybe", "TRUE"]) assert.equal(loadConfig({ DRY_RUN: v }).dryRun, true, v);
  assert.throws(() => loadConfig({ DRY_RUN: "false" }), /needs all of X_API_KEY/);
  const x = { X_API_KEY: "a", X_API_SECRET: "b", X_ACCESS_TOKEN: "c", X_ACCESS_TOKEN_SECRET: "d" };
  assert.throws(() => loadConfig({ DRY_RUN: "false", ...x }), /POOMP_OPERATOR_SECRET/, "going live needs the operator secret");
  assert.throws(() => loadConfig({ POOMP_OPERATOR_SECRET: "short" }), /at least 32/);
  assert.equal(loadConfig({ DRY_RUN: "false", ...x, POOMP_OPERATOR_SECRET: OP_SECRET }).dryRun, false);
});

test("the kill switch turns on for anything that is not an explicit off", () => {
  for (const v of ["true", "1", "on", "yes", "stop", "TRUE"]) assert.equal(loadConfig({ POOMP_KILL_SWITCH: v }).killSwitch, true, v);
  for (const v of ["false", "0", "off", "no", ""]) assert.equal(loadConfig({ POOMP_KILL_SWITCH: v }).killSwitch, false, v);
});

test("bad settings are refused, replies cannot be switched on", () => {
  assert.throws(() => loadConfig({ POST_MODE: "yolo" }), /POST_MODE/);
  assert.throws(() => loadConfig({ REPLIES_ENABLED: "true" }), /not supported/);
  assert.throws(() => loadConfig({ POOMP_MAX_POSTS_PER_DAY: "lots" }), /whole number/);
});

test("kill switch: no collecting, no model call, no post, even with approved drafts waiting", async () => {
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", killSwitch: true }) });
  let collected = 0;
  d.collectors = [{ name: "t", collect: async () => (collected++, [ev()]) }];
  const row = await d.store.addDraft({ text: "merged a thing. it works. i am shocked.", category: "shipped_update", eventIds: [], status: "queued", reasons: [] });
  await d.store.transition(row!.id, ["queued"], "approved");
  const s = await tick(d);
  assert.equal(s.skipped, "kill_switch");
  assert.equal(collected, 0);
  assert.equal(d.brain.draftCalls.length + d.brain.factCalls.length, 0);
  assert.equal(d.x.calls.length, 0);
  assert.equal((await d.store.getDraft(row!.id))!.status, "approved");
});

test("DRY_RUN never calls the real client, in either mode, even for approved drafts", async () => {
  for (const postMode of ["approval", "auto"] as const) {
    const d = deps({ cfg: cfg({ dryRun: true, postMode, x: LIVE.x }) });
    await tick(d);
    for (const q of await d.store.listDrafts(["queued"], 10)) await approve(d.store, d.cfg, q.id, "test");
    const s = await tick(d);
    assert.equal(d.x.calls.length, 0, `${postMode}: the X client was called`);
    assert.equal(s.posted, 0);
    assert.equal(d.store.posts.length, 1);
    assert.equal(d.store.posts[0]!.dryRun, true);
    assert.equal(d.store.posts[0]!.xPostId, null);
  }
});

test("DRY_RUN does not even construct the real client", () => {
  assert.ok(buildXClient(cfg({ dryRun: true, x: LIVE.x })) instanceof FakeXClient);
  assert.ok(buildXClient(cfg({ ...LIVE })) instanceof RealXClient);
});

test("approval mode: a passing draft waits in the queue until a human approves it", async () => {
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "approval" }) });
  const s1 = await tick(d);
  assert.equal(s1.queued, 1);
  assert.equal(d.x.calls.length, 0);
  await tick(d);
  assert.equal(d.x.calls.length, 0, "still waiting");
  await approve(d.store, d.cfg, d.store.drafts[0]!.id);
  const s3 = await tick(d);
  assert.equal(s3.posted, 1);
  assert.deepEqual(d.x.calls, [d.store.drafts[0]!.text]);
  assert.equal(d.store.drafts[0]!.status, "posted");
});

test("auto mode posts only shipped updates; every other category still queues", async () => {
  const pr = ev();
  const commit = ev({ kind: "commit", title: "keeper: retry the crank" });
  const brain = new FakeBrain(() => [
    { text: "merged a pull request. the humans found three things wrong with it.", category: "shipped_update", eventIds: [pr.id] },
    { text: "pushed a commit to the keeper. it retries now. so do i.", category: "progress_note", eventIds: [commit.id] },
    { text: "how it works: fees go to a vault and the vault has rules. that is all i know.", category: "explainer", eventIds: [] },
    { text: "i am a brick with googly eyes and commit access. nobody planned this.", category: "self_joke", eventIds: [] },
    // the model CALLS this shipped, but it only cites a commit: code downgrades it
    { text: "tidied the keeper logs. they were loud. now they are less loud.", category: "shipped_update", eventIds: [commit.id] },
  ]);
  const c = clock("2026-11-28T12:00:00Z");
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", maxDraftsPerTick: 10, minMinutesBetweenPosts: 1 }), brain, events: [pr, commit], now: c.now });
  await tick(d);
  for (let i = 0; i < 5; i++) {
    c.advance(5);
    await tick(d);
  }
  assert.equal(d.x.calls.length, 1);
  assert.match(d.x.calls[0]!, /merged a pull request/);
  const byStatus = Object.fromEntries(d.store.drafts.map((x) => [x.text.slice(0, 12), `${x.category}/${x.status}`]));
  assert.deepEqual(Object.values(byStatus).sort(), ["explainer/queued", "progress_note/queued", "progress_note/queued", "self_joke/queued", "shipped_update/posted"]);
});

test("a draft posts only if all three checks pass: fact check failure rejects it", async () => {
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto" }) });
  d.brain.verdict = () => ({ verdict: "fail", reasons: ["the event does not say three things were wrong"] });
  const s = await tick(d);
  assert.equal(s.rejected, 1);
  assert.equal(d.x.calls.length, 0);
  assert.match(d.store.drafts[0]!.reasons.join(" "), /fact check/);
});

test("a fact check that errors never passes; the events are kept and retried, then given up on", async () => {
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto" }) });
  let down = true;
  d.brain.verdict = () => {
    if (down) throw new Error("fact check: Anthropic rate limit");
    return { verdict: "pass", reasons: [] };
  };
  // an outage: nothing stored, nothing posted, the event stays pending
  const s1 = await tick(d);
  assert.equal(d.store.drafts.length, 0);
  assert.equal((await d.store.pendingEvents(10)).length, 1);
  assert.match(s1.notes.join(" "), /fact check could not run/);
  assert.equal(d.x.calls.length, 0);
  // the API comes back: the same event is drafted and checked again
  down = false;
  await tick(d);
  assert.equal(d.store.drafts.length, 1);
  assert.equal(d.store.drafts[0]!.status, "posted");

  // a permanent outage: after three ticks the draft is stored as rejected and the events are released
  const e = deps({ cfg: cfg({ ...LIVE, postMode: "auto" }) });
  e.brain.verdict = () => {
    throw new Error("fact check: Anthropic rate limit");
  };
  for (let i = 0; i < 3; i++) await tick(e);
  assert.equal(e.store.drafts.length, 1);
  assert.equal(e.store.drafts[0]!.status, "rejected");
  assert.equal((await e.store.pendingEvents(10)).length, 0);
  assert.equal(e.x.calls.length, 0);
});

test("if drafting fails the events stay pending and are tried again", async () => {
  const d = deps();
  let fail = true;
  const good = d.brain.script;
  d.brain.script = (e, m) => {
    if (fail) throw new Error("draft: could not reach Anthropic");
    return good(e, m);
  };
  const s1 = await tick(d);
  assert.equal(s1.drafted, 0);
  assert.equal((await d.store.pendingEvents(10)).length, 1);
  fail = false;
  const s2 = await tick(d);
  assert.equal(s2.queued, 1);
  assert.equal((await d.store.pendingEvents(10)).length, 0);
});

test("daily cap: never more than the maximum in any 24 hours", async () => {
  const c = clock("2026-11-28T00:00:00Z");
  const events = Array.from({ length: 6 }, () => ev());
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", maxPostsPerDay: 2, minMinutesBetweenPosts: 1, maxDraftsPerTick: 10, maxDraftAgeHours: 720 }), events, now: c.now });
  for (let i = 0; i < 20; i++) {
    await tick(d);
    c.advance(30);
  }
  assert.equal(d.x.calls.length, 2, "capped at two in the first ten hours");
  c.advance(24 * 60);
  await tick(d);
  assert.equal(d.x.calls.length, 3, "the window rolls");
});

test("a cap of zero means never post", async () => {
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", maxPostsPerDay: 0 }) });
  await tick(d);
  await tick(d);
  assert.equal(d.x.calls.length, 0);
});

test("minimum gap: two approved drafts are not posted closer together than the minimum", async () => {
  const c = clock("2026-11-28T00:00:00Z");
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", maxPostsPerDay: 10, minMinutesBetweenPosts: 120, maxDraftsPerTick: 10 }), events: [ev(), ev()], now: c.now });
  await tick(d);
  assert.equal(d.x.calls.length, 1, "one per tick at most");
  c.advance(119);
  await tick(d);
  assert.equal(d.x.calls.length, 1, "119 minutes is too soon");
  c.advance(1);
  await tick(d);
  assert.equal(d.x.calls.length, 2);
});

test("duplicates and near-duplicates of his own history are suppressed", async () => {
  const c = clock("2026-11-28T00:00:00Z");
  const texts = [
    "merged a pull request. the humans found three things wrong with it.",
    "merged a pull request. the humans found three things wrong with it.", // same
    "Merged a pull request!! the humans found three things wrong with it...", // punctuation only (and fails voice)
    "merged a pull request. the humans found four things wrong with it.", // one word changed
    "tagged a release before lunch. i do not eat lunch. i am a brick.", // different
  ];
  let i = 0;
  const brain = new FakeBrain((events) => [{ text: texts[i++]!, category: "shipped_update", eventIds: [events[0]!.id] }]);
  const store = new MemoryStore();
  const x = new SpyX();
  for (const _t of texts) {
    await tick({ cfg: cfg({ ...LIVE, postMode: "auto", maxPostsPerDay: 10, minMinutesBetweenPosts: 1 }), store, brain, x, collectors: [{ name: "t", collect: async () => [ev()] }], now: c.now });
    c.advance(10);
  }
  assert.deepEqual(x.calls, [texts[0], texts[4]]);
  const dupReasons = store.drafts.filter((d) => d.status === "rejected").map((d) => d.reasons.join(" "));
  // the exact repeats were never even stored (same text hash); the reworded one was stored as a rejected duplicate
  assert.equal(store.drafts.length, 3);
  assert.ok(dupReasons.length === 1 && /duplicate/.test(dupReasons[0]!), dupReasons.join(" | "));
});

test("a draft that became a duplicate while waiting is rejected at post time", async () => {
  const store = new MemoryStore();
  const x = new SpyX();
  const a = await store.addDraft({ text: "the keeper got a retry loop. now it fails twice as politely.", category: "progress_note", eventIds: [], status: "queued", reasons: [] });
  await approve(store, cfg({ ...LIVE }), a!.id);
  await store.recordPost({ draftId: 999, xPostId: "1", text: "the keeper got a retry loop, now it fails twice as politely", dryRun: false, at: new Date("2026-11-20T00:00:00Z") });
  await tick({ cfg: cfg({ ...LIVE }), store, brain: new FakeBrain(() => []), x, collectors: [] });
  assert.equal(x.calls.length, 0);
  assert.equal((await store.getDraft(a!.id))!.status, "rejected");
});

test("idempotent: running the same tick again and again adds nothing and posts nothing twice", async () => {
  const c = clock("2026-11-28T00:00:00Z");
  const events = [ev(), ev()];
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", maxPostsPerDay: 10, minMinutesBetweenPosts: 1, maxDraftsPerTick: 10 }), events, now: c.now });
  for (let i = 0; i < 6; i++) {
    await tick(d);
    c.advance(5);
  }
  assert.equal(d.store.events.size, 2);
  assert.equal(d.brain.draftCalls.length, 1, "events were drafted once");
  assert.equal(d.store.drafts.length, 2);
  assert.equal(d.x.calls.length, 2);
  assert.equal(new Set(d.x.calls).size, 2);
});

test("restart safety: a draft found in \"posting\" (crash mid-send) is never resent automatically", async () => {
  const store = new MemoryStore();
  const x = new SpyX();
  const a = await store.addDraft({ text: "deleted some code today. it was mine. it will not be missed.", category: "progress_note", eventIds: [], status: "queued", reasons: [] });
  await store.transition(a!.id, ["queued"], "approved");
  await store.transition(a!.id, ["approved"], "posting"); // the process died here
  for (let i = 0; i < 3; i++) await tick({ cfg: cfg({ ...LIVE }), store, brain: new FakeBrain(() => []), x, collectors: [] });
  assert.equal(x.calls.length, 0);
  assert.equal((await store.getDraft(a!.id))!.status, "posting");
});

test("two ticks at once: the second one skips", async () => {
  const d = deps();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  d.collectors = [{ name: "slow", collect: () => gate.then(() => [ev()]) }];
  const first = tick(d);
  await new Promise((r) => setImmediate(r));
  const second = await tick(d);
  assert.equal(second.skipped, "locked");
  release();
  assert.equal((await first).skipped, null);
});

test("rate limit: one request, then silence until X's reset time. No retry storm", async () => {
  const c = clock("2026-11-28T00:00:00Z");
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", minMinutesBetweenPosts: 1 }), now: c.now });
  d.x.next = { ok: false, kind: "rate_limited", status: 429, message: "Too Many Requests", retryAt: new Date("2026-11-28T00:15:00Z") };
  await tick(d);
  assert.equal(d.x.calls.length, 1);
  assert.equal(await d.store.getState(BACKOFF_KEY), "2026-11-28T00:15:00.000Z");
  for (let i = 0; i < 14; i++) {
    c.advance(1);
    await tick(d);
  }
  assert.equal(d.x.calls.length, 1, "no calls while backing off");
  assert.equal(d.store.drafts[0]!.status, "approved");
  d.x.next = null;
  c.advance(2);
  await tick(d);
  assert.equal(d.x.calls.length, 2);
  assert.equal(d.store.drafts[0]!.status, "posted");
});

test("ambiguous outcomes (5xx, 2xx without an id) are never resent: the draft is parked for a human", async () => {
  for (const next of [
    { ok: false, kind: "server", status: 503, message: "Service Unavailable", retryAt: null },
    { ok: false, kind: "unknown", status: 201, message: "success status without a post id", retryAt: null },
  ] as const) {
    const c = clock("2026-11-28T00:00:00Z");
    const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", minMinutesBetweenPosts: 1 }), now: c.now });
    d.x.next = next;
    for (let i = 0; i < 6; i++) {
      await tick(d);
      c.advance(5);
    }
    assert.equal(d.x.calls.length, 1, `${next.kind}: sent once, never again`);
    assert.equal(d.store.drafts[0]!.status, "posting");
  }
});

test("a parked draft may have reached X, so it counts toward the daily cap and the minimum gap", async () => {
  const c = clock("2026-11-28T00:00:00Z");
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", maxPostsPerDay: 2, minMinutesBetweenPosts: 60, maxDraftsPerTick: 10 }), events: [ev(), ev(), ev()], now: c.now });
  d.x.next = { ok: false, kind: "network", status: null, message: "TimeoutError", retryAt: null };
  await tick(d);
  assert.equal(d.x.calls.length, 1);
  d.x.next = null;
  c.advance(30);
  await tick(d);
  assert.equal(d.x.calls.length, 1, "30 minutes after the unknown attempt is too soon");
  c.advance(31);
  await tick(d);
  assert.equal(d.x.calls.length, 2, "the gap has passed: the next draft goes out");
  c.advance(61);
  const s = await tick(d);
  assert.equal(d.x.calls.length, 2, "one parked plus one posted is the cap of two");
  assert.match(s.notes.join(" "), /daily cap/);
});

test("a 4xx from X is final on the first attempt", async () => {
  const c = clock("2026-11-28T00:00:00Z");
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto", minMinutesBetweenPosts: 1 }), now: c.now });
  d.x.next = { ok: false, kind: "rejected", status: 400, message: "text too long", retryAt: null };
  for (let i = 0; i < 4; i++) {
    await tick(d);
    c.advance(5);
  }
  assert.equal(d.x.calls.length, 1);
  assert.equal(d.store.drafts[0]!.status, "failed");
});

test("network error: outcome unknown, so the draft is parked for a human and not resent", async () => {
  const d = deps({ cfg: cfg({ ...LIVE, postMode: "auto" }) });
  d.x.next = { ok: false, kind: "network", status: null, message: "TimeoutError", retryAt: null };
  const s = await tick(d);
  await tick(d);
  assert.equal(d.x.calls.length, 1);
  assert.equal(d.store.drafts[0]!.status, "posting");
  assert.match(s.notes.join(" "), /requeue or reject/);
});

test("what he posted is remembered and shown to the next draft call", async () => {
  const c = clock("2026-11-28T00:00:00Z");
  const store = new MemoryStore();
  const brain = new FakeBrain(oneEach);
  const base = { cfg: cfg({ postMode: "auto" as const, minMinutesBetweenPosts: 1 }), store, brain, x: new SpyX(), now: c.now };
  await tick({ ...base, collectors: [{ name: "t", collect: async () => [ev()] }] });
  c.advance(5);
  await tick({ ...base, collectors: [{ name: "t", collect: async () => [ev()] }] });
  const second = brain.draftCalls[1]!;
  assert.equal(second.memory.recentPosts.length, 1);
  assert.equal(second.memory.notes.length, 1);
  assert.match(second.memory.notes[0]!, /^shipped_update: /);
});

test("a full queue stops drafting (no model calls) until a human clears it", async () => {
  const d = deps({ cfg: cfg({ maxQueuedDrafts: 1 }), events: [ev()] });
  await tick(d);
  d.collectors = [{ name: "t", collect: async () => [ev()] }];
  const s = await tick(d);
  assert.equal(d.brain.draftCalls.length, 1);
  assert.match(s.notes.join(" "), /queue is full/);
});
