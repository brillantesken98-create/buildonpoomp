// The site's view of a coin: its types, the labelled example coin, and formatting. No database and no
// chain library, so client components may import it. The reads live in lib/platform.ts (server only).
/**
 * The split in force: the vault keeps one for the bonding curve and one for after graduation, and the keeper stores
 * the one that applies now. `burnReserveBps` is the fourth share a version 2 vault may set aside for burn milestones
 * (0 on every coin launched from this site); the four add up to 10000.
 */
export type Rules = {
  buybackBurnBps: number; holderRewardsBps: number; creatorPayoutBps: number; burnReserveBps?: number; locked: boolean;
  /**
   * Both of the vault's splits, when the keeper stored them: the one for fees earned on the bonding curve and the one
   * for fees earned after graduation. Equal on every coin launched from this site. `graduatedInForce` is the vault's
   * own latch: which of the two the four figures above are.
   */
  phases?: { bonding: Split4; graduated: Split4; graduatedInForce: boolean };
};
export type Split4 = { buybackBurnBps: number; holderRewardsBps: number; creatorPayoutBps: number; burnReserveBps: number };
export const sameSplit = (a: Split4, b: Split4) => a.buybackBurnBps === b.buybackBurnBps && a.holderRewardsBps === b.holderRewardsBps && a.creatorPayoutBps === b.creatorPayoutBps && a.burnReserveBps === b.burnReserveBps;
/** True when the vault keeps two different splits, so "the split" is two columns and not one. */
export const twoSplits = (rules: Rules) => Boolean(rules.phases && !sameSplit(rules.phases.bonding, rules.phases.graduated));
/** `tokens` is everything in the lock. `holderTokens` is the part a version 2 vault set aside for holders at milestones: the cliff and vesting apply to the rest. */
export type DevLock = { tokens: number; holderTokens?: number; cliffSeconds: number; vestSeconds: number; startedAt: string };
/**
 * What a coin is priced in on pump.fun, and so what its vault collects, spends and pays out. Every amount named
 * "...Lamports" in this file is in this token's smallest units: lamports for a SOL coin (9 decimals), and for any
 * other coin that token's own units. Print them with `quoteAmount` and `unit`, never as SOL by habit.
 */
export type QuoteUnit = { kind: 0 | 1 | 2 | 3; mint: string; decimals: number; unit: string };
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const SOL_UNIT: QuoteUnit = { kind: 0, mint: SOL_MINT, decimals: 9, unit: "SOL" };
/** The name printed beside an amount: SOL, USDC, or the short address of a custom pair's token (its ticker is not stored anywhere this site reads). */
export const quoteSymbol = (kind: number, mint: string) => (kind === 0 ? "SOL" : kind === 1 ? "USDC" : `${mint.slice(0, 4)}…${mint.slice(-4)}`);
export type VaultTotals = { collectedLamports: number; boughtBackLamports: number; burnedTokens: number; toHoldersLamports: number; toCreatorLamports: number };
export type Coin = {
  mint: string; name: string; symbol: string; description: string;
  /** A path on this site's own metadata host (/m/<id>.<ext>), never an address a stranger chose. */
  imageUrl: string | null;
  /** The 96 px still of that picture, for lists and titles (the full picture when an old upload has none). */
  thumbUrl?: string | null;
  launcher: string; createdAt: string; rules: Rules; platformFeeBps: number | null;
  /**
   * True once the vault program has checked the coin on pump.fun and bound itself to it. Until then the vault
   * enforces nothing, so `rules` are what the launcher set and must not be shown as in force, whatever `locked` says.
   */
  active: boolean;
  quote: QuoteUnit;
  graduated: boolean; devLock: DevLock | null; isExample?: boolean;
  /**
   * True for a vault that is not bound and has no coin behind it: the first half of a launch whose second half never
   * landed. Nothing was created on pump.fun, so nothing about a coin (supply, stage, launch date) may be printed for it.
   */
  noCoin?: boolean;
  /** A dev buy deposit sitting in the vault, not yet spent, in the quote token's smallest units. 0 or absent when there is none. */
  devBuyPending?: number;
  /** When pump.fun redirected this coin's creator fees away from the vault (ISO), or null. From then on the vault earns nothing. */
  detachedAt?: string | null;
  /** True when holder rewards are weighted by balance over time (a version 2 vault's loyalty mode), not paid pro rata to one snapshot. */
  loyalty?: boolean;
  /** How many wallets share the creator payout. 1 on every coin launched from this site. */
  teamSize?: number;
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
  platformFeeBps: null, active: true, quote: SOL_UNIT, graduated: false,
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
