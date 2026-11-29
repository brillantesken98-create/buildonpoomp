// The holders figures of a coin's vault tab (lib/holders.ts, lib/copy/holders.ts): what is printed for a measurement,
// for none and for the example coin; one wallet looked up in a published early window file; and the JSON of the two
// public file routes, which always carries the cluster and the notice.
//   npm test   (with no NEXT_PUBLIC_* in the environment)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL, FILES, FILE_NOTICE, FILE_PREVIEW, HOLDERS, LOOKUP } from "../lib/copy/holders";
import {
  coins, earlyFilePath, earlyParam, epochFilePath, epochParams, fileEnvelope, fileError, holdersView, parseWindowFile, share, walletEarly, walletSentence,
  type CoinHolders, type HolderStats,
} from "../lib/holders";

const MINT = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const A = "So11111111111111111111111111111111111111112";
const B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const C = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const SUPPLY = "1000000000000000"; // 1,000,000,000 coins at 6 decimals

const stats = (over: Partial<HolderStats> = {}): HolderStats => ({
  slot: "412345678", takenAt: "2027-01-05T14:02:33.000Z", supply: SUPPLY, holders: 1234,
  top10Tokens: "412000000000000", devLockTokens: "20000000000000", insiderTokens: "4000000000000",
  launch: { wallets: 6, sameTx: 4, bought: "125000000000000", held: "31000000000000" },
  next: { wallets: 12, bought: "40000000000000", held: "500000000000" },
  window: null, ...over,
});
const coin = (over: Partial<CoinHolders> = {}): CoinHolders => ({ stats: stats(), windowSlots: 0, windowFile: false, latestRound: null, ...over });
const rowsOf = (h: CoinHolders | null, example = false) => {
  const view = holdersView(h, example);
  assert.equal(view.state, "measured");
  return view.state === "measured" ? Object.fromEntries(view.rows.map((r) => [r.key, r.value])) : {};
};
/** No figure at all: not a digit anywhere in what is printed. */
const noFigure = (line: string) => assert.ok(!/\d/.test(line), `a figure was printed: ${line}`);

test("not measured: one line, no rows, never a made-up figure", () => {
  for (const h of [null, coin({ stats: null }), coin({ stats: stats({ supply: "0" }) }), coin({ stats: stats({ takenAt: "not a time" }) }), coin({ stats: null, windowSlots: 10, windowFile: true })]) {
    const view = holdersView(h, false);
    assert.deepEqual(view, { state: "unmeasured", line: "Not measured yet." });
    noFigure(view.line);
  }
  assert.equal(HOLDERS.notMeasured, "Not measured yet.");
});

test("the example coin: its own line and no figure, even if a row were handed in", () => {
  for (const h of [null, coin()]) {
    const view = holdersView(h, true);
    assert.deepEqual(view, { state: "example", line: "The example coin has no holders to measure." });
    noFigure(view.line);
  }
});

test("a measurement: every row is the keeper's own figure, as a share of the measured supply", () => {
  const view = holdersView(coin(), false);
  assert.equal(view.state, "measured");
  assert.equal(view.line, "Measured by this site's keeper at slot 412,345,678, 2027-01-05 14:02 UTC. Shares are of the total supply.");
  const rows = rowsOf(coin());
  assert.deepEqual(Object.keys(rows), ["holders", "top", "devLock", "insiders", "launch", "next"]);
  assert.equal(rows.holders, "1,234 wallets");
  assert.equal(rows.top, "41.2% between them");
  assert.equal(rows.devLock, "2.0% locked in the vault");
  assert.equal(rows.insiders, "0.4% in the launching wallet, the creator payout wallet and the team wallets");
  assert.equal(rows.launch, "6 wallets bought in the slot the coin was created in, 4 of them in one transaction. They received 12.5% then and hold 3.1% now.");
  assert.equal(rows.next, "12 wallets first bought in the 9 slots after the creation slot. They received 4.0% then and hold under 0.1% now.");
  assert.equal(HOLDERS.nextLabel, "Wallets that first bought in the next 9 slots");
});

test("zero wallets: the rows say nobody did, with no figure", () => {
  const rows = rowsOf(coin({ windowSlots: 10, stats: stats({ holders: 0, top10Tokens: "0", devLockTokens: "0", insiderTokens: "0", launch: { wallets: 0, sameTx: 0, bought: "0", held: "0" }, next: { wallets: 0, bought: "0", held: "0" }, window: { wallets: 0, held: "0" } }) }));
  assert.equal(rows.holders, "0 wallets");
  assert.equal(rows.top, "0.0% between them");
  assert.equal(rows.launch, "No wallet bought in the slot the coin was created in.");
  assert.equal(rows.next, "No wallet first bought in the 9 slots after the creation slot.");
  assert.equal(rows.window, "No wallet bought in this coin's early window.");
  for (const key of ["launch", "window"]) noFigure(rows[key]);
  assert.equal(rowsOf(coin({ stats: stats({ holders: 1 }) })).holders, "1 wallet");
  assert.equal(rowsOf(coin({ stats: stats({ launch: { wallets: 1, sameTx: 0, bought: "15000000000000", held: "0" } }) })).launch, "1 wallet bought in the slot the coin was created in. They received 1.5% then and hold 0.0% now.");
});

test("the coin's own window row shows only with a window AND a measurement of it", () => {
  assert.ok(!("window" in rowsOf(coin({ windowSlots: 0, stats: stats({ window: { wallets: 3, held: "1" } }) }))), "no window, no row");
  assert.ok(!("window" in rowsOf(coin({ windowSlots: 50, stats: stats({ window: null }) }))), "not measured, no row");
  assert.equal(rowsOf(coin({ windowSlots: 50, stats: stats({ window: { wallets: 9, held: "22000000000000" } }) })).window, "9 wallets bought in this coin's early window (the first 50 slots). They hold 2.2% now.");
  assert.equal(rowsOf(coin({ windowSlots: 1, stats: stats({ window: { wallets: 1, held: "0" } }) })).window, "1 wallet bought in this coin's early window (the first slot). They hold 0.0% now.");
});

test("shares: one decimal, never a holding rounded to nothing, never a figure from a bad reading", () => {
  assert.equal(share("0", SUPPLY), "0.0%");
  assert.equal(share("1", SUPPLY), "under 0.1%");
  assert.equal(share("999999999999", SUPPLY), "under 0.1%");
  assert.equal(share("1000000000000", SUPPLY), "0.1%");
  assert.equal(share(SUPPLY, SUPPLY), "100.0%");
  assert.equal(share("18446744073709551615", "18446744073709551615"), "100.0%", "a full u64 is exact");
  for (const bad of [["1", "0"], ["x", SUPPLY], ["1", ""], ["-1", SUPPLY], ["1.5", SUPPLY]]) assert.equal(share(bad[0], bad[1]), "Not measured yet.");
  assert.equal(coins(BigInt("1250000000000")), "1,250,000");
  assert.equal(coins(BigInt(500000)), "0.5");
  assert.equal(coins(BigInt(1)), "0.000001");
  assert.equal(coins(BigInt(0)), "0");
});

// ---- the wallet lookup ----------------------------------------------------------------------------------------------
const windowFile = (windowSlots: number, buyers: { wallet: string; tokens: string; firstSlot: string }[]) =>
  JSON.stringify({ version: 1, mint: MINT, createdSlot: "1000", windowSlots, lastSlot: String(1000 + windowSlots - 1), buyers });

test("wallet lookup: the plan's sentence, with the file's own figure", () => {
  const file = parseWindowFile(windowFile(10, [{ wallet: A, tokens: "1250000000000", firstSlot: "1000" }, { wallet: B, tokens: "500000", firstSlot: "1004" }]));
  assert.ok(file);
  assert.equal(walletSentence(walletEarly(file, A, 10)), "This wallet bought 1,250,000 coins in this coin's early window. Those coins do not count for holder rewards here.");
  assert.equal(walletSentence(walletEarly(file, B, 10)), "This wallet bought 0.5 coins in this coin's early window. Those coins do not count for holder rewards here.");
  assert.equal(walletSentence(walletEarly(file, C, 10)), "This wallet did not buy in this coin's early window.");
  assert.equal(LOOKUP.bought("7"), "This wallet bought 7 coins in this coin's early window. Those coins do not count for holder rewards here.");
});

test("wallet lookup: a file that covers more or fewer slots than the coin's window never lends its total", () => {
  // The file tracks 10 slots; this coin's window is the creation slot only.
  const wide = parseWindowFile(windowFile(10, [{ wallet: A, tokens: "9000000", firstSlot: "1000" }, { wallet: B, tokens: "500000", firstSlot: "1004" }]));
  assert.ok(wide);
  assert.deepEqual(walletEarly(wide, A, 1), { kind: "bought", tokens: null });
  assert.equal(walletSentence(walletEarly(wide, A, 1)), LOOKUP.boughtNoFigure);
  noFigure(LOOKUP.boughtNoFigure);
  assert.deepEqual(walletEarly(wide, B, 1), { kind: "clear" }, "first bought after the coin's window");
  assert.deepEqual(walletEarly(wide, B, 5), { kind: "bought", tokens: null });
  assert.deepEqual(walletEarly(wide, C, 1), { kind: "clear" });
  // The file tracks 10 slots; this coin's window is 50.
  assert.deepEqual(walletEarly(wide, A, 50), { kind: "bought", tokens: null });
  assert.deepEqual(walletEarly(wide, C, 50), { kind: "unknown" });
  assert.equal(walletSentence({ kind: "unknown" }), LOOKUP.cannotTell);
  // Without the slots there is no way to place a buy, and the page says so instead of guessing.
  const noSlots = parseWindowFile(JSON.stringify({ windowSlots: 10, buyers: [{ wallet: A, tokens: "5" }] }));
  assert.ok(noSlots);
  assert.deepEqual(walletEarly(noSlots, A, 1), { kind: "unknown" });
  assert.deepEqual(walletEarly(noSlots, A, 10), { kind: "bought", tokens: BigInt(5) });
});

test("wallet lookup: text that is not a window file reads as no file, never as a clear wallet", () => {
  for (const bad of ["", "not json", "null", "[]", "{}", JSON.stringify({ windowSlots: 10 }), JSON.stringify({ windowSlots: 0, buyers: [] }), JSON.stringify({ windowSlots: 10, buyers: [{ wallet: "nope", tokens: "1" }] }),
    JSON.stringify({ windowSlots: 10, buyers: [{ wallet: A, tokens: "-1" }] }), JSON.stringify({ windowSlots: 10, buyers: [{ wallet: A }] }), JSON.stringify({ windowSlots: 10, buyers: [null] })]) {
    assert.equal(parseWindowFile(bad), null, bad);
  }
  assert.equal(parseWindowFile(windowFile(1, []))?.buyers.size, 0);
  // Two rows for one wallet add up; a zero row is not a buy.
  const twice = parseWindowFile(windowFile(10, [{ wallet: A, tokens: "2", firstSlot: "1001" }, { wallet: A, tokens: "3", firstSlot: "1005" }, { wallet: B, tokens: "0", firstSlot: "1000" }]));
  assert.deepEqual(walletEarly(twice!, A, 10), { kind: "bought", tokens: BigInt(5) });
  assert.deepEqual(walletEarly(twice!, B, 10), { kind: "clear" });
});

// ---- the two public file routes -------------------------------------------------------------------------------------
test("both file routes answer with the cluster and the notice, and the file's text untouched", () => {
  const body = '{"b":1,\n "a": "kept exactly, spaces and all" }';
  const early = fileEnvelope("devnet", FILES.verify, { kind: "early-window", mint: MINT, commitment: "ab".repeat(32), body });
  const round = fileEnvelope("devnet", FILES.verify, { kind: "reward-round", mint: MINT, asset: 1, epochId: "12", commitment: "cd".repeat(32), body });
  for (const answer of [early, round]) {
    const wire = JSON.parse(JSON.stringify(answer)) as Record<string, unknown>;
    assert.equal(wire.cluster, "devnet");
    assert.equal(wire.notice, "Not affiliated with pump.fun");
    assert.equal(wire.preview, "devnet preview");
    assert.equal(wire.body, body, "the stored text survives the trip byte for byte");
    assert.equal(wire.mint, MINT);
    assert.equal(wire.verify, FILES.verify);
  }
  assert.equal(early.kind, "early-window");
  assert.ok(!("asset" in early) && !("epochId" in early));
  assert.deepEqual([round.kind, round.asset, round.epochId], ["reward-round", 1, "12"]);
  // With no cluster configured the site is the devnet preview; localnet is named; mainnet drops the preview label only.
  assert.equal(fileEnvelope(null, FILES.verify, { kind: "early-window", mint: MINT, commitment: "", body }).cluster, "devnet");
  assert.deepEqual([fileEnvelope("localnet", "", { kind: "early-window", mint: MINT, commitment: "", body }).cluster, fileEnvelope("localnet", "", { kind: "early-window", mint: MINT, commitment: "", body }).preview], ["localnet", "devnet preview"]);
  const main = fileEnvelope("mainnet-beta", "", { kind: "early-window", mint: MINT, commitment: "", body });
  assert.deepEqual([main.cluster, main.notice, "preview" in main], ["mainnet-beta", "Not affiliated with pump.fun", false]);
  // An answer with no file in it carries the same facts.
  for (const cluster of [null, "devnet", "localnet", "mainnet-beta"] as const) {
    const refused = fileError(cluster, FILES.noWindowFile);
    assert.equal(refused.notice, FILE_NOTICE);
    assert.equal(refused.cluster, cluster ?? "devnet");
    assert.equal(refused.preview, cluster === "mainnet-beta" ? undefined : FILE_PREVIEW);
    assert.equal(refused.error, FILES.noWindowFile);
  }
});

test("both route files build every answer, refusals included, from those two functions", () => {
  for (const path of ["app/early/[mint]/route.ts", "app/epoch-files/[mint]/[asset]/[epoch]/route.ts"]) {
    const source = readFileSync(path, "utf8");
    const answers = source.match(/Response\.json\(/g) ?? [];
    assert.equal(answers.length, 2, `${path}: one file answer and one refusal`);
    assert.equal((source.match(/Response\.json\(file(Envelope|Error)\(CONFIG\.cluster, /g) ?? []).length, 2, `${path}: every JSON answer carries the cluster and the notice`);
    assert.ok(!/new Response\((?!null)/.test(source), `${path}: no answer with a body is made any other way`);
    assert.ok(!/cookies\(|set-cookie/i.test(source), `${path}: no cookie`);
  }
});

test("file addresses: a mint, then 0 or 1, then a round number, with or without .json", () => {
  assert.equal(earlyParam(MINT), MINT);
  assert.equal(earlyParam(`${MINT}.json`), MINT);
  for (const bad of ["", "abc", `${MINT}.txt`, `${MINT}x`, "../etc", `${MINT}.json.json`]) assert.equal(earlyParam(bad), null, bad);
  assert.deepEqual(epochParams(MINT, "0", "12"), { mint: MINT, asset: 0, epochId: "12" });
  assert.deepEqual(epochParams(MINT, "1", "0.json"), { mint: MINT, asset: 1, epochId: "0" });
  for (const bad of [["nope", "0", "1"], [MINT, "2", "1"], [MINT, "fee", "1"], [MINT, "0", "-1"], [MINT, "0", "01"], [MINT, "0", "1e3"], [MINT, "0", ""], [MINT, "0", "1; DROP"], [MINT, "0", "9".repeat(19)]]) {
    assert.equal(epochParams(bad[0], bad[1], bad[2]), null, bad.join("/"));
  }
  assert.equal(earlyFilePath(MINT), `/early/${MINT}`);
  assert.equal(epochFilePath(MINT, 1, "12"), `/epoch-files/${MINT}/1/12`);
  assert.equal(earlyParam(earlyFilePath(MINT).split("/")[2]), MINT);
});

test("copy: the plan's fixed wording, and nothing it dropped", () => {
  assert.equal(FILE_NOTICE, "Not affiliated with pump.fun");
  assert.equal(FILE_PREVIEW, "devnet preview");
  assert.equal(LOOKUP.trust, "Our keeper works this out from the coin's trades and publishes the working. The program cannot check it.");
  assert.ok(HOLDERS.how.includes("A slot is well under a second."));
  for (const line of ALL) {
    assert.ok(!/sniper|bots?\b|other sites|0\.4 second|guardian|24 hour|\blist\b|followed|all holders|bundle/i.test(line), `dropped wording is back: ${line}`);
    assert.ok(!/[‒-―−]|\s-\s|--/.test(line), `a dash: ${line}`);
  }
});

test("the component takes its words from the copy file and its figures from lib/holders", () => {
  const source = readFileSync("components/coin-dialog/Holders.tsx", "utf8");
  assert.ok(/holdersView\(holders, isExample\)/.test(source));
  assert.ok(/walletSentence\(walletEarly\(/.test(source));
  assert.ok(!/toLocaleString|toFixed|Math\./.test(source), "no figure is worked out in the component");
  // The file is read only for a connected wallet on a coin with a window and a published file.
  assert.ok(/const wanted = Boolean\(address\) && published && !have;/.test(source));
  const css = readFileSync("components/coin-dialog/holders.module.css", "utf8");
  assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(|oklch\(|animation|transition|@keyframes/i.test(css), "existing tokens only, and nothing moves");
});
