import { pct, type Rules } from "@/lib/platform-shared";
import { ruleParts } from "./format";
import styles from "./RulesBar.module.css";

/** The fee split as one course of three bricks, each as wide as its share. A part at 0% lays no brick. */
export function RulesBar({ rules, size = "small" }: { rules: Rules; size?: "small" | "large" }) {
  const parts = ruleParts(rules);
  const label = parts.map((p) => `${p.label} ${pct(p.bps)}`).join(", ");
  return (
    <span className={styles.bar} data-size={size} role="img" aria-label={label}>
      {parts.filter((p) => p.bps > 0).map((p) => (
        <span key={p.key} className={styles.brick} data-part={p.key} style={{ flexGrow: p.bps }} />
      ))}
    </span>
  );
}

/** The key to the bar: each swatch is the brick it explains, with what that share does and its percentage. */
export function RulesLegend({ rules, explain = true }: { rules: Rules; explain?: boolean }) {
  return (
    <ul className={styles.legend}>
      {ruleParts(rules).map((p) => (
        <li key={p.key} className={styles.item}>
          <span className={styles.swatch} data-part={p.key} aria-hidden="true" />
          <span className={styles.what}>
            <span className={styles.name}>{p.label}</span>
            {explain ? <span className={styles.does}>{p.does}</span> : null}
          </span>
          <span className={styles.share}>{pct(p.bps)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The same key without figures, for explaining the bar where no coin is in view. */
export function RulesKey() {
  const parts = ruleParts({ buybackBurnBps: 0, holderRewardsBps: 0, creatorPayoutBps: 0, locked: false });
  return (
    <ul className={styles.legend}>
      {parts.map((p) => (
        <li key={p.key} className={styles.item}>
          <span className={styles.swatch} data-part={p.key} aria-hidden="true" />
          <span className={styles.what}>
            <span className={styles.name}>{p.label}</span>
            <span className={styles.does}>{p.does}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
