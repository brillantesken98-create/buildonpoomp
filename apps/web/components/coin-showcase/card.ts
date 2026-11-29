// What a coin card needs, and nothing else: the board sends up to 200 of these to the browser.
// No database and no chain library here, so the client grid may import it.
import type { Coin } from "@/lib/platform-shared";

export type CardCoin = {
  mint: string;
  name: string;
  symbol: string;
  /** The 96 px still for a card; null draws the coin's letters instead. Only ever a path on this site's own host. */
  pic: string | null;
  /** The full picture, for the larger "fresh" card. */
  picFull: string | null;
  burnBps: number;
  holdersBps: number;
  creatorBps: number;
  locked: boolean;
  /** False while the coin's vault is not bound to it: the split on the card is not in force, and the card says so. */
  inForce: boolean;
  /** True once pump.fun has redirected the coin's creator fees: the vault earns nothing any more, and the card says so. */
  detached: boolean;
  /** The burn reserve share, on the rare vault that has one (0 on every coin launched here). */
  reserveBps: number;
  /** Launch time, ms. */
  at: number;
  /** Whole tokens burned so far: the "most burned" sort. */
  burned: number;
  isExample?: boolean;
};

export function toCard(coin: Coin, burned = coin.totals?.burnedTokens ?? 0): CardCoin {
  return {
    mint: coin.mint, name: coin.name, symbol: coin.symbol,
    pic: coin.thumbUrl ?? coin.imageUrl ?? null, picFull: coin.imageUrl ?? null,
    burnBps: coin.rules.buybackBurnBps, holdersBps: coin.rules.holderRewardsBps, creatorBps: coin.rules.creatorPayoutBps, locked: coin.rules.locked,
    inForce: coin.active, detached: Boolean(coin.detachedAt), reserveBps: coin.rules.burnReserveBps ?? 0,
    at: Date.parse(coin.createdAt), burned, isExample: coin.isExample,
  };
}
