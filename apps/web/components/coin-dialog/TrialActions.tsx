"use client";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog, type DialogHandle } from "@/components/ui/Dialog";
import { CONFIG } from "@/lib/config";
import { ACT, HOLD } from "@/lib/copy/actions";
import { HOLD_COLLECT_WINDOW_DAYS, clockStore, holdView, type HoldButton, type HoldFacts } from "@/lib/vault-actions";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { explorerTx, isoStamp, quoteAmount } from "./format";
import s from "./actions.module.css";

type Work = { state: "idle" } | { state: "working"; what: HoldButton } | { state: "done"; what: HoldButton; signature: string } | { state: "failed"; reason: string };
const DONE: Record<HoldButton, string> = { collect: HOLD.doneCollect, walk: HOLD.doneWalk, settle: HOLD.doneSettle };

/**
 * The buttons of a held fee share (F5, "hold my fee share first"), next to the hold's own lines on the rules tab.
 *   The wallet that launched the coin: "collect the held fees" once the hold is over and until the collect window
 *   closes, and "walk away" at any time before that, behind a second press in a confirm pop-up.
 *   Any wallet: "settle the hold" once the window has closed and nothing has settled it yet.
 * Renders nothing for everyone else, on a coin with no hold, and on a build with no chain. Which buttons show comes
 * from lib/vault-actions.ts (holdView); the press reads the vault again before anything is built, and the chain code
 * loads only then.
 */
export function TrialActions({ mint, authority, hold, unit = "SOL", decimals = 9 }: { mint: string; authority: string; hold: HoldFacts | null; unit?: string; decimals?: number }) {
  const wallet = useWallet();
  const now = useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getServerSnapshot);
  const [work, setWork] = useState<Work>({ state: "idle" });
  const confirm = useRef<DialogHandle>(null);
  const titleId = useId();
  if (now === null) return null;
  const view = holdView({ hold, authority, wallet: wallet.address, nowMs: now, live: CONFIG.chain });
  if (view.buttons.length === 0 && work.state !== "done") return null;

  const send = async (what: HoldButton) => {
    const signer = getSigner();
    if (!signer || work.state === "working") return;
    setWork({ state: "working", what });
    try {
      const { collectHold, settleHold, walkAwayFromHold } = await import("@/lib/chain/vault-actions");
      const result = await (what === "collect" ? collectHold(mint, signer) : what === "walk" ? walkAwayFromHold(mint, signer) : settleHold(mint, signer));
      setWork(result.ok ? { state: "done", what, signature: result.signature } : { state: "failed", reason: result.reason });
    } catch {
      setWork({ state: "failed", reason: ACT.unexpected });
    }
  };
  const busy = work.state === "working";
  const label = (what: HoldButton, words: string) => (busy && work.what === what ? ACT.working : words);
  const settling = view.buttons.includes("settle");
  const held = hold?.heldUnits !== undefined ? HOLD.heldSoFar(quoteAmount(hold.heldUnits, decimals), unit) : null;

  return (
    <section className={s.box} aria-labelledby={titleId}>
      <h3 className="title" id={titleId}>{work.state === "done" ? HOLD.titleDone : settling ? HOLD.titleLapsed : HOLD.title}</h3>
      {work.state === "done" || settling ? null : <p className={`hand ${s.note}`} aria-hidden="true">{HOLD.note}</p>}
      <div className={s.status} role="status" aria-live="polite">
        {work.state === "done" ? (
          <div className={s.row}>
            <p className={s.text}>{DONE[work.what]}</p>
            <a className={s.link} href={explorerTx(work.signature)} target="_blank" rel="noopener noreferrer">{ACT.seeTx}<span className="sr-only">{ACT.newTab}</span></a>
          </div>
        ) : null}
      </div>
      {work.state === "done" ? null : settling ? (
        <div className={s.row}>
          <div className={s.text}>
            <p>{HOLD.lapsed(isoStamp(view.collectBy ?? now))}</p>
            <p className={s.small}>{HOLD.settleHint}</p>
          </div>
          <div className={s.buttons}>
            <Button tone="soft" size="s" onClick={() => send("settle")} aria-disabled={busy || undefined}>{label("settle", HOLD.settle)}</Button>
          </div>
        </div>
      ) : (
        <>
          <div className={s.row}>
            <div className={s.text}>
              <p>{view.phase === "commit-window" ? HOLD.window(isoStamp(view.collectBy ?? now)) : HOLD.running(isoStamp(view.endsAt ?? now), HOLD_COLLECT_WINDOW_DAYS)}</p>
              {held ? <p className={`${s.strong} nums`}>{held}</p> : null}
              {view.buttons.includes("collect") ? <p className={s.small}>{HOLD.collectHint}</p> : null}
            </div>
            {view.buttons.includes("collect") ? (
              <div className={s.buttons}>
                <Button tone="soft" size="s" onClick={() => send("collect")} aria-disabled={busy || undefined}>{label("collect", HOLD.collect)}</Button>
              </div>
            ) : null}
          </div>
          <div className={s.row}>
            <div className={s.text}>
              <p className={s.small}>{HOLD.walkHint}</p>
              <p className={s.small}>{HOLD.lostKey(HOLD_COLLECT_WINDOW_DAYS)}</p>
            </div>
            <div className={s.buttons}>
              <Button tone="ghost" size="s" onClick={(event) => { if (!busy) confirm.current?.open(event); }} aria-disabled={busy || undefined}>{label("walk", HOLD.walk)}</Button>
            </div>
          </div>
        </>
      )}
      {work.state === "failed" ? <p className={s.error} role="alert">{work.reason}</p> : null}
      <Dialog
        ref={confirm} size="s" title={HOLD.confirmTitle}
        footer={
          <>
            <Button tone="soft" onClick={() => confirm.current?.close()}>{HOLD.confirmNo}</Button>
            <Button onClick={() => { confirm.current?.close(); void send("walk"); }}>{HOLD.confirmYes}</Button>
          </>
        }
      >
        <div className={s.confirm}>
          <p>{HOLD.confirmBody}</p>
          {held ? <p className={`${s.strong} nums`}>{held}</p> : null}
        </div>
      </Dialog>
    </section>
  );
}
