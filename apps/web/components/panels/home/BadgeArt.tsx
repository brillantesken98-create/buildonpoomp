import type { FeatureId } from "./copy";
import s from "./home.module.css";

const OUT = "var(--outline)";

// A circle drawn by hand: not quite round, with a second pass of the marker over one side.
const BLOB = "M50 5C75 3 96 22 95 49 94 77 76 96 49 95 22 94 4 76 5 49 6 23 25 7 50 5Z";
const PASS = "M17 22C32 6 62 2 82 17";

const FILL: Record<FeatureId, string> = {
  split: "var(--cream)",
  burn: "var(--butter)",
  holders: "var(--blush)",
  lock: "var(--peach)",
  devbuy: "var(--mark-white)",
};

function Doodle({ id }: { id: FeatureId }) {
  if (id === "split") {
    // Three bricks in the three fee colours, forever changing their minds about how long to be.
    return (
      <g stroke={OUT} strokeWidth="3.5">
        <rect className={s.loopA} x="24" y="28" width="52" height="13" rx="6.5" fill="var(--fee-burn)" />
        <rect className={s.loopB} x="24" y="45" width="38" height="13" rx="6.5" fill="var(--fee-holders)" />
        <rect className={s.loopC} x="24" y="62" width="26" height="13" rx="6.5" fill="var(--fee-creator)" />
      </g>
    );
  }
  if (id === "burn") {
    return (
      <g stroke={OUT} strokeWidth="3.5">
        <g className={s.loopFlame}>
          <path d="M51 16C62 28 70 36 66 49 63 58 39 58 36 49 32 38 44 33 51 16Z" fill="var(--peach)" />
          <path d="M51 36C56 42 58 45 56 50 55 53 47 53 46 50 44 45 49 43 51 36Z" fill="var(--paper)" strokeWidth="2.5" />
        </g>
        <rect x="26" y="60" width="48" height="18" rx="8" fill="var(--fee-burn)" />
      </g>
    );
  }
  if (id === "holders") {
    return (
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
    );
  }
  if (id === "lock") {
    return (
      <g stroke={OUT} strokeWidth="3.5">
        <path className={s.loopShackle} d="M37 48V36C37 19 63 19 63 36V48" fill="none" strokeWidth="6.5" />
        <rect x="28" y="46" width="44" height="32" rx="10" fill="var(--butter)" />
        <path d="M50 58v8" strokeWidth="5" />
      </g>
    );
  }
  return (
    <g stroke={OUT} strokeWidth="3.5">
      <path d="M44 20h12M50 20v8" strokeWidth="4.5" />
      <circle cx="50" cy="54" r="25" fill="var(--green-light)" />
      <path className={s.loopHand} d="M50 54V38" strokeWidth="4.5" />
      <path d="M50 54h.01" strokeWidth="6.5" />
    </g>
  );
}

/** One feature's round hand-drawn badge: a wobbly circle with a tiny doodle that loops. Decorative; the button names it. */
export function BadgeArt({ id }: { id: FeatureId }) {
  return (
    <svg className={s.badgeArt} viewBox="0 0 100 100" aria-hidden="true" focusable="false" strokeLinecap="round" strokeLinejoin="round">
      <path d={BLOB} fill={FILL[id]} stroke={OUT} strokeWidth="4" />
      <path d={PASS} fill="none" stroke={OUT} strokeWidth="2.5" />
      <Doodle id={id} />
    </svg>
  );
}
