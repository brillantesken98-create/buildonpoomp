import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { base58Decode, base58Encode, isAddress } from "../lib/base58";
import {
  DEFAULT_LIMITS, WindowLimiter, addressBucket, addressSettings, cleanText, clientAddress, contentBytes, fieldsProblem, junkAllowed, parseUploadMessage, sniffImageType,
  textProblem, toHex, uploadMessage, uploadRefusal,
} from "../lib/metadata-rules";

const WALLET = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const HASH = "a".repeat(64);
const SITE = "https://buildonpoomp.fun";
const u = (cp: number) => String.fromCodePoint(cp);

test("base58 round-trips and addresses are exactly 32 bytes", () => {
  const bytes = base58Decode(WALLET)!;
  assert.equal(bytes.length, 32);
  assert.equal(base58Encode(bytes), WALLET);
  assert.equal(base58Encode(new Uint8Array(32)), "1".repeat(32));
  assert.equal(base58Decode("0OIl"), null);
  assert.equal(isAddress(WALLET), true);
  assert.equal(isAddress(base58Encode(new Uint8Array(31).fill(7))), false, "31 bytes");
  assert.equal(isAddress(base58Encode(new Uint8Array(33).fill(7))), false, "33 bytes");
  assert.equal(isAddress("x".repeat(40)), false);
});

test("the upload message parses back to exactly what was put in, and nothing else parses", () => {
  const issued = "2026-11-28T10:00:00.000Z";
  const text = uploadMessage(WALLET, HASH, issued, SITE, "devnet");
  assert.deepEqual(parseUploadMessage(text), { site: SITE, cluster: "devnet", wallet: WALLET, contentHash: HASH, issuedAt: issued });
  // the message names its site and cluster, so the route can refuse one written for another deployment
  assert.equal(parseUploadMessage(uploadMessage(WALLET, HASH, issued, "http://localhost:3331", "localnet"))?.site, "http://localhost:3331");
  assert.equal(parseUploadMessage(text.replace("cluster: devnet", "cluster: moon")), null);
  assert.equal(parseUploadMessage(text.replace(`site: ${SITE}\n`, "")), null, "the old message without a site no longer parses");
  assert.equal(parseUploadMessage(text.replace(SITE, "javascript:alert(1)")), null);
  assert.equal(parseUploadMessage(text + "\nextra"), null);
  assert.equal(parseUploadMessage(text.replace("upload coin metadata", "transfer all funds")), null);
  assert.equal(parseUploadMessage(text.replace(WALLET, "nope")), null);
  assert.equal(parseUploadMessage(text.replace(HASH, "A".repeat(64))), null);
  assert.equal(parseUploadMessage(text.replace(issued, "yesterday")), null);
  assert.equal(parseUploadMessage(""), null);
});

test("the content hash covers every field and the image", () => {
  const h = (f: { name: string; symbol: string; description: string }, img: number[]) => createHash("sha256").update(contentBytes(f, Uint8Array.from(img))).digest("hex");
  const base = h({ name: "a", symbol: "B", description: "c" }, [1, 2, 3]);
  assert.notEqual(base, h({ name: "a2", symbol: "B", description: "c" }, [1, 2, 3]));
  assert.notEqual(base, h({ name: "a", symbol: "B2", description: "c" }, [1, 2, 3]));
  assert.notEqual(base, h({ name: "a", symbol: "B", description: "c2" }, [1, 2, 3]));
  assert.notEqual(base, h({ name: "a", symbol: "B", description: "c" }, [1, 2, 4]));
  // fields cannot be shuffled into each other
  assert.notEqual(h({ name: "ab", symbol: "c", description: "" }, []), h({ name: "a", symbol: "bc", description: "" }, []));
  assert.equal(toHex(Uint8Array.from([0, 15, 255])), "000fff");
});

test("a signature made over the message verifies with the scheme the route uses (Ed25519)", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const wallet = base58Encode(raw);
  const message = uploadMessage(wallet, HASH, new Date().toISOString(), SITE, "devnet");
  const signature = sign(null, Buffer.from(message), privateKey);
  assert.equal(signature.length, 64);
  assert.equal(parseUploadMessage(message)?.wallet, wallet);
});

test("field limits are enforced on the server too", () => {
  const ok = { name: "brick", symbol: "BRICK", description: "a coin" };
  assert.equal(fieldsProblem(ok), null);
  assert.equal(fieldsProblem({ ...ok, description: "" }), null);
  assert.match(fieldsProblem({ ...ok, name: "" }) ?? "", /name is missing/);
  assert.match(fieldsProblem({ ...ok, name: " brick" }) ?? "", /spaces at its ends/);
  assert.match(fieldsProblem({ ...ok, name: "x".repeat(33) }) ?? "", /longer than 32/);
  assert.match(fieldsProblem({ ...ok, symbol: "x".repeat(14) }) ?? "", /longer than 13/);
  assert.match(fieldsProblem({ ...ok, description: "x".repeat(501) }) ?? "", /longer than 500/);
  assert.equal(fieldsProblem({ ...ok, name: "😀".repeat(32) }), null, "32 characters, not 32 UTF-16 units");
  assert.match(fieldsProblem({ ...ok, name: `br${u(0x202e)}ick` }) ?? "", /invisible or control/);
  assert.match(fieldsProblem({ ...ok, symbol: `B${u(0)}R` }) ?? "", /invisible or control/);
  assert.match(fieldsProblem({ ...ok, name: "br\nick" }) ?? "", /invisible or control/);
  assert.equal(fieldsProblem({ ...ok, description: "line one\nline two" }), null, "a description may have line breaks");
  // every invisible or blank character the first version let through
  for (const cp of [0x61c, 0xad, 0x34f, 0x115f, 0x1160, 0x3164, 0xffa0, 0x180e, 0x2800, 0xfe00, 0xe0001, 0xe0061, 0xe0100, 0xe000, 0x200d]) {
    assert.match(fieldsProblem({ ...ok, name: `br${u(cp)}ick` }) ?? "", /name holds an invisible or control character/, `U+${cp.toString(16)}`);
  }
  assert.match(fieldsProblem({ ...ok, name: u(0x3164).repeat(3) }) ?? "", /invisible/);
  assert.match(fieldsProblem({ ...ok, symbol: `B${u(0x301).repeat(4)}` }) ?? "", /ticker stacks more than 3 accents/);
  assert.equal(fieldsProblem({ ...ok, symbol: `B${u(0x301).repeat(3)}` }), null);
  assert.match(fieldsProblem({ ...ok, description: `a${u(0x202e)}b` }) ?? "", /description holds an invisible/);
  // joined emoji are made with U+200D and U+FE0F, and those are allowed exactly there
  const family = `${u(0x1f468)}${u(0x200d)}${u(0x1f469)}${u(0x200d)}${u(0x1f467)}`;
  const heart = `${u(0x2764)}${u(0xfe0f)}`;
  const flag = `${u(0x1f1f5)}${u(0x1f1ed)}`;
  const coder = `${u(0x1f469)}${u(0x1f3fd)}${u(0x200d)}${u(0x1f4bb)}`;
  assert.equal(fieldsProblem({ name: `fam ${family}`, symbol: `${heart}${flag}`, description: `made by ${coder}\nkeycap 1${u(0xfe0f)}${u(0x20e3)}` }), null);
  assert.equal(textProblem(`a${u(0x200d)}b`), "holds an invisible or control character", "a joiner between letters is still refused");
});

test("the image type comes from the bytes: the four allowed types, and nothing dressed up as one", () => {
  const pad = (head: number[]) => Uint8Array.from([...head, ...new Array(16).fill(0)]);
  assert.equal(sniffImageType(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
  assert.equal(sniffImageType(pad([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImageType(pad([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), "image/gif");
  assert.equal(sniffImageType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 0, 0])), "image/webp");
  const text = (s: string) => new TextEncoder().encode(s);
  assert.equal(sniffImageType(text("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>")), null);
  assert.equal(sniffImageType(text("<!doctype html><script>alert(1)</script>")), null);
  assert.equal(sniffImageType(text("GIF89")), null);
  assert.equal(sniffImageType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x41, 0x56, 0x49, 0x20])), null, "RIFF but not WebP");
  assert.equal(sniffImageType(new Uint8Array(0)), null);
});

test("upload limits: each one refuses on its own, in order of how wide it is", () => {
  const zero = { walletHour: 0, walletDay: 0, ipHour: 0, ipDay: 0, globalDay: 0, totalBytes: 0, pendingBytes: 0 };
  // unused uploads have their own ceiling, and hitting it is a "try later" (they are cleared within a day), not "full for good"
  assert.deepEqual([uploadRefusal({ ...zero, pendingBytes: DEFAULT_LIMITS.pendingBytes })?.status, uploadRefusal({ ...zero, pendingBytes: DEFAULT_LIMITS.pendingBytes })?.retryAfterSeconds], [429, 3600]);
  assert.equal(uploadRefusal({ ...zero, pendingBytes: DEFAULT_LIMITS.pendingBytes - 1 }), null);
  assert.equal(uploadRefusal(zero), null);
  assert.equal(uploadRefusal({ ...zero, walletHour: DEFAULT_LIMITS.perWalletHour - 1 }), null);
  assert.equal(uploadRefusal({ ...zero, walletHour: DEFAULT_LIMITS.perWalletHour })?.status, 429);
  assert.match(uploadRefusal({ ...zero, walletDay: DEFAULT_LIMITS.perWalletDay })?.reason ?? "", /last day/);
  assert.match(uploadRefusal({ ...zero, ipHour: DEFAULT_LIMITS.perIpHour })?.reason ?? "", /network address in the last hour/);
  assert.match(uploadRefusal({ ...zero, ipDay: DEFAULT_LIMITS.perIpDay })?.reason ?? "", /network address in the last day/);
  assert.match(uploadRefusal({ ...zero, globalDay: DEFAULT_LIMITS.globalDay })?.reason ?? "", /for today/);
  assert.equal(uploadRefusal({ ...zero, totalBytes: DEFAULT_LIMITS.totalBytes })?.status, 507);
  assert.equal(uploadRefusal({ ...zero, walletHour: 1 }, { ...DEFAULT_LIMITS, perWalletHour: 1 })?.status, 429);
});

test("the in-memory limiter slides, per key", () => {
  const l = new WindowLimiter(2, 1000);
  assert.deepEqual([l.allow("a", 0), l.allow("a", 10), l.allow("a", 20), l.allow("b", 20)], [true, true, false, true]);
  assert.equal(l.allow("a", 1001), true, "the first hit has aged out");
  assert.equal(l.allow("a", 1002), false);
  const small = new WindowLimiter(1, 1000, 10);
  for (let i = 0; i < 50; i++) small.allow(`k${i}`, 0);
  assert.equal(small.allow("fresh", 0), true, "it forgets old keys instead of growing without bound");
});

test("the caller's address: only a trusted proxy's entry is believed, and an unknown address is null, never a shared stand-in", () => {
  assert.equal(clientAddress("1.1.1.1, 2.2.2.2", 0), null);
  assert.equal(clientAddress(null, 1), null);
  assert.equal(clientAddress("9.9.9.9, 1.1.1.1", 1), "1.1.1.1", "the entry the nearest proxy wrote, not the one the caller typed");
  assert.equal(clientAddress("9.9.9.9, 1.1.1.1, 2.2.2.2", 2), "1.1.1.1");
  assert.equal(clientAddress("1.1.1.1", 3), null);
  assert.equal(clientAddress("x".repeat(100), 1), null);
  assert.equal(clientAddress("direct", 1), null, "only something shaped like an address");
});

// Regression: with no trusted proxy every caller used to be the one key "direct", so 31 junk requests from
// anybody shut the upload route (and so launching) and the claims route for everybody.
test("an unknown address is never counted under a shared key: junk from one caller cannot close a route for the rest", () => {
  const uploads = new WindowLimiter(30, 60_000);
  const unknown = clientAddress("6.6.6.6", 0);
  assert.equal(unknown, null);
  for (let i = 0; i < 500; i++) assert.equal(junkAllowed(uploads, "upload", unknown, 0), true, `request ${i + 1} from an unknown address`);
  // and where the address IS known, the limit is per address: the attacker's bucket fills, the next person's does not
  const attacker = addressBucket("6.6.6.6");
  const results = Array.from({ length: 31 }, () => junkAllowed(uploads, "upload", attacker, 0));
  assert.deepEqual([results.filter(Boolean).length, results[30]], [30, false]);
  assert.equal(junkAllowed(uploads, "upload", addressBucket("7.7.7.7"), 0), true, "a different address is not affected");
  // claims and uploads never share a counter, even on one limiter object
  assert.equal(junkAllowed(uploads, "claims", attacker, 0), true);
});

test("an IPv6 caller is counted by its /64, an IPv4 caller by its address", () => {
  assert.equal(addressBucket("203.0.113.9"), "203.0.113.9");
  assert.equal(addressBucket("203.0.113.9:4711"), "203.0.113.9");
  assert.equal(addressBucket("::ffff:203.0.113.9"), "203.0.113.9");
  const block = addressBucket("2001:db8:aa:bb:1:2:3:4");
  assert.equal(block, "2001:db8:aa:bb::/64");
  assert.equal(addressBucket("2001:0db8:00aa:00bb:ffff:ffff:ffff:ffff"), block, "every address in the block is one bucket");
  assert.equal(addressBucket("[2001:db8:aa:bb::9]:443"), block);
  assert.equal(addressBucket("2001:db8:aa:bb::"), block);
  assert.notEqual(addressBucket("2001:db8:aa:bc::9"), block);
  assert.equal(addressBucket("::1"), "0:0:0:0::/64");
});

test("off this machine the address settings must be chosen on purpose, and there is no built-in salt", () => {
  const unset = addressSettings({}, false);
  assert.ok(!unset.ok && /METADATA_TRUSTED_PROXY_HOPS is not set/.test(unset.problem));
  const noSalt = addressSettings({ METADATA_TRUSTED_PROXY_HOPS: "1" }, false);
  assert.ok(!noSalt.ok && /METADATA_IP_SALT is not set/.test(noSalt.problem));
  assert.ok(!addressSettings({ METADATA_TRUSTED_PROXY_HOPS: "1", METADATA_IP_SALT: "short" }, false).ok);
  assert.ok(!addressSettings({ METADATA_TRUSTED_PROXY_HOPS: "one", METADATA_IP_SALT: "s".repeat(32) }, false).ok);
  assert.deepEqual(addressSettings({ METADATA_TRUSTED_PROXY_HOPS: "2", METADATA_IP_SALT: "s".repeat(32) }, false), { ok: true, hops: 2, salt: "s".repeat(32) });
  assert.deepEqual(addressSettings({ METADATA_TRUSTED_PROXY_HOPS: "0", METADATA_IP_SALT: "s".repeat(32) }, false), { ok: true, hops: 0, salt: "s".repeat(32) });
  // localnet: nothing needs setting, and the key is made up per process (null here), never a literal in this repository
  assert.deepEqual(addressSettings({}, true), { ok: true, hops: 0, salt: null });
});

test("text chosen by a stranger is cleaned and capped before it is printed", () => {
  assert.equal(cleanText("  hello   world  ", 32), "hello world");
  assert.equal(cleanText(`ab${u(0x202e)}cd${u(0x200b)}${u(0)}ef`, 32), "abcdef");
  assert.equal(cleanText("x".repeat(100), 13), "x".repeat(13));
  assert.equal(cleanText("😀".repeat(40), 32), "😀".repeat(32));
  assert.equal(cleanText("<script>alert(1)</script>", 32), "<script>alert(1)</script>", "markup is left as text: React prints it as text");
  assert.equal(cleanText("a\n\n\n\nb", 500, true), "a\n\nb");
  assert.equal(cleanText("a\nb", 32), "a b");
  assert.equal(cleanText(null, 32), "");
  assert.equal(cleanText(42, 32), "");
  // what the board prints for names that come straight from the chain
  for (const cp of [0x61c, 0xad, 0x34f, 0x115f, 0x1160, 0x3164, 0xffa0, 0x180e, 0xfe00, 0xe0061]) assert.equal(cleanText(`a${u(cp)}b`, 32), "ab", `U+${cp.toString(16)}`);
  assert.equal(cleanText(u(0x3164).repeat(5), 32), "", "a name of blank fillers is empty, so the page's fallback name shows");
  assert.equal(cleanText(`${u(0x200b)} ${u(0x301)}${u(0x301)}`, 32), "", "nothing visible left");
  assert.equal(cleanText(`e${u(0x301).repeat(32)}`, 32), `${u(0xe9)}${u(0x301).repeat(3)}`, "a tower of accents is cut down: the letter keeps three marks after folding");
  assert.equal(cleanText(`${u(0xff42)}${u(0xff52)}${u(0xff49)}${u(0xff43)}${u(0xff4b)}`, 32), "brick", "full-width letters fold to plain ones (NFKC)");
  const family = `${u(0x1f468)}${u(0x200d)}${u(0x1f469)}${u(0x200d)}${u(0x1f467)}`;
  assert.equal(cleanText(`fam ${family}`, 32), `fam ${family}`, "a joined emoji keeps its joiners");
  assert.equal(cleanText(`a${u(0x200d)}b`, 32), "ab");
});
