import type { CSSProperties } from "react";
import { Sticker } from "@/components/ui/Tag";

// Ready stickers, in poomp's voice. Jokes may be misspelled; "devnet only" is a fact and is not.
export const STICKER_PRESETS = {
  devnet: { text: "devnet only", tone: "butter", shape: "pill", tilt: -7 },
  brain: { text: "1 brain cel", tone: "blush", shape: "pill", tilt: 6 },
  norug: { text: "no rug pls", tone: "peach", shape: "pill", tilt: -4 },
  brick: { text: "am brick", tone: "cream", shape: "round", tilt: 9 },
  door: { text: "is door", tone: "cream", shape: "pill", tilt: -6 },
  moon: { text: "moon closd", tone: "butter", shape: "pill", tilt: 5 },
  wip: { text: "stil bilding", tone: "green", shape: "pill", tilt: -9 },
} as const;
export type StickerName = keyof typeof STICKER_PRESETS;

/** One of the ready stickers. Decorative: hidden from screen readers, never a heading, never the only place a fact lives. */
export function PresetSticker({ name, size = "m", tilt, className, style }: { name: StickerName; size?: "s" | "m" | "l"; tilt?: number; className?: string; style?: CSSProperties }) {
  const p = STICKER_PRESETS[name];
  return <Sticker tone={p.tone} shape={p.shape} size={size} tilt={tilt ?? p.tilt} className={className} style={style}>{p.text}</Sticker>;
}
