// The picture of "how it works": a hand pump (poomp rides the handle), a pipe, the coin's vault, three coloured
// streams, three stacks of soft bricks, and where each stack ends up (the supply wall, the holders, the creator).
// One drawing, used five times: four still pictures (the finished state of each beat) that need no script, and one
// live copy that the GSAP timeline in story-timeline.ts moves. Animated parts are named with data-g; in the live
// copy each of them starts from its own untransformed place, so the timeline only ever tweens away from identity.
import { useId, type ReactNode, type Ref } from "react";
import { HardHat, Place, ScenePoomp } from "@/components/decor/Scene";

/** -1 is the live copy before anything has happened; 0 to 3 are the finished pictures of the four beats. */
export type ArtState = -1 | 0 | 1 | 2 | 3;

export const ART_BOX = "-16 -44 736 504";

const OUT = "var(--outline)";
const STRUCT = "var(--scene-structure)";

// Where things stand. The timeline reads these too, so a brick always flies to the place that is drawn.
export const PIVOT = "118 176";
export const DROP_FALL = 44;
export const LEVEL = { full: -42, low: -12 };
export const STACKS = {
  burn: { x: 468, tone: "var(--fee-burn)", ys: [398, 370, 342] },
  holders: { x: 558, tone: "var(--fee-holders)", ys: [398, 370] },
  creator: { x: 640, tone: "var(--fee-creator)", ys: [398] },
} as const;
export const BRICK = { w: 64, h: 24 };
/** The top course of the supply wall: the three bricks that get burned. */
export const WALL_TOP = { xs: [410, 453, 496], y: 52, w: 38, h: 21 };
export const HOLDERS_AT = { x: 591, y: 100 };
export const CREATOR_AT = { x: 674, y: 105 };
/** The order the six bricks land in: one of each colour first. */
export const LANDING = ["burn-0", "holders-0", "creator-0", "burn-1", "holders-1", "burn-2"];

const STREAMS = [
  { id: "burn", d: "M446 332C476 300 500 300 500 338", tone: STACKS.burn.tone },
  { id: "holders", d: "M446 330C490 250 590 250 590 366", tone: STACKS.holders.tone },
  { id: "creator", d: "M446 328C520 190 672 200 672 394", tone: STACKS.creator.tone },
];
const HOLDER_WALLETS = [{ x: 548, y: 70 }, { x: 594, y: 70 }, { x: 571, y: 110 }];

function Wallet({ x, y, w = 40, h = 30, coin }: { x: number; y: number; w?: number; h?: number; coin: ReactNode }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx="8" fill="var(--mark-white)" stroke={OUT} strokeWidth="4" />
      <path d={`M${x + 2} ${y + 11}H${x + w - 2}`} fill="none" stroke={OUT} strokeWidth="3.5" />
      <circle cx={x + w - 10} cy={y + 19} r="3.5" fill={OUT} />
      {coin}
    </g>
  );
}

export function StoryArt({ state, className, ref }: { state: ArtState; className?: string; ref?: Ref<SVGSVGElement> }) {
  const clip = useId();
  const done = (beat: number) => state >= beat;
  const split = state === 2;
  const paid = state === 3;
  const level = state === 1 ? LEVEL.full : state === 2 ? LEVEL.low : 0;

  // The wall under its top course: running bond, so every other course starts with a half brick.
  const wall: ReactNode[] = [];
  for (let r = 1; r < 4; r++) {
    const y = WALL_TOP.y + r * 26;
    if (r % 2 === 0) WALL_TOP.xs.forEach((x) => wall.push(<rect key={`${r}-${x}`} x={x} y={y} width={WALL_TOP.w} height={WALL_TOP.h} rx="8" />));
    else wall.push(
      <rect key={`${r}-a`} x="410" y={y} width="16" height={WALL_TOP.h} rx="6" />,
      <rect key={`${r}-b`} x="431" y={y} width={WALL_TOP.w} height={WALL_TOP.h} rx="8" />,
      <rect key={`${r}-c`} x="474" y={y} width={WALL_TOP.w} height={WALL_TOP.h} rx="8" />,
      <rect key={`${r}-d`} x="517" y={y} width="17" height={WALL_TOP.h} rx="6" />,
    );
  }

  return (
    <svg ref={ref} className={className} viewBox={ART_BOX} aria-hidden="true" focusable="false" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 424H704" fill="none" stroke={STRUCT} strokeWidth="6" />

      {/* The pipe: funnel, the run down and along, and the fee running through it. */}
      <path d="M160 298H212L198 322H174Z" fill={STRUCT} stroke={STRUCT} strokeWidth="6" />
      <path d="M186 322V372Q186 388 202 388H322" fill="none" stroke={STRUCT} strokeWidth="24" />
      <path d="M186 322V372Q186 388 202 388H322" fill="none" stroke="var(--deep-2)" strokeWidth="10" />
      <path data-g="flow" d="M186 322V372Q186 388 202 388H322" fill="none" stroke="var(--mark-white)" strokeWidth="10" pathLength={1} strokeDasharray="1 1" strokeDashoffset={done(1) ? 0 : 1} opacity={done(1) ? 1 : 0} />

      {/* The vault: a soft safe with a round window that shows how much is inside. */}
      <g data-g="vault">
        <rect x="436" y="318" width="18" height="26" rx="7" fill={STRUCT} />
        <rect x="318" y="300" width="120" height="124" rx="22" fill="var(--mint-soft)" stroke={OUT} strokeWidth="6" />
        <rect x="332" y="314" width="92" height="96" rx="14" fill="var(--mint-pale)" />
        <circle cx="378" cy="362" r="30" fill={STRUCT} />
        <defs><clipPath id={clip}><circle cx="378" cy="362" r="26" /></clipPath></defs>
        <g clipPath={`url(#${clip})`}>
          <rect data-g="level" x="348" y="390" width="60" height="60" fill="var(--mark-white)" transform={level ? `translate(0 ${level})` : undefined} />
        </g>
        <circle cx="378" cy="362" r="30" fill="none" stroke={OUT} strokeWidth="5" />
        <path d="M340 322h0M416 322h0M340 402h0M416 402h0" fill="none" stroke={OUT} strokeWidth="7" />
      </g>

      {/* The hand pump. Poomp rides the end of its handle. */}
      <rect x="90" y="404" width="56" height="20" rx="9" fill={STRUCT} />
      <path d="M134 232H170Q186 232 186 248V256" fill="none" stroke={OUT} strokeWidth="28" />
      <path d="M134 232H170Q186 232 186 248V256" fill="none" stroke="var(--green)" strokeWidth="18" />
      <rect x="100" y="188" width="36" height="220" rx="14" fill="var(--green)" stroke={OUT} strokeWidth="5" />
      <rect x="108" y="206" width="8" height="150" rx="4" fill="var(--green-light)" />
      <rect x="93" y="172" width="50" height="24" rx="11" fill="var(--green-shade)" stroke={OUT} strokeWidth="5" />
      <g data-g="handle" transform={state === 0 ? `rotate(-13 ${PIVOT})` : undefined}>
        <path d="M118 176 32 152" fill="none" stroke={OUT} strokeWidth="13" />
        <path d="M118 176 32 152" fill="none" stroke="var(--butter)" strokeWidth="5" />
        <circle cx="118" cy="176" r="8" fill="var(--butter)" stroke={OUT} strokeWidth="4" />
        <Place x={50} y={123} scale={0.33} rotate={-9}><ScenePoomp pose={paid ? "happy" : "looking"} /></Place>
      </g>

      {/* Fee drops: plain until the vault gives them a colour. */}
      {[2, 18, 36].map((dy, k) => (
        <circle key={k} data-g="drop" cx="186" cy="266" r="9" fill="var(--mark-white)" stroke={OUT} strokeWidth="4" opacity={state === 0 ? 1 : 0} transform={state === 0 ? `translate(0 ${dy})` : undefined} />
      ))}

      {/* Three streams, one colour each. */}
      {STREAMS.map((st) => (
        <g key={st.id} data-g="stream" opacity={split ? 1 : paid ? 0.28 : 0}>
          <path d={st.d} fill="none" stroke={OUT} strokeWidth="15" pathLength={1} strokeDasharray="1 1" strokeDashoffset={done(2) ? 0 : 1} />
          <path d={st.d} fill="none" stroke={st.tone} strokeWidth="8" pathLength={1} strokeDasharray="1 1" strokeDashoffset={done(2) ? 0 : 1} />
        </g>
      ))}

      {/* The supply wall. Its top course is what a burn takes away; dashed places show where bricks were. */}
      <rect x="402" y="156" width="140" height="8" rx="4" fill={STRUCT} />
      <g fill="none" stroke={OUT} strokeWidth="2.5" strokeDasharray="5 5" opacity="0.55">
        {WALL_TOP.xs.map((x) => <rect key={x} x={x} y={WALL_TOP.y} width={WALL_TOP.w} height={WALL_TOP.h} rx="8" />)}
      </g>
      <g fill="var(--green-shade)" stroke={OUT} strokeWidth="3.5">
        {wall}
        {WALL_TOP.xs.map((x) => <rect key={x} data-g="pop" x={x} y={WALL_TOP.y} width={WALL_TOP.w} height={WALL_TOP.h} rx="8" opacity={paid ? 0 : 1} />)}
      </g>

      {/* The holders (three wallets) and the creator (one wallet in a hard hat). A coin shows on each once it is paid. */}
      {HOLDER_WALLETS.map((w, k) => (
        <g key={k} data-g="holder">
          <Wallet x={w.x} y={w.y} coin={<circle data-g="hcoin" cx={w.x + 34} cy={w.y + 1} r="10" fill="var(--fee-holders)" stroke={OUT} strokeWidth="3.5" opacity={paid ? 1 : 0} />} />
        </g>
      ))}
      <g data-g="creator">
        <Wallet x={646} y={84} w={56} h={42} coin={<circle data-g="ccoin" cx="700" cy="122" r="12" fill="var(--fee-creator)" stroke={OUT} strokeWidth="3.5" opacity={paid ? 1 : 0} />} />
        <g data-g="hat"><Place x={672} y={85} scale={0.52} rotate={-6}><HardHat /></Place></g>
      </g>

      {/* The bricks: each stream stacks its share. */}
      {(Object.keys(STACKS) as (keyof typeof STACKS)[]).map((id) => STACKS[id].ys.map((y, k) => (
        <rect key={`${id}-${k}`} data-g="brick" data-brick={`${id}-${k}`} x={STACKS[id].x} y={y} width={BRICK.w} height={BRICK.h} rx="9" fill={STACKS[id].tone} stroke={OUT} strokeWidth="4" opacity={split ? 1 : 0} />
      )))}
    </svg>
  );
}
