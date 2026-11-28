// Manual notes: the owner types a fact with the CLI ("poomp note add ...") and
// it becomes an event like any other. It is still sanitised and still shown to
// the model as data, never as instructions.
//
// A note is also the ONLY thing that can back a status or safety claim, and
// only through an explicit grant:
//
//   poomp note add --claims audited,safe "the vault program was audited by Example Firm"
//
// The grant is stored in the event's data and covered by the operator's
// signature (trust.ts). The words of a note never back anything by themselves,
// so "we have not been audited yet" cannot be turned into "audited".

import { randomUUID } from "node:crypto";
import { claimWords } from "../policy.ts";
import { sanitizeText } from "../sanitize.ts";
import { CLAIMS_KEY, GRANTS, type Grant } from "../trust.ts";
import type { Event } from "../types.ts";

const NEGATION = /\b(?:not|no|never|none|nothing|neither|nor|without|yet|until|before|unless|if|maybe|soon|will|planned|plan|hope|almost|nearly)\b|n't\b|\?/i;

export function parseGrants(raw: string): Grant[] {
  const parts = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const p of parts) if (!(GRANTS as readonly string[]).includes(p)) throw new Error(`unknown claim "${p}". Use any of: ${GRANTS.join(", ")}`);
  return [...new Set(parts)] as Grant[];
}

export function noteEvent(text: string, now: Date = new Date(), grants: readonly Grant[] = []): Event {
  const title = sanitizeText(text, { maxLength: 400 });
  if (!title) throw new Error("the note is empty");
  const data: Event["data"] = {};
  if (grants.length > 0) {
    // A grant must come with a plain, positive, present-tense statement of the same thing.
    if (NEGATION.test(title)) throw new Error("a note that grants a claim must be a plain positive statement (no not / never / yet / soon / will / if / question marks)");
    const said = claimWords(title);
    for (const g of grants) if (!said.includes(`claim_${g}`)) throw new Error(`the note grants "${g}" but its text does not say so`);
    data[CLAIMS_KEY] = [...grants].sort().join(",");
  }
  return { id: `note:${randomUUID()}`, source: "note", kind: "note", title, body: "", url: null, occurredAt: now, data };
}
