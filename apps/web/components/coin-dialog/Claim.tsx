"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { WalletControl } from "@/components/wallet/WalletControl";
import { PROOF } from "@/lib/copy/dialog";
import { unitsExact } from "@/lib/sol";
import type { OpenClaim } from "@/lib/platform";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { CopyButton } from "./CopyButton";
import { explorerTx, isoStamp } from "./format";
import s from "./dialog.module.css";

type Loaded = { key: string; claims: OpenClaim[] } | { key: string; error: string };
type Row = { state: "working" } | { state: "claimed"; signature: string } | { state: "failed"; reason: string };

/** One claim as a ticket anyone could send for this wallet. The amount is in the quote token's smallest units, as text. */
const ticket = (mint: string, holder: string, c: OpenClaim) => JSON.stringify({ mint, asset: 0, round: c.epochId, index: c.index, holder, amount: c.amount, proof: c.proof });

/**
 * A connected wallet's unclaimed holder rewards for this coin, with a button per round. The keeper also
 * sends these claims on its own, so this is a shortcut: the reward lands in the same wallet either way.
 * Rewards are paid in the coin's quote token (`unit`): SOL on a coin launched here.
 * Each open claim also has "my proof": the claim ticket as text (the coin, the round, the wallet's place in it, the
 * amount and the proof), copied to the clipboard. A holder who keeps it can claim with any tool, without this site
 * or its database. It holds nothing secret: every part of it is public.
 */
export function Claim({ mint, unit, decimals }: { mint: string; unit: string; decimals: number }) {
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
      const result = await claimReward({ mint, epochId: c.epochId, index: c.index, amount: c.amount, proof: c.proof }, signer);
      setRows((r) => ({ ...r, [c.epochId]: result.ok ? { state: "claimed", signature: result.signature } : { state: "failed", reason: result.reason } }));
    } catch {
      setRows((r) => ({ ...r, [c.epochId]: { state: "failed", reason: "The claim stopped with an error this page did not expect. Nothing was confirmed." } }));
    }
  };

  return (
    <section className={s.stack} aria-label="Your holder rewards">
      <p className={s.faint}>the keeper sends these too. this is the impatient button</p>
      {!wallet.address ? (
        <div className={s.connect}>
          <p>Connect a wallet to see what it can claim from this coin&apos;s open reward rounds.</p>
          <WalletControl variant="panel" />
        </div>
      ) : !mine ? (
        <p className={s.faint} role="status">Reading this wallet&apos;s rewards.</p>
      ) : "error" in mine ? (
        <p className={s.error} role="alert">{mine.error}</p>
      ) : mine.claims.length === 0 ? (
        <p>Nothing to claim for this wallet right now. Rewards go to wallets that held the coin when a round&apos;s snapshot was taken.</p>
      ) : (
        <>
        <p className={s.faint}>{PROOF.why}</p>
        <ul className={s.claims}>
          {mine.claims.map((c) => {
            const row = rows[c.epochId];
            const opens = c.claimStart ? Date.parse(c.claimStart) : 0;
            const early = now !== null && opens > now;
            return (
              <li key={c.epochId} className={s.claimRow}>
                <div>
                  <p className={`${s.claimAmount} nums`}>{unitsExact(Number(c.amount), decimals)} <span className={s.unit}>{unit}</span></p>
                  <p className={s.faint}>
                    Round {c.epochId}.
                    {c.claimStart ? <> Claims open <time dateTime={c.claimStart}>{isoStamp(c.claimStart)}</time> UTC.</> : null}
                    {c.expiresAt ? <> Closes <time dateTime={c.expiresAt}>{isoStamp(c.expiresAt)}</time> UTC.</> : null}
                  </p>
                </div>
                <span className={s.proof}>
                  <span className={s.faint}>{PROOF.label}</span>
                  <CopyButton value={ticket(mint, wallet.address ?? "", c)} label={PROOF.copy(c.epochId)} />
                </span>
                {row?.state === "claimed" ? (
                  <a className={s.textLink} href={explorerTx(row.signature)} target="_blank" rel="noopener noreferrer">Claimed. See the transaction<span className="sr-only"> (opens in a new tab)</span></a>
                ) : (
                  <Button tone="soft" size="s" onClick={() => claim(c)} aria-disabled={row?.state === "working" || early || undefined} disabled={early}>
                    {row?.state === "working" ? "Check your wallet" : early ? "Not open yet" : "Claim"}
                  </Button>
                )}
                {row?.state === "failed" ? <p className={s.error} role="alert">{row.reason}</p> : null}
              </li>
            );
          })}
        </ul>
        </>
      )}
    </section>
  );
}
