// Home's twelve feature coins (components/panels/home): their order, a fill, a drawing and a demo for each, names that
// fit a coin, the shape of their words, what the two milestone coins may say, and no two coins that touch in any
// layout of the pile sharing a fill.
// The drawings, fills and demos are read with the TypeScript parser, as test/copy-rules.test.ts reads JSX, so this
// test needs no React. Run from apps/web (as `npm test` does): paths below are relative to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { DEMO, FEATURES } from "../components/panels/home/copy";

const ORDER = ["split", "burn", "holders", "lock", "devbuy", "early", "hold", "burnms", "devms", "poke", "links", "fineprint"];
const ART = "components/panels/home/BadgeArt.tsx";
const DEMOS = "components/panels/home/FeatureDemo.tsx";

/** `{ key: initializer text }` of `const <name> = { ... }` in a .ts or .tsx file. Fails when there is no such object. */
function objectOf(path: string, name: string): Record<string, string> {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer && ts.isObjectLiteralExpression(node.initializer)) found = node.initializer;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(found, `${path}: no const ${name} = { ... }`);
  const out: Record<string, string> = {};
  for (const p of found.properties) {
    assert.ok(ts.isPropertyAssignment(p), `${path}: ${name} holds something other than plain key: value pairs`);
    out[p.name.getText(file).replace(/^["']|["']$/g, "")] = p.initializer.getText(file);
  }
  return out;
}

test("the coins are the twelve features, in order", () => {
  assert.deepEqual(FEATURES.map((f) => f.id), ORDER);
});

test("every coin has a fill, a doodle and a demo", () => {
  for (const [path, name] of [[ART, "FILL"], [ART, "DOODLE"], [DEMOS, "DEMOS"]]) {
    assert.deepEqual(Object.keys(objectOf(path, name)).sort(), [...ORDER].sort(), `${path}: ${name} has one entry per coin`);
  }
});

// Where names are drawn on the sizes that must fit one screen, they sit in cells 61 to 66px wide at 13.4 to 14px
// (1262x800 and 1280 are the narrowest: two straight rows of six). Two lines of 9 characters or fewer keep room
// there between one coin's name and the next, as "buyback / and burn" does ("skip early buys" took three lines on the
// ten-coin pile). Phones from 45rem to 57rem tall and desktops 1024 to about 1260px wide under 64rem tall do not draw
// names: the button keeps its name. Phones shorter than 45rem draw them in cells of 65 to 72px and scroll the panel.
const LINE_CHARS = 9;

test("names fit a coin: lowercase, two or three words, unique, and two short lines", () => {
  const names = FEATURES.map((f) => f.name);
  assert.equal(new Set(names).size, names.length, "two coins share a name");
  for (const name of names) {
    assert.match(name, /^[a-z]+( [a-z]+){1,2}$/, `${name}: lowercase letters, two or three words`);
    const words = name.split(" ");
    const fits = words.slice(1).some((_, k) => words.slice(0, k + 1).join(" ").length <= LINE_CHARS && words.slice(k + 1).join(" ").length <= LINE_CHARS);
    assert.ok(fits, `${name}: no break of its words leaves two lines of ${LINE_CHARS} characters or fewer`);
  }
});

test("plain, goofy and the note", () => {
  for (const f of FEATURES) {
    const sentences = f.plain.split(/(?<=\.)\s+(?=[A-Z])/);
    assert.equal(sentences.length, f.id === "devbuy" ? 2 : 1, `${f.id}: one plain sentence (two for the dev buy)`);
    for (const sentence of sentences) {
      assert.match(sentence, /^[A-Z].*\.$/, `${f.id}: a sentence starts with a capital and ends with a full stop`);
      assert.ok(sentence.length <= 155, `${f.id}: ${sentence.length} characters, at most 155`);
      assert.ok(sentence.split(/\s+/).length <= 28, `${f.id}: at most 28 words`);
    }
    assert.equal(f.goofy, f.goofy.toLowerCase(), `${f.id}: poomp's line is lowercase`);
    if (f.demoNote !== undefined) assert.match(f.demoNote, /^Example\b.*\.$/, `${f.id}: the note says the figures are an example`);
  }
});

// The milestone coins state what the vault enforces, never a price (docs/V2_SPEC.md 10.4 and the card's 2026-12-01
// rules): no market cap, reading, figure or promise in what they say plainly, holders are always eligible holders,
// and a release goes to buy and burn, never "burned" at a milestone.
test("the milestone coins say what the vault does, never a price", () => {
  const coins = FEATURES.filter((f) => f.id === "burnms" || f.id === "devms");
  assert.equal(coins.length, 2, "both milestone coins are on home");
  const said = coins.flatMap((f) => [f.name, f.plain, f.goofy]);
  const demo = [DEMO.burnms, DEMO.devms].flatMap((d) => Object.values(d)).flatMap((v) => (typeof v === "function" ? [v(7, 7)] : Array.isArray(v) ? v : [v]));
  for (const line of [...said, ...demo]) {
    assert.doesNotMatch(line, /market cap|\bprice\b|\breading|\bworth\b|\bpromise|\bwill\b|\bburned\b|\bburns? at\b/i, line);
    if (/holders/i.test(line)) assert.match(line, /eligible holders/i, `${line}: holders are eligible holders`);
  }
  for (const line of said) assert.doesNotMatch(line, /\d/, `${line}: no figure on the coin itself (the demo's note says its figures are an example)`);
});

test("no two coins that touch share a fill", () => {
  const pairs: [number, number][] = [];
  const row = (ids: number[]) => ids.slice(1).forEach((id, k) => pairs.push([ids[k], id]));
  // Two rows of six (from about 1260px wide, and phones 45rem to 52rem tall), laid like bricks or straight.
  row([0, 1, 2, 3, 4, 5]);
  row([6, 7, 8, 9, 10, 11]);
  for (let k = 0; k <= 5; k++) pairs.push([k, k + 6]);
  for (let k = 1; k <= 5; k++) pairs.push([k, k + 5]);
  // Three rows of four (the base pile, 1024 to about 1260px, the other phones, and tablets), laid like bricks (the
  // middle row pushed half a coin over) or straight.
  row([0, 1, 2, 3]);
  row([4, 5, 6, 7]);
  row([8, 9, 10, 11]);
  for (let k = 0; k <= 7; k++) pairs.push([k, k + 4]);
  for (let k = 1; k <= 3; k++) pairs.push([k, k + 3]);
  for (let k = 4; k <= 6; k++) pairs.push([k, k + 5]);
  const fill = objectOf(ART, "FILL");
  for (const [a, b] of pairs) assert.notEqual(fill[ORDER[a]], fill[ORDER[b]], `${ORDER[a]} and ${ORDER[b]} touch in a layout of the pile and share a fill`);
});
