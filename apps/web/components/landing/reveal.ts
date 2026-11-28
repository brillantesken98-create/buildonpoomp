import type { CSSProperties } from "react";
/** Stagger index for a [data-reveal] element. */
export const stagger = (i: number) => ({ "--i": i }) as CSSProperties;
