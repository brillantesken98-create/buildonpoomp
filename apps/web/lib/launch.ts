// The launch form's logic, kept free of React so every rule can be tested on its own.
// The wallet and the vault program plug in at quoteLaunch() and submitLaunch(); nothing else in the form talks to a
// chain, and the chain libraries are only loaded (with import()) when one of those two runs.
import type { Split } from "@/components/FeeSplitter";
import type { Failure, FailureKind } from "./chain/errors";
import type { LaunchSession, Quote, Stage } from "./chain/launch";
import { base58Decode } from "./base58";
import { CONFIG } from "./config";
import { GRAD } from "./copy/form";
import { DEV_BUY, PAUSED } from "./copy/p0";
import { EXTRAS_KEYS, PAIR_DECIMALS, PAIR_UNIT, creatorPart, gradVestError, holderPart, extrasDefaults, extrasFacts, parseExtras, validateExtras, type ExtrasKey, type ExtrasValues, type LaunchExtras, type LaunchFacts } from "./launch-extras";
import { fromLaunchQuery, type Query } from "./launch-link";
import { textProblem } from "./metadata-rules";
import type { Signer } from "./wallet/store";

export type { Split };

export type LaunchInput = {
  name: string;
  symbol: string;
  description: string;
  image: File | null;
  split: Split;
  locked: boolean;
  payoutWallet: string;
  /** `amount` is a decimal in the pair's unit: SOL for a SOL coin, USDC for a USDC coin. */
  devBuy: { amount: number; cliffDays: number; vestDays: number } | null;
  /** The extras and the version 3 rules, parsed. Every one is off (null or false) unless the visitor switched it on. See lib/launch-extras.ts. */
  extras: LaunchExtras;
};
export type { LaunchExtras, LaunchFacts };
export type LaunchResult =
  /** `signature` is the transaction that created the coin; `vaultSignature` is the vault's own transaction when the launch took two. */
  | { ok: true; mint: string; signature: string; vaultSignature?: string | null }
  | {
      ok: false; reason: string; kind?: FailureKind; detail?: string;
      /** Set when the first of a launch's two transactions made the vault and the second, which creates the coin, did not land. `signature` is the vault's. */
      partial?: { mint: string; signature: string };
      /** Set when the launch transaction left this page and its fate is not known. See Failure in chain/errors.ts. */
      sent?: Failure["sent"];
    };
export type { LaunchSession, Quote, Stage };
/** What a real launch needs besides the form: the connected wallet and the priced session it is about to sign. */
export type LaunchContext = { signer: Signer; session: LaunchSession; onStage?: (stage: Stage) => void };

/** True only when the build is configured for a cluster this code accepts and NEXT_PUBLIC_LAUNCH_ENABLED is "true". See lib/config.ts. */
export const LAUNCH_ENABLED: boolean = CONFIG.launch;
export const NOT_ENABLED_MESSAGE = "Launching is not switched on yet. This is a devnet preview: the vault program is still being tested.";

// Mirrors components/FeeSplitter.tsx. That file is a client module, so its values cannot be read on the server.
export const TOTAL_BPS = 10000;
export const STEP_BPS = 500;
export const DEFAULT_SPLIT: Split = { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500 };

/**
 * The three buyback limits every vault launched here is created with. The site sets them (there is no box for
 * them), the launch passes exactly these to the vault program, and the review prints them.
 * With the rules locked, the first two can never change and the third can only be raised.
 */
export const BUYBACK_LIMITS = { maxSpendLamports: 250_000_000, minIntervalSeconds: 60, maxSlippageBps: 300 } as const;

/**
 * Where a locked dev buy ends up. The vault releases it to the creator payout wallet, whoever paid for it, so a
 * launch that sends the creator share somewhere else sends the dev buy there too. Said wherever the dev buy is described.
 */
export function devBuyUnlockLine(payoutWallet: string, launcher: string | null, holderBps = 0): string {
  // Dev-lock milestones carve their share out at the buy: it never unlocks by date and never goes to the payout wallet.
  if (holderBps >= TOTAL_BPS) return `None of the tokens unlock by date or go to the creator payout wallet. ${holderPart(holderBps)}`;
  const what = holderBps > 0 ? `the creator's ${percent(TOTAL_BPS - holderBps)} of the tokens goes` : "the tokens go";
  const tail = holderBps > 0 ? ` ${holderPart(holderBps)}` : "";
  if (launcher && payoutWallet === launcher) return `When the lock opens, ${what} to the creator payout wallet, which is the wallet paying for them.${tail}`;
  return `When the lock opens, ${what} to the creator payout wallet ${payoutWallet}, not to the wallet that pays for them.${tail}`;
}

/**
 * The dev lock's schedule in words, exactly as the vault runs it: nothing before the cliff, then evenly from the cliff
 * to the last day. `fromGraduation` (F6): both day counts run from the day the coin graduates, not from the buy, and
 * a coin that never graduates keeps the tokens locked. There is no deadline and nothing is burned.
 */
export function lockSchedule(cliffDays: number, vestDays: number, holderBps = 0, fromGraduation = false): string {
  // With dev-lock milestones the schedule is the creator's part only; the rest is released at milestones, never by date.
  if (holderBps >= TOTAL_BPS) return `Nothing unlocks by date. ${holderPart(holderBps)}`;
  if (holderBps > 0) return `${creatorPart(TOTAL_BPS - holderBps, cliffDays, vestDays, fromGraduation)} ${holderPart(holderBps)}${fromGraduation ? ` ${GRAD.never}` : ""}`;
  if (fromGraduation) return `${GRAD.schedule(cliffDays, vestDays)} ${GRAD.never}`;
  if (cliffDays >= vestDays) return `Nothing unlocks for ${days(cliffDays)} after the buy. Then everything unlocks at once.`;
  if (cliffDays === 0) return `The tokens unlock evenly from the buy to day ${vestDays.toLocaleString("en-US")} after it.`;
  return `Nothing unlocks for the first ${days(cliffDays)} after the buy. Then the tokens unlock evenly from day ${cliffDays.toLocaleString("en-US")} to day ${vestDays.toLocaleString("en-US")}.`;
}

/**
 * Name and ticker lengths are pump.fun's, and pump.fun counts them in UTF-8 bytes, not characters: a plain letter or
 * digit is 1 byte, an accented letter 2, most emoji 4. The form counts the same way (`bytes`), so a name it accepts is
 * one pump.fun accepts. The description, image and day limits are this form's own.
 */
export const LIMITS = {
  name: 32,
  symbol: 13,
  description: 500,
  imageBytes: 4 * 1024 * 1024,
  imageTypes: ["image/png", "image/jpeg", "image/gif", "image/webp"] as readonly string[],
  days: 3650,
  wallet: { min: 32, max: 44 },
} as const;
export const IMAGE_TYPE_NAMES = "PNG, JPEG, GIF or WebP";
export const IMAGE_ACCEPT = LIMITS.imageTypes.join(",");

export type FieldKey = "name" | "symbol" | "description" | "image" | "split" | "payoutWallet" | "devSol" | "cliffDays" | "vestDays" | ExtrasKey;
export type Errors = Partial<Record<FieldKey, string>>;
/** Reading order of the form: focus goes to the first of these that has an error. */
export const FIELD_ORDER: readonly FieldKey[] = ["name", "symbol", "description", "image", "split", "payoutWallet", "devSol", "cliffDays", "vestDays", ...EXTRAS_KEYS];
export const FIELD_LABEL: Record<FieldKey, string> = {
  name: "Name",
  symbol: "Ticker",
  description: "Description",
  image: "Image",
  split: "Fee split",
  payoutWallet: "Creator payout wallet",
  devSol: "Dev buy amount",
  cliffDays: "Cliff",
  vestDays: "Vesting",
  pair: "Pair",
  gradSplit: "Split after graduation",
  loyaltyBoost: "Loyalty boost",
  loyaltyLookback: "Loyalty period",
  minEligible: "Minimum balance",
  team: "Team",
  claimDays: "Claim deadline",
  trialDays: "Fee share hold",
  earlySlots: "Early window",
  stall: "Stall rule",
  reservePct: "Share set aside",
  reserveDeadline: "Burn deadline",
  burnMilestones: "Burn milestones",
  devMilestones: "Dev-lock milestones",
  confirmHours: "Confirmation time",
};

/** What the form holds while it is being typed: text stays text until it is checked. */
export type FormValues = {
  name: string;
  symbol: string;
  description: string;
  image: File | null;
  split: Split;
  locked: boolean;
  payoutWallet: string;
  devBuyOn: boolean;
  devSol: string;
  cliffDays: string;
  vestDays: string;
} & ExtrasValues;

export const EMPTY_VALUES: FormValues = {
  name: "",
  symbol: "",
  description: "",
  image: null,
  split: DEFAULT_SPLIT,
  locked: false,
  payoutWallet: "",
  devBuyOn: false,
  devSol: "",
  cliffDays: "30",
  vestDays: "180",
  ...extrasDefaults(DEFAULT_SPLIT),
};

export const length = (text: string) => Array.from(text).length;
/** UTF-8 bytes, the unit pump.fun's name and ticker limits are in. */
export const bytes = (text: string) => new TextEncoder().encode(text).length;
/** Said after an over-limit count only when it explains something: the text has characters that take more than one byte. */
const bytesNote = (text: string) => (bytes(text) > length(text) ? " Accented letters and emoji take 2 to 4 bytes each." : "");
export const percent = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
export const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
export const solAmount = (sol: number) => sol.toLocaleString("en-US", { maximumFractionDigits: 9 });
const days = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "day" : "days"}`;

/**
 * An amount in the pair's smallest units as a plain decimal, exact and cut DOWN, with no grouping: a figure the form
 * takes back unchanged (`parseAmount` refuses commas). Used for the dev buy's upper bound, which must never be
 * printed larger than it is.
 */
export function unitsAmount(units: bigint, decimals: number): string {
  const digits = (units < BigInt(0) ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const frac = decimals > 0 ? digits.slice(-decimals).replace(/0+$/, "") : "";
  return `${units < BigInt(0) ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}
/** A typed decimal in the pair's smallest units, or null when it is not a figure this form can turn into units exactly. */
export function amountUnits(amount: number, decimals: number): bigint | null {
  if (!Number.isFinite(amount) || amount < 0) return null;
  const units = Math.round(amount * 10 ** decimals);
  return Number.isSafeInteger(units) ? BigInt(units) : null;
}

/** A plain decimal ("0.5", "12") or NaN. No signs, no exponents, no commas. */
export function parseAmount(text: string): number {
  const t = text.trim();
  return /^\d+(\.\d+)?$|^\.\d+$/.test(t) ? Number(t) : NaN;
}
/** A whole number of days or NaN. */
export function parseDays(text: string): number {
  const t = text.trim();
  return /^\d+$/.test(t) ? Number(t) : NaN;
}

export function toInput(values: FormValues): LaunchInput {
  return {
    name: values.name.trim(),
    symbol: values.symbol.trim(),
    description: values.description.trim(),
    image: values.image,
    split: values.split,
    locked: values.locked,
    payoutWallet: values.payoutWallet.trim(),
    devBuy: values.devBuyOn ? { amount: parseAmount(values.devSol), cliffDays: parseDays(values.cliffDays), vestDays: parseDays(values.vestDays) } : null,
    extras: parseExtras(values),
  };
}

/** How many bytes a base58 string decodes to, or null if it holds a character outside the alphabet. */
export function base58ByteLength(text: string): number | null {
  return base58Decode(text)?.length ?? null;
}
export function walletError(address: string): string | undefined {
  if (!address) return "Paste the Solana address that receives the creator payout.";
  if (/\s/.test(address)) return "Take the spaces out of the address.";
  const size = base58ByteLength(address);
  if (size === null) return "That is not a Solana address. Addresses use letters and digits, and never 0, O, I or l.";
  if (address.length < LIMITS.wallet.min || address.length > LIMITS.wallet.max) return `A Solana address is ${LIMITS.wallet.min} to ${LIMITS.wallet.max} characters. This one is ${address.length}.`;
  if (size !== 32) return "That does not decode to a Solana address. Check for a missing or extra character.";
  return undefined;
}

export function splitError(split: Split): string | undefined {
  const parts = [split.buybackBurnBps, split.holderRewardsBps, split.creatorPayoutBps];
  if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > TOTAL_BPS)) return "Each share must be between 0% and 100%.";
  const sum = parts.reduce((a, b) => a + b, 0);
  if (sum !== TOTAL_BPS) return `The three shares must add up to 100%. They add up to ${percent(sum)}.`;
  return undefined;
}

/**
 * What `validate` needs beyond the form itself.
 *   forLaunch        the stricter pass made before a wallet is opened (a picture is required, decimals are exact)
 *   facts            pump.fun's starting figures for each pair, read from the chain when the extras step opens
 *   devBuyMaxUnits   the largest dev buy that still leaves the bonding curve open, in the smallest units of the pair
 *                    in force (P0.3: the SDK's `maxDevBuy` for a fresh curve). Null or absent and the bound is not
 *                    checked here; the SDK refuses the launch when it is priced, before any wallet opens.
 */
export type ValidateOptions = { forLaunch?: boolean; facts?: LaunchFacts | null; devBuyMaxUnits?: bigint | null };

/** Every rule the form enforces. Returns one message per field that fails; an empty object means it passes. */
export function validate(input: LaunchInput, opts: ValidateOptions = {}): Errors {
  const errors: Errors = {};
  const name = input.name.trim();
  const symbol = input.symbol.trim();
  const description = input.description.trim();

  // The same character rule the upload route applies, so the server never refuses text this form let through.
  const characters = (label: string, text: string, multiline = false) => {
    const problem = textProblem(text, multiline);
    return problem ? `The ${label} ${problem}. Type it again by hand: pasted text often carries characters you cannot see.` : undefined;
  };

  if (!name) errors.name = "Give the coin a name.";
  else if (bytes(name) > LIMITS.name) errors.name = `pump.fun names stop at ${LIMITS.name} bytes. This one is ${bytes(name)}.${bytesNote(name)}`;
  else errors.name = characters("name", name);

  if (!symbol) errors.symbol = "Give the coin a ticker.";
  else if (bytes(symbol) > LIMITS.symbol) errors.symbol = `pump.fun tickers stop at ${LIMITS.symbol} bytes. This one is ${bytes(symbol)}.${bytesNote(symbol)}`;
  else errors.symbol = characters("ticker", symbol);

  if (length(description) > LIMITS.description) errors.description = `Keep the description to ${LIMITS.description} characters. This one is ${length(description)}.`;
  else errors.description = characters("description", description.replace(/\r\n?/g, "\n"), true);
  for (const key of ["name", "symbol", "description"] as const) if (!errors[key]) delete errors[key];

  if (input.image) {
    if (!LIMITS.imageTypes.includes(input.image.type)) errors.image = `That file is not a ${IMAGE_TYPE_NAMES}. Pick one of those.`;
    else if (input.image.size > LIMITS.imageBytes) errors.image = `That image is ${megabytes(input.image.size)}. The limit on this form is ${megabytes(LIMITS.imageBytes)}.`;
  } else if (opts.forLaunch) {
    // pump.fun shows a picture for every coin, and the metadata it reads has to name one
    errors.image = "Pick a picture. pump.fun shows one for every coin, and it cannot be added after launch.";
  }

  const split = splitError(input.split);
  if (split) errors.split = split;

  const wallet = walletError(input.payoutWallet.trim());
  if (wallet) errors.payoutWallet = wallet;

  if (input.devBuy) {
    const { amount, cliffDays, vestDays } = input.devBuy;
    // The dev buy is paid in what the coin is priced in: SOL (9 decimal places) or USDC (6).
    const unit = PAIR_UNIT[input.extras.pair] ?? "SOL";
    const places = PAIR_DECIMALS[input.extras.pair] ?? 9;
    if (!Number.isFinite(amount)) errors.devSol = `Type an amount in ${unit}, like ${unit === "SOL" ? "0.5" : "50"}.`;
    else if (amount <= 0) errors.devSol = `A dev buy must be more than 0 ${unit}. Turn the dev buy off if you do not want one.`;
    else if (opts.forLaunch && !Number.isInteger(Math.round(amount * 10 ** places * 1e3) / 1e3)) errors.devSol = `${unit} has ${places} decimal places. Use fewer digits after the point.`;
    // P0.3: a dev buy large enough to finish the bonding curve inside the launch transaction makes pump.fun migrate
    // the coin there and then, and the vault program refuses that (DevBuyCompletesCurve), so the whole launch would
    // revert. The form holds the amount under that point, before any wallet is asked.
    else if (opts.devBuyMaxUnits !== null && opts.devBuyMaxUnits !== undefined) {
      const units = amountUnits(amount, places);
      if (units === null || units > opts.devBuyMaxUnits) errors.devSol = DEV_BUY.tooBig(unitsAmount(opts.devBuyMaxUnits, places), unit);
    }

    if (!Number.isInteger(vestDays) || vestDays < 1) errors.vestDays = "Type whole days, 1 or more, like 180.";
    else if (vestDays > LIMITS.days) errors.vestDays = `Keep the vesting to ${days(LIMITS.days)} or fewer.`;

    if (!Number.isInteger(cliffDays) || cliffDays < 0) errors.cliffDays = "Type whole days, like 30. Use 0 for no cliff.";
    else if (!errors.vestDays && cliffDays > vestDays) errors.cliffDays = `The cliff cannot be longer than the vesting (${days(vestDays)}).`;
    // F6: with the clock starting at graduation the program wants cliff plus vesting of 7 days or more. The form's
    // vesting already holds the cliff, so it is the one figure to check.
    const short = errors.vestDays ? undefined : gradVestError(input.extras, vestDays);
    if (short) errors.vestDays = short;
  }
  // The extras: only the ones that are on. With none on this adds nothing.
  Object.assign(errors, validateExtras(input.extras, { split: input.split }, opts.facts));
  return errors;
}

export const validateValues = (values: FormValues, opts: ValidateOptions = {}): Errors => validate(toInput(values), opts);
export const firstError = (errors: Errors): FieldKey | undefined => FIELD_ORDER.find((key) => errors[key]);
export const errorCount = (errors: Errors) => FIELD_ORDER.filter((key) => errors[key]).length;

const DAY_MS = 86_400_000;
/** The two dates of a dev lock, as ISO days in UTC, for a buy that lands at `startIso`. Both day counts run from the buy, and the cliff sits inside the vesting. */
export function unlockDates(startIso: string, cliffDays: number, vestDays: number): { cliff: string; vested: string } | null {
  const start = Date.parse(startIso);
  if (!Number.isFinite(start) || !Number.isInteger(cliffDays) || !Number.isInteger(vestDays) || cliffDays < 0 || vestDays < 1 || cliffDays > vestDays) return null;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { cliff: day(start + cliffDays * DAY_MS), vested: day(start + vestDays * DAY_MS) };
}

/** What a passing check covered, in words, for the result shown under the button. */
export function validatedFacts(input: LaunchInput): string[] {
  const { split, devBuy, image } = input;
  return [
    `Name is ${bytes(input.name)} of ${LIMITS.name} bytes.`,
    `Ticker is ${bytes(input.symbol)} of ${LIMITS.symbol} bytes.`,
    input.description ? `Description is ${length(input.description)} of ${LIMITS.description} characters.` : "No description, which is allowed.",
    image ? `Image is ${megabytes(image.size)}, under the ${megabytes(LIMITS.imageBytes)} limit, and a type this form takes.` : "No image attached.",
    `The split adds up to 100%: ${percent(split.buybackBurnBps)} buyback and burn, ${percent(split.holderRewardsBps)} holder rewards, ${percent(split.creatorPayoutBps)} creator payout.`,
    input.locked ? "The split is set to lock forever." : "The split is set to stay changeable by you.",
    "The payout wallet decodes to a Solana address.",
    devBuy ? `Dev buy of ${solAmount(devBuy.amount)} ${PAIR_UNIT[input.extras.pair]}, cliff ${days(devBuy.cliffDays)}, vesting ${days(devBuy.vestDays)}${input.extras.vestFromGraduation ? ", both counted from graduation" : ""}.` : "No dev buy.",
    ...extrasFacts(input),
  ];
}

/**
 * The form's starting values: what a launch link set (lib/launch-link.ts reads and checks the query string), then the
 * connected wallet, then blanks. A link never sets a wallet: the payout wallet is the connected one or empty.
 */
export function initialValues(query: Query, connectedWallet: string | null = null): FormValues {
  const link = fromLaunchQuery(query);
  return {
    ...EMPTY_VALUES,
    // The second split starts as a copy of the first, as it does when the first is moved by hand.
    ...extrasDefaults(link.values.split ?? DEFAULT_SPLIT),
    ...link.values,
    payoutWallet: connectedWallet ?? "",
  };
}

export { solExact } from "./sol";

export type QuoteResult = { ok: true; session: LaunchSession } | { ok: false; reason: string; kind?: FailureKind; detail?: string };

/** The message shown instead of a price while this cluster's pump.fun is not the one this build was made for (P0). */
export const PAUSED_MESSAGE = PAUSED;
/**
 * P0.12b: a live read of pump.fun's three programs on the cluster this build points at. Only `ok: false` refuses;
 * a read that could not be made, or that only warned, lets the launch go on and the simulation decide.
 */
async function pumpRefusal(): Promise<{ kind: FailureKind; reason: string; detail?: string } | null> {
  const { readPumpCompat } = await import("./chain/trade");
  const gate = await readPumpCompat();
  if (!gate || gate.ok !== false) return null;
  return { kind: "cluster", reason: PAUSED_MESSAGE, detail: gate.problems.join(" ").slice(0, 300) || undefined };
}

/**
 * Prices a launch before any wallet opens: the real transaction is built and simulated, and what would leave
 * the wallet is read from the simulation. Signs nothing and sends nothing.
 */
export async function quoteLaunch(input: LaunchInput, wallet: string): Promise<QuoteResult> {
  if (!LAUNCH_ENABLED) return { ok: false, reason: NOT_ENABLED_MESSAGE };
  const errors = validate(input, { forLaunch: true });
  const first = firstError(errors);
  if (first) return { ok: false, kind: "invalid", reason: `${FIELD_LABEL[first]}: ${errors[first]}` };
  const paused = await pumpRefusal();
  if (paused) return { ok: false, ...paused };
  const { prepareLaunch } = await import("./chain/launch");
  return prepareLaunch(input, wallet);
}

/**
 * The one place a launch leaves the browser. While LAUNCH_ENABLED is false it refuses. When it is true it has the
 * wallet sign the upload message and the transaction built by @bop/sdk, has the mint key made in this browser sign
 * too, sends, and waits for confirmation. It never invents a mint, a signature or a success: `ok: true` always
 * carries a signature the network confirmed.
 */
export async function submitLaunch(input: LaunchInput, context?: LaunchContext): Promise<LaunchResult> {
  if (!LAUNCH_ENABLED) return { ok: false, reason: NOT_ENABLED_MESSAGE };
  const errors = validate(input, { forLaunch: true });
  const first = firstError(errors);
  if (first) return { ok: false, kind: "invalid", reason: `${FIELD_LABEL[first]}: ${errors[first]}` };
  if (!context) return { ok: false, kind: "wallet", reason: "Connect a wallet and price the launch first. Nothing was signed or sent." };
  const paused = await pumpRefusal();
  if (paused) return { ok: false, ...paused };
  const { executeLaunch } = await import("./chain/launch");
  return executeLaunch(input, context.signer, context.session, context.onStage);
}
