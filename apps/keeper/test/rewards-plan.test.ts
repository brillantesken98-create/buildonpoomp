import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { BURN_ADDRESSES, bondingCurvePda, canonicalPoolPda, devLockPda, inboxPda, tokenAta, vaultPda } from "@bop/sdk";
import { applyMinimumBalance, eligibleBalances, planEpoch, type TokenAccountRow } from "../src/rewards-plan.js";
import { exclusionsFor } from "../src/snapshot.js";

const MIN_LEAF = 890_880n;
const sum = (xs: Iterable<bigint>) => [...xs].reduce((a, b) => a + b, 0n);
const k = () => Keypair.generate().publicKey;

test("snapshot exclusion: curve, pool, vault, inbox, dev lock and burn addresses are never holders", () => {
  const programId = k();
  const mint = k();
  const curve = bondingCurvePda(mint);
  const pool = canonicalPoolPda(mint);
  const inbox = inboxPda(programId, mint);
  const vault = vaultPda(programId, mint);
  const poolVault = k(); // PumpSwap's pool token account is not an ATA: it is read from the pool
  const [alice, bob, locker] = [k().toBase58(), k().toBase58(), k().toBase58()];
  const ex = exclusionsFor(programId, mint, { pool: { poolBaseTokenAccount: poolVault } as never }, [locker]);
  const rows: TokenAccountRow[] = [
    { address: tokenAta(mint, curve).toBase58(), owner: curve.toBase58(), amount: 700n },
    { address: poolVault.toBase58(), owner: pool.toBase58(), amount: 600n },
    { address: "spoofed-owner-field", owner: alice, amount: 0n }, // zero balances are dropped
    { address: poolVault.toBase58() + "x", owner: pool.toBase58(), amount: 5n }, // any other account the pool owns
    { address: tokenAta(mint, inbox).toBase58(), owner: inbox.toBase58(), amount: 50n }, // buyback tokens in transit
    { address: devLockPda(programId, mint).toBase58(), owner: inbox.toBase58(), amount: 40n }, // locked dev tokens
    { address: k().toBase58(), owner: vault.toBase58(), amount: 30n },
    ...BURN_ADDRESSES.map((b) => ({ address: k().toBase58(), owner: b, amount: 20n })),
    { address: k().toBase58(), owner: locker, amount: 10n }, // EXCLUDED_HOLDERS
    { address: k().toBase58(), owner: alice, amount: 3n },
    { address: k().toBase58(), owner: alice, amount: 4n }, // second account of the same wallet
    { address: k().toBase58(), owner: bob, amount: 9n },
  ];
  const got = eligibleBalances(rows, ex);
  assert.deepEqual([...got.entries()].sort(), [[alice, 7n], [bob, 9n]].sort());
  // an excluded token account stays excluded even if its owner field names a wallet
  const spoof = eligibleBalances([{ address: devLockPda(programId, mint).toBase58(), owner: alice, amount: 99n }], ex);
  assert.equal(spoof.size, 0);
  // owners that turned out to be program-owned accounts (pools, lockers, other PDAs) are dropped too
  assert.deepEqual([...eligibleBalances(rows, ex, new Set([bob])).keys()], [alice]);
  // without a pool the pool vault is unknown, but its owner (the pool PDA) is still excluded
  const noPool = eligibleBalances(rows, exclusionsFor(programId, mint, null));
  assert.ok(!noPool.has(pool.toBase58()) && !noPool.has(curve.toBase58()) && noPool.has(locker));
});

test("version 2 exclusions: the pool of a non-SOL coin, every inbox of the program, and wallets under the minimum balance", () => {
  const programId = k();
  const mint = k();
  const usdc = k();
  const other = k(); // another coin of the platform whose inbox holds this coin (this coin is that coin's quote)
  const otherInbox = inboxPda(programId, other).toBase58();
  const usdcPool = canonicalPoolPda(mint, usdc);
  const [alice, dust] = [k().toBase58(), k().toBase58()];
  const rows: TokenAccountRow[] = [
    { address: k().toBase58(), owner: usdcPool.toBase58(), amount: 900n },
    { address: k().toBase58(), owner: otherInbox, amount: 800n },
    { address: k().toBase58(), owner: alice, amount: 20_000_000_000n },
    { address: k().toBase58(), owner: dust, amount: 9_999_999_999n },
  ];
  // the SOL pool address is not this coin's pool: without the quote mint the real pool would count as a holder
  assert.ok(eligibleBalances(rows, exclusionsFor(programId, mint, null)).has(usdcPool.toBase58()));
  const ex = exclusionsFor(programId, mint, { pool: null, quoteMint: usdc }, [otherInbox]);
  const got = eligibleBalances(rows, ex);
  assert.deepEqual([...got.keys()].sort(), [alice, dust].sort(), "the coin's own pool and another coin's inbox are not holders");
  // F2: a wallet under the vault's minimum is not in the sample at all
  assert.deepEqual([...applyMinimumBalance(got, 10_000_000_000n).keys()], [alice]);
  assert.deepEqual([...applyMinimumBalance(got, 0n).keys()].sort(), [alice, dust].sort(), "no minimum, nobody dropped");
  assert.equal(applyMinimumBalance(new Map([[alice, 0n]]), 0n).size, 0);
});

test("planEpoch: pro-rata by balance, capped at half the bucket, leaves sorted and indexed", () => {
  const balances = new Map([["A", 600n], ["B", 300n], ["C", 100n]]);
  const p = planEpoch({ bucket: 100_000_000n, balances, accruals: new Map(), minLeaf: MIN_LEAF });
  // owed: A 60M, B 30M, C 10M = 100M; cap 50M -> everyone is paid the same half of what they are owed
  assert.deepEqual(p.leaves, [
    { index: 0, holder: "A", amount: 30_000_000n },
    { index: 1, holder: "B", amount: 15_000_000n },
    { index: 2, holder: "C", amount: 5_000_000n },
  ]);
  assert.equal(p.total, 50_000_000n);
  assert.deepEqual([...p.accrualsAfter.entries()].sort(), [["A", 30_000_000n], ["B", 15_000_000n], ["C", 5_000_000n]]);
  assert.equal(p.distributed, 100_000_000n);
  // next epoch with no new fees: the bucket is 50M, all of it already owed -> accruals are paid down by half again
  const q = planEpoch({ bucket: 50_000_000n, balances, accruals: p.accrualsAfter, minLeaf: MIN_LEAF });
  assert.equal(q.distributed, 0n);
  assert.deepEqual(q.leaves.map((l) => l.amount), [15_000_000n, 7_500_000n, 2_500_000n]);
  assert.equal(q.total + sum(q.accrualsAfter.values()), 50_000_000n);
  // when everything fits under the cap, everyone is paid in full
  const full = planEpoch({ bucket: 100_000_000n, balances, accruals: new Map(), minLeaf: MIN_LEAF, maxEpochBps: 5000n });
  assert.equal(full.total, 50_000_000n);
  const fits = planEpoch({ bucket: 200_000_000n, balances: new Map([["A", 1n]]), accruals: new Map([["A", 90_000_000n]]), minLeaf: MIN_LEAF });
  assert.equal(fits.total, 100_000_000n, "A is owed 90M + 110M fresh = 200M, the cap lets half out");
});

test("planEpoch: amounts below the rent minimum accrue instead of becoming unclaimable leaves", () => {
  const balances = new Map([["whale", 9_990n], ["small", 10n]]);
  let accruals = new Map<string, bigint>();
  let bucket = 100_000_000n; // small's share is 100_000 lamports per 100M: below the 890_880 minimum
  let paidSmall = 0n;
  let epochs = 0;
  for (; epochs < 40 && paidSmall === 0n; epochs++) {
    const p = planEpoch({ bucket, balances, accruals, minLeaf: MIN_LEAF });
    for (const l of p.leaves) {
      assert.ok(l.amount >= MIN_LEAF, "no leaf below the minimum");
      if (l.holder === "small") paidSmall += l.amount;
    }
    accruals = p.accrualsAfter;
    bucket = bucket - p.total + 100_000_000n; // the epoch is posted, new fees arrive
  }
  // REGRESSION: paying the largest holder first let a whale take the whole cap every epoch and starve everyone else
  assert.ok(paidSmall >= MIN_LEAF, `the small holder is eventually paid (after ${epochs} epochs)`);
  assert.ok(epochs > 1, "but not in the first epoch");
});

test("planEpoch: a holder who sold everything forfeits an unpaid accrual, which is shared out again", () => {
  const p = planEpoch({ bucket: 10_000_000n, balances: new Map([["stays", 1n]]), accruals: new Map([["left", 400_000n], ["stays", 100_000n]]), minLeaf: MIN_LEAF });
  assert.equal(p.forfeited, 400_000n);
  assert.ok(!p.accrualsAfter.has("left"));
  // stays is owed 100_000 + all of the 9_900_000 fresh lamports; the cap lets 5_000_000 out
  assert.deepEqual(p.leaves, [{ index: 0, holder: "stays", amount: 5_000_000n }]);
  assert.equal(p.accrualsAfter.get("stays"), 5_000_000n);
});

test("planEpoch: accruals that exceed the bucket (database from another cluster) are discarded, not paid", () => {
  const p = planEpoch({ bucket: 4_000_000n, balances: new Map([["A", 1n]]), accruals: new Map([["A", 9_000_000n]]), minLeaf: MIN_LEAF });
  assert.equal(p.accrualsReset, true);
  assert.equal(p.total, 2_000_000n);
  assert.equal(p.total + sum(p.accrualsAfter.values()), 4_000_000n);
});

test("planEpoch: nothing to do", () => {
  assert.equal(planEpoch({ bucket: 0n, balances: new Map([["A", 1n]]), accruals: new Map(), minLeaf: MIN_LEAF }).leaves.length, 0);
  assert.equal(planEpoch({ bucket: 10n ** 9n, balances: new Map(), accruals: new Map(), minLeaf: MIN_LEAF }).leaves.length, 0);
  // half the bucket is below one minimum leaf
  assert.equal(planEpoch({ bucket: 1_000_000n, balances: new Map([["A", 1n]]), accruals: new Map(), minLeaf: MIN_LEAF }).leaves.length, 0);
  assert.throws(() => planEpoch({ bucket: 1n, balances: new Map(), accruals: new Map(), minLeaf: 0n }));
  assert.throws(() => planEpoch({ bucket: 1n, balances: new Map(), accruals: new Map(), minLeaf: 1n, maxEpochBps: 5001n }));
});

test("planEpoch invariants over random inputs: never above the cap or the bucket, nothing created, deterministic", () => {
  let seed = 99;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let round = 0; round < 300; round++) {
    const n = 1 + Math.floor(rnd() * 60);
    const balances = new Map<string, bigint>();
    for (let i = 0; i < n; i++) balances.set(`h${i.toString().padStart(3, "0")}`, BigInt(1 + Math.floor(rnd() ** 4 * 1e12)));
    const accruals = new Map<string, bigint>();
    for (let i = 0; i < n + 5; i++) if (rnd() < 0.3) accruals.set(`h${i.toString().padStart(3, "0")}`, BigInt(Math.floor(rnd() * 2_000_000)));
    const bucket = sum(accruals.values()) + BigInt(Math.floor(rnd() * 5e9));
    const maxLeaves = rnd() < 0.2 ? 3 : undefined;
    const input = { bucket, balances, accruals, minLeaf: MIN_LEAF, maxLeaves };
    const p = planEpoch(input);
    assert.ok(p.total <= bucket / 2n, "the program rejects an epoch above 50% of the bucket");
    assert.equal(p.total, sum(p.leaves.map((l) => l.amount)));
    p.leaves.forEach((l, i) => {
      assert.equal(l.index, i);
      assert.ok(l.amount >= MIN_LEAF);
      assert.ok((balances.get(l.holder) ?? 0n) > 0n, "only current holders are paid");
    });
    assert.equal(new Set(p.leaves.map((l) => l.holder)).size, p.leaves.length, "one leaf per holder");
    if (maxLeaves) assert.ok(p.leaves.length <= maxLeaves);
    // what is paid plus what stays owed never exceeds the bucket: the vault can always honour it
    assert.ok(p.total + sum(p.accrualsAfter.values()) <= bucket);
    // conservation: old accruals kept + new money = paid + still owed
    const kept = sum([...accruals.entries()].filter(([h]) => balances.has(h)).map(([, v]) => v));
    assert.equal(kept + p.distributed, p.total + sum(p.accrualsAfter.values()));
    assert.equal(p.forfeited, sum(accruals.values()) - kept);
    assert.deepEqual(planEpoch(input).leaves, p.leaves);
    // insertion order of the maps does not change the result
    const shuffled = new Map([...balances.entries()].reverse());
    assert.deepEqual(planEpoch({ ...input, balances: shuffled }).leaves, p.leaves);
  }
});

// ---- version 3: the clamp behind the accrual reset (S5) ------------------------------
// A stall release moves the whole holder bucket to buy and burn. The indexer
// zeroes the stored accruals in the transaction that stores the event, and the
// round after it plans from nothing. This is the belt to those braces: if
// accruals from before the release ever reached the planner anyway, "bucket
// minus what is owed" must never go below zero and old debts must never be
// paid out of money that arrived afterwards.
test("planEpoch after a stall release: stale accruals above the refilled bucket are dropped and the new money is shared from zero", () => {
  const stale = new Map([["A", 70_000_000n], ["B", 30_000_000n]]); // owed out of a bucket that is gone
  const p = planEpoch({ bucket: 10_000_000n, balances: new Map([["A", 1n], ["B", 1n], ["C", 2n]]), accruals: stale, minLeaf: MIN_LEAF });
  assert.equal(p.accrualsReset, true);
  assert.equal(p.forfeited, 0n, "nothing was forfeited: it was never there");
  assert.equal(p.distributed, 10_000_000n, "the whole bucket is new money, not bucket minus 100,000,000");
  assert.ok(p.total <= 5_000_000n, "and the round still obeys the cap");
  assert.equal(p.total + sum(p.accrualsAfter.values()), 10_000_000n, "what is paid plus what is carried is the bucket, not a coin more");
  for (const l of p.leaves) assert.ok(l.amount > 0n);
  // exactly what an empty accrual table gives: the stale rows changed nothing
  const clean = planEpoch({ bucket: 10_000_000n, balances: new Map([["A", 1n], ["B", 1n], ["C", 2n]]), accruals: new Map(), minLeaf: MIN_LEAF });
  assert.deepEqual(p.leaves, clean.leaves);
  assert.deepEqual([...p.accrualsAfter].sort(), [...clean.accrualsAfter].sort());
});

test("planEpoch never shares out a negative amount, whatever the accruals say", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
  for (let i = 0; i < 300; i++) {
    const bucket = BigInt(rnd(50_000_000));
    const holders = Array.from({ length: 1 + rnd(6) }, (_x, j) => `H${j}`);
    const balances = new Map(holders.map((h) => [h, BigInt(1 + rnd(1000))]));
    const accruals = new Map(holders.filter(() => rnd(2) === 0).map((h) => [h, BigInt(rnd(80_000_000))]));
    const p = planEpoch({ bucket, balances, accruals, minLeaf: MIN_LEAF });
    assert.ok(p.distributed >= 0n && p.distributed <= bucket, "new money is between nothing and the bucket");
    assert.ok(p.total <= bucket / 2n, "the cap holds");
    assert.ok(p.total + sum(p.accrualsAfter.values()) <= bucket, "nothing is owed beyond what the vault holds for holders");
    for (const a of p.accrualsAfter.values()) assert.ok(a > 0n);
  }
});
