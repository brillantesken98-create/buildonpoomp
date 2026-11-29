// Formatting for the coin screens. Everything is computed in UTC from ISO strings, so the server and
// the browser print the same characters. Token amounts are whole tokens (the fixed supply is 1,000,000,000).
import { CONFIG } from "@/lib/config";
import { TOTAL_SUPPLY, type Rules, type VaultEvent, type VaultEventKind } from "@/lib/platform-shared";

export const isoDate = (iso: string | number | Date) => new Date(iso).toISOString().slice(0, 10);
export const isoTime = (iso: string | number | Date) => new Date(iso).toISOString().slice(11, 16);
export const isoStamp = (iso: string | number | Date) => `${isoDate(iso)} ${isoTime(iso)}`;
export const addSeconds = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString();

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
 * The parts of a coin's fee rules, in the order the brick bar draws them. `unit` is what the coin is priced in, and so what
 * its vault pays out (SOL on every coin launched here). The fourth part, a burn reserve, exists only on a vault that
 * set one aside for burn milestones, and is listed only then.
 */
export type RulePart = { key: "burn" | "holders" | "creator" | "reserve"; label: string; does: string; bps: number };
export const ruleParts = (rules: Rules, unit = "SOL"): RulePart[] => [
  { key: "burn", label: "Buyback and burn", does: "The vault buys the coin on pump.fun and burns what it bought.", bps: rules.buybackBurnBps },
  { key: "holders", label: "Holder rewards", does: `Paid in ${unit} to eligible holders, pro rata to what they hold.`, bps: rules.holderRewardsBps },
  { key: "creator", label: "Creator payout", does: `Paid in ${unit} to the creator's wallet.`, bps: rules.creatorPayoutBps },
  ...((rules.burnReserveBps ?? 0) > 0 ? [{ key: "reserve" as const, label: "Burn reserve", does: "Set aside in the vault. It goes to buybacks when the coin's milestones release it.", bps: rules.burnReserveBps ?? 0 }] : []),
];
/** "60 / 25 / 15" */
export const splitText = (rules: Rules) => ruleParts(rules).map((p) => (p.bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })).join(" / ");

export const ACTION: Record<VaultEventKind, string> = {
  collect: "Fees collected",
  buyback: "Buyback",
  burn: "Burn",
  holder_epoch: "Holder rewards paid",
  creator_payout: "Paid to creator",
  platform_fee: "Platform fee",
};

/** Newest first. Events in the same minute keep their on-chain order, reversed. */
export const newestFirst = (events: VaultEvent[]) => [...events].reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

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
