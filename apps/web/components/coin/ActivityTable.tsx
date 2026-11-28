import { sol, type Coin, type VaultEvent } from "@/lib/platform-shared";
import { ACTION, count, explorerTx, isoDate, isoTime, newestFirst } from "./format";
import styles from "./ActivityTable.module.css";

const MINUS = "−";

/** What moved, from the vault's side: a plus for what came in, a minus for what went out or was burned. */
function Amount({ event, symbol }: { event: VaultEvent; symbol: string }) {
  const solText = event.lamports === null ? null : `${event.kind === "collect" ? "+" : MINUS}${sol(event.lamports)}`;
  const tokenText = event.tokens === null ? null : count(event.tokens);
  if (event.kind === "burn" && tokenText) return <>{MINUS}{tokenText} <span className={styles.unit}>{symbol}</span></>;
  if (!solText) return <span className={styles.unit}>-</span>;
  return (
    <>
      {solText} <span className={styles.unit}>SOL</span>
      {event.kind === "buyback" && tokenText ? <span className={styles.sub}>bought {tokenText} {symbol}</span> : null}
    </>
  );
}

/** Vault activity, newest first. Below 40em each event is a two-line row: action and amount, then time and receipt. */
export function ActivityTable({ coin, events }: { coin: Coin; events: VaultEvent[] }) {
  const rows = newestFirst(events);
  return (
    <>
    <table className={styles.table}>
      <caption className="sr-only">Vault activity for {coin.name}, newest first</caption>
      <thead>
        <tr>
          <th scope="col">Time, UTC</th>
          <th scope="col">Action</th>
          <th scope="col" className={styles.num}>Amount</th>
          <th scope="col" className={styles.num}>Receipt</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((event) => (
          <tr key={event.key ?? event.signature}>
            <td className={styles.time}>
              <time dateTime={event.at}>{isoDate(event.at)} <span className={styles.clock}>{isoTime(event.at)}</span></time>
            </td>
            <th scope="row" className={styles.action}>{ACTION[event.kind]}</th>
            <td className={`${styles.num} ${styles.amount}`}><Amount event={event} symbol={coin.symbol} /></td>
            <td className={`${styles.num} ${styles.receipt}`}>
              {coin.isExample ? (
                <span className={styles.plain}>{event.signature}</span>
              ) : (
                <a className={styles.link} href={explorerTx(event.signature)} rel="noopener noreferrer" target="_blank" aria-label={`Receipt for ${ACTION[event.kind]} on ${isoDate(event.at)} at ${isoTime(event.at)}, opens Solana Explorer in a new tab`}>
                  {event.signature.slice(0, 4)}…{event.signature.slice(-4)}
                </a>
              )}
            </td>
          </tr>
        ))}
        {rows.length === 0 ? (
          <tr className={styles.emptyRow}>
            <td colSpan={4}>
              <p>No vault activity yet.</p>
              <p className={styles.unit}>The first row appears when the vault collects this coin&apos;s creator fees. Every row after that links to its transaction.</p>
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
      {coin.isExample && rows.length > 0 ? (
        <p className={styles.note}>Example receipts, so there is nothing to open. On a real coin each receipt links to its transaction on Solana Explorer.</p>
      ) : null}
    </>
  );
}
