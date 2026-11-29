"use client";
import { useId, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/Button";
import { ArrowRightIcon } from "@/components/ui/icons";
import { LINKS } from "@/lib/copy/links";
import { splitQuery } from "@/lib/launch-link";
import s from "./FeeSplitter.module.css";

export type Split = { buybackBurnBps: number; holderRewardsBps: number; creatorPayoutBps: number };

export const TOTAL_BPS = 10000;
export const STEP_BPS = 500;
export const DEFAULT_SPLIT: Split = { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500 };

const PARTS: { key: keyof Split; part: "burn" | "holders" | "creator"; label: string; outcome: string }[] = [
  { key: "buybackBurnBps", part: "burn", label: "Buyback and burn", outcome: "buys the coin back and burns it" },
  { key: "holderRewardsBps", part: "holders", label: "Holder rewards", outcome: "goes to eligible holders, pro rata" },
  { key: "creatorPayoutBps", part: "creator", label: "Creator payout", outcome: "goes to the creator" },
];

const snap = (bps: number) => Math.min(TOTAL_BPS, Math.max(0, Math.round(bps / STEP_BPS) * STEP_BPS));
const percent = (bps: number) => `${bps / 100}%`;
const solOf = (bps: number) => (bps / TOTAL_BPS).toFixed(2);

/** Set one share and rebalance the other two in proportion, so the three always sum to 10000 bps. */
export function rebalance(split: Split, key: keyof Split, next: number): Split {
  const value = snap(next);
  const rest = TOTAL_BPS - value;
  const [a, b] = PARTS.map((p) => p.key).filter((k) => k !== key);
  const pool = split[a] + split[b];
  const nextA = pool === 0 ? snap(rest / 2) : Math.min(rest, snap((rest * split[a]) / pool));
  return { ...split, [key]: value, [a]: nextA, [b]: rest - nextA };
}

type Props = {
  value?: Split;
  defaultValue?: Split;
  onChange?: (s: Split) => void;
  /** Shows, on each brick, what that share of every 1 SOL (or 1 `unit`) of creator fees does, and the platform fee slot under them. */
  showOutcome?: boolean;
  /** What the coin's fees are paid in: "SOL" unless the launch picked another pair. */
  unit?: string;
  /** What a share does, where the launch changes it (holder rewards weighted by time held, a creator payout shared by a team). Read out with each brick. */
  outcome?: Partial<Record<"burn" | "holders" | "creator", string>>;
  /** Names the group when a page holds more than one splitter. */
  label?: string;
  /**
   * Adds a button that carries the split to the launch form as a launch link (lib/launch-link.ts): the address of the
   * form, "/launch". Only the three shares travel. For a splitter that stands outside the form; the form's own
   * splitters never set it.
   */
  continueHref?: string;
};

/**
 * The fee split as three fully round bricks in the three fee colours (green burns, peach pays holders, butter pays
 * the creator). Each brick is a real range input, so it works with a thumb, a mouse and the arrow keys; moving one
 * rebalances the other two, so the three always add up to 100%.
 */
export function FeeSplitter({ value, defaultValue, onChange, showOutcome = false, unit = "SOL", outcome, label = "Creator fee split", continueHref }: Props) {
  const [inner, setInner] = useState<Split>(defaultValue ?? DEFAULT_SPLIT);
  const split = value ?? inner;
  const id = useId();
  // The share the visitor is moving: its brick tracks the thumb with no easing while the other two ease.
  const [live, setLive] = useState<keyof Split | null>(null);
  // The brick that was just let go: it wobbles once.
  const [dropped, setDropped] = useState<keyof Split | null>(null);

  const set = (key: keyof Split, next: number) => {
    setLive(key);
    const updated = rebalance(split, key, next);
    if (value === undefined) setInner(updated);
    onChange?.(updated);
  };

  const href = continueHref
    ? `${continueHref}${continueHref.includes("?") ? "&" : "?"}${splitQuery(split)}`
    : null;

  return (
    <div className={s.splitter}>
      <div className={s.rows} role="group" aria-label={label}>
        {PARTS.map((p) => (
          <div key={p.key} className={s.row} data-part={p.part} data-live={live === p.key ? "" : undefined}>
            <div className={s.head}>
              <label className={s.label} htmlFor={`${id}-${p.part}`}>{p.label}</label>
              <span className={s.figures}>
                {showOutcome ? <span className={s.sol}>{solOf(split[p.key])} {unit}</span> : null}
                <output className={s.value} htmlFor={`${id}-${p.part}`}>{percent(split[p.key])}</output>
              </span>
            </div>
            <div className={s.track} data-dropped={dropped === p.key ? "" : undefined} onAnimationEnd={() => setDropped(null)}>
              <span className={s.fill} style={{ "--p": split[p.key] / TOTAL_BPS } as CSSProperties} aria-hidden="true"><span className={s.grip} /></span>
              <input
                id={`${id}-${p.part}`}
                className={s.range}
                type="range"
                min={0}
                max={TOTAL_BPS}
                step={STEP_BPS}
                value={split[p.key]}
                onChange={(e) => set(p.key, Number(e.target.value))}
                onPointerUp={() => setDropped(p.key)}
                aria-valuetext={`${percent(split[p.key])}: ${solOf(split[p.key])} ${unit} of every 1 ${unit} ${outcome?.[p.part] ?? p.outcome}`}
              />
            </div>
          </div>
        ))}
      </div>

      {showOutcome ? (
        <p className={s.note}>
          Of every 1 {unit} of creator fees that reaches the vault, before any platform fee. Platform fee: Fee to confirm.
        </p>
      ) : null}

      {href ? <Button href={href} iconEnd={<ArrowRightIcon />} className={s.go}>{LINKS.splitGo}</Button> : null}
      <noscript><p className="small muted">The bricks need JavaScript to move. This is the default split.</p></noscript>
    </div>
  );
}
