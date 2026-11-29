import { MarkArt, type MarkPalette } from "@/components/brick-art";

// Shared drawing for generated images (Open Graph, apple icon). Satori cannot read CSS variables,
// so the palette from app/globals.css is mirrored here: keep the two in step.
export const OG = { green: "#4ed290", cream: "#f1fbf2", ink: "#1f3329", muted: "#284235", butter: "#ffe7a3", peach: "#ffd3b8", blush: "#ffc7d4", outline: "#0c3630" } as const;
const MARK: MarkPalette = { mint: OG.green, mintShade: "#2fa873", mintLight: "#c9f5e0", white: "#fcfcfc", shade: "#bad2d2", outline: OG.outline, tongue: OG.blush };

/** The brick mark from components/Logo.tsx with literal colours. `simple` is the small-size drawing. */
export function OgMark({ width, simple = false }: { width: number; simple?: boolean }) {
  return (
    <svg width={width} height={width} viewBox="0 0 320 320">
      <MarkArt p={MARK} simple={simple} />
    </svg>
  );
}
