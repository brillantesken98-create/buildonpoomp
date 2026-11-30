import { EXAMPLE_COIN } from "@/lib/platform-shared";
import { Button } from "@/components/ui/Button";
import { RouteDialog } from "@/components/ui/RouteDialog";

/**
 * The dialog for an address no coin was launched at. Shown over home, like a coin's own dialog. "Back to the coins"
 * closes it as its close button does (a form of method "dialog"), so focus lands on home's title and not on the page.
 */
export function NoCoin() {
  return (
    <RouteDialog
      size="s"
      title="No coin at that address"
      footer={<><Button tone="soft" href={`/coins/${EXAMPLE_COIN.mint}`}>See the example coin</Button><form method="dialog"><Button type="submit">Back to the coins</Button></form></>}
    >
      <p>We looked. Nothing was launched through build on poomp with that mint. Check the address, or it is a coin from somewhere else.</p>
    </RouteDialog>
  );
}
