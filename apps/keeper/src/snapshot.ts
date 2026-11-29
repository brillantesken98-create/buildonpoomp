// Holder snapshot: every Token-2022 account of the coin, read in one call.
import { type Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { BURN_ADDRESSES, bondingCurvePda, canonicalPoolPda, devLockPda, inboxPda, pumpPoolAuthorityPda, tokenAta, vaultPda, type CoinMarket } from "@bop/sdk";
import type { ExclusionSet, TokenAccountRow } from "./rewards-plan.js";

/** Owner (offset 32) and amount (offset 64) of every token account of `mint`, plus the slot they were read at. */
export async function fetchTokenAccounts(connection: Connection, mint: PublicKey): Promise<{ rows: TokenAccountRow[]; slot: number }> {
  const r = await connection.getProgramAccounts(TOKEN_2022_PROGRAM_ID, {
    commitment: "confirmed",
    withContext: true,
    filters: [{ memcmp: { offset: 0, bytes: mint.toBase58() } }],
    dataSlice: { offset: 32, length: 40 },
  });
  const rows: TokenAccountRow[] = [];
  for (const a of r.value) {
    const d = a.account.data;
    if (d.length < 40) continue;
    rows.push({ address: a.pubkey.toBase58(), owner: new PublicKey(d.subarray(0, 32)).toBase58(), amount: d.readBigUInt64LE(32) });
  }
  return { rows, slot: r.context.slot };
}

/** Which of `owners` are not plain wallets: their account is executable or owned by a program other than the System Program. */
export async function findProgramOwned(connection: Connection, owners: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < owners.length; i += 100) {
    const chunk = owners.slice(i, i + 100);
    const infos = await connection.getMultipleAccountsInfo(chunk.map((o) => new PublicKey(o)), { commitment: "confirmed", dataSlice: { offset: 0, length: 0 } });
    infos.forEach((info, j) => {
      if (info && (info.executable || !info.owner.equals(SystemProgram.programId))) out.add(chunk[j] as string);
    });
  }
  return out;
}

/**
 * Addresses that hold the coin but are not holders: pump's curve and pool, the vault's own accounts, burn addresses.
 * Pass every inbox PDA of the program in `extraOwners`: they are system-owned, so the program-owned test does not catch
 * them, and an inbox can hold another platform coin when that coin is its quote.
 */
export function exclusionsFor(programId: PublicKey, mint: PublicKey, market: (Pick<CoinMarket, "pool"> & { quoteMint?: PublicKey | null }) | null, extraOwners: readonly string[] = []): ExclusionSet {
  const curve = bondingCurvePda(mint);
  const pool = canonicalPoolPda(mint, market?.quoteMint ?? undefined);
  const inbox = inboxPda(programId, mint);
  const owners = new Set<string>([curve.toBase58(), pool.toBase58(), pumpPoolAuthorityPda(mint).toBase58(), vaultPda(programId, mint).toBase58(), inbox.toBase58(), ...BURN_ADDRESSES, ...extraOwners]);
  const tokenAccounts = new Set<string>([tokenAta(mint, curve).toBase58(), tokenAta(mint, pool).toBase58(), tokenAta(mint, inbox).toBase58(), devLockPda(programId, mint).toBase58()]);
  if (market?.pool) tokenAccounts.add(market.pool.poolBaseTokenAccount.toBase58());
  return { owners, tokenAccounts };
}
