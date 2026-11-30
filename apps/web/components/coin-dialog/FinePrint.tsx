import { useId } from "react";
import { Disclosure as Fold } from "@/components/ui/Disclosure";
import { CONFIG } from "@/lib/config";
import { FINE, disclosurePath, panelView, stampOf, type Disclosure, type GroupId, type Panel, type SayContext } from "@/lib/disclosure";
import { CheckChain } from "./CheckChain";
import { CopyButton } from "./CopyButton";
import { explorerAddress, explorerName } from "./format";
import f from "./fineprint.module.css";

/** Open from the start: what is enforced, what can still change, and what the coin is not. That last group is never folded away on first view. */
const OPEN: readonly GroupId[] = ["enforced", "creator_can", "rights"];

/** The lines of one group, or its keys. Shared with the launch review's group. */
export function FinePrintLines({ panel, id }: { panel: Panel; id: GroupId }) {
  const group = panel.groups.find((g) => g.id === id);
  if (!group) return null;
  return (
    <>
      {group.lines.length > 0 ? (
        <ul className={f.lines}>
          {group.lines.map((line) => <li key={line.key} className={f.line} data-line={line.key}>{line.text}</li>)}
        </ul>
      ) : null}
      {id === "keys" ? (
        <>
          <p className={f.small}>{FINE.keysNote}</p>
          {panel.keys.some((k) => k.role === "admin") ? null : <p className={f.small}>{FINE.noKeys}</p>}
          {panel.keys.length > 0 ? (
            <dl className={f.keys}>
              {panel.keys.map((k) => (
                <div key={k.key} className={f.key} data-line={k.key}>
                  <dt>{k.name}</dt>
                  <dd>
                    {k.address ? (
                      <div className={f.addressRow}>
                        <span className={f.address}>{k.address}</span>
                        <CopyButton value={k.address} label={FINE.copyLabel(k.name)} />
                        <a className={f.link} href={explorerAddress(k.address)} target="_blank" rel="noopener noreferrer" title={explorerName}>{FINE.explorer}<span className="sr-only">{FINE.newTab}</span></a>
                      </div>
                    ) : null}
                    <p className={f.kind}>{k.kind}</p>
                    {k.sameAs ? <p>{k.sameAs}</p> : null}
                    {k.can.length > 0 && k.cannot ? <p className={f.label}>{FINE.can}:</p> : null}
                    {k.can.length > 0 ? (
                      <ul className={f.does}>
                        {k.can.map((line) => <li key={line}>{line}</li>)}
                      </ul>
                    ) : null}
                    {k.cannot ? <p><span className={f.label}>{FINE.cannot}:</span> {k.cannot}</p> : null}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </>
      ) : null}
      {id === "rights" ? <p className={`hand ${f.note}`} aria-hidden="true">{FINE.rightsNote}</p> : null}
    </>
  );
}

/**
 * A coin's fine print tab (F2): what the vault program enforces for this coin as it is right now, what the creator
 * can still change, what needs a press, what depends on our operator and its keys, what is pump.fun's, and what the
 * coin is not. Every line is a sentence of lib/disclosure.ts for a code @bop/sdk worked out; nothing is typed here.
 * `disclosure` is null when the read failed: the tab then says so and prints no line.
 * No hooks beyond an id and no script needed: every group is a native <details> and all seven are in the HTML.
 */
export function FinePrint({ disclosure, isExample = false, symbol, unit }: { disclosure: Disclosure | null; isExample?: boolean; symbol: string | null; unit: string }) {
  const titleId = useId();
  const ctx: SayContext = { symbol, unit, crank: CONFIG.crank };
  const panel = disclosure ? panelView(disclosure, ctx) : null;
  return (
    <section className={f.fine} aria-labelledby={titleId} data-fineprint={disclosure ? disclosure.state : "unreadable"}>
      <div className={f.head}>
        <h3 className="title" id={titleId}>{FINE.title}</h3>
        <p className={`hand ${f.note}`} aria-hidden="true">{FINE.note}</p>
        {!disclosure ? <p role="status">{FINE.unreadable}</p>
          : isExample ? <p>{FINE.example}</p>
          : <p className={f.small}>{disclosure.slot !== null ? FINE.readAt(disclosure.slot, stampOf(disclosure.readAt)) : FINE.readByKeeper(stampOf(disclosure.readAt))}</p>}
      </div>
      {disclosure && panel ? (
        <>
          {!isExample && CONFIG.chain ? <CheckChain page={disclosure} symbol={symbol} unit={unit} /> : null}
          <div className={f.groups}>
            {panel.groups.map((group) => (
              <Fold key={group.id} summary={group.title} defaultOpen={OPEN.includes(group.id)}>
                <FinePrintLines panel={panel} id={group.id} />
              </Fold>
            ))}
          </div>
          {!isExample ? <p><a className={f.link} href={disclosurePath(disclosure.mint)} target="_blank" rel="noopener noreferrer">{FINE.json}<span className="sr-only">{FINE.newTab}</span></a></p> : null}
        </>
      ) : null}
    </section>
  );
}
