"use client";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import { CONFIG } from "@/lib/config";
import { ACT, DEV } from "@/lib/copy/actions";
import { clockStore, devReleaseView, type DevLockFacts } from "@/lib/vault-actions";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { explorerTx } from "./format";
import s from "./actions.module.css";

type Work = { state: "idle" } | { state: "working" } | { state: "done"; signature: string } | { state: "failed"; reason: string };

/**
 * "release unlocked tokens" on the dev lock tab (F6). Anyone may send it and the tokens only ever go to the creator's
 * wallet, so every connected wallet is offered it once the cliff is behind the lock; the keeper sends the same step on
 * its own. Renders nothing before that, without a wallet, and on a build with no chain (lib/vault-actions.ts,
 * devReleaseView). The press reads the vault, works out what has unlocked, and refuses in a sentence when that is
 * nothing. `lock` takes the coin's own dev lock value as it is; the extra fields only sharpen when the button shows.
 */
export function DevRelease({ mint, lock }: { mint: string; lock: DevLockFacts | null }) {
  const wallet = useWallet();
  const now = useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getServerSnapshot);
  const [work, setWork] = useState<Work>({ state: "idle" });
  if (now === null) return null;
  const view = devReleaseView({ lock, wallet: wallet.address, nowMs: now, live: CONFIG.chain });
  if (!view.show && work.state !== "done") return null;

  const release = async () => {
    const signer = getSigner();
    if (!signer || work.state === "working") return;
    setWork({ state: "working" });
    try {
      const { releaseDevTokens } = await import("@/lib/chain/vault-actions");
      const result = await releaseDevTokens(mint, signer);
      setWork(result.ok ? { state: "done", signature: result.signature } : { state: "failed", reason: result.reason });
    } catch {
      setWork({ state: "failed", reason: ACT.unexpected });
    }
  };
  const busy = work.state === "working";

  return (
    <section className={s.plain} aria-label={DEV.label}>
      <div className={s.row}>
        <div className={s.status} role="status" aria-live="polite">
          {work.state === "done" ? <p>{DEV.done}</p> : null}
        </div>
        {work.state === "done" ? (
          <a className={s.link} href={explorerTx(work.signature)} target="_blank" rel="noopener noreferrer">{ACT.seeTx}<span className="sr-only">{ACT.newTab}</span></a>
        ) : (
          <>
            <div className={s.text}>
              <p className={s.small}>{DEV.lede}</p>
              <p className={s.small}>{DEV.rent}</p>
            </div>
            <div className={s.buttons}>
              <Button tone="soft" size="s" onClick={release} aria-disabled={busy || undefined}>{busy ? ACT.working : DEV.button}</Button>
            </div>
          </>
        )}
        {work.state === "failed" ? <p className={s.error} role="alert">{work.reason}</p> : null}
      </div>
    </section>
  );
}
