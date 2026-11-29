import { useId, type CSSProperties, type Ref } from "react";
import { MarkArt, PoompArt, type MarkPalette, type Pose } from "./brick-art";

export type { Pose };
export { POSES } from "./brick-art";

// Poomp's colours, from app/globals.css.
export const POOMP_TOKENS: MarkPalette = {
  mint: "var(--green)",
  mintShade: "var(--green-shade)",
  mintLight: "var(--green-light)",
  white: "var(--mark-white)",
  shade: "var(--mark-shade)",
  outline: "var(--outline)",
  tongue: "var(--blush)",
};

/** The mark: poomp tilted, a two-tone brick with a marker outline, googly eyes and a tongue. Our own parody mascot.
 *  Decorative unless it gets a title. */
export function BrickMark({ size = 40, title, className }: { size?: number; title?: string; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 320 320" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title} focusable="false">
      <MarkArt p={POOMP_TOKENS} />
    </svg>
  );
}

/** The mark beside the name, in the display face. */
export function Wordmark({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <span className={className} style={{ display: "inline-flex", alignItems: "center", gap: "0.35em", fontFamily: "var(--font-display)", fontWeight: 700, letterSpacing: "var(--track-display)", fontSize: `${size / 32}rem`, lineHeight: 1 }}>
      <BrickMark size={Math.round(size * 1.3)} />
      <span>build on poomp</span>
    </span>
  );
}

/**
 * Poomp as a character: untilted (each place tilts it with CSS), in one of six poses. Always decorative.
 * Size it with CSS width; the box is 400 by 262. For pose "looking" the pupils follow the CSS variables
 * --look-x and --look-y (each -1 to 1): set them on this element or use components/poomp-look.ts.
 */
export function Poomp({ pose = "idle", className, style, ref }: { pose?: Pose; className?: string; style?: CSSProperties; ref?: Ref<SVGSVGElement> }) {
  const clipId = useId();
  return (
    <svg ref={ref} className={className} style={style} viewBox="-200 -131 400 262" data-poomp={pose} aria-hidden="true" focusable="false">
      <PoompArt p={POOMP_TOKENS} pose={pose} clipId={clipId} />
    </svg>
  );
}
