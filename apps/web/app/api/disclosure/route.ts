// GET /api/disclosure?mint=: a coin's fine print as JSON (F2), the same codes and values the coin's fine print tab
// prints as sentences (lib/disclosure.ts). Built by @bop/sdk's buildDisclosure from the keeper's last read of the
// chain; anyone can rebuild it without this site with the SDK's getDisclosure. The answer carries the cluster and
// the fixed notice. Public chain data, nothing secret; no cookie is read or set.
import { isAddress } from "@/lib/base58";
import { CONFIG } from "@/lib/config";
import { FINE, disclosureEnvelope, disclosureError } from "@/lib/disclosure";
import { readDisclosure } from "@/lib/disclosure-read";
import { junkAllowed } from "@/lib/metadata-rules";
import { callerAddress, claimsLimiter } from "@/lib/server/metadata";

const BASE = { "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*", "Referrer-Policy": "no-referrer" };
const NO_STORE = { ...BASE, "Cache-Control": "no-store" };
const refuse = (status: number, error: string, extra: Record<string, string> = {}) => Response.json(disclosureError(CONFIG.cluster, error), { status, headers: { ...NO_STORE, ...extra } });

export async function GET(request: Request) {
  const mint = new URL(request.url).searchParams.get("mint") ?? "";
  if (!isAddress(mint)) return refuse(400, FINE.apiBadMint);
  // Counted per network address, and only when this deployment knows the address (the rule of /api/claims).
  const who = callerAddress(request.headers);
  if (!junkAllowed(claimsLimiter, "disclosure", who.ok ? who.caller.bucket : null)) return refuse(429, FINE.apiTooMany, { "Retry-After": "60" });
  // The read is cached for 20 seconds (lib/disclosure-read.ts) and returns null instead of a guess.
  const disclosure = await readDisclosure(mint);
  if (!disclosure) return refuse(404, FINE.apiNone);
  return Response.json(disclosureEnvelope(CONFIG.cluster, disclosure), { headers: { ...BASE, "Cache-Control": "public, max-age=20" } });
}
