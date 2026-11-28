// The holder-rewards merkle tree, byte for byte what the program verifies:
//   leaf = keccak256(0x00 || keccak256(epoch || index u32 LE || holder || amount u64 LE))
//   node = keccak256(0x01 || min(a, b) || max(a, b)); an odd node is carried up unchanged.
import { keccak_256 } from "@noble/hashes/sha3";
import type { PublicKey } from "@solana/web3.js";
import { MAX_PROOF_LEN } from "./constants.js";

export interface RewardLeaf {
  index: number;
  holder: PublicKey;
  amount: bigint;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length && i < b.length; i++) {
    const d = (a[i] as number) - (b[i] as number);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && compare(a, b) === 0;

export function leafHash(epoch: PublicKey, leaf: RewardLeaf): Uint8Array {
  if (!Number.isInteger(leaf.index) || leaf.index < 0 || leaf.index > 0xffffffff) throw new Error(`bad leaf index ${leaf.index}`);
  if (leaf.amount < 0n || leaf.amount > 0xffffffffffffffffn) throw new Error(`bad leaf amount ${leaf.amount}`);
  const idx = new Uint8Array(4);
  new DataView(idx.buffer).setUint32(0, leaf.index, true);
  const amt = new Uint8Array(8);
  new DataView(amt.buffer).setBigUint64(0, leaf.amount, true);
  const inner = keccak_256(concat(epoch.toBytes(), idx, leaf.holder.toBytes(), amt));
  return keccak_256(concat(new Uint8Array([0]), inner));
}

export function nodeHash(a: Uint8Array, b: Uint8Array): Uint8Array {
  const [x, y] = compare(a, b) <= 0 ? [a, b] : [b, a];
  return keccak_256(concat(new Uint8Array([1]), x, y));
}

export interface RewardTree {
  root: Uint8Array;
  /** Proof for the leaf at position `i` of the array the tree was built from. */
  proof: (i: number) => Uint8Array[];
  depth: number;
}

/** Builds the tree. `leaves[i].index` must equal `i` (the program's claimed bitmap is keyed on it). */
export function buildRewardTree(epoch: PublicKey, leaves: RewardLeaf[]): RewardTree {
  if (leaves.length === 0) throw new Error("a rewards tree needs at least one leaf");
  leaves.forEach((l, i) => {
    if (l.index !== i) throw new Error(`leaf at position ${i} has index ${l.index}`);
  });
  const levels: Uint8Array[][] = [leaves.map((l) => leafHash(epoch, l))];
  for (let cur = levels[0] as Uint8Array[]; cur.length > 1; cur = levels[levels.length - 1] as Uint8Array[]) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? nodeHash(cur[i] as Uint8Array, cur[i + 1] as Uint8Array) : (cur[i] as Uint8Array));
    levels.push(next);
  }
  const depth = levels.length - 1;
  if (depth > MAX_PROOF_LEN) throw new Error(`tree too deep (${depth} > ${MAX_PROOF_LEN})`);
  return {
    root: (levels[depth] as Uint8Array[])[0] as Uint8Array,
    depth,
    proof: (i) => {
      if (!Number.isInteger(i) || i < 0 || i >= leaves.length) throw new Error(`no leaf ${i}`);
      const out: Uint8Array[] = [];
      let idx = i;
      for (let lv = 0; lv < depth; lv++) {
        const level = levels[lv] as Uint8Array[];
        const sib = idx ^ 1;
        if (sib < level.length) out.push(level[sib] as Uint8Array);
        idx >>= 1;
      }
      return out;
    },
  };
}

/** The program's `verify_proof`. */
export function verifyRewardProof(proof: Uint8Array[], root: Uint8Array, leaf: Uint8Array): boolean {
  let node = leaf;
  for (const sibling of proof) node = nodeHash(node, sibling);
  return equal(node, root);
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function fromHex(hex: string): Uint8Array {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length % 2 !== 0 || /[^0-9a-fA-F]/.test(h)) throw new Error("not a hex string");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
