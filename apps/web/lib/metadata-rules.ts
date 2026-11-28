// The rules of a metadata upload that need no server and no chain library: the text a wallet signs,
// the content hash inside it, the field limits and the rate-limit decision. Shared by the browser,
// the upload route and the tests.
import { isAddress } from "./base58";

export const META = {
  name: 32,
  symbol: 13,
  description: 500,
  imageBytes: 4 * 1024 * 1024,
  /** A signed upload message is accepted this long before or after the server's clock. */
  messageWindowMs: 5 * 60 * 1000,
  /** pump.fun's limit on a metadata URI. */
  uriChars: 200,
  idChars: 32,
} as const;

export const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
export const EXT_TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

const MESSAGE_HEAD = "build on poomp: upload coin metadata";
const MESSAGE_TAIL = "this signature uploads a picture and a description. it moves no money and signs no transaction.";

/**
 * The exact text the launching wallet signs before an upload. It names the site and the cluster, so a signature
 * made for one deployment (a devnet site) is refused by every other one (the mainnet site).
 */
export function uploadMessage(wallet: string, contentHash: string, issuedAt: string, site: string, cluster: string): string {
  return `${MESSAGE_HEAD}\nsite: ${site}\ncluster: ${cluster}\nwallet: ${wallet}\ncontent: ${contentHash}\ntime: ${issuedAt}\n${MESSAGE_TAIL}`;
}

export type ParsedUploadMessage = { site: string; cluster: string; wallet: string; contentHash: string; issuedAt: string };
export function parseUploadMessage(text: string): ParsedUploadMessage | null {
  const lines = text.split("\n");
  if (lines.length !== 7 || lines[0] !== MESSAGE_HEAD || lines[6] !== MESSAGE_TAIL) return null;
  const site = /^site: (https?:\/\/[A-Za-z0-9.:[\]-]{1,120})$/.exec(lines[1])?.[1];
  const cluster = /^cluster: (localnet|devnet|mainnet-beta)$/.exec(lines[2])?.[1];
  const wallet = /^wallet: ([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(lines[3])?.[1];
  const contentHash = /^content: ([0-9a-f]{64})$/.exec(lines[4])?.[1];
  const issuedAt = /^time: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)$/.exec(lines[5])?.[1];
  if (!site || !cluster || !wallet || !contentHash || !issuedAt || !isAddress(wallet) || !Number.isFinite(Date.parse(issuedAt))) return null;
  return { site, cluster, wallet, contentHash, issuedAt };
}

/** The bytes whose SHA-256 goes into the signed message: the three fields as JSON, a zero byte, then the image. */
export function contentBytes(fields: { name: string; symbol: string; description: string }, image: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(JSON.stringify([fields.name, fields.symbol, fields.description]));
  const out = new Uint8Array(head.length + 1 + image.length);
  out.set(head, 0);
  out.set(image, head.length + 1);
  return out;
}

export const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const chars = (text: string) => Array.from(text).length;

// What may not appear in a name, a ticker or a description. Written with escapes only, so this file holds no
// invisible characters itself.
//   Cc Cf Co Cs Cn  controls, format and direction marks (zero-width characters, U+061C, U+00AD, U+180E, the tag
//                   block), private use, lone surrogates and code points nothing is assigned to
//   Zl Zp           line and paragraph separators
//   the rest        letters that draw as nothing (U+034F, the Hangul fillers, the Braille blank) and variation selectors
// One exception: inside an emoji sequence the joiner U+200D and the selector U+FE0F are what make the family, flag
// and profession emoji, so a whole emoji sequence is read first and kept.
const EMOJI = String.raw`\p{Extended_Pictographic}(?:\u{fe0f}|[\u{1f3fb}-\u{1f3ff}])?(?:\u{200d}\p{Extended_Pictographic}(?:\u{fe0f}|[\u{1f3fb}-\u{1f3ff}])?)*|[0-9#*]\u{fe0f}?\u{20e3}`;
const UNSAFE_SET = String.raw`\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Zl}\p{Zp}\u{34f}\u{115f}\u{1160}\u{3164}\u{ffa0}\u{2800}\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}`;
const EMOJI_ALL = new RegExp(EMOJI, "gu");
const UNSAFE_LINE = new RegExp(`[${UNSAFE_SET}]`, "u");
const UNSAFE_TEXT = new RegExp(`(?![\\n\\r\\t])[${UNSAFE_SET}]`, "u"); // a description may hold line breaks and tabs
const STRIP_LINE = new RegExp(`(${EMOJI})|[${UNSAFE_SET}]`, "gu");
const STRIP_TEXT = new RegExp(`(${EMOJI})|(?![\\n\\r\\t])[${UNSAFE_SET}]`, "gu");
/** Most accents (combining marks) one letter may carry. More than this is a tower that draws over the rows around it. */
export const MAX_STACKED_MARKS = 3;
const STACKED = new RegExp(`\\p{M}{${MAX_STACKED_MARKS + 1},}`, "u");
const STACKED_ALL = new RegExp(`(\\p{M}{${MAX_STACKED_MARKS}})\\p{M}+`, "gu");
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/**
 * What is wrong with the characters of one text, or null. The form runs this on every field before it prices a
 * launch and the upload route runs it again, so the two can never disagree about what is allowed.
 */
export function textProblem(text: string, multiline = false): string | null {
  const plain = text.replace(EMOJI_ALL, "x");
  if ((multiline ? UNSAFE_TEXT : UNSAFE_LINE).test(plain)) return "holds an invisible or control character";
  if (STACKED.test(plain)) return `stacks more than ${MAX_STACKED_MARKS} accents on one letter`;
  if (text && !VISIBLE.test(text)) return "has nothing visible in it";
  return null;
}

/** Server-side check of the text fields. Returns the first problem, or null. */
export function fieldsProblem(f: { name: string; symbol: string; description: string }): string | null {
  if (!f.name || f.name !== f.name.trim()) return "name is missing or has spaces at its ends";
  if (chars(f.name) > META.name) return `name is longer than ${META.name} characters`;
  if (!f.symbol || f.symbol !== f.symbol.trim()) return "ticker is missing or has spaces at its ends";
  if (chars(f.symbol) > META.symbol) return `ticker is longer than ${META.symbol} characters`;
  if (f.description !== f.description.trim()) return "description has spaces at its ends";
  if (chars(f.description) > META.description) return `description is longer than ${META.description} characters`;
  const name = textProblem(f.name), symbol = textProblem(f.symbol), description = textProblem(f.description, true);
  if (name) return `name ${name}`;
  if (symbol) return `ticker ${symbol}`;
  if (description) return `description ${description}`;
  return null;
}

/** The image type the bytes themselves claim, whatever the client said. Null for anything else, SVG and HTML included. */
export function sniffImageType(b: Uint8Array): "image/png" | "image/jpeg" | "image/gif" | "image/webp" | null {
  const at = (i: number, ...sig: number[]) => sig.every((v, k) => b[i + k] === v);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 6 && at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "image/gif";
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

export type UploadLimits = {
  perWalletHour: number; perWalletDay: number; perIpHour: number; perIpDay: number; globalDay: number;
  /** Ceiling on the pictures that coins on the board use. These are kept for good. */
  totalBytes: number;
  /** Ceiling on uploads no coin uses yet. These are deleted after a day, so a full waiting room empties itself. */
  pendingBytes: number;
};
export const DEFAULT_LIMITS: UploadLimits = { perWalletHour: 6, perWalletDay: 20, perIpHour: 12, perIpDay: 40, globalDay: 2000, totalBytes: 2 * 1024 * 1024 * 1024, pendingBytes: 512 * 1024 * 1024 };
export type UploadCounts = { walletHour: number; walletDay: number; ipHour: number; ipDay: number; globalDay: number; totalBytes: number; pendingBytes: number };

/** Whether one more upload is allowed, given what has already been counted. Returns why not, or null. */
export function uploadRefusal(counts: UploadCounts, limits: UploadLimits = DEFAULT_LIMITS): { status: 429 | 507; reason: string; retryAfterSeconds: number } | null {
  if (counts.totalBytes >= limits.totalBytes) return { status: 507, reason: "The metadata store is full. Nothing was saved.", retryAfterSeconds: 86_400 };
  if (counts.pendingBytes >= limits.pendingBytes) return { status: 429, reason: "Too many pictures are waiting for their coin right now. Nothing was saved. Unused ones are cleared within a day; try again in an hour.", retryAfterSeconds: 3_600 };
  if (counts.globalDay >= limits.globalDay) return { status: 429, reason: "The site has taken its limit of uploads for today. Try again tomorrow.", retryAfterSeconds: 3_600 };
  if (counts.walletHour >= limits.perWalletHour) return { status: 429, reason: `This wallet has uploaded ${counts.walletHour} times in the last hour, which is the limit. Try again in an hour.`, retryAfterSeconds: 3_600 };
  if (counts.walletDay >= limits.perWalletDay) return { status: 429, reason: `This wallet has uploaded ${counts.walletDay} times in the last day, which is the limit. Try again tomorrow.`, retryAfterSeconds: 86_400 };
  if (counts.ipHour >= limits.perIpHour) return { status: 429, reason: "Too many uploads from this network address in the last hour. Try again in an hour.", retryAfterSeconds: 3_600 };
  if (counts.ipDay >= limits.perIpDay) return { status: 429, reason: "Too many uploads from this network address in the last day. Try again tomorrow.", retryAfterSeconds: 86_400 };
  return null;
}

/** A sliding-window counter held in memory: the first, cheap line in front of the upload route. */
export class WindowLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number, private readonly maxKeys = 10_000) {}
  /** Records a hit and says whether it is allowed. */
  allow(key: string, now: number = Date.now()): boolean {
    const since = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      // forget the oldest keys rather than grow without bound
      for (const k of Array.from(this.hits.keys()).slice(0, Math.ceil(this.maxKeys / 10))) this.hits.delete(k);
    }
    this.hits.set(key, list);
    return true;
  }
}

/**
 * The caller's address from X-Forwarded-For when the site runs behind `trustedHops` proxies that each append to it:
 * the entry that the outermost trusted proxy wrote. With no trusted proxy, or a header shorter than that, the
 * address is NOT KNOWN and this returns null. It never returns a stand-in that every caller would share: a shared
 * key turns a per-address limit into a switch one caller can use to lock everybody out.
 */
export function clientAddress(forwardedFor: string | null, trustedHops: number): string | null {
  if (!forwardedFor || trustedHops < 1) return null;
  const parts = forwardedFor.split(",").map((p) => p.trim()).filter(Boolean);
  const picked = parts[parts.length - trustedHops];
  return picked && picked.length <= 64 && /^[0-9A-Fa-f.:[\]%]+$/.test(picked) ? picked : null;
}

/**
 * The key a per-address limit counts under. An IPv4 address is its own bucket. An IPv6 caller owns a whole /64,
 * so every address in that block is one bucket (the first four groups).
 */
export function addressBucket(address: string): string {
  let a = address.trim().toLowerCase();
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(a);
  if (bracket) a = bracket[1];
  a = a.replace(/%.*$/, ""); // zone id
  if (!a.includes(":")) return a;
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(a)) return a.replace(/:\d+$/, ""); // IPv4 with a port
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return mapped[1];
  const [head, tail = ""] = a.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = a.includes("::") ? [...front, ...new Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back] : front;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * Whether the junk-request limiter lets this request through. It counts per address bucket only. A caller whose
 * address is not known is never counted under a shared key, so nobody can use the limiter to shut the route.
 */
export function junkAllowed(limiter: WindowLimiter, prefix: string, bucket: string | null, now: number = Date.now()): boolean {
  return bucket === null ? true : limiter.allow(`${prefix}:${bucket}`, now);
}

export type AddressSettings = { ok: true; hops: number; salt: string | null } | { ok: false; problem: string };
/**
 * How this deployment learns a caller's address and keys its hash. Off this machine both values must be set on
 * purpose: an unset METADATA_TRUSTED_PROXY_HOPS would make every caller anonymous without anyone having decided
 * that, and an unset METADATA_IP_SALT would hash addresses with a key anyone can read in this repository.
 * On localnet both may be left out (hops 0, and a key made up for the life of the process: salt null).
 */
export function addressSettings(env: { METADATA_TRUSTED_PROXY_HOPS?: string; METADATA_IP_SALT?: string }, localnet: boolean): AddressSettings {
  const rawHops = env.METADATA_TRUSTED_PROXY_HOPS?.trim() ?? "";
  const salt = env.METADATA_IP_SALT?.trim() ?? "";
  if (rawHops && !/^\d{1,2}$/.test(rawHops)) return { ok: false, problem: "METADATA_TRUSTED_PROXY_HOPS must be a whole number: how many proxies in front of the site append to X-Forwarded-For (0 for none)" };
  if (!rawHops && !localnet) return { ok: false, problem: "METADATA_TRUSTED_PROXY_HOPS is not set. Set it to the number of proxies in front of the site that append to X-Forwarded-For (0 for none; per-address limits are then off)" };
  if (!salt && !localnet) return { ok: false, problem: "METADATA_IP_SALT is not set. Set it to a long random secret; stored address hashes are keyed with it" };
  if (salt && salt.length < 16) return { ok: false, problem: "METADATA_IP_SALT is shorter than 16 characters" };
  return { ok: true, hops: rawHops ? Number(rawHops) : 0, salt: salt || null };
}

/**
 * Text chosen by a stranger, made safe to print: folded to its compatibility form (NFKC), invisible and control
 * characters removed, towers of accents cut down, whitespace collapsed, length capped. Returns "" when nothing
 * visible is left, so the caller's fallback ("unnamed coin") shows instead of a blank link.
 */
export function cleanText(value: unknown, cap: number, keepNewlines = false): string {
  if (typeof value !== "string") return "";
  const folded = value.normalize("NFKC");
  const lined = keepNewlines ? folded.replace(/\r\n?/g, "\n") : folded.replace(/[\n\r\t]/g, " ");
  const stripped = lined.replace(keepNewlines ? STRIP_TEXT : STRIP_LINE, (_m, emoji: string | undefined) => emoji ?? "").replace(STACKED_ALL, "$1");
  const spaced = keepNewlines ? stripped.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n") : stripped.replace(/\s+/g, " ");
  // a cut that lands inside an emoji sequence must not leave its joiner dangling
  const out = Array.from(spaced.trim()).slice(0, cap).join("").replace(/\u{200d}+$/u, "").trimEnd();
  return VISIBLE.test(out) ? out : "";
}
