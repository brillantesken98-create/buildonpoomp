// Everything the site sends to a chain: the launch (one transaction, or the vault and then the coin), the way out of
// a launch that stopped between the two, a retried or cancelled dev buy, and a holder's claim.
// Transactions are built by @bop/sdk, signed by the wallet (and, for a launch, by the fresh mint key made
// in this browser), sent, and confirmed. Every return value is either a real signature or a true reason.
// This file loads the chain libraries, so pages import it with import() only when someone presses a button.
import {
  type AddressLookupTableAccount, Connection, Keypair, PublicKey, SendTransactionError,
  TransactionExpiredBlockheightExceededError, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import {
  BOP_VAULT_IDL_JSON, FIXED_SUPPLY, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID, QUOTE_USDC, SOL_QUOTE, USDC_QUOTE,
  bondingCurvePda, buildLaunchTransaction, buildUnsignedTransaction, cancelDevBuyInstruction, claimLink, claimRewardInstruction, closeUnboundVaultInstruction,
  curveMarketCap, devBuyInstruction, estimateLaunchCost, fetchPumpFees, fromHex, getCoinMarket, getLaunchLookupAddresses, getPlatformState, getVaultState, gradCapOf,
  isCustomQuote, isQuoteKindAllowed, isSolQuote, milestoneFloors, minOutFloor, newClaimKey, resolveLaunchQuote, tokenAccountAmount, tokenAta, totalFeeBps,
  type ResolvedLaunchQuote, type VaultState,
} from "@bop/sdk";
import { base58Encode } from "@/lib/base58";
import { CONFIG, clusterMismatch } from "@/lib/config";
import { IMAGE_EXT, META, contentBytes, toHex, uploadMessage } from "@/lib/metadata-rules";
import { BUYBACK_LIMITS, devBuyUnlockLine, type LaunchInput } from "@/lib/launch";
import { EARLY, GRAD, HELD, HOLD, STALL } from "@/lib/copy/form";
import { PAIR_DECIMALS, PAIR_UNIT, SAY, devHolderBps, heldDeadlineAt, heldRows, reserveDeadlineAt, rulesDigest, toSdkParams, wholeAtLeast, type LaunchExtras, type LaunchFacts, type PairFacts, type TestLimits } from "@/lib/launch-extras";
import { forgetHalfLaunch, rememberHalfLaunch } from "@/lib/launch-memory";
import { quoteSymbol } from "@/lib/platform-shared";
import type { Signer } from "@/lib/wallet/store";
import { type Failure, type IdlError, errFromSendMessage, failureFromChain, failureFromThrown, isInsufficientFunds } from "./errors";

/** A dev buy fails instead of filling when it would get more than this much less than the quote. */
export const DEV_BUY_SLIPPAGE_BPS = 500;
const SIGNATURE_FEE = 5_000;
/**
 * Only for a two-transaction launch with a dev buy whose second transaction could not be priced in full (see
 * prepareLaunch): the wallet must hold this much more than the total before the page lets it sign. The review prints it.
 */
export const UNPRICED_BINDING_MARGIN = 10_000_000;

export type QuoteLine = { label: string; lamports: number; note?: string };
/** "launch": everything in one transaction. "init-vault" then "create": the vault first, then the coin with its binding. The SDK picks by size. */
export type TxLabel = "launch" | "init-vault" | "create";
export type Quote = {
  /** Address the coin will have: the public key of the mint key held in this browser. */
  mint: string;
  /** True when the vault, the coin and the binding (the dev buy, or activate) are one transaction. */
  atomic: boolean;
  /** In signing order. Every one is signed by the wallet and by the mint key held in this browser. */
  transactions: { label: TxLabel; bytes: number; does: string[] }[];
  /** How the vault is bound to its coin in this launch: by the locked dev buy, or by activate when there is none. */
  binding: "dev-buy" | "activate" | null;
  /** True when the total comes from simulating the real transaction. False when the wallet is too empty to simulate. */
  exact: boolean;
  /**
   * A two-transaction launch cannot be simulated whole before its vault exists, so its second transaction is priced
   * in parts: pump.fun's create on its own (always), and the accounts a dev buy opens, measured on a stand-in launch
   * with a one-letter name that fits one transaction. True when that measurement was not possible: the total then
   * leaves the dev buy's account rent out, is shown as "at least", and `marginLamports` is asked for on top.
   */
  secondUnpriced: boolean;
  /** What the wallet must hold beyond the total and the dev buy's spare 0.01 SOL. 0 unless `secondUnpriced`. */
  marginLamports: number;
  totalLamports: number;
  lines: QuoteLine[];
  balanceLamports: number;
  enough: boolean;
  platformFeeBps: number | null;
  /**
   * `units` is the deposit in the pair's smallest units (lamports, or millionths of a USDC). `minTokensBase` is the
   * exact floor in base units, as a string: the launch that is signed must carry the same one.
   */
  devBuy: { units: number; minTokens: number; expectedTokens: number; minTokensBase: string } | null;
  /** What the coin is priced in ("SOL" or "USDC") and that unit's decimal places. Every line above is SOL: rent and network fees always are. */
  unit: string;
  decimals: number;
  /** What the launch takes in the pair's token besides SOL (a USDC dev buy), and what the wallet holds of it. Both 0 on a SOL coin. */
  quoteTokens: number;
  quoteBalance: number;
  /** Everything about the vault's rules that was priced and reviewed (lib/launch-extras.ts rulesDigest). Null until a launch was built. */
  rulesDigest: string | null;
  /** From the built launch, in the pair's smallest units: the most one buyback spends, and the readings (price x 1 billion coins) of a new coin and at graduation. Null until a launch was built. */
  buybackMaxSpend: number | null;
  launchReading: number | null;
  graduationReading: number | null;
  /** Unix seconds: the burn reserve's deadline, fixed when this launch was priced. Null when nothing is set aside. */
  reserveDeadlineTs: number | null;
  /**
   * The team shares this launch holds for a claim link: each one's place in the team, its share of the creator share
   * and its deadline (unix seconds, fixed when the launch was priced). Never a key and never a link: those stay in
   * the session, in memory. Empty when no share is held.
   */
  held: { slot: number; bps: number; deadlineTs: number }[];
};
/**
 * What a launch with held shares fixes when it is priced: one deadline, and one claim key per held row. `claimKey` is
 * the key's public half, which the vault stores. `link` carries the secret half after its "#": it is the only copy,
 * it lives in this page's memory and nowhere else (no storage, no address bar, no server), and the page shows it once,
 * after the network has confirmed the launch.
 */
export type HeldFixed = { deadlineTs: number; keys: { slot: number; claimKey: string; link: string }[] };
/**
 * One fresh random claim key per held row (the SDK's `newClaimKey`: `crypto.getRandomValues`, nothing derived from a
 * wallet, a signature or the coin), made just before the launch is priced. No wallet is asked for anything. Null
 * when the launch holds no share.
 */
export function makeHeld(extras: Pick<LaunchExtras, "team" | "claimDays">, mint: string, site: string, nowMs: number): HeldFixed | null {
  const rows = heldRows(extras);
  const deadlineTs = heldDeadlineAt(extras, nowMs);
  if (rows.length === 0 || deadlineTs === null) return null;
  return { deadlineTs, keys: rows.map(({ slot }) => { const key = newClaimKey(); return { slot, claimKey: key.publicKey.toBase58(), link: claimLink(site, mint, slot, key) }; }) };
}
/**
 * A priced launch. `tables` is the lookup table that was read and checked when it was priced; the launch is built
 * with the same one. `progress` is written once the launch is under way: what was launched and the metadata address
 * it was built with, and, for a two-transaction launch, the signature of the vault's transaction once it landed.
 * The mint key stays here until the coin exists, because the second transaction needs its signature too.
 */
export type LaunchSession = {
  quote: Quote; mint: Keypair; launcher: string; tables: AddressLookupTableAccount[];
  /** Fixed when the launch was priced, and used by every later build of it, so the vault that is signed is the one that was priced. */
  reserveDeadlineTs: number | null;
  /** Only ever set by the end-to-end test, for a test build of the vault program. */
  testLimits?: TestLimits;
  /** The claim keys of this launch's held shares and their deadline, fixed when it was priced. Null when it holds none. Memory only. */
  held: HeldFixed | null;
  progress?: { input: LaunchInput; uri: string; vaultSignature: string | null };
};
export type Pending = NonNullable<Failure["sent"]>;
/** One transaction: sign, send, confirm. Two: both are signed first (vault-sign, create-sign), then each is sent and confirmed in turn. */
export type Stage = "message" | "upload" | "build" | "sign" | "send" | "confirm" | "vault-sign" | "create-sign" | "vault-send" | "vault-confirm" | "create-send" | "create-confirm";
export type Sent = { ok: true; signature: string } | ({ ok: false } & Failure);
export type LaunchOutcome =
  /** `signature` is the transaction that created the coin. `vaultSignature` is the vault's own transaction when the launch took two. */
  | { ok: true; mint: string; signature: string; vaultSignature: string | null }
  /** `partial`: the vault's transaction landed and the coin's did not. No coin exists; the vault holds what the launch put in. */
  | ({ ok: false; partial?: { mint: string; signature: string } } & Failure);

export type Deps = {
  /** Sends the signed upload to the site's metadata route and returns the URI it will serve. */
  upload?: (form: FormData) => Promise<{ uri: string }>;
  /** Launch without the platform lookup table even if one is configured (used by the tests). */
  noLookupTable?: boolean;
  /**
   * Launch with these lookup tables in place of the configured one. Used by the tests to reach the two-transaction
   * launch with a dev buy: a table that holds fewer addresses makes the launch larger, as a longer site address would.
   */
  lookupTables?: AddressLookupTableAccount[];
  /**
   * Only for a TEST build of the vault program (its confirmation times are seconds), and only from the end-to-end
   * test: the limits the SDK checks a milestone table's confirmation time against. Never set by the site.
   */
  testLimits?: TestLimits;
};

const fail = (failure: Failure): { ok: false } & Failure => ({ ok: false, ...failure });
const VAULT_ERRORS: IdlError[] = ((BOP_VAULT_IDL_JSON as { errors?: IdlError[] }).errors ?? []).map((e) => ({ code: e.code, name: e.name, msg: e.msg }));

function need() {
  if (!CONFIG.chain || !CONFIG.rpcUrl || !CONFIG.programId || !CONFIG.cluster) throw new Error("No cluster is configured, so nothing can be sent.");
  return { rpcUrl: CONFIG.rpcUrl, programId: new PublicKey(CONFIG.programId), cluster: CONFIG.cluster, lookupTable: CONFIG.lookupTable };
}
const decodeOpts = () => ({
  vaultProgramId: CONFIG.programId ?? undefined,
  vaultErrors: VAULT_ERRORS,
  programNames: {
    [PUMP_PROGRAM_ID.toBase58()]: "pump.fun's program",
    [PUMP_AMM_PROGRAM_ID.toBase58()]: "pump.fun's swap program",
    [PUMP_FEE_PROGRAM_ID.toBase58()]: "pump.fun's fee program",
    "11111111111111111111111111111111": "the system program",
    ComputeBudget111111111111111111111111111111: "the compute budget program",
  },
});

let shared: { connection: Connection; checked: Promise<void> } | null = null;
/** One connection per page, and one check that its RPC is the network this build is set to. Nothing is signed before it passes. */
export async function chain(): Promise<{ connection: Connection; programId: PublicKey; tables: AddressLookupTableAccount[] }> {
  const cfg = need();
  if (!shared) {
    const connection = new Connection(cfg.rpcUrl, "confirmed");
    const checked = connection.getGenesisHash().then((hash) => {
      const wrong = clusterMismatch(cfg.cluster, hash);
      if (wrong) throw new Error(wrong);
    });
    shared = { connection, checked };
    checked.catch(() => { shared = null; });
  }
  await shared.checked;
  const { connection } = shared;
  let tables: AddressLookupTableAccount[] = [];
  if (cfg.lookupTable) {
    // A configured table that cannot be read is an error, never a quiet switch to "no table": that would turn a
    // one-transaction launch into two behind the reader's back.
    const table = (await connection.getAddressLookupTable(new PublicKey(cfg.lookupTable))).value;
    if (!table) throw new Error("The platform's lookup table could not be read from the network. Nothing was built. Try again in a moment.");
    const { allowed, usdcUnread } = await expectedTableAddresses(connection, cfg.programId);
    const problem = lookupTableProblem(table.state, allowed, usdcUnread);
    if (problem) throw new Error(`The platform's lookup table failed its check (${problem}). Nothing was built or signed.`);
    tables = [table];
  }
  return { connection, programId: cfg.programId, tables };
}

type Expected = { allowed: Set<string>; usdcUnread: boolean };
let solList: Promise<PublicKey[]> | null = null;
let usdcList: Promise<PublicKey[]> | null = null;
/**
 * The addresses a launch lookup table may hold: the ones every launch shares, worked out by the SDK from the programs
 * themselves. Since version 2 the platform keeps ONE table for SOL launches and USDC launches (the union of the two
 * lists), so both lists are allowed here, though this site only launches SOL coins: an entry only a USDC launch uses
 * is never named by a SOL launch's message. Where pump.fun does not list USDC at all, only the SOL list is allowed
 * and a table that holds more is refused. A USDC list that could not be read for any other reason (one RPC error) is
 * never kept as "there is none": it is asked for again next time, and the refusal says the list was not read.
 */
async function expectedTableAddresses(connection: Connection, programId: PublicKey): Promise<Expected> {
  const ctx = { connection, programId };
  const sol = (solList ??= getLaunchLookupAddresses(ctx));
  sol.catch(() => { if (solList === sol) solList = null; });
  const usdc = (usdcList ??= getLaunchLookupAddresses(ctx, USDC_QUOTE).catch((error: unknown) => {
    if (error instanceof Error && /does not list USDC/.test(error.message)) return [];
    throw error;
  }));
  usdc.catch(() => { if (usdcList === usdc) usdcList = null; });
  const [a, b] = await Promise.all([sol, usdc.then((list) => ({ list, unread: false }), () => ({ list: [] as PublicKey[], unread: true }))]);
  return { allowed: new Set([...a, ...b.list].map((k) => k.toBase58())), usdcUnread: b.unread };
}

/**
 * Checks what the RPC says the lookup table holds before any message is compiled against it. A transaction names
 * table entries by position, so a table reported with other contents would make the signed message point at other
 * accounts. Every entry must be an address the SDK expects a launch to use, and the table must be live.
 * `usdcUnread`: the USDC half of `allowed` could not be read, so an unknown entry is "not checked", not "not used".
 * (A live table can only grow at its end; entries already in it never move.)
 */
export function lookupTableProblem(state: { addresses: PublicKey[]; deactivationSlot: bigint }, allowed: Set<string>, usdcUnread = false): string | null {
  if (state.deactivationSlot !== BigInt("18446744073709551615")) return "it is being closed";
  if (state.addresses.length === 0) return "it is empty";
  const seen = new Set<string>();
  for (const key of state.addresses) {
    const address = key.toBase58();
    if (!allowed.has(address)) {
      return usdcUnread
        ? `it holds ${address}, which no SOL launch uses, and the list of addresses a USDC launch uses could not be read just now, so the entry could not be checked. Try again in a moment`
        : `it holds ${address}, which no launch uses`;
    }
    if (seen.has(address)) return `it holds ${address} twice`;
    seen.add(address);
  }
  return null;
}

const wholeTokens = (base: bigint) => Number(base) / 1e6;

type Fixed = Pick<LaunchSession, "reserveDeadlineTs" | "testLimits" | "held">;
/**
 * The one mapping from the form to the SDK's launch builder (lib/launch-extras.ts toSdkParams, which has the tests),
 * with its addresses turned into keys. Pricing, the stand-in that measures a dev buy's rent, the launch that is
 * signed and the finishing of a half-done launch all build from this, with the same fixed deadline.
 */
function launchParams(input: LaunchInput, launcher: PublicKey, mint: PublicKey, uri: string, fixed: Fixed) {
  const p = toSdkParams(input, launcher.toBase58(), mint.toBase58(), uri, {
    buyback: BUYBACK_LIMITS, devBuySlippageBps: DEV_BUY_SLIPPAGE_BPS, reserveDeadlineTs: fixed.reserveDeadlineTs, testLimits: fixed.testLimits,
    held: fixed.held ? { deadlineTs: fixed.held.deadlineTs, claimKeys: fixed.held.keys.map((k) => k.claimKey) } : null,
  });
  const { team, ...rest } = p;
  const member = (t: NonNullable<typeof team>[number]) => ("held" in t ? { held: { claimKey: new PublicKey(t.held.claimKey), deadline: t.held.deadline }, bps: t.bps } : { wallet: new PublicKey(t.wallet), bps: t.bps });
  return { ...rest, launcher, mint, creatorPayoutWallet: new PublicKey(p.creatorPayoutWallet), ...(team ? { team: team.map(member) } : {}) };
}

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;
/**
 * What one transaction of the launch does, in the order it does it. The last transaction always ends by binding the
 * vault to the coin (the locked dev buy does it, or `activate` when there is none), so a coin is never created here
 * without its vault in force. Every rule is written when the vault is made, so each extra that is on adds one line
 * to the transaction that makes the vault.
 */
export function steps(label: TxLabel, input: LaunchInput, launcher: string): string[] {
  const dev = input.devBuy;
  const x = input.extras;
  const unit = PAIR_UNIT[x.pair];
  const how = input.locked ? ", locked forever" : ", changeable by you";
  // A held share is registered before the vault is made, in the same transaction: the program takes no other order.
  const held = heldRows(x);
  const register = held.length ? [HELD.step(held.length)] : [];
  // With a team the creator share goes to the team's wallets; the payout wallet is paid from fees only if it is one of them.
  const vault = x.team
    ? `Creates the coin's vault with your fee split${how}, and ${input.payoutWallet} as the payout wallet. ${x.team.some((t) => t.wallet === input.payoutWallet) ? SAY.payoutInTeam : `${SAY.payoutNoFees}${dev ? "" : " With no dev buy it receives nothing."}`} ${x.gradSplit ? SAY.twoSplits : SAY.oneSplit}`
    : `Creates the coin's vault with your fee split${how}, and ${input.payoutWallet} as the creator payout wallet. ${x.gradSplit ? SAY.twoSplits : SAY.oneSplit}`;
  const extras = [
    x.pair === "usdc" ? `Prices the coin in USDC. ${SAY.pair("usdc")}` : null,
    x.loyalty && x.minEligibleCoins !== null ? `Weights holder rewards by time held: up to ${x.loyalty.boostBps / 100}% extra after ${plural(x.loyalty.lookbackDays, "day")}, for wallets holding ${x.minEligibleCoins.toLocaleString("en-US")} coins or more.` : null,
    x.team ? (held.length ? `Shares the creator share between ${plural(x.team.length, "team share")}.` : `Shares the creator share between ${plural(x.team.length, "team wallet")}.`) : null,
    x.early ? EARLY.step(x.early.windowSlots) : null,
    x.stallDays !== null ? STALL.step(x.stallDays) : null,
    x.trial ? HOLD.step(x.trial.days) : null,
    x.vestFromGraduation && dev ? GRAD.step : null,
    x.burn ? `Sets ${x.burn.reserveBps / 100}% of fees aside, released by ${plural(x.burn.milestones.length, "burn milestone")}, with a deadline ${plural(x.burn.deadlineDays, "day")} after this launch was priced.` : null,
    x.devMilestones ? `Sets ${plural(x.devMilestones.length, "dev-lock milestone")} that release ${x.devMilestones.reduce((a, m) => a + m.releaseBps, 0) / 100}% of the locked dev tokens to eligible holders.` : null,
  ].filter((line): line is string => line !== null);
  const coin = `Creates ${input.name} (${input.symbol}) on pump.fun, with the vault's inbox as its creator.`;
  const bind = dev
    ? [`Buys the coin with ${label === "create" ? `the ${dev.amount} ${unit} deposit` : `${dev.amount} ${unit}`} in the same transaction, locks what it bought, and binds the vault to the coin.`, devBuyUnlockLine(input.payoutWallet, launcher, devHolderBps(x))]
    : ["Binds the vault to the coin, so the split is in force from the first trade."];
  if (label === "init-vault") return [...register, vault, ...extras, ...(dev ? [`Deposits ${dev.amount} ${unit} in the vault for the dev buy in the next transaction.`] : [])];
  if (label === "create") return [coin, ...bind];
  return [...register, vault, ...extras, coin, ...bind];
}

/**
 * Why the transaction about to be signed is not the one that was priced and described, or null when it is.
 * Compared on everything the review promised: one transaction or two, the platform fee, the dev buy's floor, and
 * the vault's rules (the pair, both splits, the team with every held share's claim key and deadline, loyalty
 * weighting, the minimum balance, the burn deadline, the milestone table, the stall period, the early window, where
 * the lock clock starts and the fee share hold) as one digest.
 */
export function planMismatch(quote: Quote, plan: { atomic: boolean; transactions: { label: TxLabel }[]; platformFeeBps: number; devBuy: { minTokensOut: bigint } | null } & Partial<Parameters<typeof rulesDigest>[0]>): string | null {
  if (plan.atomic !== quote.atomic || plan.transactions.length !== quote.transactions.length) {
    return `it was priced as ${quote.transactions.length === 1 ? "one transaction" : `${quote.transactions.length} transactions`} and would now be ${plan.transactions.length === 1 ? "one" : plan.transactions.length}`;
  }
  if (plan.transactions.some((t, i) => t.label !== quote.transactions[i].label)) return "its transactions are not the ones that were listed";
  if (plan.platformFeeBps !== quote.platformFeeBps) return `the platform fee was ${(quote.platformFeeBps ?? 0) / 100}% when it was priced and is ${plan.platformFeeBps / 100}% now`;
  if ((plan.devBuy?.minTokensOut.toString() ?? null) !== (quote.devBuy?.minTokensBase ?? null)) return "the dev buy's quote moved since it was priced";
  if (plan.quote && plan.rules && plan.milestoneTable && plan.milestoneConfirmSeconds !== undefined) {
    const now = rulesDigest({ quote: plan.quote, rules: plan.rules, milestoneTable: plan.milestoneTable, milestoneConfirmSeconds: plan.milestoneConfirmSeconds, extras: plan.extras });
    if (now !== quote.rulesDigest) return "the vault's rules are not the ones that were reviewed";
  }
  return null;
}
/**
 * The SDK's answer when a launch is too large for Solana's transaction size even split in two, said in the form's
 * words. Without the platform's lookup table that is every launch with a dev buy: the transaction that creates the
 * coin and makes the buy does not fit on its own.
 */
function tooLarge(error: unknown, usedTable: boolean): ({ ok: false } & Failure) | null {
  if (!(error instanceof Error) || !/does not fit even in two transactions/.test(error.message)) return null;
  return fail({
    kind: "invalid",
    reason: usedTable
      ? "This launch is too large to send, even as two transactions. Shorten the name or the ticker (letters outside plain a to z take more room) and price it again. Nothing was signed."
      : "This site has no lookup table set, and without one a launch with a dev buy is too large to send, even as two transactions. Nothing was signed. Launch without the dev buy, or ask whoever runs this site to set the table.",
    detail: error.message,
  });
}
/**
 * The SDK's refusals of a launch it will not build, in the form's words. The form's own checks come first (lib/
 * launch-extras.ts), so these are reached only when the chain says something the form could not know: USDC switched
 * off on the platform, or pump.fun starting coins somewhere else than when the floors were read.
 */
function refused(error: unknown, input: LaunchInput): ({ ok: false } & Failure) | null {
  if (!(error instanceof Error)) return null;
  const unit = PAIR_UNIT[input.extras.pair];
  const decimals = PAIR_DECIMALS[input.extras.pair];
  if (/switched off on this platform|does not list USDC/.test(error.message)) return fail({ kind: "invalid", reason: `${SAY.usdcOff}, so this launch was not built. Nothing was signed. Choose SOL as the pair and price it again.`, detail: error.message });
  const first = /first milestone must be at least (\d+)/.exec(error.message);
  if (first) return fail({ kind: "invalid", reason: `Burn milestones: the lowest reading allowed is ${wholeAtLeast(BigInt(first[1]), decimals).toLocaleString("en-US")} ${unit}, about 2.15 times the launch reading. Nothing was signed.`, detail: error.message });
  const dev = /releases dev tokens, so it must be at least (\d+)/.exec(error.message);
  if (dev) return fail({ kind: "invalid", reason: `Dev-lock milestones: dev tokens are only released after graduation. The lowest reading allowed is ${wholeAtLeast(BigInt(dev[1]), decimals).toLocaleString("en-US")} ${unit}. Nothing was signed.`, detail: error.message });
  // A hold has to start in the launch transaction, so the SDK builds such a launch as one transaction or not at all.
  if (/must fit in one transaction/.test(error.message)) return fail({ kind: "invalid", reason: HOLD.tooLarge, detail: error.message });
  if (/needs its claim keys/.test(error.message) || /the claim deadline must be/.test(error.message)) return fail({ kind: "invalid", reason: HELD.needsKeys, detail: error.message });
  if (/reserveDeadline must be/.test(error.message)) return fail({ kind: "invalid", reason: "The burn deadline has to be 7 to 730 days away when the launch is built, and this one no longer is. Nothing was signed. Price the launch again: that fixes a new deadline.", detail: error.message });
  // pump.fun counts a name, a ticker and the metadata link in bytes. The form counts the same way first (lib/launch.ts),
  // so this is reached only by a caller that skipped the form; it still gets the real reason, not a pointer at the extras.
  const text = /(name|symbol|uri) is (\d+) bytes, pump\.fun allows (\d+)/.exec(error.message);
  if (text) {
    const what = text[1] === "name" ? "names" : text[1] === "symbol" ? "tickers" : "metadata links";
    return fail({ kind: "invalid", reason: `pump.fun ${what} stop at ${text[3]} bytes. This one is ${text[2]}. Nothing was signed.`, detail: error.message });
  }
  if (/^invalid launch: /.test(error.message)) return fail({ kind: "invalid", reason: "This launch was refused before it was built, so nothing was signed. Check the extras step and price it again.", detail: error.message });
  return null;
}
const stale = (why: string) => fail({ kind: "invalid", reason: `This launch changed since it was priced: ${why}. Nothing was signed. Price it again.` });

/** A URI of exactly the length the real one will have, so the simulated rent matches the launch. */
const placeholderUri = () => `${CONFIG.siteUrl}/m/${"0".repeat(META.idChars)}.json`;

let factsRead: { at: number; value: Promise<LaunchFacts> } | null = null;
const FACTS_FOR_MS = 30_000;
/**
 * What the extras step needs from the chain before it can check a milestone or offer USDC: whether the platform has
 * USDC launches switched on, and for each pair what pump.fun gives a coin created now (where its price starts, the
 * reading at graduation, and the two floors the vault holds milestones to). Read when the step opens, kept 30 seconds.
 * Signs nothing and sends nothing. `fresh` asks the chain again whatever was kept.
 */
export function readLaunchFacts(opts: { fresh?: boolean } = {}): Promise<LaunchFacts> {
  if (!opts.fresh && factsRead && Date.now() - factsRead.at < FACTS_FOR_MS) return factsRead.value;
  const value = (async (): Promise<LaunchFacts> => {
    const { connection, programId } = await chain();
    const facts = (r: ResolvedLaunchQuote): PairFacts => {
      const gradCap = gradCapOf({ virtualToken: r.initialVirtualToken, virtualQuote: r.seed, realToken: r.initialRealToken });
      return { decimals: r.decimals, seed: r.seed, launchCap: (r.seed * FIXED_SUPPLY) / r.initialVirtualToken, gradCap, ...milestoneFloors(r.seed, gradCap) };
    };
    const [platform, sol] = await Promise.all([getPlatformState(connection, { programId }), resolveLaunchQuote(connection, { kind: "sol" })]);
    if (!platform) throw new Error("The platform's settings could not be read from the network.");
    let usdc: PairFacts | null = null;
    if (isQuoteKindAllowed(platform, QUOTE_USDC)) {
      // "pump.fun does not list USDC here" is an answer (USDC is off); any other failure is "not read", and is thrown.
      usdc = await resolveLaunchQuote(connection, { kind: "usdc" }).then(facts, (error: unknown) => {
        if (error instanceof Error && /does not list USDC/.test(error.message)) return null;
        throw error;
      });
    }
    return { sol: facts(sol), usdc };
  })();
  const read = { at: Date.now(), value };
  factsRead = read;
  value.catch(() => { if (factsRead === read) factsRead = null; });
  return value;
}

type Spend = { err: unknown; logs: string[] | null; took: number | null };
/** Simulates one transaction (unsigned) and reads what it would take from the wallet, its network fee included. */
async function spendOf(connection: Connection, transaction: VersionedTransaction, wallet: string, balance: number): Promise<Spend> {
  const sim = await connection.simulateTransaction(transaction, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [wallet] } });
  const after = sim.value.accounts?.[0]?.lamports;
  return { err: sim.value.err, logs: sim.value.logs, took: sim.value.err || typeof after !== "number" ? null : balance - after };
}
const feeOf = (transaction: VersionedTransaction) => transaction.message.header.numRequiredSignatures * SIGNATURE_FEE;

/** pump.fun's create instruction of a built launch, as a transaction of its own: it does not need the vault to exist. */
async function createOnly(connection: Connection, from: VersionedTransaction, tables: AddressLookupTableAccount[], launcher: PublicKey): Promise<VersionedTransaction> {
  const message = TransactionMessage.decompile(from.message, { addressLookupTableAccounts: tables });
  const create = message.instructions.find((ix) => ix.programId.equals(PUMP_PROGRAM_ID));
  if (!create) throw new Error("The launch that was built holds no pump.fun instruction, so there is nothing to price.");
  return (await buildUnsignedTransaction({ connection, payer: launcher, instructions: [create], lookupTables: tables, computeUnitLimit: 400_000 })).transaction;
}

/**
 * The rent of the accounts a dev buy opens (the vault's token accounts, and what pump.fun opens for a first buy), for
 * a launch too large for one transaction. Measured, not assumed: the same launch with a one-letter name and ticker is
 * built, and when that fits one transaction it is simulated whole; what it takes beyond the vault, the deposit and
 * its own coin's creation is the dev buy's part, which does not depend on the name. Null when no such stand-in fits.
 */
async function devBuyRent(connection: Connection, programId: PublicKey, tables: AddressLookupTableAccount[], input: LaunchInput, launcher: PublicKey, mint: PublicKey, balance: number, known: number, fixed: Fixed): Promise<number | null> {
  const standIn = await buildLaunchTransaction({ connection, programId, lookupTables: tables, ...launchParams({ ...input, name: "a", symbol: "a" }, launcher, mint, placeholderUri(), fixed) });
  if (!standIn.atomic) return null;
  const whole = standIn.transactions[0].transaction;
  const create = await createOnly(connection, whole, tables, launcher);
  const [all, alone] = await Promise.all([spendOf(connection, whole, launcher.toBase58(), balance), spendOf(connection, create, launcher.toBase58(), balance)]);
  if (all.took === null || alone.took === null) return null;
  const rent = all.took - feeOf(whole) - known - (alone.took - feeOf(create));
  return rent >= 0 ? rent : null;
}

/**
 * Prices a launch before any wallet opens: builds the real transaction with a stand-in metadata address,
 * simulates it, and reads what leaves the wallet. Signs nothing, sends nothing.
 */
export async function prepareLaunch(input: LaunchInput, launcherAddress: string, deps: Deps = {}): Promise<{ ok: true; session: LaunchSession } | ({ ok: false } & Failure)> {
  try {
    const { connection, programId, tables: configured } = await chain();
    const tables = deps.lookupTables ?? configured;
    const launcher = new PublicKey(launcherAddress);
    const mint = Keypair.generate();
    const x = input.extras;
    const usdc = x.pair === "usdc";
    const unit = PAIR_UNIT[x.pair];
    const decimals = PAIR_DECIMALS[x.pair];
    // The dev buy is paid in what the coin is priced in: lamports for a SOL coin, millionths of a USDC for a USDC coin.
    const devUnits = input.devBuy ? BigInt(Math.round(input.devBuy.amount * 10 ** decimals)) : BigInt(0);
    // A burn reserve's deadline is fixed here, once. Every later build of this launch uses the same one.
    // So are the claim keys of its held shares and their deadline. The keys are random and stay in this session.
    const priceAt = Date.now();
    const fixed: Fixed = { reserveDeadlineTs: reserveDeadlineAt(x, priceAt), testLimits: deps.testLimits, held: makeHeld(x, mint.publicKey.toBase58(), CONFIG.siteUrl, priceAt) };
    const heldShares = fixed.held?.keys.length ?? 0;
    const [balance, estimate, quoteBalance] = await Promise.all([
      connection.getBalance(launcher, "confirmed"),
      estimateLaunchCost(connection, { programId, quote: usdc ? USDC_QUOTE : SOL_QUOTE, devBuyAmount: devUnits, milestones: Boolean(x.burn || x.devMilestones), heldShares }),
      usdc ? connection.getAccountInfo(tokenAta(USDC_QUOTE.mint, launcher, USDC_QUOTE.tokenProgram), "confirmed").then((a) => (a ? Number(tokenAccountAmount(a.data)) : 0)) : 0,
    ]);
    // Lamports the launch is known to take before anything is simulated. A SOL dev buy is lamports; a USDC one is
    // USDC and is priced on its own line. The 0.01 SOL the SDK also lists for a SOL dev buy (refundableCushion) is lent
    // and handed back inside the dev buy, so it is not a cost: it is the "spare" the wallet must hold, checked in `enough`.
    const known = Number(estimate.vaultRent + estimate.milestonesRent + estimate.heldShareRent + estimate.inboxReserve + estimate.inboxQuoteAccountRent + (usdc ? BigInt(0) : estimate.devBuyAmount));
    const quoteTokens = Number(estimate.totalQuoteTokens);
    const spare = Number(estimate.refundableCushion);
    const baseLines: QuoteLine[] = [
      ...(input.devBuy && !usdc ? [{ label: "Dev buy", lamports: Number(estimate.devBuyAmount), note: "spent on your own coin, then locked" }] : []),
      { label: "Vault rent", lamports: Number(estimate.vaultRent), note: "keeps the vault account alive" },
      ...(estimate.milestonesRent > BigInt(0) ? [{ label: "Milestone table rent", lamports: Number(estimate.milestonesRent), note: "keeps the milestones account alive" }] : []),
      ...(estimate.heldShareRent > BigInt(0) ? [{ label: HELD.costLabel, lamports: Number(estimate.heldShareRent), note: HELD.costNote }] : []),
      { label: "Inbox reserve", lamports: Number(estimate.inboxReserve), note: "keeps the vault's inbox alive" },
      ...(estimate.inboxQuoteAccountRent > BigInt(0) ? [{ label: `Inbox ${unit} account rent`, lamports: Number(estimate.inboxQuoteAccountRent), note: `the account the vault receives ${unit} in` }] : []),
    ];
    const usedTables = deps.noLookupTable ? [] : tables;
    const heldBps = new Map(heldRows(x).map((h) => [h.slot, h.bps]));
    const of = { unit, decimals, quoteTokens, quoteBalance, reserveDeadlineTs: fixed.reserveDeadlineTs, held: (fixed.held?.keys ?? []).map((k) => ({ slot: k.slot, bps: heldBps.get(k.slot) ?? 0, deadlineTs: fixed.held!.deadlineTs })) };
    type Priced = Pick<Quote, "atomic" | "transactions" | "binding" | "platformFeeBps" | "devBuy" | "rulesDigest" | "buybackMaxSpend" | "launchReading" | "graduationReading">;
    const short = (plan: Priced | null): LaunchSession => ({
      mint, launcher: launcherAddress, tables: usedTables, ...fixed,
      quote: {
        mint: mint.publicKey.toBase58(), atomic: plan?.atomic ?? true, transactions: plan?.transactions ?? [], binding: plan?.binding ?? null, exact: false, secondUnpriced: false, marginLamports: 0,
        totalLamports: known + 2 * SIGNATURE_FEE, lines: [...baseLines, { label: "Network fee", lamports: 2 * SIGNATURE_FEE, note: "two signatures" }],
        balanceLamports: balance, enough: false, platformFeeBps: plan?.platformFeeBps ?? null, devBuy: plan?.devBuy ?? null, ...of,
        rulesDigest: plan?.rulesDigest ?? null, buybackMaxSpend: plan?.buybackMaxSpend ?? null, launchReading: plan?.launchReading ?? null, graduationReading: plan?.graduationReading ?? null,
      },
    });
    // Pricing pump.fun's side needs a simulation, and a simulation needs a wallet that can pay for it, in SOL and,
    // for a USDC dev buy, in USDC.
    if (balance < known + 2 * SIGNATURE_FEE || quoteBalance < quoteTokens) return { ok: true, session: short(null) };

    const plan = await buildLaunchTransaction({ connection, programId, lookupTables: usedTables, ...launchParams(input, launcher, mint.publicKey, placeholderUri(), fixed) });
    // This form offers SOL and USDC. Anything else (a custom pair) is refused here: no figure below would be true for it.
    if (isCustomQuote(plan.quote) || plan.quoteDecimals !== decimals || isSolQuote(plan.quote) === usdc) return fail({ kind: "invalid", reason: "This launch was built on a pair this form does not offer. Nothing was signed." });
    const transactions = plan.transactions.map((t) => ({ label: t.label, bytes: t.bytes, does: steps(t.label, input, launcherAddress) }));
    const devBuy = plan.devBuy ? { units: Number(plan.devBuy.amount), minTokens: wholeTokens(plan.devBuy.minTokensOut), expectedTokens: wholeTokens(plan.devBuy.expectedTokensBeforeFees), minTokensBase: plan.devBuy.minTokensOut.toString() } : null;
    const priced: Priced = {
      atomic: plan.atomic, transactions, binding: plan.binding, platformFeeBps: plan.platformFeeBps, devBuy, rulesDigest: rulesDigest(plan),
      buybackMaxSpend: Number(plan.rules.buybackMaxSpend), launchReading: Number(plan.launchMarketCap), graduationReading: Number(plan.graduationMarketCap),
    };
    const first = plan.transactions[0];
    const sim = await spendOf(connection, first.transaction, launcherAddress, balance);
    if (sim.err) {
      if (isInsufficientFunds(sim.err, sim.logs)) return { ok: true, session: short(priced) };
      // Only the chain can tell that a team wallet is a program: the vault refuses it when the vault is made.
      // With no team the vault is sent the payout wallet as its one member, so the same refusal is about that wallet.
      if (sim.logs?.some((line) => /InvalidTeam/.test(line))) return fail({ kind: "simulation", reason: `${x.team ? SAY.teamProgram : SAY.payoutProgram} Nothing was signed.` });
      return fail(failureFromChain(sim.err, sim.logs, { ...decodeOpts(), stage: "The launch did not pass its simulation, so no wallet was opened" }));
    }
    if (sim.took === null) return fail({ kind: "network", reason: "The RPC node simulated the launch but did not report the wallet's balance afterwards, so there is no exact cost to show." });
    // Every transaction of the plan is signed by the wallet and by the mint key: one fee per signature.
    const two = plan.transactions.length > 1;
    const later = plan.transactions.slice(1).reduce((sum, t) => sum + t.signers.length * SIGNATURE_FEE, 0);
    const fees = first.signers.length * SIGNATURE_FEE + later;

    // The second transaction of two (pump.fun's create and the binding) cannot be simulated before the vault exists.
    // Its two parts can: pump.fun's create on its own, which needs no vault (the creator is only an address), and the
    // accounts a dev buy opens, measured on a stand-in launch that fits one transaction. A create that pump.fun would
    // refuse (a name over its byte limit, say) stops here, before any wallet opens and before any vault is made.
    let secondRent = 0;
    let secondUnpriced = false;
    if (two) {
      const create = await createOnly(connection, plan.transactions[1].transaction, usedTables, launcher);
      const alone = await spendOf(connection, create, launcherAddress, balance);
      if (alone.err) {
        if (isInsufficientFunds(alone.err, alone.logs)) return { ok: true, session: short(priced) };
        return fail(failureFromChain(alone.err, alone.logs, { ...decodeOpts(), stage: "The transaction that creates the coin on pump.fun did not pass its simulation, so no wallet was opened and no vault was made" }));
      }
      if (alone.took === null) return fail({ kind: "network", reason: "The RPC node simulated the coin's creation but did not report the wallet's balance afterwards, so there is no exact cost to show." });
      secondRent = alone.took - feeOf(create);
      if (plan.binding === "dev-buy") {
        const opened = await devBuyRent(connection, programId, usedTables, input, launcher, mint.publicKey, balance, known, fixed).catch(() => null);
        if (opened === null) secondUnpriced = true;
        else secondRent += opened;
      }
    }
    const margin = secondUnpriced ? UNPRICED_BINDING_MARGIN : 0;
    // What the simulations took from the wallet, network fees included (the end-to-end test checks this against real
    // launches, one transaction and two).
    const total = sim.took + later + secondRent;
    const pump = total - known - fees;
    const lines: QuoteLine[] = [
      ...baseLines,
      ...(pump > 0 ? [{ label: "Other account rent", lamports: pump, note: !input.devBuy ? "the coin's accounts on pump.fun" : secondUnpriced ? "the coin's accounts on pump.fun. The accounts the dev buy opens are not in this figure" : "the coin's accounts on pump.fun, and the accounts the dev buy opens" }] : []),
      { label: "Network fee", lamports: fees, note: two ? "two transactions, two signatures each" : "one transaction, two signatures" },
    ];
    return {
      ok: true,
      session: {
        mint, launcher: launcherAddress, tables: usedTables, ...fixed,
        quote: { mint: mint.publicKey.toBase58(), ...priced, ...of, exact: true, secondUnpriced, marginLamports: margin, totalLamports: total, lines, balanceLamports: balance, enough: balance >= total + spare + margin && quoteBalance >= quoteTokens },
      },
    };
  } catch (error) {
    return tooLarge(error, Boolean(CONFIG.lookupTable) && !deps.noLookupTable) ?? refused(error, input) ?? fail(failureFromThrown(error, "Pricing the launch"));
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

export type Built = { transaction: VersionedTransaction; recentBlockhash: string; lastValidBlockHeight: number | null };
type Signed = { ok: true; signed: VersionedTransaction; signature: string; unchanged: boolean };

/**
 * The wallet signs first, then any key held here (the mint) signs the same message. Nothing is sent. A failure here
 * always means this transaction never left the page.
 */
async function signBuilt(built: Built, signer: Signer, extra: Keypair[], what: string): Promise<Signed | ({ ok: false } & Failure)> {
  let signed: VersionedTransaction;
  try {
    signed = VersionedTransaction.deserialize(await signer.signTransaction(built.transaction.serialize()));
  } catch (error) {
    return fail(failureFromThrown(error, what));
  }
  const unchanged = sameBytes(signed.message.serialize(), built.transaction.message.serialize());
  if (extra.length) {
    // The mint key signs only the message the site built. A wallet that rewrote it gets nothing sent.
    if (!unchanged) return fail({ kind: "wallet", reason: `${what}: the wallet changed the transaction before signing it, so it was not sent. Nothing left your wallet.` });
    signed.sign(extra);
  }
  if (signed.signatures[0].every((b) => b === 0)) return fail({ kind: "wallet", reason: `${what}: the wallet gave the transaction back without its signature, so it was not sent.` });
  // The signature is known before anything is sent: it is the wallet's signature inside the signed transaction.
  return { ok: true, signed, signature: base58Encode(signed.signatures[0]), unchanged };
}

/**
 * Sends a signed transaction and watches it until it is in a block or its blockhash has expired. Never reports
 * success without a confirmed signature.
 */
async function sendSigned(connection: Connection, built: Built, { signed, signature, unchanged }: Signed, what: string, on: (stage: "send" | "confirm") => void, untouched = "nothing left your wallet"): Promise<Sent> {
  // If the wallet rewrote a transaction only it signs, its blockhash is the wallet's; a fresh one, read before
  // sending, is a safe upper bound for how long it can still land.
  let bound: { blockhash: string; lastValidBlockHeight: number };
  try {
    bound = unchanged && built.lastValidBlockHeight !== null
      ? { blockhash: built.recentBlockhash, lastValidBlockHeight: built.lastValidBlockHeight }
      : await connection.getLatestBlockhash("confirmed");
  } catch (error) {
    return fail(failureFromThrown(error, `${what} was not sent`));
  }
  const pending: Pending = { signature, lastValidBlockHeight: bound.lastValidBlockHeight };
  const look = () => lookUp(connection, signature);
  const onChainFailure = async (err: unknown): Promise<Sent> => {
    const tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    return fail({ ...failureFromChain(err, tx?.meta?.logMessages, { ...decodeOpts(), stage: `${what} reached the chain and failed there. Only the network fee was spent` }), detail: `signature ${signature}` });
  };
  // From here on the transaction may be on its way. Nothing below may say "nothing happened" unless the network
  // itself said so: every other ending carries `sent`, and the page asks again instead of guessing.
  const unknown = (reason: string): Sent => fail({ kind: "unconfirmed", reason, detail: `signature ${signature}`, sent: pending });

  on("send");
  try {
    await connection.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed", maxRetries: 5 });
  } catch (error) {
    const refused = error instanceof SendTransactionError ? errFromSendMessage(error.message) ?? error.message : null;
    if (error instanceof SendTransactionError && refused !== "AlreadyProcessed") {
      // The node answered, and its answer was no: it simulated the transaction and did not pass it on.
      const logs = error.logs ?? (await error.getLogs(connection).catch(() => null)) ?? [];
      return fail(failureFromChain(refused, logs, { ...decodeOpts(), stage: `${what} was refused by the network before it was sent, so ${untouched}` }));
    }
    // No answer came back (the connection dropped), or the node says it has this transaction already.
    // Either way it may have landed: look once, and if that does not settle it, say that it is not known.
    const state = await look().catch(() => "unknown" as const);
    if (state === "ok") return { ok: true, signature };
    if (state === "failed") return onChainFailure("the transaction failed");
    return unknown(`${what} was handed to the network, and the connection dropped before the network answered. It may or may not have landed.`);
  }

  on("confirm");
  try {
    const result = await connection.confirmTransaction({ signature, ...bound }, "confirmed");
    if (result.value.err) return onChainFailure(result.value.err);
    return { ok: true, signature };
  } catch (error) {
    // One more look before saying anything: a confirmation that was missed must not become a second launch.
    const state = await look().catch(() => "unknown" as const);
    if (state === "ok") return { ok: true, signature };
    if (state === "failed") return onChainFailure("the transaction failed");
    // "It can no longer land" is only true when both halves are known: the blockhash has expired AND the
    // network, asked just now, has no record of the signature at all.
    if (error instanceof TransactionExpiredBlockheightExceededError && state === "absent") {
      return fail({ kind: "expired", reason: `${what}: it was sent, but the network did not put it in a block before its blockhash expired. It can no longer land, and ${untouched}.`, detail: `signature ${signature}` });
    }
    if (error instanceof TransactionExpiredBlockheightExceededError) {
      return unknown(`${what} was sent and its blockhash has since expired, but the network ${state === "pending" ? "has seen the transaction and not confirmed it yet" : "did not say whether it landed first"}. It may or may not have landed.`);
    }
    return unknown(`${what} was sent, but this page lost track of it before the network answered. It may or may not have landed.`);
  }
}


/** Sign, send and confirm one transaction. */
export async function signSendConfirm(connection: Connection, built: Built, signer: Signer, extra: Keypair[], what: string, on: (stage: "sign" | "send" | "confirm") => void): Promise<Sent> {
  on("sign");
  const signed = await signBuilt(built, signer, extra, what);
  if (!signed.ok) return signed;
  return sendSigned(connection, built, signed, what, on);
}

/** What the network says about one signature right now. Throws when the network does not answer. */
async function lookUp(connection: Connection, signature: string): Promise<"ok" | "failed" | "pending" | "absent"> {
  const status = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
  if (!status) return "absent";
  if (status.err) return "failed";
  return status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized" ? "ok" : "pending";
}

export type SentCheck = { state: "landed" } | { state: "failed" } | { state: "gone" } | { state: "unknown"; reason: string };
/**
 * Asks the network again about a transaction whose fate was not known. `gone` means it never landed and never
 * can: the network has no record of it and the finalized chain is past the last block it was valid for.
 */
export async function checkSent(pending: Pending): Promise<SentCheck> {
  try {
    const { connection } = await chain();
    const state = await lookUp(connection, pending.signature);
    if (state === "ok") return { state: "landed" };
    if (state === "failed") return { state: "failed" };
    if (state === "pending") return { state: "unknown", reason: "The network has seen the transaction and has not confirmed it yet. Check again in a few seconds." };
    if (pending.lastValidBlockHeight === null) return { state: "unknown", reason: "The network has no record of the transaction yet, and this page does not know when it stops being valid. Look for the signature in an explorer." };
    const height = await connection.getBlockHeight("finalized");
    if (height > pending.lastValidBlockHeight) return { state: "gone" };
    return { state: "unknown", reason: `The network has no record of the transaction yet, and it can still land for about ${Math.max(1, Math.ceil(((pending.lastValidBlockHeight - height) * 0.4) / 60))} more minute(s). Check again then.` };
  } catch (error) {
    return { state: "unknown", reason: failureFromThrown(error, "Checking the transaction").reason };
  }
}

/**
 * The follow-up to a launch with a transaction whose fate was "not known". Says what is true now, read from the
 * chain and not from which transaction was being watched: launched (the coin exists), half done (the vault exists
 * and the coin does not), failed, never landed, or still not known. Only "never landed" and "failed" with no vault
 * free the page to price a new launch.
 */
export async function checkLaunch(session: LaunchSession, pending: Pending): Promise<LaunchOutcome> {
  const mint = session.mint.publicKey.toBase58();
  const vaultSignature = session.progress?.vaultSignature ?? null;
  const checked = await checkSent(pending);
  if (checked.state === "unknown") return fail({ kind: "unconfirmed", reason: checked.reason, detail: `signature ${pending.signature}`, sent: pending });
  try {
    const { connection, programId } = await chain();
    const [coin, vault] = await Promise.all([connection.getAccountInfo(session.mint.publicKey, "confirmed"), getVaultState(connection, session.mint.publicKey, { programId })]);
    // The coin exists: the transaction that creates it also binds the vault, so the launch is whole.
    if (coin) {
      if (checked.state !== "landed") return fail({ kind: "unconfirmed", reason: "The network has no record of that transaction succeeding, but the coin's address is in use. Look it up in an explorer before doing anything else.", detail: `mint ${mint}`, sent: pending });
      forgetHalfLaunch(mint);
      return { ok: true, mint, signature: pending.signature, vaultSignature: vaultSignature === pending.signature ? null : vaultSignature };
    }
    // No coin, but a vault: the first of two transactions landed and the second did not (or was never sent).
    if (vault) {
      if (session.progress && !session.progress.vaultSignature && checked.state === "landed") session.progress.vaultSignature = pending.signature;
      const why = checked.state === "landed" ? "The vault's transaction landed. The coin's transaction after it was not sent." : checked.state === "failed" ? "The coin's transaction reached the chain and failed there." : "The coin's transaction never landed, and its blockhash has expired, so it can no longer land.";
      return { ...fail({ kind: "unconfirmed", reason: `${why} No coin exists. The vault holds what the launch put in it.` }), partial: { mint, signature: session.progress?.vaultSignature ?? pending.signature } };
    }
    // Neither a coin nor a vault, and the transaction certainly did not land: there is nothing left to find again.
    if (checked.state === "failed" || checked.state === "gone") forgetHalfLaunch(mint);
    if (checked.state === "failed") return fail({ kind: "simulation", reason: "The launch reached the chain and failed there. Only the network fee was spent.", detail: `signature ${pending.signature}` });
    if (checked.state === "gone") return fail({ kind: "expired", reason: "The launch never landed, and its blockhash has expired, so it can no longer land. Nothing left your wallet.", detail: `signature ${pending.signature}` });
    return fail({ kind: "unconfirmed", reason: "The network says the transaction landed, but neither the coin nor its vault can be read yet. Check again in a few seconds.", detail: `signature ${pending.signature}`, sent: pending });
  } catch (error) {
    return fail({ ...failureFromThrown(error, "Reading the coin and its vault"), sent: pending });
  }
}

/**
 * Money a launch left in a vault that only the launching wallet can move, read from the chain. Null when there is
 * none, or when `wallet` is not the vault's authority.
 *   unbound   the vault exists and its coin was never created (the first of two transactions landed, the second did
 *             not). Closing the vault returns everything the launch put in. `amount` is the dev buy deposit in it.
 *   dev-buy   the vault is bound and a dev buy deposit is still waiting in it (not a state this site's launch can
 *             leave, since the dev buy is part of the binding; a launch made another way can). The buy can be made
 *             at the current price, or the deposit taken back unless a milestone hands dev tokens to holders.
 * `amount` is in the vault's quote token, with its decimals and its name, so it is never printed as SOL by mistake.
 */
export type Recovery = { kind: "unbound" | "dev-buy"; amount: number; decimals: number; unit: string; canRefund: boolean };
export async function vaultRecovery(mintAddress: string, wallet: string): Promise<Recovery | null> {
  const { connection, programId } = await chain();
  const mint = new PublicKey(mintAddress);
  const vault = await getVaultState(connection, mint, { programId });
  if (!vault || vault.authority.toBase58() !== wallet) return null;
  const amount = Number(vault.devBuyPendingAmount);
  const unit = quoteSymbol(vault.quote.kind, vault.quote.mint.toBase58());
  if (!vault.active) {
    // Only when pump.fun has not created the coin: a vault whose coin exists may still be bound, and is not ours to close.
    const curve = await connection.getAccountInfo(bondingCurvePda(mint), "confirmed");
    if (curve) return null;
    // quoteDecimals is 0 until a vault is bound; SOL and USDC are the quotes whose decimals are known without it
    return { kind: "unbound", amount, decimals: isSolQuote(vault.quote) ? 9 : vault.quote.kind === QUOTE_USDC ? PAIR_DECIMALS.usdc : vault.quoteDecimals, unit, canRefund: true };
  }
  if (vault.devBuyDone || vault.devBuyPendingAmount === BigInt(0)) return null;
  return { kind: "dev-buy", amount, decimals: vault.quoteDecimals, unit, canRefund: !vault.devHasShares };
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}
const base64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));

async function defaultUpload(form: FormData): Promise<{ uri: string }> {
  const response = await fetch("/api/metadata", { method: "POST", body: form });
  const body = (await response.json().catch(() => null)) as { uri?: string; error?: string } | null;
  if (!response.ok || !body?.uri) throw new UploadError(body?.error ?? `The site answered ${response.status} to the upload.`);
  return { uri: body.uri };
}
export class UploadError extends Error {}

/** Has the wallet sign the upload message, then stores the picture and description on the platform. */
async function uploadMetadata(input: LaunchInput, signer: Signer, deps: Deps, on: (stage: Stage) => void): Promise<{ ok: true; uri: string } | ({ ok: false } & Failure)> {
  if (!input.image) return fail({ kind: "invalid", reason: "Image: pick a picture for the coin first." });
  const image = new Uint8Array(await input.image.arrayBuffer());
  // Line breaks are sent as LF: it is what the server hashes, whatever the form encoding does to them on the way.
  const fields = { name: input.name, symbol: input.symbol, description: input.description.replace(/\r\n?/g, "\n") };
  const message = uploadMessage(signer.address, toHex(await sha256(contentBytes(fields, image))), new Date().toISOString(), CONFIG.siteUrl, CONFIG.cluster ?? "");
  on("message");
  let signature: Uint8Array;
  try {
    signature = await signer.signMessage(new TextEncoder().encode(message));
  } catch (error) {
    return fail(failureFromThrown(error, "Signing the upload message"));
  }
  on("upload");
  const form = new FormData();
  form.set("name", fields.name);
  form.set("symbol", fields.symbol);
  form.set("description", fields.description);
  form.set("message", message);
  form.set("signature", base64(signature));
  form.set("image", new Blob([image as BlobPart], { type: input.image.type }), `image.${IMAGE_EXT[input.image.type] ?? "bin"}`);
  try {
    const { uri } = await (deps.upload ?? defaultUpload)(form);
    if (uri.length > META.uriChars) return fail({ kind: "upload", reason: `The metadata address is ${uri.length} characters and pump.fun stops at ${META.uriChars}, so the launch was not built.` });
    return { ok: true, uri };
  } catch (error) {
    if (error instanceof UploadError) return fail({ kind: "upload", reason: `The picture and description were not saved: ${error.message} Nothing was sent to the chain.` });
    return fail(failureFromThrown(error, "Saving the picture and description"));
  }
}

/** The launch itself. `session` comes from prepareLaunch, so the mint is the one that was shown and priced. */
export async function executeLaunch(input: LaunchInput, signer: Signer, session: LaunchSession, on: (stage: Stage) => void = () => {}, deps: Deps = {}): Promise<LaunchOutcome> {
  let connection: Connection, programId: PublicKey, plan: Awaited<ReturnType<typeof buildLaunchTransaction>>;
  const tables = deps.noLookupTable ? [] : session.tables;
  let sent: Sent;
  try {
    if (session.launcher !== signer.address) return fail({ kind: "wallet", reason: "The connected wallet changed after this launch was priced. Price it again." });
    if (!session.quote.exact || !session.quote.enough || session.quote.platformFeeBps === null) return fail({ kind: "invalid", reason: "This launch has no exact price yet. Price it again." });
    ({ connection, programId } = await chain());
    // A mint that already exists means this exact launch already landed: never send it twice.
    if (await connection.getAccountInfo(session.mint.publicKey, "confirmed")) return fail({ kind: "invalid", reason: "This launch's coin already exists on the chain. Price a new launch to make another." });

    // Built with the lookup table that was read when it was priced, and never for a higher platform fee than the
    // one that was shown. Built once before the wallet opens, so a launch that changed costs no signature.
    const launcher = new PublicKey(signer.address);
    const build = (uri: string) => buildLaunchTransaction({ connection, programId, lookupTables: tables, maxPlatformFeeBps: session.quote.platformFeeBps ?? undefined, ...launchParams(input, launcher, session.mint.publicKey, uri, session) });
    const changed = (error: unknown) => (error instanceof Error && /platform fee is \d+ bps, above/.test(error.message) ? stale("the platform fee went up") : null);
    try {
      const early = planMismatch(session.quote, await build(placeholderUri()));
      if (early) return stale(early);
    } catch (error) {
      return changed(error) ?? tooLarge(error, tables.length > 0) ?? refused(error, input) ?? fail(failureFromThrown(error, "Building the launch"));
    }

    const uploaded = await uploadMetadata(input, signer, deps, on);
    if (!uploaded.ok) return uploaded;

    on("build");
    try {
      plan = await build(uploaded.uri);
    } catch (error) {
      return changed(error) ?? tooLarge(error, tables.length > 0) ?? refused(error, input) ?? fail(failureFromThrown(error, "Building the launch"));
    }
    const late = planMismatch(session.quote, plan);
    if (late) return stale(late);
    session.progress = { input, uri: uploaded.uri, vaultSignature: null };
    if (plan.transactions.length === 1) {
      sent = await signSendConfirm(connection, built(plan, 0), signer, [session.mint], "The launch", on);
      return sent.ok ? { ok: true, mint: session.mint.publicKey.toBase58(), signature: sent.signature, vaultSignature: null } : sent;
    }
    if (plan.transactions.length !== 2) return fail({ kind: "invalid", reason: `This launch was built as ${plan.transactions.length} transactions, which this page does not know how to send. Nothing was signed.` });
  } catch (error) {
    // Everything in this block runs before any launch transaction is handed to the network.
    return fail(failureFromThrown(error, "The launch"));
  }
  return sendTwo(connection, plan, signer, session, on);
}

const built = (plan: { transactions: { transaction: VersionedTransaction }[]; recentBlockhash: string; lastValidBlockHeight: number | null }, index: number): Built =>
  ({ transaction: plan.transactions[index].transaction, recentBlockhash: plan.recentBlockhash, lastValidBlockHeight: plan.lastValidBlockHeight });
const STILL_THERE = "this transaction took nothing from your wallet. The vault from the first one is still there";

/**
 * The two-transaction launch: "init-vault", then "create" (pump.fun's create and the binding). Both are signed by the
 * wallet and the mint key before either is sent, so saying no to the second one in the wallet leaves nothing behind.
 * The first is sent and confirmed, then the second. The second fails as a whole without the first, so a coin is
 * never created here without its vault bound. If the first lands and the second does not, the result is `partial`:
 * no coin, and a vault that finishLaunch can complete or closeUnboundVault can empty.
 */
async function sendTwo(connection: Connection, plan: Awaited<ReturnType<typeof buildLaunchTransaction>>, signer: Signer, session: LaunchSession, on: (stage: Stage) => void): Promise<LaunchOutcome> {
  const mint = session.mint.publicKey.toBase58();
  on("vault-sign");
  const first = await signBuilt(built(plan, 0), signer, [session.mint], "The vault's transaction");
  if (!first.ok) return first;
  on("create-sign");
  const second = await signBuilt(built(plan, 1), signer, [session.mint], "The coin's transaction");
  if (!second.ok) return second;

  // From the next line on a vault may exist that only this wallet can empty. Its address is written down in this
  // browser first (lib/launch-memory.ts), so a reload or a closed tab does not lose the way back to it.
  rememberHalfLaunch({ mint, launcher: session.launcher, vaultSignature: first.signature });
  const vault = await sendSigned(connection, built(plan, 0), first, "The vault's transaction", (s) => on(s === "send" ? "vault-send" : "vault-confirm"));
  // Not confirmed: either it certainly did not land (nothing exists) or it is not known (the page asks again, see checkLaunch).
  if (!vault.ok) {
    if (!vault.sent) forgetHalfLaunch(mint);
    return vault;
  }
  if (session.progress) session.progress.vaultSignature = vault.signature;

  // The vault exists now, whatever happens next. From here on every ending, a thrown error included, reports it.
  const partial = { mint, signature: vault.signature };
  try {
    const coin = await sendSigned(connection, built(plan, 1), second, "The coin's transaction", (s) => on(s === "send" ? "create-send" : "create-confirm"), STILL_THERE);
    if (coin.ok) {
      forgetHalfLaunch(mint);
      return { ok: true, mint, signature: coin.signature, vaultSignature: vault.signature };
    }
    // Not known whether it landed: no "half done" yet, because it may be whole. The page asks the network again.
    if (coin.sent) return coin;
    return { ...coin, partial };
  } catch (error) {
    return { ...fail(failureFromThrown(error, "The coin's transaction")), partial };
  }
}

/**
 * After a two-transaction launch whose second transaction did not land: build the coin's transaction again, for the
 * same mint and the same metadata, sign it and send it. Needs the session of that launch, because the mint key in it
 * must sign. Nobody can have traded a coin that does not exist, so the dev buy is still the first trade.
 */
export async function finishLaunch(session: LaunchSession, signer: Signer, on: (stage: Stage) => void = () => {}): Promise<Sent> {
  try {
    const progress = session.progress;
    if (!progress) return fail({ kind: "invalid", reason: "This page no longer holds that launch, so it cannot finish it. Close the vault to take everything back." });
    if (session.launcher !== signer.address) return fail({ kind: "wallet", reason: "Connect the wallet that started this launch. Only it can finish it." });
    const { connection, programId } = await chain();
    if (await connection.getAccountInfo(session.mint.publicKey, "confirmed")) return fail({ kind: "invalid", reason: "This launch's coin already exists on the chain. There is nothing left to finish." });
    const vault = await getVaultState(connection, session.mint.publicKey, { programId });
    if (!vault) return fail({ kind: "invalid", reason: "This launch's vault is not on the chain any more, so there is nothing to finish. Price a new launch." });
    // Only the "create" transaction of this plan is used, and it carries no platform fee: the fee this launch pays was
    // fixed in the vault when the vault was made. So no fee ceiling is passed. A platform fee raised since then must
    // not stop the coin from being created (the SDK refuses to build anything above a ceiling it is given).
    // (The SOL pair can never be switched off: the program keeps its bit set. USDC can be: a half-done USDC launch whose
    // pair was switched off in between cannot be finished here, and its vault is closed instead, which returns the USDC.)
    let plan: Awaited<ReturnType<typeof buildLaunchTransaction>>;
    try {
      plan = await buildLaunchTransaction({ connection, programId, lookupTables: session.tables, ...launchParams(progress.input, new PublicKey(signer.address), session.mint.publicKey, progress.uri, session) });
    } catch (error) {
      // The SDK checks "7 to 730 days from now" on every build, also on this one, though the vault already holds the
      // deadline and the coin's transaction does not carry it. Pricing again cannot help: the vault is the old one.
      if (error instanceof Error && /reserveDeadline must be/.test(error.message)) {
        return fail({ kind: "invalid", reason: "This launch's burn deadline is now less than 7 days away, and this page can no longer build the coin's transaction for it. Nothing was signed. Close the vault to take everything back, then price a new launch.", detail: error.message });
      }
      throw error;
    }
    const index = plan.transactions.findIndex((t) => t.label === "create");
    if (index < 0) return fail({ kind: "invalid", reason: "The launch would now be built as one transaction, which cannot follow a vault that already exists. Close the vault to take everything back, then price a new launch." });
    const sent = await signSendConfirm(connection, built(plan, index), signer, [session.mint], "The coin's transaction", (s) => on(s === "sign" ? "create-sign" : s === "send" ? "create-send" : "create-confirm"));
    if (sent.ok) forgetHalfLaunch(session.mint.publicKey.toBase58());
    return sent;
  } catch (error) {
    return fail(failureFromThrown(error, "The coin's transaction"));
  }
}

/**
 * Closes a vault whose coin was never created and returns everything the launch put in it (the dev buy deposit, the
 * vault's rent, the inbox reserve) to the launching wallet. The program refuses it for a vault that can still be bound
 * to an existing coin.
 */
export async function closeUnboundVault(mintAddress: string, signer: Signer, on: (stage: Stage) => void = () => {}): Promise<Sent> {
  try {
    const { connection, programId } = await chain();
    const authority = new PublicKey(signer.address);
    const ix = await closeUnboundVaultInstruction({ connection, programId }, { mint: new PublicKey(mintAddress), authority });
    const tx = await buildUnsignedTransaction({ connection, payer: authority, instructions: [ix], computeUnitLimit: 100_000 });
    const sent = await signSendConfirm(connection, tx, signer, [], "Closing the vault", on);
    if (sent.ok) forgetHalfLaunch(mintAddress);
    return sent;
  } catch (error) {
    return fail(failureFromThrown(error, "Closing the vault"));
  }
}

/** A deposit waiting in a bound vault (see vaultRecovery): the dev buy, at the price the curve has now. */
export async function retryDevBuy(mintAddress: string, signer: Signer, on: (stage: Stage) => void = () => {}): Promise<Sent> {
  try {
    const { connection, programId, tables } = await chain();
    const mint = new PublicKey(mintAddress);
    const authority = new PublicKey(signer.address);
    // Someone may have bought since the launch, so the floor is quoted from the curve as it is now, in the vault's own quote token.
    const vault: VaultState | null = await getVaultState(connection, mint, { programId });
    if (!vault) return fail({ kind: "invalid", reason: "This coin has no vault on this network." });
    if (!vault.active) return fail({ kind: "invalid", reason: "This vault is not bound to a coin, so there is nothing to buy. It can be closed instead." });
    if (vault.devBuyDone || vault.devBuyPendingAmount === BigInt(0)) return fail({ kind: "invalid", reason: "There is no dev buy waiting in this vault. It was already bought or already refunded." });
    const market = await getCoinMarket(connection, mint, { programId, quoteMint: vault.quote.mint });
    if (!market.curve || market.curve.complete) return fail({ kind: "invalid", reason: "The coin has left the bonding curve, so the dev buy can only be refunded." });
    const fees = await fetchPumpFees(connection, { configProgram: PUMP_PROGRAM_ID, marketCap: curveMarketCap(market.curve), payer: authority, quoteMint: vault.quote.mint });
    const quoted = minOutFloor(market.curve.virtualToken, market.curve.virtualQuote, vault.devBuyPendingAmount, totalFeeBps(fees), BigInt(DEV_BUY_SLIPPAGE_BPS));
    // The vault is bound, so the buy is checked against the seed it was bound with: the same value as both ends of the range.
    const ix = await devBuyInstruction({ connection, programId }, { mint, authority, quote: vault.quote, minTokensOut: quoted > BigInt(0) ? quoted : BigInt(1), minSeed: vault.seed, maxSeed: vault.seed, hasMilestones: vault.hasMilestones });
    const tx = await buildUnsignedTransaction({ connection, payer: authority, instructions: [ix], lookupTables: tables, computeUnitLimit: 400_000 });
    return await signSendConfirm(connection, tx, signer, [], "The dev buy", on);
  } catch (error) {
    // Nothing was signed if this is reached: signSendConfirm reports its own endings and does not throw.
    return fail(failureFromThrown(error, "The dev buy was not sent"));
  }
}

/** A deposit waiting in a bound vault: take it back out. The program refuses this on a vault whose milestones hand dev tokens to holders. */
export async function cancelDevBuy(mintAddress: string, signer: Signer, on: (stage: Stage) => void = () => {}): Promise<Sent> {
  try {
    const { connection, programId } = await chain();
    const authority = new PublicKey(signer.address);
    const ix = await cancelDevBuyInstruction({ connection, programId }, { mint: new PublicKey(mintAddress), authority });
    const tx = await buildUnsignedTransaction({ connection, payer: authority, instructions: [ix], computeUnitLimit: 100_000 });
    return await signSendConfirm(connection, tx, signer, [], "The refund", on);
  } catch (error) {
    return fail(failureFromThrown(error, "The refund"));
  }
}

/** `amount` is in the coin's quote token (lamports for a SOL coin), exactly as the round's leaf has it. */
export type ClaimTicket = { mint: string; epochId: string; index: number; amount: string; proof: string[] };

/**
 * Sends one holder's claim for one round of fee rewards. The reward goes to the wallet in the leaf, whoever sends
 * this. On a coin priced in a token the payout is that token: the connected wallet pays for the holder's token
 * account when it does not exist yet (the program creates it in the same instruction).
 */
export async function claimReward(ticket: ClaimTicket, signer: Signer, on: (stage: Stage) => void = () => {}): Promise<Sent> {
  try {
    const { connection, programId } = await chain();
    const holder = new PublicKey(signer.address);
    const mint = new PublicKey(ticket.mint);
    const vault = await getVaultState(connection, mint, { programId });
    if (!vault) return fail({ kind: "invalid", reason: "This coin has no vault on this network." });
    const ix = await claimRewardInstruction({ connection, programId }, {
      mint, epochId: BigInt(ticket.epochId), index: ticket.index, holder, quote: vault.quote,
      amount: BigInt(ticket.amount), proof: ticket.proof.map((p) => fromHex(p)),
      ...(isSolQuote(vault.quote) ? {} : { payer: holder, createIfMissing: true }),
    });
    const tx = await buildUnsignedTransaction({ connection, payer: holder, instructions: [ix], computeUnitLimit: isSolQuote(vault.quote) ? 100_000 : 200_000 });
    return await signSendConfirm(connection, tx, signer, [], "The claim", on);
  } catch (error) {
    return fail(failureFromThrown(error, "The claim"));
  }
}
