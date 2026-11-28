// X client. One interface, two implementations:
//   RealXClient  POST https://api.x.com/2/tweets with OAuth 1.0a user context
//   FakeXClient  records what it was asked to post; used by tests and DRY_RUN
//
// Facts checked against docs.x.com on 2026-11-28 (see README for links):
//   endpoint POST /2/tweets, JSON body {"text": "..."}, success is HTTP 201 with data.id;
//   limit 100 requests / 15 min per user, 10,000 / 24 h per app; a 429 carries
//   x-rate-limit-reset (unix seconds).
//
// Failure handling: post() makes exactly ONE request and never retries. The
// scheduler stops posting for the rest of the tick after any failure and, on a
// rate limit, stays quiet until the reset time. No retry storms.
// Ambiguous outcomes ("network", "unknown" = 2xx without an id, "server" = 5xx,
// which X may send after it created the post) are never resent: the scheduler
// parks the draft for a human. A plain 4xx ("rejected") is final.
//
// Secrets: the four credentials are held in private fields, used only to sign,
// and never put in an error message or a log line.

import { createHmac, randomBytes } from "node:crypto";
import type { FetchLike } from "./sources/github.ts";

export type XPostResult =
  | { ok: true; id: string }
  | {
      ok: false;
      kind: "rate_limited" | "auth" | "duplicate" | "rejected" | "server" | "network" | "unknown";
      status: number | null;
      /** Short and safe to log: never contains request headers. */
      message: string;
      /** When X says posting may resume (rate limits only). */
      retryAt: Date | null;
    };

export interface XClient {
  post(text: string): Promise<XPostResult>;
}

export class FakeXClient implements XClient {
  readonly sent: string[] = [];
  /** Set to make the next calls fail the same way (tests). */
  failWith: Exclude<XPostResult, { ok: true }> | null = null;
  async post(text: string): Promise<XPostResult> {
    if (this.failWith) return this.failWith;
    this.sent.push(text);
    return { ok: true, id: `fake-${this.sent.length}` };
  }
}

export interface XCredentials {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessTokenSecret: string;
}

/** RFC 3986 percent-encoding, as OAuth 1.0a requires. */
function enc(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * OAuth 1.0a HMAC-SHA1 signature. `params` are the oauth_* values plus any
 * query or form parameters. A JSON body is not part of the signature (RFC 5849
 * only signs form-encoded bodies), so for POST /2/tweets `extra` is empty.
 */
export function oauth1Signature(method: string, url: string, params: Record<string, string>, consumerSecret: string, tokenSecret: string): string {
  const normalized = Object.entries(params)
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([ak, av], [bk, bv]) => (ak === bk ? (av < bv ? -1 : av > bv ? 1 : 0) : ak < bk ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const base = `${method.toUpperCase()}&${enc(url)}&${enc(normalized)}`;
  return createHmac("sha1", `${enc(consumerSecret)}&${enc(tokenSecret)}`).update(base).digest("base64");
}

export function oauth1Header(method: string, url: string, creds: XCredentials, opts: { nonce?: string; timestamp?: string; extra?: Record<string, string> } = {}): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: creds.apiKey,
    oauth_nonce: opts.nonce ?? randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: opts.timestamp ?? String(Math.floor(Date.now() / 1000)),
    oauth_token: creds.accessToken,
    oauth_version: "1.0",
  };
  oauth.oauth_signature = oauth1Signature(method, url, { ...oauth, ...(opts.extra ?? {}) }, creds.apiSecret, creds.accessTokenSecret);
  return `OAuth ${Object.entries(oauth).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${enc(k)}="${enc(v)}"`).join(", ")}`;
}

const POST_URL = "https://api.x.com/2/tweets";

export class RealXClient implements XClient {
  readonly #creds: XCredentials;
  readonly #fetch: FetchLike;

  constructor(creds: XCredentials, fetchImpl?: FetchLike) {
    this.#creds = creds;
    this.#fetch = fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  }

  /** Removes anything that could be one of our secrets from text that came back from the API. */
  #scrub(s: string): string {
    let out = s;
    for (const secret of Object.values(this.#creds)) if (secret) out = out.split(secret).join("[redacted]");
    return out.replace(/\s+/g, " ").slice(0, 200);
  }

  async post(text: string): Promise<XPostResult> {
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.#fetch(POST_URL, {
        method: "POST",
        headers: { Authorization: oauth1Header("POST", POST_URL, this.#creds), "Content-Type": "application/json", "User-Agent": "poomp" },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      // Unknown outcome: the request may or may not have reached X. The scheduler treats this as "needs a human".
      return { ok: false, kind: "network", status: null, message: e instanceof Error ? e.name : "network error", retryAt: null };
    }

    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const detail = this.#scrub(String(b.detail ?? b.title ?? (Array.isArray(b.errors) ? (b.errors[0] as { message?: unknown } | undefined)?.message : "") ?? ""));

    if (res.status === 201 || res.status === 200) {
      const id = (b.data as { id?: unknown } | undefined)?.id;
      if (typeof id === "string" && id) return { ok: true, id };
      // X said yes but we cannot tell which post it made: the outcome is unknown, like a timeout.
      return { ok: false, kind: "unknown", status: res.status, message: "success status without a post id", retryAt: null };
    }
    if (res.status === 429) {
      const reset = Number(res.headers.get("x-rate-limit-reset"));
      // No usable reset header: stay quiet for the length of X's 15-minute window.
      const retryAt = Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : new Date(Date.now() + 15 * 60_000);
      return { ok: false, kind: "rate_limited", status: 429, message: detail || "rate limit exceeded", retryAt };
    }
    if (res.status === 401) return { ok: false, kind: "auth", status: 401, message: detail || "unauthorized", retryAt: null };
    if (res.status === 403) {
      const kind = /duplicate/i.test(detail) ? "duplicate" : "auth";
      return { ok: false, kind, status: 403, message: detail || "forbidden", retryAt: null };
    }
    if (res.status >= 500) return { ok: false, kind: "server", status: res.status, message: detail || "server error", retryAt: null };
    return { ok: false, kind: "rejected", status: res.status, message: detail || "request rejected", retryAt: null };
  }
}
