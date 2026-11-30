// Home's ten feature coins (components/panels/home): their order, a fill, a drawing and a demo for each, names that
// fit a coin, the shape of their words, and no two coins that touch in any layout of the pile sharing a fill.
// The drawings, fills and demos are read with the TypeScript parser, as test/copy-rules.test.ts reads JSX, so this
// test needs no React. Run from apps/web (as `npm test` does): paths below are relative to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { FEATURES } from "../components/panels/home/copy";

const ORDER = ["split", "burn", "holders", "lock", "devbuy", "hold", "early", "poke", "links", "fineprint"];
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

test("the coins are the ten features, in order", () => {
  assert.deepEqual(FEATURES.map((f) => f.id), ORDER);
});

test("every coin has a fill, a doodle and a demo", () => {
  for (const [path, name] of [[ART, "FILL"], [ART, "DOODLE"], [DEMOS, "DEMOS"]]) {
    assert.deepEqual(Object.keys(objectOf(path, name)).sort(), [...ORDER].sort(), `${path}: ${name} has one entry per coin`);
  }
});

// On the sizes that must fit one screen, names sit in cells 58 to 62px wide at 13 to 13.7px (390x844, 393x852 and
// 1024x768 are the narrowest that draw them). Two lines of 9 characters or fewer keep room there between one coin's
// name and the next, as "buyback / and burn" does ("skip early buys" took three lines there). Phones shorter than
// 45rem draw names too, in cells of 55.2px (375x667) and 52.6px (360x640), where three or four names take three
// lines; those screens scroll the panel either way.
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

test("no two coins that touch share a fill", () => {
  const pairs: [number, number][] = [];
  const row = (ids: number[]) => ids.slice(1).forEach((id, k) => pairs.push([ids[k], id]));
  // Two rows of five, laid like bricks or straight.
  row([0, 1, 2, 3, 4]);
  row([5, 6, 7, 8, 9]);
  for (let k = 0; k <= 4; k++) pairs.push([k, k + 5]);
  for (let k = 1; k <= 4; k++) pairs.push([k, k + 4]);
  // The tablet's pile of 3, 4 and 3.
  row([0, 1, 2]);
  row([3, 4, 5, 6]);
  row([7, 8, 9]);
  pairs.push([0, 3], [0, 4], [1, 4], [1, 5], [2, 5], [2, 6], [7, 3], [7, 4], [8, 4], [8, 5], [9, 5], [9, 6]);
  const fill = objectOf(ART, "FILL");
  for (const [a, b] of pairs) assert.notEqual(fill[ORDER[a]], fill[ORDER[b]], `${ORDER[a]} and ${ORDER[b]} touch in a layout of the pile and share a fill`);
});
