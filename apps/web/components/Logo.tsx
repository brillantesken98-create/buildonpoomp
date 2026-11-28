import type { CSSProperties } from "react";
import { BrickArms, BrickBody, BrickFace, MarkArt, type MarkPalette, type Pose } from "./brick-art";

export type { Pose };

// The mark's colours, from app/globals.css.
const TOKENS: MarkPalette = {
  mint: "var(--accent)",
  mintShade: "var(--mark-mint-shade)",
  mintLight: "var(--mark-mint-light)",
  white: "var(--mark-white)",
  shade: "var(--mark-shade)",
  outline: "var(--mark-outline)",
  tongue: "var(--danger)",
};

// The mark: a tilted two-tone brick with a marker outline, googly eyes and a tongue. Our own parody mascot.
export function BrickMark({ size = 40, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 320 320" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <MarkArt p={TOKENS} />
    </svg>
  );
}

export function Wordmark({ size = 40 }: { size?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", fontWeight: 600, letterSpacing: "-0.03em", fontSize: size * 0.5, lineHeight: 1 }}>
      <BrickMark size={Math.round(size * 1.25)} />
      <span>build on poomp</span>
    </span>
  );
}

/** The brick as a recurring character: the mark's own drawing, untilted (each place tilts it), in a few poses. Always decorative. */
export function BrickGuy({ pose = "derp", className, style }: { pose?: Pose; className?: string; style?: CSSProperties }) {
  return (
    <svg className={className} style={style} viewBox="-200 -131 400 262" aria-hidden="true" focusable="false">
      <g strokeLinejoin="round" strokeLinecap="round">
        <BrickArms p={TOKENS} pose={pose} />
        <BrickBody p={TOKENS} />
        <BrickFace p={TOKENS} pose={pose} />
      </g>
    </svg>
  );
}

/** The mascot's googly eyes on their own, laid over a found picture. The picture file is never edited. */
export function GooglyEyes({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg className={className} style={style} viewBox="0 0 30 16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.9" fill="var(--mark-white)" stroke="var(--mark-outline)" strokeWidth="1.8" />
      <circle cx="22.6" cy="7" r="4.6" fill="var(--mark-white)" stroke="var(--mark-outline)" strokeWidth="1.8" />
      <circle cx="6" cy="10" r="2.9" fill="var(--mark-outline)" />
      <circle cx="24.2" cy="5.4" r="2" fill="var(--mark-outline)" />
    </svg>
  );
}
