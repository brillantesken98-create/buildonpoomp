// POST /api/metadata: a launching wallet stores its coin's picture and description on the platform.
// The body is multipart: name, symbol, description, image, message, signature. `message` is the text
// from lib/metadata-rules.ts signed by the wallet; it names the wallet, the time and a hash of exactly
// what is being uploaded, plus this site and its cluster, so a signature cannot be reused for other contents,
// by another wallet, or on another deployment. Each signed message counts once.
import { CONFIG } from "@/lib/config";
import { IMAGE_EXT, META, contentBytes, fieldsProblem, junkAllowed, parseUploadMessage, sniffImageType } from "@/lib/metadata-rules";
import { solExact } from "@/lib/sol";
import { databaseConfigured } from "@/lib/server/db";
import { ImageError, cleanImage } from "@/lib/server/image";
import {
  StoreFullError, callerAddress, cleanupSoon, minWalletLamports, requestLimiter, reserveUpload, sha256Hex, storeMetadata, storedUrls,
  verifyWalletSignature, walletLamports,
} from "@/lib/server/metadata";

const MAX_BODY = META.imageBytes + 64 * 1024;
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" };
const answer = (status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...HEADERS, ...extra } });
const refuse = (status: number, error: string, extra?: Record<string, string>) => answer(status, { error }, extra);

export async function POST(request: Request) {
  if (!CONFIG.launch || !databaseConfigured()) return refuse(503, "Uploads are not switched on.");
  // A deployment that was never told how to learn a caller's address, or has no key for the hashes it stores,
  // does not take uploads at all (the reason is in the server log). See addressSettings in lib/metadata-rules.ts.
  const who = callerAddress(request.headers);
  if (!who.ok) return refuse(503, "Uploads are not switched on.");
  const caller = who.caller;
  // Junk is counted per network address only. An address this deployment cannot know is not counted at all,
  // never under one key everybody shares: that would let one caller shut the route for all.
  if (!junkAllowed(requestLimiter, "upload", caller.bucket)) return refuse(429, "Too many requests from this network address. Wait a minute.", { "Retry-After": "60" });

  const declared = Number(request.headers.get("content-length"));
  if (!Number.isFinite(declared) || declared <= 0) return refuse(411, "The upload has no length.");
  if (declared > MAX_BODY) return refuse(413, "The upload is over the 4.0 MB limit.");
  if (!/^multipart\/form-data/i.test(request.headers.get("content-type") ?? "")) return refuse(415, "The upload must be a form.");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse(400, "The upload could not be read.");
  }
  const text = (key: string) => { const v = form.get(key); return typeof v === "string" ? v : null; };
  // A multipart form sends every line break as CR LF. The wallet signed the text with plain LF, so that is what is checked.
  const lf = (v: string | null) => (v === null ? null : v.replace(/\r\n/g, "\n"));
  const name = text("name"), symbol = text("symbol"), description = lf(text("description")) ?? "", message = lf(text("message")), signature = text("signature");
  const file = form.get("image");
  if (name === null || symbol === null || message === null || signature === null || !(file instanceof Blob)) return refuse(400, "The upload is missing a field.");
  if (message.length > 600 || signature.length > 100) return refuse(400, "The signed message is not the one this site writes.");
  const fields = { name, symbol, description };
  const problem = fieldsProblem(fields);
  if (problem) return refuse(400, `The ${problem}.`);
  if (file.size === 0 || file.size > META.imageBytes) return refuse(413, "The image is empty or over the 4.0 MB limit.");
  const raw = new Uint8Array(await file.arrayBuffer());
  // The type comes from the bytes. The name and the content type the client sent are never read.
  if (!sniffImageType(raw)) return refuse(415, "That file is not a PNG, JPEG, GIF or WebP.");

  const parsed = parseUploadMessage(message);
  if (!parsed) return refuse(400, "The signed message is not the one this site writes.");
  if (parsed.site !== CONFIG.siteUrl || parsed.cluster !== CONFIG.cluster) return refuse(401, "The signed message was written for a different site or network than this one.");
  if (Math.abs(Date.now() - Date.parse(parsed.issuedAt)) > META.messageWindowMs) return refuse(401, "The signed message is too old. Sign a new one.");
  if (parsed.contentHash !== sha256Hex(contentBytes(fields, raw))) return refuse(401, "The signed message is for different contents than the ones uploaded.");
  let sig: Uint8Array;
  try {
    sig = Uint8Array.from(Buffer.from(signature, "base64"));
  } catch {
    return refuse(400, "The signature could not be read.");
  }
  if (!verifyWalletSignature(parsed.wallet, new TextEncoder().encode(message), sig)) return refuse(401, "The signature does not match the wallet in the message.");

  // An upload has to come from a wallet that could pay for a launch. A wallet is a free keypair, so without this
  // the per-wallet limits would cost nothing to get around.
  const least = minWalletLamports();
  if (least > 0) {
    let held: number;
    try {
      held = await walletLamports(parsed.wallet);
    } catch (error) {
      console.error("metadata upload: balance check failed", error instanceof Error ? error.message : error);
      return refuse(503, "The wallet's balance could not be read just now, so nothing was saved. Try again in a moment.");
    }
    if (held < least) return refuse(403, `This wallet holds ${solExact(held)} SOL on ${CONFIG.cluster}. An upload needs a wallet that holds at least ${solExact(least)} SOL, about what a launch costs. Nothing was saved.`);
  }

  try {
    // Count and record in one step (see reserveUpload). A signed message that was already used is answered with
    // what it stored the first time and is not counted again.
    const reservation = await reserveUpload(parsed.wallet, caller, sha256Hex(new TextEncoder().encode(message)));
    if (reservation.kind === "repeat") {
      const before = reservation.metadataId ? await storedUrls(reservation.metadataId) : null;
      if (!before) return refuse(409, "This signed message was already used and stored nothing. Sign a new one.");
      return answer(200, { id: before.id, uri: before.uri, image: before.imageUrl, repeat: true });
    }
    if (reservation.kind === "refused") {
      void cleanupSoon(true);
      return refuse(reservation.refusal.status, reservation.refusal.reason, { "Retry-After": String(reservation.refusal.retryAfterSeconds) });
    }
    const image = await cleanImage(raw);
    const stored = await storeMetadata({ attemptId: reservation.attemptId, wallet: parsed.wallet, ...fields, image: image.bytes, thumb: image.thumb, imageType: image.type, ext: IMAGE_EXT[image.type], ipHash: caller.hashes[0] ?? null });
    void cleanupSoon();
    if (stored.uri.length > META.uriChars) return refuse(500, "The metadata address came out longer than pump.fun allows.");
    return answer(201, { id: stored.id, uri: stored.uri, image: stored.imageUrl });
  } catch (error) {
    if (error instanceof ImageError) return refuse(422, error.message);
    if (error instanceof StoreFullError) return refuse(507, "The metadata store is full. Nothing was saved.", { "Retry-After": "3600" });
    console.error("metadata upload failed", error instanceof Error ? error.message : error);
    return refuse(503, "The metadata store did not answer. Nothing was saved. Try again in a moment.");
  }
}
