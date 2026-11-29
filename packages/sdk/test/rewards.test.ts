import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { keccak_256 } from "@noble/hashes/sha3";
import {
  buildRewardTree,
  canonicalJson,
  computeLoyaltyWeights,
  decodeSampleFile,
  deriveSampleSeed,
  encodeSampleFile,
  epochFileCommitment,
  planDevShares,
  planEpoch,
  sampleCommitment,
  sampleFileRoot,
  sampleTargetSlots,
  toHex,
  verifyEpochFile,
  type EpochFile,
} from "../src/index.js";

const wallets = Array.from({ length: 6 }, () => Keypair.generate().publicKey.toBase58()).sort();
const [A, B, C, D] = wallets as [string, string, string, string];
const map = (o: Record<string, bigint>) => new Map(Object.entries(o));

test("sampling periods: derived seeds, the program's commitment, one secret slot per stratum", () => {
  const vault = Keypair.generate().publicKey;
  const master = new Uint8Array(32).fill(9);
  const s1 = deriveSampleSeed(master, vault, 1n);
  assert.equal(s1.length, 32);
  assert.deepEqual(deriveSampleSeed(master, vault, 1n), s1, "the same inputs always give the same seed: a wiped database can still reveal");
  assert.notDeepEqual(deriveSampleSeed(master, vault, 2n), s1);
  assert.notDeepEqual(deriveSampleSeed(master, Keypair.generate().publicKey, 1n), s1);
  assert.notDeepEqual(deriveSampleSeed(new Uint8Array(32).fill(8), vault, 1n), s1);
  // commitment = keccak(seed || vault || index u64 LE), byte for byte what reveal_samples checks
  const idx = Buffer.alloc(8);
  idx.writeBigUInt64LE(5n);
  assert.deepEqual(sampleCommitment(s1, vault, 5n), keccak_256(Buffer.concat([s1, vault.toBuffer(), idx])));

  const t = sampleTargetSlots(s1, 1_000n, 9_000n);
  assert.equal(t.length, 8);
  const stratum = 9_000n / 8n;
  t.forEach((slot, i) => assert.ok(slot >= 1_000n + BigInt(i) * stratum && slot < 1_000n + BigInt(i + 1) * stratum, `sample ${i} is inside its own eighth of the period`));
  const h = keccak_256(Buffer.concat([s1, Buffer.from([3])]));
  assert.equal(t[3], 1_000n + 3n * stratum + (Buffer.from(h).readBigUInt64LE(0) % stratum));
  assert.notDeepEqual(sampleTargetSlots(deriveSampleSeed(master, vault, 2n), 1_000n, 9_000n), t, "another seed, other slots");
  // a period shorter than eight slots still gives distinct, ordered targets
  assert.deepEqual(sampleTargetSlots(s1, 10n, 4n), [10n, 11n, 12n, 13n]);
});

test("sample files: 40-byte records sorted by wallet, a root anyone can recompute", () => {
  const body = encodeSampleFile(map({ [C]: 30n, [A]: 10n, [B]: 2n ** 64n - 1n, [D]: 0n }));
  assert.equal(body.length, 120, "zero balances are not written");
  const back = decodeSampleFile(body);
  assert.deepEqual([...back.keys()].map((k) => new PublicKey(k).toBuffer().toString("hex")), [...back.keys()].map((k) => new PublicKey(k).toBuffer().toString("hex")).sort(), "sorted by wallet bytes");
  assert.deepEqual([back.get(A), back.get(B), back.get(C)], [10n, 2n ** 64n - 1n, 30n]);
  const root = sampleFileRoot(body);
  assert.deepEqual(sampleFileRoot(encodeSampleFile(map({ [A]: 10n, [B]: 2n ** 64n - 1n, [C]: 30n }))), root, "insertion order does not matter");
  assert.notDeepEqual(sampleFileRoot(encodeSampleFile(map({ [A]: 11n, [B]: 2n ** 64n - 1n, [C]: 30n }))), root);
  assert.deepEqual(sampleFileRoot(new Uint8Array(0)), new Uint8Array(32));
  assert.throws(() => decodeSampleFile(body.subarray(0, 41)));
});

test("F2 weights: average balance over the window plus the boost on what was held without a break", () => {
  // four samples; A holds 100 throughout, B buys before the last sample, C sells half midway, D dips to zero once
  const s = [map({ [A]: 100n, [C]: 100n, [D]: 100n }), map({ [A]: 100n, [C]: 100n }), map({ [A]: 100n, [C]: 50n, [D]: 100n }), map({ [A]: 100n, [B]: 400n, [C]: 50n, [D]: 100n })];
  const w = computeLoyaltyWeights(s, s, 5000);
  assert.deepEqual(w.get(A), { avg: 100n, floor: 100n, weight: 100n * 10_000n + 100n * 5000n });
  assert.deepEqual(w.get(B), { avg: 100n, floor: 0n, weight: 1_000_000n }, "bought before the last sample: a quarter of the balance, no boost");
  assert.deepEqual(w.get(C), { avg: 75n, floor: 50n, weight: 750_000n + 250_000n });
  assert.deepEqual(w.get(D), { avg: 75n, floor: 0n, weight: 750_000n }, "one sample at zero resets the floor");
  // nobody weighs more than (1 + boost) x their average; with the maximum boost that is twice
  for (const x of computeLoyaltyWeights(s, s, 10_000).values()) assert.ok(x.floor <= x.avg && x.weight <= x.avg * 20_000n);
  // splitting a balance over two wallets gains nothing
  const whole = computeLoyaltyWeights([map({ [A]: 100n })], [map({ [A]: 100n })], 5000).get(A)!.weight;
  const halves = computeLoyaltyWeights([map({ [A]: 50n, [B]: 50n })], [map({ [A]: 50n, [B]: 50n })], 5000);
  assert.equal(halves.get(A)!.weight + halves.get(B)!.weight, whole);
  // the lookback reaches further back than the window: a wallet that was absent earlier in it gets no boost
  const earlier = map({ [A]: 100n });
  const now = map({ [A]: 100n, [B]: 100n });
  const lw = computeLoyaltyWeights([now], [earlier, now], 10_000);
  assert.deepEqual([lw.get(A)!.weight, lw.get(B)!.weight], [2_000_000n, 1_000_000n]);
  // one snapshot, no boost: the plain balance (version 1 rewards)
  assert.deepEqual([...computeLoyaltyWeights([now], [now], 0)].map(([k, v]) => [k, v.weight]).sort(), [[A, 1_000_000n], [B, 1_000_000n]].sort());
  assert.throws(() => computeLoyaltyWeights([], [], 0), /no samples/);
  assert.throws(() => computeLoyaltyWeights([now], [now], 10_001));
});

test("planDevShares: the whole tranche is handed out, no dust leaves, largest remainders first", () => {
  const p = planDevShares(1_000_000n, map({ [A]: 5n, [B]: 3n, [C]: 2n }));
  assert.deepEqual(p.leaves.map((l) => [l.holder, l.amount]), [[A, 500_000n], [B, 300_000n], [C, 200_000n]]);
  assert.deepEqual([p.total, p.minLeaf, p.dropped], [1_000_000n, 100n, 0]);
  // rounding: 100 over three equal weights = 33 each and one unit to the first address
  const q = planDevShares(100n, map({ [C]: 1n, [A]: 1n, [B]: 1n }));
  assert.deepEqual(q.leaves.map((l) => [l.holder, l.amount]), [[A, 34n], [B, 33n], [C, 33n]]);
  assert.equal(q.leaves.reduce((n, l) => n + l.amount, 0n), 100n);
  // a share under one ten-thousandth of the tranche is dropped and its weight goes to the others
  const r = planDevShares(10_000_000n, map({ [A]: 1_000_000n, [B]: 1_000_000n, [C]: 99n }));
  assert.deepEqual([r.leaves.length, r.dropped, r.minLeaf, r.leaves.reduce((n, l) => n + l.amount, 0n)], [2, 1, 1_000n, 10_000_000n]);
  assert.ok(r.leaves.every((l) => l.amount >= r.minLeaf));
  // dropping can cascade but always ends; leaves are indexed 0..n-1 in order
  let seed = 3;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 200; i++) {
    const weights = new Map(Array.from({ length: 1 + Math.floor(rnd() * 40) }, (_, j) => [`w${String(j).padStart(2, "0")}`, BigInt(Math.floor(rnd() ** 6 * 1e9))]));
    const total = BigInt(1 + Math.floor(rnd() * 1e12));
    const x = planDevShares(total, weights);
    if (x.leaves.length === 0) continue;
    assert.equal(x.leaves.reduce((n, l) => n + l.amount, 0n), total);
    assert.ok(x.leaves.every((l, j) => l.index === j && l.amount >= x.minLeaf && (j === 0 || l.amount <= x.leaves[j - 1]!.amount)));
  }
  assert.deepEqual(planDevShares(5n, map({ [A]: 0n })).leaves, []);
  assert.throws(() => planDevShares(0n, map({ [A]: 1n })));
});

test("published epoch files: canonical bytes, and an epoch that recomputes from them (or does not)", async () => {
  assert.equal(canonicalJson({ b: 1n, a: [{ d: 2, c: "x" }], z: null }), '{"a":[{"c":"x","d":2}],"b":"1","z":null}');
  const programId = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const epoch = Keypair.generate().publicKey;
  const seed = deriveSampleSeed(new Uint8Array(32).fill(1), vault, 1n);
  const targets = sampleTargetSlots(seed, 100n, 80n);
  const balances = [map({ [A]: 100n, [B]: 300n }), map({ [A]: 100n, [B]: 300n, [C]: 400n })];
  const bodies = balances.map(encodeSampleFile);
  const samples = bodies.map((b, i) => ({ id: `p1-${i}`, slot: (targets[i]! + 1n).toString(), targetSlot: targets[i]!.toString(), late: false, wallets: balances[i]!.size, root: toHex(sampleFileRoot(b)), path: `/samples/x/p1-${i}.bin` }));
  const weights = computeLoyaltyWeights(balances, balances, 5000);
  const plain = new Map([...weights].map(([k, v]) => [k, v.weight]));
  const accruals = map({ [A]: 7n });
  const plan = planEpoch({ bucket: 1_000_000n, balances: plain, accruals, minLeaf: 10n });
  const tree = buildRewardTree(epoch, plan.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: l.amount })));
  const file: EpochFile = {
    version: 1,
    programId: programId.toBase58(),
    mint: Keypair.generate().publicKey.toBase58(),
    vault: vault.toBase58(),
    epoch: epoch.toBase58(),
    epochId: "0",
    asset: 0,
    quoteMint: "So11111111111111111111111111111111111111112",
    loyaltyMode: 1,
    loyaltyBoostBps: 5000,
    loyaltyLookbackSecs: "86400",
    minEligibleBalance: "50",
    bucket: "1000000",
    minLeaf: "10",
    milestoneIndex: null,
    windowStartSlot: null,
    periods: [{ index: "1", status: "revealed", seed: toHex(seed), commitment: toHex(sampleCommitment(seed, vault, 1n)), startSlot: "100", periodSlots: "80" }],
    excludedOwners: [D],
    excludedTokenAccounts: [],
    samples,
    window: ["p1-0", "p1-1"],
    lookback: ["p1-0", "p1-1"],
    accrualsBefore: { [A]: "7" },
    weights: [...weights].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([wallet, w]) => ({ wallet, avg: w.avg.toString(), floor: w.floor.toString(), weight: w.weight.toString() })),
    leaves: plan.leaves.map((l) => ({ index: l.index, holder: l.holder, amount: l.amount.toString() })),
    merkleRoot: toHex(tree.root),
  };
  const text = canonicalJson(file);
  const fetchSample = async (s: { id: string }) => bodies[Number(s.id.split("-")[1])]!;
  const onChain = { commitment: epochFileCommitment(text), merkleRoot: tree.root };
  assert.deepEqual(await verifyEpochFile(text, { fetchSample, onChain }), { ok: true, problems: [] });
  // the late buyer C is in one of two samples: half her balance, no boost, so less per coin than A and B
  const w = (k: string) => weights.get(k)!.weight;
  assert.ok(w(C) * 100n < w(A) * 400n);

  const broken = async (change: (f: EpochFile) => void, expect: RegExp, opts: Partial<Parameters<typeof verifyEpochFile>[1]> = {}) => {
    const f = JSON.parse(text) as EpochFile;
    change(f);
    const v = await verifyEpochFile(canonicalJson(f), { fetchSample, ...opts });
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => expect.test(p)), `${v.problems.join("; ")} should match ${expect}`);
  };
  await broken((f) => (f.leaves[0]!.amount = (BigInt(f.leaves[0]!.amount) + 1n).toString()), /leaves are not what the weights give/);
  await broken((f) => (f.weights[0]!.weight = "1"), /weight of .* differs/);
  await broken((f) => (f.merkleRoot = "00".repeat(32)), /merkle root is not the root/);
  await broken((f) => (f.loyaltyBoostBps = 10_000), /weight of/);
  await broken((f) => (f.accrualsBefore = {}), /leaves/);
  await broken((f) => (f.periods[0]!.seed = toHex(new Uint8Array(32).fill(2))), /seed does not match its commitment/);
  await broken((f) => (f.samples[0]!.targetSlot = "1"), /target slot is not the one its seed gives/);
  await broken((f) => (f.samples[0]!.slot = (BigInt(f.samples[0]!.targetSlot) - 1n).toString()), /before its target slot/);
  await broken((f) => (f.minEligibleBalance = "200"), /under the minimum eligible balance/);
  await broken((f) => (f.excludedOwners = [A]), /excluded owner/);
  await broken((f) => (f.window = ["p1-0", "p1-7"]), /names a sample/);
  await broken((f) => (f.lookback = ["p1-0"]), /lookback does not contain the window/);
  await broken(() => {}, /does not match its root/, { fetchSample: async () => encodeSampleFile(map({ [A]: 1n })) });
  await broken(() => {}, /commitment is not the hash/, { onChain: { commitment: new Uint8Array(32), merkleRoot: tree.root } });
  await broken(() => {}, /on-chain merkle root/, { onChain: { commitment: epochFileCommitment(text), merkleRoot: new Uint8Array(32) } });
  assert.deepEqual((await verifyEpochFile("{not json", { fetchSample })).ok, false);
  assert.equal((await verifyEpochFile(JSON.stringify(JSON.parse(text), null, 2), { fetchSample })).problems[0], "the file is not in canonical form");

  // a dev-token epoch: the whole tranche by weight, and no sample from after the window opened
  const dev = JSON.parse(text) as EpochFile;
  const shares = planDevShares(5_000n, plain);
  const devTree = buildRewardTree(epoch, shares.leaves.map((l) => ({ index: l.index, holder: new PublicKey(l.holder), amount: l.amount })));
  Object.assign(dev, { asset: 1, bucket: "5000", minLeaf: shares.minLeaf.toString(), milestoneIndex: 1, windowStartSlot: "100000", accrualsBefore: {}, leaves: shares.leaves.map((l) => ({ index: l.index, holder: l.holder, amount: l.amount.toString() })), merkleRoot: toHex(devTree.root) });
  assert.deepEqual(await verifyEpochFile(canonicalJson(dev), { fetchSample }), { ok: true, problems: [] });
  dev.windowStartSlot = samples[1]!.slot;
  assert.ok((await verifyEpochFile(canonicalJson(dev), { fetchSample })).problems.some((p) => /after the milestone's window opened/.test(p)));
});
