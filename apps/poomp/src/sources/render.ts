// Render deploy webhook receiver.
// Render signs webhooks the Standard Webhooks way (https://render.com/docs/webhooks):
//   headers  webhook-id, webhook-timestamp (unix seconds), webhook-signature ("v1,<base64>")
//   message  "<webhook-id>.<webhook-timestamp>.<raw body>"
//   key      the signing secret with its "whsec_" prefix removed, base64-decoded
//   mac      HMAC-SHA256, base64
// Render's docs do not state a tolerance; they suggest "within the last five minutes".

import { createHmac, timingSafeEqual } from "node:crypto";
import { sanitizeText } from "../sanitize.ts";
import type { Event } from "../types.ts";

export const RENDER_TOLERANCE_SECONDS = 300;

export interface RenderHeaders {
  id: string | undefined;
  timestamp: string | undefined;
  signature: string | undefined;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

/**
 * The HMAC key inside a "whsec_<base64>" signing secret, or null when the value
 * is not a usable secret. Node's base64 decoder silently skips invalid
 * characters, so "whsec_" alone or a pasted placeholder would otherwise decode
 * to an empty key that anyone can sign with.
 */
export function renderKey(secret: string): Buffer | null {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) return null;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return key.length >= 24 ? key : null;
}

export function signRenderPayload(secret: string, id: string, timestamp: string, body: string): string {
  const key = renderKey(secret);
  if (!key) throw new Error("unusable signing secret");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

export function verifyRenderSignature(secret: string, h: RenderHeaders, rawBody: string, now: Date = new Date()): VerifyResult {
  if (!secret || !renderKey(secret)) return { ok: false, reason: "no usable signing secret configured" };
  if (!h.id || !h.timestamp || !h.signature) return { ok: false, reason: "missing webhook headers" };
  if (!/^\d{1,12}$/.test(h.timestamp)) return { ok: false, reason: "bad timestamp" };
  const age = Math.abs(now.getTime() / 1000 - Number(h.timestamp));
  if (age > RENDER_TOLERANCE_SECONDS) return { ok: false, reason: "timestamp outside tolerance" };
  const expected = Buffer.from(signRenderPayload(secret, h.id, h.timestamp, rawBody).slice(3), "base64");
  // Standard Webhooks allows several space-separated signatures (used while a secret rotates).
  for (const part of h.signature.split(" ")) {
    const [version, sig] = part.split(",", 2);
    if (version !== "v1" || !sig) continue;
    const got = Buffer.from(sig, "base64");
    if (got.length === expected.length && timingSafeEqual(got, expected)) return { ok: true };
  }
  return { ok: false, reason: "signature mismatch" };
}

/**
 * Turns a verified payload into an Event, or null when it is not a finished
 * deploy we care about. `services` (ids or names) lists the services that
 * count. An empty list accepts nothing: a workspace-wide webhook would turn
 * every redeploy (including poomp's own, after an env var change) into news.
 *
 * The text written here deliberately contains no status word a post could lean
 * on ("live", "launched", ...): see CLAIM_RULES in policy.ts and its test.
 */
export function renderEventFromPayload(payload: unknown, webhookId: string, services: readonly string[]): Event | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.type !== "deploy_ended") return null;
  const d = (p.data && typeof p.data === "object" ? p.data : {}) as Record<string, unknown>;
  const status = String(d.status ?? "");
  if (status !== "succeeded" && status !== "failed") return null; // "canceled" is not news
  const serviceId = sanitizeText(d.serviceId, { maxLength: 60 });
  const serviceName = sanitizeText(d.serviceName, { maxLength: 60 });
  if (!services.includes(serviceId) && !services.includes(serviceName)) return null;
  // data.id is the same across Render's retries, so it makes a stable event id.
  const stable = sanitizeText(typeof d.id === "string" ? d.id : webhookId, { maxLength: 80 });
  const at = new Date(String(p.timestamp ?? ""));
  return {
    id: `render:${stable}`,
    source: "render",
    kind: status === "succeeded" ? "deploy_succeeded" : "deploy_failed",
    title: `a deploy of service ${serviceName} on render finished with status: ${status}. the event does not say what changed`,
    body: "",
    url: null,
    occurredAt: Number.isNaN(at.getTime()) ? new Date() : at,
    data: { serviceName, status },
  };
}
