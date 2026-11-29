/**
 * Reads a duration token from app/globals.css in milliseconds. The production stylesheet is minified, so "480ms"
 * arrives as ".48s": a bare parseFloat would read that as 0.48 and every timer built on it would fire at once.
 */
export function cssMs(name: string, fallback: number, el: Element = document.documentElement): number {
  const raw = getComputedStyle(el).getPropertyValue(name).trim();
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  return raw.endsWith("ms") ? n : raw.endsWith("s") ? n * 1000 : n;
}
