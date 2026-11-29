import type { CSSProperties, ElementType, HTMLAttributes, ReactNode } from "react";
import s from "./ui.module.css";

export type Tone = "green" | "butter" | "peach" | "blush" | "mint" | "cream";

/** A small fully round label ("example", "locked", "devnet"). Real information, so it is read aloud. */
export function Tag({ tone = "mint", icon, children, className }: { tone?: Tone | "deep"; icon?: ReactNode; children: ReactNode; className?: string }) {
  return <span className={className ? `${s.tag} ${className}` : s.tag} data-tone={tone}>{icon}{children}</span>;
}

type StickerProps = {
  children: ReactNode;
  tone?: Exclude<Tone, "mint">;
  shape?: "pill" | "round";
  size?: "s" | "m" | "l";
  /** Degrees. Stickers are never straight. */
  tilt?: number;
  /** Decoration by default (hidden from screen readers, no pointer events). Set false if the words are information. */
  decorative?: boolean;
  className?: string;
  style?: CSSProperties;
};

/** Two or three words stuck on at an angle, like a sticker on a laptop. Never a heading. */
export function Sticker({ children, tone = "butter", shape = "pill", size = "m", tilt = -6, decorative = true, className, style }: StickerProps) {
  return (
    <span className={className ? `${s.sticker} ${className}` : s.sticker} data-tone={tone} data-shape={shape} data-size={size} aria-hidden={decorative ? true : undefined} style={{ "--tilt": `${tilt}deg`, ...style } as CSSProperties}>
      {children}
    </span>
  );
}

type TileProps<T extends ElementType> = {
  as?: T;
  /** Default: one tone step from the field (--tile). "slot" is the dashed empty place. */
  tone?: Tone | "paper" | "soft" | "slot";
  pad?: "none" | "s" | "m" | "l";
  className?: string;
  children?: ReactNode;
} & Omit<HTMLAttributes<HTMLElement>, "className" | "children">;

/** A rounded surface: the one large radius, a tone step instead of a line or a shadow. */
export function Tile<T extends ElementType = "div">({ as, tone, pad = "m", className, children, ...rest }: TileProps<T>) {
  const Tag = (as ?? "div") as ElementType;
  return <Tag className={className ? `${s.tile} ${className}` : s.tile} data-tone={tone} data-pad={pad === "m" ? undefined : pad} {...rest}>{children}</Tag>;
}
