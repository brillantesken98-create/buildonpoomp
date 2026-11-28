import { Suspense } from "react";
import { connection } from "next/server";
import type { DevLock as DevLockData } from "@/lib/platform-shared";
import { addSeconds, count, isoDate, supplyShare } from "./format";
import ui from "./ui.module.css";
import styles from "./DevLock.module.css";

type Dates = { start: string; cliff: string; vested: string };

/** The bar's frame, drawn the same with or without the current time, so nothing shifts when it lands. */
function Track({ dates, cliffShare, elapsed, text }: { dates: Dates; cliffShare: number; elapsed: number | null; text: string }) {
  const percent = elapsed === null ? 0 : Math.round(elapsed * 1000) / 10;
  return (
    <div className={styles.progress}>
      <div
        className={styles.track}
        role="progressbar"
        aria-label="Share of the lock period that has passed"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={elapsed === null ? undefined : percent}
        aria-valuetext={text}
      >
        {elapsed ? <span className={styles.fill} style={{ width: `${percent}%` }} /> : null}
        <span className={styles.cliff} style={{ left: `${cliffShare * 100}%` }} />
      </div>
      <div className={styles.ends}>
        <span><time dateTime={dates.start}>{isoDate(dates.start)}</time><span className={ui.sub}>locked</span></span>
        <span className={styles.end}><time dateTime={dates.vested}>{isoDate(dates.vested)}</time><span className={ui.sub}>fully vested</span></span>
      </div>
      <p className={styles.state}>{text}</p>
    </div>
  );
}

/** Reads the clock at request time, so the bar is never a stale prerender. */
async function requestTime() {
  await connection();
  return Date.now();
}

async function LiveTrack({ dates, cliffShare }: { dates: Dates; cliffShare: number }) {
  const now = await requestTime();
  const start = Date.parse(dates.start);
  const end = Date.parse(dates.vested);
  const elapsed = Math.min(1, Math.max(0, (now - start) / (end - start)));
  const share = `${(elapsed * 100).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  const text = now >= end
    ? "The lock period is over. Everything has vested."
    : now >= Date.parse(dates.cliff)
      ? `${share} of the lock period has passed. The cliff is behind it.`
      : `${share} of the lock period has passed. Nothing unlocks before the cliff on ${isoDate(dates.cliff)}.`;
  return <Track dates={dates} cliffShare={cliffShare} elapsed={elapsed} text={text} />;
}

/** The dev buy that the creator locked at launch: how much, and the three dates that govern it. */
export function DevLock({ lock, symbol }: { lock: DevLockData | null; symbol: string }) {
  if (!lock) {
    return (
      <div className={styles.none}>
        <p>No dev lock on this coin.</p>
        <p className={ui.muted}>The creator did not lock a dev buy at launch. Locking one is optional.</p>
      </div>
    );
  }
  const dates: Dates = { start: lock.startedAt, cliff: addSeconds(lock.startedAt, lock.cliffSeconds), vested: addSeconds(lock.startedAt, lock.vestSeconds) };
  const cliffShare = lock.vestSeconds > 0 ? Math.min(1, lock.cliffSeconds / lock.vestSeconds) : 0;
  return (
    <>
      <dl className={ui.kv}>
        <div className={ui.kvRow}>
          <dt>Tokens locked</dt>
          <dd>{count(lock.tokens)} <span className={ui.unit}>{symbol}</span><span className={ui.sub}>{supplyShare(lock.tokens)} of supply</span></dd>
        </div>
        <div className={ui.kvRow}>
          <dt>Cliff</dt>
          <dd><time dateTime={dates.cliff}>{isoDate(dates.cliff)}</time><span className={ui.sub}>the mark on the bar</span></dd>
        </div>
      </dl>
      <Suspense fallback={<Track dates={dates} cliffShare={cliffShare} elapsed={null} text="Checking the clock." />}>
        <LiveTrack dates={dates} cliffShare={cliffShare} />
      </Suspense>
    </>
  );
}
