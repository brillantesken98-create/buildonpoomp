// GET /epoch-files/<mint>/<asset>/<epoch> (or .../<epoch>.json): the published inputs of one reward round, as the
// keeper stored them (`epoch_files`). <asset> is 0 for a fee round and 1 for a dev coin round. The answer is JSON: the
// stored text untouched in `body` (its keccak256 is the commitment the round's account holds on chain), and beside it
// the cluster and the fixed notice. Public chain data, nothing secret; no cookie is read or set.
import { CONFIG } from "@/lib/config";
import { readEpochFile } from "@/lib/coin-holders";
import { FILES } from "@/lib/copy/holders";
import { epochParams, fileEnvelope, fileError } from "@/lib/holders";
import { junkAllowed } from "@/lib/metadata-rules";
import { databaseConfigured } from "@/lib/server/db";
import { callerAddress, claimsLimiter } from "@/lib/server/metadata";

const BASE = { "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*", "Referrer-Policy": "no-referrer" };
const NO_STORE = { ...BASE, "Cache-Control": "no-store" };
const refuse = (status: number, error: string, extra: Record<string, string> = {}) => Response.json(fileError(CONFIG.cluster, error), { status, headers: { ...NO_STORE, ...extra } });

export async function GET(request: Request, { params }: { params: Promise<{ mint: string; asset: string; epoch: string }> }) {
  const p = await params;
  const want = epochParams(p.mint, p.asset, p.epoch);
  if (!want) return refuse(400, FILES.badRound);
  if (!databaseConfigured()) return refuse(404, FILES.noRoundFile);
  const who = callerAddress(request.headers);
  if (!junkAllowed(claimsLimiter, "epoch-file", who.ok ? who.caller.bucket : null)) return refuse(429, FILES.tooMany, { "Retry-After": "60" });
  let file;
  try {
    file = await readEpochFile(want.mint, want.asset, want.epochId);
  } catch {
    return refuse(503, FILES.down, { "Retry-After": "30" });
  }
  if (!file) return refuse(404, FILES.noRoundFile);
  const etag = `"epoch-${file.commitment}"`;
  const headers = { ...BASE, "Cache-Control": "public, max-age=60", ETag: etag };
  const asked = request.headers.get("if-none-match");
  if (asked && asked.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers });
  return Response.json(fileEnvelope(CONFIG.cluster, FILES.verify, { kind: "reward-round", ...want, commitment: file.commitment, body: file.body }), { headers });
}
