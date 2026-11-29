import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, PublicKey } from "@solana/web3.js";
import { PUMP_PROGRAM_ID, inboxPda, block0Applies, block0AppliesAtLaunch, block0BuyFees, decodeBlock0TaxBps, decodeCurveBlock0, describeBlock0, getBlock0Tax } from "../src/index.js";

const spike = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/spike");
const GLOBAL = "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf";
const patchedFile = path.join(spike, "fixtures/global-block0-tax.json");
const mainnetFile = path.join(spike, `fixtures/mainnet/accounts/${GLOBAL}.json`);
const resultFile = path.join(spike, "results/06-block0-tax-500bps.json");

const accountData = (file: string): Uint8Array => {
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(j.pubkey, GLOBAL);
  assert.equal(j.account.owner, PUMP_PROGRAM_ID.toBase58());
  return new Uint8Array(Buffer.from(j.account.data[0], "base64"));
};
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const globalWith = (bps: bigint) => {
  const d = new Uint8Array(1104);
  d.set(u64(bps), 1096);
  return d;
};

test("decodeBlock0TaxBps: the patched Global fixture carries 500 bps", (t) => {
  if (!fs.existsSync(patchedFile)) return t.skip("spike fixture not present");
  const data = accountData(patchedFile);
  assert.equal(data.length, 1104);
  assert.equal(decodeBlock0TaxBps(data), 500n);
});

test("decodeBlock0TaxBps: the unpatched mainnet Global snapshot carries 0", (t) => {
  if (!fs.existsSync(mainnetFile)) return t.skip("mainnet snapshot not present");
  const data = accountData(mainnetFile);
  assert.equal(data.length, 1104);
  assert.equal(decodeBlock0TaxBps(data), 0n);
});

test("decodeBlock0TaxBps: short accounts mean 0, the cap is 10000, and a view into a larger buffer is read at its own offset", () => {
  assert.equal(decodeBlock0TaxBps(new Uint8Array(1096).fill(0xff)), 0n, "the pre-upgrade size");
  assert.equal(decodeBlock0TaxBps(new Uint8Array(1103).fill(0xff)), 0n, "one byte short of the field");
  assert.equal(decodeBlock0TaxBps(new Uint8Array(0)), 0n);
  assert.equal(decodeBlock0TaxBps(globalWith(0n)), 0n);
  assert.equal(decodeBlock0TaxBps(globalWith(10_000n)), 10_000n);
  assert.throws(() => decodeBlock0TaxBps(globalWith(10_001n)), /above 10000/);
  assert.throws(() => decodeBlock0TaxBps(globalWith((1n << 64n) - 1n)), /above 10000/);
  const big = new Uint8Array(16 + 1104);
  big.set(globalWith(321n), 16);
  assert.equal(decodeBlock0TaxBps(big.subarray(16)), 321n);
});

test("decodeCurveBlock0: slot at 166..174, exempt creator at 174..206, null for a shorter curve", () => {
  const creator = Keypair.generate().publicKey;
  const d = new Uint8Array(206).fill(7);
  d.set(u64(474_935_851n), 166);
  d.set(creator.toBytes(), 174);
  const c = decodeCurveBlock0(d);
  assert.ok(c);
  assert.equal(c.createdAtSlot, 474_935_851n);
  assert.ok(c.taxExemptCreator.equals(creator));
  assert.equal(decodeCurveBlock0(d.subarray(0, 166)), null, "the pre-upgrade size");
  assert.equal(decodeCurveBlock0(d.subarray(0, 174)), null);
  assert.equal(decodeCurveBlock0(d.subarray(0, 205)), null);
  const longer = new Uint8Array(300);
  longer.set(d, 0);
  assert.equal(decodeCurveBlock0(longer)?.createdAtSlot, 474_935_851n, "a later, longer layout still decodes");
});

test("block0Applies: current_slot <= created_at_slot and user != tax_exempt_creator", () => {
  const inbox = Keypair.generate().publicKey;
  const wallet = Keypair.generate().publicKey;
  const d = new Uint8Array(206);
  d.set(u64(1_000n), 166);
  d.set(inbox.toBytes(), 174);
  const curve = decodeCurveBlock0(d);
  assert.ok(curve);
  // A hand-built curve is not accepted: the exempt address has to come from decodeCurveBlock0.
  // @ts-expect-error missing the brand
  block0Applies({ createdAtSlot: 1_000n, taxExemptCreator: wallet, user: wallet, currentSlot: 1_000n });
  const rows: [string, PublicKey, bigint | number, boolean][] = [
    ["other wallet, creation slot", wallet, 1_000n, true],
    ["other wallet, before the creation slot", wallet, 999n, true],
    ["other wallet, slot after creation", wallet, 1_001n, false],
    ["other wallet, much later", wallet, 5_000_000n, false],
    ["exempt creator, creation slot", inbox, 1_000n, false],
    ["exempt creator, slot after creation", inbox, 1_001n, false],
    ["exempt creator given as an equal but distinct object", new PublicKey(inbox.toBytes()), 1_000n, false],
    ["slot as a number (Connection.getSlot)", wallet, 1_000, true],
    ["slot as a number, after", wallet, 1_001, false],
  ];
  for (const [name, user, currentSlot, want] of rows) assert.equal(block0Applies({ ...curve, user, currentSlot }), want, name);
});

test("block0AppliesAtLaunch: only the inbox PDA of this mint is exempt, never a wallet", () => {
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const launcher = Keypair.generate().publicKey;
  const inbox = inboxPda(programId, mint);
  assert.equal(block0AppliesAtLaunch({ programId, mint, user: launcher }), true, "the launcher's own wallet pays");
  assert.equal(block0AppliesAtLaunch({ programId, mint, user: Keypair.generate().publicKey }), true, "any other wallet pays");
  assert.equal(block0AppliesAtLaunch({ programId, mint, user: inbox }), false, "the vault's locked dev buy (user = inbox) is exempt");
  assert.equal(block0AppliesAtLaunch({ programId, mint, user: new PublicKey(inbox.toBytes()) }), false);
  const otherMint = Keypair.generate().publicKey;
  assert.equal(block0AppliesAtLaunch({ programId, mint: otherMint, user: inbox }), true, "another coin's inbox is not exempt");
  assert.equal(block0AppliesAtLaunch({ programId: Keypair.generate().publicKey, mint, user: inbox }), true, "an inbox under another program is not exempt");
  // There is no way to name the exempt address by hand.
  // @ts-expect-error taxExemptCreator is not a parameter
  block0AppliesAtLaunch({ programId, mint, user: launcher, taxExemptCreator: launcher });
});

test("getBlock0Tax: reads Global at pump's address and reports the rate", async () => {
  const seen: string[] = [];
  const conn = (data: Uint8Array | null, owner = PUMP_PROGRAM_ID) => ({
    getAccountInfo: async (key: PublicKey) => {
      seen.push(key.toBase58());
      return data ? { data: Buffer.from(data), owner, lamports: 1, executable: false } : null;
    },
  });
  assert.deepEqual(await getBlock0Tax(conn(globalWith(500n))), { bps: 500n, active: true });
  assert.deepEqual(await getBlock0Tax(conn(globalWith(0n))), { bps: 0n, active: false });
  assert.deepEqual(await getBlock0Tax(conn(new Uint8Array(1096))), { bps: 0n, active: false });
  assert.deepEqual(new Set(seen), new Set([GLOBAL]));
  await assert.rejects(getBlock0Tax(conn(null)), /not found/);
  await assert.rejects(getBlock0Tax(conn(globalWith(500n), Keypair.generate().publicKey)), /not owned/);
  await assert.rejects(getBlock0Tax(conn(globalWith(20_000n))), /above 10000/);
});

test("block0BuyFees reproduces the measured 0.5 SOL dev buys at 500 bps (spike 06)", (t) => {
  if (!fs.existsSync(resultFile)) return t.skip("spike result not present");
  const r = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  const W = r.cases.W_pda_creator_wallet_buyer;
  const P = r.cases.P_pda_creator_pda_buyer;
  assert.equal(W.buyerIsTaxExempt, false);
  assert.equal(P.buyerIsTaxExempt, true);
  assert.equal(W.curveProtocolFeesUnswept, "14000000");
  assert.equal(P.curveProtocolFeesUnswept, "2345680");

  // The curve's fees when the spike ran: 95 bps protocol + 30 bps creator, no LP fee (docs/pump-fun-modifiable-surface.md).
  const q = block0BuyFees({ block0Bps: BigInt(r.block0TaxBps), protocolBps: 95n, creatorBps: 30n, lamports: BigInt(r.devBuyLamports) });

  // Net basis: what reaches the curve and each creator fee match to the lamport.
  assert.equal(q.exempt.netLamports, BigInt(P.realQuoteReserves));
  assert.equal(q.taxed.netLamports, BigInt(W.realQuoteReserves));
  assert.equal(q.exempt.creatorFee, BigInt(P.curveCreatorFeeUnswept));
  assert.equal(q.taxed.creatorFee, BigInt(W.curveCreatorFeeUnswept));
  for (const s of [q.exempt, q.taxed]) assert.equal(s.netLamports + s.protocolFee + s.creatorFee, 500_000_000n, "nothing of the spend is unaccounted for");

  // The result file records the protocol fee left on the curve, which is the fee less pump's buyback share
  // (5000 bps of it when the spike ran, rounded down), not the whole fee.
  const leftOnCurve = (fee: bigint) => fee - (fee * 5_000n) / 10_000n;
  assert.deepEqual(q.exempt, { protocolBps: 95n, netLamports: 493_827_159n, protocolFee: 4_691_359n, creatorFee: 1_481_482n });
  assert.deepEqual(q.taxed, { protocolBps: 595n, netLamports: 470_588_235n, protocolFee: 28_000_000n, creatorFee: 1_411_765n });
  assert.equal(leftOnCurve(q.exempt.protocolFee), BigInt(P.curveProtocolFeesUnswept));
  assert.equal(leftOnCurve(q.taxed.protocolFee), BigInt(W.curveProtocolFeesUnswept));
  assert.equal(q.extraLamports, 23_308_641n);

  // The gross basis (fee = spend * bps / 10000) does not: 500_000_000 * 595 / 10000 = 29_750_000.
  assert.notEqual((500_000_000n * 595n) / 10_000n, q.taxed.protocolFee);
});

test("block0BuyFees: a zero rate costs nothing extra; inputs are checked", () => {
  const q = block0BuyFees({ block0Bps: 0n, protocolBps: 95n, creatorBps: 30n, lamports: 500_000_000n });
  assert.deepEqual(q.taxed, q.exempt);
  assert.equal(q.extraLamports, 0n);
  const zero = block0BuyFees({ block0Bps: 500n, protocolBps: 95n, lamports: 0n });
  assert.deepEqual(zero, { exempt: { protocolBps: 95n, netLamports: 0n, protocolFee: 0n, creatorFee: 0n }, taxed: { protocolBps: 595n, netLamports: 0n, protocolFee: 0n, creatorFee: 0n }, extraLamports: 0n });
  for (const lamports of [1n, 2n, 99n, 12_345n, 1_000_000_007n]) {
    const x = block0BuyFees({ block0Bps: 10_000n, protocolBps: 95n, creatorBps: 30n, lpBps: 0n, lamports });
    for (const s of [x.exempt, x.taxed]) {
      assert.ok(s.netLamports >= 0n && s.netLamports + s.protocolFee + s.creatorFee <= lamports, `fees never exceed the spend (${lamports})`);
    }
    assert.ok(x.extraLamports >= 0n);
  }
  assert.throws(() => block0BuyFees({ block0Bps: 10_001n, protocolBps: 95n, lamports: 1n }), /0 to 10000/);
  assert.throws(() => block0BuyFees({ block0Bps: -1n, protocolBps: 95n, lamports: 1n }), /0 to 10000/);
  assert.throws(() => block0BuyFees({ block0Bps: 0n, protocolBps: 95n, lamports: -1n }), /negative/);
  assert.throws(() => block0BuyFees({ block0Bps: 0n, protocolBps: -1n, lamports: 1n }), /negative/);
});

test("describeBlock0: plain data, no copy", () => {
  assert.deepEqual(describeBlock0(500n), { bps: 500n, percent: "5", active: true, devBuyExempt: true, ownWalletBuyExempt: false });
  assert.deepEqual(describeBlock0(0n), { bps: 0n, percent: "0", active: false, devBuyExempt: true, ownWalletBuyExempt: false });
  assert.equal(describeBlock0(125n).percent, "1.25");
  assert.equal(describeBlock0(50n).percent, "0.5");
  assert.equal(describeBlock0(5n).percent, "0.05");
  assert.equal(describeBlock0(10_000n).percent, "100");
  assert.throws(() => describeBlock0(10_001n), /0 to 10000/);
});
