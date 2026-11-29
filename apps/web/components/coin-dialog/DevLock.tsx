import { Suspense } from "react";
import { connection } from "next/server";
import type { Milestone } from "@/lib/coin-extras";
import type { DevLock as DevLockData } from "@/lib/platform-shared";
import { EligibleHelp, milestoneDoes, milestoneRule, oneRule } from "./Extras";
import { addSeconds, count, isoDate, quoteAmount, supplyShare } from "./format";
import s from "./dialog.module.css";

type Dates = { start: string; cliff: string; vested: string };

/** The bar's frame, drawn the same with or without the current time, so nothing shifts when it lands. */
function Track({ dates, cliffShare, elapsed, text }: { dates: Dates; cliffShare: number; elapsed: number | null; text: string }) {
  const percent = elapsed === null ? 0 : Math.round(elapsed * 1000) / 10;
  return (
    <div className={s.progress}>
      <div className={s.track} role="progressbar" aria-label="Share of the lock period that has passed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={elapsed === null ? undefined : percent} aria-valuetext={text}>
        {elapsed ? <span className={s.fill} style={{ width: `${percent}%` }} /> : null}
        <span className={s.cliff} style={{ left: `${cliffShare * 100}%` }} />
      </div>
      <div className={s.ends}>
        <span><time dateTime={dates.start}>{isoDate(dates.start)}</time><span className={s.sub}>locked</span></span>
        <span className={s.end}><time dateTime={dates.vested}>{isoDate(dates.vested)}</time><span className={s.sub}>fully vested</span></span>
      </div>
      <p className={s.lockState}>{text}</p>
    </div>
  );
}

/** Reads the clock at request time, so the bar is never a stale prerender. */
async function requestTime() {
  await connection();
  return Date.now();
}

async function LiveTrack({ dates, cliffShare, holderPart }: { dates: Dates; cliffShare: number; holderPart: boolean }) {
  const now = await requestTime();
  const start = Date.parse(dates.start);
  const end = Date.parse(dates.vested);
  const elapsed = Math.min(1, Math.max(0, (now - start) / (end - start)));
  const share = `${(elapsed * 100).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  const text = now >= end
    ? (holderPart
      ? "The lock period is over. The creator's part has vested. The part set aside for eligible holders is released at milestones, not by time."
      : "The lock period is over. Everything has vested.")
    : now >= Date.parse(dates.cliff)
      ? `${share} of the lock period has passed. The cliff is behind it.`
      : `${share} of the lock period has passed. Nothing unlocks before the cliff on ${isoDate(dates.cliff)}.`;
  return <Track dates={dates} cliffShare={cliffShare} elapsed={elapsed} text={text} />;
}

/** The dev buy that the creator locked at launch: how much, and the three dates that govern it. */
type Pending = { amount: string; unit: string; bound: boolean };
/**
 * `pending`: a dev buy deposit is sitting in the vault and nothing has been bought with it yet, so "the creator did
 * not lock a dev buy" would be false. `noCoin`: the vault has no coin behind it, so there is no coin to speak of.
 */
type Extra = { unit?: string; decimals?: number; milestones?: Milestone[]; minCoins?: number };
/** What the vault's dev-lock milestones promise before anything is locked: said as not active, never as locked. */
function NotActive({ milestones, unit, decimals }: { milestones: Milestone[]; unit: string; decimals: number }) {
  if (milestones.length === 0) return null;
  return (
    <>
      <p className={s.strong}>Dev-lock milestones: not active. Nothing is locked yet.</p>
      {oneRule(milestones) ? <p className={s.faint}>{milestoneRule(milestones[0])}</p> : null}
      <ol className={s.lines}>
        {milestones.map((m, i) => (
          <li key={i} className={s.line}>
            <span className={`${s.lineLead} nums`}>{quoteAmount(m.threshold, decimals)} {unit}</span>
            <span className={s.lineText}>{milestoneDoes(m, false)}.{oneRule(milestones) ? null : ` ${milestoneRule(m)}`}</span>
          </li>
        ))}
      </ol>
    </>
  );
}
export function DevLock({ lock, symbol, pending = null, noCoin = false, unit = "SOL", decimals = 9, milestones = [], minCoins = 0 }: { lock: DevLockData | null; symbol: string; pending?: Pending | null; noCoin?: boolean } & Extra) {
  if (!lock && pending) {
    return (
      <div className={s.stack}>
        <p className={s.strong}>A dev buy deposit of {pending.amount} {pending.unit} is waiting in this vault.</p>
        <p className={s.faint}>
          {pending.bound
            ? "Nothing has been bought with it yet, so nothing is locked. The wallet that launched can make the buy at the current price, or take the deposit back where the vault allows it."
            : noCoin
              ? "No coin was created, so nothing was bought and nothing is locked. The wallet that launched can close the vault and take the deposit back."
              : "The vault is not bound to its coin, so nothing was bought and nothing is locked."}
        </p>
        {noCoin ? null : <NotActive milestones={milestones} unit={unit} decimals={decimals} />}
      </div>
    );
  }
  if (!lock && noCoin) {
    return (
      <div className={s.stack}>
        <p className={s.strong}>No dev lock.</p>
        <p className={s.faint}>No coin was created, so nothing was bought or locked.</p>
      </div>
    );
  }
  if (!lock) {
    return (
      <div className={s.stack}>
        <p className={s.strong}>No dev lock on this coin.</p>
        <p className={s.faint}>The creator did not lock a dev buy at launch. Locking one is optional.</p>
      </div>
    );
  }
  const dates: Dates = { start: lock.startedAt, cliff: addSeconds(lock.startedAt, lock.cliffSeconds), vested: addSeconds(lock.startedAt, lock.vestSeconds) };
  const cliffShare = lock.vestSeconds > 0 ? Math.min(1, lock.cliffSeconds / lock.vestSeconds) : 0;
  return (
    <div className={s.stack}>
      <dl className={s.kv}>
        <div className={s.kvRow}>
          <dt>Tokens locked</dt>
          <dd>{count(lock.tokens)} <span className={s.unit}>{symbol}</span><span className={s.sub}>{supplyShare(lock.tokens)} of supply</span></dd>
        </div>
        {lock.holderTokens ? (
          <div className={s.kvRow}>
            <dt>For eligible holders</dt>
            <dd>{count(lock.holderTokens)} <span className={s.unit}>{symbol}</span><EligibleHelp minCoins={minCoins} /><span className={s.sub}>{supplyShare(lock.holderTokens)} of supply, released at milestones to eligible holders. It never unlocks to the creator payout wallet by time. The cliff and the bar are for the other {count(lock.tokens - lock.holderTokens)}</span></dd>
          </div>
        ) : null}
        <div className={s.kvRow}>
          <dt>Cliff</dt>
          <dd><time dateTime={dates.cliff}>{isoDate(dates.cliff)}</time><span className={s.sub}>the mark on the bar</span></dd>
        </div>
      </dl>
      {lock.holderTokens && milestones.length > 0 ? (
        <section className={s.stack} aria-label="Dev-lock milestones">
          {oneRule(milestones) ? <p className={s.faint}>{milestoneRule(milestones[0])}</p> : null}
          <ol className={s.lines}>
            {milestones.map((m, i) => (
              <li key={i} className={s.line} data-milestone={m.status}>
                <span className={`${s.lineLead} nums`}>{quoteAmount(m.threshold, decimals)} {unit}</span>
                <span className={s.lineText}>
                  <span className="nums">{count(Math.floor((lock.tokens * m.devReleaseBps) / 10_000))}</span> {symbol}: {milestoneDoes(m, false)}.{oneRule(milestones) ? null : ` ${milestoneRule(m)}`}
                  <span className={s.sub}>{m.status === "fired" ? "released" : m.status === "confirmed" ? "confirmed, waiting to be released" : m.status === "armed" ? "window open" : "waiting"}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className={s.faint}>
            Released tokens go to eligible holders in proportion to their weight. That includes every wallet the creator or early buyers control: whoever holds most of the coin outside the pool receives most of each release.
            {minCoins > 0 ? ` Wallets holding fewer than ${count(minCoins)} coins, wallets owned by programs, and shares smaller than 0.01% of a release receive nothing.` : " Wallets owned by programs and shares smaller than 0.01% of a release receive nothing."}
            {" "}Tokens for a milestone that is never confirmed stay locked for ever.
            {" "}Released tokens must be claimed inside the claim window of their release (at least 3 days). What is not claimed by then is burned.
          </p>
        </section>
      ) : null}
      <Suspense fallback={<Track dates={dates} cliffShare={cliffShare} elapsed={null} text="Checking the clock." />}>
        <LiveTrack dates={dates} cliffShare={cliffShare} holderPart={Boolean(lock.holderTokens)} />
      </Suspense>
    </div>
  );
}
