// GET /early/<mint> (or /early/<mint>.json): a coin's published early window file, as the keeper stored it
// (`early_files`). The file is the public record of which buys fell in the coin's first slots. The answer is JSON:
// the stored text untouched in `body`, its commitment, and beside them the cluster and the fixed notice. Public chain
// data, nothing secret; no cookie is read or set.
import { CONFIG } from "@/lib/config";
import { readWindowFile } from "@/lib/coin-holders";
import { FILES } from "@/lib/copy/holders";
import { earlyParam, fileEnvelope, fileError } from "@/lib/holders";
import { junkAllowed } from "@/lib/metadata-rules";
import { databaseConfigured } from "@/lib/server/db";
import { callerAddress, claimsLimiter } from "@/lib/server/metadata";

const BASE = { "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*", "Referrer-Policy": "no-referrer" };
const NO_STORE = { ...BASE, "Cache-Control": "no-store" };
const refuse = (status: number, error: string, extra: Record<string, string> = {}) => Response.json(fileError(CONFIG.cluster, error), { status, headers: { ...NO_STORE, ...extra } });

export async function GET(request: Request, { params }: { params: Promise<{ mint: string }> }) {
  const mint = earlyParam((await params).mint);
  if (!mint) return refuse(400, FILES.badAddress);
  if (!databaseConfigured()) return refuse(404, FILES.noWindowFile);
  const who = callerAddress(request.headers);
  if (!junkAllowed(claimsLimiter, "early-file", who.ok ? who.caller.bucket : null)) return refuse(429, FILES.tooMany, { "Retry-After": "60" });
  let file;
  try {
    file = await readWindowFile(mint);
  } catch {
    return refuse(503, FILES.down, { "Retry-After": "30" });
  }
  if (!file) return refuse(404, FILES.noWindowFile);
  // The commitment is the hash of the body, so it is a strong validator for it.
  const etag = `"early-${file.commitment}"`;
  const headers = { ...BASE, "Cache-Control": "public, max-age=60", ETag: etag };
  const asked = request.headers.get("if-none-match");
  if (asked && asked.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers });
  return Response.json(fileEnvelope(CONFIG.cluster, FILES.verify, { kind: "early-window", mint, commitment: file.commitment, body: file.body }), { headers });
}
