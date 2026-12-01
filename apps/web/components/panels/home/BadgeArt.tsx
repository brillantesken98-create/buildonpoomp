import type { ReactNode } from "react";
import type { FeatureId } from "./copy";
import s from "./home.module.css";

const OUT = "var(--outline)";

// A circle drawn by hand: not quite round, with a second pass of the marker over one side.
const BLOB = "M50 5C75 3 96 22 95 49 94 77 76 96 49 95 22 94 4 76 5 49 6 23 25 7 50 5Z";
const PASS = "M17 22C32 6 62 2 82 17";

// The poke coin's button (a dome on a base) and the arrow that presses it, in this 100 x 100 box. The poke demo
// (FeatureDemo.tsx) draws the same press larger. The arrow's tip (42, plus its 2.5 cap) stops 2.75 above the dome's
// outline (49, less half its 3.5 stroke); the press keyframes in home.module.css are worked out from these numbers.
export const POKE_BASE = { x: 25, y: 64, width: 50, height: 14, rx: 7 } as const;
export const POKE_DOME = "M33 64C33 54 40 49 50 49S67 54 67 64Z";
export const POKE_ARROW = "M50 18V42M43 35l7 7 7-7";

// No two coins that touch in any layout of the pile share a fill (test/home-features.test.ts holds it).
const FILL: Record<FeatureId, string> = {
  split: "var(--cream)",
  burn: "var(--butter)",
  holders: "var(--blush)",
  lock: "var(--peach)",
  devbuy: "var(--mark-white)",
  early: "var(--peach)",
  hold: "var(--leaf)",
  burnms: "var(--mint-pale)",
  devms: "var(--leaf)",
  poke: "var(--green-light)",
  links: "var(--butter)",
  fineprint: "var(--blush)",
};

// Each coin's tiny doodle, drawn with the same marker: the outline colour, round caps and joins, 3.5 strokes.
// A Record, so a feature without a drawing is a type error rather than a silent stopwatch.
const DOODLE: Record<FeatureId, ReactNode> = {
  // Three bricks in the three fee colours, forever changing their minds about how long to be.
  split: (
    <g stroke={OUT} strokeWidth="3.5">
      <rect className={s.loopA} x="24" y="28" width="52" height="13" rx="6.5" fill="var(--fee-burn)" />
      <rect className={s.loopB} x="24" y="45" width="38" height="13" rx="6.5" fill="var(--fee-holders)" />
      <rect className={s.loopC} x="24" y="62" width="26" height="13" rx="6.5" fill="var(--fee-creator)" />
    </g>
  ),
  burn: (
    <g stroke={OUT} strokeWidth="3.5">
      <g className={s.loopFlame}>
        <path d="M51 16C62 28 70 36 66 49 63 58 39 58 36 49 32 38 44 33 51 16Z" fill="var(--peach)" />
        <path d="M51 36C56 42 58 45 56 50 55 53 47 53 46 50 44 45 49 43 51 36Z" fill="var(--paper)" strokeWidth="2.5" />
      </g>
      <rect x="26" y="60" width="48" height="18" rx="8" fill="var(--fee-burn)" />
    </g>
  ),
  holders: (
    <g stroke={OUT} strokeWidth="3.5">
      <g className={s.loopCoin}>
        <circle cx="50" cy="26" r="10" fill="var(--butter)" />
        <path d="M47 26h6" strokeWidth="3" />
      </g>
      <circle cx="29" cy="66" r="11" fill="var(--paper)" />
      <circle cx="50" cy="71" r="11" fill="var(--paper)" />
      <circle cx="71" cy="66" r="11" fill="var(--paper)" />
      <path d="M25 65h.01M33 65h.01M46 70h.01M54 70h.01M67 65h.01M75 65h.01" strokeWidth="4.5" />
    </g>
  ),
  lock: (
    <g stroke={OUT} strokeWidth="3.5">
      <path className={s.loopShackle} d="M37 48V36C37 19 63 19 63 36V48" fill="none" strokeWidth="6.5" />
      <rect x="28" y="46" width="44" height="32" rx="10" fill="var(--butter)" />
      <path d="M50 58v8" strokeWidth="5" />
    </g>
  ),
  devbuy: (
    <g stroke={OUT} strokeWidth="3.5">
      <path d="M44 20h12M50 20v8" strokeWidth="4.5" />
      <circle cx="50" cy="54" r="25" fill="var(--green-light)" />
      <path className={s.loopHand} d="M50 54V38" strokeWidth="4.5" />
      <path d="M50 54h.01" strokeWidth="6.5" />
    </g>
  ),
  // An hourglass: the creator's share (butter, the payout colour) runs from the top to the bottom.
  hold: (
    <g stroke={OUT} strokeWidth="3.5">
      <path d="M37 21C37 37 47 41 47 50S37 63 37 79H63C63 63 53 59 53 50S63 37 63 21Z" fill="var(--paper)" />
      <path className={s.loopSandTop} d="M41 28H59C58 36 53 40 50 44 47 40 42 36 41 28Z" fill="var(--butter)" strokeWidth="2.5" />
      <path className={s.loopSandBottom} d="M41 77C42 70 46 66 50 64 54 66 58 70 59 77Z" fill="var(--butter)" strokeWidth="2.5" />
      <path d="M30 20H70M30 80H70" strokeWidth="5" />
    </g>
  ),
  // The early window (dashed) with a coin inside it crossed off the count, as a line is crossed off a list: flat, and
  // inside the window (a slash through a coin would read as a "no" sign, and nobody is stopped from buying). The
  // coin's tilt gives the stroke its hand-drawn slant. The coin after it counts, and hops.
  early: (
    <g stroke={OUT} strokeWidth="3.5">
      <rect x="14" y="28" width="40" height="44" rx="13" fill="none" strokeWidth="3" strokeDasharray="6 5" />
      <circle cx="34" cy="50" r="12" fill="var(--paper)" />
      <path d="M20 50H48" strokeWidth="4" />
      <g className={s.loopHop}>
        <circle cx="71" cy="52" r="12" fill="var(--butter)" />
        <path d="M67 52h8" strokeWidth="3" />
      </g>
    </g>
  ),
  // The buyback and burn coin's green brick with a milestone flag planted in it, and the burn coin's flame, smaller,
  // waiting beside it (it does not flicker: the burn comes later). The cloth flutters about the pole.
  burnms: (
    <g stroke={OUT} strokeWidth="3.5">
      <rect x="22" y="62" width="56" height="16" rx="8" fill="var(--fee-burn)" />
      <path d="M36 62V20" strokeWidth="4.5" />
      <path className={s.loopWave} d="M36 21C44.4 17 50.4 25 60 21V38C50.4 42 44.4 34 36 38Z" fill="var(--butter)" />
      <path d="M67.3 39.1C73.3 45.7 77.7 50.1 75.5 57.3 73.9 62.2 60.7 62.2 59 57.3 56.8 51.2 63.4 48.5 67.3 39.1Z" fill="var(--peach)" strokeWidth="3" />
      <path d="M67.3 50.1C70 53.4 71.1 55.1 70 57.8 69.5 59.5 65.1 59.5 64.5 57.8 63.4 55.1 66.2 54 67.3 50.1Z" fill="var(--paper)" strokeWidth="2" />
    </g>
  ),
  // A padlock in the holder rewards peach (the part of the dev buy kept for eligible holders) and a milestone flag
  // beside it, low enough that its tip clears the coin's rim. The padlock stays still (lock the rules moves its
  // shackle); the cloth flutters as burn later's does, half a loop out of step.
  devms: (
    <g stroke={OUT} strokeWidth="3.5">
      <path d="M29 52V43C29 30 51 30 51 43V52" fill="none" strokeWidth="5.5" />
      <rect x="20" y="50" width="40" height="30" rx="9" fill="var(--fee-holders)" />
      <path d="M40 61v8" strokeWidth="4.5" />
      <path d="M66 80V29" strokeWidth="4.5" />
      <path className={s.loopWaveB} d="M66 30C72 26 76.2 34 83 30V45C76.2 49 72 41 66 45Z" fill="var(--butter)" />
    </g>
  ),
  // A big round button on its base, and a slow poke that lands on it.
  poke: (
    <g stroke={OUT} strokeWidth="3.5">
      <rect {...POKE_BASE} fill="var(--paper)" />
      <path className={s.loopPress} d={POKE_DOME} fill="var(--green)" />
      <path className={s.loopPoke} d={POKE_ARROW} fill="none" strokeWidth="5" />
    </g>
  ),
  // A copy of a coin's rules (the split's three bricks) sliding off the card it was copied from.
  links: (
    <g stroke={OUT} strokeWidth="3.5">
      <rect x="22" y="22" width="36" height="46" rx="8" fill="var(--paper)" />
      <g className={s.loopCopy}>
        <rect x="40" y="32" width="36" height="46" rx="8" fill="var(--paper)" />
        <rect x="46" y="41" width="24" height="8" rx="4" fill="var(--fee-burn)" strokeWidth="2.5" />
        <rect x="46" y="52" width="17" height="8" rx="4" fill="var(--fee-holders)" strokeWidth="2.5" />
        <rect x="46" y="63" width="11" height="8" rx="4" fill="var(--fee-creator)" strokeWidth="2.5" />
      </g>
    </g>
  ),
  // A sheet of small print, and a lens reading along its lines.
  fineprint: (
    <g stroke={OUT} strokeWidth="3.5">
      <rect x="25" y="19" width="42" height="56" rx="8" fill="var(--paper)" />
      <path d="M33 32H59M33 42H59M33 52H49" strokeWidth="3" />
      <g className={s.loopLens}>
        <circle cx="61" cy="61" r="11" fill="var(--green-light)" />
        <path d="M69 69l9 9" strokeWidth="5" />
      </g>
    </g>
  ),
};

/** One feature's coin: a wobbly hand-drawn circle with a tiny doodle that loops. Decorative; the button names it. */
export function BadgeArt({ id }: { id: FeatureId }) {
  return (
    <svg className={s.badgeArt} viewBox="0 0 100 100" aria-hidden="true" focusable="false" strokeLinecap="round" strokeLinejoin="round">
      <path d={BLOB} fill={FILL[id]} stroke={OUT} strokeWidth="4" />
      <path d={PASS} fill="none" stroke={OUT} strokeWidth="2.5" />
      {DOODLE[id]}
    </svg>
  );
}
