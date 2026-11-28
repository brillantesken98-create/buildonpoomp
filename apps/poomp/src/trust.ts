// Trust roots. poomp's database rows are not trusted by themselves: anything
// else that can write to the database could otherwise forge an owner note or
// an approval. Three things are therefore signed with POOMP_OPERATOR_SECRET
// (HMAC-SHA256), a secret only the operator's CLI and poomp's own services hold:
//
//   events     signed when collected / received / noted; an unsigned event is
//              ignored by the tick when a secret is configured
//   approvals  cover the draft id, the exact text and the mode (dry or live)
//   claim grants  ride on a signed note event (data.claims)
//
// Without a secret (only possible while DRY_RUN is on) nothing is verified,
// claim grants are never honoured, and nothing can reach X anyway.

import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeForCompare } from "./similarity.ts";
import type { Event } from "./types.ts";

export const SIG_KEY = "sig";
export const CLAIMS_KEY = "claims";

/** Claims an owner note may grant. Nothing else can back these words in a post. */
export const GRANTS = ["live", "audited", "safe", "mainnet"] as const;
export type Grant = (typeof GRANTS)[number];

export type ApprovalMode = "dry" | "live";

function mac(secret: string, parts: readonly string[]): string {
  return createHmac("sha256", secret).update(JSON.stringify(parts)).digest("hex");
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function eventParts(e: Event): string[] {
  const data = Object.entries(e.data)
    .filter(([k]) => k !== SIG_KEY)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${typeof v}:${String(v)}`);
  return ["event", e.id, e.source, e.kind, e.title, e.body, e.url ?? "", e.occurredAt.toISOString(), ...data];
}

/** Returns a copy of the event carrying its signature in data.sig. No secret: returned unchanged. */
export function signEvent(e: Event, secret: string | null): Event {
  if (!secret) return e;
  const { [SIG_KEY]: _old, ...rest } = e.data;
  const bare: Event = { ...e, data: rest };
  return { ...bare, data: { ...rest, [SIG_KEY]: mac(secret, eventParts(bare)) } };
}

export function eventSigValid(e: Event, secret: string | null): boolean {
  if (!secret) return false;
  const sig = e.data[SIG_KEY];
  return typeof sig === "string" && same(sig, mac(secret, eventParts(e)));
}

export function approvalSig(secret: string | null, draftId: number, text: string, mode: ApprovalMode): string | null {
  if (!secret) return null;
  return mac(secret, ["approval", String(draftId), normalizeForCompare(text), text, mode]);
}

export function approvalSigValid(secret: string | null, sig: string | null, draftId: number, text: string, mode: ApprovalMode): boolean {
  const want = approvalSig(secret, draftId, text, mode);
  return want !== null && typeof sig === "string" && same(sig, want);
}

/** The claims a note event grants. Only meaningful on a note whose signature was checked. */
export function noteGrants(e: Event): Set<Grant> {
  const raw = e.data[CLAIMS_KEY];
  const out = new Set<Grant>();
  if (e.source !== "note" || e.kind !== "note" || typeof raw !== "string") return out;
  for (const part of raw.split(",")) if ((GRANTS as readonly string[]).includes(part)) out.add(part as Grant);
  return out;
}

/**
 * May this event's free text be treated as written by the team? Outside
 * contributors can write pull request titles and bodies (and edit them after
 * the merge), so their text is a claim, not a fact. The collector records who
 * wrote it in data.trusted.
 */
export function eventTrusted(e: Event): boolean {
  if (e.source === "github") return e.data.trusted === true;
  return true; // render, platform and note events are written by this code or by the operator
}
