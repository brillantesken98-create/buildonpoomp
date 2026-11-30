"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import { Poomp } from "@/components/Logo";
import { Doodle } from "@/components/decor/Doodle";
import { Button, IconButton } from "@/components/ui/Button";
import { SplitBar } from "@/components/ui/SplitBar";
import { Sticker } from "@/components/ui/Tag";
import { rememberOrigin } from "@/components/ui/dialog-origin";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "@/components/ui/icons";
import type { CardCoin } from "./card";
import { CoinPicture } from "./CoinPicture";
import { useBoardPulse } from "./useBoardPulse";
import s from "./showcase.module.css";

type Sort = "newest" | "burned";
const SORTS: { id: Sort; label: string }[] = [
  { id: "newest", label: "newest" },
  { id: "burned", label: "most burned" },
];

/** How many cards across and down fit the space the grid was given. */
type Fit = { cols: number; rows: number; gap: number; width: number; /** Set when nothing sized the box: the height the grid then gives itself. */ minHeight?: number };
const NARROW = 480;      // below this the grid is a phone's: three or four across
const TARGET = 44;       // a finger's target, px
const SWIPE_MIN = 48;    // a sideways drag this long turns the page
const BIG_FROM = 28;     // a grid with this many places has room for one larger "fresh" card
const SERVER_CARDS = 24; // what the server sends before the browser has measured anything
// Which empty places are already painted. A fixed pattern, so the server and the browser draw the same wall.
const TINTS = ["light", undefined, undefined, "pale", undefined, undefined, undefined, "light", undefined, undefined, "pale", undefined, undefined, undefined, "light", undefined, undefined] as const;
const tint = (i: number) => TINTS[(i * 5 + 3) % TINTS.length];

/**
 * Columns first, from the narrowest card that still shows a picture and about 13 letters of name (96px on a phone,
 * 104px elsewhere), then as many rows as fit with the picture no flatter than about 4:3. The rows then share the
 * height exactly, so the grid fills its box and never scrolls. A box with no height of its own (scripts on, but
 * nothing sized it) gets 3 rows.
 */
function measure(width: number, height: number): Fit {
  const narrow = width < NARROW;
  const gap = narrow ? 8 : 10;
  const least = narrow ? 96 : 104;
  let cols = Math.floor((width + gap) / (least + gap));
  cols = Math.max(2, Math.min(cols, narrow ? 4 : 12));
  const card = (width - (cols - 1) * gap) / cols;
  const lowest = card * 0.74 + 50; // picture, then the name, the split bar and the padding
  if (height <= 0) return { cols, rows: 3, gap, width, minHeight: Math.round(3 * (card + 50) + 2 * gap) };
  const rows = Math.max(1, Math.min(8, Math.floor((height + gap) / (lowest + gap))));
  return { cols, rows, gap, width };
}

function Card({ coin, i, fresh, big, arrived, onArrived }: { coin: CardCoin; i: number; fresh: boolean; big: boolean; arrived: boolean; onArrived: (mint: string) => void }) {
  const router = useRouter();
  const href = `/coins/${coin.mint}`;
  const warmed = useRef(false);
  // The coin's dialog is fetched when the card is pointed at or focused, not for every card on the page.
  const warm = () => {
    if (warmed.current) return;
    warmed.current = true;
    router.prefetch(href);
  };
  return (
    <li className={s.cell} data-big={big ? "" : undefined} style={{ "--i": i } as CSSProperties}>
      <Link
        href={href}
        scroll={false}
        prefetch={false}
        draggable={false}
        className={s.card}
        data-new={arrived ? "" : undefined}
        onPointerEnter={warm}
        onFocus={warm}
        onClick={(event: MouseEvent<HTMLAnchorElement>) => rememberOrigin(event.currentTarget)}
        onAnimationEnd={arrived ? () => onArrived(coin.mint) : undefined}
      >
        <span className={s.name}>{coin.name}</span>
        <span className={s.ticker}>{coin.symbol}</span>
        {coin.isExample ? <span className={s.example}>example</span> : null}
        {coin.inForce ? null : <span className={s.example}>not bound</span>}
        {coin.detached ? <span className={s.example}>fees redirected</span> : null}
        {fresh ? <span className="sr-only">, the newest coin</span> : null}
        <CoinPicture src={big ? coin.picFull ?? coin.pic : coin.pic} symbol={coin.symbol} mint={coin.mint} example={coin.isExample} eager={i < 6} className={s.cardPic} />
        <SplitBar burnBps={coin.burnBps} holdersBps={coin.holdersBps} creatorBps={coin.creatorBps} reserveBps={coin.reserveBps} locked={coin.locked} inForce={coin.inForce} size="s" className={s.cardBar} />
      </Link>
      {fresh ? <Sticker tone="butter" size="s" tilt={9} className={s.fresh}>fresh</Sticker> : null}
    </li>
  );
}

export type CoinGridProps = {
  /** Newest first, as lib/platform.ts reads them. */
  coins: CardCoin[];
  /** The one labelled example card, shown only while there are no coins. */
  example: CardCoin;
  /** ok: read from the database. off: no database here. down: the database did not answer. */
  state: "ok" | "off" | "down";
  /** Ask the server for the board again while home is on screen. Off for a fixed list. */
  live?: boolean;
  className?: string;
};

/**
 * The coin grid: a screenful of compact cards that fills the box it is given and never scrolls. More coins than
 * fit are pages, turned with the buttons, the dots, the arrow keys or a swipe. Sort and search show only when
 * there is more than one page. With no coins it is a wall of empty places, poomp waiting among them, and one
 * labelled example card.
 */
export function CoinGrid({ coins, example, state, live = true, className }: CoinGridProps) {
  const uid = useId();
  const root = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [fit, setFit] = useState<Fit | null>(null);
  const [sort, setSort] = useState<Sort>("newest");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  // How the grid last changed: "first" (cards pop in), a page turned by pointer (the page slides in from that side),
  // or "quiet" (the keyboard, a search, a sort: no motion at all).
  const [dir, setDir] = useState(0);
  const [quiet, setQuiet] = useState(false);
  // Coins already seen on this screen. One that turns up later (the board refreshed) drops in from the top.
  const [known, setKnown] = useState(() => new Set(coins.map((c) => c.mint)));
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const swiped = useRef(false);
  const refocus = useRef(false);

  useBoardPulse(live, state !== "off");

  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || !("ResizeObserver" in window)) return;
    // The observer reports once as soon as it starts, before the first paint, and again whenever the box changes.
    // A box that nothing gave a height to stays "loose" for good: the grid then sets its own height (three rows).
    let loose = false;
    const ro = new ResizeObserver(() => {
      if (!box.clientWidth) return; // not on screen (another view or panel is showing): keep the last fit
      if (box.clientHeight < 120) loose = true;
      const next = measure(box.clientWidth, loose ? 0 : box.clientHeight);
      setFit((was) => (was && was.cols === next.cols && was.rows === next.rows && was.gap === next.gap && was.width === next.width && was.minHeight === next.minHeight ? was : next));
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  const empty = coins.length === 0;
  const per = fit ? fit.cols * fit.rows : SERVER_CARDS;
  const roomy = !!fit && per >= BIG_FROM;
  // Sort and search belong to a board with more than one page; they do not come and go as a search narrows it.
  const multi = !!fit && coins.length > per - (roomy ? 3 : 0);

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    const kept = q ? coins.filter((c) => c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q)) : coins;
    return sort === "burned" ? [...kept].sort((a, b) => b.burned - a.burned || b.at - a.at) : kept;
  }, [coins, query, sort]);

  // On the first page of the newest coins, the newest one is "fresh", and larger where the grid has room.
  const atNewest = sort === "newest" && !query.trim() && view.length > 1;
  const big = atNewest && roomy;
  const firstCap = per - (big ? 3 : 0);
  const pages = !fit || view.length <= firstCap ? 1 : 1 + Math.ceil((view.length - firstCap) / per);
  const at = Math.min(page, pages - 1);
  const start = at === 0 ? 0 : firstCap + (at - 1) * per;
  const shown = view.slice(start, start + (at === 0 ? firstCap : per));
  const places = fit ? per - (at === 0 && big ? 3 : 0) - shown.length : 0;

  const turn = (by: number) => {
    const to = Math.max(0, Math.min(pages - 1, at + by));
    if (to === at) return;
    setQuiet(false);
    setDir(by);
    setPage(to);
  };

  // Left and right turn the page from anywhere on the page, except while typing, inside the tab bar or a pop-up.
  useEffect(() => {
    if (pages < 2) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const by = event.key === "ArrowRight" || event.key === "PageDown" ? 1 : event.key === "ArrowLeft" || event.key === "PageUp" ? -1 : 0;
      if (!by) return;
      const here = root.current;
      if (!here || here.offsetParent === null) return; // home is not the panel on screen
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable], nav, dialog, [popover]") && !target.closest(`.${s.pager}`)) return;
      if (document.querySelector("dialog[open], :popover-open")) return;
      const to = Math.max(0, Math.min(pages - 1, at + by));
      if (to === at) return;
      event.preventDefault();
      // A card that had focus is about to leave: the first card of the new page takes it.
      refocus.current = !!target && !!viewport.current?.contains(target);
      // A page turned from the keyboard changes at once: no motion on a key press.
      setQuiet(true);
      setDir(by);
      setPage(to);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pages, at]);

  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    viewport.current?.querySelector<HTMLAnchorElement>("a")?.focus({ preventScroll: true });
  }, [at]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    swiped.current = false;
    drag.current = event.pointerType === "mouse" ? null : { x: event.clientX, y: event.clientY, id: event.pointerId };
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    drag.current = null;
    if (!from || from.id !== event.pointerId || pages < 2) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    swiped.current = true; // the click that follows a swipe must not open a coin
    turn(dx < 0 ? 1 : -1);
  };
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!swiped.current) return;
    swiped.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const settle = (mint: string) => setKnown((was) => (was.has(mint) ? was : new Set(was).add(mint)));
  const place = (i: number) => (fit ? (i % fit.cols) + Math.floor(i / fit.cols) : Math.min(i, 8));
  const gridStyle = fit ? ({ "--cols": fit.cols, "--rows": fit.rows, "--gap": `${fit.gap}px` } as CSSProperties) : undefined;
  const dotsFit = !!fit && pages <= Math.floor((fit.width - 2 * TARGET - 32) / TARGET);
  const headId = `${uid}-coins`;
  const count = `${coins.length.toLocaleString("en-US")} launched`;

  return (
    <section ref={root} className={className ? `${s.showcase} ${className}` : s.showcase} aria-labelledby={headId} data-multi={multi ? "" : undefined} data-state={state}>
      <header className={s.bar}>
        <div className={s.barText}>
          <h2 id={headId} className={`title ${s.heading}`}>the coins</h2>
          {state === "down" && empty ? (
            <p className={s.line} role="status">The board could not be read just now. The coins are fine: they live on the chain.</p>
          ) : empty ? (
            <p className={s.line}>No coins have launched here yet. <a className={s.lineLink} href="#launch">be the first brick</a></p>
          ) : (
            <p className={s.count}>{count}</p>
          )}
        </div>
        {multi ? (
          <div className={s.tools}>
            <label className={s.search}>
              <span className="sr-only">Search coins by name or ticker</span>
              <SearchIcon className={s.searchIcon} />
              <input ref={search} className={s.searchInput} type="search" value={query} placeholder="find a coin" autoComplete="off" spellCheck={false} enterKeyHint="search" onChange={(event) => { setQuery(event.target.value); setPage(0); setDir(0); setQuiet(true); }} />
            </label>
            <fieldset className={s.sort}>
              <legend className="sr-only">Sort the coins</legend>
              {SORTS.map((o) => (
                <label key={o.id} className={s.sortOpt}>
                  <input className={s.sortInput} type="radio" name={`${uid}-sort`} value={o.id} checked={sort === o.id} onChange={() => { setSort(o.id); setPage(0); setDir(0); setQuiet(true); }} />
                  <span>{o.label}</span>
                </label>
              ))}
            </fieldset>
          </div>
        ) : null}
      </header>

      <div ref={viewport} className={s.viewport} data-fit={fit ? "" : undefined} style={fit?.minHeight ? { minHeight: fit.minHeight } : undefined} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = null; }} onClickCapture={onClickCapture}>
        {!empty && view.length === 0 ? (
          <div className={s.none}>
            <Poomp pose="oops" className={s.nonePoomp} />
            <p className={s.noneLine} role="status">No coin matches &ldquo;{query.trim()}&rdquo;.</p>
            {/* The button goes with the empty result it sits in: focus goes back to the search field. */}
            <Button tone="soft" size="s" onClick={(e) => { if (document.activeElement === e.currentTarget) search.current?.focus(); setQuery(""); setPage(0); setQuiet(true); }}>clear the search</Button>
          </div>
        ) : (
          <ul key={`${at}:${fit?.cols ?? 0}x${fit?.rows ?? 0}`} className={s.grid} style={gridStyle} data-mode={quiet ? "quiet" : dir > 0 ? "next" : dir < 0 ? "prev" : "first"} data-wall={empty ? "" : undefined}>
            {empty ? (
              <>
                <Card coin={example} i={0} fresh={false} big={false} arrived={false} onArrived={settle} />
                {fit && fit.cols >= 3 && fit.rows >= 2 ? (
                  <li className={s.waiting} aria-hidden="true" style={{ gridColumn: `${fit.cols >= 5 ? 3 : 2} / span 2`, gridRow: 2, "--i": 3 } as CSSProperties}>
                    <Poomp pose={state === "down" ? "oops" : "sleepy"} className={s.waitingPoomp} />
                  </li>
                ) : null}
                {fit ? (
                  <li className={`${s.slot} ${s.note}`} aria-hidden="true" style={{ gridColumn: fit.cols >= 5 ? 3 : fit.cols, gridRow: 1, "--i": 2 } as CSSProperties}>
                    <span className={`hand ${s.noteText}`}>ur coin goes here</span>
                    <Doodle kind="arrow" i={3} className={s.noteArrow} />
                  </li>
                ) : null}
                {fit && fit.cols >= 6 && fit.rows >= 3 ? (
                  <li className={`${s.slot} ${s.note}`} aria-hidden="true" style={{ gridColumn: fit.cols - 1, gridRow: fit.rows, "--i": 8 } as CSSProperties}>
                    <span className={`hand ${s.noteText} ${s.noteTilt}`}>wen coin</span>
                    <Doodle kind="squiggle" i={5} className={s.noteSquiggle} />
                  </li>
                ) : null}
                {Array.from({ length: fit ? per - (fit.cols >= 3 && fit.rows >= 2 ? 4 : 2) - (fit.cols >= 6 && fit.rows >= 3 ? 1 : 0) : 5 }, (_, i) => (
                  <li key={i} className={s.slot} data-tint={tint(i)} aria-hidden="true" style={{ "--i": Math.min(place(i + 1), 9) } as CSSProperties} />
                ))}
              </>
            ) : (
              <>
                {shown.map((coin, i) => (
                  <Card key={coin.mint} coin={coin} i={Math.min(place(i + (at === 0 && big && i > 0 ? 1 : 0)), 9)} fresh={at === 0 && atNewest && i === 0} big={at === 0 && big && i === 0} arrived={!known.has(coin.mint)} onArrived={settle} />
                ))}
                {Array.from({ length: Math.max(0, places) }, (_, i) => (
                  <li key={`slot-${i}`} className={s.slot} data-tint={tint(i)} aria-hidden="true" style={{ "--i": Math.min(place(shown.length + i), 9) } as CSSProperties} />
                ))}
              </>
            )}
          </ul>
        )}
      </div>

      {pages > 1 ? (
        <nav className={s.pager} aria-label="Pages of coins">
          {/* aria-disabled, not disabled: a button that reaches the end keeps the focus it has. turn() stops at the ends. */}
          <IconButton label="Previous page of coins" aria-disabled={at === 0 || undefined} className={s.pagerButton} onClick={() => turn(-1)}><ChevronLeftIcon /></IconButton>
          {dotsFit ? (
            <ol className={s.dots}>
              {Array.from({ length: pages }, (_, i) => (
                <li key={i}>
                  <button type="button" className={s.dot} aria-label={`Page ${i + 1} of ${pages}`} aria-current={i === at ? "page" : undefined} onClick={() => { setQuiet(false); setDir(i > at ? 1 : -1); setPage(i); }} />
                </li>
              ))}
            </ol>
          ) : (
            <p className={`nums ${s.pageText}`}>{at + 1} of {pages}</p>
          )}
          <IconButton label="Next page of coins" aria-disabled={at === pages - 1 || undefined} className={s.pagerButton} onClick={() => turn(1)}><ChevronRightIcon /></IconButton>
        </nav>
      ) : null}
      <p className="sr-only" role="status">{pages > 1 ? `Page ${at + 1} of ${pages}, ${view.length.toLocaleString("en-US")} coins` : ""}</p>
    </section>
  );
}
