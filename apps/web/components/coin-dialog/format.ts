// Formatting for the coin dialog and the coin grid. Everything is computed in UTC from ISO strings, so the server
// and the browser print the same characters. Token amounts are whole tokens (the fixed supply is 1,000,000,000).
// The link builders and labels are the old coin page's, kept word for word.
import { CONFIG } from "@/lib/config";
import { ROW, SENT } from "@/lib/copy/dialog";
import { TOTAL_SUPPLY, pct, short, type Rules, type Split4, type VaultEvent } from "@/lib/platform-shared";

export const isoDate = (iso: string | number | Date) => new Date(iso).toISOString().slice(0, 10);
export const isoTime = (iso: string | number | Date) => new Date(iso).toISOString().slice(11, 16);
export const isoStamp = (iso: string | number | Date) => `${isoDate(iso)} ${isoTime(iso)}`;
export const addSeconds = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString();

/**
 * A span of time the vault stores in seconds, in words: days where it is a day or more ("30 days"), else hours,
 * minutes or seconds (a test stack's periods are seconds long). At most two decimals, so nothing is rounded to 0.
 */
export function periodWords(secs: number): string {
  const n = (v: number, unit: string) => `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${unit}${v === 1 ? "" : "s"}`;
  return secs >= 86_400 ? n(secs / 86_400, "day") : secs >= 3600 ? n(secs / 3600, "hour") : secs >= 60 ? n(secs / 60, "minute") : n(secs, "second");
}

export const count = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
/** Share of the fixed supply, two decimals. */
export const supplyShare = (tokens: number) => `${((tokens / TOTAL_SUPPLY) * 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
export const compact = (n: number) => {
  const cut = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (n >= 1e9) return `${cut(n / 1e9)}B`;
  if (n >= 1e6) return `${cut(n / 1e6)}M`;
  if (n >= 1e3) return `${cut(n / 1e3)}K`;
  return cut(n);
};

/**
 * A lamport amount as SOL for a figure or a table cell. One SOL and up: two decimals (4.20). Below one SOL: as many
 * decimals as it takes to show two digits that are not zero, so a small amount never prints as "0.00"
 * (1,200,000 lamports is 0.0012, 12,345 lamports is 0.000012). Exactly nothing is 0.00.
 */
export const solAmount = (lamports: number): string => quoteAmount(lamports, 9);

/**
 * The same for a coin priced in any token: an amount in that token's smallest units (lamports for SOL, 9 decimals;
 * 6 for USDC), printed by the rule above. Every vault amount of a coin is in its quote token (Coin.quote).
 */
export function quoteAmount(units: number, decimals: number): string {
  const value = Math.abs(units) / 10 ** decimals;
  const sign = units < 0 ? "-" : "";
  if (value === 0 || value >= 1) return `${sign}${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const digits = Math.min(Math.max(decimals, 2), Math.max(2, Math.ceil(-Math.log10(value)) + 1));
  const text = value.toFixed(digits);
  // rounding can carry up to a whole unit (0.999999999 at fewer digits)
  if (Number(text) >= 1) return `${sign}${Number(text).toFixed(2)}`;
  const [whole, frac = ""] = text.split(".");
  const kept = frac.replace(/0+$/, "").padEnd(2, "0");
  return `${sign}${whole}.${kept}`;
}

/**
 * The parts of a coin's fee rules, in the order the bar draws them. `unit` is what the coin is priced in, and so what
 * its vault pays out (SOL on every coin launched here). The fourth part, a burn reserve, exists only on a vault that
 * set one aside for burn milestones, and is listed only then.
 * `how` is what else the vault's rules say about who is paid: rewards weighted over time (a version 2 vault's
 * loyalty mode) are not "pro rata", and a creator payout shared by a team does not go to "the creator's wallet".
 */
export type PayoutShape = { loyalty?: boolean; teamSize?: number };
/** The sentence printed when pump.fun has redirected a coin's creator fees (docs/V2_SPEC.md 4.5), word for word. */
export const DETACHED = "pump.fun has redirected this coin's creator fees. This vault no longer receives income. What it already holds is still paid out under its rules.";
/** One split as a sentence part: "60% buyback and burn, 25% holder rewards, 15% creator payout". Shares of zero are left out. */
export const splitWords = (split: Split4): string =>
  [[split.buybackBurnBps, "buyback and burn"], [split.holderRewardsBps, "holder rewards"], [split.creatorPayoutBps, "creator payout"], [split.burnReserveBps, "burn reserve"]]
    .filter(([bps]) => (bps as number) > 0).map(([bps, name]) => `${pct(bps as number)} ${name}`).join(", ");
export type RulePart = { key: "burn" | "holders" | "creator" | "reserve"; label: string; does: string; bps: number };
export const ruleParts = (rules: Rules, unit = "SOL", how: PayoutShape = {}): RulePart[] => [
  { key: "burn", label: "Buyback and burn", does: "The vault buys the coin on pump.fun and burns what it bought.", bps: rules.buybackBurnBps },
  { key: "holders", label: "Holder rewards", does: how.loyalty ? `Paid in ${unit} to eligible holders, weighted by what each held on average and what it kept throughout, not pro rata to one snapshot.` : `Paid in ${unit} to eligible holders, pro rata to what they hold.`, bps: rules.holderRewardsBps },
  { key: "creator", label: "Creator payout", does: (how.teamSize ?? 1) > 1 ? `Paid in ${unit} to the team: ${how.teamSize} wallets share it.` : `Paid in ${unit} to the creator's wallet.`, bps: rules.creatorPayoutBps },
  ...((rules.burnReserveBps ?? 0) > 0 ? [{ key: "reserve" as const, label: "Burn reserve", does: "Set aside in the vault. It goes to buybacks when the coin's milestones release it.", bps: rules.burnReserveBps ?? 0 }] : []),
];

/** What the activity table calls each kind of row. A posted round is the site's own kind (see rounds.ts). */
export type ActivityKind = VaultEvent["kind"] | "round_posted";
export const ACTION: Record<ActivityKind, string> = {
  collect: "Fees collected",
  buyback: "Buyback",
  burn: "Burn",
  round_posted: "Holder round posted",
  holder_epoch: "Holder rewards paid",
  creator_payout: "Paid to creator",
  platform_fee: "Platform fee",
  // version 3: a stall release, a hold's three events, a held team share's four, and dev coins leaving the lock
  ...ROW,
};
/** Who paid for the transaction behind a row: our keeper's own fee wallet, or another wallet by its short address. Null when it was not stored. */
export const sentBy = (sender: VaultEvent["sender"]): string | null => (!sender ? null : sender.keeper ? SENT.keeper : SENT.by(short(sender.address)));

/** Newest first. Events in the same minute keep their on-chain order, reversed. */
export const newestFirst = <T extends Pick<VaultEvent, "at">>(events: T[]) => [...events].reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

// Links out, per cluster. With no cluster configured the site is the devnet preview it has always been.
const CLUSTER = CONFIG.cluster ?? "devnet";
const explorerQuery = CLUSTER === "mainnet-beta" ? "" : CLUSTER === "localnet" ? `?cluster=custom&customUrl=${encodeURIComponent(CONFIG.rpcUrl ?? "http://127.0.0.1:8899")}` : `?cluster=${CLUSTER}`;
export const explorerTx = (signature: string) => `https://explorer.solana.com/tx/${signature}${explorerQuery}`;
export const explorerAddress = (address: string) => `https://explorer.solana.com/address/${address}${explorerQuery}`;
export const explorerName = CLUSTER === "localnet" ? "Solana Explorer, pointed at this computer" : "Solana Explorer";
export const pumpCoinUrl = (mint: string) => `https://pump.fun/coin/${mint}`;
/** pump.fun's own site lists mainnet coins only, so the link is offered on mainnet and explained everywhere else. */
export const PUMP_SITE_HAS_COIN = CLUSTER === "mainnet-beta";
export const CLUSTER_NAME = CLUSTER;
