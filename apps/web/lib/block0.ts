// pump.fun's first-block fee, as this site reports it. pump.fun's program charges an extra protocol fee on anyone
// who buys or sells a coin in the block it is created in, except one account fixed at creation. The rate is
// pump.fun's and lives on the chain, so the site only ever shows a rate it has just read:
//   ok       read from pump.fun's Global account (0 is a real reading: the fee is switched off)
//   unknown  a read was tried and failed: the RPC did not answer in time, or the bytes made no sense
//   none     no read was tried: this build is not connected to a chain (no cluster configured)
// There is no default rate. The server route, the form and the tests share this file; the chain read itself is
// lib/server/block0.ts.
import { isLocalHost } from "./config";

/** The highest rate pump.fun's program can store, in basis points. */
export const MAX_BPS = 10_000;
/** The largest spend an estimate is worked out for: more SOL than exists, so no real amount is refused. */
export const MAX_ESTIMATE_LAMPORTS = 1_000_000_000n * 1_000_000_000n;

export type Block0Reading = { state: "ok"; bps: number } | { state: "unknown" };

/** What GET /api/first-block-fee answers. */
export type FirstBlockFee =
  | {
      state: "ok";
      bps: number;
      /** The rate as a percentage without the sign: "0", "5", "1.25". */
      percent: string;
      /** True when the rate came from the test-only override, not from a chain. Always shown next to the rate. */
      simulated: boolean;
      /**
       * What a buy of `lamports` from a wallet that is not exempt would pay extra in the coin's first block.
       * Null when no amount was asked about or the rate is 0. An upper estimate: see lib/server/block0.ts.
       */
      estimate: { lamports: string; extraLamports: string } | null;
    }
  | { state: "unknown" }
  | { state: "none" };

export const UNKNOWN: { state: "unknown" } = { state: "unknown" };
/** This build has no chain to read from. Not a failed read: no read was tried. */
export const NO_CHAIN: { state: "none" } = { state: "none" };

type ReaderOptions = {
  /** The chain read (the SDK's getBlock0Tax against the configured RPC). May reject or never settle. */
  read: () => Promise<{ bps: bigint | number }>;
  /** Give up on one read after this long. */
  timeoutMs?: number;
  /** How long a rate that was read is reused. Short: pump.fun can change it at any time. */
  freshMs?: number;
  /** How long a failed read is reused, so an RPC that is down is not asked again by every visitor at once. */
  retryMs?: number;
  now?: () => number;
  /** Told why a read came to "unknown". For the server's log; never shown. */
  onError?: (error: unknown) => void;
};

/**
 * Wraps one chain read so that it always answers, quickly: a rate, or "unknown". Calls made while a read is running
 * share it, and an answer is reused for a few seconds. A rate outside 0 to 10000 is not a rate and reads as unknown.
 */
export function createBlock0Reader({ read, timeoutMs = 2_500, freshMs = 10_000, retryMs = 3_000, now = Date.now, onError }: ReaderOptions): () => Promise<Block0Reading> {
  let last: { reading: Block0Reading; at: number } | null = null;
  let running: Promise<Block0Reading> | null = null;

  const once = async (): Promise<Block0Reading> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { bps } = await Promise.race([
        read(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs); }),
      ]);
      const n = Number(bps);
      if (!Number.isInteger(n) || n < 0 || n > MAX_BPS) throw new Error(`a rate of ${String(bps)} basis points is not possible`);
      return { state: "ok", bps: n };
    } catch (error) {
      onError?.(error);
      return UNKNOWN;
    } finally {
      clearTimeout(timer);
    }
  };

  return () => {
    if (last && now() - last.at < (last.reading.state === "ok" ? freshMs : retryMs)) return Promise.resolve(last.reading);
    running ??= once().then((reading) => {
      last = { reading, at: now() };
      running = null;
      return reading;
    });
    return running;
  };
}

/**
 * The test-only override (BOP_TEST_FIRST_BLOCK_FEE), so the three states can be looked at without a chain:
 * "unknown", or a whole number of basis points from 0 to 10000. Anything else, or `allowed` false, is ignored
 * (null) and the real read runs. `allowed` is testReadingAllowed: false on every build set to a public cluster and for every request that did not come from this machine.
 */
export function parseTestReading(raw: string | undefined, allowed: boolean): Block0Reading | null {
  const text = (raw ?? "").trim();
  if (!allowed || !text) return null;
  if (text === "unknown") return UNKNOWN;
  if (!/^\d{1,5}$/.test(text) || Number(text) > MAX_BPS) return null;
  return { state: "ok", bps: Number(text) };
}

const hostnameOf = (host: string): string | null => {
  try {
    return new URL(`http://${host.trim()}`).hostname;
  } catch {
    return null;
  }
};
const isLoopback = (address: string) => /^(::ffff:)?127(\.\d{1,3}){3}$/.test(address) || address === "::1";

/**
 * Whether a request may be answered from the test-only override at all. Like the test wallet, it needs more than
 * the build's cluster: the request must have been made to this machine by this machine. So a deployed preview,
 * reached under its public name or through a proxy that says who it forwards for, never listens to the variable,
 * whatever the host's environment holds.
 *   cluster   none or localnet (never devnet or mainnet)
 *   Host      localhost, 127.0.0.1 or [::1]
 *   forwarded names and addresses, when a proxy (or Next.js itself) adds them: every one local too
 */
export function testReadingAllowed(cluster: string | null, headers: { get(name: string): string | null }): boolean {
  if (cluster !== null && cluster !== "localnet") return false;
  const host = hostnameOf(headers.get("host") ?? "");
  if (!host || !isLocalHost(host)) return false;
  const forwardedHost = headers.get("x-forwarded-host");
  if (forwardedHost !== null && !forwardedHost.split(",").every((h) => { const name = hostnameOf(h); return name !== null && isLocalHost(name); })) return false;
  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor !== null && !forwardedFor.split(",").every((a) => isLoopback(a.trim()))) return false;
  // The standard Forwarded header says the same things in another shape. Nothing on this machine sends it.
  return headers.get("forwarded") === null;
}

/** The ?lamports= of the route: a whole number of lamports above 0, or null. Never a float, a sign or an exponent. */
export function parseLamports(raw: string | null): bigint | null {
  if (raw === null || !/^\d{1,19}$/.test(raw)) return null;
  const n = BigInt(raw);
  return n > 0n && n <= MAX_ESTIMATE_LAMPORTS ? n : null;
}

/** What a form amount in SOL is in lamports for the estimate, or null when it is not a usable amount. */
export function estimateLamports(sol: number): string | null {
  if (!Number.isFinite(sol) || sol <= 0) return null;
  const lamports = Math.round(sol * 1e9);
  return lamports >= 1 && Number.isSafeInteger(lamports) ? String(lamports) : null;
}

/** Reads the route's JSON in the browser. Anything that is not exactly one of its answers is "unknown": a rate is never guessed. */
export function parseFirstBlockFee(json: unknown): FirstBlockFee {
  if (!json || typeof json !== "object") return UNKNOWN;
  const j = json as Record<string, unknown>;
  if (j.state === "none") return NO_CHAIN;
  if (j.state !== "ok" || typeof j.bps !== "number" || !Number.isInteger(j.bps) || j.bps < 0 || j.bps > MAX_BPS) return UNKNOWN;
  if (typeof j.percent !== "string" || !/^\d{1,3}(\.\d{1,2})?$/.test(j.percent) || Math.round(Number(j.percent) * 100) !== j.bps) return UNKNOWN;
  let estimate: { lamports: string; extraLamports: string } | null = null;
  if (j.estimate && typeof j.estimate === "object") {
    const e = j.estimate as Record<string, unknown>;
    if (typeof e.lamports === "string" && typeof e.extraLamports === "string" && /^\d{1,19}$/.test(e.lamports) && /^\d{1,19}$/.test(e.extraLamports)) estimate = { lamports: e.lamports, extraLamports: e.extraLamports };
  }
  return { state: "ok", bps: j.bps, percent: j.percent, simulated: j.simulated === true, estimate };
}

/** An estimate in SOL to three figures that matter, e.g. 23809524 lamports is "0.0238". Rounded: it is an estimate. */
export function aboutSol(lamports: string | number | bigint): string {
  const sol = Number(lamports) / 1e9;
  if (!Number.isFinite(sol) || sol <= 0) return "0";
  return Number(sol.toPrecision(3)).toLocaleString("en-US", { maximumFractionDigits: 9 });
}

/** What the form is showing: nothing asked yet, a read on its way, or the route's answer. */
export type FirstBlockView = { state: "idle" } | { state: "loading" } | FirstBlockFee;

/** The reading in a few words, for the review's row. */
export function readingShort(view: FirstBlockView): string {
  if (view.state === "ok") return `${view.percent}%`;
  if (view.state === "none") return "No chain";
  return view.state === "unknown" ? "Not read" : "Reading";
}

/** The reading as a sentence or two, for the help pop-up. Empty before anything was asked. */
export function readingLine(view: FirstBlockView): string {
  if (view.state === "idle") return "";
  if (view.state === "loading") return "Reading the rate now.";
  if (view.state === "none") return "This preview is not connected to a chain, so it shows no rate.";
  if (view.state === "unknown") return "This site could not read the rate right now.";
  const from = view.simulated ? "This is a test reading, not one from a chain: " : "Right now it reads ";
  return view.bps === 0
    ? `${from}0%, so the fee takes nothing. pump.fun has said it will switch it on. We do not know when, or at what rate.`
    : `${from}${view.percent}%.`;
}

/** The estimate as a sentence, or "" when there is none for the amount now typed. `sol` is that amount as the form prints it. */
export function estimateLine(view: FirstBlockView, lamports: string | null, sol: string): string {
  if (view.state !== "ok" || view.bps === 0 || !view.estimate || !lamports || view.estimate.lamports !== lamports) return "";
  return `Estimate: a ${sol} SOL buy from a normal wallet in that block would pay up to about ${aboutSol(view.estimate.extraLamports)} SOL extra.`;
}
