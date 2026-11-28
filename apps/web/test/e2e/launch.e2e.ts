// End to end, against the LOCAL dev stack (scripts/dev-stack.sh start) and the site on port 3331:
// the same lib/chain/launch.ts the browser runs, with a keypair standing in for the wallet.
//   set -a && . ../../.dev-stack/web.env && set +a && npm run test:e2e
// (bundled to ES modules first, because @bop/sdk is ESM only and this package is not)
// Refuses anything that is not localnet on this machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { getCoinMetadata, getVaultState } from "@bop/sdk";
import sharp from "sharp";
import { base58Encode } from "../../lib/base58";
import { CONFIG } from "../../lib/config";
import { cancelDevBuy, chain, checkLaunch, checkSent, executeLaunch, lookupTableProblem, pendingDevBuy, planMismatch, prepareLaunch, retryDevBuy, type Deps } from "../../lib/chain/launch";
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

test("one transaction, no dev buy: the priced total is exactly what leaves the wallet, and the coin carries the platform's metadata", async () => {
  const k = await funded(5);
  const input = await base(k);
  const before = await balance(k);
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok, show(priced));
  const q = priced.session.quote;
  assert.deepEqual([q.exact, q.enough, q.atomic, q.transactions.length, q.balanceLamports], [true, true, true, 1, before]);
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
  assert.ok(vault && vault.locked && vault.authority.equals(k.publicKey) && vault.buybackBps === 6000);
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
  assert.deepEqual([q.exact, q.atomic, q.transactions.length, q.devBuy?.lamports], [true, true, 1, 400_000_000]);
  const out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(out.ok, show(out));
  assert.equal(before - (await balance(k)), q.totalLamports, "priced total equals what was spent");
  const vault = await getVaultState(conn, new PublicKey(out.mint), { programId });
  assert.ok(vault && vault.devBuyDone && !vault.locked);
  // the three buyback limits the review prints are the ones in the vault
  assert.deepEqual([vault.buybackMaxSpendLamports, Number(vault.buybackMinIntervalSecs), vault.buybackMaxSlippageBps], [BigInt(250_000_000), 60, 300]);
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
  const { buildLaunchTransaction } = await import("@bop/sdk");
  const { failureFromChain } = await import("../../lib/chain/errors");
  const plan = await buildLaunchTransaction({
    connection: conn, programId, launcher: k.publicKey, mint: first.session.mint.publicKey, name: "x", symbol: "X", uri: `${SITE}/m/${"0".repeat(32)}.json`, mayhemMode: false,
    rules: { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500, locked: true }, creatorPayoutWallet: k.publicKey,
  });
  const sim = await conn.simulateTransaction(plan.transactions[0].transaction, { sigVerify: false, replaceRecentBlockhash: true });
  assert.ok(sim.value.err, "the second launch of one mint fails");
  const f = failureFromChain(sim.value.err, sim.value.logs, { vaultProgramId: programId.toBase58(), programNames: { "11111111111111111111111111111111": "the system program" }, stage: "The launch did not pass its simulation" });
  console.log(`      decoded: ${f.reason}`);
  assert.equal(f.kind, "simulation");
  assert.match(f.reason, /the system program refused it in instruction \d\. AccountAlreadyInUse \(0, 0x0\): an account this creates already exists\./);
});

test("two transactions (no lookup table): the second one is refused in the wallet, the coin exists, and the dev buy is retried", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.3, cliffDays: 1, vestDays: 2 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(priced.ok, show(priced));
  assert.deepEqual([priced.session.quote.atomic, priced.session.quote.devBuyRentUnpriced, priced.session.quote.transactions.map((t) => t.label)], [false, true, ["launch", "dev-buy"]]);
  const before = await balance(k);
  // request 0 is the message, 1 the launch, 2 the dev buy
  const out = await executeLaunch(input, walletOf(k, [2]), priced.session, () => {}, { upload, noLookupTable: true });
  assert.ok(!out.ok && out.kind === "rejected" && out.partial, show(out));
  const mint = new PublicKey(out.partial.mint);
  let vault = await getVaultState(conn, mint, { programId });
  assert.ok(vault && !vault.devBuyDone && vault.devBuyPendingLamports === BigInt(300_000_000), "the coin and vault exist, with the deposit waiting");
  // what the coin page asks, so the retry and refund buttons survive a reload: the launcher sees the deposit, nobody else does
  assert.deepEqual(await pendingDevBuy(out.partial.mint, k.publicKey.toBase58()), { lamports: 300_000_000 });
  assert.equal(await pendingDevBuy(out.partial.mint, Keypair.generate().publicKey.toBase58()), null, "a stranger's wallet is offered nothing");
  assert.ok((await conn.getSignatureStatuses([out.partial.signature])).value[0], "the launch signature is real");

  const retried = await retryDevBuy(out.partial.mint, walletOf(k));
  assert.ok(retried.ok, show(retried));
  vault = await getVaultState(conn, mint, { programId });
  assert.ok(vault && vault.devBuyDone && vault.devBuyPendingLamports === BigInt(0) && vault.devLockedTokens > BigInt(0));
  const spent = before - (await balance(k));
  console.log(`      two-transaction launch: priced ${priced.session.quote.totalLamports}, spent ${spent}`);
  // the dev buy's own account rent cannot be simulated before the coin exists, so a split launch is priced as "at least"
  assert.ok(spent >= priced.session.quote.totalLamports && spent - priced.session.quote.totalLamports < 10_000_000, "the lower bound holds and is within 0.01 SOL");
  const second = await retryDevBuy(out.partial.mint, walletOf(k));
  assert.ok(!second.ok && /no dev buy waiting/.test(second.reason));
  assert.equal(await pendingDevBuy(out.partial.mint, k.publicKey.toBase58()), null, "nothing is waiting any more");
});

test("two transactions, second refused, and the deposit is taken back", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.25, cliffDays: 0, vestDays: 1 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(priced.ok);
  const out = await executeLaunch(input, walletOf(k, [2]), priced.session, () => {}, { upload, noLookupTable: true });
  assert.ok(!out.ok && out.partial);
  const before = await balance(k);
  const refunded = await cancelDevBuy(out.partial.mint, walletOf(k));
  assert.ok(refunded.ok, show(refunded));
  const got = (await balance(k)) - before;
  assert.equal(got, 250_000_000 - 5000, "the whole deposit came back, less one signature fee");
  const vault = await getVaultState(conn, new PublicKey(out.partial.mint), { programId });
  assert.ok(vault && vault.devBuyPendingLamports === BigInt(0) && vault.devLockedTokens === BigInt(0), "nothing is waiting and nothing was bought");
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

// Regression: any RPC error after the launch transaction confirmed fell through to the outer catch and was shown as
// "The launch did not go through. No coin was created", with the coin on the chain and the deposit in its vault.
test("two transactions, and the network fails between them: the result still names the coin, its signature and the stranded deposit", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.3, cliffDays: 1, vestDays: 2 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58(), { noLookupTable: true });
  assert.ok(priced.ok, show(priced));
  const { connection } = await chain();
  const real = connection.getLatestBlockhash.bind(connection);
  let down = false;
  connection.getLatestBlockhash = (async (...args: Parameters<typeof real>) => { if (down) throw new TypeError("Failed to fetch"); return real(...args); }) as typeof real;
  let out;
  try {
    // the network "drops" once the launch transaction is confirming; the dev buy's blockhash is the next thing asked for
    out = await executeLaunch(input, walletOf(k), priced.session, (stage) => { if (stage === "confirm") down = true; }, { upload, noLookupTable: true });
  } finally {
    connection.getLatestBlockhash = real;
  }
  assert.ok(!out.ok, "the dev buy cannot have happened");
  assert.ok(out.partial, `a failure after the first transaction must carry the coin: ${show(out)}`);
  assert.equal(out.partial.mint, priced.session.quote.mint);
  assert.equal(out.sent, undefined, "the dev buy was never sent, so there is nothing unknown about it");
  const status = (await conn.getSignatureStatuses([out.partial.signature])).value[0];
  assert.ok(status && !status.err, "the launch signature it reports is real");
  const vault = await getVaultState(conn, new PublicKey(out.partial.mint), { programId });
  assert.ok(vault && !vault.devBuyDone && vault.devBuyPendingLamports === BigInt(300_000_000), "the deposit is in the vault");
  // and the way out works
  const refunded = await cancelDevBuy(out.partial.mint, walletOf(k));
  assert.ok(refunded.ok, show(refunded));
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
  const out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(out.ok, show(out));
  const vault = await getVaultState(conn, new PublicKey(out.mint), { programId });
  assert.ok(vault && vault.creatorWallet.toBase58() === payout && vault.authority.equals(k.publicKey) && vault.devLockedTokens > BigInt(0), "the launcher paid; the locked tokens belong to the payout wallet's side of the vault");
});

test("the launch that is signed is the launch that was priced: a different shape or fee is refused before any wallet opens", async () => {
  const k = await funded(5);
  const input = await base(k, { devBuy: { sol: 0.2, cliffDays: 0, vestDays: 1 } });
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok && priced.session.quote.atomic, "priced as one transaction, with the lookup table");
  // the lookup table "goes missing" between pricing and signing
  const wallet = walletOf(k);
  const out = await executeLaunch(input, wallet, priced.session, () => {}, { upload, noLookupTable: true });
  assert.ok(!out.ok && out.kind === "invalid" && /changed since it was priced: it was priced as one transaction and would now be 2/.test(out.reason), show(out));
  assert.equal(wallet.asked, 0, "the wallet was never opened, not even for the upload message");
  assert.equal(await conn.getAccountInfo(priced.session.mint.publicKey), null, "no coin was created");
  const q = priced.session.quote;
  const plan = { atomic: q.atomic, transactions: q.transactions, platformFeeBps: q.platformFeeBps!, devBuy: { minTokensOut: BigInt(q.devBuy!.minTokensBase) } };
  assert.equal(planMismatch(q, plan), null);
  assert.match(planMismatch(q, { ...plan, platformFeeBps: q.platformFeeBps! + 50 }) ?? "", /platform fee was/);
  assert.match(planMismatch(q, { ...plan, devBuy: { minTokensOut: BigInt(1) } }) ?? "", /dev buy's quote moved/);
  // the unchanged launch still goes through, for exactly the priced total
  const before = await balance(k);
  const ok = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(ok.ok, show(ok));
  assert.equal(before - (await balance(k)), q.totalLamports);
});

test("the lookup table is checked before it is used: an address no launch uses, a duplicate or a closing table is refused", async () => {
  const { tables } = await chain();
  assert.equal(tables.length, 1, "the dev stack's table passed the check");
  const allowed = new Set(tables[0].state.addresses.map((a) => a.toBase58()));
  assert.equal(lookupTableProblem(tables[0].state, allowed), null);
  const stranger = Keypair.generate().publicKey;
  assert.match(lookupTableProblem({ ...tables[0].state, addresses: [stranger, ...tables[0].state.addresses.slice(1)] }, allowed) ?? "", /which no launch uses/);
  assert.match(lookupTableProblem({ ...tables[0].state, addresses: [tables[0].state.addresses[0], tables[0].state.addresses[0]] }, allowed) ?? "", /twice/);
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
