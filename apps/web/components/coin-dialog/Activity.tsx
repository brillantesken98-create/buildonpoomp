import type { Coin, VaultEvent } from "@/lib/platform-shared";
import { ACTION, count, explorerTx, isoDate, isoTime, newestFirst, quoteAmount, type ActivityKind } from "./format";
import type { Round } from "./rounds";
import s from "./dialog.module.css";

const MINUS = "−";

type Row = { key: string; kind: ActivityKind; at: string; signature: string; lamports: number | null; tokens: number | null; holders?: number };

/** The vault's events and the rounds it posted, as one list, oldest first (the table turns it over). */
export function activityRows(events: VaultEvent[], rounds: Round[]): Row[] {
  const rows: Row[] = events.map((e, i) => ({ key: e.key ?? `${e.signature}-${e.kind}-${i}`, kind: e.kind, at: e.at, signature: e.signature, lamports: e.lamports, tokens: e.tokens }));
  for (const r of rounds) rows.push({ key: `round-${r.epochId}`, kind: "round_posted", at: r.at, signature: r.signature, lamports: r.lamports, tokens: null, holders: r.holders });
  return rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * What moved, from the vault's side: a plus for what came in, a minus for what went out or was burned. Money is in
 * the coin's quote token (`unit`, with its decimals): SOL on a SOL coin, never SOL by habit on any other.
 */
function Amount({ row, symbol, unit, decimals }: { row: Row; symbol: string; unit: string; decimals: number }) {
  const tokenText = row.tokens === null ? null : count(row.tokens);
  if (row.kind === "burn" && tokenText) return <>{MINUS}{tokenText} <span className={s.unit}>{symbol}</span></>;
  if (row.lamports === null) return <span className={s.unit}>-</span>;
  if (row.kind === "round_posted") {
    return (
      <>
        {quoteAmount(row.lamports, decimals)} <span className={s.unit}>{unit}</span>
        <span className={s.sub}>set aside for {count(row.holders ?? 0)} {row.holders === 1 ? "holder" : "holders"} to claim</span>
      </>
    );
  }
  return (
    <>
      {row.kind === "collect" ? "+" : MINUS}{quoteAmount(row.lamports, decimals)} <span className={s.unit}>{unit}</span>
      {row.kind === "buyback" && tokenText ? <span className={s.sub}>bought {tokenText} {symbol}</span> : null}
    </>
  );
}

/** How many rows show before "show all": the latest few say what the vault has been doing; the rest are one tap away. */
const FIRST_ROWS = 3;

/** Vault activity, newest first. On a phone each row is two lines: action and amount, then time and receipt.
 *  The latest three rows show; a checkbox (no script needed) shows the rest. */
export function Activity({ coin, rows }: { coin: Coin; rows: Row[] }) {
  const list = newestFirst(rows);
  return (
    <div className={s.activity}>
      <table className={s.table}>
        <caption className="sr-only">Vault activity for {coin.name}, newest first</caption>
        <thead>
          <tr>
            <th scope="col">Time, UTC</th>
            <th scope="col">Action</th>
            <th scope="col" className={s.num}>Amount</th>
            <th scope="col" className={s.num}>Receipt</th>
          </tr>
        </thead>
        <tbody>
          {list.map((row, i) => (
            <tr key={row.key} data-more={i >= FIRST_ROWS ? "" : undefined}>
              <td className={s.time}>
                <time dateTime={row.at}>{isoDate(row.at)} <span className={s.clock}>{isoTime(row.at)}</span></time>
              </td>
              <th scope="row" className={s.action}>{ACTION[row.kind]}</th>
              <td className={`${s.num} ${s.amount} nums`}><Amount row={row} symbol={coin.symbol} unit={coin.quote.unit} decimals={coin.quote.decimals} /></td>
              <td className={`${s.num} ${s.receipt}`}>
                {coin.isExample ? (
                  <span className={s.plain}>{row.signature}</span>
                ) : (
                  <a className={s.receiptLink} href={explorerTx(row.signature)} rel="noopener noreferrer" target="_blank" aria-label={`Receipt for ${ACTION[row.kind]} on ${isoDate(row.at)} at ${isoTime(row.at)}, opens Solana Explorer in a new tab`}>
                    {row.signature.slice(0, 4)}…{row.signature.slice(-4)}
                  </a>
                )}
              </td>
            </tr>
          ))}
          {list.length === 0 ? (
            <tr className={s.emptyRow}>
              <td colSpan={4}>
                <p>No vault activity yet.</p>
                <p className={s.unit}>The first row appears when the vault collects this coin&apos;s creator fees. Every row after that links to its transaction.</p>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {list.length > FIRST_ROWS ? (
        <label className={s.more}>
          <input type="checkbox" className={s.moreInput} />
          <span className={s.moreOff}>show all {list.length}</span>
          <span className={s.moreOn}>show the latest {FIRST_ROWS}</span>
        </label>
      ) : null}
      {coin.isExample && list.length > 0 ? (
        <p className={s.tableNote}>Example receipts, so there is nothing to open. On a real coin each receipt links to its transaction on Solana Explorer.</p>
      ) : null}
    </div>
  );
}
