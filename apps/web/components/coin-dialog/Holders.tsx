"use client";
import { useEffect, useId, useState } from "react";
import { Disclosure } from "@/components/ui/Disclosure";
import { HOLDERS, LOOKUP } from "@/lib/copy/holders";
import { earlyFilePath, epochFilePath, holdersView, parseWindowFile, walletEarly, walletSentence, type CoinHolders, type WindowFile } from "@/lib/holders";
import { useWallet } from "@/lib/wallet/useWallet";
import s from "./dialog.module.css";
import h from "./holders.module.css";

/**
 * Who holds a coin, as the keeper last measured it: a section of the vault tab. Every figure is a measurement; with
 * none the section says "Not measured yet." and prints no figure. `holders` is null when the read failed or the coin
 * has no row; `isExample` is the made-up example coin, which has no holders to measure.
 * On a coin whose launch set an early window, a connected wallet is looked up in the coin's published window file.
 */
export function Holders({ mint, holders, isExample }: { mint: string; holders: CoinHolders | null; isExample: boolean }) {
  const titleId = useId();
  const view = holdersView(holders, isExample);
  const files = !isExample && holders ? { window: holders.windowFile, round: holders.latestRound } : null;
  return (
    <section className={h.holders} aria-labelledby={titleId} data-holders={view.state}>
      <h4 id={titleId} className={h.title}>{HOLDERS.title}</h4>
      <p className={view.state === "measured" ? s.faint : undefined}>{view.line}</p>
      {view.state === "measured" ? (
        <>
          <dl className={`${s.kv} ${h.rows}`}>
            {view.rows.map((row) => (
              <div key={row.key} className={`${s.kvRow} ${h.row}`} data-row={row.key}>
                <dt>{row.label}</dt>
                <dd className="nums">{row.value}</dd>
              </div>
            ))}
          </dl>
          <Disclosure summary={HOLDERS.howLabel} className={h.how}><p>{HOLDERS.how}</p></Disclosure>
        </>
      ) : null}
      {files && (files.window || files.round) ? (
        <p className={h.files}>
          <span className={s.faint}>{HOLDERS.filesLabel}</span>
          {files.window ? <a className={s.textLink} href={earlyFilePath(mint)} target="_blank" rel="noopener noreferrer">{HOLDERS.windowFile}<span className="sr-only">{HOLDERS.newTab}</span></a> : null}
          {files.round ? <a className={s.textLink} href={epochFilePath(mint, files.round.asset, files.round.epochId)} target="_blank" rel="noopener noreferrer">{HOLDERS.roundFile(files.round.epochId)}<span className="sr-only">{HOLDERS.newTab}</span></a> : null}
        </p>
      ) : null}
      {!isExample && holders && holders.windowSlots > 0 ? <WalletWindow mint={mint} windowSlots={holders.windowSlots} published={holders.windowFile} /> : null}
    </section>
  );
}

type Read = { mint: string; file: WindowFile } | { mint: string; failed: true };

/** The connected wallet against the coin's published window file. The file is read once per coin, in the browser, and only when a wallet is connected. */
function WalletWindow({ mint, windowSlots, published }: { mint: string; windowSlots: number; published: boolean }) {
  const wallet = useWallet();
  const [read, setRead] = useState<Read | null>(null);
  const address = wallet.address;
  const have = read && read.mint === mint ? read : null;
  const wanted = Boolean(address) && published && !have;

  useEffect(() => {
    if (!wanted) return;
    const stop = new AbortController();
    fetch(earlyFilePath(mint), { signal: stop.signal })
      .then(async (r) => {
        const answer = r.ok ? ((await r.json()) as { body?: unknown }) : null;
        const file = answer && typeof answer.body === "string" ? parseWindowFile(answer.body) : null;
        setRead(file ? { mint, file } : { mint, failed: true });
      })
      .catch((e: unknown) => { if (!(e instanceof DOMException && e.name === "AbortError")) setRead({ mint, failed: true }); });
    return () => stop.abort();
  }, [wanted, mint]);

  const line = !address ? LOOKUP.connect
    : !published ? LOOKUP.notPublished
    : !have ? LOOKUP.reading
    : "failed" in have ? LOOKUP.failed
    : walletSentence(walletEarly(have.file, address, windowSlots));
  const failed = Boolean(address && have && "failed" in have);
  return (
    <div className={h.lookup}>
      <p className={s.strong}>{LOOKUP.label}</p>
      <p role={failed ? "alert" : "status"} className={failed ? s.error : undefined}>{line}</p>
      <p className={s.faint}>{LOOKUP.trust}</p>
    </div>
  );
}
