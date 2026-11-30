"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { ReadyCrank } from "@/lib/chain/crank";
import { CONFIG } from "@/lib/config";
import { POKE } from "@/lib/copy/poke";
import { checkedTime, costLine, pokeLede, pokeMode, pokeRow, type PokeFacts } from "@/lib/crank";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { explorerTx } from "./format";
import s from "./poke.module.css";

// The chain code of this section, loaded when a button is pressed and never with the page. The flag is written out
// in full so the build can see it: with NEXT_PUBLIC_CRANK_ENABLED unset this is null and the import is not in the
// bundle at all. lib/chain/crank.ts refuses on its own as well.
const loadChain = process.env.NEXT_PUBLIC_CRANK_ENABLED === "true" ? () => import("@/lib/chain/crank") : null;

type List =
  | { state: "reading"; wallet: string }
  | { state: "read"; wallet: string; at: number; stallDays: number | null; partial: boolean; items: ReadyCrank[] }
  | { state: "failed"; wallet: string; reason: string };
type RowWork = { state: "working" } | { state: "done"; signature: string } | { state: "gone" } | { state: "failed"; reason: string };

/**
 * "Poke the vault" (F1): a section of a coin's vault tab. Any connected wallet can read which of the vault's steps
 * are ready (collect, buy back and burn, pay out, settle a hold, close an expired claim link and the rest) and send
 * one. The money goes where the vault's rules say; the wallet pays the network fee and is paid nothing, and nothing
 * counts or ranks who pressed. Each row prints the simulated cost before the wallet opens, and a press simulates
 * again first, so a step someone else already sent is answered in a sentence.
 * With the flag off, which is the default, it prints one sentence and draws no button (lib/crank.ts, pokeMode).
 * `unit` and `decimals` are the coin's quote unit as the pop-up prints it; `symbol` is the coin's ticker.
 */
export function Poke({ mint, symbol, unit, decimals }: { mint: string; symbol: string; unit: string; decimals: number }) {
  const titleId = useId();
  const wallet = useWallet();
  const [list, setList] = useState<List | null>(null);
  const [work, setWork] = useState<Record<string, RowWork>>({});
  const focusRow = useRef<string | null>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const mode = pokeMode({ chain: CONFIG.chain, crank: CONFIG.crank && loadChain !== null, wallet: wallet.address });
  // A list is the plan for one wallet: another wallet starts from nothing.
  const mine = list && list.wallet === wallet.address ? list : null;
  const busy = mine?.state === "reading" || Object.values(work).some((w) => w.state === "working");

  // After a step is sent its button is gone: focus goes back to the row it sat in.
  useEffect(() => {
    if (!focusRow.current) return;
    rows.current.get(focusRow.current)?.focus();
    focusRow.current = null;
  });

  const read = async () => {
    const address = wallet.address;
    if (!loadChain || !address || busy) return;
    setList({ state: "reading", wallet: address });
    setWork({});
    try {
      const { readCranks } = await loadChain();
      const result = await readCranks(mint, address);
      setList(result.ok ? { state: "read", wallet: address, at: result.at, stallDays: result.stallDays, partial: result.partial, items: result.items } : { state: "failed", wallet: address, reason: result.reason });
    } catch {
      setList({ state: "failed", wallet: address, reason: POKE.readFailed });
    }
  };

  const send = async (item: ReadyCrank) => {
    const signer = getSigner();
    if (!loadChain || !signer || busy) return;
    setWork((w) => ({ ...w, [item.id]: { state: "working" } }));
    let next: RowWork;
    try {
      const { sendCrank } = await loadChain();
      const result = await sendCrank(item, signer);
      next = result.ok ? { state: "done", signature: result.signature } : result.reason === POKE.notReady ? { state: "gone" } : { state: "failed", reason: result.reason };
    } catch {
      next = { state: "failed", reason: POKE.unexpected };
    }
    if (next.state !== "failed") focusRow.current = item.id;
    setWork((w) => ({ ...w, [item.id]: next }));
  };

  const facts: PokeFacts = { unit, decimals, symbol, stallDays: mine?.state === "read" ? mine.stallDays : null };
  const items = mine?.state === "read" ? mine.items : [];
  const anySent = Object.values(work).some((w) => w.state === "done");
  const status = mine?.state === "read" ? (items.length === 0 ? POKE.nothing(checkedTime(mine.at)) : POKE.checked(checkedTime(mine.at))) : null;

  return (
    <section className={s.poke} aria-labelledby={titleId} data-poke={mode}>
      <p className={`hand ${s.note}`} aria-hidden="true">{POKE.note}</p>
      <h4 id={titleId} className={s.title}>{POKE.title}</h4>
      <p className={s.lede}>{pokeLede(mode)}</p>
      {mode === "no-wallet" ? <p className={s.line}>{POKE.noWallet}</p> : null}
      {mode === "ready" ? (
        <>
          <div className={s.bar}>
            <Button tone="soft" size="s" onClick={read} aria-disabled={busy || undefined}>{mine?.state === "reading" ? POKE.reading : mine ? POKE.readAgain : POKE.read}</Button>
            <p className={s.status} role="status" aria-live="polite">{status}</p>
          </div>
          {mine?.state === "failed" ? <p className={s.error} role="alert">{mine.reason}</p> : null}
          {mine?.state === "read" && mine.partial ? <p className={s.line}>{POKE.partial}</p> : null}
          {items.length > 0 ? (
            <ul className={s.rows}>
              {items.map((item) => {
                const row = pokeRow(item.step, facts);
                const did = work[item.id];
                const gone = !item.ready || did?.state === "gone";
                return (
                  <li key={item.id} className={s.row} tabIndex={-1} data-kind={item.step.kind} ref={(el) => { if (el) rows.current.set(item.id, el); else rows.current.delete(item.id); }}>
                    <div className={s.text}>
                      <p className={s.label}>{row.label}</p>
                      <p className={s.small}>{row.sub}</p>
                      {row.notes.map((note) => <p key={note} className={s.small}>{note}</p>)}
                      {did?.state === "done" ? null : <p className={s.small}>{gone ? POKE.notReady : costLine(item.step.kind, item.payerDelta)}</p>}
                    </div>
                    {did?.state === "done" ? (
                      <p className={s.sent}>
                        {POKE.sent}
                        <a className={s.link} href={explorerTx(did.signature)} target="_blank" rel="noopener noreferrer">{POKE.receipt}<span className="sr-only">{POKE.newTab}</span></a>
                      </p>
                    ) : gone ? null : (
                      <Button size="s" onClick={() => send(item)} aria-label={did?.state === "working" ? undefined : POKE.sendNamed(row.label)} aria-disabled={busy || undefined}>
                        {did?.state === "working" ? POKE.working : POKE.send}
                      </Button>
                    )}
                    {did?.state === "failed" ? <p className={s.error} role="alert">{did.reason}</p> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {anySent ? <p className={s.line}>{POKE.stale}</p> : null}
        </>
      ) : null}
    </section>
  );
}
