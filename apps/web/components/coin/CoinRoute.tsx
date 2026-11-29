import { CoinDialog } from "@/components/coin-dialog/CoinDialog";

/**
 * What /coins/[mint] puts on top of the one page: the coin's details dialog (components/coin-dialog).
 * <RouteDialog> stays its frame, so the URL, Escape, the close button and focus keep working as the shell expects.
 */
export async function CoinRoute({ mint }: { mint: string }) {
  return <CoinDialog mint={mint} />;
}
