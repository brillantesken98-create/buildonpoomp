"use client";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { usePanel } from "@/components/shell/PanelSwitcher";
import { IconButton } from "@/components/ui/Button";
import { Sticker } from "@/components/ui/Tag";
import { ArrowLeftIcon, ArrowRightIcon } from "@/components/ui/icons";
import { Poomp } from "@/components/Logo";
import { BananaPeel, Ground, LonelyDoor, Place, Scene, ScenePoomp } from "@/components/decor/Scene";
import { PresetSticker } from "@/components/decor/stickers";
import { Doodle } from "@/components/decor/Doodle";
import { QUESTIONS } from "./questions";
import s from "./questions.module.css";

const LAST = QUESTIONS.length - 1;
const TILTS = [-5, 4, -3, 6, -6, 3, -4, 5, -3, 4, -5, 3];

/**
 * One question at a time on a big soft card, with previous and next, a row of dots, the arrow keys and a swipe.
 * Without scripts every question is listed with its answer. Poomp changes his face with the answer.
 */
export function QuestionDeck() {
  const { current } = usePanel();
  const shown = current === "questions";
  const [at, setAt] = useState(0);
  const [dir, setDir] = useState<"next" | "prev" | undefined>(undefined);
  const [said, setSaid] = useState("");
  const atNow = useRef(0);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const cards = useRef<HTMLOListElement>(null);
  const dots = useRef<HTMLOListElement>(null);

  const go = useCallback((to: number) => {
    const next = Math.min(LAST, Math.max(0, to));
    if (next === atNow.current) return;
    setDir(next > atNow.current ? "next" : "prev");
    atNow.current = next;
    setAt(next);
    setSaid(`Question ${next + 1} of ${QUESTIONS.length}: ${QUESTIONS[next].q} ${QUESTIONS[next].verdict}`);
  }, []);

  // Arrow keys turn the cards while this panel is open and focus is in it (or nowhere). The rail keeps its own arrows.
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target as Element | null;
      if (target && target !== document.body && !target.closest?.("#questions")) return;
      if (document.querySelector("dialog[open]")) return;
      let to = -1;
      if (event.key === "ArrowRight") to = atNow.current + 1;
      else if (event.key === "ArrowLeft") to = atNow.current - 1;
      else if (event.key === "Home") to = 0;
      else if (event.key === "End") to = LAST;
      if (to < 0 || to > LAST) return;
      event.preventDefault();
      const from = atNow.current;
      go(to);
      // A "?" in the card on screen hides with its card: focus goes to the dot of the card that shows now.
      if (atNow.current !== from && target instanceof Node && cards.current?.contains(target)) dots.current?.querySelectorAll("button")[atNow.current]?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, go]);

  // A sideways swipe on the card turns it (touch only; buttons and keys do the same).
  const onPointerDown = (event: PointerEvent) => { swipe.current = event.pointerType === "touch" ? { x: event.clientX, y: event.clientY } : null; };
  const onPointerUp = (event: PointerEvent) => {
    const from = swipe.current;
    swipe.current = null;
    if (!from) return;
    const dx = event.clientX - from.x;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(event.clientY - from.y) * 1.5) return;
    go(atNow.current + (dx < 0 ? 1 : -1));
  };

  const pose = QUESTIONS[at].pose;
  return (
    <div className={s.deck}>
      <div className={s.scene} aria-hidden="true">
        <Scene viewBox="0 0 380 250" className={s.sceneArt}>
          <Place x={190} y={236}><Ground width={360} /></Place>
          <Place x={296} y={236}><LonelyDoor /></Place>
          <Place x={212} y={240} scale={0.5}><BananaPeel /></Place>
          <Place x={112} y={176} scale={0.62} rotate={-4}><ScenePoomp pose={pose} /></Place>
        </Scene>
        <PresetSticker name="door" size="s" className={s.sceneSticker} />
      </div>

      <div className={s.cardWrap}>
      <Poomp pose={pose} className={s.peek} />
      <ol ref={cards} className={s.cards} data-dir={dir} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => { swipe.current = null; }}>
        {QUESTIONS.map((item, n) => (
          <li key={item.id} className={s.card} data-on={n === at ? "" : undefined}>
            <h3 className={s.q}>{item.q}</h3>
            <p className={s.verdictRow}><Sticker tone={item.tone} tilt={TILTS[n]} decorative={false} className={s.verdict}>{item.verdict}</Sticker></p>
            <p className={s.a}>{item.a}</p>
          </li>
        ))}
      </ol>
      <Sticker tone="butter" size="s" tilt={6} className={s.cardSticker}>owners ask</Sticker>
      <Doodle kind="spark" className={s.cardSpark} />
      </div>

      <div className={s.controls}>
        {/* aria-disabled, not disabled: an arrow that reaches either end keeps the focus it has. go() stops at the ends. */}
        <IconButton label="Previous question" tone="soft" aria-disabled={at === 0 || undefined} onClick={() => go(at - 1)}><ArrowLeftIcon /></IconButton>
        <ol ref={dots} className={s.dots}>
          {QUESTIONS.map((item, n) => (
            <li key={item.id}>
              <button type="button" className={s.dot} aria-label={`Question ${n + 1}: ${item.q}`} aria-current={n === at ? "step" : undefined} onClick={() => go(n)} />
            </li>
          ))}
        </ol>
        <IconButton label="Next question" tone="primary" aria-disabled={at === LAST || undefined} onClick={() => go(at + 1)}><ArrowRightIcon /></IconButton>
      </div>
      <p className="sr-only" role="status">{said}</p>
    </div>
  );
}
