// Measures every text and field pairing the design uses, from the tokens in app/globals.css.
//   node scripts/check-contrast.mjs        prints each ratio; exits 1 if one is under its floor
// Text needs 4.5:1. Non-text marks (input edges, doodles, the focus ring, split bar segments' outline) need 3:1.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../app/globals.css"), "utf8");
const root = css.slice(css.indexOf(":root {"), css.indexOf("\n}\n", css.indexOf(":root {")));
const tokens = new Map();
for (const m of root.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) tokens.set(m[1], m[2].trim());

function resolve(name, depth = 0) {
  const raw = tokens.get(name);
  if (!raw) throw new Error(`no token ${name}`);
  const ref = raw.match(/^var\((--[a-z0-9-]+)\)$/);
  if (ref) { if (depth > 8) throw new Error(`loop at ${name}`); return resolve(ref[1], depth + 1); }
  if (!/^#[0-9a-f]{6}$/i.test(raw)) throw new Error(`${name} is not a flat colour: ${raw}`);
  return raw;
}
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const LIGHT_FIELDS = ["green", "mint-pale", "mint-soft", "leaf", "cream", "paper"];
const pairs = [];
const add = (fg, bg, min, what) => pairs.push({ fg, bg, min, what });
for (const f of LIGHT_FIELDS) add("deep", f, 4.5, "ink on a field");
for (const f of ["mint-pale", "mint-soft", "leaf", "cream", "paper"]) add("muted-light", f, 4.5, "second voice");
add("muted-green", "green", 4.5, "second voice on the pill green");
for (const f of LIGHT_FIELDS) add("danger-light", f, 4.5, "error text");
for (const f of ["butter", "peach", "blush"]) { add("deep", f, 4.5, "ink on an accent"); add("muted-light", f, 4.5, "second voice on an accent"); }
add("danger-light", "blush", 4.5, "negative pill");
add("warning-ink", "butter", 4.5, "caution on butter");
add("cream", "deep", 4.5, "button label, ink on the deep field");
add("cream", "deep-2", 4.5, "ink on a deep tile");
add("muted-deep", "deep", 4.5, "second voice on deep");
add("muted-deep", "deep-2", 4.5, "second voice on a deep tile");
add("danger-deep", "deep", 4.5, "error text on deep");
add("green", "deep", 4.5, "green label on deep");
add("deep", "green-light", 4.5, "quiet button on the pill green");
add("deep", "mark-white", 4.5, "ink on a sticker");
add("deep", "green", 4.5, "button hover, the current tab");
for (const f of ["mint-pale", "mint-soft", "leaf", "cream", "paper", "green"]) add("deep", f, 3, "focus ring (non-text)");
add("cream", "deep", 3, "focus ring on the deep field (non-text)");
add("doodle-light", "cream", 4.5, "positive figure / doodle as text");
add("doodle-light", "mint-pale", 4.5, "positive figure / doodle as text");
for (const f of ["mint-pale", "mint-soft", "leaf", "cream", "paper"]) add("line-light", f, 3, "input edge, switch track (non-text)");
for (const f of ["mint-pale", "mint-soft", "leaf", "cream"]) add("doodle-light", f, 3, "hand-drawn mark (non-text)");
for (const f of LIGHT_FIELDS) add("outline", f, 3, "marker outline (non-text)");
for (const f of ["green", "butter", "peach"]) add("outline", f, 3, "split bar segment against its outline (non-text)");
// The shell, the handwriting and the decoration kit.
add("muted-light", "cream", 4.5, "status line on the frame");
for (const f of ["green", "butter", "peach", "blush"]) add("deep", f, 3, "current tab's icon on its fill (non-text)");
add("outline", "blush", 3, "current tab's outline on blush (non-text)");
for (const f of ["green", "mint-pale", "mint-soft", "leaf", "cream", "paper", "butter", "peach", "blush"]) add("deep", f, 4.5, "poomp's handwriting (takes the ink)");
add("deep", "green", 3, "doodle on the pill green (non-text)");
add("green", "deep", 3, "doodle on the deep field (non-text)");
add("muted-deep", "deep", 3, "input edge on the deep field (non-text)");
add("deep", "mint-soft", 4.5, "quiet button, tag");
add("deep", "cream", 4.5, "tile on a coloured field");
add("muted-light", "green-light", 4.5, "disabled quiet button on the pill green");
add("muted-light", "mint-soft", 4.5, "disabled quiet button, chip label");

let bad = 0;
for (const p of pairs) {
  const r = ratio(resolve(`--${p.fg}`), resolve(`--${p.bg}`));
  const ok = r >= p.min;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${r.toFixed(2).padStart(5)}:1 (needs ${p.min})  --${p.fg} ${resolve(`--${p.fg}`)} on --${p.bg} ${resolve(`--${p.bg}`)}  ${p.what}`);
}
console.log(bad ? `\n${bad} pairing(s) under the floor` : `\nall ${pairs.length} pairings hold`);
process.exit(bad ? 1 : 0);
