// The server's read of pump.fun's first-block fee rate, for GET /api/first-block-fee. One account read against
// the RPC this build is configured with (lib/config.ts), through the SDK's getBlock0Tax, with a short timeout and
// a few seconds of reuse (lib/block0.ts). Browsers ask this route; none of them is handed an RPC address by it.
// Nothing here signs, sends or simulates anything.
import "server-only";
import { Connection } from "@solana/web3.js";
import { NO_CHAIN, UNKNOWN, createBlock0Reader, parseTestReading, testReadingAllowed, type Block0Reading, type FirstBlockFee } from "@/lib/block0";
import { CONFIG } from "@/lib/config";
import { block0BuyFees, describeBlock0, getBlock0Tax } from "@bop/sdk";

const TIMEOUT_MS = 2_500;

let live: (() => Promise<Block0Reading>) | null = null;
function liveReader(): (() => Promise<Block0Reading>) | null {
  if (!CONFIG.chain || !CONFIG.rpcUrl) return null;
  if (!live) {
    // The request itself is cut off at the timeout too, so a hung RPC does not keep a socket open behind the answer.
    const connection = new Connection(CONFIG.rpcUrl, {
      commitment: "confirmed",
      disableRetryOnRateLimit: true,
      fetch: (input, init) => fetch(input as RequestInfo, { ...(init as RequestInit), signal: AbortSignal.timeout(TIMEOUT_MS) }),
    });
    live = createBlock0Reader({
      read: () => getBlock0Tax(connection),
      timeoutMs: TIMEOUT_MS,
      onError: (error) => console.error("first-block fee read failed:", error instanceof Error ? error.message : error),
    });
  }
  return live;
}

/**
 * BOP_TEST_FIRST_BLOCK_FEE lets a reviewer see each state without a chain: "unknown", or a rate in basis points
 * ("0", "500"). It is read when a request arrives and it is not set anywhere in this repository. It is ignored on
 * any build set to devnet or mainnet, and for any request that was not made to this machine from this machine
 * (testReadingAllowed), so a deployed preview cannot be made to print a rate by a stray variable on its host.
 * Its answers are marked `simulated`, and the page says so beside the rate.
 */
function testReading(headers: Headers): Block0Reading | null {
  return parseTestReading(process.env.BOP_TEST_FIRST_BLOCK_FEE, testReadingAllowed(CONFIG.cluster, headers));
}

/**
 * The rate right now, "unknown" when the read failed, or "none" when this build has no chain to read. With `lamports` and a rate above 0 it adds what a buy of that size from a
 * wallet that is not exempt would pay extra in the coin's first block (the SDK's block0BuyFees).
 *
 * The estimate is an upper one. pump.fun's other fee rates for a new coin can only be read by simulating a
 * transaction with a funded payer, which this server does not have, so they are left at 0 here. The first-block
 * fee is charged on what is left of the spend after every fee, so leaving the others out makes this figure
 * slightly too high, never too low. The page words it as "up to about".
 */
export async function readFirstBlockFee(lamports: bigint | null, headers: Headers): Promise<FirstBlockFee> {
  const test = testReading(headers);
  const reader = liveReader();
  if (!test && !reader) return NO_CHAIN;
  const reading = test ?? (reader ? await reader() : UNKNOWN);
  if (reading.state !== "ok") return UNKNOWN;
  try {
    const bps = BigInt(reading.bps);
    const about = describeBlock0(bps);
    const estimate = about.active && lamports !== null
      ? { lamports: lamports.toString(), extraLamports: block0BuyFees({ block0Bps: bps, protocolBps: 0n, lamports }).extraLamports.toString() }
      : null;
    return { state: "ok", bps: reading.bps, percent: about.percent, simulated: test !== null, estimate };
  } catch {
    return UNKNOWN;
  }
}
