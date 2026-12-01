// The house copy rules, held against every sentence the site keeps in a copy file.
//
// Walked: every file in lib/copy/ (each exports its strings and `ALL`), the launch form's sentences in
// lib/launch-extras.ts (SAY, rowState, extrasFacts), home's copy deck (components/panels/home/copy.ts) and, once it
// exists, lib/disclosure.ts.
// A line fails on: an em or en dash; a spaced hyphen or a double hyphen used as a dash; a word of the house banned
// list (the same stems and the same squashing as apps/poomp/src/policy.ts, read from that file so there is one list)
// or a disability joke term; price talk; advice; and, in a sentence about holders, an affirmative "earn".
// A second case reads the new component files and fails on a sentence typed straight into JSX: text belongs in a
// copy file, where the first case can read it.
//
// Run from apps/web (as `npm test` does): paths below are relative to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import { DEFAULT_SPLIT, EMPTY_VALUES, toInput, type FormValues } from "../lib/launch";
import { OPTION_IDS, SAY, extrasFacts, rowState } from "../lib/launch-extras";

// ---- the house banned list, taken from poomp's policy file ----------------------------------------------------------
const POLICY_FILE = "../poomp/src/policy.ts";
const policy = readFileSync(POLICY_FILE, "utf8");
/** A `const NAME = [...]` or `new Set([...])` of plain strings in the policy file, as the strings. */
function listOf(name: string): string[] {
  const found = new RegExp(`const ${name}(?::[^=]+)? = (?:new Set\\()?\\[([^\\]]*)\\]`).exec(policy);
  assert.ok(found, `${POLICY_FILE} no longer declares ${name}: point this test at the house list again`);
  return [...found[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}
const SLUR_STEMS = listOf("SLUR_STEMS");
const WORD_ONLY_SLURS = new Set(listOf("WORD_ONLY_SLURS"));
const TARD_OK = new Set(listOf("TARD_OK"));
const disabilitySource = /id: "disability"[^\n]*?re: \/(.+)\/ \},?\s*$/m.exec(policy);
assert.ok(disabilitySource, `${POLICY_FILE} no longer holds the disability rule`);
const DISABILITY = new RegExp(disabilitySource[1]);
const LEET: Record<string, string> = { "0": "o", "1": "i", "!": "i", "3": "e", "4": "a", "@": "a", "5": "s", $: "s", "7": "t", "+": "t", "8": "b", "9": "g", "|": "i" };
/** Leetspeak undone, everything but letters removed, repeated letters collapsed: "r3t4rd", "r e t a r d", "retaaard". */
const squash = (text: string) => [...text].map((ch) => LEET[ch] ?? ch).join("").replace(/[^a-z]/g, "").replace(/(.)\1+/g, "$1");

function bannedWords(line: string): string[] {
  const lower = line.toLowerCase();
  const hits: string[] = [];
  const squashed = squash(lower);
  const words = lower.split(/[^a-z0-9@$!+|]+/).filter(Boolean).map((w) => squash(w));
  for (const stem of SLUR_STEMS) {
    const s = squash(stem);
    if (WORD_ONLY_SLURS.has(stem) ? words.some((w) => w === s || w === `${s}s`) : squashed.includes(s)) hits.push("a banned word");
  }
  for (const w of words) {
    if (/tard(s|ed|ation)?$/.test(w) && !TARD_OK.has(w) && !TARD_OK.has(w.replace(/s$/, ""))) hits.push("a banned word ending");
    if (w.startsWith("tard") && !TARD_OK.has(w)) hits.push("a banned word start");
  }
  if (DISABILITY.test(lower)) hits.push("a disability or mental health term");
  return hits;
}

// ---- the rules ------------------------------------------------------------------------------------------------------
const DASH = /[‒-―−]/;
const HYPHEN_AS_DASH = /\s-\s|--/;
// The words of test/trade.test.ts ("copy: no dash, no price talk, no advice"), with the same reach.
const PRICE = /\b(profit|moon|pump it|ape|cheap|bargain|undervalued|guarantee|worth|usd\b|dollar)|\$/i;
const ADVICE = /\b(should|recommend|good time|best)\b/i;
const EARN = /\bearns?\b(?! no| nothing)/i;

/** Everything wrong with one line of copy, in words. Empty when it passes. */
export function copyProblems(line: string): string[] {
  const out: string[] = [];
  if (DASH.test(line)) out.push("an em or en dash");
  if (HYPHEN_AS_DASH.test(line)) out.push("a hyphen used as a dash");
  out.push(...bannedWords(line));
  if (PRICE.test(line)) out.push("price talk");
  if (ADVICE.test(line)) out.push("advice");
  for (const sentence of line.split(/(?<=[.!?])\s+/)) if (/holder/i.test(sentence) && EARN.test(sentence)) out.push('"earn" said of holders');
  if (/undefined|NaN|\[object /.test(line)) out.push("a value that did not print");
  return out;
}
const hold = (lines: string[], where: string) => {
  assert.ok(lines.length > 0, `${where}: nothing to read`);
  for (const line of lines) {
    assert.ok(typeof line === "string" && line.length > 0, `${where}: an empty line`);
    assert.deepEqual(copyProblems(line), [], `${where}: ${line}`);
  }
};

// ---- reading a deck -------------------------------------------------------------------------------------------------
type Leaf = string | ((...args: never[]) => unknown);
/** Every string and every template function in a value, however it is nested. */
function leaves(value: unknown, out: Leaf[] = []): Leaf[] {
  if (typeof value === "string" || typeof value === "function") out.push(value as Leaf);
  else if (Array.isArray(value)) for (const v of value) leaves(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) leaves(v, out);
  return out;
}
/** What a template prints for plain sample figures. For decks that keep no `ALL` of their own. */
function sampled(fn: (...args: never[]) => unknown, where: string): string[] {
  let made: unknown;
  try {
    made = (fn as (...args: unknown[]) => unknown)(7, 7, 7, 7);
  } catch {
    assert.fail(`${where}: a template that plain figures cannot fill in. Give it a sample in this test.`);
  }
  const lines = (Array.isArray(made) ? made : [made]).filter((l) => l !== null && l !== undefined);
  for (const l of lines) assert.equal(typeof l, "string", `${where}: a template that does not print text`);
  return lines as string[];
}

const COPY_DIR = "lib/copy";
const copyFiles = readdirSync(COPY_DIR).filter((f) => f.endsWith(".ts")).sort();

test("every file in lib/copy exports ALL, and ALL covers every string and every template of the file", async () => {
  assert.ok(copyFiles.includes("links.ts"), "the launch link deck is there");
  for (const file of copyFiles) {
    const deck: Record<string, unknown> = await import(`../${COPY_DIR}/${file}`);
    const all = deck.ALL;
    assert.ok(Array.isArray(all) && all.every((l) => typeof l === "string"), `${file}: export ALL: string[]`);
    const found = leaves(Object.entries(deck).filter(([name]) => name !== "ALL" && name !== "default").map(([, v]) => v));
    assert.ok(found.length > 0, `${file}: no copy in it`);
    assert.ok(all.length >= found.length, `${file}: ALL has ${all.length} lines for ${found.length} strings and templates. Every template must be called in ALL.`);
    for (const leaf of found) if (typeof leaf === "string") assert.ok(all.includes(leaf), `${file}: ALL leaves out "${leaf}"`);
  }
});

test("copy files: no dash, no banned word, no price talk, no advice, and holders never earn", async () => {
  for (const file of copyFiles) hold(((await import(`../${COPY_DIR}/${file}`)) as { ALL: string[] }).ALL, `${COPY_DIR}/${file}`);
});

const WALLET = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const everyExtra: FormValues = {
  ...EMPTY_VALUES, name: "brick", symbol: "BRICK", payoutWallet: WALLET, split: DEFAULT_SPLIT,
  pair: "usdc", gradOn: true, loyaltyOn: true, teamOn: true, team: [{ wallet: WALLET, pct: "100" }],
  burnOn: true, burnMilestones: [{ cap: "100", releasePct: "100" }], devBuyOn: true, devSol: "1", devMsOn: true, devMilestones: [{ cap: "700", releasePct: "25" }],
};

test("the launch form's sentences (lib/launch-extras.ts: SAY, rowState, extrasFacts) pass the same rules", () => {
  const facts = { launchCap: BigInt("27958000000"), gradCap: BigInt("410000000000"), decimals: 9 };
  // Templates whose figures are not plain numbers. Every other template is filled in with plain sample figures.
  const samples: Partial<Record<keyof typeof SAY, (string | null)[]>> = {
    pair: [SAY.pair("sol"), SAY.pair("usdc")],
    pairChanged: [SAY.pairChanged("USDC", "0.5 SOL", true), SAY.pairChanged("USDC", "0.5 SOL", false), SAY.pairChanged("SOL", null, true)],
    loyalty: [SAY.loyalty(5000, 7, 10_000)],
    teamOf: [SAY.teamOf(1500, 3000), SAY.teamOf(1500, 1500)],
    teamDevBuy: [SAY.teamDevBuy(), SAY.teamDevBuy(3500)],
    reserve: [SAY.reserve(1000)],
    reserveDeadline: [SAY.reserveDeadline("2027-02-27")],
    reserveOpen: [SAY.reserveOpen(1000, "2027-02-27")],
    milestoneRule: [SAY.milestoneRule(1), SAY.milestoneRule(6)],
    milestoneAt: [SAY.milestoneAt(700, "USDC")],
    milestoneDoes: [SAY.milestoneDoes(5000, 0), SAY.milestoneDoes(5000, 2500), SAY.milestoneDoes(0, 2500)],
    multiples: [SAY.multiples(100, facts)],
    devLock: [SAY.devLock("0.5", "SOL", [{ cap: 1000, bps: 2500 }, { cap: 2000, bps: 1500 }], 180, 30), SAY.devLock("50", "USDC", [1, 2, 3, 4].map((n) => ({ cap: n * 1000, bps: 2500 })), 180, 30)],
    devExcluded: [SAY.devExcluded(10_000)],
  };
  const lines: string[] = [];
  for (const [key, value] of Object.entries(SAY) as [keyof typeof SAY, unknown][]) {
    if (typeof value === "string") lines.push(value);
    else if (samples[key]) lines.push(...samples[key].filter((l): l is string => l !== null));
    else if (typeof value === "function") lines.push(...sampled(value as (...args: never[]) => unknown, `SAY.${key}`));
    else assert.fail(`SAY.${key} is neither a sentence nor a template`);
  }
  for (const v of [everyExtra, EMPTY_VALUES]) for (const id of OPTION_IDS) lines.push(rowState(id, v));
  lines.push(...extrasFacts(toInput(everyExtra)));
  hold(lines, "lib/launch-extras.ts");
});

test("lib/disclosure.ts, once it exists, passes the same rules", async (t) => {
  if (!existsSync("lib/disclosure.ts")) return t.skip("lib/disclosure.ts is not written yet");
  const deck: Record<string, unknown> = await import("../lib/disclosure" as string);
  // A deck may list its own lines; otherwise every string is read and every template is filled in with sample figures.
  const lines = Array.isArray(deck.ALL) ? (deck.ALL as string[])
    : leaves(Object.entries(deck).filter(([name]) => name !== "default").map(([, v]) => v)).flatMap((leaf) => (typeof leaf === "string" ? [leaf] : []));
  if (lines.length === 0) return t.skip("lib/disclosure.ts holds no sentences yet");
  // Codes and keys are not sentences: only what has a space in it is read as copy.
  hold(lines.filter((l) => /\s/.test(l)), "lib/disclosure.ts");
});

test("home's copy deck (components/panels/home/copy.ts) passes the same rules", async () => {
  // The title, the action, the toggle, poomp's lines, every coin's name, sentence, line and note, and every word the
  // demos print. Templates are filled in with plain sample figures.
  const deck: Record<string, unknown> = await import("../components/panels/home/copy");
  const lines = leaves(Object.entries(deck).filter(([name]) => name !== "default").map(([, v]) => v))
    .flatMap((leaf) => (typeof leaf === "string" ? [leaf] : sampled(leaf, "components/panels/home/copy.ts")));
  hold(lines, "components/panels/home/copy.ts");
  // The words docs/V2_SPEC.md 10.4 never prints, as test/launch-extras.test.ts holds the form to them: home now names
  // the burn reserve and the dev-lock milestones too.
  for (const line of lines) {
    assert.doesNotMatch(line, /to all holders|\bto holders\b(?!\s+holding)/i, `components/panels/home/copy.ts: ${line}`);
    assert.doesNotMatch(line, /market cap|At each milestone a share is burned/i, `components/panels/home/copy.ts: ${line}`);
  }
});

test("seeded failures: each banned class is caught, and plain copy passes", () => {
  const caught = (line: string, what: RegExp) => assert.ok(copyProblems(line).some((p) => what.test(p)), `not caught: ${line}`);
  caught("The split is locked — for good.", /em or en dash/);
  caught("Days 7–30 are the cliff.", /em or en dash/);
  caught("The split is locked - for good.", /hyphen used as a dash/);
  caught("The split is locked -- for good.", /hyphen used as a dash/);
  // The banned words are never written in this file: they are read from the house list and bent the ways people bend them.
  const slur = SLUR_STEMS[0];
  assert.ok(SLUR_STEMS.length >= 10 && WORD_ONLY_SLURS.size >= 3 && TARD_OK.has("custard"), "the house list was read");
  const bend = (word: string, swaps: Record<string, string>) => [...word].map((ch) => swaps[ch] ?? ch).join("");
  for (const form of [slur, slur.toUpperCase(), bend(slur, { e: "3", a: "4" }), [...slur].join(" "), slur.replace("a", "aaa"), `${slur}ed`, `lib${slur.slice(2)}`]) caught(`this coin is ${form}`, /banned word/);
  for (const stem of SLUR_STEMS) caught(`a ${stem} coin`, /banned word/);
  const fromRule = (start: string) => new RegExp(`(?:\\(\\?:|\\|)(${start}[a-z]+)`).exec(DISABILITY.source)?.[1] ?? "";
  for (const term of [fromRule("aut"), fromRule("schi"), fromRule("crip")]) {
    assert.ok(term.length > 3, "a term was read from the house rule");
    caught(`poomp is a bit ${term}`, /disability/);
  }
  caught("This coin will moon.", /price talk/);
  caught("Costs about $5.", /price talk/);
  caught("A cheap way in.", /price talk/);
  caught("Profit is shared.", /price talk/);
  caught("You should lock the split.", /advice/);
  caught("We recommend the lock.", /advice/);
  caught("Now is a good time to launch.", /advice/);
  caught("Eligible holders earn rewards every round.", /"earn" said of holders/);
  caught("A holder earns a share.", /"earn" said of holders/);
  caught("The share is undefined.", /did not print/);
  for (const fine of [
    "A link filled in this form. Read every step before you sign. A link can never set a wallet.",
    "Dev-lock milestones need a dev buy. Readings are 5-minute checks.",
    "Pressing pays you nothing extra.", "Holders earn nothing from a press.", "A holder earns no share of the platform fee.",
    "The creator earns the creator share. Eligible holders receive holder rewards.",
    "poomp likes custard and mustard", "A raccoon is suspicious of bricks.", "Fee to confirm", "Not affiliated with pump.fun", "devnet preview",
    "All fees, rewards, team payouts and buybacks of this coin are in USDC.", "same recipe, ur own cake",
  ]) assert.deepEqual(copyProblems(fine), [], fine);
});

// ---- sentences typed straight into JSX ------------------------------------------------------------------------------
/** The component files this build adds. Each must take its words from a copy file. A file not written yet is skipped. */
const NEW_COMPONENTS = [
  "components/panels/launch/FinePrintGroup.tsx", "components/panels/launch/ClaimLinks.tsx",
  "components/coin-dialog/FinePrint.tsx", "components/coin-dialog/CheckChain.tsx", "components/coin-dialog/Poke.tsx", "components/coin-dialog/Holders.tsx",
  "components/coin-dialog/TrialActions.tsx", "components/coin-dialog/HeldShareClaim.tsx", "components/coin-dialog/DevRelease.tsx", "components/coin-dialog/TabJump.tsx",
  "components/panels/home/FeatureDemo.tsx",
];
/** Attributes whose text a visitor reads or hears. */
const SPOKEN = new Set(["aria-label", "aria-description", "title", "alt", "placeholder", "label", "lede", "hint", "summary"]);
const wordCount = (text: string) => (text.match(/[A-Za-z][A-Za-z'’]*/g) ?? []).length;

/** Every piece of text of three or more words written straight into a file's JSX: as text, as a quoted string in braces, or in a spoken attribute. */
export function jsxSentences(source: string, name = "x.tsx"): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const text = (t: string) => { if (wordCount(t) >= 3) out.push(t.replace(/\s+/g, " ").trim()); };
  const quoted = (node: ts.Node | undefined) => { if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) text(node.text); };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) text(node.text);
    else if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent)) {
      // {"words"} and {on ? "words" : "other words"}: still a sentence typed into the markup.
      const e = node.expression;
      quoted(e);
      if (e && ts.isConditionalExpression(e)) { quoted(e.whenTrue); quoted(e.whenFalse); }
    } else if (ts.isJsxAttribute(node) && SPOKEN.has(node.name.getText(file))) {
      quoted(node.initializer);
      if (node.initializer && ts.isJsxExpression(node.initializer)) quoted(node.initializer.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

test("the new component files type no sentence straight into JSX", () => {
  for (const path of NEW_COMPONENTS) {
    if (!existsSync(path)) continue;
    assert.deepEqual(jsxSentences(readFileSync(path, "utf8"), path), [], `${path}: move this text to a file in lib/copy`);
  }
});

test("seeded failures: a sentence in JSX is caught wherever it is typed, and text from a copy file passes", () => {
  const wrap = (jsx: string) => `import { LINKS } from "@/lib/copy/links";\nconst n: Array<number> = [1, 2, 3];\nexport function X({ on }: { on: boolean }) { if (n.length < 3 && on) return null; return (${jsx}); }`;
  assert.deepEqual(jsxSentences(wrap("<p>Read every step first</p>")), ["Read every step first"]);
  assert.deepEqual(jsxSentences(wrap("<p>\n  Read every step\n  before you sign.\n</p>")), ["Read every step before you sign."]);
  assert.deepEqual(jsxSentences(wrap('<p>{"Read every step first"}</p>')), ["Read every step first"]);
  assert.deepEqual(jsxSentences(wrap('<p>{on ? "Read every step first" : LINKS.notice}</p>')), ["Read every step first"]);
  assert.deepEqual(jsxSentences(wrap('<button aria-label="Copy the launch link">{LINKS.copy}</button>')), ["Copy the launch link"]);
  assert.deepEqual(jsxSentences(wrap("<Row label={`Started from a link`}>{LINKS.reviewValue}</Row>")), ["Started from a link"]);
  for (const fine of [
    "<p>{LINKS.notice}</p>",
    "<p className=\"one two three four\" data-tone=\"a b c\">{LINKS.notice} <strong>{LINKS.copy}</strong></p>",
    "<p>{LINKS.reviewLabel}: {on ? LINKS.reviewValue : null}</p>",
    "<button type=\"button\" aria-label={LINKS.copy}>ok then</button>",
    "<>{/* three words here */}<time dateTime=\"2027-01-01\">2027-01-01</time></>",
  ]) assert.deepEqual(jsxSentences(wrap(fine)), [], fine);
});
