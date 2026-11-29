"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { Recovery } from "@/lib/chain/launch";
import { unitsExact } from "@/lib/sol";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { explorerTx } from "./format";
import s from "./dialog.module.css";

type Found = { key: string; recovery: Recovery | null };
type Work = { state: "idle" } | { state: "working"; what: "retry" | "refund" } | { state: "done"; what: "retry" | "refund"; signature: string } | { state: "failed"; reason: string };

/**
 * Money a launch left in a vault that only the launching wallet can move (lib/chain/launch.ts, vaultRecovery), read
 * from the chain and not from our database. Two cases:
 *   a launch in two transactions stopped between them: the vault exists, the coin was never created, and the vault
 *   is not bound. The launch form can finish it while its page is open; after a reload the one way out is to close
 *   the vault, which returns everything, and that button lives here.
 *   a bound vault still holds a dev buy deposit (a launch made another way): buy at the current price, or take it back.
 * Shows nothing at all unless the launching wallet is connected on its own vault and one of the two is true.
 */
export function DevBuyRecovery({ mint, launcher }: { mint: string; launcher: string }) {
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
      .then(({ vaultRecovery }) => vaultRecovery(mint, address))
      .then((recovery) => { if (live) setFound({ key, recovery }); })
      // If the chain cannot be read there is nothing true to show; the form's own box and a reload both still work.
      .catch(() => { if (live) setFound({ key, recovery: null }); });
    return () => { live = false; };
  }, [key, mint, wallet.address]);

  const waiting = found && found.key === key ? found.recovery : null;
  if (!mine || (!waiting && work.state !== "done")) return null;
  const unbound = waiting?.kind === "unbound";

  const settle = async (what: "retry" | "refund") => {
    const signer = getSigner();
    if (!signer || !waiting || work.state === "working") return;
    setWork({ state: "working", what });
    try {
      const { retryDevBuy, cancelDevBuy, closeUnboundVault } = await import("@/lib/chain/launch");
      const result = await (what === "retry" ? retryDevBuy(mint, signer) : waiting.kind === "unbound" ? closeUnboundVault(mint, signer) : cancelDevBuy(mint, signer));
      setWork(result.ok ? { state: "done", what, signature: result.signature } : { state: "failed", reason: result.reason });
    } catch {
      setWork({ state: "failed", reason: "That stopped with an error this page did not expect. Nothing new was confirmed." });
    }
  };
  const busy = work.state === "working";
  const amount = waiting ? <>{unitsExact(waiting.amount, waiting.decimals)} <span className={s.unit}>{waiting.unit}</span></> : null;

  return (
    <section className={s.recovery} aria-labelledby="devbuy-recovery-title">
      <h3 className="title" id="devbuy-recovery-title">{work.state === "done" ? "Settled" : unbound ? "This launch stopped half way" : "Your dev buy is waiting"}</h3>
      {work.state === "done" ? null : <p className={s.faint}>{unbound ? "the vault got made. the coin did not" : "the buy did not happen. the deposit is still here"}</p>}
      <div role="status" aria-live="polite">
        {work.state === "done" ? (
          <div className={s.claimRow}>
            <p>{work.what === "retry" ? "The dev buy went through and what it bought is locked." : waiting?.kind === "dev-buy" ? "The dev buy was cancelled and its deposit is back in your wallet." : "The vault is closed and what the launch put in it is back in your wallet."}</p>
            <a className={s.textLink} href={explorerTx(work.signature)} target="_blank" rel="noopener noreferrer">See the transaction<span className="sr-only"> (opens in a new tab)</span></a>
          </div>
        ) : unbound ? (
          <div className={s.claimRow}>
            <div>
              {waiting.amount > 0 ? <p className={`${s.claimAmount} nums`}>{amount}</p> : null}
              <p className={s.faint}>
                No coin was created, so this vault is bound to nothing and enforces nothing.
                {waiting.amount > 0 ? " The amount above is the dev buy deposit sitting in it." : ""} Only this wallet can close it. Closing returns everything the launch put in: {waiting.amount > 0 ? "the deposit, " : ""}the vault&apos;s rent and the inbox reserve.
              </p>
            </div>
            <div className={s.actions}>
              <Button tone="soft" size="s" onClick={() => settle("refund")} aria-disabled={busy || undefined}>{busy ? "Check your wallet" : "Close the vault and take it back"}</Button>
            </div>
            {work.state === "failed" ? <p className={s.error} role="alert">{work.reason}</p> : null}
          </div>
        ) : waiting ? (
          <div className={s.claimRow}>
            <div>
              <p className={`${s.claimAmount} nums`}>{amount}</p>
              <p className={s.faint}>Sitting in this coin&apos;s vault for a dev buy that did not happen. Only this wallet can move it. {waiting.canRefund ? "Buy at the current price, or take it back." : "It can be spent on the buy at the current price. It cannot be taken back, because this vault releases dev tokens to eligible holders at milestones."}</p>
            </div>
            <div className={s.actions}>
              <Button tone="soft" size="s" onClick={() => settle("retry")} aria-disabled={busy || undefined}>{busy && work.what === "retry" ? "Check your wallet" : "Try the dev buy again"}</Button>
              {waiting.canRefund ? <Button tone="soft" size="s" onClick={() => settle("refund")} aria-disabled={busy || undefined}>{busy && work.what === "refund" ? "Check your wallet" : "Take the deposit back"}</Button> : null}
            </div>
            {work.state === "failed" ? <p className={s.error} role="alert">{work.reason}</p> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
