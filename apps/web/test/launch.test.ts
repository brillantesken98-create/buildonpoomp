import { test } from "node:test";
import assert from "node:assert/strict";
import { BUYBACK_LIMITS, DEFAULT_SPLIT, EMPTY_VALUES, LAUNCH_ENABLED, NOT_ENABLED_MESSAGE, devBuyUnlockLine, initialValues, lockSchedule, quoteLaunch, solExact, submitLaunch, toInput, validate, walletError, type LaunchInput } from "../lib/launch";
import { fromLaunchQuery } from "../lib/launch-link";
import { NO_EXTRAS } from "../lib/launch-extras";
import { isBusy, statusAfterEdit, submitAction, type Status } from "../lib/launch-status";
import { fieldsProblem } from "../lib/metadata-rules";

const WALLET = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const input: LaunchInput = { name: "brick", symbol: "BRICK", description: "", image: null, split: DEFAULT_SPLIT, locked: true, payoutWallet: WALLET, devBuy: null, extras: NO_EXTRAS };
const file = (type: string, size: number) => ({ type, size, name: "x" }) as unknown as File;

test("with no environment the launch is off and both doors say so without touching a chain", async () => {
  assert.equal(LAUNCH_ENABLED, false);
  assert.deepEqual(await submitLaunch(input), { ok: false, reason: NOT_ENABLED_MESSAGE });
  assert.deepEqual(await quoteLaunch(input, WALLET), { ok: false, reason: NOT_ENABLED_MESSAGE });
});

test("the preview's rules are unchanged: an image is optional", () => {
  assert.deepEqual(validate(input), {});
  assert.deepEqual(validate({ ...input, image: file("image/png", 10) }), {});
});

test("a real launch needs a picture, and SOL has 9 decimals", () => {
  assert.match(validate(input, { forLaunch: true }).image ?? "", /Pick a picture/);
  assert.deepEqual(validate({ ...input, image: file("image/png", 10) }, { forLaunch: true }), {});
  assert.match(validate({ ...input, image: file("image/svg+xml", 10) }, { forLaunch: true }).image ?? "", /not a PNG/);
  const dev = (sol: number) => validate({ ...input, image: file("image/png", 10), devBuy: { amount: sol, cliffDays: 30, vestDays: 180 } }, { forLaunch: true }).devSol;
  assert.equal(dev(0.5), undefined);
  assert.equal(dev(0.1), undefined);
  assert.equal(dev(0.000000001), undefined);
  assert.match(dev(0.0000000001) ?? "", /9 decimal places/);
  assert.match(dev(0) ?? "", /more than 0 SOL/);
});

test("the payout wallet check still reads addresses the same way", () => {
  assert.equal(walletError(WALLET), undefined);
  assert.match(walletError("") ?? "", /Paste the Solana address/);
  assert.match(walletError("0".repeat(40)) ?? "", /never 0, O, I or l/);
  assert.match(walletError(WALLET.slice(2)) ?? "", /does not decode|characters/);
});

test("lamports print as exact SOL", () => {
  assert.equal(solExact(0), "0");
  assert.equal(solExact(5000), "0.000005");
  assert.equal(solExact(1_000_000_000), "1");
  assert.equal(solExact(1_234_567_890), "1.23456789");
  assert.equal(solExact(23_416_080), "0.02341608");
  assert.equal(solExact(1_500_000_000_000), "1,500");
});

const u = (cp: number) => String.fromCodePoint(cp);

test("the form refuses exactly the text the upload route refuses, as a field error, before anything is priced or signed", () => {
  const family = `${u(0x1f468)}${u(0x200d)}${u(0x1f469)}${u(0x200d)}${u(0x1f467)}`;
  const emoji = { ...input, name: `fam ${family}`, description: `we are ${family}` };
  assert.deepEqual(validate(emoji), {}, "a joined emoji passes the form");
  assert.equal(fieldsProblem({ name: emoji.name, symbol: emoji.symbol, description: emoji.description }), null, "and passes the server");
  for (const bad of [`br${u(0x200b)}ick`, `br${u(0x202e)}ick`, u(0x3164), `b${u(0x301).repeat(4)}`]) {
    const errors = validate({ ...input, name: bad });
    assert.match(errors.name ?? "", /^The name (holds an invisible|stacks more than 3|has nothing visible)/, JSON.stringify(bad));
    assert.notEqual(fieldsProblem({ name: bad, symbol: "B", description: "" }), null);
  }
  assert.match(validate({ ...input, symbol: `B${u(0xad)}` }).symbol ?? "", /^The ticker holds/);
  assert.match(validate({ ...input, description: `a${u(0x61c)}b` }).description ?? "", /^The description holds/);
  assert.deepEqual(validate({ ...input, description: "line one\r\nline two" }), {}, "line breaks in a description are fine");
});

// Regression: the review described the payout wallet only as where "the creator share" goes. The vault also releases
// the locked dev buy to that wallet, so pointing it elsewhere gave the dev buy away without a word.
test("wherever a dev buy is described, it says the tokens unlock to the payout wallet, and says so loudly when that is not the paying wallet", () => {
  const other = "87CVbbdFMbyVfQXEHdAfrFz3pgJaSBcJ7oVhCkqfkDCC";
  const same = devBuyUnlockLine(WALLET, WALLET);
  assert.match(same, /go to the creator payout wallet, which is the wallet paying for them/);
  const elsewhere = devBuyUnlockLine(other, WALLET);
  assert.ok(elsewhere.includes(other), "the full address is printed");
  assert.match(elsewhere, /not to the wallet that pays for them/);
  assert.match(devBuyUnlockLine(other, null), /not to the wallet that pays for them/, "with no wallet connected it does not claim they are the same");
});

test("the dev lock is described the way the vault runs it: nothing before the cliff, then evenly from the cliff to the last day", () => {
  assert.equal(lockSchedule(30, 180), "Nothing unlocks for the first 30 days after the buy. Then the tokens unlock evenly from day 30 to day 180.");
  assert.equal(lockSchedule(0, 10), "The tokens unlock evenly from the buy to day 10 after it.");
  assert.equal(lockSchedule(7, 7), "Nothing unlocks for 7 days after the buy. Then everything unlocks at once.");
  assert.deepEqual(BUYBACK_LIMITS, { maxSpendLamports: 250_000_000, minIntervalSeconds: 60, maxSlippageBps: 300 }, "the limits the review prints are the ones passed to the vault");
});

// Regression: the retry and refund buttons for a half-done launch were the only way to its deposit, and typing one
// character in any field, or pressing the main button, replaced them with nothing.
test("a half-done, unknown or finished launch stays on screen through edits, and the main button never starts a new launch over one", () => {
  const partial: Status = { kind: "partial", mint: "M", signature: "S", reason: "r", working: null, done: null };
  const unknown: Status = { kind: "unknown", mint: "M", pending: { signature: "S", lastValidBlockHeight: 10 }, reason: "r", checking: false };
  const success: Status = { kind: "success", mint: "M", signature: "S", vaultSignature: null };
  for (const kept of [partial, unknown, success, { kind: "idle" } as Status, { kind: "invalid", count: 2 } as Status]) assert.equal(statusAfterEdit(kept), kept, kept.kind);
  const quote = { enough: true } as Extract<Status, { kind: "quoted" }>["quote"];
  for (const stale of [{ kind: "quoted", quote, wallet: WALLET }, { kind: "failure", reason: "r", certain: true }, { kind: "needWallet" }, { kind: "preview", facts: [] }] as Status[]) {
    assert.deepEqual(statusAfterEdit(stale), { kind: "idle" }, stale.kind);
  }
  assert.equal(submitAction(partial), "settle-first", "the main button does not price a new launch while a deposit is waiting");
  assert.equal(submitAction({ ...partial, working: "retry" }), "settle-first");
  assert.equal(submitAction({ ...partial, done: { what: "refund", signature: "S2" } }), "price", "once settled, a new launch may be priced");
  assert.equal(submitAction(unknown), "check", "an unknown launch is asked about, not launched again");
  assert.equal(submitAction({ kind: "quoted", quote, wallet: WALLET }), "sign");
  assert.equal(submitAction({ kind: "quoted", quote: { ...quote, enough: false }, wallet: WALLET }), "price");
  assert.equal(submitAction({ kind: "failure", reason: "r", certain: true }), "price");
  assert.equal(submitAction(success), "price");
  assert.deepEqual([isBusy({ ...unknown, checking: true }), isBusy(unknown), isBusy({ ...partial, working: "refund" }), isBusy(partial)], [true, false, true, false]);
});

test("name and ticker are counted in UTF-8 bytes, as pump.fun counts them, so the form never accepts one pump.fun refuses", () => {
  // 32 accented letters are 32 characters and 64 bytes: pump.fun answers NameTooLong (Left: 32, Right: 64)
  const accented = "é".repeat(32);
  assert.match(validate({ ...input, name: accented }).name ?? "", /names stop at 32 bytes\. This one is 64\. Accented letters and emoji take 2 to 4 bytes each\./);
  assert.equal(validate({ ...input, name: "é".repeat(16) }).name, undefined, "16 accented letters are exactly 32 bytes");
  assert.match(validate({ ...input, name: "é".repeat(16) + "a" }).name ?? "", /This one is 33\./);
  assert.equal(validate({ ...input, name: "a".repeat(32) }).name, undefined, "32 plain letters still pass");
  assert.equal(validate({ ...input, name: "a".repeat(33) }).name, "pump.fun names stop at 32 bytes. This one is 33.", "plain text gets no note about accents");
  assert.match(validate({ ...input, symbol: "é".repeat(7) }).symbol ?? "", /tickers stop at 13 bytes\. This one is 14\./);
  assert.equal(validate({ ...input, symbol: "é".repeat(6) + "A" }).symbol, undefined, "13 bytes pass");
  assert.match(validate({ ...input, symbol: "😀😀😀😀" }).symbol ?? "", /This one is 16\./);
});

test("the note a browser keeps about a launch between its two transactions: written, updated, read back clean, and removed", async () => {
  const { forgetHalfLaunch, readHalfLaunches, rememberHalfLaunch } = await import("../lib/launch-memory");
  const held = new Map<string, string>();
  const store = { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => { held.set(k, v); }, removeItem: (k: string) => { held.delete(k); } };
  const SIG = "5".repeat(88);
  const MINT = "So11111111111111111111111111111111111111112";
  assert.deepEqual(readHalfLaunches(store), []);
  rememberHalfLaunch({ mint: MINT, launcher: WALLET, vaultSignature: null }, store, 1000);
  rememberHalfLaunch({ mint: MINT, launcher: WALLET, vaultSignature: SIG }, store, 2000);
  assert.deepEqual(readHalfLaunches(store), [{ mint: MINT, launcher: WALLET, vaultSignature: SIG, at: 2000 }], "one note per launch, the newest");
  // nothing secret is ever in it: only the three public values and a time
  assert.deepEqual(Object.keys(JSON.parse([...held.values()][0])[0]).sort(), ["at", "launcher", "mint", "vaultSignature"]);
  // text that is not a note is never read back as one
  held.set([...held.keys()][0], JSON.stringify([{ mint: "<script>", launcher: WALLET }, { mint: MINT, launcher: WALLET, vaultSignature: "not a signature", at: "x" }, 7]));
  assert.deepEqual(readHalfLaunches(store), [{ mint: MINT, launcher: WALLET, vaultSignature: null, at: 0 }]);
  held.set([...held.keys()][0], "{not json");
  assert.deepEqual(readHalfLaunches(store), []);
  rememberHalfLaunch({ mint: MINT, launcher: WALLET, vaultSignature: SIG }, store, 3000);
  forgetHalfLaunch(MINT, store);
  assert.equal(held.size, 0, "forgetting the last note removes the key");
  // no storage at all (a server, private mode): no memory, and nothing throws
  rememberHalfLaunch({ mint: MINT, launcher: WALLET, vaultSignature: SIG }, null);
  forgetHalfLaunch(MINT, null);
  assert.deepEqual(readHalfLaunches(null), []);
});

test("a launch found again after a reload is still a half-done launch: the main button prices nothing until its vault is closed", () => {
  const restored: Status = { kind: "partial", mint: "M", signature: null, reason: "r", working: null, done: null, restored: true };
  assert.equal(submitAction(restored), "settle-first");
  assert.equal(statusAfterEdit(restored), restored, "editing the form does not clear it");
  assert.equal(submitAction({ ...restored, done: { what: "refund", signature: "S2" } }), "price");
});

test("the form's starting values come from the launch link reader: the query, then the connected wallet, then blanks", () => {
  // nothing in the address: the form the site always started with, and a launch with nothing extra in it
  assert.deepEqual(initialValues({}), EMPTY_VALUES);
  assert.deepEqual(toInput({ ...initialValues({}), name: "brick", symbol: "BRICK", payoutWallet: WALLET, locked: true }), input);
  assert.deepEqual(initialValues({}, WALLET), { ...EMPTY_VALUES, payoutWallet: WALLET });
  // the address shapes /launch always took still fill the form in
  const old = initialValues({ name: "brick", symbol: "BRICK", burn: "5000", holders: "3000", creator: "2000" }, WALLET);
  const split = { buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000 };
  assert.deepEqual(old, { ...EMPTY_VALUES, name: "brick", symbol: "BRICK", split, gradSplit: split, payoutWallet: WALLET });
  assert.deepEqual(initialValues({ burn: "50", holders: "30", creator: "20" }).split, split);
  assert.deepEqual(initialValues({ burn: "55", holders: "30", creator: "20" }).split, DEFAULT_SPLIT);
  assert.deepEqual(initialValues({ name: ["first", "second"] }).name, "first");
  assert.equal(initialValues({ name: "n".repeat(500) }).name.length, 200);
  // it is exactly what the reader returns, laid over the blanks: one reader, no second copy of its rules here
  const query = { v: "1", burn: "5000", holders: "3000", creator: "2000", lock: "1", dev: "0.5", cliff: "7", vest: "60", loy: "40.14", team: "60.40", ref: WALLET };
  const read = fromLaunchQuery(query);
  assert.deepEqual(initialValues(query, WALLET), { ...EMPTY_VALUES, gradSplit: split, ...read.values, payoutWallet: WALLET });
  // the query string never sets a wallet: with none connected the payout wallet is blank and the launch is refused
  const crafted = initialValues({ payoutWallet: WALLET, wallet: WALLET, team: `${WALLET}:100` });
  assert.deepEqual(crafted, EMPTY_VALUES);
  assert.match(validate(toInput({ ...crafted, name: "brick", symbol: "BRICK" })).payoutWallet ?? "", /Paste the Solana address/);
  // and a link that was not read leaves the form as it always starts
  assert.deepEqual(initialValues({ v: "9", lock: "1", name: "x" }), EMPTY_VALUES);
  assert.deepEqual(initialValues({ name: "x".repeat(5000), lock: "1" }), EMPTY_VALUES);
});
