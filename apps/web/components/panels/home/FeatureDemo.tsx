"use client";
import { useEffect, useState, type CSSProperties } from "react";
import { LockIcon } from "@/components/ui/icons";
import type { FeatureId } from "./copy";
import s from "./home.module.css";

/**
 * Steps a demo forward while its pop-up is open: 0, 1, 2 ... count - 1, and round again. Returns null when the demo
 * is not playing (the pop-up is closed, or the visitor asked for reduced motion): the demo then shows its still frame.
 * Each step is a state the CSS moves to with a transition, so there is no frame loop here.
 */
function useDemoStep(active: boolean, count: number, ms: number): number | null {
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let i = 0;
    const first = window.setTimeout(() => setStep(0), 0);
    const tick = window.setInterval(() => {
      i = (i + 1) % count;
      setStep(i);
    }, ms);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(tick);
      setStep(null);
    };
  }, [active, count, ms]);
  return step;
}

type DemoProps = { active: boolean };

// ---- Split the fees: three bricks that keep resizing, always filling the whole bar. ----
const SPLITS: readonly (readonly [number, number, number])[] = [[50, 30, 20], [20, 60, 20], [34, 33, 33], [70, 10, 20]];

function SplitDemo({ active }: DemoProps) {
  const step = useDemoStep(active, SPLITS.length, 1500);
  const [burn, holders, creator] = SPLITS[step ?? 0];
  return (
    <div className={s.demoCol}>
      {/* Each brick's width is its share, from the same three numbers the line under it prints. */}
      <div className={s.splitTrack}>
        <span className={s.splitPart} data-part="burn" style={{ flexGrow: burn }} />
        <span className={s.splitPart} data-part="holders" style={{ flexGrow: holders }} />
        <span className={s.splitPart} data-part="creator" style={{ flexGrow: creator }} />
      </div>
      <ul className={`${s.readout} nums`}>
        <li><i data-part="burn" />burn <b>{burn}%</b></li>
        <li><i data-part="holders" />holders <b>{holders}%</b></li>
        <li><i data-part="creator" />you <b>{creator}%</b></li>
      </ul>
    </div>
  );
}

// ---- Buyback and burn: bricks pop off the wall one by one. The wall only ever gets smaller while it plays. ----
const WALL = 8;
const BURN_ORDER = [3, 6, 0, 5]; // which brick goes first, second ...
const BURNED = [0, 1, 2, 3, 4, 4];

function BurnDemo({ active }: DemoProps) {
  const step = useDemoStep(active, BURNED.length, 800);
  const gone = step === null ? 2 : BURNED[step];
  return (
    <div className={s.demoCol}>
      <div className={s.wall} data-reset={step === 0 ? "" : undefined}>
        {Array.from({ length: WALL }, (_, i) => {
          const at = BURN_ORDER.indexOf(i);
          return <span key={i} className={s.wallBrick} data-tone={i % 3} data-gone={at !== -1 && at < gone ? "" : undefined} />;
        })}
      </div>
      <p className={`${s.demoLine} nums`}>supply: <b>{WALL - gone}</b> of {WALL} bricks left</p>
    </div>
  );
}

// ---- Pay holders: coins drop to three holders, by share of the coins held. ----
const HOLDERS = [{ share: 50, coins: 5 }, { share: 30, coins: 3 }, { share: 20, coins: 2 }];
// The order the ten coins land in, so the piles stay near 5 : 3 : 2 the whole way down.
// Every pile gets its first coin in the first three drops, and all ten have landed before the demo rests.
const DROP_ORDER = [[0, 3, 5, 7, 9], [1, 4, 8], [2, 6]];
const REST = 6; // ticks the finished piles (5, 3 and 2) stay on screen before it starts over
const DROPS = 10;

function HoldersDemo({ active }: DemoProps) {
  const step = useDemoStep(active, DROPS + 1 + REST, 420);
  const landed = step === null ? DROPS : Math.min(step, DROPS);
  return (
    <div className={s.holders} data-reset={step === 0 ? "" : undefined}>
      {HOLDERS.map((h, col) => (
        <div key={h.share} className={s.holder}>
          <div className={s.pile}>
            {DROP_ORDER[col].map((order) => <span key={order} className={s.coin} data-in={order < landed ? "" : undefined} />)}
          </div>
          <span className={`${s.holderName} nums`}>holds {h.share}%</span>
        </div>
      ))}
    </div>
  );
}

// ---- Lock the rules: a padlock clicks shut over the split. ----
function LockDemo({ active }: DemoProps) {
  const step = useDemoStep(active, 4, 1000);
  const shut = step === null || step > 0;
  return (
    <div className={s.demoCol}>
      <svg className={s.padlock} viewBox="0 0 100 100" data-shut={shut ? "" : undefined} strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <path className={s.shackle} d="M34 50V34C34 12 66 12 66 34V50" fill="none" stroke="var(--outline)" strokeWidth="8" />
        <g className={s.lockBody}>
          <rect x="22" y="46" width="56" height="42" rx="13" fill="var(--butter)" stroke="var(--outline)" strokeWidth="4.5" />
          <path d="M50 62v10" stroke="var(--outline)" strokeWidth="6" />
        </g>
      </svg>
      <p className={s.demoLine}><b>{shut ? "locked forever" : "can still change"}</b></p>
    </div>
  );
}

// ---- Locked dev buy: nothing unlocks before the cliff, then the tokens unlock evenly to the last day. ----
const DAYS = [0, 30, 60, 90, 120, 150, 180];
const TOKENS = 5;

function DevBuyDemo({ active }: DemoProps) {
  const step = useDemoStep(active, DAYS.length + 1, 850);
  const at = step === null ? 3 : Math.min(step, DAYS.length - 1);
  const unlocked = Math.max(0, at - 1);
  return (
    <div className={s.demoCol} data-reset={step === 0 ? "" : undefined}>
      <div className={s.tokens}>
        {Array.from({ length: TOKENS }, (_, i) => (
          <span key={i} className={s.token} data-free={i < unlocked ? "" : undefined}><LockIcon /></span>
        ))}
      </div>
      <div className={s.timeline}>
        <span className={s.timeFill} style={{ "--p": at / (DAYS.length - 1) } as CSSProperties} />
        <span className={s.cliff} />
      </div>
      <p className={`${s.demoLine} nums`}>day <b>{DAYS[at]}</b>: {unlocked} of {TOKENS} unlocked</p>
    </div>
  );
}

const DEMOS: Record<FeatureId, (props: DemoProps) => React.ReactNode> = {
  split: SplitDemo,
  burn: BurnDemo,
  holders: HoldersDemo,
  lock: LockDemo,
  devbuy: DevBuyDemo,
};

/**
 * The small animated demo inside a feature's pop-up. A picture of the sentence beside it, so it is hidden from
 * screen readers; it plays only while the pop-up is open and holds one still frame under reduced motion.
 */
export function FeatureDemo({ id, active, note }: { id: FeatureId; active: boolean; note?: string }) {
  const Demo = DEMOS[id];
  return (
    <figure className={s.demo}>
      <div className={s.demoStage} data-demo={id} aria-hidden="true">
        <Demo active={active} />
      </div>
      {note ? <figcaption className={`small ${s.demoNote}`}>{note}</figcaption> : null}
    </figure>
  );
}
