"use client";
import { useImperativeHandle, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { FeeSplitter } from "@/components/FeeSplitter";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, type DialogHandle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { HelpDot } from "@/components/ui/HelpDot";
import { Switch } from "@/components/ui/Switch";
import { AlertIcon, ArrowRightIcon, CloseIcon, PlusIcon } from "@/components/ui/icons";
import { parseAmount, percent, solAmount, type Errors, type FieldKey, type FormValues } from "@/lib/launch";
import {
  EXTRA_LIMITS, FORM_LIMITS, OPTION_IDS, PAIR_UNIT, SAY,
  addressProblem, blocked, devHolderBps, isOn, parseExtras, parsePercentBps, rowState, splitsSent, spotOf, wholeAtLeast,
  type ExtrasKey, type LaunchFacts, type MilestoneRow, type OptionId, type Pair, type PairFacts,
} from "@/lib/launch-extras";
import { EXTRAS, EXTRAS_TEXT } from "./copy";
import s from "./launch.module.css";

export type ExtrasHandle = {
  /** Opens the option that holds `key`, growing out of its row, and puts focus on that field. */
  openField: (key: ExtrasKey) => void;
};
/** What the chain said about pump.fun's starting figures: not asked (the preview), being read, read, or not read. */
export type FactsState = "off" | "reading" | "ok" | "failed";

export const extraRowId = (option: OptionId) => `launch-extra-${option}`;
/** The option whose pop-up holds a field. Two fields are shared: each is edited in whichever of its two options is on. */
export function optionOf(key: ExtrasKey, values: FormValues): OptionId {
  if (key === "pair") return "pair";
  if (key === "gradSplit") return "grad";
  if (key === "loyaltyBoost" || key === "loyaltyLookback") return "loyalty";
  if (key === "minEligible") return isOn("loyalty", values) ? "loyalty" : "devms";
  if (key === "team") return "team";
  if (key === "devMilestones") return "devms";
  if (key === "confirmHours") return isOn("burn", values) ? "burn" : "devms";
  return "burn";
}
/** The field that takes focus for a key. A list's message names its row ("Wallet 4", "Milestone 2"): focus goes to that row's field. */
const inputId = (key: ExtrasKey, option: OptionId, message?: string | null) => {
  const spot = spotOf(message);
  const row = spot?.row ?? 0;
  // A message about the whole list that is a sum of shares belongs to the shares: focus goes to the first one.
  const share = spot ? spot.part === "b" : /add up|release \d|releases? [\d.]+%/.test(message ?? "");
  if (key === "pair") return "launch-x-pair-sol";
  if (key === "team") return `launch-x-team-${row}-${share ? "pct" : "wallet"}`;
  if (key === "burnMilestones") return `launch-x-burn-${row}-${share ? "pct" : "cap"}`;
  if (key === "devMilestones") return `launch-x-dev-${row}-${share ? "pct" : "cap"}`;
  return `launch-x-${key}-${option}`;
};
const LIST_ERROR_ID: Partial<Record<ExtrasKey, string>> = { team: "launch-x-team-error", burnMilestones: "launch-x-burn-error", devMilestones: "launch-x-dev-error" };

type Props = {
  ref: Ref<ExtrasHandle>;
  values: FormValues;
  errors: Errors;
  show: (key: FieldKey) => boolean;
  change: (patch: Partial<FormValues>) => void;
  /** False in the preview: nothing is read from a chain, and the pop-ups say so. */
  enabled: boolean;
  facts: LaunchFacts | null;
  factsState: FactsState;
  /** A press on the dev-lock row while there is no dev buy: go and set one. */
  onNeedDevBuy: () => void;
};

const three = (split: { buybackBurnBps: number; holderRewardsBps: number; creatorPayoutBps: number }) => [split.buybackBurnBps, split.holderRewardsBps, split.creatorPayoutBps].map((b) => b / 100).join(" / ");
const reading = (units: bigint, decimals: number) => (Number(units) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 2 });

/** A list's own message (a team, a list of milestones), tied to the list so a screen reader reads it with the fields. */
const ListError = ({ id, text }: { id: string; text?: string | null }) => (text ? <p className={s.error} id={id} role="alert"><AlertIcon /><span>{text}</span></p> : null);

/**
 * The extras step: six rows, each opening a small pop-up with one switch and that option's fields. Everything starts
 * off, so a visitor who presses "next" without opening a row launches exactly what the form always launched. Every
 * rule and every sentence comes from lib/launch-extras.ts; this file only lays them out.
 */
export function Extras({ ref, values, errors, show, change, enabled, facts, factsState, onNeedDevBuy }: Props) {
  const dialogs = useRef<Partial<Record<OptionId, DialogHandle | null>>>({});
  // A list shows its message once focus has left it (as a single field does), or once the step was tried.
  const [left, setLeft] = useState<ReadonlySet<ExtrasKey>>(new Set());
  const shown = (key: ExtrasKey) => (show(key) || left.has(key) ? errors[key] ?? null : null);
  const leave = (key: ExtrasKey) => (e: FocusEvent<HTMLElement>) => {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    setLeft((was) => (was.has(key) ? was : new Set([...was, key])));
  };
  // What the pair was switched from, so the pop-up can say which figures are now read in another unit.
  const [pairWas, setPairWas] = useState<Pair | null>(null);

  useImperativeHandle(ref, () => ({
    openField: (key) => {
      const option = optionOf(key, values);
      dialogs.current[option]?.open(document.getElementById(extraRowId(option)));
      // After the dialog has taken focus for its title. The message is brought into view with the field: in a long
      // list it sits under the row it names, or under the last row when it is about the whole list.
      window.setTimeout(() => {
        document.getElementById(inputId(key, option, errors[key]))?.focus();
        const said = LIST_ERROR_ID[key];
        if (said) document.getElementById(said)?.scrollIntoView({ block: "nearest" });
      }, 0);
    },
  }));

  const x = parseExtras(values);
  const unit = PAIR_UNIT[values.pair];
  const pairFacts: PairFacts | null = facts ? facts[values.pair] : null;
  const usdcOff = enabled && factsState === "ok" && facts !== null && facts.usdc === null;
  const sent = splitsSent(values);
  // The press keeps focus where it is. Leaving a field can make a message appear, the centred pop-up then grows, and
  // the button would slide out from under the pointer before it comes up: the press would be lost.
  const done = (option: OptionId) => <Button onMouseDown={(e) => e.preventDefault()} onClick={() => dialogs.current[option]?.close()}>done</Button>;
  // Enter in a one-line field of a pop-up closes the pop-up. It never reaches the form, where it would mean "next".
  const onKey = (option: OptionId) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement) || e.target.type === "checkbox" || e.target.type === "radio" || e.target.type === "range") return;
    e.preventDefault();
    e.stopPropagation();
    dialogs.current[option]?.close();
  };
  const failing = (option: OptionId) => (Object.keys(errors) as FieldKey[]).some((key) => key in INPUT_KEYS && optionOf(key as ExtrasKey, values) === option && show(key));

  const press = (option: OptionId, from: Element) => {
    const why = option === "pair" ? null : blocked(option, values);
    if (why) return option === "devms" ? onNeedDevBuy() : undefined;
    dialogs.current[option]?.open(from);
  };

  // ---- shared pieces ----
  const floorLine = (what: "burn" | "dev") => {
    if (!enabled) return SAY.floorUnread;
    if (factsState === "reading" || factsState === "off") return EXTRAS_TEXT.factsReading;
    if (!pairFacts) return EXTRAS_TEXT.factsFailed;
    const low = wholeAtLeast(what === "burn" ? pairFacts.firstThresholdMin : pairFacts.devThresholdMin, pairFacts.decimals);
    return `The lowest reading allowed is ${low.toLocaleString("en-US")} ${unit}. A reading is the price x 1 billion coins: pump.fun starts a new coin at ${reading(pairFacts.launchCap, pairFacts.decimals)} ${unit}, and it graduates at ${reading(pairFacts.gradCap, pairFacts.decimals)} ${unit}.`;
  };
  const confirmField = (option: OptionId) => (
    <Field
      id={inputId("confirmHours", option)} className={s.field} label="Readings must hold for" trailing="hours" inputMode="numeric" value={values.confirmHours}
      onChange={(e) => change({ confirmHours: e.target.value })} error={errors.confirmHours ?? null} showError={show("confirmHours")}
      hint={`Whole hours, ${isOn("devms", values) ? FORM_LIMITS.confirmHours.minDev : FORM_LIMITS.confirmHours.min} to ${FORM_LIMITS.confirmHours.max}. One figure for every milestone of this coin.`} autoComplete="off"
    />
  );
  const minField = (option: OptionId) => (
    <Field
      id={inputId("minEligible", option)} className={s.field} label="Minimum balance" trailing="coins" inputMode="numeric" value={values.minEligibleCoins}
      onChange={(e) => change({ minEligibleCoins: e.target.value })} error={errors.minEligible ?? null} showError={show("minEligible")}
      hint={`Whole coins, ${FORM_LIMITS.eligibleCoins.min.toLocaleString("en-US")} to ${FORM_LIMITS.eligibleCoins.max.toLocaleString("en-US")}. Wallets holding fewer receive nothing.`} autoComplete="off"
    />
  );
  const milestoneRows = (key: "burnMilestones" | "devMilestones", prefix: "burn" | "dev", releaseLabel: string, fresh: MilestoneRow) => {
    const rows = values[key];
    const set = (next: MilestoneRow[]) => change({ [key]: next } as Partial<FormValues>);
    const errorId = `launch-x-${prefix}-error`;
    // A message that names a row is printed under that row, and that row's field is marked wrong.
    const said = shown(key);
    const spot = spotOf(said);
    const at = spot && spot.row < rows.length ? spot : null;
    return (
      <div className={s.rows} role="group" aria-label={key === "burnMilestones" ? "Burn milestones" : "Dev-lock milestones"} aria-describedby={said && !at ? errorId : undefined} onBlur={leave(key)}>
        {rows.map((row, i) => (
          <div className={s.rowBlock} key={i}>
            <div className={s.rowLine}>
              <Field
                id={`launch-x-${prefix}-${i}-cap`} className={s.field} label={`Reading ${i + 1}, ${unit}`} inputMode="numeric" value={row.cap}
                invalid={at?.row === i && at.part === "a"} aria-describedby={at?.row === i && at.part === "a" ? errorId : undefined}
                onChange={(e) => set(rows.map((r, j) => (j === i ? { ...r, cap: e.target.value } : r)))} autoComplete="off"
              />
              <Field
                id={`launch-x-${prefix}-${i}-pct`} className={`${s.field} ${s.rowPct}`} label={releaseLabel} aria-label={`Milestone ${i + 1} releases`} trailing="%" inputMode="numeric" value={row.releasePct}
                invalid={at?.row === i && at.part === "b"} aria-describedby={at?.row === i && at.part === "b" ? errorId : undefined}
                onChange={(e) => set(rows.map((r, j) => (j === i ? { ...r, releasePct: e.target.value } : r)))} autoComplete="off"
              />
              <IconButton label={`Remove milestone ${i + 1}`} className={s.rowRemove} onClick={() => set(rows.filter((_, j) => j !== i))}><CloseIcon /></IconButton>
            </div>
            {at?.row === i ? <ListError id={errorId} text={said} /> : null}
          </div>
        ))}
        {at ? null : <ListError id={errorId} text={said} />}
        {rows.length < EXTRA_LIMITS.maxMilestones ? <Button tone="soft" size="s" icon={<PlusIcon />} className={s.rowAdd} onClick={() => set([...rows, fresh])}>add a milestone</Button> : null}
      </div>
    );
  };

  const devAmount = values.devBuyOn && Number.isFinite(parseAmount(values.devSol)) ? `${solAmount(parseAmount(values.devSol))} ${pairWas ? PAIR_UNIT[pairWas] : unit}` : null;
  const pairNote = pairWas && pairWas !== values.pair ? SAY.pairChanged(unit, devAmount, values.burnMilestones.length + values.devMilestones.length > 0) : null;
  const teamSum = values.team.reduce((a, t) => a + (Number.isFinite(parsePercentBps(t.pct)) ? parsePercentBps(t.pct) : 0), 0);
  const creatorOf = SAY.teamOf(sent[0].creatorPayoutBps, sent[1].creatorPayoutBps);
  const teamSaid = shown("team");
  const teamSpot = spotOf(teamSaid);
  const teamAt = teamSpot && teamSpot.row < values.team.length ? teamSpot : null;
  // What dev-lock milestones take out of the dev buy, and whether the payout wallet is one of the team.
  const holderBps = values.devBuyOn ? devHolderBps(x) : 0;
  const payoutInTeam = values.team.some((t) => t.wallet.trim() === values.payoutWallet.trim());
  const splitOutcome = { ...(isOn("loyalty", values) ? { holders: "goes to eligible holders, weighted by time held" } : {}), ...(isOn("team", values) ? { creator: "goes to the team" } : {}) };
  const say = (...lines: (string | null | false | undefined)[]) => lines.filter(Boolean).map((line) => <p className={s.say} key={line as string}>{line}</p>);

  const body: Record<OptionId, { help: ReactNode; content: ReactNode }> = {
    pair: {
      help: <>{SAY.pair(values.pair)}<br /><br />{SAY.usdcAccount}<br /><br />{SAY.mayhem}</>,
      content: (
        <>
          <div className={s.choices} role="radiogroup" aria-label="What the coin is priced in" aria-describedby={errors.pair ? "launch-x-pair-error" : undefined}>
            {(["sol", "usdc"] as const).map((pair) => {
              const off = pair === "usdc" && usdcOff;
              return (
                <label className={s.choice} key={pair} data-disabled={off ? "" : undefined}>
                  <input
                    type="radio" name="launch-x-pair" id={`launch-x-pair-${pair}`} value={pair} checked={values.pair === pair} disabled={off}
                    onChange={() => { if (values.pair !== pair) { setPairWas(values.pair); change({ pair }); } }}
                  />
                  <span>{PAIR_UNIT[pair]}</span>
                </label>
              );
            })}
          </div>
          <ListError id="launch-x-pair-error" text={errors.pair} />
          {say(
            `Priced in ${unit}. ${SAY.pair(values.pair)}`,
            usdcOff ? `${SAY.usdcOff}.` : !enabled ? `USDC: ${SAY.pairUnchecked}.` : factsState === "reading" ? EXTRAS_TEXT.factsReading : factsState === "failed" ? "Whether USDC is switched on here could not be read just now. It is checked when the launch is priced." : null,
            values.pair === "usdc" ? SAY.usdcAccount : null,
            pairNote,
          )}
        </>
      ),
    },
    grad: {
      help: <>{values.locked ? SAY.splitLocked : SAY.splitOpen}</>,
      content: (
        <>
          <Switch id="launch-x-gradSplit-grad" label={EXTRAS_TEXT.gradSwitch} checked={values.gradOn} onChange={(e) => change({ gradOn: e.target.checked })} />
          {values.gradOn ? (
            <>
              <dl className={s.pairCols}>
                <div><dt>{EXTRAS_TEXT.gradCurve}</dt><dd>{three(values.split)}</dd></div>
                <div><dt>{EXTRAS_TEXT.gradAfter}</dt><dd>{three(values.gradSplit)}</dd></div>
              </dl>
              <div aria-describedby={shown("gradSplit") ? "launch-x-grad-error" : undefined} role="group" aria-label={`The split ${EXTRAS_TEXT.gradAfter}`}>
                <FeeSplitter value={values.gradSplit} onChange={(next) => change({ gradSplit: next })} unit={unit} outcome={splitOutcome} label={`Creator fee split ${EXTRAS_TEXT.gradAfter}`} />
              </div>
              <ListError id="launch-x-grad-error" text={shown("gradSplit")} />
              {say(values.locked ? SAY.splitLocked : SAY.splitOpen)}
            </>
          ) : say(EXTRAS_TEXT.gradOff)}
        </>
      ),
    },
    loyalty: {
      help: <>{SAY.loyaltyTrust}</>,
      content: (
        <>
          <Switch id="launch-x-loyalty-on" label={EXTRAS_TEXT.loyaltySwitch} checked={values.loyaltyOn} onChange={(e) => change({ loyaltyOn: e.target.checked })} />
          {values.loyaltyOn ? (
            <>
              <div className={s.devFields}>
                <Field
                  id={inputId("loyaltyBoost", "loyalty")} className={s.field} label="Boost" trailing="%" inputMode="numeric" value={values.loyaltyBoostPct}
                  onChange={(e) => change({ loyaltyBoostPct: e.target.value })} error={errors.loyaltyBoost ?? null} showError={show("loyaltyBoost")}
                  hint={`A whole percent, ${FORM_LIMITS.boostPct.min} to ${FORM_LIMITS.boostPct.max}: the most extra weight a coin held the whole period gets.`} autoComplete="off"
                />
                <Field
                  id={inputId("loyaltyLookback", "loyalty")} className={s.field} label="Period" trailing="days" inputMode="numeric" value={values.loyaltyLookbackDays}
                  onChange={(e) => change({ loyaltyLookbackDays: e.target.value })} error={errors.loyaltyLookback ?? null} showError={show("loyaltyLookback")}
                  hint={`Whole days, ${FORM_LIMITS.lookbackDays.min} to ${FORM_LIMITS.lookbackDays.max}.`} autoComplete="off"
                />
              </div>
              {minField("loyalty")}
              {x.loyalty && x.minEligibleCoins !== null && !errors.loyaltyBoost && !errors.loyaltyLookback && !errors.minEligible ? say(SAY.loyalty(x.loyalty.boostBps, x.loyalty.lookbackDays, x.minEligibleCoins), values.locked ? SAY.loyaltyLocked : SAY.loyaltyOpen) : null}
            </>
          ) : say(EXTRAS_TEXT.loyaltyOff)}
        </>
      ),
    },
    team: {
      help: <>{`Each share is ${creatorOf}.`}<br /><br />{values.locked ? SAY.teamLocked : SAY.teamOpen}{values.pair === "usdc" ? <><br /><br />{SAY.teamUsdc}</> : null}</>,
      content: (
        <>
          <Switch
            id="launch-x-team-on" label={EXTRAS_TEXT.teamSwitch} checked={values.teamOn}
            // The first wallet starts as the payout wallet, at 100.
            onChange={(e) => change({ teamOn: e.target.checked, ...(e.target.checked && values.team.length === 1 && !values.team[0].wallet.trim() ? { team: [{ wallet: values.payoutWallet.trim(), pct: values.team[0].pct }] } : {}) })}
          />
          {values.teamOn ? (
            <>
              <div className={s.rows} role="group" aria-label="Team wallets" aria-describedby={teamSaid && !teamAt ? "launch-x-team-error" : undefined} onBlur={leave("team")}>
                {values.team.map((row, i) => {
                  const address = row.wallet.trim();
                  const bad = teamAt?.row === i ? teamAt.part : null;
                  return (
                    // The address has a line to itself, so as much of it as fits is on screen; its last six characters
                    // are printed again beside the share, where two addresses with the same start can be told apart.
                    <div className={s.rowBlock} key={i}>
                      <div className={s.teamLine}>
                        <Field
                          id={`launch-x-team-${i}-wallet`} className={`${s.field} ${s.teamWallet}`} label={`Wallet ${i + 1}`} value={row.wallet}
                          invalid={bad === "a"} aria-describedby={bad === "a" ? "launch-x-team-error" : undefined}
                          onChange={(e) => change({ team: values.team.map((r, j) => (j === i ? { ...r, wallet: e.target.value } : r)) })}
                          autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                        />
                        <Field
                          id={`launch-x-team-${i}-pct`} className={`${s.field} ${s.rowPct}`} label="Share" aria-label={`Wallet ${i + 1} share`} trailing="%" inputMode="decimal" value={row.pct}
                          invalid={bad === "b"} aria-describedby={bad === "b" ? "launch-x-team-error" : undefined}
                          onChange={(e) => change({ team: values.team.map((r, j) => (j === i ? { ...r, pct: e.target.value } : r)) })} autoComplete="off"
                        />
                        <span className={s.teamEnds}>{address && !addressProblem(address) ? <>ends <span className={s.address}>{address.slice(-6)}</span></> : null}</span>
                        <IconButton label={`Remove wallet ${i + 1}`} className={s.rowRemove} disabled={values.team.length === 1} onClick={() => change({ team: values.team.filter((_, j) => j !== i) })}><CloseIcon /></IconButton>
                      </div>
                      {bad ? <ListError id="launch-x-team-error" text={teamSaid} /> : null}
                    </div>
                  );
                })}
                <p className={s.say} aria-live="polite">The shares add up to {percent(teamSum)}.</p>
                {teamAt ? null : <ListError id="launch-x-team-error" text={teamSaid} />}
                {values.team.length < EXTRA_LIMITS.maxTeam ? <Button tone="soft" size="s" icon={<PlusIcon />} className={s.rowAdd} onClick={() => change({ team: [...values.team, { wallet: "", pct: "" }] })}>add a wallet</Button> : null}
              </div>
              {say(`Each share is ${creatorOf}.`, values.locked ? SAY.teamLocked : SAY.teamOpen, values.payoutWallet.trim() && !payoutInTeam ? `The creator payout wallet is not in this list. ${SAY.payoutNoFees}` : null, SAY.teamDevBuy(holderBps), values.pair === "usdc" ? SAY.teamUsdc : null)}
            </>
          ) : say(EXTRAS_TEXT.teamOff)}
        </>
      ),
    },
    burn: {
      help: <>{SAY.readings}<br /><br />{SAY.boost}</>,
      content: (
        <>
          <Switch
            id="launch-x-burn-on" label={EXTRAS_TEXT.burnSwitch} checked={values.burnOn}
            onChange={(e) => change({ burnOn: e.target.checked, ...(e.target.checked && values.burnMilestones.length === 0 ? { burnMilestones: [{ cap: "", releasePct: "100" }] } : {}) })}
          />
          {values.burnOn ? (
            <>
              <div className={s.devFields}>
                <Field
                  id={inputId("reservePct", "burn")} className={s.field} label="Set aside" trailing="%" inputMode="numeric" value={values.reservePct}
                  onChange={(e) => change({ reservePct: e.target.value })} error={errors.reservePct ?? null} showError={show("reservePct")}
                  hint={`A whole percent of fees, taken out of buyback and burn (${sent[0].buybackBurnBps === sent[1].buybackBurnBps ? percent(sent[0].buybackBurnBps) : `${percent(sent[0].buybackBurnBps)} on the curve, ${percent(sent[1].buybackBurnBps)} after`}).`} autoComplete="off"
                />
                <Field
                  id={inputId("reserveDeadline", "burn")} className={s.field} label="Deadline" trailing="days" inputMode="numeric" value={values.reserveDeadlineDays}
                  onChange={(e) => change({ reserveDeadlineDays: e.target.value })} error={errors.reserveDeadline ?? null} showError={show("reserveDeadline")}
                  hint={`Whole days after launch, ${FORM_LIMITS.deadlineDays.min} to ${FORM_LIMITS.deadlineDays.max}. What is still set aside then is burned anyway.`} autoComplete="off"
                />
              </div>
              {milestoneRows("burnMilestones", "burn", "Releases", { cap: "", releasePct: "" })}
              {confirmField("burn")}
              {say(floorLine("burn"), x.burn && !errors.reservePct ? SAY.reserve(x.burn.reserveBps) : null)}
            </>
          ) : say(EXTRAS_TEXT.burnOff)}
        </>
      ),
    },
    devms: {
      help: <>{SAY.readings}<br /><br />{SAY.devNever}</>,
      content: (
        <>
          <Switch
            id="launch-x-dev-on" label={EXTRAS_TEXT.devSwitch} checked={values.devMsOn}
            onChange={(e) => change({ devMsOn: e.target.checked, ...(e.target.checked && values.devMilestones.length === 0 ? { devMilestones: [{ cap: "", releasePct: String(FORM_LIMITS.devReleasePct.max) }] } : {}) })}
          />
          {values.devMsOn ? (
            <>
              {milestoneRows("devMilestones", "dev", "Releases", { cap: "", releasePct: "" })}
              {confirmField("devms")}
              {minField("devms")}
              {say(floorLine("dev"), `Each milestone releases at most ${FORM_LIMITS.devReleasePct.max}% of the locked dev tokens, after the coin has graduated to PumpSwap.`, SAY.devWho, x.minEligibleCoins !== null && !errors.minEligible ? `${SAY.devExcluded(x.minEligibleCoins)}${values.locked ? "" : ` ${SAY.minOpen}`}` : null, SAY.devNever, SAY.devClaim)}
            </>
          ) : say(EXTRAS_TEXT.devOff)}
        </>
      ),
    },
  };

  return (
    <>
      <div className={s.extras}>
        {OPTION_IDS.map((option) => {
          const why = option === "pair" ? null : blocked(option, values);
          const wrong = failing(option);
          return (
            <button
              type="button" key={option} id={extraRowId(option)} className={s.extraRow} aria-haspopup="dialog" aria-disabled={why ? true : undefined}
              data-on={isOn(option, values) ? "" : undefined} data-invalid={wrong ? "" : undefined}
              onClick={(e) => press(option, e.currentTarget)}
            >
              {"short" in EXTRAS[option]
                // A long label has a short form for the narrowest phones. Only one of the two is ever drawn or read.
                ? <span className={s.extraLabel}><span className={s.labelFull}>{EXTRAS[option].label}</span><span className={s.labelShort}>{(EXTRAS[option] as { short: string }).short}</span></span>
                : <span className={s.extraLabel}>{EXTRAS[option].label}</span>}
              <span className={s.extraState}>{wrong ? "needs fixing" : rowState(option, values)}{why && option === "devms" ? <ArrowRightIcon /> : null}</span>
            </button>
          );
        })}
      </div>

      {OPTION_IDS.map((option) => (
        <Dialog
          key={option} ref={(handle) => { dialogs.current[option] = handle; }} size="s" lede={EXTRAS[option].lede} footer={done(option)}
          title={EXTRAS[option].title} titleAside={<HelpDot label={EXTRAS[option].label}>{body[option].help}</HelpDot>}
        >
          <div className={s.extraForm} onKeyDown={onKey(option)}>{body[option].content}</div>
        </Dialog>
      ))}
    </>
  );
}

/** Every extras field key, for telling them from the rest of the form's keys. */
const INPUT_KEYS: Record<ExtrasKey, true> = { pair: true, gradSplit: true, loyaltyBoost: true, loyaltyLookback: true, minEligible: true, team: true, reservePct: true, reserveDeadline: true, burnMilestones: true, devMilestones: true, confirmHours: true };
export const isExtrasKey = (key: FieldKey): key is ExtrasKey => key in INPUT_KEYS;
