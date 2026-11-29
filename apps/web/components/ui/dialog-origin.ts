// Carries "where was this opened from" across a soft navigation, for dialogs that are routes (/coins/[mint]).
// The card that links to the coin calls rememberOrigin(card) in its onClick; the route's dialog reads it.
type Point = { x: number; y: number };
let origin: Point | null = null;
let at = 0;
const FRESH_MS = 4000; // a navigation that takes longer than this opens from the centre

/** Call from the onClick of a <Link> that opens a route dialog. */
export function rememberOrigin(from: Element) {
  const box = from.getBoundingClientRect();
  origin = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  at = performance.now();
}

/** Where the dialog now opening was opened from. `internal` says the visitor got here from inside the site, so closing can go back. */
export function readOrigin(): { origin: Point | null; internal: boolean } {
  const fresh = origin !== null && performance.now() - at < FRESH_MS;
  return { origin: fresh ? origin : null, internal: fresh };
}
