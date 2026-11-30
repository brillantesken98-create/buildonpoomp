// End to end for "Poke the vault" (F1), against a LOCAL validator only: the same lib/chain/crank.ts the browser runs,
// with a keypair standing in for the wallet. A coin is launched through the platform with @bop/sdk, a trader buys it
// so pump.fun holds creator fees for the vault, and then a wallet with NO role (not the launcher, not on the team, not
// the keeper, not a platform key) reads what is ready and sends it: collect, then buy back and burn.
// Held against the chain after each press: the vault booked the fees, the supply dropped by what was burned, and the
// pressing wallet's SOL fell by exactly the cost the row showed and it received nothing.
//   set -a && . <your stack>/web.env && set +a && NEXT_PUBLIC_CRANK_ENABLED=true \
//     npx esbuild test/e2e/crank.e2e.ts --bundle --platform=node --format=esm --packages=external --tsconfig=tsconfig.json \
//       --log-level=warning --outfile=.e2e-out/crank.e2e.mjs && node --test --test-concurrency=1 .e2e-out/crank.e2e.mjs
// Refuses anything that is not localnet on this machine, and port 8899.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { buildBuyTransaction, buildLaunchTransaction, getPendingCreatorFees, getVaultState, tokenAta } from "@bop/sdk";
import { CONFIG } from "../../lib/config";
import { chain } from "../../lib/chain/launch";
import { readCranks, sendCrank, type ReadyCrank } from "../../lib/chain/crank";
import { POKE } from "../../lib/copy/poke";
import { costLine, pokeMode, pokeRow, type PokeFacts } from "../../lib/crank";
import type { Signer } from "../../lib/wallet/store";

if (CONFIG.cluster !== "localnet" || !CONFIG.rpcUrl || !CONFIG.programId) throw new Error("load your local stack's web.env first: this test only runs on localnet");
if (!["127.0.0.1", "localhost"].includes(new URL(CONFIG.rpcUrl).hostname)) throw new Error("the RPC under test must be on this machine");
if (new URL(CONFIG.rpcUrl).port === "8899") throw new Error("port 8899 is not this test's validator");
const conn = new Connection(CONFIG.rpcUrl, "confirmed");
const programId = new PublicKey(CONFIG.programId);
const B = (n: number | string) => BigInt(n);
const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
const FEE = B(5_000); // one signature
const FACTS: PokeFacts = { unit: "SOL", decimals: 9, symbol: "POKE", stallDays: null };
const note = (s: string) => console.log(`      ${s}`);
const show = (v: unknown) => JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : k === "action" ? "[action]" : x));

async function funded(sol: number): Promise<Keypair> {
  const k = Keypair.generate();
  if (sol > 0) {
    const sig = await conn.requestAirdrop(k.publicKey, Math.round(sol * LAMPORTS_PER_SOL));
    await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
  }
  return k;
}
/** A wallet made of a keypair. `rejectAt` lists which signing requests (0 = the first) it says no to. */
function walletOf(k: Keypair, rejectAt: number[] = []): Signer & { asked: number } {
  const w = {
    asked: 0,
    address: k.publicKey.toBase58(),
    async signTransaction(bytes: Uint8Array) {
      if (rejectAt.includes(w.asked++)) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
      const tx = VersionedTransaction.deserialize(bytes);
      tx.sign([k]);
      return tx.serialize();
    },
    async signMessage(): Promise<Uint8Array> { throw new Error("a poke signs no message"); },
  };
  return w;
}
const lamports = async (k: PublicKey) => B(await conn.getBalance(k, "confirmed"));
const supply = async (mint: PublicKey) => B((await conn.getTokenSupply(mint, "confirmed")).value.amount);
const vaultOf = async (mint: PublicKey) => {
  const v = await getVaultState(conn, mint, { programId });
  assert.ok(v, "the coin has a vault");
  return v;
};
async function sendSigned(tx: VersionedTransaction, signers: Keypair[], what: string) {
  tx.sign(signers);
  const signature = await conn.sendRawTransaction(tx.serialize());
  const r = await conn.confirmTransaction({ signature, ...(await conn.getLatestBlockhash("confirmed")) }, "confirmed");
  assert.equal(r.value.err, null, `${what} failed`);
}
const SPLIT = { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500 };
/** A coin launched through the platform, exactly as the site's launch sends it: the vault's default buyback limits, one buyback a minute. */
async function launch(): Promise<{ mint: PublicKey; launcher: Keypair }> {
  const launcher = await funded(3);
  const mint = Keypair.generate();
  const { tables } = await chain();
  const plan = await buildLaunchTransaction({
    connection: conn, programId, lookupTables: tables, launcher: launcher.publicKey, mint: mint.publicKey, name: "poke e2e", symbol: "POKE", uri: `${CONFIG.siteUrl}/m/${"0".repeat(32)}.json`,
    mayhemMode: false, quote: { kind: "sol" }, rules: { bonding: SPLIT, graduated: SPLIT, locked: true }, creatorPayoutWallet: launcher.publicKey,
  });
  for (const t of plan.transactions) await sendSigned(t.transaction, [launcher, mint], `launch ${t.label}`);
  assert.ok((await vaultOf(mint.publicKey)).active, "the coin was launched through the platform and its vault is bound");
  return { mint: mint.publicKey, launcher };
}
const read = async (mint: PublicKey, wallet: Keypair) => {
  const r = await readCranks(mint.toBase58(), wallet.publicKey.toBase58());
  assert.ok(r.ok, show(r));
  return r;
};
const kinds = (items: ReadyCrank[]) => items.map((i) => i.step.kind);
const pick = (items: ReadyCrank[], kind: string): ReadyCrank => {
  const found = items.find((i) => i.step.kind === kind);
  assert.ok(found, `the list offers ${kind}; it offers [${kinds(items).join(", ")}]`);
  return found;
};

let mint: PublicKey;
let launcher: Keypair;
let stranger: Keypair;
let staleBuyback: ReadyCrank;

test("the build under test has the poke buttons switched on, and a bound vault with nothing earned has nothing to poke", async () => {
  assert.equal(CONFIG.crank, true, "NEXT_PUBLIC_CRANK_ENABLED=true must be in the environment of this run");
  ({ mint, launcher } = await launch());
  stranger = await funded(1);
  const v = await vaultOf(mint);
  // no role: not the launcher, not the vault's authority, not the payout wallet, not on the team
  for (const k of [launcher.publicKey, v.authority, v.creatorWallet, ...v.team.map((t) => t.wallet)]) assert.notEqual(k.toBase58(), stranger.publicKey.toBase58());
  assert.equal(pokeMode({ chain: CONFIG.chain, crank: CONFIG.crank, wallet: stranger.publicKey.toBase58() }), "ready");
  const r = await read(mint, stranger);
  assert.deepEqual(kinds(r.items), [], "nothing earned yet: nothing is offered");
  assert.equal(r.stallDays, null, "the stall rule is off unless the creator switched it on");
  note(`coin ${mint.toBase58()}, stranger ${stranger.publicKey.toBase58()}: nothing to poke on a fresh vault`);
});

test("a wallet with no SOL is told so and nothing is planned for it; a coin with no vault is refused", async () => {
  const empty = Keypair.generate();
  const r = await readCranks(mint.toBase58(), empty.publicKey.toBase58());
  assert.deepEqual([r.ok, r.ok ? null : r.reason], [false, POKE.noSol]);
  const none = await readCranks(Keypair.generate().publicKey.toBase58(), stranger.publicKey.toBase58());
  assert.deepEqual([none.ok, none.ok ? null : none.reason], [false, POKE.noVault]);
});

test("collect: a wallet with no role sees the fees waiting at pump.fun, sends the collect, and pays exactly the cost the row showed", async () => {
  // a trader buys on the curve: pump.fun now holds creator fees for this vault
  const trader = await funded(12);
  const buy = await buildBuyTransaction({ connection: conn, user: trader.publicKey, mint, slippageBps: 500, quoteIn: SOL(8), acknowledgeHighSlippage: false, simulate: false });
  await sendSigned(buy.transaction, [trader], "the trader's buy");
  const waiting = await getPendingCreatorFees(conn, programId, mint);
  assert.ok(waiting.total > SOL(0.005), `creator fees are waiting at pump.fun: ${waiting.total}`);

  const r = await read(mint, stranger);
  assert.deepEqual(kinds(r.items), ["collect"], "before the collect there is nothing in the vault to burn or pay");
  const item = pick(r.items, "collect");
  assert.equal(item.ready, true);
  assert.equal(item.wallet, stranger.publicKey.toBase58());
  const amount = B(item.step.amount ?? "0");
  assert.ok(amount > B(0) && amount <= waiting.total && waiting.total - amount < B(12), `the row says what the collect will book (${amount} of ${waiting.total} waiting)`);
  const row = pokeRow(item.step, FACTS);
  assert.equal(row.label, "Collect creator fees");
  assert.match(row.sub, /^0\.0\d+ SOL waiting at pump\.fun for this vault$/);
  // The cost the row prints is the simulation's: the network fee, plus whatever rent this collect makes its sender pay.
  const cost = -B(item.payerDelta);
  assert.ok(cost >= FEE && cost < SOL(0.003), `the row shows a small cost: ${cost}`);
  assert.match(costLine(item.step.kind, item.payerDelta), /^This will cost your wallet about 0\.0\d+ SOL\. Nothing is paid to you\.$/);

  const before = { sol: await lamports(stranger.publicKey), vault: await vaultOf(mint) };
  const signer = walletOf(stranger);
  const stages: string[] = [];
  const sent = await sendCrank(item, signer, (s) => stages.push(s));
  assert.ok(sent.ok, show(sent));
  assert.deepEqual(stages, ["sign", "send", "confirm"]);
  assert.equal(signer.asked, 1, "the wallet was opened once");
  const after = { sol: await lamports(stranger.publicKey), vault: await vaultOf(mint) };
  const paid = before.sol - after.sol;
  assert.equal(paid, cost, "the pressing wallet's balance dropped by exactly the cost the row showed, and by nothing else");
  assert.equal(after.vault.totalCollected - before.vault.totalCollected, amount, "the vault booked what the row said");
  assert.ok(after.vault.buybackAmount > before.vault.buybackAmount, "the buyback bucket grew by its share");
  assert.equal(await conn.getAccountInfo(tokenAta(mint, stranger.publicKey), "confirmed"), null, "the pressing wallet received no coins");
  // MEASURED here, not assumed: what the first collect of a coin's life costs its sender beyond the network fee.
  note(`collect: row "${row.sub}", booked ${amount}; the stranger paid ${paid} lamports = fee ${FEE} + ${paid - FEE} of rent it does not get back; receipt ${sent.signature}`);
});

test("buy back and burn: sent by the same wallet with no role; it lends 0.01 SOL, gets it back, and the supply drops", async () => {
  const r = await read(mint, stranger);
  assert.ok(!kinds(r.items).includes("collect"), "collected: not offered again");
  const item = pick(r.items, "buyback");
  staleBuyback = item;
  assert.equal(item.ready, true);
  assert.equal(item.step.lends, "10000000", "the sender lends 0.01 SOL inside the instruction");
  const v0 = await vaultOf(mint);
  const spend = B(item.step.amount ?? "0");
  assert.ok(spend > B(0) && spend <= v0.buybackAmount && spend <= v0.buybackMaxSpend, `the spend is inside the vault's bucket and limit: ${spend} of ${v0.buybackAmount}`);
  const row = pokeRow(item.step, FACTS);
  assert.equal(row.label, "Buy back and burn");
  assert.match(row.sub, /^0\.0\d+ SOL from the buyback bucket, inside the vault's limits\. Your wallet lends 0\.01 SOL for rent and gets it back in the same step\.$/);
  const cost = -B(item.payerDelta);
  assert.ok(cost >= FEE, `the row shows a cost: ${cost}`);
  assert.match(costLine(item.step.kind, item.payerDelta), /^This will cost your wallet about 0\.0\d+ SOL\. Nothing is paid to you\.$/);

  // the wallet says no first: nothing is sent and nothing moves
  const before = { sol: await lamports(stranger.publicKey), supply: await supply(mint) };
  const no = await sendCrank(item, walletOf(stranger, [0]));
  assert.deepEqual([no.ok, no.ok ? null : no.kind, no.ok ? null : no.sent], [false, "rejected", undefined], show(no));
  assert.deepEqual([await lamports(stranger.publicKey), await supply(mint)], [before.sol, before.supply], "a refused signature moves nothing");
  // another wallet cannot send a step that was planned for this one
  const other = await funded(1);
  const wrong = await sendCrank(item, walletOf(other));
  assert.deepEqual([wrong.ok, wrong.ok ? null : wrong.reason], [false, POKE.otherWallet]);

  const signer = walletOf(stranger);
  const sent = await sendCrank(item, signer);
  assert.ok(sent.ok, show(sent));
  assert.equal(signer.asked, 1);
  const after = { sol: await lamports(stranger.publicKey), supply: await supply(mint), vault: await vaultOf(mint) };
  const paid = before.sol - after.sol;
  assert.equal(paid, cost, "the pressing wallet's balance dropped by exactly the cost the row showed: the 0.01 SOL came back");
  const burned = before.supply - after.supply;
  assert.ok(burned > B(0), "coins were bought and burned");
  assert.equal(after.vault.totalTokensBurned - v0.totalTokensBurned, burned, "the vault's own counter says the same");
  assert.equal(v0.buybackAmount - after.vault.buybackAmount, spend, "the bucket fell by the spend the row named");
  assert.equal(await conn.getAccountInfo(tokenAta(mint, stranger.publicKey), "confirmed"), null, "the pressing wallet received no coins");
  // MEASURED here, not assumed: what a first buyback costs its sender beyond the network fee (account rent it does not get back).
  note(`buyback: spent ${spend}, burned ${burned} base units; the stranger paid ${paid} lamports = fee ${FEE} + ${paid - FEE} of one-time rent; receipt ${sent.signature}`);
});

test("a second press of the same row: not ready any more, and the wallet is never opened", async () => {
  // the list on screen is older than the chain now: the vault allows one buyback a minute
  const signer = walletOf(stranger);
  const before = await lamports(stranger.publicKey);
  const again = await sendCrank(staleBuyback, signer);
  assert.deepEqual([again.ok, again.ok ? null : again.reason, again.ok ? null : again.kind], [false, "Not ready any more. Someone else may have done it.", "simulation"], show(again));
  assert.equal(signer.asked, 0, "nothing was put in front of the wallet");
  assert.equal(await lamports(stranger.publicKey), before, "and it cost nothing");
  // a fresh read no longer offers it
  const r = await read(mint, stranger);
  assert.ok(!kinds(r.items).includes("buyback") && !kinds(r.items).includes("buyback_amm"), `inside the vault's interval a buyback is not offered: [${kinds(r.items).join(", ")}]`);
  for (const item of r.items) note(`still ready: ${pokeRow(item.step, FACTS).label}: ${pokeRow(item.step, FACTS).sub}`);
});
