"use client";
import { useEffect, useState } from "react";
import { WalletControl } from "@/components/wallet/WalletControl";
import { solExact } from "@/lib/sol";
import type { OpenClaim } from "@/lib/platform";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { explorerTx, isoStamp } from "./format";
import { Panel } from "./Panel";
import ui from "./ui.module.css";
import styles from "./ClaimPanel.module.css";

type Loaded = { key: string; claims: OpenClaim[] } | { key: string; error: string };
type Row = { state: "working" } | { state: "claimed"; signature: string } | { state: "failed"; reason: string };

/**
 * A connected wallet's unclaimed holder rewards for this coin, with a button per epoch. The keeper also
 * sends these claims on its own, so this is a shortcut: the reward lands in the same wallet either way.
 */
export function ClaimPanel({ mint, className }: { mint: string; className?: string }) {
  const wallet = useWallet();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [now, setNow] = useState<number | null>(null);
  const key = wallet.address ? `${mint}:${wallet.address}` : null;

  useEffect(() => {
    if (!key || !wallet.address) return;
    const stop = new AbortController();
    fetch(`/api/claims?mint=${mint}&holder=${wallet.address}`, { signal: stop.signal, cache: "no-store" })
      .then(async (r) => {
        const body = (await r.json()) as { claims?: OpenClaim[]; error?: string };
        setNow(Date.now());
        setLoaded(r.ok && body.claims ? { key, claims: body.claims } : { key, error: body.error ?? "The rewards could not be read." });
      })
      .catch((e: unknown) => { if (!(e instanceof DOMException && e.name === "AbortError")) setLoaded({ key, error: "The rewards could not be read. Check your connection and reload." }); });
    return () => stop.abort();
  }, [key, mint, wallet.address]);

  const mine = loaded && loaded.key === key ? loaded : null;

  const claim = async (c: OpenClaim) => {
    const signer = getSigner();
    if (!signer || rows[c.epochId]?.state === "working") return;
    setRows((r) => ({ ...r, [c.epochId]: { state: "working" } }));
    try {
      const { claimReward } = await import("@/lib/chain/launch");
      const result = await claimReward({ mint, epochId: c.epochId, index: c.index, amountLamports: c.amountLamports, proof: c.proof }, signer);
      setRows((r) => ({ ...r, [c.epochId]: result.ok ? { state: "claimed", signature: result.signature } : { state: "failed", reason: result.reason } }));
    } catch {
      setRows((r) => ({ ...r, [c.epochId]: { state: "failed", reason: "The claim stopped with an error this page did not expect. Nothing was confirmed." } }));
    }
  };

  return (
    <Panel id="claims-title" title="Your holder rewards" note="the keeper sends these too. this is the impatient button" className={className}>
      {!wallet.address ? (
        <div className={styles.connect}>
          <p className={ui.muted}>Connect a wallet to see what it can claim from this coin&apos;s open reward epochs.</p>
          <WalletControl variant="panel" />
        </div>
      ) : !mine ? (
        <p className={ui.muted} role="status">Reading this wallet&apos;s rewards.</p>
      ) : "error" in mine ? (
        <p className={styles.error} role="alert">{mine.error}</p>
      ) : mine.claims.length === 0 ? (
        <p className={ui.muted}>Nothing to claim for this wallet right now. Rewards go to wallets that held the coin when an epoch&apos;s snapshot was taken.</p>
      ) : (
        <ul className={styles.list}>
          {mine.claims.map((c) => {
            const row = rows[c.epochId];
            const opens = c.claimStart ? Date.parse(c.claimStart) : 0;
            const early = now !== null && opens > now;
            return (
              <li key={c.epochId} className={styles.row}>
                <div>
                  <p className={styles.amount}>{solExact(Number(c.amountLamports))} <span className={ui.unit}>SOL</span></p>
                  <p className={ui.muted}>
                    Epoch {c.epochId}.
                    {c.claimStart ? <> Claims open <time dateTime={c.claimStart}>{isoStamp(c.claimStart)}</time> UTC.</> : null}
                    {c.expiresAt ? <> Closes <time dateTime={c.expiresAt}>{isoStamp(c.expiresAt)}</time> UTC.</> : null}
                  </p>
                </div>
                {row?.state === "claimed" ? (
                  <a className={ui.textLink} href={explorerTx(row.signature)} target="_blank" rel="noopener noreferrer">Claimed. See the transaction<span className="sr-only"> (opens in a new tab)</span></a>
                ) : (
                  <button type="button" className={`button ${styles.go}`} data-tone="quiet" onClick={() => claim(c)} aria-disabled={row?.state === "working" || early || undefined} disabled={early}>
                    {row?.state === "working" ? "Check your wallet" : early ? "Not open yet" : "Claim"}
                  </button>
                )}
                {row?.state === "failed" ? <p className={styles.error} role="alert">{row.reason}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
