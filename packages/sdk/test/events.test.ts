import { test } from "node:test";
import assert from "node:assert/strict";
import { BorshCoder, type Idl } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair } from "@solana/web3.js";
import { BOP_VAULT_IDL_JSON, FORFEIT_REASON, VAULT_EVENT_NAMES, VAULT_V3_EVENT_NAMES, bopVaultIdl, eventDataToJson, feesCollectedIdentity, parseVaultEvents } from "../src/index.js";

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

test("version 3: every event of PLAN 4.6 is decoded, and FeesCollected still adds up", () => {
  const programId = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const idl = bopVaultIdl(programId) as unknown as { events: { name: string; discriminator: number[] }[] };
  const coder = new BorshCoder(idl as unknown as Idl);
  const encode = (name: string, data: Record<string, unknown>) => {
    const e = idl.events.find((x) => x.name === name);
    assert.ok(e, `the IDL has no event ${name}: the program and this build disagree`);
    return `Program data: ${Buffer.concat([Buffer.from(e.discriminator), coder.types.encode(name, data)]).toString("base64")}`;
  };

  // the ten names version 3 adds are all in the IDL-derived list
  for (const name of VAULT_V3_EVENT_NAMES) assert.ok(VAULT_EVENT_NAMES.includes(name), `${name} is missing from VAULT_EVENT_NAMES`);
  assert.equal(new Set(VAULT_EVENT_NAMES).size, VAULT_EVENT_NAMES.length, "no name appears twice");

  const heldShare = Keypair.generate().publicKey;
  const claimKey = Keypair.generate().publicKey;
  const wallet = Keypair.generate().publicKey;
  const logs = [
    `Program ${programId.toBase58()} invoke [1]`,
    encode("StalledRewardsReleased", { mint, amount: new BN(7), due_since: new BN(1_000), stall_secs: 1_209_600 }),
    encode("StalledDevTokensBurned", { mint, milestone_index: 2, tokens: new BN(500) }),
    encode("TrialStarted", { mint, end_ts: new BN(2_000), commit_by_ts: new BN(3_000) }),
    encode("TrialCommitted", { mint, released: new BN(9), team_len: 2, at: new BN(2_500) }),
    encode("TrialForfeited", { mint, amount: new BN(11), reason: FORFEIT_REASON.lapsed, at: new BN(3_001) }),
    encode("DevVestingStarted", { mint, start_ts: new BN(4_000), cliff_end_ts: new BN(4_100), vest_end_ts: new BN(4_500) }),
    encode("HeldShareRegistered", { mint, slot: 1, held_share: heldShare, claim_key: claimKey, deadline_ts: new BN(5_000) }),
    encode("HeldShareClaimed", { mint, slot: 1, wallet }),
    encode("HeldShareExpired", { mint, slot: 1, moved: new BN(13) }),
    encode("HeldShareClosed", { mint, slot: 1 }),
    `Program ${programId.toBase58()} success`,
  ];
  const events = parseVaultEvents(programId, logs);
  assert.deepEqual(events.map((e) => e.name), [...VAULT_V3_EVENT_NAMES]);
  const by = (n: string) => events.find((e) => e.name === n)!.data as Record<string, any>;
  assert.deepEqual([by("StalledRewardsReleased").amount, by("StalledRewardsReleased").dueSince, by("StalledRewardsReleased").stallSecs], [7n, 1_000n, 1_209_600]);
  assert.deepEqual([by("StalledDevTokensBurned").milestoneIndex, by("StalledDevTokensBurned").tokens], [2, 500n]);
  assert.deepEqual([by("TrialStarted").endTs, by("TrialStarted").commitByTs], [2_000n, 3_000n]);
  assert.deepEqual([by("TrialForfeited").amount, by("TrialForfeited").reason], [11n, FORFEIT_REASON.lapsed]);
  assert.ok(by("HeldShareRegistered").heldShare.equals(heldShare) && by("HeldShareRegistered").claimKey.equals(claimKey));
  assert.equal(String(by("HeldShareRegistered").deadlineTs), "5000");
  assert.ok(by("HeldShareClaimed").wallet.equals(wallet));
  assert.deepEqual([by("HeldShareExpired").slot, by("HeldShareExpired").moved], [1, 13n]);
  assert.deepEqual(by("HeldShareClosed").slot, 1);

  // FeesCollected: the two appended fields, and the identity of PLAN 4.6
  const parts = { to_platform: 100n, to_buyback: 200n, to_holders: 300n, to_creator: 400n, to_reserve: 50n, reserve_to_buyback: 25n, to_trial_escrow: 60n, creator_redirected: 70n };
  const amount = Object.values(parts).reduce((a, b) => a + b, 0n);
  const fees = encode("FeesCollected", {
    mint,
    quote_mint: mint,
    amount: new BN(amount.toString()),
    ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, new BN(v.toString())])),
    dust: new BN(3),
    phase: 1,
    pump_called: true,
    via_pump_cpi: true,
    via_amm_cpi: false,
    curve_complete: false,
  });
  const fc = parseVaultEvents(programId, [`Program ${programId.toBase58()} invoke [1]`, fees, `Program ${programId.toBase58()} success`])[0]!;
  assert.deepEqual([fc.data.toTrialEscrow, fc.data.creatorRedirected], [60n, 70n]);
  const id = feesCollectedIdentity(fc.data);
  assert.deepEqual([id.amount, id.sum, id.ok], [amount, amount, true]);
  // a version 2 event (no appended fields at all) still adds up, since they read as 0
  assert.equal(feesCollectedIdentity({ amount: 300n, toPlatform: 100n, toBuyback: 200n }).ok, true);
  assert.equal(feesCollectedIdentity({ amount: 301n, toPlatform: 100n, toBuyback: 200n }).ok, false, "a part that does not add up is caught");
});

test("version 3: the widened events carry their new fields", () => {
  const programId = Keypair.generate().publicKey;
  const idl = bopVaultIdl(programId) as unknown as { events: { name: string; fields?: { name: string }[] }[] };
  const json = BOP_VAULT_IDL_JSON as { types: { name: string; type: { fields?: { name: string }[] } }[] };
  const fieldsOf = (name: string) => (json.types.find((t) => t.name === name)?.type.fields ?? []).map((f) => f.name);
  assert.ok(idl.events.length === VAULT_EVENT_NAMES.length);
  // PLAN 4.6: the three widened events and the two appended FeesCollected fields
  assert.deepEqual(fieldsOf("FeesCollected").slice(-2), ["to_trial_escrow", "creator_redirected"]);
  assert.deepEqual(fieldsOf("VaultInitialized").slice(-4), ["rewards_stall_secs", "sniper_window_slots", "dev_vest_start", "trial_secs"]);
  assert.deepEqual(fieldsOf("RulesUpdated").slice(-1), ["rewards_stall_secs"]);
  assert.deepEqual(fieldsOf("DevBuyExecuted").slice(-1), ["vest_start"]);
});
