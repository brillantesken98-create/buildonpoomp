// GET /api/claims?mint=&holder=: what one wallet can still claim from one coin's open reward epochs,
// with the proofs to claim them. All of it is public chain data the keeper already published on-chain
// as a merkle root; nothing here is secret, and nothing is cached.
import { isAddress } from "@/lib/base58";
import { junkAllowed } from "@/lib/metadata-rules";
import { getOpenClaims } from "@/lib/platform";
import { databaseConfigured } from "@/lib/server/db";
import { callerAddress, claimsLimiter } from "@/lib/server/metadata";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mint = url.searchParams.get("mint") ?? "";
  const holder = url.searchParams.get("holder") ?? "";
  if (!isAddress(mint) || !isAddress(holder)) return Response.json({ error: "mint and holder must be Solana addresses" }, { status: 400, headers: HEADERS });
  if (!databaseConfigured()) return Response.json({ claims: [] }, { headers: HEADERS });
  // Counted per network address, and only when this deployment knows the address. An unknown address is never
  // counted under a key that everyone shares: this is a public read and one caller must not be able to close it.
  const who = callerAddress(request.headers);
  if (!junkAllowed(claimsLimiter, "claims", who.ok ? who.caller.bucket : null)) return Response.json({ error: "Too many requests. Wait a minute." }, { status: 429, headers: { ...HEADERS, "Retry-After": "60" } });
  try {
    return Response.json({ claims: await getOpenClaims(mint, holder) }, { headers: HEADERS });
  } catch {
    return Response.json({ error: "The rewards database did not answer. Try again in a moment." }, { status: 503, headers: HEADERS });
  }
}
