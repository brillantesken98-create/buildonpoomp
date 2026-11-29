import { Suspense } from "react";
import { connection } from "next/server";
import type { DevLock as DevLockData } from "@/lib/platform-shared";
import { addSeconds, count, isoDate, supplyShare } from "./format";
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
      ? "The lock period is over. The creator's part has vested. The part set aside for holders is released at milestones, not by time."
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
export function DevLock({ lock, symbol, pending = null, noCoin = false }: { lock: DevLockData | null; symbol: string; pending?: Pending | null; noCoin?: boolean }) {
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
            <dt>Set aside for holders</dt>
            <dd>{count(lock.holderTokens)} <span className={s.unit}>{symbol}</span><span className={s.sub}>released to holders at milestones, never to the creator. The cliff and the bar are for the other {count(lock.tokens - lock.holderTokens)}</span></dd>
          </div>
        ) : null}
        <div className={s.kvRow}>
          <dt>Cliff</dt>
          <dd><time dateTime={dates.cliff}>{isoDate(dates.cliff)}</time><span className={s.sub}>the mark on the bar</span></dd>
        </div>
      </dl>
      <Suspense fallback={<Track dates={dates} cliffShare={cliffShare} elapsed={null} text="Checking the clock." />}>
        <LiveTrack dates={dates} cliffShare={cliffShare} holderPart={Boolean(lock.holderTokens)} />
      </Suspense>
    </div>
  );
}
