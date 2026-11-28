"use client";
import Link from "next/link";
import { useId, useState, type CSSProperties } from "react";
import s from "./FeeSplitter.module.css";

export type Split = { buybackBurnBps: number; holderRewardsBps: number; creatorPayoutBps: number };

export const TOTAL_BPS = 10000;
export const STEP_BPS = 500;
export const DEFAULT_SPLIT: Split = { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500 };

const PARTS: { key: keyof Split; part: string; label: string; outcome: string; query: string }[] = [
  { key: "buybackBurnBps", part: "burn", label: "Buyback and burn", outcome: "buys the coin back and burns it", query: "burn" },
  { key: "holderRewardsBps", part: "holders", label: "Holder rewards", outcome: "goes to holders, pro rata", query: "holders" },
  { key: "creatorPayoutBps", part: "creator", label: "Creator payout", outcome: "goes to the creator", query: "creator" },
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

export function FeeSplitter(props: { value?: Split; defaultValue?: Split; onChange?: (s: Split) => void; showOutcome?: boolean; continueHref?: string }) {
  const { value, defaultValue, onChange, showOutcome = false, continueHref } = props;
  const [inner, setInner] = useState<Split>(defaultValue ?? DEFAULT_SPLIT);
  const split = value ?? inner;
  const id = useId();
  // The share the visitor is moving: its brick tracks the thumb with no easing while the other two ease.
  const [live, setLive] = useState<keyof Split | null>(null);

  const set = (key: keyof Split, next: number) => {
    setLive(key);
    const updated = rebalance(split, key, next);
    if (value === undefined) setInner(updated);
    onChange?.(updated);
  };

  const href = continueHref
    ? `${continueHref}${continueHref.includes("?") ? "&" : "?"}${PARTS.map((p) => `${p.query}=${split[p.key]}`).join("&")}`
    : null;

  return (
    <div className={s.splitter}>
      <div className={s.rows} role="group" aria-label="Creator fee split">
        {PARTS.map((p) => (
          <div key={p.key} className={s.row} data-part={p.part} data-live={live === p.key ? "" : undefined}>
            <label className={s.label} htmlFor={`${id}-${p.part}`}>{p.label}</label>
            <output className={s.value} htmlFor={`${id}-${p.part}`}>{percent(split[p.key])}</output>
            <div className={s.track}>
              <span className={`brick ${s.fill}`} style={{ "--p": split[p.key] / TOTAL_BPS } as CSSProperties} aria-hidden="true" />
              <input
                id={`${id}-${p.part}`}
                className={s.range}
                type="range"
                min={0}
                max={TOTAL_BPS}
                step={STEP_BPS}
                value={split[p.key]}
                onChange={(e) => set(p.key, Number(e.target.value))}
                aria-valuetext={percent(split[p.key])}
              />
            </div>
          </div>
        ))}
      </div>

      {showOutcome ? (
        <div className={s.outcome}>
          <p className={s.lede}>Of every 1 SOL of creator fees that reaches the vault:</p>
          <ul className={s.list}>
            {PARTS.map((p) => (
              <li key={p.key}><span className={s.amount}>{solOf(split[p.key])} SOL</span> <span>{p.outcome}</span></li>
            ))}
          </ul>
          <p className="small muted">Before any platform fee. Platform fee: Fee to confirm.</p>
        </div>
      ) : null}

      {href ? <Link className={`button ${s.go}`} href={href}>Launch with this split</Link> : null}
      <noscript><p className="small muted">The bricks need JavaScript to move. This is the default split.</p></noscript>
    </div>
  );
}
