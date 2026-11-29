import { EXAMPLE_COIN, EXAMPLE_EVENTS, getBoard, totals } from "@/lib/platform";
import { toCard } from "./card";
import { CoinGrid } from "./CoinGrid";

/**
 * The coins launched through build on poomp, as a grid of compact cards for the home panel. No props are needed.
 * It reads the board the way the old /coins screen did (lib/platform.ts: the newest 200, cached), fills whatever
 * box it is put in and never scrolls: give it a parent with a height (a grid or flex cell that stretches).
 * With no coins it is honest about it: empty places, poomp waiting, and the one labelled example coin.
 */
export async function CoinShowcase({ className }: { className?: string }) {
  const board = await getBoard();
  return (
    <CoinGrid
      coins={board.coins.map((coin) => toCard(coin))}
      example={toCard(EXAMPLE_COIN, totals(EXAMPLE_EVENTS).burnedTokens)}
      state={board.state}
      className={className}
    />
  );
}
