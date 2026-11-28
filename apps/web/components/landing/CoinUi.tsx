// Interface fragments for the landing page. Every one is built from EXAMPLE_COIN and says so.
import type { ReactNode } from "react";
import Link from "next/link";
import { EXAMPLE_COIN, EXAMPLE_EVENTS, TOKEN_DECIMALS, TOTAL_SUPPLY, pct, short, sol, totals } from "@/lib/platform-shared";
import ui from "./CoinUi.module.css";

const coin = EXAMPLE_COIN;
const sums = totals(EXAMPLE_EVENTS);
const count = (n: number) => n.toLocaleString("en-US");
const days = (seconds: number) => `${Math.round(seconds / 86400)} days`;
const stamp = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

export const SPLIT = [
  { key: "burn", label: "Buyback and burn", bps: coin.rules.buybackBurnBps, lamports: sums.boughtBackLamports },
  { key: "holders", label: "Holder rewards", bps: coin.rules.holderRewardsBps, lamports: sums.toHoldersLamports },
  { key: "creator", label: "Creator payout", bps: coin.rules.creatorPayoutBps, lamports: sums.toCreatorLamports },
] as const;

function Frag({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div data-ui className={ui.frag}>
      <div className={ui.top}>
        <p className={ui.title}>{title}</p>
        <span className={ui.pill} data-tone="warning">Example</span>
      </div>
      {children}
    </div>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className={ui.rows}>
      {rows.map(([k, v]) => (
        <div key={k} className={ui.row}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SplitBar() {
  return (
    <div className={ui.bar} aria-hidden="true">
      {SPLIT.map((s) => <span key={s.key} data-part={s.key} style={{ flexGrow: s.bps }} />)}
    </div>
  );
}

const SLOTS = 4;

/** The coins board as the launchpad's front page: the example coin, then the honest empty state. */
export function Board() {
  return (
    <div data-ui className={`${ui.frag} ${ui.board}`}>
      <div className={ui.top}>
        <p className={ui.title}>Coins</p>
        <span className={ui.pill}>0 launched</span>
      </div>
      <Link className={ui.coin} href={`/coins/${coin.mint}`}>
        <span className={ui.identity}>
          <span className={ui.avatar} aria-hidden="true">B</span>
          <span><span className={ui.name}>{coin.name}</span><span className={ui.sub}>{coin.symbol}</span></span>
        </span>
        <span className={ui.pill} data-tone="warning">Example</span>
        <span className={ui.split}>
          <SplitBar />
          <span className={ui.sub}>Fee split {SPLIT.map((s) => s.bps / 100).join(" / ")}</span>
        </span>
        <span className={ui.collected}>
          <span className={ui.name}>{sol(sums.collectedLamports)} SOL</span>
          <span className={ui.sub}>Rules locked</span>
        </span>
      </Link>
      <ul className={ui.slots}>
        {Array.from({ length: SLOTS }, (_, n) => <li key={n} className={ui.slot}>Empty slot</li>)}
      </ul>
      <p className={ui.note}>No coins have launched yet. The one above is an example and is not on any chain.</p>
    </div>
  );
}

/** Where the collected fees went, by bucket. */
export function VaultBuckets() {
  return (
    <Frag title="Vault">
      <div>
        <p className={ui.label}>Creator fees collected</p>
        <p className={ui.kpi}>{sol(sums.collectedLamports)} SOL</p>
      </div>
      <SplitBar />
      <table className={ui.table}>
        <thead>
          <tr><th scope="col">Bucket</th><th scope="col" data-num>Share</th><th scope="col" data-num>Paid out</th></tr>
        </thead>
        <tbody>
          {SPLIT.map((s) => (
            <tr key={s.key}>
              <th scope="row"><span className={ui.key} data-part={s.key} aria-hidden="true" />{s.label}</th>
              <td data-num>{pct(s.bps)}</td>
              <td data-num>{sol(s.lamports)} SOL</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Frag>
  );
}

/** One buyback and burn, as a receipt. */
export function BurnReceipt() {
  const burns = EXAMPLE_EVENTS.filter((e) => e.kind === "burn");
  const buys = EXAMPLE_EVENTS.filter((e) => e.kind === "buyback");
  const burn = burns[burns.length - 1];
  const buy = buys[buys.length - 1];
  return (
    <Frag title="Receipt">
      <div>
        <p className={ui.label}>Buyback and burn</p>
        <p className={ui.kpi}>{count(burn.tokens ?? 0)} {coin.symbol}</p>
      </div>
      <Rows rows={[
        ["Spent", `${sol(buy.lamports ?? 0)} SOL`],
        ["Bought", `${count(buy.tokens ?? 0)} ${coin.symbol}`],
        ["Burned", `${count(burn.tokens ?? 0)} ${coin.symbol}`],
        ["Supply after", count(TOTAL_SUPPLY - sums.burnedTokens)],
        ["When", stamp(burn.at)],
        ["Transaction", burn.signature],
      ]} />
    </Frag>
  );
}

/** The rules a creator picks at launch. */
export function RulesPanel() {
  return (
    <Frag title="Rules">
      <SplitBar />
      <Rows rows={[
        ...SPLIT.map((s): [string, ReactNode] => [s.label, pct(s.bps)]),
        ["Rules", <span key="lock" className={ui.pill} data-tone="positive">{coin.rules.locked ? "Locked forever" : "Editable"}</span>],
        ["Platform fee", coin.platformFeeBps === null ? "Fee to confirm" : pct(coin.platformFeeBps)],
      ]} />
    </Frag>
  );
}

/** The coin as pump.fun sees it. */
export function ListingPanel() {
  return (
    <Frag title="On pump.fun">
      <div className={ui.identity}>
        <span className={ui.avatar} aria-hidden="true">B</span>
        <span><span className={ui.name}>{coin.name}</span><span className={ui.sub}>{coin.symbol}</span></span>
      </div>
      <Rows rows={[
        ["Created by", "pump.fun's program"],
        ["Listed on pump.fun", "Yes"],
        ["Traded on pump.fun", "Yes"],
        ["Supply", count(TOTAL_SUPPLY)],
        ["Decimals", String(TOKEN_DECIMALS)],
        ["Mint", short(coin.mint)],
      ]} />
    </Frag>
  );
}

/** The locked dev buy and its vesting. */
export function DevLockPanel() {
  const lock = coin.devLock;
  if (!lock) return null;
  return (
    <Frag title="Dev lock">
      <div>
        <p className={ui.label}>Locked in the vault</p>
        <p className={ui.kpi}>{count(lock.tokens)} {coin.symbol}</p>
      </div>
      <div className={ui.meter} aria-hidden="true"><span /></div>
      <Rows rows={[
        ["Share of supply", `${((lock.tokens / TOTAL_SUPPLY) * 100).toFixed(2)}%`],
        ["Cliff", days(lock.cliffSeconds)],
        ["Vesting", days(lock.vestSeconds)],
        ["Started", lock.startedAt.slice(0, 10)],
        ["Unlocked at start", `0 ${coin.symbol}`],
      ]} />
    </Frag>
  );
}
