"use client";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { Button } from "@/components/ui/Button";
import { WalletControl } from "@/components/wallet/WalletControl";
import { CONFIG } from "@/lib/config";
import { ACT, HELD } from "@/lib/copy/actions";
import { short } from "@/lib/platform-shared";
import { captureClaimLink, claimLinkFor, claimLinkStore, claimState, clockStore, forgetClaimLink, type HeldShareFacts } from "@/lib/vault-actions";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { explorerTx, isoStamp } from "./format";
import s from "./actions.module.css";

type Work = { state: "idle" } | { state: "working" } | { state: "done"; signature: string; wallet: string; slot: number } | { state: "failed"; reason: string } | { state: "forgotten"; slot: number };

/**
 * A team share held for a claim link (F7): the box a visitor sees after opening `/coins/<mint>#claim-<slot>-<secret>`.
 * On mount the fragment is read once, kept in this tab's memory and taken out of the address bar with
 * history.replaceState (lib/vault-actions.ts, captureClaimLink). It is never stored, and there is no way to show it
 * again: the visitor keeps their own copy.
 * The box prints the connected wallet in full above the one button, because the claim sets that wallet once and for
 * good. The press loads the chain code, checks the share on the chain, and signs with the wallet and the link's key.
 *
 * Mount it either once per coin with no `slot` (it then answers to whatever slot the link names), or next to each
 * held team row with that row's `slot`. Renders nothing in a browser that did not open a claim link, and on a build
 * with no chain. `share` (the indexer's status and deadline) and `shareOfPayout` (like "25%") only add detail.
 */
export function HeldShareClaim({ mint, slot, share = null, shareOfPayout }: { mint: string; slot?: number; share?: HeldShareFacts | null; shareOfPayout?: string }) {
  const wallet = useWallet();
  const held = useSyncExternalStore(claimLinkStore.subscribe, claimLinkStore.getSnapshot, claimLinkStore.getServerSnapshot);
  const now = useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getServerSnapshot);
  const [work, setWork] = useState<Work>({ state: "idle" });
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (CONFIG.chain) captureClaimLink(mint, window.location, window.history);
  }, [mint]);

  const link = claimLinkFor(held, mint, slot);
  const finished = work.state === "done" || work.state === "forgotten";
  if (!CONFIG.chain || now === null || (!link && !finished)) return null;
  if (link?.kind === "broken") return <p className={s.error} role="alert">{HELD.broken}</p>;

  const state = claimState(share, now);
  const claim = async () => {
    const signer = getSigner();
    if (!signer || !link || link.kind !== "link" || work.state === "working") return;
    setWork({ state: "working" });
    try {
      const { claimHeldShare } = await import("@/lib/chain/vault-actions");
      const result = await claimHeldShare({ mint, slot: link.slot, secret: link.secret }, signer);
      if (result.ok) {
        // The link is spent: nothing keeps its secret a moment longer than the claim needed it.
        setWork({ state: "done", signature: result.signature, wallet: signer.address, slot: link.slot });
        forgetClaimLink();
      } else setWork({ state: "failed", reason: result.reason });
    } catch {
      setWork({ state: "failed", reason: ACT.unexpected });
    }
  };
  // The box's buttons go once the link is forgotten: focus goes to the box's title. Not while a claim is with the wallet.
  const forget = (event: MouseEvent<HTMLButtonElement>) => {
    if (work.state === "working") return;
    if (document.activeElement === event.currentTarget) title.current?.focus();
    setWork({ state: "forgotten", slot: link?.kind === "link" ? link.slot : slot ?? 0 });
    forgetClaimLink();
  };
  const busy = work.state === "working";
  const shownSlot = work.state === "done" || work.state === "forgotten" ? work.slot : link?.kind === "link" ? link.slot : slot ?? 0;

  return (
    <section className={s.box} aria-labelledby={titleId}>
      <h3 ref={title} className="title" id={titleId} tabIndex={-1}>{HELD.title(shownSlot + 1)}</h3>
      <div className={s.status} role="status" aria-live="polite">
        {work.state === "done" ? (
          <div className={s.row}>
            <p className={s.text}>{HELD.done(short(work.wallet))}</p>
            <a className={s.link} href={explorerTx(work.signature)} target="_blank" rel="noopener noreferrer">{ACT.seeTx}<span className="sr-only">{ACT.newTab}</span></a>
          </div>
        ) : work.state === "forgotten" ? (
          <p className={s.row}>{HELD.forgotten}</p>
        ) : null}
      </div>
      {finished ? null : state === "used" ? (
        <p className={s.row}>{HELD.used}</p>
      ) : state === "expired" ? (
        <p className={s.row}>{share?.deadline ? HELD.expired(isoStamp(share.deadline)) : HELD.expiredPlain}</p>
      ) : (
        <>
          <div className={s.text}>
            <p>{shareOfPayout ? HELD.ledeShare(shareOfPayout) : HELD.lede}</p>
            <p className={s.strong}>{HELD.warn}</p>
            {share?.deadline ? <p className={s.small}>{HELD.deadline(isoStamp(share.deadline))}</p> : null}
            <p className={s.small}>{HELD.gone}</p>
          </div>
          {!wallet.address ? (
            <div className={s.row}>
              <p className={s.text}>{HELD.connect}</p>
              <WalletControl variant="panel" />
            </div>
          ) : (
            <div className={s.row}>
              <div className={s.text}>
                <p className={s.small}>{HELD.payTo}</p>
                <p className={s.wallet}>{wallet.address}</p>
              </div>
              <div className={s.buttons}>
                <Button tone="soft" size="s" onClick={claim} aria-disabled={busy || undefined}>{busy ? ACT.working : HELD.claim}</Button>
              </div>
            </div>
          )}
        </>
      )}
      {finished ? null : (
        <div className={s.buttons}>
          <Button tone="ghost" size="s" onClick={forget} aria-disabled={busy || undefined}>{HELD.forget}</Button>
        </div>
      )}
      {work.state === "failed" ? <p className={s.error} role="alert">{work.reason}</p> : null}
    </section>
  );
}
