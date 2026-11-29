// End to end for the trade tab, against a LOCAL validator only: the same lib/chain/trade.ts the browser runs, with a
// keypair standing in for the wallet. Coins are launched through the platform with @bop/sdk (not through the form).
// After every trade the figures the panel showed are held against what moved on the chain.
//   set -a && . <your stack>/web.env && set +a && npm run test:e2e:trade
// Writes the coins it made to $TRADE_E2E_OUT (a JSON file) when that is set, for a browser pass to open.
// Refuses anything that is not localnet on this machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, VersionedTransaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction } from "@solana/spl-token";
import { USDC_MINT, buildLaunchTransaction, getVaultState, tokenAta } from "@bop/sdk";
import { CONFIG } from "../../lib/config";
import { chain } from "../../lib/chain/launch";
import { checkTrade, prepareMigrate, prepareTrade, quoteTrade, readTrade, sendMigrate, sendTrade } from "../../lib/chain/trade";
import { TRADE_ENABLED, UNAVAILABLE, balanceProblem, builtIsFresh, liveUnavailable, minOut, receiptLines, receiptOf, tradeKey, type Holdings } from "../../lib/trade";
import { TRADE_SENTENCE } from "../../lib/copy/p0";
import type { Signer } from "../../lib/wallet/store";

if (CONFIG.cluster !== "localnet" || !CONFIG.rpcUrl || !CONFIG.programId) throw new Error("load your local stack's web.env first: this test only runs on localnet");
if (!["127.0.0.1", "localhost"].includes(new URL(CONFIG.rpcUrl).hostname)) throw new Error("the RPC under test must be on this machine");
if (new URL(CONFIG.rpcUrl).port === "8899") throw new Error("port 8899 is not this test's validator");
const conn = new Connection(CONFIG.rpcUrl, "confirmed");
const programId = new PublicKey(CONFIG.programId);
const ROOT = path.resolve(process.cwd(), "../..");
/** The local mint authority of the USDC fixture on the test validator (scripts/spike): never a key of any real network. */
const fixtureMintAuthority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(ROOT, ".keys/spike-payer.json"), "utf8"))));
const B = (n: number | string) => BigInt(n);
const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
const USD = (n: number) => BigInt(Math.round(n * 1e6));
const FEE = B(5_000); // one signature
const note = (s: string) => console.log(`      ${s}`);
const show = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

async function funded(sol: number): Promise<Keypair> {
  const k = Keypair.generate();
  if (sol > 0) {
    const sig = await conn.requestAirdrop(k.publicKey, Math.round(sol * LAMPORTS_PER_SOL));
    await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
  }
  return k;
}
async function mintUsdc(to: PublicKey, amount: bigint) {
  const ata = tokenAta(USDC_MINT, to, TOKEN_PROGRAM_ID);
  await sendAndConfirmTransaction(conn, new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(fixtureMintAuthority.publicKey, ata, to, USDC_MINT, TOKEN_PROGRAM_ID), createMintToInstruction(USDC_MINT, ata, fixtureMintAuthority.publicKey, amount)), [fixtureMintAuthority], { commitment: "confirmed" });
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
    async signMessage(): Promise<Uint8Array> { throw new Error("a trade signs no message"); },
  };
  return w;
}
const SPLIT = { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500 };
let made = 0;
/** A coin launched through the platform: the vault, pump.fun's create and the binding, exactly as the site's launch sends them. */
async function launch(kind: "sol" | "usdc"): Promise<{ mint: PublicKey; launcher: Keypair }> {
  const launcher = await funded(3);
  const mint = Keypair.generate();
  const { tables } = await chain();
  const plan = await buildLaunchTransaction({
    connection: conn, programId, lookupTables: tables, launcher: launcher.publicKey, mint: mint.publicKey, name: `trade e2e ${++made}`, symbol: `TR${made}`, uri: `${CONFIG.siteUrl}/m/${"0".repeat(32)}.json`,
    mayhemMode: false, quote: { kind }, rules: { bonding: SPLIT, graduated: SPLIT, locked: true }, creatorPayoutWallet: launcher.publicKey,
  });
  for (const t of plan.transactions) {
    t.transaction.sign([launcher, mint]);
    const signature = await conn.sendRawTransaction(t.transaction.serialize());
    const r = await conn.confirmTransaction({ signature, ...(await conn.getLatestBlockhash("confirmed")) }, "confirmed");
    assert.equal(r.value.err, null, `launch ${t.label} failed`);
  }
  const vault = await getVaultState(conn, mint.publicKey, { programId });
  assert.ok(vault?.active, "the coin was launched through the platform and its vault is bound");
  return { mint: mint.publicKey, launcher };
}
const held = async (mint: PublicKey, k: Keypair): Promise<Holdings> => {
  const read = await readTrade(mint.toBase58(), k.publicKey.toBase58());
  assert.ok(read.holdings);
  return read.holdings;
};
/** The two presses of the tab: check (build and simulate, wallet closed), then sign. Returns what the panel showed and what moved. */
async function trade(mint: PublicKey, k: Keypair, side: "buy" | "sell", units: bigint, slippageBps: number, ack = false) {
  const m = mint.toBase58();
  const w = k.publicKey.toBase58();
  const read = await readTrade(m, w);
  const typed = quoteTrade(read, side, units, slippageBps);
  assert.ok(typed.ok, show(typed));
  const checked = await prepareTrade({ mint: m, wallet: w, side, units, slippageBps, acknowledgeHighSlippage: ack });
  assert.ok(checked.ok, show(checked));
  const t = checked.trade;
  // nothing traded between the keystroke and the check, so the built figures are the ones that were on screen
  assert.deepEqual(t.figures, typed.figures, "the built trade carries the quote that was on screen");
  assert.equal(t.figures.least, minOut(t.figures.receive, slippageBps), "At least = receive x (10000 - bps) / 10000");
  assert.ok(builtIsFresh(t, tradeKey(side, units, slippageBps, w), Date.now()));
  const signer = walletOf(k);
  const stages: string[] = [];
  const sent = await sendTrade(t, signer, (s) => stages.push(s));
  assert.ok(sent.ok, show(sent));
  assert.deepEqual(stages, ["sign", "send", "confirm"]);
  assert.equal(signer.asked, 1, "the wallet was opened once, for the trade");
  assert.deepEqual(await checkTrade({ signature: sent.signature, lastValidBlockHeight: t.built.lastValidBlockHeight }), { state: "landed" });
  const after = await held(mint, k);
  const moved = { sol: after.sol - t.before.sol, coin: after.coin - t.before.coin, quote: after.quote - t.before.quote };
  return { t, figures: t.figures, moved, after, signature: sent.signature, receipt: receiptOf(t.before, after) };
}

const coins: Record<string, string> = {};
let S: PublicKey; // SOL coin, stays on its curve
let U: PublicKey; // USDC coin
let G: PublicKey; // SOL coin, graduated in the last test
let alice: Keypair;

test("the build under test has trading switched on, and the coins are launched through the platform", async () => {
  assert.equal(TRADE_ENABLED, true, "NEXT_PUBLIC_TRADE_ENABLED=true must be in the environment of this run");
  await conn.confirmTransaction({ signature: await conn.requestAirdrop(fixtureMintAuthority.publicKey, 2 * LAMPORTS_PER_SOL), ...(await conn.getLatestBlockhash()) }, "confirmed");
  [S, U, G] = (await Promise.all([launch("sol"), launch("usdc"), launch("sol")])).map((c) => c.mint);
  alice = await funded(10);
  Object.assign(coins, { sol: S.toBase58(), usdc: U.toBase58(), graduated: G.toBase58() });
  const read = await readTrade(S.toBase58(), null);
  assert.deepEqual([read.state.venue, read.holdings, read.progressBps, read.block0Bps, read.state.quoteIsSol], ["curve", null, 0, null, true], "a read without a wallet reads the market and nothing else");
  assert.equal(liveUnavailable({ error: false, venue: read.state.venue }), null);
});

test("SOL coin on the curve: a buy. What the panel quoted is what moved, to the base unit and to the lamport", async () => {
  const r = await trade(S, alice, "buy", SOL(0.5), 300);
  assert.equal(r.t.venue, "curve");
  assert.equal(r.moved.coin, r.figures.receive, "coins received = You receive about, exactly (nobody traded in between)");
  assert.ok(r.moved.coin >= r.figures.least);
  assert.ok(r.t.simulated, "the node reported the wallet after the simulation");
  assert.deepEqual(r.moved, r.t.simulated, "what moved = what the simulation of the same transaction showed, to the lamport");
  // SOL: the amount typed, the network fee, and the rent of what a first buy opens (the coin account, pump.fun's volume account)
  const rent = -r.moved.sol - r.figures.pay - FEE;
  assert.ok(rent > B(0) && rent < SOL(0.006), `a first buy pays account rent on top of the amount: ${rent}`);
  assert.equal(r.t.tokenAccountCreates, 1);
  const lines = receiptLines(r.receipt, "TR", "SOL", 9);
  assert.match(lines[0], /^This wallet now holds [\d,.]+ TR and [\d,.]+ SOL\.$/);
  assert.match(lines[1], /^Change: \+[\d,.]+ TR, -0\.5\d+ SOL\.$/);
  note(`buy 0.5 SOL: quoted ${r.figures.receive} base units, received ${r.moved.coin}; wallet ${r.moved.sol} lamports = -(0.5 SOL + ${FEE} fee + ${rent} rent); simulated ${r.t.simulated.sol}`);

  // a second buy opens nothing: the wallet pays the amount and the network fee, to the lamport
  const again = await trade(S, alice, "buy", SOL(0.25), 300);
  assert.equal(again.moved.coin, again.figures.receive);
  assert.equal(-again.moved.sol, again.figures.pay + FEE, "SOL out = You pay + the network fee, to the lamport");
  assert.deepEqual(again.moved, again.t.simulated);
  note(`buy 0.25 SOL again: wallet ${again.moved.sol} lamports = -(You pay ${again.figures.pay} + fee ${FEE}), received ${again.moved.coin} = quoted`);
});

test("SOL coin on the curve: a sale, with 'use all'. SOL in = You receive about less the network fee, to the lamport", async () => {
  const before = await held(S, alice);
  const half = before.coin / B(2);
  const r = await trade(S, alice, "sell", half, 100);
  assert.equal(-r.moved.coin, half, "exactly the coins typed left the wallet");
  assert.equal(r.moved.sol, r.figures.receive - FEE, "SOL in = You receive about - the network fee, to the lamport");
  assert.ok(r.figures.receive >= r.figures.least);
  assert.deepEqual(r.moved, r.t.simulated);
  const all = await trade(S, alice, "sell", r.after.coin, 100);
  assert.equal(all.after.coin, B(0), "use all sells the whole balance");
  assert.equal(all.moved.sol, all.figures.receive - FEE);
  note(`sold ${half} then ${r.after.coin} base units: wallet +${r.moved.sol} and +${all.moved.sol} lamports, each = quoted - ${FEE} fee`);
});

test("the wallet says no: nothing is sent, nothing moves, and the tab may check again", async () => {
  const m = S.toBase58();
  const before = await held(S, alice);
  const checked = await prepareTrade({ mint: m, wallet: alice.publicKey.toBase58(), side: "buy", units: SOL(0.1), slippageBps: 300, acknowledgeHighSlippage: false });
  assert.ok(checked.ok, show(checked));
  const signer = walletOf(alice, [0]);
  const stages: string[] = [];
  const sent = await sendTrade(checked.trade, signer, (s) => stages.push(s));
  assert.ok(!sent.ok);
  assert.equal(sent.kind, "rejected");
  assert.equal(sent.reason, "The trade: you said no in the wallet, so nothing was signed and nothing was sent.");
  assert.equal(sent.sent, undefined, "no signature exists to ask the network about");
  assert.deepEqual(stages, ["sign"]);
  assert.deepEqual(await held(S, alice), before, "not a lamport moved");
});

test("not enough balance: the page says so before anything is built, and the chain agrees", async () => {
  const poor = await funded(0.05);
  const m = S.toBase58();
  const w = poor.publicKey.toBase58();
  const have = await held(S, poor);
  // buy more than the wallet holds. The node refuses the simulation and the page says so in the P0 sentence for that
  // class of failure (lib/copy/p0.ts), which ends "Nothing was traded.": true, and nothing was signed either.
  assert.equal(balanceProblem({ side: "buy", have: have.quote, need: SOL(1), decimals: 9, name: "SOL", quoteIsSol: true }), "This wallet holds 0.05 SOL. The buy needs 1. Nothing was signed.");
  const buy = await prepareTrade({ mint: m, wallet: w, side: "buy", units: SOL(1), slippageBps: 300, acknowledgeHighSlippage: false });
  assert.ok(!buy.ok);
  assert.equal(buy.reason, TRADE_SENTENCE["wallet-short"], show(buy));
  // the whole balance: enough for the amount, not for the fee and the rent of a first buy
  assert.equal(balanceProblem({ side: "buy", have: have.quote, need: have.quote, decimals: 9, name: "SOL", quoteIsSol: true }), null);
  const all = await prepareTrade({ mint: m, wallet: w, side: "buy", units: have.quote, slippageBps: 300, acknowledgeHighSlippage: false });
  assert.ok(!all.ok);
  assert.equal(all.reason, TRADE_SENTENCE["wallet-short"], show(all));
  // sell a coin the wallet does not hold
  assert.equal(balanceProblem({ side: "sell", have: have.coin, need: B(1_000_000), decimals: 6, name: "TR1", quoteIsSol: true }), "This wallet holds 0 TR1. The sale needs 1. Nothing was signed.");
  const sell = await prepareTrade({ mint: m, wallet: w, side: "sell", units: B(1_000_000), slippageBps: 300, acknowledgeHighSlippage: false });
  assert.ok(!sell.ok);
  assert.equal(sell.reason, "The wallet does not hold enough to make this trade. Nothing was signed.", show(sell));
  assert.deepEqual(await held(S, poor), have, "nothing was signed, so nothing moved");
  // an amount too small to buy one base unit of the coin
  const dust = quoteTrade(await readTrade(m, w), "sell", B(1), 300);
  assert.deepEqual(dust.ok ? null : dust.reason, "That amount is too small to trade. Nothing was signed.");
});

test("slippage: above 10% is refused until it is accepted; a price that moved past the limit fails the trade and costs nothing but the truth", async () => {
  const m = S.toBase58();
  const w = alice.publicKey.toBase58();
  const refused = await prepareTrade({ mint: m, wallet: w, side: "buy", units: SOL(0.1), slippageBps: 1500, acknowledgeHighSlippage: false });
  assert.ok(!refused.ok);
  assert.equal(refused.reason, "A slippage limit above 10% has to be accepted in the slippage pop-up first. Nothing was signed.");
  const accepted = await prepareTrade({ mint: m, wallet: w, side: "buy", units: SOL(0.1), slippageBps: 1500, acknowledgeHighSlippage: true });
  assert.ok(accepted.ok, show(accepted));
  assert.equal(accepted.trade.figures.worstCase, (SOL(0.1) * B(1500)) / B(10_000), "the box names 15% of what is paid");
  const edge = await prepareTrade({ mint: m, wallet: w, side: "buy", units: SOL(0.1), slippageBps: 1000, acknowledgeHighSlippage: false });
  assert.ok(edge.ok, "exactly 10% needs no box");
  for (const bps of [9, 2501]) {
    const out = await prepareTrade({ mint: m, wallet: w, side: "buy", units: SOL(0.1), slippageBps: bps, acknowledgeHighSlippage: true });
    assert.ok(!out.ok);
    assert.equal(out.reason, "The slippage limit must be 0.1% to 25%. Nothing was signed.");
  }

  // alice checks a buy at the tightest limit; someone else buys first; her built trade no longer clears its floor
  const before = await held(S, alice);
  const tight = await prepareTrade({ mint: m, wallet: w, side: "buy", units: SOL(0.2), slippageBps: 10, acknowledgeHighSlippage: false });
  assert.ok(tight.ok, show(tight));
  const mover = await funded(8);
  await trade(S, mover, "buy", SOL(5), 300);
  const sent = await sendTrade(tight.trade, walletOf(alice));
  assert.ok(!sent.ok, "the trade failed instead of filling below its floor");
  assert.match(sent.reason, /^The price moved past your slippage setting\. Nothing was traded\. The network refused the trade before it was sent, so nothing left your wallet\.$|^The trade reached the chain and failed there\. Only the network fee was spent\. The price moved past your slippage setting\. Nothing was traded\.$/, show(sent));
  const after = await held(S, alice);
  assert.equal(after.coin, before.coin, "no coins arrived");
  assert.ok(before.sol - after.sol <= FEE, "at most the network fee left the wallet");
  note(`slippage exceeded: "${sent.reason}" (wallet ${after.sol - before.sol} lamports)`);
  // pressing again builds the trade again: the floor on screen changes, so one more press is needed
  const rebuilt = await prepareTrade({ mint: m, wallet: w, side: "buy", units: SOL(0.2), slippageBps: 10, acknowledgeHighSlippage: false });
  assert.ok(rebuilt.ok);
  assert.ok(rebuilt.trade.figures.least < tight.trade.figures.least, "the new floor is lower than the one that was on screen");
});

test("USDC coin: holding no USDC is refused in plain words; then a buy and a sale in USDC, to the unit", async () => {
  const m = U.toBase58();
  const w = alice.publicKey.toBase58();
  const read = await readTrade(m, w);
  assert.deepEqual([read.state.venue, read.state.quoteIsSol, read.state.quoteDecimals, read.holdings?.quote], ["curve", false, 6, B(0)]);
  assert.equal(balanceProblem({ side: "buy", have: B(0), need: USD(5), decimals: 6, name: "USDC", quoteIsSol: false }), "This wallet holds 0 USDC. The buy needs 5. This coin trades in USDC, not SOL. Nothing was signed.");
  const none = await prepareTrade({ mint: m, wallet: w, side: "buy", units: USD(5), slippageBps: 300, acknowledgeHighSlippage: false });
  assert.ok(!none.ok);
  assert.equal(none.reason, "The wallet does not hold enough to make this trade. Nothing was signed.", show(none));

  await mintUsdc(alice.publicKey, USD(200));
  const buy = await trade(U, alice, "buy", USD(50), 300);
  assert.equal(buy.moved.coin, buy.figures.receive, "coins received = quoted, exactly");
  assert.ok(buy.figures.pay - -buy.moved.quote >= B(0) && buy.figures.pay - -buy.moved.quote <= B(2), `USDC out = You pay, within 2 millionths of a USDC (pump.fun rounds each fee): paid ${-buy.moved.quote} of ${buy.figures.pay}`);
  assert.deepEqual(buy.moved, buy.t.simulated, "and exactly what the simulation showed");
  assert.ok(-buy.moved.sol >= FEE, "SOL pays only the network fee and account rent");
  const sell = await trade(U, alice, "sell", buy.after.coin, 300);
  assert.equal(sell.after.coin, B(0));
  assert.equal(sell.moved.quote, sell.figures.receive, "USDC in = You receive about, to the unit");
  assert.equal(sell.moved.sol, -FEE, "a sale on a token pair costs the network fee in SOL and nothing else");
  assert.deepEqual(receiptLines(sell.receipt, "TR2", "USDC", 6)[1], `Change: -${(Number(buy.after.coin) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 })} TR2, +${(Number(sell.moved.quote) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 })} USDC.`);
  note(`USDC: bought with ${-buy.moved.quote} of ${buy.figures.pay} units (SOL ${buy.moved.sol}), sold for ${sell.moved.quote} units = quoted`);
});

test("graduation: the completing buy says so, 'migrating' refuses every trade, anyone may send the migration, then a buy and a sale on PumpSwap", async () => {
  const m = G.toBase58();
  const whale = await funded(400);
  const w = whale.publicKey.toBase58();
  let crossed: Awaited<ReturnType<typeof trade>> | null = null;
  for (let i = 0; i < 12 && !crossed; i++) {
    const r = await trade(G, whale, "buy", SOL(30), 500);
    if (r.figures.crossesGraduation) crossed = r;
  }
  assert.ok(crossed, "one buy was quoted as finishing the bonding curve");
  assert.ok(crossed.moved.coin >= crossed.figures.least, "the completing buy still delivered at least its floor");
  note(`the completing buy: quoted ${crossed.figures.receive}, received ${crossed.moved.coin} (part is filled at the next pool's price), floor ${crossed.figures.least}`);

  let read = await readTrade(m, w);
  if (read.state.venue === "migrating") {
    assert.equal(liveUnavailable({ error: false, venue: read.state.venue }), "migrating");
    const q = quoteTrade(read, "buy", SOL(1), 300);
    assert.ok(!q.ok);
    const refused = await prepareTrade({ mint: m, wallet: w, side: "buy", units: SOL(1), slippageBps: 300, acknowledgeHighSlippage: false });
    assert.ok(!refused.ok);
    assert.equal(refused.reason, `${UNAVAILABLE.migrating} Nothing was signed.`, show(refused));
    const mig = await prepareMigrate(m, w);
    if (mig.ok) {
      const before = await held(G, whale);
      const sent = await sendMigrate(mig.built, walletOf(whale));
      assert.ok(sent.ok || /already|not waiting|failed there/.test(sent.reason), show(sent));
      if (sent.ok) note(`the migration was sent from the tab's own builder: it cost the sender ${before.sol - (await held(G, whale)).sol} lamports`);
    } else {
      // this stack's keeper sends the same migration on its own; if it won the race there is nothing left to send
      assert.equal(mig.reason, "This coin is not waiting for its migration any more. Nothing was signed.", show(mig));
      note("the keeper sent the migration first");
    }
  } else {
    note("the keeper had already sent the migration when this test looked: the migrating state was not seen in this run");
  }
  for (let i = 0; i < 40 && (read = await readTrade(m, w)).state.venue !== "pool"; i++) await new Promise((r) => setTimeout(r, 500));
  assert.equal(read.state.venue, "pool");
  assert.equal(read.progressBps, null);
  assert.ok(read.state.fees && read.state.fees.lpBps > B(0), "a pool trade pays a liquidity fee, which the fee list then shows");

  const buyer = await funded(5);
  const buy = await trade(G, buyer, "buy", SOL(1), 100);
  assert.equal(buy.t.venue, "pool");
  assert.ok(buy.moved.coin >= buy.figures.least, "at least the floor arrived");
  assert.ok(buy.moved.coin >= buy.figures.receive && buy.moved.coin - buy.figures.receive <= buy.figures.receive / B(10_000), `coins received = quoted, within 0.01% (PumpSwap rounds in the buyer's favour): quoted ${buy.figures.receive}, received ${buy.moved.coin}`);
  assert.deepEqual(buy.moved, buy.t.simulated, "and exactly what the simulation of the same transaction showed");
  const sell = await trade(G, buyer, "sell", buy.after.coin, 100);
  assert.equal(sell.after.coin, B(0));
  assert.ok(sell.moved.sol + FEE >= sell.figures.least, "at least the floor arrived");
  assert.deepEqual(sell.moved, sell.t.simulated);
  const off = sell.moved.sol + FEE - sell.figures.receive;
  assert.ok((off < B(0) ? -off : off) <= sell.figures.receive / B(10_000), `SOL in = quoted - the network fee, within 0.01%: off by ${off} lamports`);
  note(`pool buy 1 SOL: quoted ${buy.figures.receive}, received ${buy.moved.coin}, wallet ${buy.moved.sol} lamports (simulated ${buy.t.simulated?.sol}); pool sale: quoted ${sell.figures.receive}, wallet +${sell.moved.sol} (+${FEE} fee), off by ${off}`);
});

test("the coins this run made are written down for a browser pass", () => {
  const out = process.env.TRADE_E2E_OUT;
  if (out) fs.writeFileSync(out, JSON.stringify(coins, null, 2));
  note(show(coins));
});
