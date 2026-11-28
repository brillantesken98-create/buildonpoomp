import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, PublicKey } from "@solana/web3.js";
import { buildRewardTree, fromHex, leafHash, nodeHash, toHex, verifyRewardProof, type RewardLeaf } from "../src/index.js";

const key = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (n * 31 + i * 7 + 1) & 0xff));
const EPOCH = key(200);
const leavesOf = (n: number): RewardLeaf[] => Array.from({ length: n }, (_, i) => ({ index: i, holder: key(i), amount: 890_880n + BigInt(i) * 1_000_003n }));

test("known answers: leaf and root for fixed inputs", () => {
  // Pinned from this implementation after it was cross-checked (next test) against
  // tests/helpers.ts, whose trees the deployed program accepts in tests/vault.test.ts.
  const l = leavesOf(5);
  assert.equal(toHex(leafHash(EPOCH, l[0]!)), "b3ac6749e5cf9efd5fae4b0196165b7aa5e628b87152ee94d6f0b3a78653391b");
  const t = buildRewardTree(EPOCH, l);
  assert.equal(toHex(t.root), "51fc0b0710a11d7fd75337844cd08665c24a118ac1330d3804ee1fe6b8ee5b10");
  assert.equal(t.depth, 3);
  assert.equal(t.root.length, 32);
});

test("every proof verifies with the program's algorithm, for many tree sizes", () => {
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 15, 16, 17, 31, 33, 100, 257]) {
    const leaves = leavesOf(n);
    const tree = buildRewardTree(EPOCH, leaves);
    for (const l of leaves) {
      assert.ok(verifyRewardProof(tree.proof(l.index), tree.root, leafHash(EPOCH, l)), `n=${n} leaf ${l.index}`);
    }
  }
});

test("a proof does not verify for a changed amount, holder, index, epoch or root", () => {
  const leaves = leavesOf(9);
  const tree = buildRewardTree(EPOCH, leaves);
  const l = leaves[4]!;
  const proof = tree.proof(4);
  assert.ok(verifyRewardProof(proof, tree.root, leafHash(EPOCH, l)));
  assert.ok(!verifyRewardProof(proof, tree.root, leafHash(EPOCH, { ...l, amount: l.amount + 1n })));
  assert.ok(!verifyRewardProof(proof, tree.root, leafHash(EPOCH, { ...l, holder: key(99) })));
  assert.ok(!verifyRewardProof(proof, tree.root, leafHash(EPOCH, { ...l, index: 5 })));
  assert.ok(!verifyRewardProof(proof, tree.root, leafHash(key(201), l)), "cross-epoch replay");
  assert.ok(!verifyRewardProof(tree.proof(3), tree.root, leafHash(EPOCH, l)), "another leaf's proof");
  assert.ok(!verifyRewardProof(proof.slice(1), tree.root, leafHash(EPOCH, l)));
  const other = buildRewardTree(EPOCH, leavesOf(10));
  assert.ok(!verifyRewardProof(proof, other.root, leafHash(EPOCH, l)));
});

test("an inner node cannot be passed off as a leaf (domain separation)", () => {
  const leaves = leavesOf(4);
  const tree = buildRewardTree(EPOCH, leaves);
  const inner = nodeHash(leafHash(EPOCH, leaves[0]!), leafHash(EPOCH, leaves[1]!));
  const sibling = nodeHash(leafHash(EPOCH, leaves[2]!), leafHash(EPOCH, leaves[3]!));
  // the inner node does hash up to the root...
  assert.ok(verifyRewardProof([sibling], tree.root, inner));
  // ...but no (index, holder, amount) hashes to it without breaking keccak, because leaves carry a 0x00 prefix and nodes 0x01
  assert.notEqual(toHex(inner), toHex(leafHash(EPOCH, leaves[0]!)));
});

test("tree shape rules", () => {
  assert.throws(() => buildRewardTree(EPOCH, []));
  assert.throws(() => buildRewardTree(EPOCH, [{ index: 1, holder: key(1), amount: 1n }]), /index/);
  assert.throws(() => leafHash(EPOCH, { index: -1, holder: key(1), amount: 1n }));
  assert.throws(() => leafHash(EPOCH, { index: 0, holder: key(1), amount: -1n }));
  const one = buildRewardTree(EPOCH, leavesOf(1));
  assert.equal(one.depth, 0);
  assert.deepEqual(one.proof(0), []);
  assert.equal(toHex(one.root), toHex(leafHash(EPOCH, leavesOf(1)[0]!)));
  assert.equal(buildRewardTree(EPOCH, leavesOf(64_000)).depth, 16);
  assert.deepEqual(fromHex(toHex(one.root)), one.root);
  assert.throws(() => fromHex("zz"));
});

test("leaf encoding: epoch || index u32 LE || holder || amount u64 LE, hashed twice with a 0x00 prefix", async () => {
  const { keccak_256 } = await import("@noble/hashes/sha3");
  const l = { index: 0x01020304, holder: key(3), amount: 0x0102030405060708n };
  const pre = new Uint8Array(32 + 4 + 32 + 8);
  pre.set(EPOCH.toBytes(), 0);
  pre.set([4, 3, 2, 1], 32);
  pre.set(l.holder.toBytes(), 36);
  pre.set([8, 7, 6, 5, 4, 3, 2, 1], 68);
  const expected = keccak_256(Uint8Array.from([0, ...keccak_256(pre)]));
  assert.equal(toHex(leafHash(EPOCH, l)), toHex(expected));
  // keccak-256, not SHA3-256: the empty-input digest is the well-known keccak constant
  assert.equal(toHex(keccak_256(new Uint8Array())), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
});

test("matches tests/helpers.ts buildTree, the reference the on-chain program accepts", async (t) => {
  const helpers = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../tests/helpers.ts");
  if (!fs.existsSync(helpers) || !fs.existsSync(path.join(path.dirname(helpers), "node_modules"))) {
    t.skip("tests/helpers.ts or its node_modules is not present");
    return;
  }
  const ref = (await import(helpers)) as { buildTree: (epoch: PublicKey, leaves: RewardLeaf[]) => { root: number[]; proof: (i: number) => number[][] } };
  for (const n of [1, 2, 3, 5, 8, 13, 64, 101]) {
    const epoch = Keypair.generate().publicKey;
    const leaves = Array.from({ length: n }, (_, i) => ({ index: i, holder: Keypair.generate().publicKey, amount: BigInt(1 + i * 977) }));
    const a = buildRewardTree(epoch, leaves);
    const b = ref.buildTree(epoch, leaves);
    assert.deepEqual([...a.root], b.root, `root n=${n}`);
    for (let i = 0; i < n; i++) assert.deepEqual(a.proof(i).map((x) => [...x]), b.proof(i), `proof n=${n} i=${i}`);
  }
});
