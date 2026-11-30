// "Poke the vault" (lib/crank.ts, lib/copy/poke.ts): the sentence every step of the planner is printed as, the cost
// line, what the section shows with the flag on and off, and the keeper answer in both flag variants.
// The list of steps in lib/crank.ts mirrors @bop/sdk's and is held to it here.
//   npm test   (with no NEXT_PUBLIC_* in the environment)
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { COIN_DECIMALS, POKE_KINDS, checkedTime, costLine, isPokeKind, keeperAnswer, pokeLede, pokeMode, pokeRow, stepOf, unitsText, type PokeFacts, type PokeKind, type PokeStep } from "../lib/crank";
import { ALL, KEEPER, POKE, ROW } from "../lib/copy/poke";
import { CONFIG, resolveConfig } from "../lib/config";

// @bop/sdk is ESM only and this package's tests run as CommonJS, so it is loaded with import() (as lib/chain does).
let sdk: typeof import("@bop/sdk");
before(async () => { sdk = await import("@bop/sdk"); });

const SOL: PokeFacts = { unit: "SOL", decimals: 9, symbol: "BRICK", stallDays: 30 };
const USDC: PokeFacts = { unit: "USDC", decimals: 6, symbol: "BRICK", stallDays: null };
const step = (kind: PokeKind, amount: string | null = null, detail: Record<string, string> = {}, lends = "0"): PokeStep => ({ kind, amount, lends, detail });
const sub = (kind: PokeKind, amount: string | null = null, detail: Record<string, string> = {}, facts = SOL, lends = "0") => pokeRow(step(kind, amount, detail, lends), facts).sub;

// ---- the mirror -----------------------------------------------------------------------------------------------------
test("the steps are the SDK planner's, in its order, and every one has a row", () => {
  assert.deepEqual([...POKE_KINDS], [...sdk.CRANK_KINDS]);
  for (const kind of sdk.CRANK_KINDS) {
    assert.ok(isPokeKind(kind));
    const row = pokeRow(step(kind, "1000000", { index: "0", slot: "0", epochId: "1", asset: "0", leaves: "0" }, "10000000"), SOL);
    assert.ok(row.label.length > 3 && row.sub.length > 10, kind);
    assert.ok(ALL.includes(row.label), `${kind}: the label is in the copy file`);
    assert.doesNotMatch(`${row.label} ${row.sub} ${row.notes.join(" ")}`, /undefined|NaN|\[object /, kind);
  }
  // a buyback is the same row on the curve and on the pool
  assert.equal(pokeRow(step("buyback_amm", "5"), SOL).label, pokeRow(step("buyback", "5"), SOL).label);
  // the lend the row prints is the SDK's own figure
  assert.match(sub("buyback", "300000000", {}, SOL, sdk.RENT_CUSHION_LAMPORTS.toString()), /lends 0\.01 SOL for rent and gets it back in the same step\.$/);
  assert.equal(COIN_DECIMALS, 6);
});

test("a planned action becomes a step with its figures as text; a kind this build has no sentence for is left out", () => {
  assert.deepEqual(stepOf({ kind: "collect", amount: BigInt("420000000"), lends: BigInt(0), detail: { why: "creator fees are waiting" } }), { kind: "collect", amount: "420000000", lends: "0", detail: { why: "creator fees are waiting" } });
  assert.deepEqual(stepOf({ kind: "fire_milestone", amount: null, lends: BigInt(0), detail: {} }), { kind: "fire_milestone", amount: null, lends: "0", detail: {} });
  assert.equal(stepOf({ kind: "a_step_from_the_future", amount: null, lends: BigInt(0), detail: {} }), null);
  assert.equal(isPokeKind("tip_the_cranker"), false);
});

// ---- row sentences --------------------------------------------------------------------------------------------------
test("row sentences: amounts are the vault's own, in the coin's quote unit or in the coin", () => {
  assert.equal(sub("collect", "420000000"), "0.42 SOL waiting at pump.fun for this vault");
  assert.equal(sub("collect", "12500000", {}, USDC), "12.5 USDC waiting at pump.fun for this vault");
  assert.equal(sub("collect"), ROW.collect.subPlain, "no figure is made up when the simulation gave none");
  assert.equal(sub("collect_amm", "420000000"), "0.42 SOL waiting at pump.fun's pool for this vault");
  assert.equal(sub("buyback", "300000000", { venue: "curve" }, SOL, "10000000"), "0.3 SOL from the buyback bucket, inside the vault's limits. Your wallet lends 0.01 SOL for rent and gets it back in the same step.");
  assert.equal(sub("pay_team_member", "200000000", { index: "0" }), "0.2 SOL to the wallet stored in team slot 1");
  assert.equal(sub("pay_team_member", "1", { index: "7" }), "0.000000001 SOL to the wallet stored in team slot 8");
  assert.equal(sub("pay_platform", "50000000"), "0.05 SOL to the platform treasury stored on chain");
  assert.equal(sub("release_dev_tokens", "1250000000000"), "1,250,000 BRICK to the creator wallet stored in the vault");
  assert.equal(sub("claim", "9", { epochId: "7", leaves: "0,3,4,9" }), "4 claims from round 7, each to the wallet named in the round");
  assert.equal(sub("claim", "9", { epochId: "7", leaves: "2" }), "1 claim from round 7, each to the wallet named in the round");
  assert.equal(sub("observe_market", null, { windowOpen: "true" }), "One reading of the vault's own measure. A window is open.");
  assert.equal(sub("observe_market", null, { windowOpen: "false" }), ROW.observe_market.closed);
  assert.equal(sub("fire_milestone"), "The window passed. This releases its share.");
  assert.equal(sub("expire_epoch", "5", { asset: "0", epochId: "7" }), "Round 7 is past its last day. Unclaimed rewards go back to the holder bucket.");
  assert.match(sub("expire_epoch", "5", { asset: "1", epochId: "3" }), /^Coin round 3 is past its last day\./);
});

test("row sentences: the rows version 3 adds (the stall rule, a hold that ran out, an expired claim link, the fallback collect)", () => {
  assert.equal(sub("release_stalled_rewards", "800000000"), "No reward round has moved for 30 days. 0.8 SOL goes to the buyback bucket.");
  assert.equal(sub("release_stalled_rewards", "800000000", {}, { ...SOL, stallDays: 1 }), "No reward round has moved for 1 day. 0.8 SOL goes to the buyback bucket.");
  // the vault's own number of days was not read (or is under a day on the test build): no number is printed
  for (const stallDays of [null, 0]) assert.equal(sub("release_stalled_rewards", "800000000", {}, { ...SOL, stallDays }), "No reward round has moved for the time stored in the vault. 0.8 SOL goes to the buyback bucket.");
  assert.equal(sub("burn_stalled_dev_tokens", "2500000000000", { index: "0" }), "Milestone 1 released 2,500,000 BRICK from the dev lock, and no round has handed them out in the time stored in the vault. This burns them.");
  assert.equal(sub("settle_trial", "420000000"), "The creator did not collect the held fees in time. 0.42 SOL goes to buy and burn and the rules lock.");
  assert.equal(sub("expire_held_share", "100000000", { slot: "1" }), "The claim link for team share 2 ran out. The 0.1 SOL it is owed goes to buy and burn, and so does this share from now on.");
  const fallback = pokeRow(step("collect_amm_fallback", "420000000", { why: "x", senderRent: "2039280" }), SOL);
  assert.equal(fallback.label, "Collect creator fees the long way");
  assert.match(fallback.sub, /pump\.fun's own documented route, and 0\.42 SOL lands in the same vault\.$/);
  assert.deepEqual(fallback.notes, ["Your wallet pays 0.00203928 SOL of rent for the vault's wrapped SOL account. That rent stays with the vault. It is inside the cost below."]);
  // a USDC pool has no such rent, and then no note
  assert.deepEqual(pokeRow(step("collect_amm_fallback", "1", { why: "x" }), USDC).notes, []);
  // the first sweep of a SOL pool: the sender pays pump.fun's account rent once, and the row says so
  const first = pokeRow(step("collect_amm", "420000000", { why: "x", senderRent: sdk.TOKEN_ACCOUNT_RENT_LAMPORTS.toString() }), SOL);
  assert.deepEqual(first.notes, [ROW.collect_amm.rent("0.00203928")]);
  assert.deepEqual(pokeRow(step("collect_amm", "420000000", { why: "x" }), SOL).notes, []);
  assert.match(sub("release_reserve", "1500000000", { reason: "deadline" }), /^Its deadline has passed\. 1\.5 SOL/);
  assert.match(sub("release_reserve", "1500000000", { reason: "detached" }), /^pump\.fun redirected this coin's fees/);
});

test("row sentences: no row promises the pressing wallet anything, and none talks about price", () => {
  const keeperLines: string[] = Object.values(KEEPER).flatMap((v) => (typeof v === "string" ? [v] : Object.values(v)));
  const lines = ALL.filter((l) => !keeperLines.includes(l));
  for (const line of lines) {
    assert.doesNotMatch(line, /\b(tip|reward you|you (get|receive|are paid)|points?|leaderboard|rank)\b/i, line);
    assert.doesNotMatch(line, /[‒-―−]|\s-\s|--/, line);
  }
  assert.ok(POKE.ledeOn.includes("Pressing pays you nothing extra."));
  assert.ok(POKE.cost("0.000005").endsWith("Nothing is paid to you."));
});

test("unitsText prints every digit that matters, at any size", () => {
  assert.equal(unitsText("0", 9), "0");
  assert.equal(unitsText("5000", 9), "0.000005");
  assert.equal(unitsText("2039280", 9), "0.00203928");
  assert.equal(unitsText("1000000000", 9), "1");
  assert.equal(unitsText("1234567890123", 9), "1,234.567890123");
  assert.equal(unitsText(BigInt("1000000000000000"), 6), "1,000,000,000");
  assert.equal(unitsText("123456789012345678901234567890", 6), "123,456,789,012,345,678,901,234.56789");
  assert.equal(unitsText("-5000", 9), "-0.000005");
  assert.equal(unitsText("7", 0), "7");
  assert.equal(unitsText("not a number", 9), "0");
});

// ---- the cost line --------------------------------------------------------------------------------------------------
test("the cost line comes from the simulated change of the wallet's SOL", () => {
  assert.equal(costLine("collect", "-5000"), "This will cost your wallet about 0.000005 SOL. Nothing is paid to you.");
  assert.equal(costLine("buyback", BigInt(-5000)), "This will cost your wallet about 0.000005 SOL. Nothing is paid to you.");
  // rent the sender pays shows up in the figure, because it is the simulation's
  assert.equal(costLine("collect_amm", "-2044280"), "This will cost your wallet about 0.00204428 SOL. Nothing is paid to you.");
  // a claim can be the pressing wallet's own, so its line never says "nothing is paid to you"
  assert.equal(costLine("claim", "-5000"), "This will cost your wallet about 0.000005 SOL. Each claim goes to the wallet the round names.");
  assert.equal(costLine("claim", "995000"), POKE.costNone);
  // the simulation did not report the balance: no figure is printed
  assert.equal(costLine("collect", "0"), POKE.costUnknown);
  assert.equal(costLine("collect", "garbage"), POKE.notReady);
});

test("the time a list was checked is printed in UTC", () => {
  assert.equal(checkedTime(Date.parse("2027-01-31T14:05:59Z")), "14:05 UTC");
  assert.equal(POKE.nothing(checkedTime(Date.parse("2027-01-31T00:00:00Z"))), "Nothing to poke right now. Checked 00:00 UTC.");
});

// ---- both flag variants ---------------------------------------------------------------------------------------------
const LOCAL = { NEXT_PUBLIC_CLUSTER: "localnet", NEXT_PUBLIC_RPC_URL: "http://127.0.0.1:18899", NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID: "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW" };
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

test("the section: off by default, and with the flag off it says so and offers no button", () => {
  // this test runs with no NEXT_PUBLIC_* set, which is the default build
  assert.equal(CONFIG.crank, false);
  const off = resolveConfig({ ...LOCAL });
  assert.equal(off.crank, false);
  for (const wallet of [null, WALLET]) assert.equal(pokeMode({ chain: off.chain, crank: off.crank, wallet }), "off");
  assert.equal(pokeMode({ chain: false, crank: true, wallet: WALLET }), "off", "no chain, no buttons, whatever the flag says");
  assert.equal(pokeLede("off"), POKE.ledeOff);
  assert.match(POKE.ledeOff, /not switched on in this build/);
  assert.match(POKE.ledeOff, /already open to any wallet/);
  assert.match(POKE.ledeOff, /bop-crank/);
  // with no button drawn, the sentence does not point at "these" buttons
  assert.doesNotMatch(POKE.ledeOff, /\b(these|below|press)\b/i);
});

test("the section: with the flag on, a wallet may read and press; without one it is asked to connect", () => {
  const on = resolveConfig({ ...LOCAL, NEXT_PUBLIC_CRANK_ENABLED: "true" });
  assert.equal(on.crank, true);
  assert.equal(pokeMode({ chain: on.chain, crank: on.crank, wallet: null }), "no-wallet");
  assert.equal(pokeMode({ chain: on.chain, crank: on.crank, wallet: WALLET }), "ready");
  for (const mode of ["no-wallet", "ready"] as const) assert.equal(pokeLede(mode), POKE.ledeOn);
  assert.match(POKE.ledeOn, /never to the wallet that pressed/);
  assert.equal(POKE.noWallet, "Connect a wallet to press these. Reading is free.");
});

test("the keeper answer, flag on: any wallet can send the steps from the coin's vault tab", () => {
  const said = keeperAnswer(true);
  assert.equal(said.q, "who keeps a vault going?");
  assert.equal(said.verdict, "keeper. and you.");
  assert.ok(said.a.includes("any wallet can send them, from the coin's vault tab."));
  assert.ok(said.a.includes("if our keeper stops, the money stays in the vault under the same rules."));
  assert.doesNotMatch(said.a, /bop-crank|not switched on/);
  assert.match(said.a, /one job is still ours: working out who gets which share of the holder rewards\.$/);
});

test("the keeper answer, flag off: it names the bop-crank tool and promises no button", () => {
  const said = keeperAnswer(false);
  assert.ok(said.a.includes("any wallet can send them with the bop-crank tool. the buttons on this site are not switched on in this build."));
  assert.ok(said.a.includes("if our keeper stops, the money stays in the vault under the same rules."));
  assert.doesNotMatch(said.a, /vault tab/);
  assert.doesNotMatch(said.verdict, /poke/, "the verdict does not point at a button that is off");
  assert.match(said.a, /one job is still ours: working out who gets which share of the holder rewards\.$/);
  // what the build with no flag set prints is this one
  assert.deepEqual(keeperAnswer(CONFIG.crank), said);
  // the same help either way, and it does not promise the stall fallback on a coin that did not switch it on
  assert.equal(keeperAnswer(true).help, said.help);
  assert.match(said.help, /If the creator switched the fallback on/);
  // poomp's lowercase in the questions panel: both answers
  for (const a of [keeperAnswer(true).a, said.a]) assert.equal(a, a.toLowerCase());
});

// ---- where the chain code may be -----------------------------------------------------------------------------------
test("the pure file and the component load no chain library with the page; the chain file refuses with the flag off", () => {
  const pure = readFileSync("lib/crank.ts", "utf8");
  assert.doesNotMatch(pure, /from "@bop\/sdk"|from "@solana\/|from "@\/lib\/chain/);
  const component = readFileSync("components/coin-dialog/Poke.tsx", "utf8");
  // only a type crosses from the chain file, and the SDK never does: the code arrives with import() on a press
  assert.doesNotMatch(component, /from "@bop\/sdk"|from "@solana\//);
  assert.deepEqual(component.match(/^import .*@\/lib\/chain.*$/gm), ['import type { ReadyCrank } from "@/lib/chain/crank";']);
  assert.match(component, /process\.env\.NEXT_PUBLIC_CRANK_ENABLED === "true" \? \(\) => import\("@\/lib\/chain\/crank"\) : null/);
  const chain = readFileSync("lib/chain/crank.ts", "utf8");
  for (const fn of ["readCranks", "sendCrank"]) assert.match(chain, new RegExp(`export async function ${fn}\\([^\\n]*\\n  if \\(!CONFIG\\.crank\\) return refuse\\(POKE\\.off\\);`), fn);
  // the planner is the SDK's: this site builds no crank instruction of its own
  assert.doesNotMatch(chain, /Instruction\(/);
});
