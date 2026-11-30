"use client";
import { useImperativeHandle, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { FeeSplitter } from "@/components/FeeSplitter";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, type DialogHandle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { HelpDot } from "@/components/ui/HelpDot";
import { Switch } from "@/components/ui/Switch";
import { AlertIcon, ArrowRightIcon, CloseIcon, PlusIcon } from "@/components/ui/icons";
import { EARLY, GRAD, HELD, HOLD, MORE, STALL } from "@/lib/copy/form";
import { parseAmount, parseDays, percent, solAmount, type Errors, type FieldKey, type FormValues } from "@/lib/launch";
import {
  EXTRA_LIMITS, FORM_LIMITS, OPTION_IDS, PAIR_UNIT, SAY,
  addressProblem, blocked, devHolderBps, isOn, moreBlocked, moreIsOn, moreOn, parseExtras, parsePercentBps, rowState, splitsSent, spotOf, wholeAtLeast,
  type ExtrasKey, type LaunchFacts, type MilestoneRow, type OptionId, type Pair, type PairFacts, type TeamRow,
} from "@/lib/launch-extras";
import { EXTRAS, EXTRAS_TEXT } from "./copy";
import s from "./launch.module.css";

export type ExtrasHandle = {
  /** Opens the option that holds `key`, growing out of its row, and puts focus on that field. */
  openField: (key: ExtrasKey) => void;
};
/** What the chain said about pump.fun's starting figures: not asked (the preview), being read, read, or not read. */
export type FactsState = "off" | "reading" | "ok" | "failed";

/** A pop-up of the extras step: one per option, and "more" for the three rules behind "more rules". */
export type PopId = OptionId | "more";
const POP_IDS: readonly PopId[] = [...OPTION_IDS, "more"];
export const extraRowId = (option: PopId) => `launch-extra-${option}`;
/** The pop-up that holds a field. Two fields are shared: each is edited in whichever of its two options is on. */
export function optionOf(key: ExtrasKey, values: FormValues): PopId {
  if (key === "pair") return "pair";
  if (key === "trialDays" || key === "earlySlots") return "more";
  if (key === "stall") return "loyalty";
  if (key === "claimDays") return "team";
  if (key === "gradSplit") return "grad";
  if (key === "loyaltyBoost" || key === "loyaltyLookback") return "loyalty";
  if (key === "minEligible") return isOn("loyalty", values) ? "loyalty" : "devms";
  if (key === "team") return "team";
  if (key === "devMilestones") return "devms";
  if (key === "confirmHours") return isOn("burn", values) ? "burn" : "devms";
  return "burn";
}
/** The field that takes focus for a key. A list's message names its row ("Wallet 4", "Milestone 2"): focus goes to that row's field. */
const inputId = (key: ExtrasKey, option: PopId, message?: string | null) => {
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
 * The extras step: six rows, each opening a small pop-up with one switch and that option's fields, and one line under
 * them, "more rules", whose pop-up holds the fee share hold, the lock clock and the early window. Everything starts
 * off, so a visitor who presses "next" without opening a row launches exactly what the form always launched. Every
 * rule and every sentence comes from lib/launch-extras.ts; this file only lays them out.
 */
export function Extras({ ref, values, errors, show, change, enabled, facts, factsState, onNeedDevBuy }: Props) {
  const dialogs = useRef<Partial<Record<PopId, DialogHandle | null>>>({});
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
  const done = (option: PopId) => <Button onMouseDown={(e) => e.preventDefault()} onClick={() => dialogs.current[option]?.close()}>done</Button>;
  // Enter in a one-line field of a pop-up closes the pop-up. It never reaches the form, where it would mean "next".
  const onKey = (option: PopId) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement) || e.target.type === "checkbox" || e.target.type === "radio" || e.target.type === "range") return;
    e.preventDefault();
    e.stopPropagation();
    dialogs.current[option]?.close();
  };
  const failing = (option: PopId) => (Object.keys(errors) as FieldKey[]).some((key) => key in INPUT_KEYS && optionOf(key as ExtrasKey, values) === option && show(key));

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
  const confirmField = (option: PopId) => (
    <Field
      id={inputId("confirmHours", option)} className={s.field} label="Readings must hold for" trailing="hours" inputMode="numeric" value={values.confirmHours}
      onChange={(e) => change({ confirmHours: e.target.value })} error={errors.confirmHours ?? null} showError={show("confirmHours")}
      hint={`Whole hours, ${isOn("devms", values) ? FORM_LIMITS.confirmHours.minDev : FORM_LIMITS.confirmHours.min} to ${FORM_LIMITS.confirmHours.max}. One figure for every milestone of this coin.`} autoComplete="off"
    />
  );
  const minField = (option: PopId) => (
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
              <IconButton
                id={`launch-x-${prefix}-${i}-remove`} label={`Remove milestone ${i + 1}`} className={s.rowRemove}
                // Rows are kept by place: the next milestone moves up under this button. The last row's button goes with
                // its row, so focus goes to the row above, or to "add a milestone" when no row is left.
                onClick={(e) => {
                  if (i === rows.length - 1 && document.activeElement === e.currentTarget) document.getElementById(i > 0 ? `launch-x-${prefix}-${i - 1}-remove` : `launch-x-${prefix}-add`)?.focus();
                  set(rows.filter((_, j) => j !== i));
                }}
              ><CloseIcon /></IconButton>
            </div>
            {at?.row === i ? <ListError id={errorId} text={said} /> : null}
          </div>
        ))}
        {at ? null : <ListError id={errorId} text={said} />}
        {rows.length < EXTRA_LIMITS.maxMilestones ? (
          <Button
            id={`launch-x-${prefix}-add`} tone="soft" size="s" icon={<PlusIcon />} className={s.rowAdd}
            // The press that fills the list takes this button away: focus goes to the new row's reading.
            onClick={(e) => {
              if (rows.length + 1 === EXTRA_LIMITS.maxMilestones && document.activeElement === e.currentTarget) window.setTimeout(() => document.getElementById(`launch-x-${prefix}-${rows.length}-cap`)?.focus(), 0);
              set([...rows, fresh]);
            }}
          >add a milestone</Button>
        ) : null}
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
  const payoutInTeam = values.team.some((t) => t.to !== "link" && t.wallet.trim() === values.payoutWallet.trim());
  const anyHeld = values.team.some((t) => t.to === "link");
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
          {/* F1: the stall rule. Off unless switched on; the site then sends one period. */}
          <div className={s.moreBlock}>
            <h3 className={s.moreHead}>{STALL.heading}</h3>
            <Switch id={inputId("stall", "loyalty")} label={STALL.switch} checked={values.stallOn} onChange={(e) => change({ stallOn: e.target.checked })} />
            {values.stallOn
              ? say(SAY.stall(FORM_LIMITS.stallDays), STALL.floor, isOn("devms", values) ? STALL.devBurn(FORM_LIMITS.stallDays) : null, STALL.operator, values.locked ? STALL.locked : STALL.open)
              : say(STALL.off)}
          </div>
          {/* F3: the early window is set under "more rules". Holder rewards are set up here, so the rule is said here too. */}
          {say(moreIsOn("early", values) && x.early ? SAY.early(x.early.windowSlots) : SAY.earlyOff, EARLY.where)}
        </>
      ),
    },
    team: {
      help: <>{`Each share is ${creatorOf}.`}<br /><br />{values.locked ? SAY.teamLocked : SAY.teamOpen}{values.pair === "usdc" ? <><br /><br />{SAY.teamUsdc}</> : null}<br /><br />{HELD.help}</>,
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
                  const link = row.to === "link";
                  const setRow = (patch: Partial<TeamRow>) => change({ team: values.team.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
                  return (
                    // The address has a line to itself, so as much of it as fits is on screen; its last six characters
                    // are printed again beside the share, where two addresses with the same start can be told apart.
                    <div className={s.rowBlock} key={i}>
                      {/* F7: a share goes to a wallet named now, or waits in the vault for a claim link. */}
                      <label className={s.pick}>
                        <span>{HELD.toLabel(i + 1)}</span>
                        <select id={`launch-x-team-${i}-to`} value={link ? "link" : "wallet"} onChange={(e) => setRow({ to: e.target.value === "link" ? "link" : "wallet" })}>
                          <option value="wallet">{HELD.toWallet}</option>
                          <option value="link">{HELD.toLink}</option>
                        </select>
                      </label>
                      <div className={s.teamLine}>
                        {link ? <p className={`${s.say} ${s.teamWallet}`} id={`launch-x-team-${i}-wallet`} tabIndex={-1}>{HELD.fixed}</p> : (
                          <Field
                            id={`launch-x-team-${i}-wallet`} className={`${s.field} ${s.teamWallet}`} label={`Wallet ${i + 1}`} value={row.wallet}
                            invalid={bad === "a"} aria-describedby={bad === "a" ? "launch-x-team-error" : undefined}
                            onChange={(e) => setRow({ wallet: e.target.value })}
                            autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                          />
                        )}
                        <Field
                          id={`launch-x-team-${i}-pct`} className={`${s.field} ${s.rowPct}`} label="Share" aria-label={`Wallet ${i + 1} share`} trailing="%" inputMode="decimal" value={row.pct}
                          invalid={bad === "b"} aria-describedby={bad === "b" ? "launch-x-team-error" : undefined}
                          onChange={(e) => change({ team: values.team.map((r, j) => (j === i ? { ...r, pct: e.target.value } : r)) })} autoComplete="off"
                        />
                        <span className={s.teamEnds}>{link ? HELD.listed : address && !addressProblem(address) ? <>ends <span className={s.address}>{address.slice(-6)}</span></> : null}</span>
                        {/* aria-disabled, not disabled: the one wallet left cannot go, and removing wallet 1 of 2 leaves this
                            button on that wallet's row with the focus it has. Rows are kept by place: the next wallet moves up
                            under this button. The last row's button goes with its row, so focus goes to the row above. */}
                        <IconButton
                          id={`launch-x-team-${i}-remove`} label={`Remove wallet ${i + 1}`} className={s.rowRemove} aria-disabled={values.team.length === 1 || undefined}
                          onClick={(e) => {
                            if (values.team.length === 1) return;
                            if (i === values.team.length - 1 && document.activeElement === e.currentTarget) document.getElementById(`launch-x-team-${i - 1}-remove`)?.focus();
                            change({ team: values.team.filter((_, j) => j !== i) });
                          }}
                        ><CloseIcon /></IconButton>
                      </div>
                      {bad ? <ListError id="launch-x-team-error" text={teamSaid} /> : null}
                    </div>
                  );
                })}
                <p className={s.say} aria-live="polite">The shares add up to {percent(teamSum)}.</p>
                {teamAt ? null : <ListError id="launch-x-team-error" text={teamSaid} />}
                {values.team.length < EXTRA_LIMITS.maxTeam ? (
                  <Button
                    tone="soft" size="s" icon={<PlusIcon />} className={s.rowAdd}
                    // The press that fills the list takes this button away: focus goes to the new row's address.
                    onClick={(e) => {
                      if (values.team.length + 1 === EXTRA_LIMITS.maxTeam && document.activeElement === e.currentTarget) window.setTimeout(() => document.getElementById(`launch-x-team-${values.team.length}-wallet`)?.focus(), 0);
                      change({ team: [...values.team, { wallet: "", pct: "" }] });
                    }}
                  >add a wallet</Button>
                ) : null}
              </div>
              {anyHeld ? (
                <>
                  <Field
                    id={inputId("claimDays", "team")} className={s.field} label={HELD.daysLabel} trailing={HELD.daysUnit} inputMode="numeric" value={values.claimDays}
                    onChange={(e) => change({ claimDays: e.target.value })} error={errors.claimDays ?? null} showError={show("claimDays")}
                    hint={HELD.daysHint(FORM_LIMITS.claimDays.min, FORM_LIMITS.claimDays.max)} autoComplete="off"
                  />
                  {say(HELD.once, SAY.identityLinkLocked)}
                  <p className={`hand ${s.moreNote}`} aria-hidden="true">{HELD.note}</p>
                </>
              ) : null}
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

  // ---- "more rules": the hold, the lock clock and the early window. Each is off unless switched on, and each says
  // why when the rest of the form rules it out. ----
  const why = { hold: moreBlocked("hold", values), clock: moreBlocked("clock", values), early: moreBlocked("early", values) };
  const moreCount = moreOn(values).filter((id) => id !== "stall").length;
  const cliff = parseDays(values.cliffDays);
  const vest = parseDays(values.vestDays);
  const more = (
    <>
      <div className={s.moreBlock}>
        <h3 className={s.moreHead}>{HOLD.heading}</h3>
        <Switch id="launch-x-hold-on" label={HOLD.switch} checked={values.trialOn} disabled={why.hold !== null} hint={why.hold ?? undefined} onChange={(e) => change({ trialOn: e.target.checked })} />
        {why.hold === HOLD.noDevShares ? say(HOLD.noDevSharesWhy) : null}
        {moreIsOn("hold", values) ? (
          <>
            <Field
              id={inputId("trialDays", "more")} className={s.field} label={HOLD.daysLabel} trailing={HOLD.daysUnit} inputMode="numeric" value={values.trialDays}
              onChange={(e) => change({ trialDays: e.target.value })} error={errors.trialDays ?? null} showError={show("trialDays")}
              hint={HOLD.daysHint(FORM_LIMITS.trialDays.min, FORM_LIMITS.trialDays.max)} autoComplete="off"
            />
            {say(x.trial && !errors.trialDays ? SAY.trial(x.trial.days) : null, HOLD.starts, isOn("team", values) ? HOLD.team : null, HOLD.oneTransaction)}
            <p className={`hand ${s.moreNote}`} aria-hidden="true">{HOLD.note}</p>
          </>
        ) : why.hold ? null : say(HOLD.off)}
      </div>
      <div className={s.moreBlock}>
        <h3 className={s.moreHead}>{GRAD.heading}</h3>
        <Switch
          id="launch-x-clock-on" label={GRAD.switch} checked={values.vestFrom === "graduation"} disabled={why.clock !== null} hint={why.clock ?? undefined}
          onChange={(e) => change({ vestFrom: e.target.checked ? "graduation" : "buy" })}
        />
        {moreIsOn("clock", values) ? (
          <>
            <ListError id="launch-x-clock-error" text={errors.vestDays} />
            {say(Number.isInteger(cliff) && Number.isInteger(vest) && cliff <= vest ? GRAD.schedule(cliff, vest) : null, SAY.gradNever, GRAD.scope)}
          </>
        ) : why.clock ? null : say(GRAD.off)}
      </div>
      <div className={s.moreBlock}>
        <h3 className={s.moreHead}>{EARLY.heading}</h3>
        <Switch id="launch-x-early-on" label={EARLY.switch} checked={values.earlyOn} disabled={why.early !== null} hint={why.early ?? undefined} onChange={(e) => change({ earlyOn: e.target.checked })} />
        {moreIsOn("early", values) ? (
          <>
            <div className={s.choices} role="radiogroup" aria-label={EARLY.choiceLabel} aria-describedby={errors.earlySlots ? "launch-x-early-error" : "launch-x-early-hint"}>
              {FORM_LIMITS.earlySlots.map((slots) => (
                <label className={s.choice} key={slots}>
                  <input
                    type="radio" name="launch-x-early" id={values.earlySlots === String(slots) ? inputId("earlySlots", "more") : undefined} value={slots}
                    checked={values.earlySlots === String(slots)} onChange={() => change({ earlySlots: String(slots) })}
                  />
                  <span>{EARLY.choice(slots)}</span>
                </label>
              ))}
            </div>
            <p className={s.say} id="launch-x-early-hint">{EARLY.hint}</p>
            <ListError id="launch-x-early-error" text={errors.earlySlots} />
            {say(x.early && !errors.earlySlots ? SAY.early(x.early.windowSlots) : null, SAY.earlyTrust, EARLY.fixed, EARLY.yours)}
            <p className={`hand ${s.moreNote}`} aria-hidden="true">{EARLY.note}</p>
          </>
        ) : why.early ? null : say(SAY.earlyOff)}
      </div>
    </>
  );

  return (
    <>
      <div className={s.extras}>
        {OPTION_IDS.map((option) => {
          const why = option === "pair" ? null : blocked(option, values);
          const wrong = failing(option);
          // The first row (never blocked) takes focus when the step opens: StepShell looks for data-autofocus.
          return (
            <button
              type="button" key={option} id={extraRowId(option)} className={s.extraRow} aria-haspopup="dialog" aria-disabled={why ? true : undefined} data-autofocus={option === "pair" ? "" : undefined}
              data-on={isOn(option, values) || (option === "loyalty" && moreIsOn("stall", values)) ? "" : undefined} data-invalid={wrong ? "" : undefined}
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
      {/* Not a seventh row of the grid: one quieter line under it, for the three rules most launches leave alone. */}
      <button
        type="button" id={extraRowId("more")} className={s.moreRow} aria-haspopup="dialog" data-on={moreCount ? "" : undefined} data-invalid={failing("more") ? "" : undefined}
        onClick={(e) => dialogs.current.more?.open(e.currentTarget)}
      >
        <span className={s.extraLabel}>{MORE.label}</span>
        <span className={s.extraState}>{failing("more") ? MORE.fix : moreCount ? MORE.on(moreCount) : MORE.none}<ArrowRightIcon /></span>
      </button>

      {POP_IDS.map((option) => (
        <Dialog
          key={option} ref={(handle) => { dialogs.current[option] = handle; }} size="s" lede={option === "more" ? MORE.lede : EXTRAS[option].lede} footer={done(option)}
          title={option === "more" ? MORE.title : EXTRAS[option].title}
          titleAside={option === "more" ? <HelpDot label={MORE.helpLabel}>{MORE.help}</HelpDot> : <HelpDot label={EXTRAS[option].label}>{body[option].help}</HelpDot>}
        >
          <div className={s.extraForm} onKeyDown={onKey(option)}>{option === "more" ? more : body[option].content}</div>
        </Dialog>
      ))}
    </>
  );
}

/** Every extras field key, for telling them from the rest of the form's keys. */
const INPUT_KEYS: Record<ExtrasKey, true> = { pair: true, gradSplit: true, loyaltyBoost: true, loyaltyLookback: true, minEligible: true, stall: true, team: true, claimDays: true, reservePct: true, reserveDeadline: true, burnMilestones: true, devMilestones: true, confirmHours: true, trialDays: true, earlySlots: true };
export const isExtrasKey = (key: FieldKey): key is ExtrasKey => key in INPUT_KEYS;
