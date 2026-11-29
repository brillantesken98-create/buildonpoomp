import type { Coin, VaultEvent } from "@/lib/platform-shared";
import { compact, count, isoDate, isoTime } from "./format";
import s from "./dialog.module.css";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STEPS = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 90 * DAY, 365 * DAY];
const MAX_X_INTERVALS = 6;

/** A round step so that 3 to 5 gridlines cover the maximum, with the top tick above it. */
function yScale(max: number) {
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  const top = (Math.floor(max / step) + 1) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

/** A time axis on one step from start to end, so the first and last labels sit on the plot's edges. */
function xScale(from: number, to: number) {
  const step = STEPS.find((st) => Math.ceil(to / st) - Math.floor(from / st) <= MAX_X_INTERVALS) ?? STEPS[STEPS.length - 1];
  const start = Math.floor(from / step) * step;
  const end = Math.max(Math.ceil(to / step) * step, start + step);
  const ticks: number[] = [];
  for (let t = start; t <= end; t += step) ticks.push(t);
  return { start, end, step, ticks };
}

/** True when there is a chart to draw: one burn is a figure, not a chart. */
export const hasBurnChart = (events: VaultEvent[]) => events.filter((e) => e.kind === "burn" && e.tokens).length >= 2;

/**
 * One chart, one question: how much of the supply has this vault burned so far?
 * Cumulative tokens burned as a stepped line (a burn is an event, so the line only moves when one happens),
 * from 0 at launch. Returns nothing with fewer than two burns.
 */
export function BurnChart({ coin, events }: { coin: Coin; events: VaultEvent[] }) {
  const burns = events.filter((e) => e.kind === "burn" && e.tokens).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (burns.length < 2) return null;

  const launched = Date.parse(coin.createdAt);
  const lastSeen = Math.max(...events.map((e) => Date.parse(e.at)));
  const points = burns.reduce<{ t: number; total: number }[]>((acc, b) => {
    const before = acc.length ? acc[acc.length - 1].total : 0;
    return [...acc, { t: Date.parse(b.at), total: before + (b.tokens ?? 0) }];
  }, []);
  const total = points[points.length - 1].total;

  const x = xScale(Math.min(launched, points[0].t), lastSeen);
  const y = yScale(total);
  const px = (t: number) => ((t - x.start) / (x.end - x.start)) * 100;
  const py = (v: number) => (1 - v / y.top) * 100;

  // Stepped path: flat until a burn, straight up at the burn, flat to the last event seen.
  const d = [
    `M${px(Math.min(launched, points[0].t)).toFixed(3)} ${py(0).toFixed(3)}`,
    ...points.map((p) => `H${px(p.t).toFixed(3)} V${py(p.total).toFixed(3)}`),
    `H${px(lastSeen).toFixed(3)}`,
  ].join(" ");

  const subDay = x.step < DAY;
  const tickLabel = (t: number) => (subDay && isoTime(t) !== "00:00" ? isoTime(t) : isoDate(t).slice(5));
  const range = isoDate(x.start) === isoDate(x.end) ? isoDate(x.start) : `${isoDate(x.start)} to ${isoDate(x.end)}`;

  return (
    <figure className={s.figure}>
      <figcaption className={s.chartCaption}>
        <span className={s.chartTitle}>{coin.symbol} burned, running total</span>
        <span className={s.chartRange}>{range}, UTC</span>
        <span className="sr-only">
          . 0 at launch on {isoDate(launched)}, {count(total)} {coin.symbol} after {burns.length} burns, the last on {isoDate(points[points.length - 1].t)} at {isoTime(points[points.length - 1].t)} UTC. Each burn is listed in the activity tab.
        </span>
      </figcaption>
      <div className={s.chart} aria-hidden="true">
        <div className={s.yLane}>
          {y.ticks.map((v) => (
            <span key={v} className={s.yTick} style={{ top: `${py(v)}%` }}>{compact(v)}</span>
          ))}
        </div>
        <div className={s.plotBox}>
          <svg className={s.plot} viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
            {y.ticks.map((v) => (
              <line key={v} className={v === 0 ? s.baseline : s.gridline} x1="0" x2="100" y1={py(v)} y2={py(v)} vectorEffect="non-scaling-stroke" />
            ))}
            <path className={s.chartLine} d={d} vectorEffect="non-scaling-stroke" />
          </svg>
        </div>
        <div className={s.xLane}>
          {x.ticks.map((t, i) => (
            <span key={t} className={s.xTick} data-edge={i === 0 ? "start" : i === x.ticks.length - 1 ? "end" : undefined} style={{ left: `${px(t)}%` }}>
              {tickLabel(t)}
            </span>
          ))}
        </div>
      </div>
    </figure>
  );
}
