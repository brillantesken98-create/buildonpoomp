import { Figtree, League_Spartan, Patrick_Hand } from "next/font/google";

// Both faces are fetched once at build time and served from this site: no stylesheet from another origin, no request
// to Google from the browser. next/font also writes a width-matched fallback face for each (adjustFontFallback), so
// lines break in the same places before and after the swap, and it preloads the files the first screen needs.
export const display = League_Spartan({
  subsets: ["latin"],
  weight: "700",
  display: "swap",
  variable: "--font-spartan",
  adjustFontFallback: true,
  fallback: ["Arial Black", "system-ui", "sans-serif"],
});

export const text = Figtree({
  subsets: ["latin"],
  weight: ["400", "600"],
  display: "swap",
  variable: "--font-figtree",
  adjustFontFallback: true,
  fallback: ["system-ui", "sans-serif"],
});

// Poomp's own handwriting, for his notes only (the pitch on home, a scribble beside a doodle). One weight exists.
// Preloaded: his note is the largest text on the first screen (home), so a late swap there was the page's
// largest paint and its one layout shift.
export const hand = Patrick_Hand({
  subsets: ["latin"],
  weight: "400",
  display: "swap",
  variable: "--font-patrick",
  adjustFontFallback: true,
  preload: true,
  fallback: ["Comic Sans MS", "Chalkboard SE", "cursive"],
});

export const fontVariables = `${display.variable} ${text.variable} ${hand.variable}`;
