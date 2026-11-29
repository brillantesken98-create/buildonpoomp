import { readCoin } from "@/lib/platform";
import { RouteDialog } from "@/components/ui/RouteDialog";
import { CoinDetails, coinDialogFrame } from "./CoinDetails";
import { FreshOnShow } from "./FreshOnShow";
import { NoCoin } from "./NoCoin";
import { readRounds } from "./rounds";

/**
 * What /coins/[mint] puts on top of the one page: the coin's details in a dialog that is a route, so the address
 * can be shared, Escape and the close button go back, and focus returns to the card it was opened from.
 * A mint nobody launched here gets the no-coin dialog; a database that did not answer says so and shows nothing false.
 */
export async function CoinDialog({ mint }: { mint: string }) {
  const [read, rounds] = await Promise.all([readCoin(mint), readRounds(mint)]);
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
      <RouteDialog size="l" screen title={frame.title} lede={frame.lede} footer={frame.footer}>
        <CoinDetails coin={coin} events={events} rounds={rounds} />
      </RouteDialog>
    </FreshOnShow>
  );
}
