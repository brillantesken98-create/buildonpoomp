// Poomp's drawing, shared by the site (CSS tokens) and by generated images (literal colours).
// The brick sits centred on 0,0, about 284 wide and 172 tall, with a chunky marker outline.
// Redrawn rounder for the one-page design: every corner is a generous curve and the old sharp chipped corner is a
// soft rounded nick (top right). Same two-tone split, seam, googly eyes and tongue.
import type { CSSProperties, ReactNode } from "react";

export type Pose = "idle" | "looking" | "happy" | "oops" | "hiding" | "sleepy";
export const POSES: readonly Pose[] = ["idle", "looking", "happy", "oops", "hiding", "sleepy"];
export type MarkPalette = { mint: string; mintShade: string; mintLight: string; white: string; shade: string; outline: string; tongue: string };

// The outline: left side up, along the top, into the rounded nick, down the right, back along the bottom.
export const BODY = "M-142-44C-142-70-128-84-104-84L80-86C92-86 100-80 100-68 100-56 106-48 118-48L124-48C134-48 142-40 142-30L140 50C140 72 126 84 104 84L-106 86C-128 86-142 74-142 52Z";
export const LEFT = "M-142-44C-142-70-128-84-104-84L-8-85-2 85-106 86C-128 86-142 74-142 52Z";

// Where each eye sits, and how far its pupil can travel when it is pointed (see the "looking" pose).
const BIG = { cx: -52, cy: -14, r: 30, reach: 13 };
const SMALL = { cx: 42, cy: -22, r: 21, reach: 9 };

// Pupil centres and sizes: big eye, then small eye.
const PUPILS: Record<Pose, [number, number, number, number, number, number]> = {
  idle: [-62, -4, 12, 50, -30, 8],
  looking: [BIG.cx, BIG.cy, 13, SMALL.cx, SMALL.cy, 9],
  happy: [-52, -27, 12, 42, -32, 8],
  oops: [-66, -22, 11, 54, -12, 8],
  hiding: [-58, -30, 12, 37, -34, 8],
  sleepy: [-52, -1, 11, 42, -11, 7],
};

/** Arms sit behind the brick: a fat outline stroke with a thinner coloured one on top. */
function Arm({ d, fill, p }: { d: string; fill: string; p: MarkPalette }) {
  return (
    <>
      <path d={d} fill="none" stroke={p.outline} strokeWidth="30" />
      <path d={d} fill="none" stroke={fill} strokeWidth="12" />
    </>
  );
}

/** The two-tone brick: mint left, off-white right, the seam overshooting both edges, the rounded nick top right. */
export function BrickBody({ p, simple = false }: { p: MarkPalette; simple?: boolean }) {
  const w = simple ? 22 : 13;
  return (
    <>
      <path d={BODY} fill={p.white} stroke={p.outline} strokeWidth={w} />
      <path d={LEFT} fill={p.mint} />
      {simple ? null : (
        <>
          <path d="M122-30C128-4 126 38 122 56 120 66 106 68 106 58 110 28 110-6 106-32 106-42 120-40 122-30Z" fill={p.shade} />
          <path d="M-120 18C-124 42-116 60-98 66" fill="none" stroke={p.mintShade} strokeWidth="12" />
          <path d="M-114-56C-106-64-92-64-82-60" fill="none" stroke={p.mintLight} strokeWidth="9" />
        </>
      )}
      <path d={simple ? "M-9-88-1 88" : "M-11-100 3 99"} fill="none" stroke={p.outline} strokeWidth={simple ? 16 : 10} />
      <path d={BODY} fill="none" stroke={p.outline} strokeWidth={w} />
    </>
  );
}

export function BrickArms({ p, pose }: { p: MarkPalette; pose: Pose }) {
  if (pose === "oops") return <><Arm d="M-130 26-174-8" fill={p.mint} p={p} /><Arm d="M130 24 174-10" fill={p.white} p={p} /></>;
  if (pose === "happy") return <><Arm d="M-98-72-118-112" fill={p.mint} p={p} /><Arm d="M66-74 86-114" fill={p.white} p={p} /></>;
  if (pose === "hiding") return <><Arm d="M-104-80-104-98" fill={p.mint} p={p} /><Arm d="M84-82 84-100" fill={p.white} p={p} /></>;
  return null;
}

// A pointed pupil: the pose "looking" reads --look-x and --look-y (each from -1 to 1) from the nearest element that
// sets them, usually the <svg> itself. components/poomp-look.ts sets them from a screen coordinate.
const pointed = (reach: number): CSSProperties => ({ transform: `translate(calc(var(--look-x, 0) * ${reach}px), calc(var(--look-y, 0) * ${reach}px))` });

export function BrickFace({ p, pose }: { p: MarkPalette; pose: Pose }) {
  const [ax, ay, ar, bx, by, br] = PUPILS[pose];
  const looking = pose === "looking";
  let mouth: ReactNode = null;
  if (pose === "idle") {
    mouth = (
      <>
        <path d="M-40 40C-10 52 30 50 58 36" fill="none" stroke={p.outline} strokeWidth="10" />
        <path d="M4 48C2 72 10 84 24 82 36 80 38 64 34 46Z" fill={p.tongue} stroke={p.outline} strokeWidth="8" />
      </>
    );
  } else if (pose === "oops") {
    mouth = (
      <>
        <path d="M-38 48C-24 36-10 58 6 48 22 38 38 58 56 42" fill="none" stroke={p.outline} strokeWidth="10" />
        <path d="M96-112C104-98 110-90 110-82 110-72 102-66 96-66 90-66 82-72 82-82 82-90 88-98 96-112Z" fill={p.mintLight} stroke={p.outline} strokeWidth="7" />
      </>
    );
  } else if (pose === "happy") {
    mouth = (
      <>
        <path d="M-42 32C-10 42 30 40 60 28 58 62 38 74 12 74-14 74-36 60-42 32Z" fill={p.outline} stroke={p.outline} strokeWidth="9" />
        <path d="M-12 62C-4 50 22 48 34 60 26 68 2 70-12 62Z" fill={p.tongue} />
      </>
    );
  } else if (pose === "looking") {
    mouth = <circle cx="8" cy="48" r="8" fill={p.outline} />;
  } else if (pose === "sleepy") {
    mouth = (
      <>
        <path d="M-14 50 30 46" fill="none" stroke={p.outline} strokeWidth="10" />
        <path d="M92-118 112-120 94-98 114-100M124-146 138-148 126-132 140-134" fill="none" stroke={p.outline} strokeWidth="7" />
      </>
    );
  }
  return (
    <>
      <circle cx={BIG.cx} cy={BIG.cy} r={BIG.r} fill={p.white} stroke={p.outline} strokeWidth="9" />
      <circle cx={SMALL.cx} cy={SMALL.cy} r={SMALL.r} fill={p.white} stroke={p.outline} strokeWidth="9" />
      <circle cx={ax} cy={ay} r={ar} fill={p.outline} style={looking ? pointed(BIG.reach) : undefined} data-pupil="" />
      <circle cx={bx} cy={by} r={br} fill={p.outline} style={looking ? pointed(SMALL.reach) : undefined} data-pupil="" />
      {pose === "sleepy" ? (
        <>
          <path d="M-82-12A30 30 0 0 1-22-12Z" fill={p.mint} stroke={p.outline} strokeWidth="9" />
          <path d="M21-20A21 21 0 0 1 63-20Z" fill={p.shade} stroke={p.outline} strokeWidth="9" />
        </>
      ) : null}
      {mouth}
    </>
  );
}

/** Poomp whole, untilted, in one pose. The box to draw it in is -200 -131 400 262 (the arms reach past the brick).
 *  "hiding" drops the brick so only its top half and fingertips show: sit the box's bottom third on an edge. */
export function PoompArt({ p, pose, clipId }: { p: MarkPalette; pose: Pose; clipId?: string }) {
  if (pose === "hiding") {
    const id = clipId ?? "poomp-hide";
    return (
      <g strokeLinejoin="round" strokeLinecap="round">
        <clipPath id={id}><rect x="-200" y="-131" width="400" height="176" /></clipPath>
        <g clipPath={`url(#${id})`}>
          <g transform="translate(0 70)">
            <BrickBody p={p} />
            <BrickFace p={p} pose={pose} />
            <BrickArms p={p} pose={pose} />
          </g>
        </g>
      </g>
    );
  }
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <BrickArms p={p} pose={pose} />
      <BrickBody p={p} />
      <BrickFace p={p} pose={pose} />
    </g>
  );
}

/** The mark: tilted, with the idle face. Box is 320 by 320. `simple` is the small-size drawing (favicon). */
export function MarkArt({ p, simple = false }: { p: MarkPalette; simple?: boolean }) {
  if (simple) {
    return (
      <g transform="translate(160 160) rotate(-32) scale(1.02)" strokeLinejoin="round" strokeLinecap="round">
        <BrickBody p={p} simple />
        <circle cx="-68" cy="0" r="40" fill={p.white} />
        <circle cx="-76" cy="8" r="24" fill={p.outline} />
        <circle cx="62" cy="-2" r="34" fill={p.outline} />
        <circle cx="70" cy="-10" r="14" fill={p.white} />
      </g>
    );
  }
  return (
    <g transform="translate(160 160) rotate(-32)" strokeLinejoin="round" strokeLinecap="round">
      <BrickBody p={p} />
      <BrickFace p={p} pose="idle" />
    </g>
  );
}
