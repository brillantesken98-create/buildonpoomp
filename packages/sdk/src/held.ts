// F7: team shares held in the vault for a claim link.
//
// A held slot's wallet on chain is the slot's own HeldShare address, so the
// money never leaves the vault for a second escrow. What points the slot at a
// real wallet is one random key per row, made here and put in a link that is
// shown once.
//
// Two rules this module exists to keep:
//   1. A claim key is RANDOM, never derived from a wallet signature. One
//      leaked signature would otherwise have opened every slot of a coin, and
//      some wallets do not sign the same message twice the same way.
//   2. The secret travels in the URL FRAGMENT, which browsers never send to a
//      server, and nothing here writes it anywhere. Whoever makes the link
//      has to save it: it cannot be shown again.
import { utils } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MAX_HELD_DEADLINE_SECS, MAX_TEAM, MIN_HELD_DEADLINE_SECS } from "./constants.js";

/** 32 random bytes from the platform's own CSPRNG. */
function randomSeed(): Uint8Array {
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== "function") throw new Error("this runtime has no Web Crypto API: a claim key must come from a cryptographic random source");
  return c.getRandomValues(new Uint8Array(32));
}

/**
 * A fresh claim key: `crypto.getRandomValues` for the seed, nothing derived
 * from a wallet, a message or the coin. Call it once per held row.
 */
export const newClaimKey = (): Keypair => Keypair.fromSeed(randomSeed());

const bs58 = utils.bytes.bs58;

/** The link's secret: the key's 32-byte seed in base58. This is the whole secret, so treat it like one. */
export const claimSecret = (key: Keypair): string => bs58.encode(key.secretKey.slice(0, 32));

/** The claim key back from a link's secret. Throws when the text is not a 32-byte base58 seed. */
export function claimKeyFromSecret(secret: string): Keypair {
  let seed: Uint8Array;
  try {
    seed = bs58.decode(secret.trim());
  } catch {
    throw new Error("that is not a claim secret: the text is not base58");
  }
  if (seed.length !== 32) throw new Error(`that is not a claim secret: ${seed.length} bytes, expected 32`);
  return Keypair.fromSeed(seed);
}

/** Where the fragment of a claim link starts. */
export const CLAIM_FRAGMENT_PREFIX = "claim-";

/**
 * The link for one held row: `<site>/coins/<mint>#claim-<slot>-<secret>`.
 * `site` is the site's own origin, with or without a trailing slash; nothing
 * here knows or picks a host. The secret sits after the `#`, so it never
 * reaches a server, and this string is the only copy: show it once, say it
 * cannot be shown again, and never store it.
 */
export function claimLink(site: string, mint: PublicKey | string, slot: number, secret: Keypair | string): string {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_TEAM) throw new Error(`a held team slot is 0 to ${MAX_TEAM - 1}, got ${slot}`);
  const text = typeof secret === "string" ? secret.trim() : claimSecret(secret);
  claimKeyFromSecret(text); // refuse to build a link around a secret that is not one
  const base = site.replace(/\/+$/, "");
  const key = typeof mint === "string" ? mint : mint.toBase58();
  return `${base}/coins/${key}#${CLAIM_FRAGMENT_PREFIX}${slot}-${text}`;
}

/** What a claim fragment carries. Turn `secret` into the signer with `claimKeyFromSecret`. */
export interface ClaimFragment {
  slot: number;
  secret: string;
}
/**
 * Reads `#claim-<slot>-<secret>` out of a URL fragment (with or without the
 * leading `#`, and a whole URL works too). Returns null for anything else,
 * including a fragment whose secret is not a 32-byte base58 seed, so a
 * mistyped link never looks like a real one.
 */
export function parseClaimFragment(hash: string): ClaimFragment | null {
  const raw = hash.includes("#") ? hash.slice(hash.indexOf("#") + 1) : hash;
  const m = new RegExp(`^${CLAIM_FRAGMENT_PREFIX}(\\d{1,2})-([1-9A-HJ-NP-Za-km-z]{32,64})$`).exec(raw.trim());
  if (!m) return null;
  const slot = Number(m[1]);
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_TEAM) return null;
  try {
    claimKeyFromSecret(m[2]!);
  } catch {
    return null;
  }
  return { slot, secret: m[2]! };
}

/** What a launch asks for when it holds a slot for a claim link. */
export interface HeldShareInput {
  /** Team index 0 to 7. */
  slot: number;
  /** The row's own claim key (`newClaimKey`). */
  claimKey: PublicKey;
  /** Unix seconds the link stays open until. */
  deadline: number;
}
/**
 * The checks `register_held_share` makes, before anything is signed: slot in
 * range, a real claim key, and a deadline 30 to 730 days out. One message per
 * problem; empty means the program will take it.
 */
export function validateHeldShare(input: HeldShareInput, now: number): string[] {
  const out: string[] = [];
  if (!Number.isInteger(input.slot) || input.slot < 0 || input.slot >= MAX_TEAM) out.push(`a held team slot is 0 to ${MAX_TEAM - 1}`);
  if (!input.claimKey || input.claimKey.equals(PublicKey.default)) out.push("a held slot needs a claim key");
  if (!Number.isInteger(input.deadline)) out.push("the claim deadline must be whole unix seconds");
  else if (input.deadline < now + MIN_HELD_DEADLINE_SECS || input.deadline > now + MAX_HELD_DEADLINE_SECS)
    out.push(`the claim deadline must be ${MIN_HELD_DEADLINE_SECS} to ${MAX_HELD_DEADLINE_SECS} seconds from now`);
  return out;
}
