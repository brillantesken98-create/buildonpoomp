import { MarkArt, type MarkPalette } from "@/components/brick-art";

// Shared drawing for generated images (Open Graph, apple icon). Satori cannot read CSS variables,
// so the palette from app/globals.css is mirrored here.
export const OG = { bg: "#121512", ink: "#f3f6ec", muted: "#a3ab9f", accent: "#4ed290", accentInk: "#0c3630", danger: "#ff8a7a" } as const;
const MARK: MarkPalette = { mint: OG.accent, mintShade: "#2fa873", mintLight: "#c9f5e0", white: "#fcfcfc", shade: "#bad2d2", outline: OG.accentInk, tongue: OG.danger };

/** The brick mark from components/Logo.tsx with literal colours. */
export function OgMark({ width }: { width: number }) {
  return (
    <svg width={width} height={width} viewBox="0 0 320 320">
      <MarkArt p={MARK} />
    </svg>
  );
}
