import Link from "next/link";
import { EXAMPLE_COIN } from "@/lib/platform-shared";
import ui from "@/components/coin/ui.module.css";

export default function CoinNotFound() {
  return (
    <div data-screen className={ui.screen}>
      <header className={ui.titleRow}>
        <div className={ui.titleText}>
          <h1 className={ui.title}>No coin at that address</h1>
          <p className={ui.finding}>We looked. Nothing was launched through build on poomp with that mint. Check the address, or it is a coin from somewhere else.</p>
        </div>
      </header>
      <div className={ui.titleActions}>
        <Link className="button" href="/coins">Back to the board</Link>
        <Link className={ui.textLink} href={`/coins/${EXAMPLE_COIN.mint}`}>See the example coin page</Link>
      </div>
    </div>
  );
}
