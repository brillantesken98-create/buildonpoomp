import type { CSSProperties, ElementType, HTMLAttributes, ReactNode } from "react";

/** How a part arrives when its panel or dialog is shown (keyframes in app/globals.css). */
export type RevealManner = "rise" | "fade" | "lay" | "side" | "settle" | "pop";

/** Spread onto any element: `<p {...reveal("rise", 1)}>`. `i` is its place in the stagger (0 to 4). */
export function reveal(manner: RevealManner = "rise", i = 0): { "data-reveal": RevealManner; style: CSSProperties } {
  return { "data-reveal": manner, style: { "--i": i } as CSSProperties };
}

type RevealProps<T extends ElementType> = { as?: T; manner?: RevealManner; i?: number; className?: string; style?: CSSProperties; children?: ReactNode } & Omit<HTMLAttributes<HTMLElement>, "className" | "style" | "children">;

/**
 * Wraps a part so it arrives softly each time its panel (or dialog) is shown: words rise, tiles are laid from above,
 * pictures come from the side, interface fragments settle, stickers pop, long text fades. CSS only; still and fully
 * visible under reduced motion and without scripts. Never wrap a panel's title, and never a form field.
 */
export function Reveal<T extends ElementType = "div">({ as, manner = "rise", i = 0, className, style, children, ...rest }: RevealProps<T>) {
  const Tag = (as ?? "div") as ElementType;
  return <Tag className={className} data-reveal={manner} style={{ "--i": i, ...style } as CSSProperties} {...rest}>{children}</Tag>;
}
