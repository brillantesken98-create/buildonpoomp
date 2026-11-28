// The server side of platform-hosted coin metadata: checking a signed upload, counting it against the
// limits in one atomic step, storing it, clearing out what no coin ever used, and the headers every
// stored file is served with.
import "server-only";
import { createHash, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import { base58Decode } from "@/lib/base58";
import { CONFIG } from "@/lib/config";
import {
  DEFAULT_LIMITS, IMAGE_EXT, META, type UploadCounts, type UploadLimits, WindowLimiter,
  addressBucket, addressSettings, clientAddress, uploadRefusal,
} from "@/lib/metadata-rules";
import { query, transaction, type Tx } from "./db";

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/** True when `signature` is the wallet's Ed25519 signature over exactly `message`. */
export function verifyWalletSignature(wallet: string, message: Uint8Array, signature: Uint8Array): boolean {
  const key = base58Decode(wallet);
  if (!key || key.length !== 32 || signature.length !== 64) return false;
  try {
    return verify(null, message, createPublicKey({ key: Buffer.concat([SPKI_ED25519, key]), format: "der", type: "spki" }), signature);
  } catch {
    return false;
  }
}

export const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  return raw && /^\d+$/.test(raw) ? Number(raw) : fallback;
}
export const uploadLimits = (): UploadLimits => ({
  perWalletHour: intEnv("METADATA_UPLOADS_PER_WALLET_HOUR", DEFAULT_LIMITS.perWalletHour),
  perWalletDay: intEnv("METADATA_UPLOADS_PER_WALLET_DAY", DEFAULT_LIMITS.perWalletDay),
  perIpHour: intEnv("METADATA_UPLOADS_PER_IP_HOUR", DEFAULT_LIMITS.perIpHour),
  perIpDay: intEnv("METADATA_UPLOADS_PER_IP_DAY", DEFAULT_LIMITS.perIpDay),
  globalDay: intEnv("METADATA_UPLOADS_PER_DAY", DEFAULT_LIMITS.globalDay),
  totalBytes: intEnv("METADATA_TOTAL_BYTES", DEFAULT_LIMITS.totalBytes),
  pendingBytes: intEnv("METADATA_PENDING_BYTES", DEFAULT_LIMITS.pendingBytes),
});

/** The first line in front of the upload route: 30 requests a minute per network address, valid or not, before anything is parsed. */
export const requestLimiter = new WindowLimiter(30, 60_000);
/** /api/claims is a public read that every open coin page makes, so it has its own counter and a much higher ceiling. */
export const claimsLimiter = new WindowLimiter(600, 60_000);

declare global {
  // a key for address hashes on localnet, made once per server process and never stored
  var __bopAddressKey: string | undefined;
  var __bopAddressProblemLogged: boolean | undefined;
  var __bopMetadataCleanedAt: number | undefined;
}

const DAY_MS = 86_400_000;

export type Caller = {
  /** The address bucket (an IPv4 address or an IPv6 /64), or null when this deployment cannot know it. */
  bucket: string | null;
  /** Keyed hashes of the bucket for today and yesterday (the key changes every UTC day). Empty when the bucket is unknown. */
  hashes: string[];
};

/**
 * Who is calling, as far as this deployment can know. Returns a problem instead when the deployment was never told
 * how to find out (see addressSettings in lib/metadata-rules.ts); the upload route then refuses to run.
 */
export function callerAddress(headers: Headers, now: number = Date.now()): { ok: true; caller: Caller } | { ok: false; problem: string } {
  const settings = addressSettings({ METADATA_TRUSTED_PROXY_HOPS: process.env.METADATA_TRUSTED_PROXY_HOPS, METADATA_IP_SALT: process.env.METADATA_IP_SALT }, CONFIG.cluster === "localnet" || CONFIG.cluster === null);
  if (!settings.ok) {
    if (!globalThis.__bopAddressProblemLogged) {
      globalThis.__bopAddressProblemLogged = true;
      console.error(`metadata uploads are refused: ${settings.problem}`);
    }
    return settings;
  }
  const address = clientAddress(headers.get("x-forwarded-for"), settings.hops);
  if (!address) return { ok: true, caller: { bucket: null, hashes: [] } };
  const bucket = addressBucket(address);
  const key = settings.salt ?? (globalThis.__bopAddressKey ??= randomBytes(32).toString("hex"));
  // HMAC with the day inside it: the stored value is useless for matching across days, and it cannot be
  // reversed by hashing every address without the key.
  const day = Math.floor(now / DAY_MS);
  const hash = (d: number) => createHmac("sha256", key).update(`${d}:${bucket}`).digest("hex").slice(0, 32);
  return { ok: true, caller: { bucket, hashes: [hash(day), hash(day - 1)] } };
}

/** The smallest balance a wallet must hold on the configured cluster to upload: about what a launch costs. 0 switches the check off. */
export const minWalletLamports = () => intEnv("METADATA_MIN_WALLET_LAMPORTS", 12_000_000);

/** The wallet's balance on the configured cluster, straight from the RPC. Throws when the RPC does not answer. */
export async function walletLamports(wallet: string): Promise<number> {
  if (!CONFIG.rpcUrl) throw new Error("no RPC is configured");
  const response = await fetch(CONFIG.rpcUrl, {
    method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(4_000),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [wallet, { commitment: "confirmed" }] }),
  });
  const body = (await response.json()) as { result?: { value?: unknown } };
  const value = body.result?.value;
  if (!response.ok || typeof value !== "number") throw new Error(`the RPC answered ${response.status} to getBalance`);
  return value;
}

// One lock for every step that reads the counters and then writes: taken inside a transaction, released at its end.
const LOCK = "SELECT pg_advisory_xact_lock(742600117)";
const usedBy = (site: string) => `EXISTS (SELECT 1 FROM coins c WHERE c.uri = ${site} || '/m/' || m.id || '.json')`;

async function uploadCounts(q: Tx, wallet: string, ipHashes: string[]): Promise<UploadCounts> {
  const [row] = await q<{ wallet_hour: string; wallet_day: string; ip_hour: string; ip_day: string; global_day: string; total_bytes: string; pending_bytes: string }>(
    `SELECT
       (SELECT count(*) FROM metadata_upload_attempts WHERE wallet = $1 AND created_at > now() - interval '1 hour') AS wallet_hour,
       (SELECT count(*) FROM metadata_upload_attempts WHERE wallet = $1 AND created_at > now() - interval '1 day') AS wallet_day,
       (SELECT count(*) FROM metadata_upload_attempts WHERE ip_hash = ANY($2::text[]) AND created_at > now() - interval '1 hour') AS ip_hour,
       (SELECT count(*) FROM metadata_upload_attempts WHERE ip_hash = ANY($2::text[]) AND created_at > now() - interval '1 day') AS ip_day,
       (SELECT count(*) FROM metadata_upload_attempts WHERE created_at > now() - interval '1 day') AS global_day,
       (SELECT COALESCE(sum(m.image_bytes), 0) FROM coin_metadata m WHERE ${usedBy("$3")}) AS total_bytes,
       (SELECT COALESCE(sum(m.image_bytes), 0) FROM coin_metadata m WHERE NOT ${usedBy("$3")}) AS pending_bytes`,
    [wallet, ipHashes, CONFIG.siteUrl],
  );
  return { walletHour: Number(row.wallet_hour), walletDay: Number(row.wallet_day), ipHour: Number(row.ip_hour), ipDay: Number(row.ip_day), globalDay: Number(row.global_day), totalBytes: Number(row.total_bytes), pendingBytes: Number(row.pending_bytes) };
}

export type Reservation =
  | { kind: "reserved"; attemptId: string }
  /** This exact signed message was already used. `metadataId` is what it stored, or null if it stored nothing. */
  | { kind: "repeat"; metadataId: string | null }
  | { kind: "refused"; refusal: NonNullable<ReturnType<typeof uploadRefusal>> };

/**
 * Counts one upload against every limit and records it, as ONE step: the count and the insert happen inside a
 * transaction that holds a lock, so twenty requests at the same moment are counted one after another and the
 * seventh is refused. A signed message that was already used is recognised here and never counted twice.
 */
export function reserveUpload(wallet: string, caller: Caller, messageHash: string, limits: UploadLimits = uploadLimits()): Promise<Reservation> {
  return transaction(async (q): Promise<Reservation> => {
    await q(LOCK);
    const [seen] = await q<{ metadata_id: string | null }>("SELECT metadata_id FROM metadata_upload_attempts WHERE message_hash = $1", [messageHash]);
    if (seen) return { kind: "repeat", metadataId: seen.metadata_id };
    const refusal = uploadRefusal(await uploadCounts(q, wallet, caller.hashes), limits);
    if (refusal) return { kind: "refused", refusal };
    const [row] = await q<{ id: string }>("INSERT INTO metadata_upload_attempts (wallet, ip_hash, message_hash) VALUES ($1, $2, $3) RETURNING id::text", [wallet, caller.hashes[0] ?? null, messageHash]);
    return { kind: "reserved", attemptId: row.id };
  });
}

export type Stored = { id: string; uri: string; imageUrl: string };
const urls = (id: string, ext: string): Stored => ({ id, uri: `${CONFIG.siteUrl}/m/${id}.json`, imageUrl: `${CONFIG.siteUrl}/m/${id}.${ext}` });

export class StoreFullError extends Error {}

/**
 * Stores one upload. The id comes from the stored contents, so the same upload twice is the same row and the same
 * URLs. The byte ceiling is checked again here, under the same lock, so parallel uploads cannot pass it together.
 */
export async function storeMetadata(p: { attemptId: string; wallet: string; name: string; symbol: string; description: string; image: Buffer; thumb: Buffer; imageType: string; ext: string; ipHash: string | null }, limits: UploadLimits = uploadLimits()): Promise<Stored> {
  const id = createHash("sha256").update(JSON.stringify([p.name, p.symbol, p.description, p.imageType])).update(p.image).digest("hex").slice(0, META.idChars);
  const out = urls(id, p.ext);
  // pump.fun reads name, symbol, description and image; the rest tells a reader where the file came from.
  const json = JSON.stringify({ name: p.name, symbol: p.symbol, description: p.description, image: out.imageUrl, createdOn: CONFIG.siteUrl });
  await transaction(async (q) => {
    await q(LOCK);
    const [held] = await q<{ bytes: string; have: boolean }>("SELECT (SELECT COALESCE(sum(image_bytes), 0) FROM coin_metadata) AS bytes, EXISTS (SELECT 1 FROM coin_metadata WHERE id = $1) AS have", [id]);
    if (!held.have && Number(held.bytes) + p.image.length > limits.totalBytes + limits.pendingBytes) throw new StoreFullError("the metadata store is full");
    await q(
      `INSERT INTO coin_metadata (id, wallet, name, symbol, description, image, thumb, image_type, image_bytes, json, ip_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (id) DO NOTHING`,
      [id, p.wallet, p.name, p.symbol, p.description, p.image, p.thumb, p.imageType, p.image.length, json, p.ipHash],
    );
    await q("UPDATE metadata_upload_attempts SET metadata_id = $2 WHERE id = $1::bigint", [p.attemptId, id]);
  });
  return out;
}

/** The URLs of something already stored, for answering a repeated upload. Null when the row is gone. */
export async function storedUrls(id: string): Promise<Stored | null> {
  const [row] = await query<{ image_type: string }>("SELECT image_type FROM coin_metadata WHERE id = $1", [id]);
  const ext = row ? IMAGE_EXT[row.image_type] : undefined;
  return ext ? urls(id, ext) : null;
}

const CLEAN_EVERY_MS = 10 * 60_000;
/**
 * Removes what nothing needs any more:
 *   - upload attempts and stored address hashes older than two days (the limits look back one day);
 *   - uploads older than METADATA_UNUSED_HOURS (24) that no coin on the board points at.
 * The second part only runs while the keeper is demonstrably indexing: it has finished a run without error in the
 * last 30 minutes and has no failed discovery inside the window. If the keeper is down, a real coin could be
 * missing from the board, and its picture must not be mistaken for an unused one.
 */
export async function cleanupMetadata(): Promise<{ attempts: number; uploads: number }> {
  const hours = Math.max(1, intEnv("METADATA_UNUSED_HOURS", 24));
  const attempts = (await query("DELETE FROM metadata_upload_attempts WHERE created_at < now() - interval '2 days' RETURNING 1")).length;
  await query("UPDATE coin_metadata SET ip_hash = NULL WHERE ip_hash IS NOT NULL AND created_at < now() - interval '2 days'");
  const uploads = (await query(
    `DELETE FROM coin_metadata m
      WHERE m.created_at < now() - make_interval(hours => $2::int) AND NOT ${usedBy("$1")}
        AND EXISTS (SELECT 1 FROM keeper_runs r WHERE r.status <> 'error' AND r.finished_at > now() - interval '30 minutes')
        AND NOT EXISTS (SELECT 1 FROM keeper_runs r WHERE r.task = 'discover' AND r.status = 'error' AND r.finished_at > now() - make_interval(hours => $2::int))
      RETURNING 1`,
    [CONFIG.siteUrl, hours],
  )).length;
  return { attempts, uploads };
}
/** Runs the cleanup at most every ten minutes per server process, in the background. `force` runs it now. */
export function cleanupSoon(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - (globalThis.__bopMetadataCleanedAt ?? 0) < CLEAN_EVERY_MS) return Promise.resolve();
  globalThis.__bopMetadataCleanedAt = now;
  return cleanupMetadata().then(
    (done) => { if (done.attempts || done.uploads) console.log(`metadata cleanup: removed ${done.uploads} unused uploads and ${done.attempts} old attempts`); },
    (error) => { console.error("metadata cleanup failed:", error instanceof Error ? error.message : error); },
  );
}

export type MetadataFile = { body: Buffer; contentType: string };
export type FileKind = "json" | "image" | "thumb";

// A small memory of recently served files, so a popular coin does not cost a database round trip per view.
// Files never change, so there is nothing to invalidate. Big pictures are not kept.
const CACHE_ITEM_BYTES = 512 * 1024;
const CACHE_TOTAL_BYTES = 24 * 1024 * 1024;
const cache = new Map<string, MetadataFile>();
let cacheBytes = 0;
function remember(key: string, file: MetadataFile) {
  if (file.body.length > CACHE_ITEM_BYTES || cache.has(key)) return;
  cache.set(key, file);
  cacheBytes += file.body.length;
  for (const [k, v] of cache) {
    if (cacheBytes <= CACHE_TOTAL_BYTES) break;
    cache.delete(k);
    cacheBytes -= v.body.length;
  }
}

/** One stored file. Reads only the column that was asked for: a request for the JSON never loads the picture. */
export async function readMetadataFile(id: string, kind: FileKind, imageType?: string): Promise<MetadataFile | null> {
  const key = `${id}:${kind}:${imageType ?? ""}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    return hit;
  }
  let file: MetadataFile | null = null;
  if (kind === "json") {
    const [row] = await query<{ json: string }>("SELECT json FROM coin_metadata WHERE id = $1", [id]);
    if (row) file = { body: Buffer.from(row.json, "utf8"), contentType: "application/json; charset=utf-8" };
  } else if (kind === "thumb") {
    const [row] = await query<{ thumb: Buffer | null }>("SELECT thumb FROM coin_metadata WHERE id = $1 AND thumb IS NOT NULL", [id]);
    if (row?.thumb) file = { body: row.thumb, contentType: "image/webp" };
  } else {
    // an image is served only under the one extension that matches what was stored
    const [row] = await query<{ image: Buffer }>("SELECT image FROM coin_metadata WHERE id = $1 AND image_type = $2", [id, imageType ?? ""]);
    if (row && imageType) file = { body: row.image, contentType: imageType };
  }
  if (file) remember(key, file);
  return file;
}

/**
 * Headers for a stored file. It is public and never changes, so it is cached for a year and carries a strong
 * ETag; it is served as exactly one type that browsers may not second-guess; and its own policy forbids scripts,
 * frames and everything else, so even opened directly in a tab an uploaded file is only ever a picture or a text.
 */
export function fileHeaders(contentType: string, bytes: number | null, filename: string, etag: string): Headers {
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=31536000, immutable",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "Content-Disposition": `inline; filename="${filename}"`,
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Access-Control-Allow-Origin": "*",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  });
  if (bytes !== null) headers.set("Content-Length", String(bytes));
  return headers;
}
