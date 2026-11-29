import { LockIcon } from "./icons";
import s from "./ui.module.css";

const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;

type SplitBarProps = {
  /** Basis points (10000 = 100%), as in a coin's Rules. */
  burnBps: number;
  holdersBps: number;
  creatorBps: number;
  /** The fourth share a vault may set aside for burn milestones. 0 (the default) on every coin launched here. */
  reserveBps?: number;
  /** Adds the small lock mark: the rules can no longer change. */
  locked?: boolean;
  /** False for a vault that is not bound to its coin: the split is what the launcher set, and nothing enforces it. No lock mark is drawn then. */
  inForce?: boolean;
  /** s: the tiny bar on a coin card. m: in a row or a summary. l: the showcase bar. */
  size?: "s" | "m" | "l";
  className?: string;
};

/**
 * Where a coin's creator fees go, as three fully round bricks: green = buyback and burn, peach = holder rewards,
 * butter = creator payout (and a plain brick for a burn reserve, on the rare vault that has one). A part at zero is
 * left out. Read aloud as one sentence with the exact percentages.
 */
export function SplitBar({ burnBps, holdersBps, creatorBps, reserveBps = 0, locked = false, inForce = true, size = "m", className }: SplitBarProps) {
  const parts = [
    { part: "burn", bps: burnBps, name: "buyback and burn" },
    { part: "holders", bps: holdersBps, name: "holder rewards" },
    { part: "creator", bps: creatorBps, name: "creator payout" },
    { part: "reserve", bps: reserveBps, name: "burn reserve" },
  ].filter((p) => p.bps > 0);
  const lockMark = locked && inForce;
  const label = `${parts.map((p) => `${p.name} ${pct(p.bps)}`).join(", ")}${!inForce ? ". Not in force: the vault is not bound to its coin" : locked ? ". Rules locked" : ""}`;
  return (
    <span className={className ? `${s.split} ${className}` : s.split} data-size={size} role="img" aria-label={label}>
      <span className={s.splitBar}>
        {parts.map((p) => <span key={p.part} className={s.seg} data-part={p.part} style={{ flexGrow: p.bps, flexBasis: 0 }} />)}
      </span>
      {lockMark ? <LockIcon className={s.splitLock} /> : null}
    </span>
  );
}
