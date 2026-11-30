import { readCoinExtras } from "@/lib/coin-extras";
import { readCoinHolders } from "@/lib/coin-holders";
import { EXAMPLE_DISCLOSURE } from "@/lib/disclosure";
import { readDisclosure } from "@/lib/disclosure-read";
import { EXAMPLE_COIN, readCoin } from "@/lib/platform";
import { RouteDialog } from "@/components/ui/RouteDialog";
import { CoinDetails, coinDialogFrame } from "./CoinDetails";
import { FreshOnShow } from "./FreshOnShow";
import { NoCoin } from "./NoCoin";
import { readRounds } from "./rounds";
import s from "./dialog.module.css";

/**
 * What /coins/[mint] puts on top of the one page: the coin's details in a dialog that is a route, so the address
 * can be shared, Escape and the close button go back, and focus returns to the card it was opened from.
 * A mint nobody launched here gets the no-coin dialog; a database that did not answer says so and shows nothing false.
 */
export async function CoinDialog({ mint }: { mint: string }) {
  // Five reads side by side. Each of the last four answers null on its own when it cannot be read, and the pop-up
  // then prints nothing it did not read: no team, "Not measured yet." for the holders, "could not be read" for the fine print.
  const [read, rounds, extras, holders, fine] = await Promise.all([readCoin(mint), readRounds(mint), readCoinExtras(mint), readCoinHolders(mint), readDisclosure(mint)]);
  // Rendered here, not thrown with notFound(): this part streams in after the page, where a thrown not-found
  // would reach the browser as an error. The route's metadata already says "Coin not found" and noindex.
  if (read.state === "missing") return <FreshOnShow><NoCoin /></FreshOnShow>;
  if (read.state === "down") {
    return (
      <FreshOnShow>
        <RouteDialog size="s" title="This page could not be read just now">
          <p>Our database did not answer, so there is nothing true to show here. The coin, if it exists, is fine: it lives on the chain. Reload in a moment.</p>
        </RouteDialog>
      </FreshOnShow>
    );
  }
  const { coin, events } = read;
  const frame = coinDialogFrame(coin);
  return (
    <FreshOnShow>
      <RouteDialog size="l" screen className={s.coinDialog} title={frame.title} lede={frame.lede} footer={frame.footer}>
        {/* The example coin is on no chain: its fine print is the labelled example panel, never a read. */}
        <CoinDetails coin={coin} events={events} rounds={rounds} extras={extras} holders={holders} disclosure={mint === EXAMPLE_COIN.mint ? EXAMPLE_DISCLOSURE : fine} />
      </RouteDialog>
    </FreshOnShow>
  );
}
