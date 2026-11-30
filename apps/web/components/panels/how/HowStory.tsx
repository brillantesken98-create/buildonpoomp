"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePanel } from "@/components/shell/PanelSwitcher";
import { Button, IconButton } from "@/components/ui/Button";
import { HelpDot } from "@/components/ui/HelpDot";
import { HOW } from "@/lib/copy/dialog";
import { Tag } from "@/components/ui/Tag";
import { ArrowLeftIcon, ArrowRightIcon, ReplayIcon } from "@/components/ui/icons";
import { PresetSticker } from "@/components/decor/stickers";
import { StoryArt, type ArtState } from "./StoryArt";
import { buildStory, EXAMPLE_BURN, formatSupply, SUPPLY, type Gsap, type Story } from "./story-timeline";
import s from "./how.module.css";

type Beat = { id: string; name: string; title: string; body: ReactNode; say: string };

// The four captions. Facts are exact and spelled right; only the jokes wobble.
const BEATS: Beat[] = [
  {
    id: "pump", name: "The fee drips out", title: "a trade pays a fee",
    body: <>every trade of the coin pays pump.fun&rsquo;s creator fee{"\u00a0"}<HelpDot label="the creator fee">pump.fun sets it: 0.30% on the bonding curve, then 0.95% down to 0.05% on PumpSwap as market cap grows. It is paid in SOL.</HelpDot>. out it drips. they made that. i pump.</>,
    say: "A trade pays a fee. Every trade of the coin pays pump.fun's creator fee. Out it drips.",
  },
  {
    id: "vault", name: "Into the vault", title: "it runs into the vault",
    body: <>the fee lands in the coin&rsquo;s vault{"\u00a0"}<HelpDot label="the vault">A program. It only moves money by the rules set at launch.</HelpDot>, not in our pocket. the coin is still a normal pump.fun coin, listed and traded there like any other.</>,
    say: "It runs into the vault. The fee lands in the coin's vault, not in our pocket. The coin is still a normal pump.fun coin, listed and traded there like any other.",
  },
  {
    id: "split", name: "Split three ways", title: "the vault splits it",
    body: <>three ways, by the rules picked at launch: <Tag tone="green">buyback and burn</Tag> <Tag tone="peach">holders</Tag> <Tag tone="butter">creator</Tag></>,
    say: "The vault splits it three ways, by the rules picked at launch: buyback and burn, holders, creator.",
  },
  {
    id: "pay", name: "Burn and pay out", title: "it burns and pays",
    body: <>a keeper{"\u00a0"}<HelpDot label="the keeper">{HOW.keeper}</HelpDot> pokes the vault. it buys the coin back and burns it, pays eligible holders{"\u00a0"}<HelpDot label="eligible holders">Pro rata to the coins held, or weighted by time held if the creator chose that. Wallets owned by programs, and wallets under a minimum balance if the coin sets one, receive nothing.</HelpDot> and pays the creator. every step leaves a receipt on chain.</>,
    say: "It burns and pays. A keeper pokes the vault. It buys the coin back and burns it, pays eligible holders and pays the creator. Every step leaves a receipt on chain.",
  },
];
const LAST = BEATS.length - 1;

/** The example supply figure that sits on the picture. The word "example" is always beside it. */
function SupplyChip({ burned, numberRef }: { burned: boolean; numberRef?: React.Ref<HTMLSpanElement> }) {
  return (
    <p className={s.supply}>
      <span className={s.supplyTag}>example</span>
      <span>supply left</span>
      <span ref={numberRef} className={`nums ${s.supplyNumber}`}>{formatSupply(burned ? SUPPLY - EXAMPLE_BURN : SUPPLY)}</span>
    </p>
  );
}

/**
 * The story of where a coin's creator fees go, in four beats. Without scripts, and under reduced motion, it is four
 * still pictures with their captions (all listed without scripts; stepped one at a time with them). With motion
 * allowed, GSAP is fetched the first time this panel opens and one timeline plays the story once, then the visitor
 * steps through it. It pauses whenever the panel or the tab is hidden.
 */
export function HowStory() {
  const { current } = usePanel();
  const shown = current === "how";
  const [at, setAt] = useState(0);
  const [gsap, setGsap] = useState<Gsap | null>(null);
  const [live, setLive] = useState(false);
  const [said, setSaid] = useState("");
  const stage = useRef<SVGSVGElement>(null);
  const number = useRef<HTMLSpanElement>(null);
  const story = useRef<Story | null>(null);
  const atNow = useRef(0);
  const beats = useRef<HTMLOListElement>(null);
  const dots = useRef<HTMLOListElement>(null);

  // GSAP is fetched only when this panel is first opened.
  useEffect(() => {
    if (!shown || gsap) return;
    let off = false;
    import("gsap").then((m) => { if (!off) setGsap(() => m.gsap); }).catch(() => {});
    return () => { off = true; };
  }, [shown, gsap]);

  // Everything GSAP does lives inside matchMedia: with reduced motion nothing is built and the still pictures stay.
  useEffect(() => {
    if (!gsap || !stage.current) return;
    const root = stage.current;
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      const built = buildStory(gsap, root, number.current, (beat) => { atNow.current = beat; setAt(beat); });
      story.current = built;
      setLive(true);
      return () => { built.kill(); story.current = null; setLive(false); };
    });
    return () => mm.revert();
  }, [gsap]);

  // Play once when the panel opens; pause while the panel or the browser tab is hidden.
  useEffect(() => {
    const run = story.current;
    if (!live || !run) return;
    const sync = () => {
      if (!shown || document.hidden) { run.pause(); return; }
      if (run.started()) run.resume(); else run.auto();
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => { document.removeEventListener("visibilitychange", sync); run.pause(); };
  }, [live, shown]);

  const go = useCallback((to: number) => {
    const beat = Math.min(LAST, Math.max(0, to));
    atNow.current = beat;
    setAt(beat);
    setSaid(`Step ${beat + 1} of ${BEATS.length}. ${BEATS[beat].say}`);
    story.current?.go(beat);
  }, []);
  const again = useCallback(() => {
    if (story.current) { setSaid("Playing again from the start."); story.current.auto(); }
    else go(0);
  }, [go]);

  // Arrow keys step the story while this panel is open and focus is in it (or nowhere). The rail keeps its own arrows.
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target as Element | null;
      if (target && target !== document.body && !target.closest?.("#how")) return;
      if (target?.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
      let to = -1;
      if (event.key === "ArrowRight") to = atNow.current + 1;
      else if (event.key === "ArrowLeft") to = atNow.current - 1;
      else if (event.key === "Home") to = 0;
      else if (event.key === "End") to = LAST;
      if (to < 0 || to > LAST) return;
      event.preventDefault();
      const from = atNow.current;
      go(to);
      // A "?" in the beat on screen hides with its beat: focus goes to the dot of the beat that shows now.
      if (to !== from && target instanceof Node && beats.current?.contains(target)) dots.current?.querySelectorAll("button")[to]?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, go]);

  const atEnd = at === LAST;
  return (
    <div className={s.story} data-live={live ? "" : undefined} role="group" aria-roledescription="story" aria-label="Where the creator fees go, in four steps">
      <ol ref={beats} className={s.beats}>
        {BEATS.map((beat, n) => (
          <li key={beat.id} className={s.beat} data-on={n === at ? "" : undefined}>
            <div className={`${s.frame} ${s.pic}`}>
              <StoryArt state={n as ArtState} className={s.art} />
              <SupplyChip burned={n === LAST} />
            </div>
            <div className={s.caption}>
              <h3 className={`title ${s.captionTitle}`}>{beat.title}</h3>
              <p className={s.captionBody}>{beat.body}</p>
            </div>
          </li>
        ))}
      </ol>

      {/* The live picture: only when GSAP has arrived. It lies exactly over the still ones, which it replaces. */}
      {gsap ? (
        <div className={`${s.frame} ${s.live}`} aria-hidden="true">
          <StoryArt ref={stage} state={-1} className={s.art} />
          <SupplyChip burned={false} numberRef={number} />
        </div>
      ) : null}
      <div className={s.stickers} aria-hidden="true">
        <PresetSticker name="wip" size="s" className={s.stickerA} />
        <PresetSticker name="moon" size="s" className={s.stickerB} />
      </div>

      <div className={s.controls}>
        {/* aria-disabled, not disabled: at the first beat the button keeps the focus it has. A press there does nothing
            (go() would say step 1 again and stop the opening play). */}
        <IconButton label="Previous step" tone="soft" aria-disabled={at === 0 || undefined} onClick={() => { if (at > 0) go(at - 1); }}><ArrowLeftIcon /></IconButton>
        <ol ref={dots} className={s.dots}>
          {BEATS.map((beat, n) => (
            <li key={beat.id}>
              <button type="button" className={s.dot} aria-label={`Step ${n + 1}: ${beat.name}`} aria-current={n === at ? "step" : undefined} onClick={() => go(n)} />
            </li>
          ))}
        </ol>
        <IconButton label={atEnd ? "Play again from the start" : "Next step"} tone="primary" onClick={atEnd ? again : () => go(at + 1)}>{atEnd ? <ReplayIcon /> : <ArrowRightIcon />}</IconButton>
        <Button href="#launch" tone="soft" size="s" className={s.cta}>launch a coin</Button>
      </div>
      <p className="sr-only" role="status">{said}</p>
    </div>
  );
}
