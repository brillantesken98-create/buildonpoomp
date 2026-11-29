// The holders figures of a coin's vault tab (F3), as plain functions: what the rows say for a measurement, what is
// said when there is none, the lookup of one wallet in a coin's published early window file, and the JSON the two
// public file routes answer with. No database, no chain, no React: lib/coin-holders.ts reads the rows, the routes
// and components/coin-dialog/Holders.tsx print what this file makes of them, and test/holders.test.ts holds it.
//
// Rule of the file: a figure is printed only when the keeper measured it. Everything else is "Not measured yet."
import { isAddress } from "./base58";
import type { Cluster } from "./config";
import { FILE_NOTICE, FILE_PREVIEW, HOLDERS, LOOKUP } from "./copy/holders";

/** pump.fun coins have 6 decimals. */
const COIN_UNIT = BigInt(1_000_000);
const ZERO = BigInt(0);

/** One measurement by the keeper's holders task (`holder_stats`). Token amounts are base units as decimal strings: a u64 does not fit a number. */
export type HolderStats = {
  slot: string;
  /** ISO time the keeper took it. */
  takenAt: string;
  supply: string;
  holders: number;
  top10Tokens: string;
  devLockTokens: string;
  insiderTokens: string;
  launch: { wallets: number; sameTx: number; bought: string; held: string };
  next: { wallets: number; bought: string; held: string };
  /** Buyers inside this coin's own early window. Null when the keeper did not measure it (the coin has no window). */
  window: { wallets: number; held: string } | null;
};
export type CoinHolders = {
  /** Null: not measured yet. */
  stats: HolderStats | null;
  /** The coin's early window in slots; 0 when its launch set none. */
  windowSlots: number;
  /** A window file is published for this coin (`early_files`). */
  windowFile: boolean;
  /** The newest published round file (`epoch_files`), or null. */
  latestRound: { asset: 0 | 1; epochId: string } | null;
};

const big = (text: string): bigint | null => (/^\d{1,30}$/.test(text) ? BigInt(text) : null);

/** A share of the supply to one decimal: "12.5%". Above nothing and under 0.1% it says so; it never rounds a holding to "0.0%". */
export function share(part: string, supply: string): string {
  const p = big(part);
  const s = big(supply);
  if (p === null || s === null || s === ZERO) return HOLDERS.notMeasured;
  if (p === ZERO) return "0.0%";
  const tenths = (p * BigInt(1000)) / s;
  if (tenths === ZERO) return HOLDERS.under;
  return `${(Number(tenths) / 10).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

/** Coin base units as whole coins, exact: "1,250,000", "0.5". */
export function coins(baseUnits: bigint): string {
  const whole = baseUnits / COIN_UNIT;
  const frac = (baseUnits % COIN_UNIT).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}

export type HolderRow = { key: "holders" | "top" | "devLock" | "insiders" | "launch" | "next" | "window"; label: string; value: string };
export type HoldersView =
  | { state: "example"; line: string }
  | { state: "unmeasured"; line: string }
  | { state: "measured"; line: string; rows: HolderRow[] };

const stamp = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`; };

/** What the section prints. The example coin and a coin with no measurement get one line and no figure. */
export function holdersView(holders: CoinHolders | null, isExample: boolean): HoldersView {
  if (isExample) return { state: "example", line: HOLDERS.example };
  const st = holders?.stats;
  const at = st ? stamp(st.takenAt) : null;
  if (!holders || !st || !at || big(st.supply) === null || big(st.supply) === ZERO) return { state: "unmeasured", line: HOLDERS.notMeasured };
  const of = (tokens: string) => share(tokens, st.supply);
  const rows: HolderRow[] = [
    { key: "holders", label: HOLDERS.holdersLabel, value: HOLDERS.holders(st.holders) },
    { key: "top", label: HOLDERS.topLabel, value: HOLDERS.top(of(st.top10Tokens)) },
    { key: "devLock", label: HOLDERS.devLockLabel, value: HOLDERS.devLock(of(st.devLockTokens)) },
    { key: "insiders", label: HOLDERS.insidersLabel, value: HOLDERS.insiders(of(st.insiderTokens)) },
    { key: "launch", label: HOLDERS.launchLabel, value: st.launch.wallets > 0 ? HOLDERS.launch(st.launch.wallets, st.launch.sameTx, of(st.launch.bought), of(st.launch.held)) : HOLDERS.launchNone },
    { key: "next", label: HOLDERS.nextLabel, value: st.next.wallets > 0 ? HOLDERS.next(st.next.wallets, of(st.next.bought), of(st.next.held)) : HOLDERS.nextNone },
  ];
  // The coin's own window: only when the launch set one AND the keeper measured it. A window with no measurement prints no row.
  if (holders.windowSlots > 0 && st.window) {
    rows.push({ key: "window", label: HOLDERS.windowLabel, value: st.window.wallets > 0 ? HOLDERS.window(st.window.wallets, holders.windowSlots, of(st.window.held)) : HOLDERS.windowNone });
  }
  return { state: "measured", line: HOLDERS.measured(Number(st.slot).toLocaleString("en-US"), at), rows };
}

// ---- the window file and one wallet ---------------------------------------------------------------------------------
/** What the lookup needs from a published window file. Every other field of the file is left alone. */
export type WindowFile = {
  /** Slots the file covers, from the creation slot. */
  windowSlots: number;
  createdSlot: bigint | null;
  buyers: Map<string, { tokens: bigint; firstSlot: bigint | null }>;
};

/**
 * Reads a window file's text (the SDK's `buildEarlyFile` body: `windowSlots`, `createdSlot`, and `buyers` with
 * `wallet`, `tokens` and `firstSlot` as decimal strings). Null when the text is not one: the page then says the file
 * could not be read, never that the wallet is clear.
 */
export function parseWindowFile(text: string): WindowFile | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  const file = raw as { windowSlots?: unknown; createdSlot?: unknown; buyers?: unknown };
  const windowSlots = Number(file.windowSlots);
  if (!Number.isInteger(windowSlots) || windowSlots < 1 || !Array.isArray(file.buyers)) return null;
  const buyers: WindowFile["buyers"] = new Map();
  for (const row of file.buyers as unknown[]) {
    const b = row as { wallet?: unknown; tokens?: unknown; firstSlot?: unknown } | null;
    const tokens = b && (typeof b.tokens === "string" || typeof b.tokens === "number") ? big(String(b.tokens)) : null;
    if (!b || typeof b.wallet !== "string" || !isAddress(b.wallet) || tokens === null) return null;
    const firstSlot = typeof b.firstSlot === "string" || typeof b.firstSlot === "number" ? big(String(b.firstSlot)) : null;
    const seen = buyers.get(b.wallet);
    buyers.set(b.wallet, { tokens: (seen?.tokens ?? ZERO) + tokens, firstSlot: seen?.firstSlot ?? firstSlot });
  }
  const createdSlot = typeof file.createdSlot === "string" || typeof file.createdSlot === "number" ? big(String(file.createdSlot)) : null;
  return { windowSlots, createdSlot, buyers };
}

export type WalletEarly =
  /** Not in this coin's window. */
  | { kind: "clear" }
  /** In it. `tokens` is null when the file covers more slots than this coin's window, so its total is not the window's. */
  | { kind: "bought"; tokens: bigint | null }
  /** The file covers fewer slots than this coin's window, and the wallet is not in it: the file cannot answer. */
  | { kind: "unknown" };

/**
 * One wallet against a coin's window file. `ruleSlots` is the coin's own window (`coins.sniper_window_slots`); the
 * file may cover a different number of slots, because the keeper reads one tracked window for every coin.
 */
export function walletEarly(file: WindowFile, wallet: string, ruleSlots: number): WalletEarly {
  const row = file.buyers.get(wallet);
  if (file.windowSlots === ruleSlots) return row && row.tokens > ZERO ? { kind: "bought", tokens: row.tokens } : { kind: "clear" };
  if (file.windowSlots < ruleSlots) return row && row.tokens > ZERO ? { kind: "bought", tokens: null } : { kind: "unknown" };
  // The file covers more slots than the rule. A wallet's first buy places it inside or outside the rule's window; its
  // total may include later slots, so no figure is printed for it.
  if (!row || row.tokens === ZERO) return { kind: "clear" };
  if (row.firstSlot === null || file.createdSlot === null) return { kind: "unknown" };
  return row.firstSlot - file.createdSlot < BigInt(ruleSlots) ? { kind: "bought", tokens: null } : { kind: "clear" };
}

/** The sentence for a lookup. The figure is the file's own; with none, none is printed. */
export function walletSentence(found: WalletEarly): string {
  if (found.kind === "clear") return LOOKUP.clear;
  if (found.kind === "unknown") return LOOKUP.cannotTell;
  return found.tokens === null ? LOOKUP.boughtNoFigure : LOOKUP.bought(coins(found.tokens));
}

// ---- the two public file routes -------------------------------------------------------------------------------------
export const earlyFilePath = (mint: string) => `/early/${mint}`;
export const epochFilePath = (mint: string, asset: 0 | 1, epochId: string) => `/epoch-files/${mint}/${asset}/${epochId}`;

/** A route segment with an optional ".json" taken off. */
const bare = (segment: string) => segment.replace(/\.json$/, "");
/** The mint a /early/<mint>[.json] address names, or null. */
export function earlyParam(segment: string): string | null {
  const mint = bare(segment);
  return isAddress(mint) ? mint : null;
}
/** The file a /epoch-files/<mint>/<asset>/<epoch>[.json] address names, or null. */
export function epochParams(mint: string, asset: string, epoch: string): { mint: string; asset: 0 | 1; epochId: string } | null {
  const id = bare(epoch);
  if (!isAddress(mint) || (asset !== "0" && asset !== "1") || !/^(0|[1-9]\d{0,17})$/.test(id)) return null;
  return { mint, asset: asset === "1" ? 1 : 0, epochId: id };
}

export type FileEnvelope = {
  /** The cluster this build reads. With none configured the site is the devnet preview it has always been. */
  cluster: Cluster;
  notice: typeof FILE_NOTICE;
  /** "devnet preview" on every build that is not on mainnet. */
  preview?: typeof FILE_PREVIEW;
  kind: "early-window" | "reward-round";
  mint: string;
  asset?: 0 | 1;
  epochId?: string;
  /** Hex keccak256 of `body`. */
  commitment: string;
  verify: string;
  /** The published file, byte for byte, as text. It is not re-encoded, so its hash still matches. */
  body: string;
};

/** The JSON a file route answers with: the stored text untouched, with the cluster and the notice beside it. */
export function fileEnvelope(cluster: Cluster | null, verify: string, file: { kind: FileEnvelope["kind"]; mint: string; asset?: 0 | 1; epochId?: string; commitment: string; body: string }): FileEnvelope {
  const on = cluster ?? "devnet";
  return {
    cluster: on, notice: FILE_NOTICE, ...(on === "mainnet-beta" ? {} : { preview: FILE_PREVIEW }),
    kind: file.kind, mint: file.mint, ...(file.asset === undefined ? {} : { asset: file.asset }), ...(file.epochId === undefined ? {} : { epochId: file.epochId }),
    commitment: file.commitment, verify, body: file.body,
  };
}
/** The same two facts on an answer that has no file in it. */
export function fileError(cluster: Cluster | null, error: string): { cluster: Cluster; notice: typeof FILE_NOTICE; preview?: typeof FILE_PREVIEW; error: string } {
  const on = cluster ?? "devnet";
  return { cluster: on, notice: FILE_NOTICE, ...(on === "mainnet-beta" ? {} : { preview: FILE_PREVIEW }), error };
}
