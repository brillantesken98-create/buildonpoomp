// F3: the counted buys of a round, and the gate a round waits at.
//
// On a coin with the early rule a wallet's weight is taken from
//   min(balance, max(0, bought after the window - sold after the window)),
// where "bought" and "sold" are the wallet's own trades in the keeper's
// `trades` table. That figure is only honest when the table holds EVERY trade
// of the coin up to the slot the balances were read at: a buy the index has
// not reached yet would be a buy that does not count. So before the counts
// are read the gate below must pass, and a round that cannot pass it waits.
//
// The gate, per venue (the bonding curve, and the coin's canonical pool):
//   - the trades cursor is at or past the round's newest sample: caught up;
//   - else the chain is asked for that venue's transactions newer than the
//     cursor. If none of them succeeded at or before the sample slot, the
//     index is complete through that slot although its cursor is older (a
//     coin nobody traded since); if one did, the index is behind and the
//     round waits for the trades task.
// A cursor's slot alone would not do: it is the slot of the last transaction
// the venue saw, so on a quiet coin it never reaches a new sample.
//
// Sends nothing, signs nothing.
import type { Connection, PublicKey } from "@solana/web3.js";
import { bondingCurvePda, canonicalPoolPda, earlyWindowLastSlot, type CountedBuys } from "@bop/sdk";
import type { HoldersRepo, TradeCursor } from "../repo-holders.js";

/** The one connection call the gate makes. */
export type GateConnection = Pick<Connection, "getSignaturesForAddress">;

/** Most signatures asked for per venue; more un-indexed transactions than this is "behind" without looking further. */
export const GATE_PAGE = 1000;

export type TradesGate =
  /** Every trade at or before the sample slot is in the table. `throughSlot` is how far that is known to hold (never less than the sample slot). */
  | { caughtUp: true; throughSlot: bigint }
  | { caughtUp: false; venue: "curve" | "pool"; reason: string };

/** Pure: is a venue's cursor at or past `slot`? */
export function cursorCovers(cursor: Pick<TradeCursor, "lastSlot"> | undefined, slot: bigint): boolean {
  return !!cursor && cursor.lastSlot !== null && cursor.lastSlot >= slot;
}

/**
 * Whether the indexed trades of a coin are complete through `sampleSlot`.
 * `cursors` are the coin's `trade_cursors` rows as read just before.
 */
export async function tradesGate(connection: GateConnection, o: { mint: PublicKey; quoteMint: PublicKey; cursors: readonly TradeCursor[]; sampleSlot: bigint }): Promise<TradesGate> {
  const venues: ["curve" | "pool", PublicKey][] = [
    ["curve", bondingCurvePda(o.mint)],
    // asked whether or not the keeper has seen a pool yet: a coin can graduate between two `discover` passes
    ["pool", canonicalPoolPda(o.mint, o.quoteMint)],
  ];
  let through: bigint | null = null;
  for (const [venue, address] of venues) {
    const cursor = o.cursors.find((c) => c.venue === venue);
    if (cursorCovers(cursor, o.sampleSlot)) {
      through = through === null || cursor!.lastSlot! < through ? cursor!.lastSlot! : through;
      continue;
    }
    // newest first, stopping at the cursor. `minContextSlot` makes a node that has not reached the sample slot itself
    // answer with an error instead of an incomplete list; the error is "not caught up", never a pass.
    let page: { slot: number; err: unknown }[];
    try {
      page = await connection.getSignaturesForAddress(address, { until: cursor?.lastSignature ?? undefined, limit: GATE_PAGE, minContextSlot: Number(o.sampleSlot) }, "confirmed");
    } catch {
      // a fixed sentence (the keeper logs a reason once, not every pass); the node's own words would differ every time
      return { caughtUp: false, venue, reason: `the node could not list the coin's ${venue} transactions up to the round's newest sample` };
    }
    if (page.length >= GATE_PAGE) return { caughtUp: false, venue, reason: `the trade history of the coin's ${venue} is far behind the round's newest sample` };
    if (page.some((s) => !s.err && BigInt(s.slot) <= o.sampleSlot)) return { caughtUp: false, venue, reason: `the trade history of the coin's ${venue} has not caught up with the round's newest sample` };
    through = through === null || o.sampleSlot < through ? o.sampleSlot : through;
  }
  return { caughtUp: true, throughSlot: through === null || through < o.sampleSlot ? o.sampleSlot : through };
}

/**
 * The counted buys of a round: for each wallet of `wallets`, coins bought and
 * sold after the coin's own window (`createdSlot + windowSlots - 1`) and up
 * to `lastSlot`, from the indexed trades. A wallet with no trade there is not
 * in the map, and counts for nothing. Call only after `tradesGate` passed.
 */
export async function countedBuysForRound(repo: Pick<HoldersRepo, "countedBuys">, o: { mint: string; createdSlot: bigint; windowSlots: number; lastSlot: bigint; wallets: readonly string[] }): Promise<Map<string, CountedBuys>> {
  const windowLast = earlyWindowLastSlot(o.createdSlot, o.windowSlots);
  if (o.lastSlot <= windowLast || o.wallets.length === 0) return new Map();
  return repo.countedBuys(o.mint, windowLast, o.lastSlot, o.wallets);
}
