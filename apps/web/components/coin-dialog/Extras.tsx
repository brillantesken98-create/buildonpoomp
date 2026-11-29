import { Suspense } from "react";
import { connection } from "next/server";
import { HelpDot } from "@/components/ui/HelpDot";
import type { CoinExtras, Milestone } from "@/lib/coin-extras";
import { pct, short } from "@/lib/platform-shared";
import { CopyButton } from "./CopyButton";
import { count, isoDate, isoStamp, quoteAmount } from "./format";
import s from "./dialog.module.css";

/** A confirmation window in words: whole hours where it is hours, else minutes or seconds (a test stack's windows are seconds long). */
export function windowWords(secs: number): string {
  const n = (v: number, unit: string) => `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${unit}${v === 1 ? "" : "s"}`;
  return secs >= 3600 ? n(secs / 3600, "hour") : secs >= 60 ? n(secs / 60, "minute") : n(secs, "second");
}
const checksOf = (m: Milestone) => (m.intervals > 0 && m.confirmSecs / m.intervals === 300 ? "5-minute checks" : "checks");
/**
 * How a coin's milestones are confirmed, in the sentence docs/V2_SPEC.md 10.4 allows (cranked readings, the window, the
 * two tolerances), said once for the whole table: a vault keeps one confirmation time for all of them.
 */
export function milestoneRule(m: Milestone): string {
  return `A milestone is confirmed when cranked readings of the price x 1 billion coins stay at or above its reading across ${windowWords(m.confirmSecs)} (at least 80% of ${checksOf(m)} at or above, at most 10% below).`;
}
/** What one milestone releases once confirmed, without its reading. `reserve: false` leaves the burn reserve out (it is spent, or another tab's subject). */
export function milestoneDoes(m: Milestone, reserve = true): string {
  return [reserve && m.reserveReleaseBps > 0 ? `releases ${pct(m.reserveReleaseBps)} of the burn reserve` : null, m.devReleaseBps > 0 ? `releases ${pct(m.devReleaseBps)} of the dev tokens to eligible holders` : null].filter(Boolean).join(", and ");
}
/** True when every row is confirmed the same way, so the rule can be said once. Always so on a vault this program made. */
export const oneRule = (ms: Milestone[]) => ms.every((m) => m.confirmSecs === ms[0].confirmSecs && m.intervals === ms[0].intervals);
const STATUS: Record<Milestone["status"], string> = { waiting: "Waiting", armed: "Window open", confirmed: "Confirmed", fired: "Released" };
const statusWords = (m: Milestone) => (m.status === "armed" && m.good !== null && m.bad !== null ? `${STATUS.armed}: ${m.good} good, ${m.bad} bad of ${m.intervals} checks so far` : STATUS[m.status]);

/** Who holder rewards and dev-token releases reach, one tap away wherever the page says "eligible holders". */
export function EligibleHelp({ minCoins }: { minCoins: number }) {
  return (
    <HelpDot label="who is eligible">
      Wallets owned by programs (multisigs, liquidity positions, lending) receive nothing.
      {minCoins > 0 ? <><br />Wallets holding fewer than {count(minCoins)} coins receive nothing.</> : null}
      <br />A share under the round&apos;s minimum is not paid.
    </HelpDot>
  );
}

/** The loyalty weighting of a version 2 vault, in the sentences the launch review printed. While the vault is not locked the creator can still change all of it, and the page says so. */
export function LoyaltyRules({ extras, locked }: { extras: CoinExtras; locked: boolean }) {
  const l = extras.loyalty;
  if (!l) return null;
  const days = l.lookbackSecs / 86_400;
  return (
    <section className={s.stack} aria-label="Holder rewards weighting">
      <p className={s.strong}>Weighted by time held<EligibleHelp minCoins={extras.minEligibleCoins} /></p>
      <p className={s.faint}>
        Holder rewards are weighted by time held. A wallet&apos;s weight is its average balance over the period plus up to {pct(l.boostBps)} extra for coins it has held without a break for {days.toLocaleString("en-US", { maximumFractionDigits: 2 })} {days === 1 ? "day" : "days"}.
        {extras.minEligibleCoins > 0 ? ` Wallets holding fewer than ${count(extras.minEligibleCoins)} coins, and wallets owned by programs (multisigs, liquidity positions, lending), receive nothing.` : " Wallets owned by programs (multisigs, liquidity positions, lending) receive nothing."}
        {" "}Weights are computed by the platform from public balance samples. The program cannot check them; it enforces a 24 hour delay and an independent veto before any payout.
        {" "}{locked ? "These settings are permanent." : "The creator can still change the weighting, the period and the minimum balance for rounds not yet posted."}
      </p>
    </section>
  );
}

/** The wallets that share the creator payout, what each is owed and was paid, and whether the shares can still change. One line per wallet. */
export function TeamRules({ extras, unit, decimals, locked, tokenQuote }: { extras: CoinExtras; unit: string; decimals: number; locked: boolean; tokenQuote: boolean }) {
  if (extras.team.length < 2) return null;
  return (
    <section className={s.stack} aria-label="Team">
      <p className={s.strong}>Team of {extras.team.length}</p>
      <p className={s.faint}>{extras.team.length} wallets share the creator payout. {locked ? "These percentages are permanent." : "The creator can change these percentages for future fees. Fees already credited cannot be taken back."}</p>
      <ul className={s.lines}>
        {extras.team.map((t) => (
          <li key={t.wallet} className={s.line}>
            <span className={`${s.lineLead} nums`}>{pct(t.bps)}</span>
            <span className={s.lineText}>
              <span className={s.address} title={t.wallet}>{short(t.wallet)}</span>
              <span className={s.sub}>
                owed <span className="nums">{quoteAmount(t.owed, decimals)}</span> {unit}, paid <span className="nums">{quoteAmount(t.paid, decimals)}</span> {unit}
                {tokenQuote && t.hasQuoteAccount === false ? `. No ${unit} account yet: this wallet cannot be paid until its owner creates one` : ""}
              </span>
            </span>
            <CopyButton value={t.wallet} label={`Copy the team wallet ${short(t.wallet)}`} />
          </li>
        ))}
      </ul>
    </section>
  );
}

type MilestoneProps = { extras: CoinExtras; unit: string; decimals: number; locked: boolean; bound: boolean; detached?: boolean };
/** Reads the clock at request time, so a deadline that has passed is never printed as still ahead from a stale render. */
async function requestTime() {
  await connection();
  return Date.now();
}
async function LiveMilestones(props: MilestoneProps) {
  const now = await requestTime();
  const deadline = props.extras.reserveDeadline ? Date.parse(props.extras.reserveDeadline) : NaN;
  return <MilestoneBody {...props} passed={Number.isFinite(deadline) && now >= deadline} />;
}

/**
 * The burn reserve and the milestone table: what is set aside, what releases it, where each milestone stands. Once the
 * deadline has passed or pump.fun has redirected the coin's fees, the program treats the whole reserve as released
 * (docs/V2_SPEC.md 8.2): nothing is set aside any more and no milestone releases anything from it, and the page says
 * that in place of the promises. The deadline is held against the clock of the request.
 */
export function MilestoneRules(props: MilestoneProps) {
  if (props.extras.milestones.length === 0) return null;
  return (
    <Suspense fallback={<MilestoneBody {...props} passed={false} />}>
      <LiveMilestones {...props} />
    </Suspense>
  );
}

function MilestoneBody({ extras, unit, decimals, locked, bound, detached = false, passed }: MilestoneProps & { passed: boolean }) {
  const { bonding, graduated } = extras.reserveBps;
  const reserve = Math.max(bonding, graduated);
  const share = bonding === graduated ? pct(bonding) : `${pct(bonding)} on the bonding curve and ${pct(graduated)} after graduation`;
  const date = extras.reserveDeadline ? isoDate(extras.reserveDeadline) : null;
  // Over: the keeper has seen the whole reserve released, or the deadline is behind us, or the vault is detached.
  const over = reserve > 0 && (detached || passed || extras.reserveCumBps >= 10_000);
  const ms = extras.milestones;
  const same = oneRule(ms);
  return (
    <section className={s.stack} aria-label="Milestones" data-reserve={reserve > 0 ? (over ? "over" : "open") : undefined}>
      {!bound ? <p className={s.strong}>Milestones: not active. The vault is not bound to its coin.</p> : null}
      {reserve > 0 && over ? (
        <>
          <p className={s.strong}>Burn milestones: over</p>
          <p className={s.faint}>
            {detached ? "pump.fun redirected this coin's creator fees, so the reserve no longer waits for milestones." : date ? <>The deadline passed on <time dateTime={extras.reserveDeadline ?? undefined}>{date}</time>.</> : "Everything set aside has been released."}
            {" "}Everything that was set aside is used to buy and burn the coin, in small steps, and nothing more is set aside. Milestones no longer release anything from it.
          </p>
        </>
      ) : reserve > 0 ? (
        <>
          <p className={s.strong}>Burn milestones</p>
          <p className={s.faint}>
            {share} of fees are set aside. When a milestone is confirmed, its share of everything set aside so far, and of everything set aside later, is used to buy and burn the coin, in small steps.
            {date ? <> Anything not released by <time dateTime={extras.reserveDeadline ?? undefined}>{date}</time> is used to buy and burn the coin anyway.</> : null}
            {locked ? "" : ` The creator can still change the share set aside${date ? ` and can bring ${date} forward, with at least 7 days' notice` : ""}.`}
          </p>
        </>
      ) : <p className={s.strong}>Milestones</p>}
      {same ? <p className={s.faint}>{milestoneRule(ms[0])}</p> : null}
      <ol className={s.lines}>
        {ms.map((m, i) => {
          // A milestone the reserve did not wait for: it was to release part of it and never did.
          const overtaken = over && m.reserveReleaseBps > 0 && m.status !== "fired";
          const does = milestoneDoes(m, !overtaken);
          return (
            <li key={i} className={s.line} data-milestone={overtaken && !m.devReleaseBps ? "overtaken" : m.status}>
              <span className={`${s.lineLead} nums`}>{quoteAmount(m.threshold, decimals)} {unit}</span>
              <span className={s.lineText}>
                {does ? `${does}.` : overtaken ? `was to release ${pct(m.reserveReleaseBps)} of the burn reserve.` : "releases nothing."}
                {same ? null : ` ${milestoneRule(m)}`}
                <span className={s.sub}>
                  {overtaken && !m.devReleaseBps ? "Overtaken: the reserve was released without it" : statusWords(m)}
                  {overtaken && m.devReleaseBps ? `. Its ${pct(m.reserveReleaseBps)} of the burn reserve was released without it` : ""}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      <p className={s.faint}>
        {extras.lastReading ? <>Last reading: <span className="nums">{quoteAmount(extras.lastReading.units, decimals)}</span> {unit}, at <time dateTime={extras.lastReading.at}>{isoStamp(extras.lastReading.at)}</time> UTC. </> : "No reading yet. "}
        Readings are sent by this site&apos;s keeper and by anyone who wants to. A reading can be faked for a moment; a milestone needs a whole window of them.
      </p>
    </section>
  );
}
