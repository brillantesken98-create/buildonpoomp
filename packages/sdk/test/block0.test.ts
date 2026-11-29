import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BN from "bn.js";
import { type Connection, Keypair, PublicKey } from "@solana/web3.js";
import { BorshCoder } from "@coral-xyz/anchor";
import { TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PUMP_SDK, getBuyV3TokenAmountFromQuoteAmount, newBondingCurve } from "@pump-fun/pump-sdk";
import {
  PUMP_FIELDS,
  PUMP_PROGRAM_ID,
  block0Applies,
  block0AppliesAtLaunch,
  block0BuyFees,
  bondingCurvePda,
  decodeBlock0TaxBps,
  decodeCurveBlock0,
  describeBlock0,
  getBlock0Tax,
  getTradeState,
  inboxPda,
  pumpFeeConfigPda,
  pumpGlobalPda,
  quoteBuy,
  quoteSell,
  withBlock0,
} from "../src/index.js";

const sdkDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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

// ---- U5 (P0.4): the first-slot fee inside a wallet quote --------------------
// The quotes below go through pump.fun's own quote code with a fee config and
// Global whose protocol rate carries the fee, and they are checked against what
// the real program did on the local mainnet snapshot at 500 bps
// (scripts/spike/results/06-block0-tax-500bps.json, cases P and W).


const FEE_CONFIG_KEY = "8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt";
const accountFile = (key: string) => path.join(spike, `fixtures/mainnet/accounts/${key}.json`);
const fixture = (key: string) => {
  const j = JSON.parse(fs.readFileSync(accountFile(key), "utf8"));
  return { data: Buffer.from(j.account.data[0], "base64"), owner: new PublicKey(j.account.owner), lamports: j.account.lamports, executable: false, rentEpoch: 0 };
};
const haveFixtures = () => fs.existsSync(accountFile(GLOBAL)) && fs.existsSync(accountFile(FEE_CONFIG_KEY));

/** A coder over the vendored official IDL, so a fixture account is encoded exactly as pump.fun's program would write it. */
const vendoredCoder = (file: string, names: string[]) => {
  const idl = JSON.parse(fs.readFileSync(path.join(sdkDir, "idl/pump", file), "utf8"));
  return new BorshCoder({
    address: idl.address,
    metadata: { name: idl.metadata.name, version: "0.0.0", spec: "0.1.0" },
    instructions: [],
    accounts: idl.accounts.filter((a: { name: string }) => names.includes(a.name)),
    events: [],
    types: idl.types.filter((t: { name: string }) => names.includes(t.name) || ["Fees", "FeeTier"].includes(t.name)),
  });
};

const programId = Keypair.generate().publicKey;
const coinMint = Keypair.generate().publicKey;
const inbox = inboxPda(programId, coinMint);
const curveKey = bondingCurvePda(coinMint);
const trader = Keypair.generate().publicKey;
const CREATION_SLOT = 1_000n;
const FRESH = { virtualToken: 1_073_000_000_000_000n, virtualQuote: 30_000_000_000n, realToken: 793_100_000_000_000n, supply: 1_000_000_000_000_000n };

async function curveAccount(over: Record<string, unknown> = {}): Promise<Buffer> {
  const encoded = await vendoredCoder("pump.json", ["BondingCurve"]).accounts.encode("BondingCurve", {
    virtual_token_reserves: new BN(FRESH.virtualToken.toString()),
    virtual_quote_reserves: new BN(FRESH.virtualQuote.toString()),
    real_token_reserves: new BN(FRESH.realToken.toString()),
    real_quote_reserves: new BN(0),
    token_total_supply: new BN(FRESH.supply.toString()),
    complete: false,
    creator: inbox,
    is_mayhem_mode: false,
    is_cashback_coin: false,
    quote_mint: PublicKey.default,
    creator_fee_bps: new BN(0),
    can_edit_creator_fee: false,
    is_holder_reward: false,
    creator_fee: new BN(0),
    protocol_fees: new BN(0),
    depth: 0,
    initial_virtual_quote_reserves: new BN(FRESH.virtualQuote.toString()),
    created_at_slot: new BN(CREATION_SLOT.toString()),
    tax_exempt_creator: inbox,
    ...over,
  });
  return Buffer.from(encoded);
}

const mintAccount = (supply: bigint) => {
  const d = Buffer.alloc(82);
  d.writeUInt32LE(1, 0);
  d.writeBigUInt64LE(supply, 36);
  d[44] = 6;
  d[45] = 1;
  return d;
};
const tokenAccount = (amount: bigint) => {
  const d = Buffer.alloc(165);
  d.writeBigUInt64LE(amount, 64);
  return d;
};

/** A read-only connection over a handful of accounts. It has no way to send anything. */
async function fakeCluster(opts: { block0Bps?: number; slot: number; supply?: bigint; feeConfig?: Buffer } = { slot: 5_000 }) {
  const token2022 = TOKEN_2022_PROGRAM_ID;
  const global = Buffer.from(fixture(GLOBAL).data);
  if (opts.block0Bps !== undefined) global.writeBigUInt64LE(BigInt(opts.block0Bps), PUMP_FIELDS.global.block0_tax_bps.offset);
  const owned = (data: Buffer, owner: PublicKey) => ({ data, owner, lamports: 1, executable: false, rentEpoch: 0 });
  const rows = new Map<string, ReturnType<typeof owned>>();
  rows.set(pumpGlobalPda().toBase58(), owned(global, PUMP_PROGRAM_ID));
  rows.set(pumpFeeConfigPda(PUMP_PROGRAM_ID).toBase58(), owned(opts.feeConfig ?? fixture(FEE_CONFIG_KEY).data, fixture(FEE_CONFIG_KEY).owner));
  rows.set(curveKey.toBase58(), owned(await curveAccount(), PUMP_PROGRAM_ID));
  rows.set(coinMint.toBase58(), owned(mintAccount(opts.supply ?? FRESH.supply), token2022));
  rows.set(getAssociatedTokenAddressSync(coinMint, curveKey, true, token2022).toBase58(), owned(tokenAccount(FRESH.supply), token2022));
  const get = (k: PublicKey) => rows.get(k.toBase58()) ?? null;
  let slots = 0;
  const conn = {
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => ({ context: { slot: opts.slot }, value: keys.map(get) }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map(get),
    getSlot: async () => {
      slots++;
      return opts.slot;
    },
  };
  return { conn: conn as unknown as Connection, slotReads: () => slots };
}

test("withBlock0 raises only the protocol rate, and leaves an unset exotic schedule alone", (t) => {
  if (!haveFixtures()) return t.skip("mainnet snapshot not present");
  const feeConfig = PUMP_SDK.decodeFeeConfig(fixture(FEE_CONFIG_KEY));
  const global = PUMP_SDK.decodeGlobal(fixture(GLOBAL));
  const taxed = withBlock0(feeConfig, global, 500n);
  assert.equal(taxed.global.feeBasisPoints.toString(), global.feeBasisPoints.addn(500).toString());
  for (const [i, tier] of taxed.feeConfig.feeTiers.entries()) {
    const was = feeConfig.feeTiers[i]!;
    assert.equal(tier.fees.protocolFeeBps.toString(), was.fees.protocolFeeBps.addn(500).toString());
    assert.equal(tier.fees.creatorFeeBps.toString(), was.fees.creatorFeeBps.toString(), "the creator rate is untouched");
    assert.equal(tier.fees.lpFeeBps.toString(), was.fees.lpFeeBps.toString(), "the liquidity rate is untouched");
    assert.equal(tier.marketCapLamportsThreshold.toString(), was.marketCapLamportsThreshold.toString());
  }
  assert.equal(taxed.feeConfig.flatFees.protocolFeeBps.toString(), feeConfig.flatFees.protocolFeeBps.addn(500).toString());
  // neither input is mutated
  assert.equal(feeConfig.feeTiers[0]!.fees.protocolFeeBps.toString(), "95");
  assert.equal(global.feeBasisPoints.toString(), "95");
  // a rate of 0 hands back the very same objects, so a quote off the hot path is bit-identical
  const same = withBlock0(feeConfig, global, 0n);
  assert.equal(same.feeConfig, feeConfig);
  assert.equal(same.global, global);
  // an all-zero exotic schedule means "unset" to pump.fun: raising it would
  // change which schedule a custom pair pays, so it stays at zero
  const zeroExotic = { ...feeConfig, exoticFlatFees: { lpFeeBps: new BN(0), protocolFeeBps: new BN(0), creatorFeeBps: new BN(0) } };
  const r = withBlock0(zeroExotic, global, 500n);
  assert.equal(r.feeConfig.exoticFlatFees.protocolFeeBps.toString(), "0");
  assert.throws(() => withBlock0(feeConfig, global, 10_001n), /0 to 10000/);
  assert.throws(() => withBlock0(feeConfig, global, -1n), /0 to 10000/);
  assert.deepEqual(withBlock0(null, global, 500n).feeConfig, null, "a cluster with no fee config still gets the raised fallback rate");
});

test("withBlock0 reproduces the measured 500 bps buy, through pump.fun's own quote code", (t) => {
  if (!haveFixtures() || !fs.existsSync(resultFile)) return t.skip("mainnet snapshot or spike result not present");
  const spikeResult = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  const global = PUMP_SDK.decodeGlobal(fixture(GLOBAL));
  const feeConfig = PUMP_SDK.decodeFeeConfig(fixture(FEE_CONFIG_KEY));
  const curve = { ...newBondingCurve(global, PublicKey.default, null, undefined, false), creator: inbox };
  const supply = new BN(FRESH.supply.toString());
  const tokens = (g: typeof global, f: typeof feeConfig) =>
    getBuyV3TokenAmountFromQuoteAmount({ global: g, feeConfig: f, mintSupply: supply, bondingCurve: curve, amount: new BN(spikeResult.devBuyLamports), curveBaseTokenBalance: supply }).toString();
  // P (the vault's own dev buy: the exempt creator) and W (any other wallet in the creation slot)
  assert.equal(tokens(global, feeConfig), spikeResult.cases.P_pda_creator_pda_buyer.tokensReceived);
  const taxed = withBlock0(feeConfig, global, BigInt(spikeResult.block0TaxBps));
  assert.equal(tokens(taxed.global, taxed.feeConfig), spikeResult.cases.W_pda_creator_wallet_buyer.tokensReceived);
  assert.equal(spikeResult.block0TaxBps, "500");
});

test("getTradeState and the quotes carry the first-slot fee, only where pump.fun charges it", async (t) => {
  if (!haveFixtures()) return t.skip("mainnet snapshot not present");
  const spend = 500_000_000n;
  // 1. no rate set: no extra read of the slot, no fee in the quote
  const off = await fakeCluster({ slot: 5_000 });
  const plain = await getTradeState(off.conn, coinMint, trader);
  assert.equal(plain.venue, "curve");
  assert.deepEqual(plain.fees, { protocolBps: 95n, creatorBps: 30n, lpBps: 0n, totalBps: 125n });
  assert.equal(plain.block0?.bps, 0n);
  assert.equal(plain.block0?.applies, false);
  assert.equal(plain.block0?.createdAtSlot, CREATION_SLOT);
  assert.ok(plain.block0?.exemptCreator.equals(inbox));
  assert.equal(off.slotReads(), 0, "with the fee switched off the slot is never read");
  const plainBuy = quoteBuy(plain, spend);
  assert.equal(plainBuy.feeBlock0, 0n);

  // 2. 500 bps, in the creation slot, a wallet that is not the coin's creator
  const taxed = await fakeCluster({ block0Bps: 500, slot: Number(CREATION_SLOT) });
  const hot = await getTradeState(taxed.conn, coinMint, trader);
  assert.equal(hot.block0?.applies, true);
  assert.deepEqual(hot.fees, { protocolBps: 595n, creatorBps: 30n, lpBps: 0n, totalBps: 625n }, "the rate is inside the protocol rate");
  assert.equal(taxed.slotReads(), 1);
  const hotBuy = quoteBuy(hot, spend);
  assert.equal(hotBuy.tokensOut, 16_571_428_526_560n, "the measured taxed amount (spike 06, case W)");
  assert.ok(hotBuy.feeBlock0 > 0n && hotBuy.feeBlock0 < hotBuy.feeProtocol, "the first-slot fee is part of the protocol fee");
  assert.ok(hotBuy.tokensOut < plainBuy.tokensOut);
  // min_tokens_out is computed from the taxed amount, so a taxed trade cannot
  // fill worse than the pop-up showed
  assert.ok(hotBuy.minTokensOut < hotBuy.tokensOut && hotBuy.minTokensOut < plainBuy.minTokensOut);
  const hotSell = quoteSell(hot, 1_000_000_000_000n);
  assert.ok(hotSell.feeBlock0 > 0n, "pump.fun charges the fee on a sell in that slot too");

  // 3. the same slot, but the vault's locked dev buy (user = the inbox, the exempt creator)
  const devBuy = await getTradeState(taxed.conn, coinMint, inbox);
  assert.equal(devBuy.block0?.applies, false);
  assert.deepEqual(devBuy.fees, plain.fees);
  assert.equal(quoteBuy(devBuy, spend).tokensOut, plainBuy.tokensOut, "the dev buy never pays it");
  assert.equal(quoteBuy(devBuy, spend).feeBlock0, 0n);

  // 4. one slot later nobody pays it
  const later = await fakeCluster({ block0Bps: 500, slot: Number(CREATION_SLOT) + 1 });
  const cold = await getTradeState(later.conn, coinMint, trader);
  assert.equal(cold.block0?.applies, false);
  assert.equal(quoteBuy(cold, spend).tokensOut, plainBuy.tokensOut);

  // 5. a quote for a trade sent inside the launch transaction itself: no slot
  // read, and with no wallet named the fee is shown rather than hidden
  const assumed = await fakeCluster({ block0Bps: 500, slot: 9_999_999 });
  const atLaunch = await getTradeState(assumed.conn, coinMint, undefined, { assumeCreationSlot: true });
  assert.equal(atLaunch.block0?.applies, true);
  assert.equal(assumed.slotReads(), 0);
  assert.equal(quoteBuy(atLaunch, spend).tokensOut, hotBuy.tokensOut);
});
