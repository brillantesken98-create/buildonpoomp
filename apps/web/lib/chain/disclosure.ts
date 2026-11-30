// The chain side of the fine print's "check it against the chain" (F2): the whole panel read again from the RPC, in
// the visitor's own browser, through @bop/sdk's `getDisclosure`, and compared with what the page printed
// (`diffDisclosure`). Read only: nothing here builds, signs or sends a transaction, and no wallet is needed.
// Loaded with import() when the button is pressed, never with the page.
import { PublicKey } from "@solana/web3.js";
import { diffDisclosure, getDisclosure, type Disclosure, type DisclosureDifference } from "@bop/sdk";
import { chain } from "./launch";

export type ChainCheck =
  | { ok: true; slot: number; chain: Disclosure; differences: DisclosureDifference[] }
  /** `no-vault`: the chain has no vault of this program for the mint. `unreadable`: the RPC or the platform account could not be read. */
  | { ok: false; why: "no-vault" | "unreadable" };

/**
 * Reads the coin's panel from the chain and lists every line on which it differs from `page`. The cluster's name and
 * the preview flag are taken from the page's own panel, so a difference is never about what this site calls the
 * network. The keeper's lines and the round files are not the chain's to state: the SDK leaves them out.
 */
export async function checkDisclosure(page: Disclosure): Promise<ChainCheck> {
  try {
    const { connection, programId } = await chain();
    const read = await getDisclosure(connection, {
      programId,
      mint: new PublicKey(page.mint),
      cluster: page.cluster,
      preview: page.facts.some((f) => f.code === "preview_network"),
      audited: !page.facts.some((f) => f.code === "not_audited"),
    });
    if (!read) return { ok: false, why: "no-vault" };
    return { ok: true, slot: read.slot ?? 0, chain: read, differences: diffDisclosure(page, read) };
  } catch {
    return { ok: false, why: "unreadable" };
  }
}
