import { test } from "node:test";
import assert from "node:assert/strict";
import { BorshCoder, type Idl } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair } from "@solana/web3.js";
import { bopVaultIdl, eventDataToJson, parseVaultEvents } from "../src/index.js";

test("parseVaultEvents: camelCase fields, bigint amounts, only this program's events", () => {
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  // what `emit!` logs: the event's 8-byte discriminator followed by its borsh-encoded fields
  const idl = bopVaultIdl(programId) as unknown as { events: { name: string; discriminator: number[] }[] };
  const coder = new BorshCoder(idl as unknown as Idl);
  const encode = (name: string, data: Record<string, unknown>) => {
    const disc = Buffer.from(idl.events.find((e) => e.name === name)!.discriminator);
    return `Program data: ${Buffer.concat([disc, coder.types.encode(name, data)]).toString("base64")}`;
  };
  const burned = encode("BuybackBurned", {
    mint,
    quote_spent: new BN("150000000"),
    tokens_bought: new BN("18446744073709551615"),
    tokens_burned: new BN(7),
    min_tokens_out: new BN(5),
    buyback_left: new BN(1),
    rent_paid_by_cranker: new BN(0),
    on_amm: true,
    impact_cap_centi_bps: new BN(4750),
  });
  const posted = encode("RewardsEpochPosted", {
    mint,
    epoch: mint,
    epoch_id: new BN(3),
    merkle_root: Array.from({ length: 32 }, (_, i) => i),
    total_amount: new BN(9),
    num_leaves: 2,
    claim_start: new BN(100),
    expires_at: new BN(200),
    min_leaf_amount: new BN(890880),
    commitment: Array.from({ length: 32 }, () => 7),
    weighting: 1,
    asset: 0,
  });
  // version 2: an event with nested structs and a list (the two splits, the team)
  const w1 = Keypair.generate().publicKey;
  const split = (b: number) => ({ buyback_bps: b, holders_bps: 3000, creator_bps: 2000, reserve_bps: 5000 - b });
  const rules = encode("RulesUpdated", {
    mint,
    creator_wallet: w1,
    splits: [split(3000), split(2000)],
    team: [{ wallet: w1, bps: 6000 }, { wallet: mint, bps: 4000 }],
    buyback_max_spend: new BN(5),
    buyback_min_interval_secs: new BN(60),
    buyback_max_slippage_bps: 300,
    loyalty_mode: 1,
    loyalty_boost_bps: 5000,
    loyalty_lookback_secs: new BN(86400),
    min_eligible_balance: new BN("10000000000"),
    reserve_deadline_ts: new BN(0),
    locked: true,
  });
  const logs = [`Program ${programId.toBase58()} invoke [1]`, "Program log: Instruction: BuybackAndBurn", burned, posted, rules, `Program ${programId.toBase58()} success`];
  const events = parseVaultEvents(programId, logs);
  assert.deepEqual(events.map((e) => [e.name, e.index]), [["BuybackBurned", 0], ["RewardsEpochPosted", 1], ["RulesUpdated", 2]]);
  const b = events[0]!.data;
  assert.deepEqual([b.quoteSpent, b.tokensBought, b.tokensBurned, b.onAmm, b.impactCapCentiBps], [150_000_000n, 18_446_744_073_709_551_615n, 7n, true, 4750n]);
  const r = events[2]!.data as any;
  assert.deepEqual(r.splits, [{ buybackBps: 3000, holdersBps: 3000, creatorBps: 2000, reserveBps: 2000 }, { buybackBps: 2000, holdersBps: 3000, creatorBps: 2000, reserveBps: 3000 }]);
  assert.ok(r.team.length === 2 && r.team[0].wallet.equals(w1) && r.team[1].bps === 4000 && r.minEligibleBalance === 10_000_000_000n);
  const rj = eventDataToJson(events[2]!.data) as any;
  assert.deepEqual([rj.team[0], rj.splits[1].reserveBps, rj.minEligibleBalance, rj.locked], [{ wallet: w1.toBase58(), bps: 6000 }, 3000, "10000000000", true], "nested values are JSON-safe too");
  assert.ok(mint.equals(b.mint as never));
  const json = eventDataToJson(events[1]!.data);
  assert.deepEqual([json.epochId, json.numLeaves, json.claimStart, json.mint, json.totalAmount, json.weighting, json.asset], ["3", 2, "100", mint.toBase58(), "9", 1, 0]);
  assert.equal(json.commitment, "07".repeat(32));
  assert.equal(json.merkleRoot, "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
  // the same bytes logged by another program are not this program's events
  const other = Keypair.generate().publicKey;
  assert.deepEqual(parseVaultEvents(programId, [`Program ${other.toBase58()} invoke [1]`, burned, `Program ${other.toBase58()} success`]), []);
  assert.deepEqual(parseVaultEvents(programId, []), []);
});
