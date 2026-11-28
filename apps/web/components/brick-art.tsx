// The brick's drawing, shared by the site (CSS tokens) and by generated images (literal colours).
// Coordinates are the approved mark's own (tools/logo/src/brick.svg): the brick sits centred on 0,0,
// about 282 wide and 170 tall, with a chunky marker outline.
import type { ReactNode } from "react";

export type Pose = "derp" | "shrug" | "yay" | "stare" | "sleepy";
export type MarkPalette = { mint: string; mintShade: string; mintLight: string; white: string; shade: string; outline: string; tongue: string };

const BODY = "M-136-62C-140-76-128-82-112-80L96-84 140-44C146-20 142 40 138 66 134 80 118 82 100 80L-110 84C-130 86-140 76-138 58Z";
const LEFT = "M-136-62C-140-76-128-82-112-80L-8-82-2 82-110 84C-130 86-140 76-138 58Z";

// Pupil centres and sizes: big eye, then small eye.
const PUPILS: Record<Pose, [number, number, number, number, number, number]> = {
  derp: [-62, -4, 12, 50, -30, 8],
  shrug: [-61, -25, 12, 49, -15, 8],
  yay: [-52, -27, 12, 42, -32, 8],
  stare: [-52, -14, 15, 42, -22, 11],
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

/** The two-tone brick: mint left, off-white right, seam overshooting both edges, chipped corner. */
export function BrickBody({ p, simple = false }: { p: MarkPalette; simple?: boolean }) {
  const w = simple ? 20 : 13;
  return (
    <>
      <path d={BODY} fill={p.white} stroke={p.outline} strokeWidth={w} />
      <path d={LEFT} fill={p.mint} />
      {simple ? null : (
        <>
          <path d="M120-40C128-10 126 40 122 62L104 66C110 30 110-10 104-44Z" fill={p.shade} />
          <path d="M-118 20C-122 44-116 60-100 66" fill="none" stroke={p.mintShade} strokeWidth="12" />
          <path d="M-112-58C-104-64-92-62-84-58" fill="none" stroke={p.mintLight} strokeWidth="9" />
        </>
      )}
      <path d={simple ? "M-10-86 0 86" : "M-12-100 4 98"} fill="none" stroke={p.outline} strokeWidth={simple ? 16 : 10} />
      <path d={BODY} fill="none" stroke={p.outline} strokeWidth={w} />
      {simple ? null : <path d="M96-84 100-48 140-44" fill={p.outline} stroke={p.outline} strokeWidth="8" />}
    </>
  );
}

export function BrickArms({ p, pose }: { p: MarkPalette; pose: Pose }) {
  if (pose === "shrug") return <><Arm d="M-128 26-172-8" fill={p.mint} p={p} /><Arm d="M130 24 174-10" fill={p.white} p={p} /></>;
  if (pose === "yay") return <><Arm d="M-98-70-116-108" fill={p.mint} p={p} /><Arm d="M72-72 90-110" fill={p.white} p={p} /></>;
  return null;
}

export function BrickFace({ p, pose }: { p: MarkPalette; pose: Pose }) {
  const [ax, ay, ar, bx, by, br] = PUPILS[pose];
  let mouth: ReactNode;
  if (pose === "derp") {
    mouth = (
      <>
        <path d="M-40 40C-10 52 30 50 58 36" fill="none" stroke={p.outline} strokeWidth="10" />
        <path d="M4 48C2 72 10 84 24 82 36 80 38 64 34 46Z" fill={p.tongue} stroke={p.outline} strokeWidth="8" />
      </>
    );
  } else if (pose === "shrug") {
    mouth = <path d="M-38 48C-16 36 14 58 56 40" fill="none" stroke={p.outline} strokeWidth="10" />;
  } else if (pose === "yay") {
    mouth = (
      <>
        <path d="M-42 32C-10 42 30 40 60 28 58 62 38 74 12 74-14 74-36 60-42 32Z" fill={p.outline} stroke={p.outline} strokeWidth="9" />
        <path d="M-12 62C-4 50 22 48 34 60 26 68 2 70-12 62Z" fill={p.tongue} />
      </>
    );
  } else if (pose === "stare") {
    mouth = <circle cx="8" cy="48" r="8" fill={p.outline} />;
  } else {
    mouth = <path d="M-14 50 30 46" fill="none" stroke={p.outline} strokeWidth="10" />;
  }
  return (
    <>
      <circle cx="-52" cy="-14" r="30" fill={p.white} stroke={p.outline} strokeWidth="9" />
      <circle cx="42" cy="-22" r="21" fill={p.white} stroke={p.outline} strokeWidth="9" />
      <circle cx={ax} cy={ay} r={ar} fill={p.outline} />
      <circle cx={bx} cy={by} r={br} fill={p.outline} />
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

/** The whole mark as approved: tilted, with the derp face. Box is 320 by 320. */
export function MarkArt({ p }: { p: MarkPalette }) {
  return (
    <g transform="translate(160 160) rotate(-32)" strokeLinejoin="round" strokeLinecap="round">
      <BrickBody p={p} />
      <BrickFace p={p} pose="derp" />
    </g>
  );
}
