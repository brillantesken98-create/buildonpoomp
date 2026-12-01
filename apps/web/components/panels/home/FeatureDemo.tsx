"use client";
import { useEffect, useState, type CSSProperties } from "react";
import { ArrowRightIcon, LockIcon, SearchIcon } from "@/components/ui/icons";
import { POKE_ARROW, POKE_BASE, POKE_DOME } from "./BadgeArt";
import { DEMO, type FeatureId } from "./copy";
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
        <li><i data-part="burn" />{DEMO.split.burn} <b>{burn}%</b></li>
        <li><i data-part="holders" />{DEMO.split.holders} <b>{holders}%</b></li>
        <li><i data-part="creator" />{DEMO.split.you} <b>{creator}%</b></li>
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
      <p className={`${s.demoLine} nums`}>{DEMO.burn.supply} <b>{WALL - gone}</b> {DEMO.burn.left(WALL)}</p>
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
          <span className={`${s.holderName} nums`}>{DEMO.holders.holds(h.share)}</span>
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
      <p className={s.demoLine}><b>{shut ? DEMO.lock.shut : DEMO.lock.open}</b></p>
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
      <p className={`${s.demoLine} nums`}>{DEMO.devbuy.day} <b>{DAYS[at]}</b>: {DEMO.devbuy.unlocked(unlocked, TOKENS)}</p>
    </div>
  );
}

// ---- Hold my fees: the creator's share waits in the vault day by day while fees keep landing, then a window twice as
// long opens to collect it. The line under it says both endings; the hold is the example the note names. ----
const HOLD_DAYS = 7;
const HOLD_LANDS = [1, 3, 5, 7]; // the days a fee lands in the vault
const HOLD_REST = 2; // ticks the open window stays on screen before it starts over

function HoldDemo({ active }: DemoProps) {
  const step = useDemoStep(active, HOLD_DAYS + 2 + HOLD_REST, 600);
  const day = step === null ? HOLD_DAYS : Math.min(step, HOLD_DAYS);
  const collecting = step === null || step > HOLD_DAYS;
  return (
    <div className={s.demoCol} data-reset={step === 0 ? "" : undefined}>
      {/* The share piles up over the part of the bar that is the hold; the window after it is twice as long. */}
      <div className={s.holdBar}>
        <div className={s.pile}>
          {HOLD_LANDS.map((d) => <span key={d} className={s.coin} data-in={day >= d ? "" : undefined} />)}
        </div>
        <div className={s.timeline}>
          <span className={s.timeFill} style={{ "--p": day / HOLD_DAYS } as CSSProperties} />
        </div>
        <span className={s.holdWindow} data-on={collecting ? "" : undefined} />
      </div>
      {/* Both lines sit in one cell, so the longer one sets the height and nothing jumps when they swap. */}
      <p className={`${s.demoLine} ${s.swap} nums`}>
        <span data-off={collecting ? "" : undefined}>{DEMO.hold.day(day, HOLD_DAYS)}</span>
        <span data-off={collecting ? undefined : ""}>{DEMO.hold.end}</span>
      </p>
    </div>
  );
}

// ---- Early buys: five example buys land in a row. The two inside the early window are crossed off the count;
// nobody is stopped from buying. ----
const BUYS = [0, 1, 2, 4, 5]; // the column each buy lands in
const EARLY_COLS = 2; // columns 0 and 1 are the early window
const EARLY_REST = 3;

function EarlyDemo({ active }: DemoProps) {
  const step = useDemoStep(active, BUYS.length + 1 + EARLY_REST, 600);
  const landed = step === null ? BUYS.length : Math.min(step, BUYS.length);
  const counted = BUYS.filter((col, i) => i < landed && col >= EARLY_COLS).length;
  return (
    <div className={s.demoCol} data-reset={step === 0 ? "" : undefined}>
      <div className={s.buys}>
        <span className={s.earlyLabel}>{DEMO.early.window}</span>
        <span className={s.earlyWindow} />
        {BUYS.map((col, i) => (
          <span
            key={col}
            className={s.coin}
            style={{ gridColumn: col + 1 }}
            data-in={i < landed ? "" : undefined}
            data-early={col < EARLY_COLS ? "" : undefined}
          />
        ))}
      </div>
      <p className={`${s.demoLine} nums`}>{DEMO.early.counts(counted, BUYS.length)}</p>
    </div>
  );
}

// ---- Burn later: fees set aside wait on the left. A confirmed milestone sends its part across to the buyback, which
// buys and burns it in small steps; the deadline sends the rest, here because the second milestone never comes. ----
const ASIDE = 4; // example coins set aside, one per step
const HALF = ASIDE / 2; // each release sends half: the milestone the top two, the deadline the rest
const LATER_STEPS = 11; // 0 empty, 1 to 4 set aside, 5 milestone 1, 6 and 7 rest, 8 the deadline, 9 and 10 rest

function BurnLaterDemo({ active }: DemoProps) {
  const steps = DEMO.burnms.steps;
  const step = useDemoStep(active, LATER_STEPS, 700);
  const at = step ?? LATER_STEPS - 1;
  const landed = Math.min(at, ASIDE);
  const first = at >= 5;
  const due = at >= 8;
  const sent = due ? ASIDE : first ? HALF : 0;
  const lit = [first, false, due]; // the second milestone never comes
  return (
    <div className={s.pokeDemo} data-reset={step === 0 ? "" : undefined}>
      {/* Every place is drawn on both sides, and a coin only moves (transform and translate), so nothing lays out
          again. Both stay piles: the milestone's coins (the top two) land at the bottom of the buyback, the deadline's
          on top of them. */}
      <div className={s.laterPiles}>
        {Array.from({ length: ASIDE }, (_, i) => <span key={`aside${i}`} className={s.laterSlot} style={{ gridRow: ASIDE - i }} />)}
        {Array.from({ length: ASIDE }, (_, i) => <span key={`buyback${i}`} className={s.laterSlot} style={{ gridRow: ASIDE - i }} data-to="" />)}
        {Array.from({ length: ASIDE }, (_, i) => (
          <span
            key={i}
            className={s.coin}
            style={{ gridRow: ASIDE - i, "--rows": i >= HALF ? HALF : -HALF } as CSSProperties}
            data-in={i < landed ? "" : undefined}
            data-sent={i >= ASIDE - sent ? "" : undefined}
            data-first={i >= HALF ? "" : undefined}
          />
        ))}
        <span className={s.demoLabel}>{DEMO.burnms.aside}</span>
        <span className={s.demoLabel}>{DEMO.burnms.buyback}</span>
      </div>
      <ol className={s.pokeSteps}>
        {steps.map((label, i) => <li key={label} data-done={lit[i] ? "" : undefined}>{label}</li>)}
      </ol>
      <p className={`${s.demoLine} nums`}>{DEMO.burnms.sent(sent, ASIDE)}</p>
    </div>
  );
}

// ---- Shared dev buy: after graduation, each confirmed milestone releases its part of the locked dev buy to eligible
// holders; a milestone that never comes keeps its part locked. The creator's own part stays in its lock here: it
// unlocks on the locked dev buy's own clock, which this demo does not play. ----
const HOLDER_PARTS = 2; // two milestones, a quarter of the dev buy each
const SHARED_STEPS = 7; // 0 all locked, 1 graduation, 2 rest, 3 milestone 1, 4 to 6 rest

function SharedDevBuyDemo({ active }: DemoProps) {
  const steps = DEMO.devms.steps;
  const step = useDemoStep(active, SHARED_STEPS, 800);
  const at = step ?? SHARED_STEPS - 1;
  const lit = [at >= 1, at >= 3, false]; // nothing before graduation; the second milestone never comes
  const released = lit[1] ? 1 : 0;
  return (
    <div className={s.demoCol} data-reset={step === 0 ? "" : undefined}>
      <div className={s.sharedGrid}>
        <ol className={s.pokeSteps}>
          {steps.map((label, i) => <li key={label} data-done={lit[i] ? "" : undefined}>{label}</li>)}
        </ol>
        {/* Beside each milestone, the part of the dev buy it releases; graduation itself releases nothing. */}
        <div className={s.sharedTokens}>
          <span />
          <span className={s.token} data-part="holders" data-free={released ? "" : undefined}><LockIcon /></span>
          <span className={s.token} data-part="holders"><LockIcon /></span>
        </div>
        <span className={s.demoLabel}>{DEMO.devms.yours}</span>
        <div className={s.tokens}>
          <span className={s.token} data-part="creator"><LockIcon /></span>
          <span className={s.token} data-part="creator"><LockIcon /></span>
        </div>
      </div>
      <p className={`${s.demoLine} nums`}>{DEMO.devms.released(released, HOLDER_PARTS)}</p>
    </div>
  );
}

// ---- Poke the vault: each press sends the vault's next step, and any wallet can press. The press is the coin's own
// drawing, larger (an arrow pushing a button down), so it reads as a picture and never as a control to tap. ----
function PokeDemo({ active }: DemoProps) {
  const steps = DEMO.poke.steps;
  const step = useDemoStep(active, steps.length * 2 + 2, 700);
  const done = step === null ? steps.length : Math.min(Math.floor(step / 2), steps.length);
  const down = step !== null && step % 2 === 1 && step < steps.length * 2;
  return (
    <div className={s.pokeDemo} data-reset={step === 0 ? "" : undefined}>
      {/* The coin's box cropped to the drawing (and the arrow's travel), so the press reads at the demo's size. */}
      <svg className={s.pressPic} viewBox="20 12 60 72" data-down={down ? "" : undefined} focusable="false" strokeLinecap="round" strokeLinejoin="round">
        <g stroke="var(--outline)" strokeWidth="3.5">
          <rect {...POKE_BASE} fill="var(--paper)" />
          <path className={s.pressDome} d={POKE_DOME} fill="var(--green)" />
          <path className={s.pressArrow} d={POKE_ARROW} fill="none" strokeWidth="5" />
        </g>
      </svg>
      <ol className={s.pokeSteps}>
        {steps.map((label, i) => <li key={label} data-done={i < done ? "" : undefined}>{label}</li>)}
      </ol>
      <p className={s.demoLine}>{DEMO.poke.anyone}</p>
    </div>
  );
}

// ---- The fine print: four of the tab's groups (the four the questions card names); a lens reads them one at a time
// and underlines the one it is on. Only blank bars are drawn, never made-up fine print. ----
function FinePrintDemo({ active }: DemoProps) {
  const rows = DEMO.fineprint.rows;
  const step = useDemoStep(active, rows.length, 1200);
  const at = step ?? 0;
  return (
    <div className={s.fineSheet}>
      {rows.map((row, i) => (
        <p key={row} className={s.fineRow} data-on={i === at ? "" : undefined}>
          {row}
          <span className={s.fineBar} />
        </p>
      ))}
      {/* A magnifier one row tall, moved by its own height. The row is set on the lens itself, so only the lens
          restyles when it moves. */}
      <span className={s.fineLens} style={{ "--row": at, "--rows": rows.length } as CSSProperties}><SearchIcon /></span>
    </div>
  );
}

// ---- Copy the rules: a coin's rules fill a new launch form; the name, the picture and the wallet stay for you. ----
const RULES = [["burn", 60], ["holders", 25], ["creator", 15]] as const;

// The bars always lay out at their shares; an empty track only hides them (a clip from the right), so filling it is a
// reveal, never a layout change.
function CopyTrack({ on }: { on: boolean }) {
  return (
    <span className={s.copyTrack} data-empty={on ? undefined : ""}>
      {RULES.map(([part, share]) => <span key={part} className={s.splitPart} data-part={part} style={{ flexGrow: share }} />)}
    </span>
  );
}

function LinksDemo({ active }: DemoProps) {
  const step = useDemoStep(active, 4, 1000);
  const filled = step === null || step >= 1;
  const locked = step === null || step >= 2;
  return (
    <div className={s.copyPair} data-reset={step === 0 ? "" : undefined}>
      <div className={s.copyCard}>
        <span className={s.copyLabel}>{DEMO.links.from}</span>
        <CopyTrack on />
        <span className={s.copyLock} data-on=""><LockIcon /></span>
      </div>
      <span className={s.copyArrow}><ArrowRightIcon /></span>
      <div className={s.copyCard}>
        <span className={s.copyLabel}>{DEMO.links.to}</span>
        <CopyTrack on={filled} />
        <span className={s.copyLock} data-on={locked ? "" : undefined}><LockIcon /></span>
        {DEMO.links.blanks.map((blank) => <span key={blank} className={s.copyBlank}>{blank}</span>)}
        <span className={`small ${s.copyTyped}`}>{DEMO.links.typed}</span>
      </div>
    </div>
  );
}

const DEMOS: Record<FeatureId, (props: DemoProps) => React.ReactNode> = {
  split: SplitDemo,
  burn: BurnDemo,
  holders: HoldersDemo,
  lock: LockDemo,
  devbuy: DevBuyDemo,
  early: EarlyDemo,
  hold: HoldDemo,
  burnms: BurnLaterDemo,
  devms: SharedDevBuyDemo,
  poke: PokeDemo,
  links: LinksDemo,
  fineprint: FinePrintDemo,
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
