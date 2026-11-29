import { BrickMark } from "@/components/Logo";
import s from "./showcase.module.css";

const TONES = ["green", "butter", "peach", "blush", "mint"] as const;
/** The same coin always gets the same colour. */
function toneOf(mint: string) {
  let sum = 0;
  for (let i = 0; i < mint.length; i++) sum = (sum + mint.charCodeAt(i) * (i + 1)) % 9973;
  return TONES[sum % TONES.length];
}

/**
 * A coin's picture, filling its rounded frame. The source is only ever a path on this site's own metadata host
 * (lib/platform.ts makes it), so a plain <img> is right: nothing a stranger chose is loaded.
 * A coin with no picture gets its ticker's first letters on its own flat colour; the example coin gets the brick.
 */
export function CoinPicture({ src, symbol, mint, example = false, eager = false, className }: { src: string | null; symbol: string; mint: string; example?: boolean; eager?: boolean; className?: string }) {
  const cls = className ? `${s.pic} ${className}` : s.pic;
  if (src) {
    return (
      <span className={cls} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={s.picImg} src={src} alt="" loading={eager ? "eager" : "lazy"} decoding="async" draggable={false} />
      </span>
    );
  }
  if (example) return <span className={cls} data-tone="butter" aria-hidden="true"><BrickMark size={96} className={s.picMark} /></span>;
  return <span className={cls} data-tone={toneOf(mint)} aria-hidden="true"><span className={s.picLetters}>{Array.from(symbol).slice(0, 2).join("")}</span></span>;
}
