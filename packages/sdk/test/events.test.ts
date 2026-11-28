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
    lamports_spent: new BN("150000000"),
    tokens_bought: new BN("18446744073709551615"),
    tokens_burned: new BN(7),
    min_tokens_out: new BN(5),
    buyback_lamports_left: new BN(1),
    rent_paid_by_cranker: new BN(0),
    on_amm: true,
  });
  const posted = encode("RewardsEpochPosted", {
    mint,
    epoch: mint,
    epoch_id: new BN(3),
    merkle_root: Array.from({ length: 32 }, (_, i) => i),
    total_lamports: new BN(9),
    num_leaves: 2,
    claim_start: new BN(100),
    expires_at: new BN(200),
    min_leaf_lamports: new BN(890880),
  });
  const logs = [`Program ${programId.toBase58()} invoke [1]`, "Program log: Instruction: BuybackAndBurn", burned, posted, `Program ${programId.toBase58()} success`];
  const events = parseVaultEvents(programId, logs);
  assert.deepEqual(events.map((e) => [e.name, e.index]), [["BuybackBurned", 0], ["RewardsEpochPosted", 1]]);
  const b = events[0]!.data;
  assert.deepEqual([b.lamportsSpent, b.tokensBought, b.tokensBurned, b.onAmm], [150_000_000n, 18_446_744_073_709_551_615n, 7n, true]);
  assert.ok(mint.equals(b.mint as never));
  const json = eventDataToJson(events[1]!.data);
  assert.deepEqual([json.epochId, json.numLeaves, json.claimStart, json.mint], ["3", 2, "100", mint.toBase58()]);
  assert.equal(json.merkleRoot, "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
  // the same bytes logged by another program are not this program's events
  const other = Keypair.generate().publicKey;
  assert.deepEqual(parseVaultEvents(programId, [`Program ${other.toBase58()} invoke [1]`, burned, `Program ${other.toBase58()} success`]), []);
  assert.deepEqual(parseVaultEvents(programId, []), []);
});
