import type { Split } from "@/components/FeeSplitter";
import { BrickMark } from "@/components/Logo";
import { SplitBar } from "@/components/ui/SplitBar";
import s from "./launch.module.css";

/**
 * The coin as typed so far, drawn like a card on the coin board: picture, name, ticker, the tiny split bar.
 * It is the visitor's own draft, never a coin that exists; the panel hides it from screen readers (the form says it all).
 */
export function CoinPreview({ picture, name, symbol, split, locked, className }: { picture: string | null; name: string; symbol: string; split: Split | null; locked: boolean; className?: string }) {
  return (
    <div className={className ? `${s.card} ${className}` : s.card}>
      <div className={s.cardPic} data-empty={picture ? undefined : ""}>
        {picture ? (
          // A local blob preview: there is no URL for the image optimiser to fetch.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={picture} width={160} height={160} alt="" />
        ) : (
          <BrickMark size={72} />
        )}
      </div>
      <p className={s.cardName} data-empty={name ? undefined : ""}>{name || "ur coin"}</p>
      <p className={s.cardTicker} data-empty={symbol ? undefined : ""}>{symbol || "TICKER"}</p>
      {split ? <SplitBar key="bar" className={s.cardBar} burnBps={split.buybackBurnBps} holdersBps={split.holderRewardsBps} creatorBps={split.creatorPayoutBps} locked={locked} size="s" /> : <span className={s.cardBarEmpty} />}
    </div>
  );
}

/** The same draft as one slim row, for screens with no room for the card: thumbnail, name, ticker, the split bar. */
export function CoinStrip({ picture, name, symbol, split, locked, className }: { picture: string | null; name: string; symbol: string; split: Split | null; locked: boolean; className?: string }) {
  return (
    <div className={className ? `${s.stripCard} ${className}` : s.stripCard} aria-hidden="true">
      <div className={s.stripPic} data-empty={picture ? undefined : ""}>
        {picture ? (
          // A local blob preview: there is no URL for the image optimiser to fetch.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={picture} width={44} height={44} alt="" />
        ) : (
          <BrickMark size={34} />
        )}
      </div>
      <div className={s.stripWords}>
        <p className={s.cardName} data-empty={name ? undefined : ""}>{name || "ur coin"}</p>
        <p className={s.cardTicker} data-empty={symbol ? undefined : ""}>{symbol || "TICKER"}</p>
      </div>
      {split ? <SplitBar key="bar" className={s.stripBar} burnBps={split.buybackBurnBps} holdersBps={split.holderRewardsBps} creatorBps={split.creatorPayoutBps} locked={locked} size="m" /> : <span className={s.stripBarEmpty} />}
    </div>
  );
}

/** A drawn padlock whose shackle drops shut when the rules are locked. Decorative: the switch beside it says the state. */
export function LockArt({ locked, className }: { locked: boolean; className?: string }) {
  return (
    <svg className={className ? `${s.lock} ${className}` : s.lock} viewBox="0 0 96 112" data-locked={locked ? "" : undefined} aria-hidden="true" focusable="false">
      <path className={s.lockShackle} d="M28 58V36a20 20 0 0140 0v22" />
      <rect className={s.lockBody} x="10" y="50" width="76" height="56" rx="18" />
      <circle className={s.lockEye} cx="48" cy="74" r="7" />
      <path className={s.lockEye} d="M48 78v10" />
    </svg>
  );
}

/** The little wall poomp stands behind (and ducks behind when a pop-up opens): three soft bricks in the fee colours. */
export function Wall({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 252 44" aria-hidden="true" focusable="false">
      <g stroke="var(--outline)" strokeWidth="5" strokeLinejoin="round">
        <rect x="4" y="5" width="78" height="34" rx="14" fill="var(--fee-holders)" />
        <rect x="87" y="5" width="78" height="34" rx="14" fill="var(--fee-burn)" />
        <rect x="170" y="5" width="78" height="34" rx="14" fill="var(--fee-creator)" />
      </g>
    </svg>
  );
}

/** Three sliders, each set somewhere else: the mark on the button that opens the split presets. Drawn like the icons of components/ui/icons. */
export function PresetsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="17" r="2" />
    </svg>
  );
}
