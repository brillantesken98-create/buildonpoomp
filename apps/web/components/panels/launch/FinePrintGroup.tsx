import { PlusIcon } from "@/components/ui/icons";
import { FinePrintLines } from "@/components/coin-dialog/FinePrint";
import f from "@/components/coin-dialog/fineprint.module.css";
import { CONFIG } from "@/lib/config";
import { FINE, fromForm, panelView } from "@/lib/disclosure";
import { toInput, type FormValues } from "@/lib/launch";
import { PAIR_UNIT } from "@/lib/launch-extras";
import s from "./launch.module.css";

/**
 * The review's group "the fine print" (F2): what the vault will enforce for this coin, what the creator will still be
 * able to change, what depends on our operator and what the coin is not, worked out from the form as it stands
 * (lib/disclosure.ts `fromForm`). The sentences are the ones the coin's fine print tab prints after launch, so what
 * a creator reads before signing is what visitors read after. No tick box and no extra press.
 * `feeBps` is the platform fee read from the chain when the launch was priced; without it the line prints
 * "Fee to confirm". `launcher` is the connected wallet, when there is one.
 */
export function FinePrintGroup({ values, open, feeBps = null, launcher = null }: { values: FormValues; open: boolean; feeBps?: number | null; launcher?: string | null }) {
  const disclosure = fromForm(toInput(values), { platformFeeBps: feeBps, launcher, cluster: CONFIG.cluster ?? "devnet", preview: CONFIG.cluster !== "mainnet-beta", now: 0 });
  const panel = panelView(disclosure, { symbol: values.symbol.trim() || null, unit: PAIR_UNIT[values.pair], crank: CONFIG.crank });
  return (
    <details className={s.group} open={open || undefined} data-fineprint="form">
      <summary className={s.groupHead}>
        <span>{FINE.title}</span>
        <span className={s.groupMark} aria-hidden="true"><PlusIcon /></span>
      </summary>
      <div className={s.groupBody}>
        <p className={s.sub}>{FINE.reviewNote}</p>
        <div className={f.reviewGroups}>
          {panel.groups.map((group) => (
            <section key={group.id} className={f.reviewGroup} data-group={group.id}>
              <h4 className={f.reviewTitle}>{group.title}</h4>
              <FinePrintLines panel={panel} id={group.id} />
            </section>
          ))}
        </div>
      </div>
    </details>
  );
}
