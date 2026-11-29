"use server";
import { updateTag } from "next/cache";

// The board and the coin pages are cached reads tagged "coins" (lib/platform.ts). A cached read answers at once and
// refreshes itself in the background, which is right for a quiet page and wrong in the minute after a launch: the
// first visitor would be handed the board from before it. This lets the page ask for a true read instead.
// It is public, so it is throttled here: however many people ask, the cache is dropped at most once every
// MIN_GAP_MS per server process, which costs the database one board query in that time.
const MIN_GAP_MS = 5_000;
let last = 0;

/**
 * Drops the cached board so the next read asks the database. Returns 0 when it did, or how many milliseconds
 * the caller should wait before asking again when the cache was dropped too recently.
 */
export async function freshenBoard(): Promise<number> {
  const now = Date.now();
  const wait = last + MIN_GAP_MS - now;
  if (wait > 0) return wait;
  last = now;
  updateTag("coins");
  return 0;
}
