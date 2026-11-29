import type { Metadata } from "next";
import { Suspense } from "react";
import { EXAMPLE_COIN, readCoin } from "@/lib/platform";
import { CoinRoute } from "@/components/coin/CoinRoute";

type Props = { params: Promise<{ mint: string }> };

// The example coin is prerendered at build time. A real coin's page is rendered the first time someone asks
// for it and then kept fresh in the background (see the cache lifetimes in lib/platform.ts).
export async function generateStaticParams() {
  return [{ mint: EXAMPLE_COIN.mint }];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { mint } = await params;
  const read = await readCoin(mint);
  if (read.state === "down") return { title: "Coin page not available right now", robots: { index: false } };
  if (read.state === "missing") return { title: "Coin not found", robots: { index: false } };
  const { coin } = read;
  if (coin.isExample) {
    return {
      title: `${coin.name} (${coin.symbol}), example coin`,
      description: "An example coin page: fee rules, vault totals, dev lock and vault activity. This coin does not exist on any chain.",
      robots: { index: false },
    };
  }
  if (coin.noCoin) {
    return {
      title: "A vault with no coin",
      description: "A vault on build on poomp that a launch made before the transaction that creates its coin, which never landed. No coin exists at this address, and the vault is bound to nothing.",
      robots: { index: false },
    };
  }
  return {
    title: `${coin.name} (${coin.symbol})`,
    description: `${coin.name} (${coin.symbol}) on build on poomp: where its creator fees go, what its vault has collected, bought back and burned, and every receipt.`,
  };
}

// A coin's shareable address. The one page (the layout above) is already on screen with home showing; this route
// adds the coin's details dialog on top of it. components/coin/CoinRoute.tsx renders the dialog.
// The mint is read inside <Suspense>: the page behind never waits for it, and an address nobody has asked for
// before streams in instead of failing the prerender.
async function Coin({ params }: Props) {
  const { mint } = await params;
  return <CoinRoute mint={mint} />;
}

export default function CoinPage({ params }: Props) {
  return <Suspense fallback={null}><Coin params={params} /></Suspense>;
}
