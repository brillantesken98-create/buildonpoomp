"use client";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { CONFIG } from "@/lib/config";
import { FINE, differenceView, type Disclosure, type SayContext } from "@/lib/disclosure";
import f from "./fineprint.module.css";

type Line = { key: string; label: string; page: string; chain: string };
type Work = { state: "idle" } | { state: "reading" } | { state: "same"; slot: number } | { state: "differs"; lines: Line[] } | { state: "failed"; reason: string };

/**
 * "Check it against the chain" (F2): rereads the coin's whole fine print from the RPC in the visitor's own browser
 * and lists every line on which the page differs. The chain code loads only when the button is pressed. Nothing is
 * signed and no wallet is asked for. The result is announced (a live region), and when lines differ each one is
 * printed twice: as this page had it and as the chain has it. The chain is right.
 */
export function CheckChain({ page, symbol, unit }: { page: Disclosure; symbol: string | null; unit: string }) {
  const [work, setWork] = useState<Work>({ state: "idle" });
  const busy = work.state === "reading";

  const check = async () => {
    if (busy) return;
    setWork({ state: "reading" });
    try {
      const { checkDisclosure } = await import("@/lib/chain/disclosure");
      const result = await checkDisclosure(page);
      if (!result.ok) return setWork({ state: "failed", reason: result.why === "no-vault" ? FINE.noVault : FINE.checkFailed });
      if (result.differences.length === 0) return setWork({ state: "same", slot: result.slot });
      const ctx: SayContext = { symbol, unit, crank: CONFIG.crank };
      setWork({ state: "differs", lines: result.differences.map((d) => ({ key: d.code, ...differenceView(d.code, page, result.chain, ctx) })) });
    } catch {
      setWork({ state: "failed", reason: FINE.checkFailed });
    }
  };

  return (
    <div className={f.check} data-check={work.state}>
      <div className={f.checkRow}>
        <Button tone="soft" size="s" onClick={check} aria-disabled={busy || undefined}>{FINE.check}</Button>
        <p className={f.small}>{FINE.checkHint}</p>
      </div>
      <div className={f.status} role="status" aria-live="polite">
        {work.state === "reading" ? <p>{FINE.checking}</p> : null}
        {work.state === "same" ? <p className={f.result}>{FINE.matches(work.slot)}</p> : null}
        {work.state === "differs" ? <p className={f.result}>{FINE.differs(work.lines.length)}</p> : null}
        {work.state === "failed" ? <p className={f.failed}>{work.reason}</p> : null}
      </div>
      {work.state === "differs" ? (
        <ul className={f.diffs}>
          {work.lines.map((line) => (
            <li key={line.key} className={f.diff} data-line={line.key}>
              <p className={f.small}>{line.label}</p>
              <p><span className={f.label}>{FINE.pageSays}:</span> {line.page}</p>
              <p><span className={f.label}>{FINE.chainSays}:</span> {line.chain}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
