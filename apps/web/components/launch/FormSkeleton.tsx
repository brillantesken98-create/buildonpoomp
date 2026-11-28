import { Panel } from "@/components/coin/Panel";
import ui from "@/components/coin/ui.module.css";
import s from "./launch.module.css";

const Bars = ({ sizes }: { sizes: (undefined | "short" | "tall")[] }) => (
  <div className={s.bars} aria-hidden="true">
    {sizes.map((size, i) => <div key={i} className={s.bar} data-size={size} />)}
  </div>
);

/** The form's frame while the query string is read: same panels, same titles, flat bars for the controls. */
export function FormSkeleton() {
  return (
    <div className={ui.grid} aria-busy="true">
      <p className="sr-only" role="status">Loading the launch form.</p>
      <div className={`${ui.span8} ${ui.stack}`}>
        <Panel id="coin-title" title="The coin" note="what shows up on pump.fun"><Bars sizes={[undefined, "tall", "short"]} /></Panel>
        <Panel id="rules-title" title="The rules" note="the part pump.fun does not have"><Bars sizes={[undefined, undefined, undefined, "short"]} /></Panel>
        <Panel id="dev-title" title="Dev buy" note="optional, and off until you turn it on"><Bars sizes={["short"]} /></Panel>
      </div>
      <Panel id="review-title" title="Review" className={`${ui.span4} ${s.review}`}><Bars sizes={["tall", "tall", undefined]} /></Panel>
    </div>
  );
}
