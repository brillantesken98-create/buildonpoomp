"use client";
import { useEffect, useState } from "react";
import { solExact } from "@/lib/sol";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { explorerTx } from "./format";
import { Panel } from "./Panel";
import ui from "./ui.module.css";
import styles from "./ClaimPanel.module.css";

type Found = { key: string; lamports: number | null };
type Work = { state: "idle" } | { state: "working"; what: "retry" | "refund" } | { state: "done"; what: "retry" | "refund"; signature: string } | { state: "failed"; reason: string };

/**
 * A two-transaction launch can stop half way: the coin and vault exist and the dev buy's SOL sits in the vault.
 * Only the launching wallet can move it. The launch form shows the two buttons for that, but a reload loses them,
 * so they also live here: whenever the launching wallet is connected on its coin's page and the vault (read from
 * the chain, not from our database) still holds a deposit. Shows nothing at all otherwise.
 */
export function DevBuyRecovery({ mint, launcher, className }: { mint: string; launcher: string; className?: string }) {
  const wallet = useWallet();
  const mine = wallet.address === launcher;
  const key = mine ? `${mint}:${wallet.address}` : null;
  const [found, setFound] = useState<Found | null>(null);
  const [work, setWork] = useState<Work>({ state: "idle" });

  useEffect(() => {
    if (!key || !wallet.address) return;
    let live = true;
    const address = wallet.address;
    import("@/lib/chain/launch")
      .then(({ pendingDevBuy }) => pendingDevBuy(mint, address))
      .then((pending) => { if (live) setFound({ key, lamports: pending?.lamports ?? null }); })
      // If the chain cannot be read there is nothing true to show; the form's own box and a reload both still work.
      .catch(() => { if (live) setFound({ key, lamports: null }); });
    return () => { live = false; };
  }, [key, mint, wallet.address]);

  const waiting = found && found.key === key ? found.lamports : null;
  if (!mine || (waiting === null && work.state !== "done")) return null;

  const settle = async (what: "retry" | "refund") => {
    const signer = getSigner();
    if (!signer || work.state === "working") return;
    setWork({ state: "working", what });
    try {
      const { retryDevBuy, cancelDevBuy } = await import("@/lib/chain/launch");
      const result = await (what === "retry" ? retryDevBuy(mint, signer) : cancelDevBuy(mint, signer));
      setWork(result.ok ? { state: "done", what, signature: result.signature } : { state: "failed", reason: result.reason });
    } catch {
      setWork({ state: "failed", reason: "That stopped with an error this page did not expect. Nothing new was confirmed." });
    }
  };
  const busy = work.state === "working";

  return (
    <Panel id="devbuy-recovery-title" title="Your dev buy is waiting" note="the launch got half way. this is the other half" className={className}>
      <div role="status" aria-live="polite">
        {work.state === "done" ? (
          <div className={styles.row}>
            <p>{work.what === "retry" ? "The dev buy went through and what it bought is locked." : "The dev buy was cancelled and its deposit is back in your wallet."}</p>
            <a className={ui.textLink} href={explorerTx(work.signature)} target="_blank" rel="noopener noreferrer">See the transaction<span className="sr-only"> (opens in a new tab)</span></a>
          </div>
        ) : (
          <div className={styles.row}>
            <div>
              <p className={styles.amount}>{solExact(waiting ?? 0)} <span className={ui.unit}>SOL</span></p>
              <p className={ui.muted}>Sitting in this coin&apos;s vault for a dev buy that did not happen. Only this wallet can move it. Buy at the current price, or take it back.</p>
            </div>
            <div className={styles.actions}>
              <button type="button" className={`button ${styles.go}`} data-tone="quiet" onClick={() => settle("retry")} aria-disabled={busy || undefined}>{busy && work.what === "retry" ? "Check your wallet" : "Try the dev buy again"}</button>
              <button type="button" className={`button ${styles.go}`} data-tone="quiet" onClick={() => settle("refund")} aria-disabled={busy || undefined}>{busy && work.what === "refund" ? "Check your wallet" : "Take the deposit back"}</button>
            </div>
            {work.state === "failed" ? <p className={styles.error} role="alert">{work.reason}</p> : null}
          </div>
        )}
      </div>
    </Panel>
  );
}
