import type { Metadata } from "next";
import Link from "next/link";
import { EXAMPLE_COIN, EXAMPLE_EVENTS, TOTAL_SUPPLY, getBoard, totals } from "@/lib/platform";
import { CONFIG } from "@/lib/config";
import { CoinBoard } from "@/components/coin/CoinBoard";
import { CoinTable, type BoardRow } from "@/components/coin/CoinTable";
import { Panel } from "@/components/coin/Panel";
import { RulesKey } from "@/components/coin/RulesBar";
import { count } from "@/components/coin/format";
import { PageTransition } from "@/components/PageTransition";
import ui from "@/components/coin/ui.module.css";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Coins",
  description: CONFIG.cluster
    ? `The board of coins launched through build on poomp on ${CONFIG.cluster}, with each coin's fee rules, lock state and burns.`
    : "The board of coins launched through build on poomp, with each coin's fee rules, lock state and burns. Devnet preview: no coins have launched yet.",
  alternates: { canonical: "/coins" },
};

// Screen question: which coins launched here, and what rules bind each one?
export default async function CoinsPage() {
  const board = await getBoard();
  const rows: BoardRow[] = board.coins.map((coin) => ({ coin, burnedTokens: coin.totals?.burnedTokens ?? 0 }));
  const where = !CONFIG.cluster ? "This is a devnet preview, so nothing is live on mainnet." : CONFIG.cluster === "mainnet-beta" ? "This site is pointed at mainnet." : `This site is pointed at ${CONFIG.cluster}, so nothing here is live on mainnet.`;
  const exampleRow: BoardRow = { coin: EXAMPLE_COIN, burnedTokens: totals(EXAMPLE_EVENTS).burnedTokens };
  const isEmpty = rows.length === 0;

  return (
    <PageTransition>
    <div data-screen className={ui.screen}>
      <header className={ui.titleRow}>
        <div className={ui.titleText}>
          <h1 className={ui.title}>Coins</h1>
          <p className={ui.finding}>
            {board.state === "down"
              ? "The board could not be read just now. The coins are fine, they live on the chain. Our database did not answer."
              : isEmpty
                ? `No coins have launched here yet. ${where}`
                : `${count(rows.length)} ${rows.length === 1 ? "coin" : "coins"} launched through build on poomp${CONFIG.cluster ? ` on ${CONFIG.cluster}` : ""}. Each one is a normal pump.fun coin.`}
          </p>
        </div>
      </header>

      <div className={ui.grid}>
        <div className={`${ui.span8} ${ui.stack}`}>
          <Panel id="board-title" title="Launched coins" note={`${count(rows.length)} so far`}>
            {isEmpty ? (
              <CoinTable
                rows={[]}
                caption="Coins launched through build on poomp. None yet."
                empty={
                  <div className={styles.first}>
                    <p className={styles.firstLine}>{board.state === "down" ? "the board is not answering. we would blame the intern but it is us." : "nothing here yet. the board has never been easier to read."}</p>
                    <p className={ui.muted}>
                      Every coin launched through build on poomp gets a row here: its name and ticker, how its creator fees are split,
                      whether that split is locked, how much its vault has burned, and the day it launched.
                    </p>
                    <div className={styles.firstActions}>
                      <Link className="button" href="/launch">Launch a coin</Link>
                      <Link className={ui.textLink} href={`/coins/${EXAMPLE_COIN.mint}`}>See the example coin page</Link>
                    </div>
                  </div>
                }
              />
            ) : (
              <CoinBoard rows={rows} />
            )}
          </Panel>

          {isEmpty ? (
            <Panel id="example-title" title="What a row will look like" note="Example. This coin does not exist on any chain.">
              <CoinTable rows={[exampleRow]} caption="One example row. This coin does not exist on any chain." />
            </Panel>
          ) : null}
        </div>

        <Panel id="key-title" title="How to read a row" className={`${ui.span4} ${ui.fill}`}>
          <RulesKey />
          <dl className={`${ui.kv} ${styles.facts}`}>
            <div className={ui.kvRow}>
              <dt>Lock</dt>
              <dd>Locked forever: the split cannot change<span className={ui.sub}>otherwise the creator can still change it</span></dd>
            </div>
            <div className={ui.kvRow}>
              <dt>Supply</dt>
              <dd>{count(TOTAL_SUPPLY)}<span className={ui.sub}>fixed by pump.fun for every coin</span></dd>
            </div>
            <div className={ui.kvRow}>
              <dt>Creator fee</dt>
              <dd>0.30% on the bonding curve<span className={ui.sub}>set by pump.fun, paid in SOL</span></dd>
            </div>
            <div className={ui.kvRow}>
              <dt>Platform fee</dt>
              <dd>Fee to confirm</dd>
            </div>
          </dl>
        </Panel>
      </div>
    </div>
    </PageTransition>
  );
}
