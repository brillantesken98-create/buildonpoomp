// GET /api/first-block-fee[?lamports=]: pump.fun's first-block fee rate as this site's server last read it from
// pump.fun's program, "unknown" when that read failed, or "none" when this build is not connected to a chain. With ?lamports= and a rate above 0 it adds an upper estimate of what a buy of
// that size from a wallet that is not exempt would pay extra in a coin's first block. Public chain data, no
// secrets. The read behind it is shared and reused for a few seconds (lib/server/block0.ts), so calls to this
// route cannot be turned into a flood of calls to the RPC.
import { parseLamports } from "@/lib/block0";
import { readFirstBlockFee } from "@/lib/server/block0";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("lamports");
  const lamports = parseLamports(raw);
  if (raw !== null && lamports === null) return Response.json({ error: "lamports must be a whole number above 0" }, { status: 400, headers: HEADERS });
  return Response.json(await readFirstBlockFee(lamports, request.headers), { headers: HEADERS });
}
