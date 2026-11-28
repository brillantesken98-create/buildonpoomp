import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EXAMPLE_COIN, TOKEN_DECIMALS, TOTAL_SUPPLY, pct, readCoin, sol, totals } from "@/lib/platform";
import { CONFIG } from "@/lib/config";
import { ClaimPanel } from "@/components/coin/ClaimPanel";
import { DevBuyRecovery } from "@/components/coin/DevBuyRecovery";
import { ActivityTable } from "@/components/coin/ActivityTable";
import { BurnChart } from "@/components/coin/BurnChart";
import { CopyButton } from "@/components/coin/CopyButton";
import { DevLock } from "@/components/coin/DevLock";
import { LockPill, Panel } from "@/components/coin/Panel";
import { RulesBar, RulesLegend } from "@/components/coin/RulesBar";
import { CLUSTER_NAME, PUMP_SITE_HAS_COIN, count, explorerAddress, explorerName, isoStamp, pumpCoinUrl, supplyShare } from "@/components/coin/format";
import { PageTransition } from "@/components/PageTransition";
import ui from "@/components/coin/ui.module.css";
import styles from "./page.module.css";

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
  return {
    title: `${coin.name} (${coin.symbol})`,
    description: `${coin.name} (${coin.symbol}) on build on poomp: where its creator fees go, what its vault has collected, bought back and burned, and every receipt.`,
  };
}

// Screen question: what has this coin's vault done with its creator fees?
export default async function CoinPage({ params }: Props) {
  const { mint } = await params;
  const read = await readCoin(mint);
  if (read.state === "missing") notFound();
  if (read.state === "down") {
    return (
      <div data-screen className={ui.screen}>
        <header className={ui.titleRow}>
          <div className={ui.titleText}>
            <h1 className={ui.title}>This page could not be read just now</h1>
            <p className={ui.finding}>Our database did not answer, so there is nothing true to show here. The coin, if it exists, is fine: it lives on the chain. Reload in a moment.</p>
          </div>
        </header>
      </div>
    );
  }

  const { coin, events } = read;
  // A real coin's totals are the vault's own lifetime counters; the example coin's are summed from its example events.
  const sums = coin.totals ?? totals(events);
  const boughtTokens = coin.totals?.boughtTokens ?? events.filter((e) => e.kind === "buyback").reduce((a, e) => a + (e.tokens ?? 0), 0);

  return (
    <PageTransition>
    <div data-screen className={ui.screen}>
      {coin.isExample ? <p className={ui.notice}>Example coin: this coin does not exist on any chain</p> : null}

      <header className={ui.titleRow}>
        <div className={ui.titleText}>
          <h1 className={ui.title}>
            {/* Only ever a path on this site's own metadata host, re-encoded by the server at upload. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {coin.thumbUrl ?? coin.imageUrl ? <img className={styles.pic} src={coin.thumbUrl ?? coin.imageUrl ?? undefined} alt="" width={40} height={40} /> : null}
            {coin.name}<span className={ui.ticker}>{coin.symbol}</span>
          </h1>
          <p className={ui.finding}>
            {sums.burnedTokens > 0 ? (
              <><strong>{count(sums.burnedTokens)} {coin.symbol} burned</strong> so far, {supplyShare(sums.burnedTokens)} of the fixed supply.</>
            ) : sums.collectedLamports > 0 ? (
              <><strong>{sol(sums.collectedLamports)} SOL collected</strong> by the vault. Nothing burned yet.</>
            ) : (
              "The vault has not collected any creator fees yet."
            )}
          </p>
        </div>
        {coin.isExample ? null : (
          <div className={ui.titleActions}>
            {PUMP_SITE_HAS_COIN ? (
              <a className={ui.textLink} href={pumpCoinUrl(coin.mint)} target="_blank" rel="noopener noreferrer">
                View on pump.fun<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : (
              <p className={ui.muted}>On {CLUSTER_NAME}. pump.fun&apos;s own site lists mainnet coins only, so there is no pump.fun page to link.</p>
            )}
            <a className={ui.textLink} href={explorerAddress(coin.mint)} target="_blank" rel="noopener noreferrer">
              View on explorer<span className="sr-only"> (opens {explorerName} in a new tab)</span>
            </a>
          </div>
        )}
      </header>

      <div className={ui.grid}>
        <section className={`${ui.panel} ${ui.span12}`} aria-labelledby="totals-title">
          <div className={ui.panelHead}>
            <h2 className={ui.panelTitle} id="totals-title">Vault totals</h2>
            <p className={ui.panelNote}>{coin.totals ? "The vault's own lifetime counters" : "Summed from the activity below"}</p>
          </div>
          <dl className={styles.totals}>
            <div className={styles.lead}>
              <dt>Tokens burned</dt>
              <dd>{count(sums.burnedTokens)} <span className={`${ui.unit} ${styles.kUnit}`}>{coin.symbol}</span><span className={`${ui.sub} ${styles.kSub}`}>{supplyShare(sums.burnedTokens)} of the fixed {count(TOTAL_SUPPLY)} supply</span></dd>
            </div>
            <div>
              <dt>Collected</dt>
              <dd>{sol(sums.collectedLamports)} <span className={`${ui.unit} ${styles.kUnit}`}>SOL</span><span className={`${ui.sub} ${styles.kSub}`}>creator fees into the vault</span></dd>
            </div>
            <div>
              <dt>Spent on buybacks</dt>
              <dd>{sol(sums.boughtBackLamports)} <span className={`${ui.unit} ${styles.kUnit}`}>SOL</span><span className={`${ui.sub} ${styles.kSub}`}>bought {count(boughtTokens)} {coin.symbol}</span></dd>
            </div>
            <div>
              <dt>To holders</dt>
              <dd>{sol(sums.toHoldersLamports)} <span className={`${ui.unit} ${styles.kUnit}`}>SOL</span><span className={`${ui.sub} ${styles.kSub}`}>{coin.totals ? "pro rata rewards, claimed so far" : "pro rata rewards"}</span></dd>
            </div>
            <div>
              <dt>To creator</dt>
              <dd>{sol(sums.toCreatorLamports)} <span className={`${ui.unit} ${styles.kUnit}`}>SOL</span><span className={`${ui.sub} ${styles.kSub}`}>creator payout</span></dd>
            </div>
          </dl>
        </section>

        <Panel id="rules-title" title="Where the creator fees go" note={<LockPill locked={coin.rules.locked} />} className={ui.span7}>
          <RulesBar rules={coin.rules} size="large" />
          <p className={styles.lockLine}>
            {coin.rules.locked
              ? "This split is locked forever. It cannot be changed."
              : "This split is not locked. The creator can still change it."}
          </p>
          <RulesLegend rules={coin.rules} />
          <dl className={`${ui.kv} ${styles.after}`}>
            <div className={ui.kvRow}>
              <dt>Platform fee</dt>
              <dd>{coin.platformFeeBps === null ? "Fee to confirm" : <>{pct(coin.platformFeeBps)}<span className={ui.sub}>of creator fees, before the split</span></>}</dd>
            </div>
            <div className={ui.kvRow}>
              <dt>Creator fee rate</dt>
              <dd>0.30% on the bonding curve<span className={ui.sub}>set by pump.fun, paid in SOL</span></dd>
            </div>
          </dl>
        </Panel>

        <Panel id="coin-title" title="The coin" className={`${ui.span5} ${ui.fill}`}>
          <p className={styles.about}>{coin.description}</p>
          <dl className={`${ui.kv} ${styles.after}`}>
            <div className={`${ui.kvRow} ${styles.mintRow}`}>
              <dt>Mint</dt>
              <dd><span className={styles.address}>{coin.mint}</span><CopyButton value={coin.mint} label={`Copy the mint address of ${coin.name}`} /></dd>
            </div>
            <div className={ui.kvRow}>
              <dt>Launcher</dt>
              <dd><span className={styles.address}>{coin.launcher}</span></dd>
            </div>
            <div className={ui.kvRow}>
              <dt>Launched</dt>
              <dd><time dateTime={coin.createdAt}>{isoStamp(coin.createdAt)}</time> <span className={ui.unit}>UTC</span></dd>
            </div>
            <div className={ui.kvRow}>
              <dt>Supply</dt>
              <dd>{count(TOTAL_SUPPLY)}<span className={ui.sub}>fixed by pump.fun, {TOKEN_DECIMALS} decimals</span></dd>
            </div>
            <div className={ui.kvRow}>
              <dt>Stage</dt>
              <dd>{coin.graduated ? "Graduated to PumpSwap" : "On the bonding curve"}</dd>
            </div>
            <div className={ui.kvRow}>
              <dt>After graduation</dt>
              <dd>0.95% down to 0.05%<span className={ui.sub}>creator fee on PumpSwap, falling as market cap grows</span></dd>
            </div>
          </dl>
        </Panel>

        {coin.isExample || !CONFIG.chain ? null : <DevBuyRecovery mint={coin.mint} launcher={coin.launcher} className={ui.span12} />}
        {coin.isExample || !CONFIG.chain ? null : <ClaimPanel mint={coin.mint} className={ui.span12} />}

        <Panel id="activity-title" title="Vault activity" note={events.length === 1 ? "1 event" : `${count(events.length)} ${coin.totals ? "newest " : ""}events, newest first`} className={ui.span7}>
          <ActivityTable coin={coin} events={events} />
        </Panel>

        <div className={`${ui.span5} ${ui.stack} ${ui.level}`}>
          <BurnChart coin={coin} events={events} />
          <Panel id="devlock-title" title="Dev lock">
            <DevLock lock={coin.devLock} symbol={coin.symbol} />
          </Panel>
        </div>
      </div>
    </div>
    </PageTransition>
  );
}
