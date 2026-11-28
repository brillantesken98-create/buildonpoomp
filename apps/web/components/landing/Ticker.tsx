import s from "./Ticker.module.css";

// Honest status lines in the manner of a launchpad ticker. None of these is a trade, a count we made up or live activity.
const LINES = [
  "coins launched today: 0",
  "still devnet",
  "we checked again. still 0.",
  "volume: none. very honest",
  "not affiliated with pump.fun",
  "platform fee: Fee to confirm",
  "audits: 0",
  "no lottery. no pooled presale.",
  "brick status: brick",
];

function Lines({ hidden = false }: { hidden?: boolean }) {
  return (
    <ul className={s.list} aria-hidden={hidden ? true : undefined} data-copy={hidden ? "" : undefined}>
      {LINES.map((line) => <li key={line}>{line}</li>)}
    </ul>
  );
}

/**
 * The one loop on the still page: a CSS marquee. It pauses on hover, on focus and with the pause switch.
 * Under reduced motion it does not move: the lines wrap and all stay readable. The second copy is hidden
 * from assistive tech, so nothing is read twice.
 */
export function Ticker() {
  return (
    <aside className={`on-accent ${s.ticker}`} aria-label="Status ticker">
      <div className={s.window}>
        <div className={s.track}>
          <Lines />
          <Lines hidden />
        </div>
      </div>
      <label className={s.pause}>
        <input className="sr-only" type="checkbox" />
        <span className={s.on}>pause</span>
        <span className={s.off}>paused</span>
        <span className="sr-only"> the status ticker</span>
      </label>
    </aside>
  );
}
