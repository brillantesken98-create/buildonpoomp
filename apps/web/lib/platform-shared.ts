// The site's view of a coin: its types, the labelled example coin, and formatting. No database and no
// chain library, so client components may import it. The reads live in lib/platform.ts (server only).
export type Rules = { buybackBurnBps: number; holderRewardsBps: number; creatorPayoutBps: number; locked: boolean };
export type DevLock = { tokens: number; cliffSeconds: number; vestSeconds: number; startedAt: string };
export type VaultTotals = { collectedLamports: number; boughtBackLamports: number; burnedTokens: number; toHoldersLamports: number; toCreatorLamports: number };
export type Coin = {
  mint: string; name: string; symbol: string; description: string;
  /** A path on this site's own metadata host (/m/<id>.<ext>), never an address a stranger chose. */
  imageUrl: string | null;
  /** The 96 px still of that picture, for lists and titles (the full picture when an old upload has none). */
  thumbUrl?: string | null;
  launcher: string; createdAt: string; rules: Rules; platformFeeBps: number | null;
  graduated: boolean; devLock: DevLock | null; isExample?: boolean;
  /** Lifetime counters read from the vault. Absent on the example coin, whose totals are summed from its events. */
  totals?: VaultTotals & { boughtTokens: number };
};
export type VaultEventKind = "collect" | "buyback" | "burn" | "holder_epoch" | "creator_payout" | "platform_fee";
/** `key` tells apart two rows that share one transaction (a buyback and its burn). */
export type VaultEvent = { kind: VaultEventKind; lamports: number | null; tokens: number | null; signature: string; at: string; key?: string };

export const LAMPORTS_PER_SOL = 1_000_000_000;
export const TOKEN_DECIMALS = 6; // fixed by pump.fun
export const TOTAL_SUPPLY = 1_000_000_000; // fixed by pump.fun

export const EXAMPLE_COIN: Coin = {
  mint: "ExampLe1111111111111111111111111111111111pump",
  name: "example brick", symbol: "BRICK",
  description: "An example coin so you can see the page. It does not exist on any chain.",
  imageUrl: null, launcher: "ExampLeLauncher11111111111111111111111111111",
  createdAt: "2026-11-28T09:00:00Z",
  rules: { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500, locked: true },
  platformFeeBps: null, graduated: false,
  devLock: { tokens: 20_000_000, cliffSeconds: 30 * 86400, vestSeconds: 180 * 86400, startedAt: "2026-11-28T09:00:00Z" },
  isExample: true,
};
// Example vault activity for EXAMPLE_COIN. The amounts add up: 4.20 SOL collected, split 60/25/15.
export const EXAMPLE_EVENTS: VaultEvent[] = [
  { kind: "collect", lamports: 1_400_000_000, tokens: null, signature: "example-collect-1", at: "2026-11-28T10:00:00Z" },
  { kind: "buyback", lamports: 840_000_000, tokens: 21_300_000, signature: "example-buyback-1", at: "2026-11-28T10:07:00Z" },
  { kind: "burn", lamports: null, tokens: 21_300_000, signature: "example-burn-1", at: "2026-11-28T10:07:00Z" },
  { kind: "collect", lamports: 2_800_000_000, tokens: null, signature: "example-collect-2", at: "2026-11-28T16:00:00Z" },
  { kind: "buyback", lamports: 1_680_000_000, tokens: 38_900_000, signature: "example-buyback-2", at: "2026-11-28T16:11:00Z" },
  { kind: "burn", lamports: null, tokens: 38_900_000, signature: "example-burn-2", at: "2026-11-28T16:11:00Z" },
  { kind: "holder_epoch", lamports: 1_050_000_000, tokens: null, signature: "example-epoch-1", at: "2026-11-28T18:00:00Z" },
  { kind: "creator_payout", lamports: 630_000_000, tokens: null, signature: "example-payout-1", at: "2026-11-28T18:00:00Z" },
];

export function totals(events: VaultEvent[]): VaultTotals {
  const sum = (k: VaultEventKind, f: "lamports" | "tokens") => events.filter((e) => e.kind === k).reduce((a, e) => a + (e[f] ?? 0), 0);
  return { collectedLamports: sum("collect", "lamports"), boughtBackLamports: sum("buyback", "lamports"), burnedTokens: sum("burn", "tokens"), toHoldersLamports: sum("holder_epoch", "lamports"), toCreatorLamports: sum("creator_payout", "lamports") };
}

export const sol = (lamports: number, digits = 2) => (lamports / LAMPORTS_PER_SOL).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
export const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
