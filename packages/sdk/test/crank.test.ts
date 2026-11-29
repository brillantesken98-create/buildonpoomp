// F1: the crank planner's rules, with no chain.
//
//  - claimsFromEpochFile: a proof is only ever taken from the file the epoch
//    account commits to, and only when its leaves give the on-chain root.
//  - decideCollectCranks: the fallback latch waits for the normal route and for
//    the curve's parked fee; pump.fun's documented route is offered only when
//    PumpSwap itself refuses ours; who pays rent on a SOL pool.
//  - the fallback's instructions against the vendored official IDL.
//
// The whole life of a coin driven by `planCranks` alone runs on the local
// validator in tests/crank.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  CRANK_KINDS,
  DEFAULT_CRANK_THRESHOLDS,
  DEFAULT_CRANK_TIMELOCKS,
  LATCH_FALLBACK_SECS,
  MILESTONE_REARM_COOLDOWN_SECS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  SOL_QUOTE,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  TRIAL_COMMIT_WINDOW_SECS,
  USDC_QUOTE,
  ammCreatorVaultAuthorityPda,
  buildCrankTransaction,
  buildRewardTree,
  canonicalJson,
  claimsFromEpochFile,
  collectAmmFallbackInstructions,
  decideCollectCranks,
  epochFileCommitment,
  httpEpochFiles,
  inboxPda,
  leafHash,
  toHex,
  tokenAta,
  verifyRewardProof,
  type CollectRulesInput,
  type CollectSimulation,
  type CrankAction,
  type EpochFile,
  type RewardEpochState,
} from "../src/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const key = () => Keypair.generate().publicKey;

test("the kinds are the 23 of the plan, each once", () => {
  const plan = "activate, collect, collect_amm, collect_amm_fallback, unwrap_quote, note_completion, latch_graduation, migrate, check_binding, release_reserve, buyback, buyback_amm, pay_team_member, pay_platform, release_dev_tokens, observe_market, fire_milestone, claim, expire_epoch, release_stalled_rewards, burn_stalled_dev_tokens, settle_trial, expire_held_share".split(", ");
  assert.equal(plan.length, 23);
  assert.deepEqual([...CRANK_KINDS].sort(), [...plan].sort());
  assert.equal(new Set(CRANK_KINDS).size, CRANK_KINDS.length);
  // the latching collect is always listed before either fallback, and collecting before spending
  const at = (k: string) => CRANK_KINDS.indexOf(k as (typeof CRANK_KINDS)[number]);
  assert.ok(at("collect") < at("note_completion") && at("note_completion") < at("latch_graduation"));
  assert.ok(at("collect_amm") < at("collect_amm_fallback"));
  assert.ok(at("collect") < at("buyback") && at("collect_amm") < at("buyback_amm"));
});

test("defaults: the keeper's thresholds and the production waiting periods", () => {
  assert.deepEqual({ ...DEFAULT_CRANK_THRESHOLDS }, { minCollect: 5_000_000n, minPayout: 10_000_000n, slippageBps: 1_000, maxClaims: 10, tokenQuoteDivisor: 3_000n });
  assert.deepEqual({ ...DEFAULT_CRANK_TIMELOCKS }, { latchFallbackSecs: LATCH_FALLBACK_SECS, rearmCooldownSecs: MILESTONE_REARM_COOLDOWN_SECS, trialCommitWindowSecs: TRIAL_COMMIT_WINDOW_SECS });
});

// ---- claimsFromEpochFile -----------------------------------------------------------------
function round(n = 5, over: Partial<EpochFile> = {}) {
  const address = key();
  const vault = key();
  const leaves = Array.from({ length: n }, (_x, index) => ({ index, holder: key(), amount: BigInt(1_000 * (n - index)) }));
  const tree = buildRewardTree(address, leaves);
  const file: EpochFile = {
    version: 1,
    programId: key().toBase58(),
    mint: key().toBase58(),
    vault: vault.toBase58(),
    epoch: address.toBase58(),
    epochId: "3",
    asset: 0,
    quoteMint: SOL_QUOTE.mint.toBase58(),
    loyaltyMode: 0,
    loyaltyBoostBps: 0,
    loyaltyLookbackSecs: "0",
    minEligibleBalance: "0",
    bucket: "15000",
    minLeaf: "1",
    milestoneIndex: null,
    windowStartSlot: null,
    periods: [],
    excludedOwners: [],
    excludedTokenAccounts: [],
    samples: [],
    window: [],
    lookback: [],
    accrualsBefore: {},
    weights: [],
    leaves: leaves.map((l) => ({ index: l.index, holder: l.holder.toBase58(), amount: l.amount.toString() })),
    merkleRoot: toHex(tree.root),
    ...over,
  };
  const text = canonicalJson(file);
  const epoch = (t: string = text, claimed: number[] = []): RewardEpochState => {
    const bitmap = new Uint8Array(Math.ceil(n / 8));
    for (const i of claimed) bitmap[i >> 3]! |= 1 << (i & 7);
    return {
      address,
      vault,
      epochId: 3n,
      asset: 0,
      merkleRoot: tree.root,
      totalAmount: leaves.reduce((s, l) => s + l.amount, 0n),
      claimedAmount: 0n,
      numLeaves: n,
      claimedCount: claimed.length,
      postedAt: 1n,
      claimStart: 2n,
      expiresAt: 3n,
      minLeafAmount: 1n,
      payer: key(),
      commitment: epochFileCommitment(t),
      weighting: 0,
      milestoneIndex: 0,
      claimedBitmap: bitmap,
    };
  };
  return { address, leaves, tree, file, text, epoch };
}

test("claimsFromEpochFile: the committed file gives every open leaf with a proof the program would accept", () => {
  const r = round(5);
  const claims = claimsFromEpochFile(r.text, r.epoch());
  assert.equal(claims.length, 5);
  for (const c of claims) {
    const leaf = r.leaves[c.index]!;
    assert.equal(c.holder.toBase58(), leaf.holder.toBase58());
    assert.equal(c.amount, leaf.amount);
    assert.ok(verifyRewardProof(c.proof, r.tree.root, leafHash(r.address, leaf)), `leaf ${c.index} proves against the on-chain root`);
  }
  // one leaf: the tree is the leaf and the proof is empty
  const one = round(1);
  assert.deepEqual(claimsFromEpochFile(one.text, one.epoch()).map((c) => c.proof.length), [0]);
});

test("claimsFromEpochFile: leaves the chain marks as claimed are left out", () => {
  const r = round(11);
  const claims = claimsFromEpochFile(r.text, r.epoch(r.text, [0, 4, 9]));
  assert.deepEqual(claims.map((c) => c.index), [1, 2, 3, 5, 6, 7, 8, 10]);
  assert.deepEqual(claimsFromEpochFile(r.text, r.epoch(r.text, Array.from({ length: 11 }, (_x, i) => i))), []);
});

test("claimsFromEpochFile: one changed byte is refused, because the hash is no longer the on-chain commitment", () => {
  const r = round(4);
  const onChain = r.epoch();
  const i = r.text.indexOf('"bucket":"15000"');
  assert.ok(i > 0);
  const tampered = r.text.slice(0, i) + '"bucket":"15001"' + r.text.slice(i + 16);
  assert.equal(tampered.length, r.text.length);
  assert.throws(() => claimsFromEpochFile(tampered, onChain), /on-chain commitment/);
  // a mirror that pays one holder more: same refusal, before any proof is built
  const greedy = r.text.replace(`"amount":"${r.leaves[2]!.amount}"`, `"amount":"${r.leaves[2]!.amount + 1n}"`);
  assert.notEqual(greedy, r.text);
  assert.throws(() => claimsFromEpochFile(greedy, onChain), /on-chain commitment/);
  assert.throws(() => claimsFromEpochFile(r.text + " ", onChain), /on-chain commitment/);
});

test("claimsFromEpochFile: a committed file whose leaves do not give the on-chain root is refused", () => {
  const r = round(4);
  // the file the operator committed to lists another amount than the tree it posted
  const lying: EpochFile = { ...r.file, leaves: r.file.leaves.map((l) => (l.index === 1 ? { ...l, amount: "999999" } : l)) };
  const text = canonicalJson(lying);
  assert.throws(() => claimsFromEpochFile(text, r.epoch(text)), /on-chain merkle root/);
  // a leaf moved to another wallet
  const moved: EpochFile = { ...r.file, leaves: r.file.leaves.map((l) => (l.index === 0 ? { ...l, holder: key().toBase58() } : l)) };
  const movedText = canonicalJson(moved);
  assert.throws(() => claimsFromEpochFile(movedText, r.epoch(movedText)), /on-chain merkle root/);
  // the root the FILE prints is never trusted: a file that prints the right root over wrong leaves still fails
  assert.equal(lying.merkleRoot, toHex(r.tree.root));
});

test("claimsFromEpochFile: the leaf hash uses the epoch address read from the chain, never the one the file names", () => {
  const r = round(3);
  const elsewhere: EpochFile = { ...r.file, epoch: key().toBase58() };
  const text = canonicalJson(elsewhere);
  // the leaves still hash to the on-chain root under the on-chain address, so the proofs are good for THIS epoch
  const claims = claimsFromEpochFile(text, r.epoch(text));
  assert.ok(claims.every((c) => verifyRewardProof(c.proof, r.tree.root, leafHash(r.address, r.leaves[c.index]!))));
  // and a file of another round (another address, so another tree) is refused for this one
  const other = round(3);
  assert.throws(() => claimsFromEpochFile(other.text, { ...r.epoch(other.text) }), /on-chain merkle root/);
});

test("claimsFromEpochFile: not JSON, an unknown version, no leaves, a leaf count that differs", () => {
  const r = round(3);
  const garbage = "not json";
  assert.throws(() => claimsFromEpochFile(garbage, r.epoch(garbage)), /not JSON/);
  const v9 = canonicalJson({ ...r.file, version: 9 });
  assert.throws(() => claimsFromEpochFile(v9, r.epoch(v9)), /version this build does not know/);
  const empty = canonicalJson({ ...r.file, leaves: [] });
  assert.throws(() => claimsFromEpochFile(empty, r.epoch(empty)), /no leaves/);
  const short = canonicalJson({ ...r.file, leaves: r.file.leaves.slice(0, 2) });
  assert.throws(() => claimsFromEpochFile(short, r.epoch(short)), /lists 2 leaves, the epoch account 3/);
  // version 2 (the early rule and the reset marker) reads the same way
  const v2 = round(3, { version: 2, resets: [{ kind: "stall_release", signature: "sig" }] });
  assert.equal(claimsFromEpochFile(v2.text, v2.epoch()).length, 3);
});

test("httpEpochFiles: the keeper's path, null when the source does not have the file or cannot be reached", async () => {
  const mint = key();
  const seen: string[] = [];
  const real = globalThis.fetch;
  try {
    globalThis.fetch = (async (url: string) => {
      seen.push(String(url));
      if (String(url).endsWith("/1/7.json")) return new Response("nope", { status: 404 });
      if (String(url).endsWith("/0/8.json")) throw new Error("connection refused");
      if (String(url).endsWith("/0/9.json")) return new Response(JSON.stringify({ cluster: "x", notice: "n", body: '{"version":1,"leaves":[]}' }), { status: 200 });
      return new Response('{"a":1}', { status: 200 });
    }) as typeof fetch;
    const source = httpEpochFiles("http://127.0.0.1:9/keeper///");
    assert.equal(await source(mint, 0, 7n), '{"a":1}');
    assert.equal(await source(mint, 1, 7n), null);
    assert.equal(await source(mint, 0, 8n), null);
    // a mirror that wraps the file (the site's route) hands on the stored text itself
    assert.equal(await source(mint, 0, 9n), '{"version":1,"leaves":[]}');
    assert.deepEqual(seen, [`http://127.0.0.1:9/keeper/epoch-files/${mint.toBase58()}/0/7.json`, `http://127.0.0.1:9/keeper/epoch-files/${mint.toBase58()}/1/7.json`, `http://127.0.0.1:9/keeper/epoch-files/${mint.toBase58()}/0/8.json`, `http://127.0.0.1:9/keeper/epoch-files/${mint.toBase58()}/0/9.json`]);
  } finally {
    globalThis.fetch = real;
  }
});

// ---- decideCollectCranks ------------------------------------------------------------------
const VAULT_ID = key();
const inbox = key();
const ok = (booked: bigint): CollectSimulation => ({ ran: true, ok: true, booked, logs: [] });
const failedIn = (program: PublicKey, code = 0x1770): CollectSimulation => ({
  ran: true,
  ok: false,
  booked: null,
  logs: [`Program ${VAULT_ID.toBase58()} invoke [1]`, `Program ${program.toBase58()} invoke [2]`, `Program ${program.toBase58()} failed: custom program error: 0x${code.toString(16)}`, `Program ${VAULT_ID.toBase58()} failed: custom program error: 0x${code.toString(16)}`],
});
const failedInVault: CollectSimulation = { ran: true, ok: false, booked: null, logs: [`Program ${VAULT_ID.toBase58()} invoke [1]`, `Program ${VAULT_ID.toBase58()} failed: custom program error: 0x1771`] };
const notRun: CollectSimulation = { ran: false, ok: false, booked: null, logs: [] };

type Over = Omit<Partial<CollectRulesInput>, "vault" | "curve" | "pool"> & { vault?: Partial<CollectRulesInput["vault"]>; curve?: Partial<NonNullable<CollectRulesInput["curve"]>> | null; pool?: Partial<NonNullable<CollectRulesInput["pool"]>> | null };
function rules(o: Over = {}): CollectRulesInput {
  return {
    now: 10_000n,
    minCollect: 5_000_000n,
    latchFallbackSecs: 3_600,
    collect: null,
    collectAmm: null,
    ammCreatorVaultAccountExists: true,
    inboxWrappedSol: 0n,
    ...o,
    vault: { active: true, graduated: false, inbox, quote: SOL_QUOTE, completionNotedAt: 0n, ...o.vault },
    curve: o.curve === null ? null : { complete: false, creator: inbox, isHolderReward: false, creatorFeeWaiting: 0n, ...o.curve },
    pool: o.pool === undefined || o.pool === null ? null : { coinCreator: inbox, creatorFeesWaiting: 0n, ...o.pool },
  };
}
const kinds = (i: CollectRulesInput) => decideCollectCranks(i).map((d) => d.kind);

test("collect: offered at the threshold, and always when it is the collect that sets the latch", () => {
  assert.deepEqual(kinds(rules({ collect: ok(4_999_999n) })), []);
  assert.deepEqual(kinds(rules({ collect: ok(5_000_000n) })), ["collect"]);
  assert.equal(decideCollectCranks(rules({ collect: ok(7n * 10n ** 9n) }))[0]!.amount, 7n * 10n ** 9n);
  // curve complete, latch not set: the latching collect goes whatever it books
  assert.deepEqual(kinds(rules({ curve: { complete: true }, collect: ok(0n) })), ["collect"]);
  // after the latch the curve's own bucket still collects, at the threshold again
  assert.deepEqual(kinds(rules({ curve: { complete: true }, vault: { graduated: true }, collect: ok(0n) })), []);
  // an unbound vault enforces nothing and is left alone
  assert.deepEqual(kinds(rules({ vault: { active: false }, collect: ok(10n ** 9n) })), []);
  // a simulation that never reached the program decides nothing
  assert.deepEqual(kinds(rules({ curve: { complete: true }, collect: notRun })), []);
  assert.deepEqual(kinds(rules({ collect: null })), []);
});

test("latch_graduation is never offered while collect simulates fine", () => {
  for (const noted of [0n, 1n, 6_000n]) {
    for (const parked of [0n, 5n]) {
      for (const creator of [inbox, key()]) {
        const got = kinds(rules({ curve: { complete: true, creator, creatorFeeWaiting: parked }, vault: { completionNotedAt: noted }, collect: ok(123n) }));
        assert.deepEqual(got, ["collect"], `noted ${noted}, parked ${parked}`);
      }
    }
  }
});

test("latch_graduation is never offered while the curve holds a parked creator fee of this coin", () => {
  const base = { vault: { completionNotedAt: 1_000n }, collect: failedIn(PUMP_PROGRAM_ID) };
  // the wait is long over (now 10000, noted 1000, wait 3600): only the parked fee stands in the way
  assert.deepEqual(kinds(rules({ ...base, curve: { complete: true, creatorFeeWaiting: 1n } })), []);
  assert.deepEqual(kinds(rules({ ...base, curve: { complete: true, creatorFeeWaiting: 10n ** 12n } })), []);
  assert.deepEqual(kinds(rules({ ...base, curve: { complete: true, creatorFeeWaiting: 0n } })), ["latch_graduation"]);
});

test("the fallback latch: note first, then the wait, and at once on a coin pump.fun took over", () => {
  const failing = failedIn(PUMP_PROGRAM_ID);
  // collect really fails on a complete curve: start the clock
  assert.deepEqual(kinds(rules({ curve: { complete: true }, collect: failing })), ["note_completion"]);
  // noting is allowed while a fee is parked (it only starts the clock)
  assert.deepEqual(kinds(rules({ curve: { complete: true, creatorFeeWaiting: 9n }, collect: failing })), ["note_completion"]);
  // noted, wait not over (now 10000)
  assert.deepEqual(kinds(rules({ curve: { complete: true }, vault: { completionNotedAt: 6_401n }, collect: failing })), []);
  assert.deepEqual(kinds(rules({ curve: { complete: true }, vault: { completionNotedAt: 6_400n }, collect: failing })), ["latch_graduation"]);
  // the test build waits seconds, and the caller says so
  assert.deepEqual(kinds(rules({ curve: { complete: true }, vault: { completionNotedAt: 9_996n }, collect: failing, latchFallbackSecs: 4 })), ["latch_graduation"]);
  // pump.fun pays another creator now: no pump.fun call can work, the latch needs no wait and no note
  assert.deepEqual(kinds(rules({ curve: { complete: true, creator: key() }, collect: failing })), ["latch_graduation"]);
  assert.deepEqual(kinds(rules({ curve: { complete: true, isHolderReward: true }, collect: failing })), ["latch_graduation"]);
  // a fee parked on a curve that pays somebody else is not this coin's, and does not hold the latch
  assert.deepEqual(kinds(rules({ curve: { complete: true, creator: key(), creatorFeeWaiting: 77n }, collect: failing })), ["latch_graduation"]);
  // nothing of the kind before the curve completes, or after the latch
  assert.deepEqual(kinds(rules({ collect: failing })), []);
  assert.deepEqual(kinds(rules({ curve: { complete: true }, vault: { graduated: true }, collect: failing })), []);
});

test("the two latch rules hold over the whole grid", () => {
  const sims = [null, notRun, ok(0n), ok(10n ** 10n), failedIn(PUMP_PROGRAM_ID), failedIn(PUMP_AMM_PROGRAM_ID), failedInVault];
  let cases = 0;
  for (const collect of sims)
    for (const collectAmm of sims)
      for (const complete of [false, true])
        for (const graduated of [false, true])
          for (const creator of [inbox, key()])
            for (const parked of [0n, 1n])
              for (const noted of [0n, 1n, 9_999n])
                for (const pool of [null, {}, { coinCreator: key() }]) {
                  const i = rules({ collect, collectAmm, curve: { complete, creator, creatorFeeWaiting: parked }, vault: { graduated, completionNotedAt: noted }, pool });
                  const got = kinds(i);
                  cases++;
                  if (got.includes("latch_graduation")) {
                    assert.ok(!(collect?.ran && collect.ok), "never while a simulated collect succeeds");
                    assert.ok(!(creator.equals(inbox) && parked > 0n), "never while this coin's fee is parked on the curve");
                    assert.ok(complete && !graduated && collect?.ran === true);
                  }
                  if (got.includes("collect_amm_fallback")) {
                    assert.ok(collectAmm?.ran && !collectAmm.ok && collectAmm.logs.some((l) => l.includes(`${PUMP_AMM_PROGRAM_ID.toBase58()} failed`)), "only on a failure inside PumpSwap");
                    assert.ok(graduated && pool && !("coinCreator" in pool), "only while the pool still names the inbox");
                  }
                  assert.ok(!(got.includes("collect_amm") && got.includes("collect_amm_fallback")));
                  assert.ok(!(got.includes("note_completion") && got.includes("latch_graduation")));
                }
  assert.equal(cases, 7 * 7 * 2 * 2 * 2 * 2 * 3 * 3);
});

test("collect_amm_fallback is offered only when collect_amm fails inside PumpSwap", () => {
  const graduated = { vault: { graduated: true }, curve: { complete: true }, pool: {} };
  // the route PumpSwap documents only for sharing configs is refused by PumpSwap itself
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: failedIn(PUMP_AMM_PROGRAM_ID, 3012) })), ["collect_amm_fallback"]);
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: failedIn(PUMP_AMM_PROGRAM_ID, 6064) })), ["collect_amm_fallback"]);
  // our own check refused it (a wrong account, an unbound vault): the fallback is not a way round that
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: failedInVault })), []);
  // the bonding-curve program refused (its collect at the end of the route): not a PumpSwap error
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: failedIn(PUMP_PROGRAM_ID) })), []);
  // a third program's failure frame, or no logs at all
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: failedIn(key()) })), []);
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: { ran: true, ok: false, booked: null, logs: [] } })), []);
  // it worked, or the simulation never reached the program
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: ok(6_000_000n) })), ["collect_amm"]);
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: notRun })), []);
  // the pool pays somebody else now: PumpSwap's sweep would send the fees there
  assert.deepEqual(kinds(rules({ ...graduated, pool: { coinCreator: key() }, collectAmm: failedIn(PUMP_AMM_PROGRAM_ID) })), []);
  assert.deepEqual(kinds(rules({ ...graduated, pool: { coinCreator: null }, collectAmm: failedIn(PUMP_AMM_PROGRAM_ID) })), []);
  // before the latch, or with no pool, collect_amm does not apply at all
  assert.deepEqual(kinds(rules({ curve: { complete: true }, pool: {}, collectAmm: failedIn(PUMP_AMM_PROGRAM_ID) })), []);
  assert.deepEqual(kinds(rules({ vault: { graduated: true }, curve: { complete: true }, pool: null, collectAmm: failedIn(PUMP_AMM_PROGRAM_ID) })), []);
  // a hostile log line that only mentions PumpSwap opens nothing
  const spoof: CollectSimulation = { ran: true, ok: false, booked: null, logs: [`Program log: Program ${PUMP_AMM_PROGRAM_ID.toBase58()} failed`, `Program ${VAULT_ID.toBase58()} failed: custom program error: 0x1771`] };
  assert.deepEqual(kinds(rules({ ...graduated, collectAmm: spoof })), []);
});

test("collect_amm on a SOL pool: the first sweep's account rent is the sender's, so it waits until it is worth it (E1d)", () => {
  const graduated = { vault: { graduated: true }, curve: { complete: true } };
  const rent = TOKEN_ACCOUNT_RENT_LAMPORTS;
  assert.equal(rent, 2_039_280n);
  const first = { ...graduated, pool: { creatorFeesWaiting: 3_000_000n }, ammCreatorVaultAccountExists: false };
  // above a low threshold but below the rent the sender would give up: skipped
  assert.deepEqual(kinds(rules({ ...first, minCollect: 1_000_000n, collectAmm: ok(rent - 1n) })), []);
  const d = decideCollectCranks(rules({ ...first, minCollect: 1_000_000n, collectAmm: ok(rent) }));
  assert.deepEqual(d.map((x) => [x.kind, x.senderRent, x.amount]), [["collect_amm", rent, rent]]);
  // the default threshold is above the rent, so it alone decides
  assert.deepEqual(kinds(rules({ ...first, collectAmm: ok(4_999_999n) })), []);
  assert.deepEqual(kinds(rules({ ...first, collectAmm: ok(5_000_000n) })), ["collect_amm"]);
  // the account exists (every sweep after the first): the fee only, the threshold only
  const later = decideCollectCranks(rules({ ...graduated, pool: { creatorFeesWaiting: 3_000_000n }, ammCreatorVaultAccountExists: true, minCollect: 1_000_000n, collectAmm: ok(1_000_000n) }));
  assert.deepEqual(later.map((x) => [x.kind, x.senderRent]), [["collect_amm", 0n]]);
  // nothing waiting in the pool: no sweep runs, no account is made
  const dry = decideCollectCranks(rules({ ...graduated, pool: { creatorFeesWaiting: 0n }, ammCreatorVaultAccountExists: false, minCollect: 1_000_000n, collectAmm: ok(1_500_000n) }));
  assert.deepEqual(dry.map((x) => [x.kind, x.senderRent]), [["collect_amm", 0n]]);
  // a token quote: not measured, so no rent is claimed either way
  const usdc = decideCollectCranks(rules({ ...graduated, vault: { graduated: true, quote: USDC_QUOTE }, pool: { creatorFeesWaiting: 9n }, ammCreatorVaultAccountExists: false, minCollect: 10n, collectAmm: ok(10n) }));
  assert.deepEqual(usdc.map((x) => [x.kind, x.senderRent]), [["collect_amm", 0n]]);
});

test("unwrap_quote: wrapped SOL on the inbox's own account, SOL coins only, never ahead of the latch", () => {
  assert.deepEqual(kinds(rules({ inboxWrappedSol: 5_000_000n })), ["unwrap_quote"]);
  assert.deepEqual(kinds(rules({ inboxWrappedSol: 4_999_999n })), []);
  assert.deepEqual(kinds(rules({ inboxWrappedSol: 5_000_000n, vault: { quote: USDC_QUOTE } })), []);
  // complete curve, no latch: the program refuses to book (GraduationNotLatched)
  assert.deepEqual(kinds(rules({ inboxWrappedSol: 5_000_000n, curve: { complete: true } })), []);
  assert.deepEqual(kinds(rules({ inboxWrappedSol: 5_000_000n, curve: { complete: true }, vault: { graduated: true } })), ["unwrap_quote"]);
});

// ---- the fallback's instructions against the vendored official IDL ------------------------
interface IdlIx {
  name: string;
  discriminator: number[];
  accounts: { name: string; writable?: boolean; signer?: boolean }[];
  args: unknown[];
}
const ammIdl = JSON.parse(fs.readFileSync(path.join(root, "idl/pump/pump_amm.json"), "utf8")) as { instructions: IdlIx[] };
const ammIx = (name: string) => ammIdl.instructions.find((i) => i.name === name)!;
// builders make no network call: the connection is never used
const offline = new Connection("http://127.0.0.1:1", "confirmed");

test("collectAmmFallbackInstructions (SOL): PumpSwap sweep, the inbox's wrapped-SOL account, collect_coin_creator_fee, unwrap_quote", async () => {
  const programId = key();
  const mint = key();
  const cranker = key();
  const inboxKey = inboxPda(programId, mint);
  const ixs = await collectAmmFallbackInstructions({ connection: offline, programId }, { mint, cranker, quote: SOL_QUOTE });
  assert.deepEqual(ixs.map((i) => i.programId.toBase58()), [PUMP_AMM_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, programId].map((k) => k.toBase58()));
  const [sweep, makeAccount, collectFee, unwrap] = ixs as [TransactionInstruction, TransactionInstruction, TransactionInstruction, TransactionInstruction];
  const authority = ammCreatorVaultAuthorityPda(inboxKey);
  const vaultAta = tokenAta(SOL_QUOTE.mint, authority, SOL_QUOTE.tokenProgram);
  const inboxAta = tokenAta(SOL_QUOTE.mint, inboxKey, SOL_QUOTE.tokenProgram);

  // sweep_creator_fee, with the inbox's creator vault as the recipient
  const sweepIdl = ammIx("sweep_creator_fee");
  assert.deepEqual([...sweep.data], sweepIdl.discriminator);
  assert.equal(sweep.keys.length, sweepIdl.accounts.length);
  const named = (ix: TransactionInstruction, idl: IdlIx, name: string) => ix.keys[idl.accounts.findIndex((a) => a.name === name)]!;
  assert.equal(named(sweep, sweepIdl, "payer").pubkey.toBase58(), cranker.toBase58());
  assert.equal(named(sweep, sweepIdl, "recipient").pubkey.toBase58(), authority.toBase58());
  assert.equal(named(sweep, sweepIdl, "recipient_token_account").pubkey.toBase58(), vaultAta.toBase58());
  assert.deepEqual(sweep.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()), [cranker.toBase58()]);

  // the inbox's own wrapped-SOL account, made on the way and paid for by the sender
  assert.equal(makeAccount.keys[0]!.pubkey.toBase58(), cranker.toBase58());
  assert.equal(makeAccount.keys[1]!.pubkey.toBase58(), inboxAta.toBase58());
  assert.equal(makeAccount.keys[2]!.pubkey.toBase58(), inboxKey.toBase58());
  assert.deepEqual([...makeAccount.data], [1], "the idempotent form: a second sender does not fail");

  // collect_coin_creator_fee: byte for byte the vendored IDL, and nobody signs
  const feeIdl = ammIx("collect_coin_creator_fee");
  assert.deepEqual([...collectFee.data], feeIdl.discriminator);
  assert.deepEqual(feeIdl.args, []);
  assert.deepEqual(feeIdl.accounts.map((a) => a.name), ["quote_mint", "quote_token_program", "coin_creator", "coin_creator_vault_authority", "coin_creator_vault_ata", "coin_creator_token_account", "event_authority", "program"]);
  assert.deepEqual(collectFee.keys.map((k) => k.isWritable), feeIdl.accounts.map((a) => !!a.writable));
  assert.deepEqual(collectFee.keys.map((k) => k.isSigner), feeIdl.accounts.map((a) => !!a.signer));
  assert.ok(collectFee.keys.every((k) => !k.isSigner), "the inbox is a program address: it could never sign, and the route does not ask it to");
  assert.deepEqual(
    collectFee.keys.map((k) => k.pubkey.toBase58()),
    [SOL_QUOTE.mint, SOL_QUOTE.tokenProgram, inboxKey, authority, vaultAta, inboxAta, PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], PUMP_AMM_PROGRAM_ID)[0], PUMP_AMM_PROGRAM_ID].map((k) => k.toBase58()),
  );
  // the money can only land on the inbox's own account
  assert.equal(named(collectFee, feeIdl, "coin_creator_token_account").pubkey.toBase58(), inboxAta.toBase58());

  // the vault's unwrap_quote closes that account into the inbox and books it
  assert.ok(unwrap.keys.some((k) => k.pubkey.equals(inboxAta) && k.isWritable));
  assert.ok(unwrap.keys.every((k) => !k.isSigner));
  // no instruction of the route names a system transfer out of the sender
  assert.ok(ixs.every((i) => !i.programId.equals(SystemProgram.programId)));
});

test("collectAmmFallbackInstructions (USDC): sweep, collect_coin_creator_fee into the inbox's USDC account, sync", async () => {
  const programId = key();
  const mint = key();
  const cranker = key();
  const inboxKey = inboxPda(programId, mint);
  const ixs = await collectAmmFallbackInstructions({ connection: offline, programId }, { mint, cranker, quote: USDC_QUOTE });
  assert.deepEqual(ixs.map((i) => i.programId.toBase58()), [PUMP_AMM_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, programId].map((k) => k.toBase58()));
  const inboxUsdc = tokenAta(USDC_QUOTE.mint, inboxKey, USDC_QUOTE.tokenProgram);
  assert.equal(ixs[1]!.keys[5]!.pubkey.toBase58(), inboxUsdc.toBase58());
  assert.equal(ixs[1]!.keys[0]!.pubkey.toBase58(), USDC_QUOTE.mint.toBase58());
  assert.ok(ixs[2]!.keys.some((k) => k.pubkey.equals(inboxUsdc)), "sync reads the inbox's quote account");
  assert.deepEqual(ixs.flatMap((i) => i.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())), [cranker.toBase58()]);
});

// ---- buildCrankTransaction ----------------------------------------------------------------
const action = (o: Partial<CrankAction> = {}): CrankAction => ({ kind: "collect", instructions: [new TransactionInstruction({ programId: VAULT_ID, keys: [], data: Buffer.from([1, 2, 3]) })], computeUnits: 123_456, alone: false, lends: 0n, amount: null, detail: {}, ...o });
const blockhash = Keypair.generate().publicKey.toBase58();

test("buildCrankTransaction: the action's compute limit first, then its instructions and nothing else; unsigned", async () => {
  const payer = key();
  const tx = await buildCrankTransaction(offline, { payer, action: action(), recentBlockhash: blockhash });
  const msg = tx.message;
  const keys = msg.staticAccountKeys;
  assert.equal(keys[0]!.toBase58(), payer.toBase58());
  assert.equal(msg.header.numRequiredSignatures, 1);
  assert.ok(tx.signatures.every((s) => s.every((b) => b === 0)), "nothing is signed");
  const ixs = msg.compiledInstructions;
  assert.equal(ixs.length, 2);
  assert.equal(keys[ixs[0]!.programIdIndex]!.toBase58(), ComputeBudgetProgram.programId.toBase58());
  assert.deepEqual([...ixs[0]!.data], [...ComputeBudgetProgram.setComputeUnitLimit({ units: 123_456 }).data]);
  assert.equal(keys[ixs[1]!.programIdIndex]!.toBase58(), VAULT_ID.toBase58());
  assert.deepEqual([...ixs[1]!.data], [1, 2, 3]);
  assert.equal(msg.recentBlockhash, blockhash);
});

test("buildCrankTransaction: a priority fee is one more compute-budget instruction, so observe_market stays alone", async () => {
  const payer = key();
  const tx = await buildCrankTransaction(offline, { payer, action: action({ kind: "observe_market", alone: true }), priorityFeeMicroLamports: 5_000, recentBlockhash: blockhash });
  const keys = tx.message.staticAccountKeys;
  const programs = tx.message.compiledInstructions.map((i) => keys[i.programIdIndex]!.toBase58());
  assert.deepEqual(programs, [ComputeBudgetProgram.programId.toBase58(), ComputeBudgetProgram.programId.toBase58(), VAULT_ID.toBase58()]);
  assert.deepEqual([...tx.message.compiledInstructions[1]!.data], [...ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000 }).data]);
});

test("buildCrankTransaction: refuses a transaction over the size limit", async () => {
  const big = action({ instructions: [new TransactionInstruction({ programId: VAULT_ID, keys: [], data: Buffer.alloc(1_300) })] });
  await assert.rejects(buildCrankTransaction(offline, { payer: key(), action: big, recentBlockhash: blockhash }), /over the 1232-byte limit|too large|encoding overruns/i);
});
