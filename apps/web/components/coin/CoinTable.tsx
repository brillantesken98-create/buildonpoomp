import Link from "next/link";
import type { ReactNode } from "react";
import type { Coin } from "@/lib/platform-shared";
import { count, isoDate, splitText, supplyShare } from "./format";
import { LockPill, Pill } from "./Panel";
import { RulesBar } from "./RulesBar";
import styles from "./CoinTable.module.css";

export type BoardRow = { coin: Coin; burnedTokens: number };

/** The board's table. Below 40em each coin becomes a two-line row: name and burned, then rules, lock and date. */
export function CoinTable({ rows, caption, empty }: { rows: BoardRow[]; caption: string; empty?: ReactNode }) {
  return (
    <table className={styles.table}>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Coin</th>
          <th scope="col">Rules: burn / holders / creator, %</th>
          <th scope="col">Lock</th>
          <th scope="col" className={styles.num}>Burned</th>
          <th scope="col" className={styles.num}>Launched, UTC</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ coin, burnedTokens }) => (
          <tr key={coin.mint}>
            <th scope="row" className={styles.coin}>
              {/* Always a path on this site's own metadata host: the 96 px still the server made at upload, never the full picture. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {coin.thumbUrl ?? coin.imageUrl ? <img className={styles.pic} src={coin.thumbUrl ?? coin.imageUrl ?? undefined} alt="" width={32} height={32} loading="lazy" decoding="async" /> : null}
              <Link className={styles.name} href={`/coins/${coin.mint}`}>{coin.name}</Link>
              <span className={styles.ticker}>{coin.symbol}</span>
              {coin.isExample ? <Pill tone="warning">Example</Pill> : null}
            </th>
            <td className={styles.rules}>
              <RulesBar rules={coin.rules} />
              <span className={styles.split}>{splitText(coin.rules)}</span>
            </td>
            <td className={styles.lock}><LockPill locked={coin.rules.locked} /></td>
            <td className={`${styles.num} ${styles.burned}`}>
              <span className={styles.phoneLabel}>Burned </span>
              {count(burnedTokens)} <span className={styles.unit}>{coin.symbol}</span>
              <span className={styles.sub}>{supplyShare(burnedTokens)} of supply</span>
            </td>
            <td className={`${styles.num} ${styles.date}`}>
              <span className={styles.phoneLabel}>Launched </span>
              <time dateTime={coin.createdAt}>{isoDate(coin.createdAt)}</time>
            </td>
          </tr>
        ))}
        {rows.length === 0 && empty ? (
          <tr className={styles.emptyRow}><td colSpan={5}>{empty}</td></tr>
        ) : null}
      </tbody>
    </table>
  );
}
