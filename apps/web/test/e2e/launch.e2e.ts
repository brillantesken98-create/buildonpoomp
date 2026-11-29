// End to end, against the LOCAL dev stack (scripts/dev-stack.sh start) and the site (port 3331 unless
// NEXT_PUBLIC_SITE_URL says otherwise): the same lib/chain/launch.ts the browser runs, with a keypair standing in for
// the wallet. Version 2 of the vault: the launch is init_vault, pump.fun's create and the binding (the locked dev buy,
// or activate) in one transaction, or "init-vault" then "create" when that does not fit.
//   set -a && . ../../.dev-stack/web.env && set +a && npm run test:e2e
// (bundled to ES modules first, because @bop/sdk is ESM only and this package is not)
// Refuses anything that is not localnet on this machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import fs from "node:fs";
import { AddressLookupTableAccount, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SendTransactionError, Transaction, TransactionMessage, VersionedTransaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { SOL_QUOTE, activateInstruction, buildLaunchTransaction, getCoinMetadata, getPlatformState, getVaultState, lookupTableInstructions, updatePlatformInstruction } from "@bop/sdk";
import sharp from "sharp";
import { base58Encode } from "../../lib/base58";
import { CONFIG } from "../../lib/config";
import { UNPRICED_BINDING_MARGIN, cancelDevBuy, chain, checkLaunch, checkSent, closeUnboundVault, executeLaunch, finishLaunch, lookupTableProblem, planMismatch, prepareLaunch, retryDevBuy, steps, vaultRecovery, type Deps } from "../../lib/chain/launch";
import { DEFAULT_SPLIT, type LaunchInput } from "../../lib/launch";
import type { Signer } from "../../lib/wallet/store";

if (CONFIG.cluster !== "localnet" || !CONFIG.rpcUrl || !CONFIG.programId) throw new Error("load .dev-stack/web.env first: this test only runs on localnet");
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3331";
if (!["localhost", "127.0.0.1"].includes(new URL(SITE).hostname)) throw new Error("the site under test must be on this machine");
const conn = new Connection(CONFIG.rpcUrl, "confirmed");
// Fail fast if the site on 3331 is not the build this test expects: a leftover server from another run answers
// with the wrong cluster, the wrong database or a full rate limiter, and every upload below would fail for a reason
// that has nothing to do with the code under test.
{
  const probe = await fetch(`${SITE}/api/metadata`, { method: "POST", body: "x" }).catch(() => null);
  if (!probe) throw new Error(`no site is answering on ${SITE}: build and start it with .dev-stack/web.env first`);
  const said = ((await probe.json().catch(() => null)) as { error?: string } | null)?.error ?? "";
  if (probe.status !== 415) throw new Error(`the site on ${SITE} is not the localnet build this test expects (a junk upload got ${probe.status} "${said}", expected 415). Stop whatever is serving that port and start this build.`);
  const page = await fetch(`${SITE}/launch`);
  if (!(page.headers.get("content-security-policy") ?? "").includes(new URL(CONFIG.rpcUrl).origin)) throw new Error(`the site on ${SITE} was not built with this RPC (${CONFIG.rpcUrl}) in its policy: rebuild it with .dev-stack/web.env`);
}
const programId = new PublicKey(CONFIG.programId);
/** For assertion messages: a priced session holds the lookup table, whose state has bigints in it. */
const show = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v));

async function funded(sol: number): Promise<Keypair> {
  const k = Keypair.generate();
  if (sol > 0) {
    const sig = await conn.requestAirdrop(k.publicKey, Math.round(sol * LAMPORTS_PER_SOL));
    await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
  }
  return k;
}
/** A wallet made of a keypair. `rejectAt` lists which signing requests (0 = the message, 1 = first transaction, ...) it says no to. */
function walletOf(k: Keypair, rejectAt: number[] = []): Signer & { asked: number } {
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(k.secretKey.slice(0, 32))]);
  const key = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const gate = (w: { asked: number }) => { if (rejectAt.includes(w.asked++)) throw Object.assign(new Error("User rejected the request."), { code: 4001 }); };
  const w = {
    asked: 0,
    address: k.publicKey.toBase58(),
    async signTransaction(bytes: Uint8Array) { gate(w); const tx = VersionedTransaction.deserialize(bytes); tx.sign([k]); return tx.serialize(); },
    async signMessage(message: Uint8Array) { gate(w); return new Uint8Array(sign(null, message, key)); },
  };
  return w;
}
const upload: Deps["upload"] = async (form) => {
  const r = await fetch(`${SITE}/api/metadata`, { method: "POST", body: form });
  const body = (await r.json()) as { uri?: string; error?: string };
  if (!r.ok || !body.uri) throw new Error(`upload ${r.status}: ${body.error}`);
  return { uri: body.uri };
};
let pictures = 0;
async function picture(): Promise<File> {
  // a different colour each time, so each test stores its own metadata row
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 40 + pictures++ * 30, g: 200, b: 120 } } }).png().toBuffer();
  return new File([new Uint8Array(png)], "coin.png", { type: "image/png" });
}
const base = async (k: Keypair, over: Partial<LaunchInput> = {}): Promise<LaunchInput> => ({
  name: `e2e brick ${pictures}`, symbol: "E2E", description: "made by apps/web/test/e2e", image: await picture(), split: DEFAULT_SPLIT, locked: true, payoutWallet: k.publicKey.toBase58(), devBuy: null, ...over,
});
const balance = (k: Keypair) => conn.getBalance(k.publicKey, "confirmed");
// With the platform's lookup table a launch with a dev buy is one transaction on this stack; without any table it does
// not fit at all. A launch grows into two transactions ("init-vault", then "create") when its metadata address is long
// enough. To reach that shape here without a longer site address, these tests launch with a lookup table of their own
// that holds only the first few of the platform table's addresses: the most that still makes the launch two.
const SPLIT = { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500 };
let small: Promise<AddressLookupTableAccount[]> | null = null;
function smallTable(): Promise<AddressLookupTableAccount[]> {
  small ??= (async () => {
    const { tables } = await chain();
    const full = tables[0].state.addresses;
    const payer = await funded(5);
    let keep = 0;
    for (let n = full.length - 1; n > 0 && !keep; n--) {
      const fake = new AddressLookupTableAccount({ key: Keypair.generate().publicKey, state: { ...tables[0].state, addresses: full.slice(0, n) } });
      const plan = await buildLaunchTransaction({
        connection: conn, programId, launcher: payer.publicKey, mint: Keypair.generate().publicKey, name: "e2e", symbol: "E2E", uri: `${SITE}/m/${"0".repeat(32)}.json`, mayhemMode: false,
        rules: { bonding: SPLIT, locked: true }, creatorPayoutWallet: payer.publicKey, lookupTables: [fake], devBuy: { solAmount: 0.3, slippageBps: 500, cliffSeconds: 0, vestSeconds: 86_400 },
      }).catch(() => null);
      if (plan?.transactions.length === 2) keep = n;
    }
    assert.ok(keep > 0, "no part of the platform's lookup table makes a dev buy launch two transactions");
    const made = lookupTableInstructions({ authority: payer.publicKey, payer: payer.publicKey, recentSlot: await conn.getSlot("finalized"), addresses: full.slice(0, keep) });
    for (const ix of [made.create, ...made.extend]) await sendAndConfirmTransaction(conn, new Transaction().add(ix), [payer], { commitment: "confirmed" });
    // A table can be used one slot after its last extension. Wait until that slot is finalized, so every bank a
    // transaction is checked against (the node's preflight included) already has the whole table.
    const from = await conn.getSlot("confirmed");
    while ((await conn.getSlot("finalized")) <= from) await new Promise((r) => setTimeout(r, 400));
    const table = (await conn.getAddressLookupTable(made.table)).value;
    assert.ok(table && table.state.addresses.length === keep, "the test's lookup table was filled");
    console.log(`      the test's own lookup table holds ${keep} of the platform table's ${full.length} addresses`);
    return [table];
  })();
  return small;
}
// Without the table, a launch with NO dev buy and a long name is two transactions too (the binding is activate).
const LONG = { name: "e2e brick with a very long name!", symbol: "E2ELONGTICKER" };

test("one transaction, no dev buy: the priced total is exactly what leaves the wallet, and the coin carries the platform's metadata", async () => {
  const k = await funded(5);
  const input = await base(k);
  const before = await balance(k);
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok, show(priced));
  const q = priced.session.quote;
  assert.deepEqual([q.exact, q.enough, q.atomic, q.transactions.map((t) => t.label), q.binding, q.secondUnpriced, q.balanceLamports], [true, true, true, ["launch"], "activate", false, before]);
  assert.match(q.transactions[0].does.join(" "), /Binds the vault to the coin/, "with no dev buy the list says the launch binds the vault");
  assert.equal(q.lines.reduce((a, l) => a + l.lamports, 0), q.totalLamports, "the lines add up to the total");
  const stages: string[] = [];
  const out = await executeLaunch(input, walletOf(k), priced.session, (s) => stages.push(s), { upload });
  assert.ok(out.ok, show(out));
  assert.equal(out.mint, q.mint, "the coin has the address that was shown before signing");
  assert.deepEqual(stages, ["message", "upload", "build", "sign", "send", "confirm"]);
  const spent = before - (await balance(k));
  console.log(`      priced ${q.totalLamports} lamports, spent ${spent}`);
  assert.equal(spent, q.totalLamports, "priced total equals what was spent");
  const status = (await conn.getSignatureStatuses([out.signature])).value[0];
  assert.ok(status && !status.err, "the signature is real and succeeded");
  const vault = await getVaultState(conn, new PublicKey(out.mint), { programId });
  assert.ok(vault && vault.locked && vault.authority.equals(k.publicKey));
  // version 2: the vault is bound in the launch itself, and the form's one split is both of the vault's splits
  assert.equal(vault.active, true, "the launch bound the vault: its rules are in force");
  const one = { buybackBps: 6000, holdersBps: 2500, creatorBps: 1500, reserveBps: 0 };
  assert.deepEqual([vault.splits[0], vault.splits[1], vault.splitInForce], [one, one, one], "the same split on the bonding curve and after graduation, and no burn reserve");
  // and nothing else version 2 added was switched on: a SOL coin, one payout wallet, one-snapshot rewards, no milestones
  assert.deepEqual([vault.quote.kind, vault.quoteDecimals, vault.loyaltyMode, vault.hasMilestones, vault.devHasShares, vault.minEligibleBalance, vault.reserveDeadlineTs], [0, 9, 0, false, false, BigInt(0), BigInt(0)]);
  assert.deepEqual(vault.team.map((t) => [t.wallet.toBase58(), t.bps]), [[k.publicKey.toBase58(), 10_000]], "the team is the one creator payout wallet");
  assert.ok(vault.seed > BigInt(0) && vault.gradCap > BigInt(0), "bound on a live curve: the seed and the graduation reading are known");
  const meta = await getCoinMetadata(conn, new PublicKey(out.mint));
  assert.ok(meta && meta.uri.startsWith(`${SITE}/m/`) && meta.uri.length <= 200, meta?.uri);
  const json = (await (await fetch(meta.uri)).json()) as { name: string; symbol: string; description: string; image: string };
  assert.deepEqual([json.name, json.symbol, json.description], [input.name, "E2E", "made by apps/web/test/e2e"]);
  assert.equal((await fetch(json.image)).headers.get("content-type"), "image/png");

  // the same priced launch cannot be sent a second time
  const again = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(!again.ok && /already exists/.test(again.reason), show(again));
});

test("one transaction with a locked dev buy (the lookup table makes it fit), priced exactly", async () => {
  const k = await funded(5);
  const input = await base(k, { locked: false, devBuy: { sol: 0.4, cliffDays: 30, vestDays: 180 } });
  const before = await balance(k);
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok, show(priced));
  const q = priced.session.quote;
  assert.deepEqual([q.exact, q.atomic, q.transactions.map((t) => t.label), q.binding, q.devBuy?.lamports], [true, true, ["launch"], "dev-buy", 400_000_000]);
  const out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(out.ok, show(out));
  assert.equal(before - (await balance(k)), q.totalLamports, "priced total equals what was spent");
  const vault = await getVaultState(conn, new PublicKey(out.mint), { programId });
  assert.ok(vault && vault.devBuyDone && !vault.locked && vault.active, "the dev buy bound the vault");
  assert.equal(vault.devBuyPendingAmount, BigInt(0));
  // the three buyback limits the review prints are the ones in the vault
  assert.deepEqual([vault.buybackMaxSpend, Number(vault.buybackMinIntervalSecs), vault.buybackMaxSlippageBps], [BigInt(250_000_000), 60, 300]);
  assert.deepEqual([vault.devCliffSecs, vault.devVestingSecs], [BigInt(30 * 86400), BigInt(150 * 86400)], "180 days from launch with a 30 day cliff is 150 days after the cliff");
  assert.ok(Number(vault.devLockedTokens) / 1e6 >= q.devBuy!.minTokens);
});

test("saying no in the wallet: at the message nothing is uploaded or sent; at the transaction nothing is sent; then it works", async () => {
  const k = await funded(5);
  const input = await base(k);
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok);
  const before = await balance(k);
  const noMessage = await executeLaunch(input, walletOf(k, [0]), priced.session, () => {}, { upload });
  assert.ok(!noMessage.ok && noMessage.kind === "rejected" && /nothing was signed and nothing was sent/.test(noMessage.reason), show(noMessage));
  const noTx = await executeLaunch(input, walletOf(k, [1]), priced.session, () => {}, { upload });
  assert.ok(!noTx.ok && noTx.kind === "rejected", show(noTx));
  assert.equal(await balance(k), before, "no SOL moved");
  assert.equal(await conn.getAccountInfo(priced.session.mint.publicKey), null, "no coin was created");
  const ok = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(ok.ok, "the same priced launch goes through once the wallet says yes");
});

test("not enough SOL: priced as a lower bound, marked not enough, and nothing can be signed", async () => {
  const empty = await funded(0);
  const none = await prepareLaunch(await base(empty), empty.publicKey.toBase58());
  assert.ok(none.ok, show(none));
  assert.deepEqual([none.session.quote.exact, none.session.quote.enough, none.session.quote.balanceLamports], [false, false, 0]);
  assert.ok(none.session.quote.totalLamports > 0);

  const poor = await funded(0.2);
  const input = await base(poor, { devBuy: { sol: 1, cliffDays: 0, vestDays: 10 } });
  const short = await prepareLaunch(input, poor.publicKey.toBase58());
  assert.ok(short.ok, show(short));
  assert.deepEqual([short.session.quote.exact, short.session.quote.enough], [false, false]);
  assert.ok(short.session.quote.totalLamports > 1_000_000_000, "the lower bound includes the dev buy");
});

test("a simulation the program refuses is decoded before any wallet opens", async () => {
  const k = await funded(5);
  // 100% to one share is allowed; a payout wallet that is the system program is not something the vault accepts or rejects
  // predictably, so force a refusal the SDK cannot catch first: a name pump.fun's create rejects is not available either.
  // The dependable refusal is the vault's own: a launch whose mint already exists.
  const input = await base(k);
  const first = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(first.ok);
  const done = await executeLaunch(input, walletOf(k), first.session, () => {}, { upload });
  assert.ok(done.ok);
  // re-simulating a launch for that same mint must fail in a program, and the failure must name it
  const { failureFromChain } = await import("../../lib/chain/errors");
  const plan = await buildLaunchTransaction({
    connection: conn, programId, launcher: k.publicKey, mint: first.session.mint.publicKey, name: "x", symbol: "X", uri: `${SITE}/m/${"0".repeat(32)}.json`, mayhemMode: false,
    rules: { bonding: { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500 }, locked: true }, creatorPayoutWallet: k.publicKey,
  });
  const sim = await conn.simulateTransaction(plan.transactions[0].transaction, { sigVerify: false, replaceRecentBlockhash: true });
  assert.ok(sim.value.err, "the second launch of one mint fails");
  const f = failureFromChain(sim.value.err, sim.value.logs, { vaultProgramId: programId.toBase58(), programNames: { "11111111111111111111111111111111": "the system program" }, stage: "The launch did not pass its simulation" });
  console.log(`      decoded: ${f.reason}`);
  assert.equal(f.kind, "simulation");
  assert.match(f.reason, /the system program refused it in instruction \d\. AccountAlreadyInUse \(0, 0x0\): an account this creates already exists\./);
});

/** Makes the network refuse the Nth transaction this page sends (1 = the first), as an RPC node that will not take it does. */
async function refusingSend<T>(nth: number, run: () => Promise<T>): Promise<T> {
  const { connection } = await chain();
  const real = connection.sendRawTransaction.bind(connection);
  let sends = 0;
  connection.sendRawTransaction = (async (...args: Parameters<typeof real>) => {
    if (++sends === nth) throw new SendTransactionError({ action: "send", signature: "", transactionMessage: "Transaction simulation failed: Blockhash not found", logs: [] });
    return real(...args);
  }) as typeof real;
  try {
    return await run();
  } finally {
    connection.sendRawTransaction = real;
  }
}
const TWO_STAGES = ["message", "upload", "build", "vault-sign", "create-sign", "vault-send", "vault-confirm", "create-send", "create-confirm"];

test("two transactions with a dev buy: the vault first, then the coin with the dev buy that binds it, both signed before either is sent", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.3, cliffDays: 1, vestDays: 2 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { lookupTables: await smallTable() });
  assert.ok(priced.ok, show(priced));
  const q = priced.session.quote;
  assert.deepEqual([q.atomic, q.binding, q.transactions.map((t) => t.label)], [false, "dev-buy", ["init-vault", "create"]]);
  assert.equal(q.marginLamports, q.secondUnpriced ? UNPRICED_BINDING_MARGIN : 0, "a margin is asked for exactly when the dev buy's account rent could not be measured");
  assert.match(q.transactions[0].does.join(" "), /Creates the coin's vault .* Deposits 0\.3 SOL in the vault for the dev buy in the next transaction\./);
  assert.match(q.transactions[1].does.join(" "), /Creates .* on pump\.fun.* Buys the coin with the 0\.3 SOL deposit in the same transaction, locks what it bought, and binds the vault to the coin\./);
  assert.equal(q.lines.reduce((a, l) => a + l.lamports, 0), q.totalLamports, "the lines add up to the total");
  const before = await balance(k);
  const stages: string[] = [];
  const wallet = walletOf(k);
  const out = await executeLaunch(input, wallet, priced.session, (s) => stages.push(s), { upload });
  assert.ok(out.ok, show(out));
  assert.deepEqual(stages, TWO_STAGES);
  assert.equal(wallet.asked, 3, "the wallet was asked three times: the message, then each transaction");
  assert.ok(out.vaultSignature && out.vaultSignature !== out.signature, "both signatures are reported");
  for (const sig of [out.vaultSignature, out.signature]) { const st = (await conn.getSignatureStatuses([sig])).value[0]; assert.ok(st && !st.err, "the signature is real and succeeded"); }
  const vault = await getVaultState(conn, new PublicKey(out.mint), { programId });
  assert.ok(vault && vault.active && vault.devBuyDone && vault.devBuyPendingAmount === BigInt(0) && vault.devLockedTokens > BigInt(0), "the coin exists and its vault is bound, with the dev buy locked");
  assert.equal(await vaultRecovery(out.mint, k.publicKey.toBase58()), null, "nothing is left waiting in the vault");
  const spent = before - (await balance(k));
  console.log(`      two-transaction launch with the test's small table: ${q.secondUnpriced ? "priced at least" : "priced"} ${q.totalLamports}, spent ${spent}${q.secondUnpriced ? ` (the dev buy's account rent, not in the total, was ${spent - q.totalLamports}; the margin asked for is ${q.marginLamports})` : ""}`);
  // pump.fun's create is always priced by itself. The dev buy's accounts are measured when a one-letter stand-in fits
  // one transaction; with this small table it may not, and then the total is a lower bound with a margin that covers it.
  if (q.secondUnpriced) assert.ok(spent > q.totalLamports && spent <= q.totalLamports + q.marginLamports, "the lower bound holds, and the margin the page asks for covers what was left out");
  else assert.equal(spent, q.totalLamports, "priced total equals what was spent");
});

test("no lookup table: without a dev buy the launch is two transactions and the second binds the vault with activate; with a dev buy it does not fit and is refused in plain words before any wallet opens", async () => {
  const k = await funded(5);
  const input = await base(k, LONG);
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(priced.ok, show(priced));
  const q = priced.session.quote;
  console.log(`      no lookup table, no dev buy: ${q.transactions.map((t) => `${t.label} ${t.bytes} bytes`).join(", ")}`);
  const tooBig = await prepareLaunch(await base(k, { devBuy: { sol: 0.3, cliffDays: 1, vestDays: 2 } }), k.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(!tooBig.ok && tooBig.kind === "invalid" && /too large to send, even as two transactions\. Nothing was signed\./.test(tooBig.reason), show(tooBig));
  assert.deepEqual([q.binding, q.transactions.map((t) => t.label)], ["activate", ["init-vault", "create"]]);
  // both transactions are priced before any wallet opens: the second one's rent comes from simulating pump.fun's create by itself
  assert.deepEqual([q.exact, q.secondUnpriced, q.marginLamports, q.enough], [true, false, 0, true]);
  assert.equal(q.lines.reduce((a, l) => a + l.lamports, 0), q.totalLamports, "the lines add up to the total");
  const before = await balance(k);
  const out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload, noLookupTable: true });
  assert.ok(out.ok, show(out));
  const spent = before - (await balance(k));
  console.log(`      two transactions, no dev buy: priced ${q.totalLamports} lamports, spent ${spent}`);
  assert.equal(spent, q.totalLamports, "priced total equals what both transactions took");
  const vault = await getVaultState(conn, new PublicKey(out.mint), { programId });
  assert.ok(vault && vault.active && !vault.devBuyDone, "bound by activate");
});

// Regression (review of the version 2 move): only the first of two transactions was simulated at pricing. A wallet
// that could pay for the vault and not for the coin's accounts was told it could launch, signed three times, got its
// vault, and then had the coin's transaction refused for lamports.
test("two transactions: a wallet that can pay for the vault but not for the coin's accounts is refused at pricing; one that holds exactly the total launches and ends at zero", async () => {
  const rich = await funded(5);
  const probe = await prepareLaunch(await base(rich, LONG), rich.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(probe.ok, show(probe));
  const total = probe.session.quote.totalLamports;
  const secondRent = probe.session.quote.lines.find((l) => l.label === "Other account rent")?.lamports ?? 0;
  assert.ok(secondRent > 0, "the second transaction's rent is a line of the price");
  // enough for everything the first transaction takes and both network fees, with 3,000,000 lamports over: the case that used to pass
  const poor = await funded((total - secondRent + 3_000_000) / LAMPORTS_PER_SOL);
  const short = await prepareLaunch(await base(poor, LONG), poor.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(short.ok, show(short));
  assert.equal(short.session.quote.enough, false, "the page does not offer to sign a launch that would stop half way");
  const refused = await executeLaunch(await base(poor, LONG), walletOf(poor), short.session, () => {}, { upload, noLookupTable: true });
  assert.ok(!refused.ok && refused.kind === "invalid", show(refused));
  assert.equal(await getVaultState(conn, short.session.mint.publicKey, { programId }), null, "no vault was made");
  // exactly the priced total: launches, and nothing is left
  const exact = await funded(total / LAMPORTS_PER_SOL);
  const input = await base(exact, LONG);
  const priced = await prepareLaunch(input, exact.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(priced.ok && priced.session.quote.enough && priced.session.quote.totalLamports === total, show(priced));
  const out = await executeLaunch(input, walletOf(exact), priced.session, () => {}, { upload, noLookupTable: true });
  assert.ok(out.ok, show(out));
  assert.equal(await balance(exact), 0, "the priced total was the whole cost, to the lamport");
});

// Regression (same review): a name the form took and pump.fun refuses (over 32 bytes) was only caught when the launch
// was one transaction. In two, the vault was made first and pump.fun refused the coin afterwards.
test("two transactions, and a name pump.fun refuses: caught at pricing by simulating pump.fun's create by itself, before any wallet opens or any vault is made", async () => {
  const k = await funded(5);
  const input = await base(k, { name: "é".repeat(17), symbol: "E2E" }); // 17 characters, 34 bytes
  const before = await balance(k);
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(!priced.ok, "a launch pump.fun would refuse is not priced as fine");
  console.log(`      refused at pricing: ${priced.reason}`);
  assert.equal(priced.kind, "simulation");
  assert.match(priced.reason, /creates the coin on pump\.fun did not pass its simulation, so no wallet was opened and no vault was made/);
  assert.match(priced.reason, /NameTooLong/);
  assert.equal(await balance(k), before, "nothing was sent");
  // and the same name at its byte limit (16 accented letters, 32 bytes) is priced and launches
  const fits = await base(k, { name: "é".repeat(16), symbol: "E2E" });
  const ok = await prepareLaunch(fits, k.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(ok.ok && ok.session.quote.enough, show(ok));
  const out = await executeLaunch(fits, walletOf(k), ok.session, () => {}, { upload, noLookupTable: true });
  assert.ok(out.ok, show(out));
  assert.equal((await getCoinMetadata(conn, new PublicKey(out.mint)))?.name, "é".repeat(16));
});

// A table that holds all but the last few of the platform table's addresses: the fewest left out that make a dev buy
// launch with a LONG name two transactions while the same launch with a one-letter name still fits one. That is the
// shape a long site address gives on a real cluster, and the one where the dev buy's account rent can be measured.
let mid: Promise<AddressLookupTableAccount[] | null> | null = null;
function midTable(): Promise<AddressLookupTableAccount[] | null> {
  mid ??= (async () => {
    const { tables } = await chain();
    const full = tables[0].state.addresses;
    const payer = await funded(5);
    const shape = async (n: number, name: string, symbol: string) => {
      const fake = new AddressLookupTableAccount({ key: Keypair.generate().publicKey, state: { ...tables[0].state, addresses: full.slice(0, n) } });
      const plan = await buildLaunchTransaction({
        connection: conn, programId, launcher: payer.publicKey, mint: Keypair.generate().publicKey, name, symbol, uri: `${SITE}/m/${"0".repeat(32)}.json`, mayhemMode: false,
        rules: { bonding: SPLIT, locked: true }, creatorPayoutWallet: payer.publicKey, lookupTables: [fake], devBuy: { solAmount: 0.3, slippageBps: 500, cliffSeconds: 0, vestSeconds: 86_400 },
      }).catch(() => null);
      return plan?.transactions.length ?? 0;
    };
    let keep = 0;
    for (let n = full.length; n > 0 && !keep; n--) if ((await shape(n, LONG.name, LONG.symbol)) === 2 && (await shape(n, "a", "a")) === 1) keep = n;
    if (!keep) return null;
    if (keep === full.length) return tables;
    const made = lookupTableInstructions({ authority: payer.publicKey, payer: payer.publicKey, recentSlot: await conn.getSlot("finalized"), addresses: full.slice(0, keep) });
    for (const ix of [made.create, ...made.extend]) await sendAndConfirmTransaction(conn, new Transaction().add(ix), [payer], { commitment: "confirmed" });
    const from = await conn.getSlot("confirmed");
    while ((await conn.getSlot("finalized")) <= from) await new Promise((r) => setTimeout(r, 400));
    const table = (await conn.getAddressLookupTable(made.table)).value;
    assert.ok(table && table.state.addresses.length === keep, "the test's second lookup table was filled");
    console.log(`      the test's second lookup table holds ${keep} of the platform table's ${full.length} addresses`);
    return [table];
  })();
  return mid;
}

test("two transactions with a dev buy, priced in full: pump.fun's create by itself plus the dev buy's accounts measured on a one-letter stand-in, equal to what leaves the wallet", async (t) => {
  const tables = await midTable();
  if (!tables) return t.skip("no part of the platform's lookup table gives a two-transaction launch whose one-letter stand-in fits one");
  const k = await funded(5);
  const input = await base(k, { ...LONG, devBuy: { sol: 0.3, cliffDays: 1, vestDays: 2 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { lookupTables: tables });
  assert.ok(priced.ok, show(priced));
  const q = priced.session.quote;
  assert.deepEqual([q.atomic, q.binding, q.exact, q.secondUnpriced, q.marginLamports, q.transactions.map((x) => x.label)], [false, "dev-buy", true, false, 0, ["init-vault", "create"]]);
  assert.equal(q.lines.reduce((a, l) => a + l.lamports, 0), q.totalLamports, "the lines add up to the total");
  const before = await balance(k);
  const out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(out.ok, show(out));
  const spent = before - (await balance(k));
  console.log(`      two transactions with a dev buy: priced ${q.totalLamports} lamports, spent ${spent}`);
  assert.equal(spent, q.totalLamports, "priced total equals what both transactions took");
});

// Regression (same review): finishing a half-done launch rebuilt the whole plan with the vault's own fee as a
// ceiling, so a platform fee raised in between made "send the coin's transaction again" fail every time, though the
// coin's transaction carries no fee and the vault's fee was fixed when the vault was made.
test("a half-done launch can still be finished after the platform fee was raised: the vault keeps the fee it was made with", async (t) => {
  const keyFile = "../../.keys/bop-admin.json";
  if (!fs.existsSync(keyFile)) return t.skip("the local platform's admin test key is not at ../../.keys/bop-admin.json");
  const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyFile, "utf8"))));
  const platform = await getPlatformState(conn, { programId });
  assert.ok(platform && platform.admin.equals(admin.publicKey), "that key is this local platform's admin");
  const was = platform.platformFeeBps;
  const setFee = async (bps: number) => sendAndConfirmTransaction(conn, new Transaction().add(await updatePlatformInstruction({ connection: conn, programId }, { admin: admin.publicKey, platformFeeBps: bps })), [admin], { commitment: "confirmed" });
  const k = await funded(5);
  const input = await base(k, LONG);
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(priced.ok, show(priced));
  const out = await refusingSend(2, () => executeLaunch(input, walletOf(k), priced.session, () => {}, { upload, noLookupTable: true }));
  assert.ok(!out.ok && out.partial, show(out));
  await setFee(was + 50);
  try {
    assert.equal((await getPlatformState(conn, { programId }))?.platformFeeBps, was + 50, "the platform fee is higher now");
    const finished = await finishLaunch(priced.session, walletOf(k));
    assert.ok(finished.ok, show(finished));
    const vault = await getVaultState(conn, priced.session.mint.publicKey, { programId });
    assert.ok(vault && vault.active && vault.platformFeeBps === was, "the coin exists, its vault is bound, and it pays the fee it was priced with");
  } finally {
    await setFee(was);
  }
  assert.equal((await getPlatformState(conn, { programId }))?.platformFeeBps, was, "the local platform's fee is back where it was");
});

test("two transactions, and the wallet says no to the second: nothing was sent, so no vault and no coin exist and no SOL moved", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.3, cliffDays: 1, vestDays: 2 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { lookupTables: await smallTable() });
  assert.ok(priced.ok, show(priced));
  const before = await balance(k);
  // request 0 is the message, 1 the vault's transaction, 2 the coin's
  const out = await executeLaunch(input, walletOf(k, [2]), priced.session, () => {}, { upload });
  assert.ok(!out.ok && out.kind === "rejected" && !out.partial && !out.sent, show(out));
  assert.equal(await balance(k), before, "no SOL moved");
  assert.equal(await getVaultState(conn, priced.session.mint.publicKey, { programId }), null, "no vault was created");
  assert.equal(await conn.getAccountInfo(priced.session.mint.publicKey), null, "no coin was created");
  // and the same priced launch still goes through
  const ok = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(ok.ok, show(ok));
});

test("two transactions, the first lands and the network refuses the second: no coin, an unbound vault holding the deposit, and the launch is finished from the same page", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.3, cliffDays: 1, vestDays: 2 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { lookupTables: await smallTable() });
  assert.ok(priced.ok, show(priced));
  const out = await refusingSend(2, () => executeLaunch(input, walletOf(k), priced.session, () => {}, { upload }));
  assert.ok(!out.ok && out.partial && !out.sent, show(out));
  assert.match(out.reason, /The coin's transaction was refused by the network before it was sent, so this transaction took nothing from your wallet\. The vault from the first one is still there/);
  const mint = new PublicKey(out.partial.mint);
  assert.equal(out.partial.mint, priced.session.quote.mint);
  assert.ok((await conn.getSignatureStatuses([out.partial.signature])).value[0], "the vault's signature is real");
  assert.equal(await conn.getAccountInfo(mint), null, "no coin was created");
  let vault = await getVaultState(conn, mint, { programId });
  assert.ok(vault && !vault.active && !vault.devBuyDone && vault.devBuyPendingAmount === BigInt(300_000_000), "the vault exists, bound to nothing, with the deposit in it");
  // what the vault's page asks, so the way out survives a reload: the launcher sees it, nobody else does
  assert.deepEqual(await vaultRecovery(out.partial.mint, k.publicKey.toBase58()), { kind: "unbound", amount: 300_000_000, decimals: 9, unit: "SOL", canRefund: true });
  assert.equal(await vaultRecovery(out.partial.mint, Keypair.generate().publicKey.toBase58()), null, "a stranger's wallet is offered nothing");
  // a transaction the network never saw and never will: asked again, the launch is "half done", not "nothing happened"
  const height = await conn.getBlockHeight("finalized");
  const asked = await checkLaunch(priced.session, { signature: base58Encode(new Uint8Array(64).fill(9)), lastValidBlockHeight: height - 1 });
  assert.ok(!asked.ok && asked.partial && asked.partial.signature === out.partial.signature, show(asked));
  // a stranger cannot finish it, a retry in the bound-vault sense does not apply, and the launcher can
  const wrong = await finishLaunch(priced.session, walletOf(await funded(1)));
  assert.ok(!wrong.ok && wrong.kind === "wallet", show(wrong));
  const notBound = await retryDevBuy(out.partial.mint, walletOf(k));
  assert.ok(!notBound.ok && /not bound to a coin/.test(notBound.reason), show(notBound));
  const finished = await finishLaunch(priced.session, walletOf(k));
  assert.ok(finished.ok, show(finished));
  vault = await getVaultState(conn, mint, { programId });
  assert.ok(vault && vault.active && vault.devBuyDone && vault.devBuyPendingAmount === BigInt(0) && vault.devLockedTokens > BigInt(0), "the coin exists and the vault is bound");
  const meta = await getCoinMetadata(conn, mint);
  assert.ok(meta && meta.name === input.name, "the coin carries the name that was priced");
  assert.equal(await vaultRecovery(out.partial.mint, k.publicKey.toBase58()), null, "nothing is waiting any more");
  const again = await finishLaunch(priced.session, walletOf(k));
  assert.ok(!again.ok && /already exists/.test(again.reason), show(again));
});

test("two transactions, the second refused, and the vault is closed: everything the launch put in comes back", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.25, cliffDays: 0, vestDays: 1 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { lookupTables: await smallTable() });
  assert.ok(priced.ok);
  const start = await balance(k);
  const out = await refusingSend(2, () => executeLaunch(input, walletOf(k), priced.session, () => {}, { upload }));
  assert.ok(!out.ok && out.partial, show(out));
  const before = await balance(k);
  assert.ok(start - before > 250_000_000, "the deposit and the vault's rent left the wallet");
  const stranger = await closeUnboundVault(out.partial.mint, walletOf(await funded(1)));
  assert.ok(!stranger.ok, "only the launcher can close the vault");
  const closed = await closeUnboundVault(out.partial.mint, walletOf(k));
  assert.ok(closed.ok, show(closed));
  const end = await balance(k);
  console.log(`      closed: ${end - before} lamports came back; the whole detour cost ${start - end} (network fees)`);
  assert.equal(start - end, 15_000, "all that is gone is three signature fees: two on the vault's transaction, one on the closing one");
  assert.equal(await getVaultState(conn, new PublicKey(out.partial.mint), { programId }), null, "the vault is gone");
  assert.equal(await conn.getAccountInfo(new PublicKey(out.partial.mint)), null, "and no coin was ever created");
  assert.equal(await vaultRecovery(out.partial.mint, k.publicKey.toBase58()), null);
});

// A state this site's own launch cannot leave (the dev buy is part of the binding), but one a launch made another
// way can, and the coin page still offers its way out: a BOUND vault with the dev buy deposit waiting.
test("a bound vault with a dev buy still waiting (made with the SDK directly): the launcher is offered the buy and the refund, and both work on version 2", async () => {
  for (const what of ["retry", "refund"] as const) {
    const k = await funded(5);
    const mint = Keypair.generate();
    const tables = await smallTable();
    const plan = await buildLaunchTransaction({
      connection: conn, programId, launcher: k.publicKey, mint: mint.publicKey, lookupTables: tables, name: "bound first", symbol: "BF", uri: `${SITE}/m/${"0".repeat(32)}.json`, mayhemMode: false,
      rules: { bonding: SPLIT, locked: false }, creatorPayoutWallet: k.publicKey,
      devBuy: { solAmount: 0.2, slippageBps: 500, cliffSeconds: 0, vestSeconds: 86_400 },
    });
    assert.deepEqual(plan.transactions.map((t) => t.label), ["init-vault", "create"], "with the test's small table this is two transactions");
    // the coin's transaction, with the dev buy swapped for a plain activate: the vault binds and the deposit stays
    const message = TransactionMessage.decompile(plan.transactions[1].transaction.message, { addressLookupTableAccounts: tables });
    message.instructions[message.instructions.length - 1] = await activateInstruction({ connection: conn, programId }, { mint: mint.publicKey, quote: SOL_QUOTE, minSeed: plan.seed, maxSeed: plan.seed });
    const second = new VersionedTransaction(message.compileToV0Message(tables));
    for (const tx of [plan.transactions[0].transaction, second]) {
      tx.sign([k, mint]);
      const sig = await conn.sendRawTransaction(tx.serialize());
      const st = await conn.confirmTransaction({ signature: sig, blockhash: plan.recentBlockhash, lastValidBlockHeight: plan.lastValidBlockHeight! }, "confirmed");
      assert.equal(st.value.err, null, show(st.value.err));
    }
    const address = mint.publicKey.toBase58();
    let vault = await getVaultState(conn, mint.publicKey, { programId });
    assert.ok(vault && vault.active && !vault.devBuyDone && vault.devBuyPendingAmount === BigInt(200_000_000));
    assert.deepEqual(await vaultRecovery(address, k.publicKey.toBase58()), { kind: "dev-buy", amount: 200_000_000, decimals: 9, unit: "SOL", canRefund: true });
    assert.equal(await vaultRecovery(address, Keypair.generate().publicKey.toBase58()), null, "a stranger's wallet is offered nothing");
    const before = await balance(k);
    const done = await (what === "retry" ? retryDevBuy(address, walletOf(k)) : cancelDevBuy(address, walletOf(k)));
    assert.ok(done.ok, show(done));
    vault = await getVaultState(conn, mint.publicKey, { programId });
    assert.ok(vault && vault.devBuyPendingAmount === BigInt(0));
    if (what === "retry") {
      assert.ok(vault.devBuyDone && vault.devLockedTokens > BigInt(0), "bought and locked");
      const twice = await retryDevBuy(address, walletOf(k));
      assert.ok(!twice.ok && /no dev buy waiting/.test(twice.reason));
    } else {
      assert.equal((await balance(k)) - before, 200_000_000 - 5000, "the whole deposit came back, less one signature fee");
      assert.equal(vault.devLockedTokens, BigInt(0), "nothing was bought");
    }
    assert.equal(await vaultRecovery(address, k.publicKey.toBase58()), null, "nothing is waiting any more");
  }
});

test("a blockhash that has expired: the launch is reported as not landed, and no coin exists", async () => {
  const k = await funded(5);
  const input = await base(k);
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok);
  // a wallet that sits on the request until the blockhash is too old (150 blocks, about a minute on this validator)
  const slow = walletOf(k);
  const sign = slow.signTransaction.bind(slow);
  slow.signTransaction = async (bytes) => {
    const from = await conn.getBlockHeight("confirmed");
    while ((await conn.getBlockHeight("confirmed")) < from + 155) await new Promise((r) => setTimeout(r, 2000));
    return sign(bytes);
  };
  const out = await executeLaunch(input, slow, priced.session, () => {}, { upload });
  console.log(`      expired: ${!out.ok ? `${out.kind}: ${out.reason}` : "landed"}`);
  assert.ok(!out.ok && out.kind === "expired", show(out));
  assert.match(out.reason, /blockhash/);
  assert.equal(await conn.getAccountInfo(priced.session.mint.publicKey), null, "no coin was created");
});

// Regression: any RPC error after the first transaction confirmed fell through to the outer catch and was shown as
// "The launch did not go through. No coin was created", with money on the chain.
test("two transactions, and the connection drops as the second is sent: it is 'not known', never 'half done' or 'nothing happened', and asking again gives the whole launch", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.3, cliffDays: 1, vestDays: 2 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { lookupTables: await smallTable() });
  assert.ok(priced.ok, show(priced));
  const { connection } = await chain();
  const realSend = connection.sendRawTransaction.bind(connection);
  const realStatus = connection.getSignatureStatuses.bind(connection);
  let sends = 0;
  // the node takes the second transaction, then the connection drops: the send throws and the next status lookup fails too
  connection.sendRawTransaction = (async (...args: Parameters<typeof realSend>) => {
    const sig = await realSend(...args);
    if (++sends < 2) return sig;
    connection.getSignatureStatuses = (async () => { throw new TypeError("Failed to fetch"); }) as typeof realStatus;
    throw new TypeError("Failed to fetch");
  }) as typeof realSend;
  let out;
  try {
    out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  } finally {
    connection.sendRawTransaction = realSend;
    connection.getSignatureStatuses = realStatus;
  }
  assert.ok(!out.ok && out.kind === "unconfirmed" && out.sent && !out.partial, `expected "not known", got ${show(out)}`);
  assert.match(out.reason, /The coin's transaction .* may or may not have landed/);
  const vaultSignature = priced.session.progress?.vaultSignature;
  assert.ok(vaultSignature, "the session remembers the vault's transaction");
  let checked = await checkLaunch(priced.session, out.sent);
  for (let i = 0; i < 20 && !checked.ok && checked.sent; i++) { await new Promise((r) => setTimeout(r, 500)); checked = await checkLaunch(priced.session, out.sent); }
  assert.ok(checked.ok && checked.mint === priced.session.quote.mint && checked.signature === out.sent.signature && checked.vaultSignature === vaultSignature, show(checked));
  const vault = await getVaultState(conn, new PublicKey(checked.mint), { programId });
  assert.ok(vault && vault.active && vault.devBuyDone, "the coin exists, exactly once, and its vault is bound");
});

// Regression (the fact behind the missing sentence): the vault releases the locked dev buy to the payout wallet.
test("a payout wallet that is not the launcher: the vault's creator wallet is the payout wallet, and the list of what will be signed says the dev buy unlocks there", async () => {
  const k = await funded(5);
  const payout = Keypair.generate().publicKey.toBase58();
  const input = await base(k, { locked: false, payoutWallet: payout, devBuy: { sol: 0.2, cliffDays: 0, vestDays: 1 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok, show(priced));
  const said = priced.session.quote.transactions.flatMap((t) => t.does).join(" ");
  assert.ok(said.includes(`go to the creator payout wallet ${payout}, not to the wallet that pays for them`), said);
  // the same sentence wherever the dev buy is, in either shape of the launch
  for (const label of ["launch", "create"] as const) assert.ok(steps(label, input, k.publicKey.toBase58()).join(" ").includes(`creator payout wallet ${payout}, not to the wallet`), label);
  assert.ok(!steps("init-vault", input, k.publicKey.toBase58()).join(" ").includes("When the lock opens"), "the vault's transaction buys nothing");
  const out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(out.ok, show(out));
  const vault = await getVaultState(conn, new PublicKey(out.mint), { programId });
  assert.ok(vault && vault.creatorWallet.toBase58() === payout && vault.authority.equals(k.publicKey) && vault.devLockedTokens > BigInt(0), "the launcher paid; the locked tokens belong to the payout wallet's side of the vault");
  assert.deepEqual(vault.team.map((t) => [t.wallet.toBase58(), t.bps]), [[payout, 10_000]], "and the creator share of fees goes to the same wallet");
});

test("the launch that is signed is the launch that was priced: a different shape or fee is refused before any wallet opens", async () => {
  const k = await funded(5);
  const input = await base(k, LONG);
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok && priced.session.quote.atomic, "priced as one transaction, with the lookup table");
  // the lookup table "goes missing" between pricing and signing
  const wallet = walletOf(k);
  const out = await executeLaunch(input, wallet, priced.session, () => {}, { upload, noLookupTable: true });
  assert.ok(!out.ok && out.kind === "invalid" && /changed since it was priced: it was priced as one transaction and would now be 2/.test(out.reason), show(out));
  assert.equal(wallet.asked, 0, "the wallet was never opened, not even for the upload message");
  assert.equal(await conn.getAccountInfo(priced.session.mint.publicKey), null, "no coin was created");
  // the unchanged launch still goes through, for exactly the priced total
  const before = await balance(k);
  const ok = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(ok.ok, show(ok));
  assert.equal(before - (await balance(k)), priced.session.quote.totalLamports);

  // and with a dev buy: the platform fee and the dev buy's floor are part of what was promised
  const dev = await prepareLaunch(await base(k, { devBuy: { sol: 0.2, cliffDays: 0, vestDays: 1 } }), k.publicKey.toBase58());
  assert.ok(dev.ok && dev.session.quote.devBuy, show(dev));
  const q = dev.session.quote;
  const plan = { atomic: q.atomic, transactions: q.transactions, platformFeeBps: q.platformFeeBps!, devBuy: { minTokensOut: BigInt(q.devBuy!.minTokensBase) } };
  assert.equal(planMismatch(q, plan), null);
  assert.match(planMismatch(q, { ...plan, transactions: [{ label: "create" as const }] }) ?? "", /not the ones that were listed/);
  assert.match(planMismatch(q, { ...plan, platformFeeBps: q.platformFeeBps! + 50 }) ?? "", /platform fee was/);
  assert.match(planMismatch(q, { ...plan, devBuy: { minTokensOut: BigInt(1) } }) ?? "", /dev buy's quote moved/);
});

test("the lookup table is checked before it is used: an address no launch uses, a duplicate or a closing table is refused", async () => {
  const { tables } = await chain();
  assert.equal(tables.length, 1, "the dev stack's table passed the check");
  const allowed = new Set(tables[0].state.addresses.map((a) => a.toBase58()));
  assert.equal(lookupTableProblem(tables[0].state, allowed), null);
  const stranger = Keypair.generate().publicKey;
  assert.match(lookupTableProblem({ ...tables[0].state, addresses: [stranger, ...tables[0].state.addresses.slice(1)] }, allowed) ?? "", /which no launch uses/);
  assert.match(lookupTableProblem({ ...tables[0].state, addresses: [tables[0].state.addresses[0], tables[0].state.addresses[0]] }, allowed) ?? "", /twice/);
  // when the USDC half of the allowed list could not be read, an unknown entry is "not checked", never "no launch uses it"
  assert.match(lookupTableProblem({ ...tables[0].state, addresses: [stranger, ...tables[0].state.addresses.slice(1)] }, allowed, true) ?? "", /no SOL launch uses, and the list of addresses a USDC launch uses could not be read just now/);
  assert.equal(lookupTableProblem(tables[0].state, allowed, true), null, "a table whose every entry is known still passes");
  assert.match(lookupTableProblem({ ...tables[0].state, deactivationSlot: BigInt(5) }, allowed) ?? "", /being closed/);
});

test("a send that got no answer is never reported as 'nothing happened': it is unknown until the network says, and then it is the truth", async () => {
  const k = await funded(5);
  const input = await base(k);
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok);
  const { connection } = await chain();
  const realSend = connection.sendRawTransaction.bind(connection);
  const realStatus = connection.getSignatureStatuses.bind(connection);
  // the node takes the transaction, then the connection drops: the send throws and the next status lookup fails too
  connection.sendRawTransaction = (async (...args: Parameters<typeof realSend>) => { await realSend(...args); connection.getSignatureStatuses = (async () => { throw new TypeError("Failed to fetch"); }) as typeof realStatus; throw new TypeError("Failed to fetch"); }) as typeof realSend;
  let out;
  try {
    out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  } finally {
    connection.sendRawTransaction = realSend;
    connection.getSignatureStatuses = realStatus;
  }
  assert.ok(!out.ok && out.kind === "unconfirmed" && out.sent, `expected "not known", got ${show(out)}`);
  assert.match(out.reason, /may or may not have landed/);
  // the page keeps the session and asks again; this one did land
  let checked = await checkLaunch(priced.session, out.sent);
  for (let i = 0; i < 20 && !checked.ok && checked.sent; i++) { await new Promise((r) => setTimeout(r, 500)); checked = await checkLaunch(priced.session, out.sent); }
  assert.ok(checked.ok && checked.mint === priced.session.quote.mint, show(checked));
  assert.ok(await conn.getAccountInfo(priced.session.mint.publicKey), "the coin exists, exactly once");

  // a signature the network never saw: unknown while it could still land, gone only once the chain is past its last block
  const never = base58Encode(new Uint8Array(64).fill(7));
  const height = await conn.getBlockHeight("finalized");
  assert.equal((await checkSent({ signature: never, lastValidBlockHeight: height + 500 })).state, "unknown");
  assert.equal((await checkSent({ signature: never, lastValidBlockHeight: height - 1 })).state, "gone");
  assert.equal((await checkSent({ signature: never, lastValidBlockHeight: null })).state, "unknown");
});
