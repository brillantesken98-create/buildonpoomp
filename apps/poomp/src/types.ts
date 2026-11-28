// Shared types. Everything that enters from outside (GitHub, Render, Postgres,
// notes) becomes an Event; everything poomp might say becomes a Draft.

export type EventSource = "github" | "render" | "platform" | "note";

export type EventKind =
  | "pr_merged"
  | "release"
  | "commit"
  | "deploy_succeeded"
  | "deploy_failed"
  | "platform_facts"
  | "note";

/** A real thing that happened. `id` is stable: collecting twice never duplicates. */
export interface Event {
  id: string;
  source: EventSource;
  kind: EventKind;
  /** Free text. Always sanitised (see sanitize.ts) before it is stored. */
  title: string;
  body: string;
  /** Only ever a URL on an allowed host, or null. */
  url: string | null;
  occurredAt: Date;
  /** Small structured facts (numbers, flags). Strings in here are sanitised too. */
  data: Record<string, string | number | boolean>;
}

export const CATEGORIES = ["shipped_update", "progress_note", "explainer", "self_joke"] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * Event kinds that count as "something shipped". Only these can back a shipped_update.
 * A deploy is not on the list: Render's webhook does not say which commit was deployed,
 * so "a deploy finished" cannot be tied to any change (and a config redeploy ships nothing).
 */
export const SHIPPED_KINDS: ReadonlySet<EventKind> = new Set(["pr_merged", "release"]);

export interface Candidate {
  text: string;
  category: Category;
  /** Ids of the events this post is based on. */
  eventIds: string[];
  /** Optional short note poomp wants to remember (a running joke, a thing already explained). */
  memoryNote?: string | undefined;
}

export interface FactCheckResult {
  verdict: "pass" | "fail";
  reasons: string[];
}

export interface PolicyResult {
  ok: boolean;
  /** Machine-readable rule ids plus a short human reason, e.g. "cashtag: $ABC". */
  violations: string[];
}

export type DraftStatus =
  | "queued" // passed all three checks, waiting for a human (or for auto mode)
  | "approved" // a human said yes; the next tick may post it
  | "rejected" // failed a check or a human said no
  | "posting" // claimed by a tick; if it stays here the outcome is unknown and a human must look
  | "posted"
  | "failed"; // gave up after repeated X errors

export interface Draft {
  id: number;
  text: string;
  category: Category;
  eventIds: string[];
  status: DraftStatus;
  reasons: string[];
  memoryNote: string | null;
  attempts: number;
  createdAt: Date;
  decidedBy: string | null;
  /** Under which mode the approval was given. A "dry" approval is never posted for real. */
  approvedMode: "dry" | "live" | null;
  /** HMAC over (id, text, mode) made with the operator secret, or null when none is configured. */
  approvalSig: string | null;
}

export interface Post {
  id: number;
  draftId: number;
  xPostId: string | null;
  text: string;
  dryRun: boolean;
  postedAt: Date;
}

export interface MemoryNote {
  id: number;
  kind: "posted" | "note";
  note: string;
  createdAt: Date;
}
