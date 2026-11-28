import assert from "node:assert/strict";
import test from "node:test";
import type { FetchLike } from "../src/sources/github.ts";
import { FakeXClient, RealXClient, oauth1Header, oauth1Signature } from "../src/x.ts";

const CREDS = { apiKey: "CONSUMERKEY123", apiSecret: "CONSUMERSECRET456", accessToken: "ACCESSTOKEN789", accessTokenSecret: "TOKENSECRET000" };

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}): { fetch: FetchLike; calls: { url: string; init: Parameters<FetchLike>[1] }[] } {
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return { ok: status < 400, status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) };
    },
  };
}

test("OAuth 1.0a signature matches the worked example in RFC 5849 section 1.2", () => {
  // https://www.rfc-editor.org/rfc/rfc5849#section-1.2 (photos.example.net)
  const sig = oauth1Signature(
    "GET",
    "http://photos.example.net/photos",
    { file: "vacation.jpg", size: "original", oauth_consumer_key: "dpf43f3p2l4k3l03", oauth_token: "nnch734d00sl2jdk", oauth_signature_method: "HMAC-SHA1", oauth_timestamp: "137131202", oauth_nonce: "chapoH" },
    "kd94hf93k423kf44",
    "pfkkdhi9sl3r4s00",
  );
  assert.equal(sig, "MdpQcU8iPSUjWoN/UDMsK2sui9I=");
});

test("the Authorization header carries the seven oauth parameters and no secret", () => {
  const h = oauth1Header("POST", "https://api.x.com/2/tweets", CREDS, { nonce: "abc", timestamp: "1700000000" });
  for (const p of ["oauth_consumer_key", "oauth_nonce", "oauth_signature", "oauth_signature_method", "oauth_timestamp", "oauth_token", "oauth_version"]) assert.match(h, new RegExp(`${p}="`));
  assert.match(h, /oauth_signature_method="HMAC-SHA1"/);
  assert.doesNotMatch(h, /CONSUMERSECRET456|TOKENSECRET000/);
  assert.equal(h, oauth1Header("POST", "https://api.x.com/2/tweets", CREDS, { nonce: "abc", timestamp: "1700000000" }), "deterministic for a fixed nonce and time");
});

test("posts JSON {text} to POST /2/tweets and returns the id on 201", async () => {
  const f = fakeFetch(201, { data: { id: "1990000000000000001", text: "hello" } });
  const r = await new RealXClient(CREDS, f.fetch).post("hello");
  assert.deepEqual(r, { ok: true, id: "1990000000000000001" });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]!.url, "https://api.x.com/2/tweets");
  assert.equal(f.calls[0]!.init!.method, "POST");
  assert.deepEqual(JSON.parse(f.calls[0]!.init!.body!), { text: "hello" });
  assert.match(f.calls[0]!.init!.headers!.Authorization!, /^OAuth /);
});

test("429 becomes rate_limited with X's reset time, after exactly one request", async () => {
  const f = fakeFetch(429, { title: "Too Many Requests" }, { "x-rate-limit-reset": "1795000000" });
  const r = await new RealXClient(CREDS, f.fetch).post("hello");
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.kind === "rate_limited");
  assert.equal(!r.ok && r.retryAt?.getTime(), 1795000000 * 1000);
  assert.equal(f.calls.length, 1, "no retry inside the client");
});

test("other failures map to a kind and are never retried", async () => {
  const cases: [number, unknown, string][] = [
    [401, { title: "Unauthorized" }, "auth"],
    [403, { detail: "You are not allowed to create a Tweet with duplicate content." }, "duplicate"],
    [403, { detail: "Forbidden" }, "auth"],
    [400, { detail: "bad" }, "rejected"],
    [503, {}, "server"],
    [201, { data: {} }, "unknown"],
  ];
  for (const [status, body, kind] of cases) {
    const f = fakeFetch(status, body);
    const r = await new RealXClient(CREDS, f.fetch).post("hello");
    assert.ok(!r.ok && r.kind === kind, `${status} -> ${kind}`);
    assert.equal(f.calls.length, 1);
  }
});

test("a thrown fetch is a network failure with an unknown outcome", async () => {
  const r = await new RealXClient(CREDS, async () => {
    throw new TypeError(`fetch failed for token ${CREDS.accessToken}`);
  }).post("hello");
  assert.ok(!r.ok && r.kind === "network");
  assert.doesNotMatch(JSON.stringify(r), /ACCESSTOKEN789/);
});

test("secrets never appear in results, even if the API echoes them back", async () => {
  const f = fakeFetch(401, { detail: `bad token ${CREDS.accessToken} for key ${CREDS.apiKey} secret ${CREDS.apiSecret} ${CREDS.accessTokenSecret}` });
  const client = new RealXClient(CREDS, f.fetch);
  const r = await client.post("hello");
  const everything = JSON.stringify(r) + JSON.stringify(client) + String(client);
  for (const secret of Object.values(CREDS)) assert.doesNotMatch(everything, new RegExp(secret));
});

test("FakeXClient records and can be told to fail", async () => {
  const x = new FakeXClient();
  assert.deepEqual(await x.post("a"), { ok: true, id: "fake-1" });
  x.failWith = { ok: false, kind: "server", status: 500, message: "no", retryAt: null };
  assert.equal((await x.post("b")).ok, false);
  assert.deepEqual(x.sent, ["a"]);
});
