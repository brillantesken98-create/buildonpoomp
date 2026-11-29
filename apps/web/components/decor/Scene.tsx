// Drawn scenes: the props from poomp's X banner (tools/logo/banner-work/scene), redrawn flat and round for a light
// ground. Every prop is drawn around its own origin with the ground at y = 0 and up as negative y, so a scene is
// built by placing props: <Scene viewBox="0 0 600 360"><Place x={120} y={340}><HalfWall /></Place>...</Scene>.
// Colours are the --scene-* tokens (app/globals.css); outlines are poomp's marker outline.
import { useId, type CSSProperties, type ReactNode } from "react";
import { PoompArt, type Pose } from "@/components/brick-art";
import { POOMP_TOKENS } from "@/components/Logo";
import s from "./decor.module.css";

const OUT = "var(--outline)";
const STRUCT = "var(--scene-structure)";
const BRICKS = ["var(--scene-brick-a)", "var(--scene-brick-b)", "var(--scene-brick-c)", "var(--scene-brick-d)"];

type SceneProps = {
  /** The drawing's own coordinate box. Keep the origin at 0 0. */
  viewBox?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
};

/** The frame of a drawn scene: an inline SVG, decorative, round caps and joins, no pointer events. Size it with CSS. */
export function Scene({ viewBox = "0 0 600 360", className, style, children }: SceneProps) {
  return (
    <svg className={className ? `${s.scene} ${className}` : s.scene} style={style} viewBox={viewBox} aria-hidden="true" focusable="false" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

/** Puts a prop somewhere in the scene: x, y is where its ground point lands. */
export function Place({ x = 0, y = 0, scale = 1, rotate = 0, children }: { x?: number; y?: number; scale?: number; rotate?: number; children: ReactNode }) {
  return <g transform={`translate(${x} ${y}) rotate(${rotate}) scale(${scale})`}>{children}</g>;
}

/** Poomp inside a scene (his brick is about 284 wide and 172 tall at scale 1; the origin is his middle, not his feet). */
export function ScenePoomp({ pose = "idle" }: { pose?: Pose }) {
  const clipId = useId();
  return <PoompArt p={POOMP_TOKENS} pose={pose} clipId={clipId} />;
}

/** The half-built wall: courses of soft bricks stepping down to the right, one brick left crooked on top. About 50 per brick wide. */
export function HalfWall({ cols = 5, rows = 3, crooked = true }: { cols?: number; rows?: number; crooked?: boolean }) {
  const W = 46, H = 20, G = 4;
  const bricks: ReactNode[] = [];
  for (let r = 0; r < rows; r++) {
    const n = cols - r;
    const off = (r % 2) * (W + G) / 2;
    for (let c = 0; c < n; c++) {
      bricks.push(<rect key={`${r}-${c}`} x={c * (W + G) + off} y={-(r + 1) * (H + G) + G} width={W} height={H} rx="7" fill={BRICKS[(c * 3 + r * 5 + (c === 1 ? 2 : 0)) % (r === 0 ? 2 : 4)]} />);
    }
  }
  const topY = -rows * (H + G);
  return (
    <g>
      {bricks}
      {crooked ? <rect x="0" y="0" width={W} height={H} rx="7" fill={BRICKS[1]} stroke={OUT} strokeWidth="4" transform={`translate(${(rows % 2) * (W + G) / 2 + 6} ${topY - 6}) rotate(-13)`} /> : null}
    </g>
  );
}

/** The work lamp on its pole, with its cone of light (a flat butter wedge). The shade hangs at x = 0; the pole stands at x = 130. */
export function WorkLamp({ cone = true }: { cone?: boolean }) {
  return (
    <g>
      {cone ? <path d="M-28-200 28-200 150 0-150 0Z" fill="var(--scene-light)" opacity="0.55" /> : null}
      <rect x="124" y="-238" width="11" height="238" rx="5.5" fill={STRUCT} />
      <rect x="-4" y="-238" width="139" height="9" rx="4.500" fill={STRUCT} />
      <path d="M-36-204 36-204 22-228-22-228Z" fill={STRUCT} stroke={STRUCT} strokeWidth="6" />
      <rect x="-27" y="-204" width="54" height="8" rx="4" fill="var(--green-light)" stroke={OUT} strokeWidth="3" />
    </g>
  );
}

/** The crane with a brick dangling from it. The mast stands at x = 0, 300 tall; the brick hangs at x = 150 and sways. */
export function Crane({ sway = true }: { sway?: boolean }) {
  return (
    <g>
      <rect x="-8" y="-300" width="16" height="300" rx="6" fill={STRUCT} />
      <rect x="-96" y="-300" width="300" height="11" rx="5.500" fill={STRUCT} />
      <path d="M0-338 13-300-13-300Z" fill={STRUCT} stroke={STRUCT} strokeWidth="6" />
      <path d="M0-334 196-296M0-334-90-296" fill="none" stroke={STRUCT} strokeWidth="4" />
      <rect x="-96" y="-294" width="44" height="32" rx="8" fill={STRUCT} />
      <g className={sway ? s.sway : undefined}>
        <path d="M150-290 150-214" fill="none" stroke={STRUCT} strokeWidth="4" />
        <path d="M136-214 164-214M140-212 124-194M160-212 176-194" fill="none" stroke={STRUCT} strokeWidth="5" />
        <rect x="114" y="-194" width="72" height="30" rx="9" fill={BRICKS[1]} stroke={OUT} strokeWidth="5" />
      </g>
    </g>
  );
}

/** The moon with a ladder leaning on it. The ladder's feet are at the origin; the moon sits up and to the right. */
export function LadderMoon() {
  const rails = "M-34 0 42-168M-2 0 74-168";
  const rungs = "M-22-26 10-26M-10-54 22-54M2-82 34-82M14-110 46-110M26-138 58-138";
  return (
    <g>
      <circle cx="92" cy="-214" r="74" fill="var(--scene-moon)" stroke={OUT} strokeWidth="6" />
      <circle cx="66" cy="-236" r="13" fill="var(--mark-shade)" />
      <circle cx="116" cy="-196" r="9" fill="var(--mark-shade)" />
      <circle cx="100" cy="-250" r="6" fill="var(--mark-shade)" />
      <path d={`${rails}${rungs}`} fill="none" stroke={OUT} strokeWidth="13" />
      <path d={`${rails}${rungs}`} fill="none" stroke="var(--scene-brick-c)" strokeWidth="6" />
    </g>
  );
}

/** The lonely door: a door in its frame with no wall around it. 84 wide, 116 tall. */
export function LonelyDoor() {
  return (
    <g>
      <rect x="-42" y="-116" width="84" height="116" rx="12" fill="var(--scene-brick-c)" stroke={OUT} strokeWidth="6" />
      <rect x="-30" y="-104" width="60" height="104" rx="7" fill="var(--scene-brick-a)" stroke={OUT} strokeWidth="5" />
      <rect x="-20" y="-94" width="40" height="32" rx="6" fill="var(--scene-brick-b)" />
      <circle cx="18" cy="-48" r="6" fill="var(--scene-brick-c)" stroke={OUT} strokeWidth="4" />
    </g>
  );
}

/** The paint bucket, tipped over, with its spill of green paint running to the right. */
export function PaintBucket() {
  return (
    <g>
      <path d="M26-6C52-22 112-20 150-8 172 0 160 12 132 11 92 14 40 14 20 8 8 4 14-1 26-6Z" fill="var(--scene-brick-b)" stroke={OUT} strokeWidth="5" />
      <g transform="translate(0 -26) rotate(74)">
        <path d="M-22-24 22-24 16 22-16 22Z" fill="var(--scene-prop)" stroke={OUT} strokeWidth="6" />
        <ellipse cx="0" cy="-24" rx="22" ry="7" fill="var(--scene-brick-b)" stroke={OUT} strokeWidth="6" />
      </g>
    </g>
  );
}

/** The banana peel. About 140 wide. */
export function BananaPeel() {
  return (
    <g transform="translate(0 -12) scale(1.5)" stroke={OUT} strokeWidth="4">
      <path d="M0-4C-18-20-38-8-44 8-28 2-14 4 0 8Z" fill="var(--scene-brick-c)" />
      <path d="M0-4C18-22 40-10 46 8 30 2 14 4 0 8Z" fill="var(--scene-brick-c)" />
      <path d="M-6-2C-6-22 6-22 6-2 4 6-4 6-6-2Z" fill="var(--scene-brick-c)" />
      <path d="M-3-19 3-19" strokeWidth="6" />
    </g>
  );
}

/** The hard hat. About 100 wide. */
export function HardHat() {
  return (
    <g stroke={OUT} strokeWidth="6">
      <path d="M-36-8C-36-48 36-48 36-8Z" fill="var(--scene-brick-c)" />
      <path d="M-6-38C-6-46 6-46 6-38L6-10-6-10Z" fill="var(--scene-brick-d)" strokeWidth="4" />
      <rect x="-48" y="-13" width="96" height="13" rx="6.500" fill="var(--scene-brick-c)" />
    </g>
  );
}

/** A soft line of ground for props to stand on. `width` in scene units, centred on the origin. */
export function Ground({ width = 400 }: { width?: number }) {
  return <path d={`M${-width / 2} 0H${width / 2}`} fill="none" stroke={STRUCT} strokeWidth="6" />;
}
