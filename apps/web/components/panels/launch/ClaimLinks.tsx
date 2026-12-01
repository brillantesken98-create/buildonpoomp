"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { usePanel } from "@/components/shell/PanelSwitcher";
import { CheckIcon, CopyIcon } from "@/components/ui/icons";
import ui from "@/components/ui/ui.module.css";
import { CLAIM_BOX } from "@/lib/copy/form";
import s from "./launch.module.css";

/** One held team share's claim link. `slot` is the share's place in the team, from 0. `link` carries the secret after its "#". */
export type ClaimLinkShown = { slot: number; link: string };

/**
 * The claim links of a launch the network has just confirmed, one per held team share. They exist in this page's
 * memory and nowhere else: this box never writes one to storage, to the address bar or to a server, and once it is
 * closed they are dropped. So it cannot be closed (not by Escape, not by a press outside it, and it has no close
 * button) until every link has its tick, and leaving the page first asks once more.
 */
export function ClaimLinks({ links, onSaved }: { links: ClaimLinkShown[]; onSaved: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [copied, setCopied] = useState<{ slot: number; ok: boolean } | null>(null);
  const all = links.length > 0 && links.every((l) => ticked.has(l.slot));
  const allNow = useRef(all);
  useEffect(() => { allNow.current = all; });

  useEffect(() => {
    const dialog = el.current;
    if (dialog && links.length > 0 && !dialog.open) dialog.showModal();
  }, [links.length]);
  // Back, forward or a typed hash would hide the launch panel with this box still modal inside it, and the page
  // behind a modal takes no click, tap or Tab. While a link is unsaved the box cannot close, so the panel comes back.
  const { current, go } = usePanel();
  useEffect(() => {
    if (links.length > 0 && !all && current !== "launch") go("launch");
  }, [links.length, all, current, go]);
  // Closing the tab or reloading would lose links that were never saved: the browser asks first.
  useEffect(() => {
    if (links.length === 0 || all) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = CLAIM_BOX.leave; };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [links.length, all]);

  if (links.length === 0) return null;
  const copy = async (slot: number, link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied({ slot, ok: true });
    } catch {
      setCopied({ slot, ok: false });
    }
  };
  return (
    <dialog
      ref={el} className={`${ui.dialog} ${s.claimBox}`} data-size="s" data-field="paper" aria-labelledby={titleId} data-claim-links={links.length}
      onCancel={(e) => { if (!allNow.current) e.preventDefault(); }}
      // A browser may still close it (a second Escape): it comes straight back until every link is ticked.
      onClose={() => { if (allNow.current) onSaved(); else el.current?.showModal(); }}
    >
      <div className={ui.dialogBox} data-field="paper">
        <header className={ui.dialogHead}>
          <div>
            <h2 id={titleId} tabIndex={-1} className={ui.dialogTitle}>{CLAIM_BOX.title}</h2>
            <p className={ui.dialogLede}>{CLAIM_BOX.lede}</p>
          </div>
        </header>
        <div className={ui.dialogBody}>
          <div className={s.claimList}>
            {links.map(({ slot, link }) => (
              <section className={s.claimItem} key={slot} aria-label={CLAIM_BOX.heading(slot + 1)}>
                <h3 className={s.moreHead}>{CLAIM_BOX.heading(slot + 1)}</h3>
                <input
                  className={s.claimLink} type="text" readOnly value={link} aria-label={CLAIM_BOX.heading(slot + 1)} onFocus={(e) => e.currentTarget.select()}
                  autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} data-claim-link={slot}
                />
                <p className={s.claimSave}>{CLAIM_BOX.save}</p>
                <p className={s.say}>{CLAIM_BOX.who}</p>
                <div className={s.claimActs}>
                  <Button tone="soft" size="s" icon={<CopyIcon />} onClick={() => copy(slot, link)}>{copied?.slot === slot ? (copied.ok ? CLAIM_BOX.copied : CLAIM_BOX.copyFailed) : CLAIM_BOX.copy}</Button>
                  <Switch
                    id={`launch-claim-saved-${slot}`} label={CLAIM_BOX.tick} checked={ticked.has(slot)}
                    onChange={(e) => setTicked((was) => { const next = new Set(was); if (e.target.checked) next.add(slot); else next.delete(slot); return next; })}
                  />
                </div>
              </section>
            ))}
          </div>
          <p className="sr-only" role="status">{copied ? (copied.ok ? CLAIM_BOX.copiedSaid : CLAIM_BOX.copyFailedSaid) : ""}</p>
        </div>
        <footer className={ui.dialogFoot}>
          <p className={s.footHint} id="launch-claim-hint">{all ? "" : CLAIM_BOX.wait}</p>
          <Button icon={<CheckIcon />} disabled={!all} aria-describedby="launch-claim-hint" onClick={() => el.current?.close()}>{CLAIM_BOX.done}</Button>
        </footer>
      </div>
    </dialog>
  );
}
