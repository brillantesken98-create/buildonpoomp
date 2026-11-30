// "Poke the vault" (F1), as rules with no chain library behind them: what the section shows for which build and
// wallet, the sentence each step the planner offers is printed as, the cost line, and the keeper answer that depends
// on whether the buttons are switched on.
// Pure, so every branch has a test (test/crank.test.ts). The list of steps mirrors @bop/sdk's CRANK_KINDS and the
// test holds it to it; the SDK itself is loaded only by lib/chain/crank.ts, with import(), when someone presses.
// A row shown here is an offer, never a promise: the press simulates again and the program has the last word.
// Nothing here pays the wallet that presses, ranks it or counts its presses.
import { KEEPER, POKE, ROW } from "@/lib/copy/poke";

/** Every step the planner can offer, in the order a plan lists them. Mirror of the SDK's CRANK_KINDS. */
export const POKE_KINDS = [
  "activate", "check_binding", "collect", "unwrap_quote", "collect_amm", "collect_amm_fallback", "note_completion", "latch_graduation", "migrate",
  "release_reserve", "settle_trial", "expire_held_share", "buyback", "buyback_amm", "pay_team_member", "pay_platform", "release_dev_tokens",
  "fire_milestone", "observe_market", "release_stalled_rewards", "burn_stalled_dev_tokens", "expire_epoch", "claim",
] as const;
export type PokeKind = (typeof POKE_KINDS)[number];
export const isPokeKind = (kind: string): kind is PokeKind => (POKE_KINDS as readonly string[]).includes(kind);

/** Every pump.fun coin has 6 decimals: coin amounts in a plan are in millionths of a coin. */
export const COIN_DECIMALS = 6;
const SOL_DECIMALS = 9;

/** One planned step with its figures as text, so it can sit in component state and cross a test without a bigint. */
export type PokeStep = {
  kind: PokeKind;
  /** Quote units or coin base units the step moves, as a whole number in text. Null when it moves nothing or the figure is not known before sending. */
  amount: string | null;
  /** Lamports the sender lends and gets back inside the same instruction. */
  lends: string;
  /** The planner's plain facts for the row (a slot, a round, a reason). */
  detail: Record<string, string>;
};
/** The planner's own action, as far as a row needs it. Structural, so this file never imports the SDK. */
export type PlannedLike = { kind: string; amount: bigint | null; lends: bigint; detail: Record<string, string> };
/** A planned action as a step, or null for a kind this build has no sentence for (it is then left out, and said so). */
export function stepOf(action: PlannedLike): PokeStep | null {
  if (!isPokeKind(action.kind)) return null;
  return { kind: action.kind, amount: action.amount === null ? null : action.amount.toString(), lends: action.lends.toString(), detail: { ...action.detail } };
}

/** What a row needs to know about the coin. */
export type PokeFacts = {
  /** The coin's quote unit as the pop-up prints it: "SOL", "USDC". */
  unit: string;
  /** Decimals of the quote unit. */
  decimals: number;
  /** The coin's ticker. */
  symbol: string;
  /** The vault's stall period in whole days, when it was read. */
  stallDays: number | null;
};

/** A whole number of smallest units, printed with every digit that matters: "1,250,000", "0.00203928". Exact at any size. */
export function unitsText(units: string | bigint, decimals: number): string {
  let n: bigint;
  try {
    n = BigInt(units);
  } catch {
    return "0";
  }
  const negative = n < BigInt(0);
  if (negative) n = -n;
  const one = BigInt(10) ** BigInt(decimals);
  const whole = (n / one).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = decimals > 0 ? (n % one).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** A count from the planner's detail: a whole number at or above 0, or null when the text is anything else. */
const index = (text: string | undefined): number | null => (text !== undefined && /^\d{1,9}$/.test(text) ? Number(text) : null);

export type PokeRow = { label: string; sub: string; notes: string[] };

/**
 * The label and sentences of one step. Every figure comes from the step itself (the vault's own amounts, read by the
 * planner); a figure that was not read is left out of the sentence, never made up.
 */
export function pokeRow(step: PokeStep, facts: PokeFacts): PokeRow {
  const quote = step.amount === null ? null : unitsText(step.amount, facts.decimals);
  const coins = step.amount === null ? null : unitsText(step.amount, COIN_DECIMALS);
  const rent = step.detail.senderRent && step.detail.senderRent !== "0" ? unitsText(step.detail.senderRent, SOL_DECIMALS) : null;
  const row = (label: string, sub: string, notes: string[] = []): PokeRow => ({ label, sub, notes });
  const d = step.detail;
  switch (step.kind) {
    case "activate": return row(ROW.activate.label, ROW.activate.sub);
    case "check_binding": return row(ROW.check_binding.label, ROW.check_binding.sub);
    case "collect": return row(ROW.collect.label, quote === null ? ROW.collect.subPlain : ROW.collect.sub(quote, facts.unit));
    case "collect_amm": return row(ROW.collect_amm.label, quote === null ? ROW.collect_amm.subPlain : ROW.collect_amm.sub(quote, facts.unit), rent ? [ROW.collect_amm.rent(rent)] : []);
    case "collect_amm_fallback":
      return row(ROW.collect_amm_fallback.label, quote === null ? ROW.collect_amm_fallback.subPlain : ROW.collect_amm_fallback.sub(quote, facts.unit), rent ? [ROW.collect_amm_fallback.rent(rent)] : []);
    case "unwrap_quote": return row(ROW.unwrap_quote.label, ROW.unwrap_quote.sub);
    case "note_completion": return row(ROW.note_completion.label, ROW.note_completion.sub);
    case "latch_graduation": return row(ROW.latch_graduation.label, ROW.latch_graduation.sub);
    case "migrate": return row(ROW.migrate.label, ROW.migrate.sub);
    case "release_reserve": return row(ROW.release_reserve.label, (d.reason === "detached" ? ROW.release_reserve.detached : ROW.release_reserve.deadline)(quote ?? "0", facts.unit));
    case "settle_trial": return row(ROW.settle_trial.label, ROW.settle_trial.sub(quote ?? "0", facts.unit));
    case "expire_held_share": return row(ROW.expire_held_share.label, ROW.expire_held_share.sub((index(d.slot) ?? 0) + 1, quote ?? "0", facts.unit));
    case "buyback":
    case "buyback_amm": return row(ROW.buyback.label, ROW.buyback.sub(quote ?? "0", facts.unit, unitsText(step.lends, SOL_DECIMALS)));
    case "pay_team_member": return row(ROW.pay_team_member.label, ROW.pay_team_member.sub(quote ?? "0", facts.unit, (index(d.index) ?? 0) + 1));
    case "pay_platform": return row(ROW.pay_platform.label, ROW.pay_platform.sub(quote ?? "0", facts.unit));
    case "release_dev_tokens": return row(ROW.release_dev_tokens.label, ROW.release_dev_tokens.sub(coins ?? "0", facts.symbol));
    case "fire_milestone": return row(ROW.fire_milestone.label, ROW.fire_milestone.sub);
    case "observe_market": return row(ROW.observe_market.label, d.windowOpen === "true" ? ROW.observe_market.open : ROW.observe_market.closed);
    case "release_stalled_rewards":
      return row(ROW.release_stalled_rewards.label, facts.stallDays !== null && facts.stallDays >= 1
        ? ROW.release_stalled_rewards.sub(facts.stallDays, quote ?? "0", facts.unit)
        : ROW.release_stalled_rewards.subPlain(quote ?? "0", facts.unit));
    case "burn_stalled_dev_tokens": return row(ROW.burn_stalled_dev_tokens.label, ROW.burn_stalled_dev_tokens.sub((index(d.index) ?? 0) + 1, coins ?? "0", facts.symbol));
    case "expire_epoch": return row(ROW.expire_epoch.label, (d.asset === "1" ? ROW.expire_epoch.dev : ROW.expire_epoch.rewards)(d.epochId ?? "0"));
    case "claim": return row(ROW.claim.label, ROW.claim.sub(d.leaves ? d.leaves.split(",").filter(Boolean).length : 1, d.epochId ?? "0"));
  }
}

/**
 * The line under a row before a wallet opens, from the simulation made when the list was read. `payerDelta` is what
 * the sender's lamports would change by, fee and any rent included (negative when it costs). A claim can pay the
 * pressing wallet its own reward, so its line never says "nothing is paid to you".
 */
export function costLine(kind: PokeKind, payerDelta: string | bigint): string {
  let delta: bigint;
  try {
    delta = BigInt(payerDelta);
  } catch {
    return POKE.notReady;
  }
  // No change at all means the simulation did not report the wallet's balance: only the plain fact is said then.
  if (delta === BigInt(0)) return POKE.costUnknown;
  if (delta > BigInt(0)) return POKE.costNone;
  const fee = unitsText(-delta, SOL_DECIMALS);
  return kind === "claim" ? POKE.costClaim(fee) : POKE.cost(fee);
}

/** "14:05 UTC", from unix milliseconds: the same clock every other time in the pop-up is printed in. */
export const checkedTime = (ms: number) => `${new Date(ms).toISOString().slice(11, 16)} UTC`;

export type PokeMode = "off" | "no-wallet" | "ready";
/**
 * What the section offers. `off`: the build has no chain or the crank flag is not set, so there is a sentence and no
 * button. `no-wallet`: the buttons are on and nobody is connected. `ready`: a connected wallet may read and press.
 */
export function pokeMode(p: { chain: boolean; crank: boolean; wallet: string | null }): PokeMode {
  if (!p.chain || !p.crank) return "off";
  return p.wallet ? "ready" : "no-wallet";
}
/** The lede for a mode. With the buttons off it never says "these" of buttons that are not drawn. */
export const pokeLede = (mode: PokeMode): string => (mode === "off" ? POKE.ledeOff : POKE.ledeOn);

export type KeeperAnswer = { q: string; verdict: string; a: string; helpLabel: string; help: string };
/**
 * The questions panel's answer to "what if the keeper stops?". With the crank buttons on it points at the coin's
 * vault tab; with them off it names the bop-crank tool and says the buttons are not switched on in this build.
 * Both are true of the chain: every one of those steps is open to any wallet either way.
 */
export function keeperAnswer(crankOn: boolean): KeeperAnswer {
  const said = crankOn ? KEEPER.on : KEEPER.off;
  return { q: KEEPER.q, verdict: said.verdict, a: said.a, helpLabel: KEEPER.helpLabel, help: KEEPER.help };
}
