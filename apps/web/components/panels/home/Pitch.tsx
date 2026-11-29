"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog, type DialogHandle } from "@/components/ui/Dialog";
import { ArrowRightIcon } from "@/components/ui/icons";
import { Doodle, Doodled } from "@/components/decor/Doodle";
import { PresetSticker } from "@/components/decor/stickers";
import { Poomp } from "@/components/Logo";
import { usePoompFollow } from "@/components/poomp-look";
import { BadgeArt } from "./BadgeArt";
import { FeatureDemo } from "./FeatureDemo";
import { ACTION, FEATURES, OUCH, POKE, type FeatureId } from "./copy";
import s from "./home.module.css";

// Each badge is stuck on a little crooked, and not by the same amount.
const TILTS = [-5, 4, -3, 6, -4];
/** How long one of poomp's lines stays up after a poke. */
const SAID_MS = 2200;

/**
 * Poomp's pitch: the note he taped up (what the platform is and what it offers, in his own handwriting), the one
 * action, and five hand-drawn badges, one per feature. A badge opens a pop-up with one plain sentence, one line from
 * poomp and a small demo that plays while it is open. Poomp's eyes follow the pointer (fine pointers only).
 */
export function Pitch() {
  const poomp = useRef<SVGSVGElement>(null);
  const dialogs = useRef<Partial<Record<FeatureId, DialogHandle | null>>>({});
  const [open, setOpen] = useState<FeatureId | null>(null);
  usePoompFollow(poomp, open === null);

  // Poke poomp: he squishes, cheers and says one line. Then he goes back to watching the pointer.
  const [poked, setPoked] = useState<{ n: number; on: boolean }>({ n: 0, on: false });
  const calm = useRef(0);
  useEffect(() => () => window.clearTimeout(calm.current), []);
  const pokeHim = () => {
    window.clearTimeout(calm.current);
    setPoked((was) => ({ n: was.n + 1, on: true }));
    calm.current = window.setTimeout(() => setPoked((was) => ({ ...was, on: false })), SAID_MS);
  };

  return (
    <div className={s.pitch}>
      {/* No reveal on the note: it is the largest thing painted on home, so it is whole on the first frame. */}
      <div className={s.noteWrap}>
        {/* He coloured outside the lines. */}
        <svg className={s.crayon} viewBox="0 0 120 60" aria-hidden="true" focusable="false">
          <path d="M6 44 20 12 30 48 44 10 54 50 68 12 78 48 92 14 102 46 114 20" />
        </svg>
        <div className={s.note} data-field="paper">
          <span className={s.tape} data-at="left" aria-hidden="true" />
          <span className={s.tape} data-at="right" aria-hidden="true" />
          <p className={`hand ${s.words}`}>
            hi. am poomp. i red pump.fun&apos;s manual and bilt this on top. u launch a normal pump.fun coin. its creator fees go in a{" "}
            <Doodled kind="circle" i={2}>vault</Doodled> with rules u pick: buyback and burn, pay holders, pay u. then{" "}
            <Doodled kind="underline" i={4}>lock the rules forever</Doodled>. even i cant change them. am{" "}
            <Doodled kind="strike" i={6}><s className={s.struck}>smart</s></Doodled> brick.
          </p>
        </div>
        <PresetSticker name="brain" size="s" className={s.noteSticker} />
      </div>

      <div className={s.act}>
        <Button href="#launch" size="l" iconEnd={<ArrowRightIcon />} className={s.go}>{ACTION}</Button>
        <div className={s.me}>
          {/* An arrow from the note to its author. It misses a little. */}
          <span aria-hidden="true">
            <Doodle kind="arrow" i={7} className={s.meArrow} />
            <Doodle kind="spark" i={9} className={s.meSpark} />
          </span>
          <button type="button" className={s.pokeMe} aria-label="poke poomp" data-squish={poked.n ? (poked.n % 2 ? "a" : "b") : undefined} onClick={pokeHim}>
            <Poomp ref={poomp} pose={poked.on ? "happy" : "looking"} className={s.poomp} />
          </button>
          <p className={`hand ${s.said}`} role="status">{poked.on ? <span key={poked.n}>{OUCH[(poked.n - 1) % OUCH.length]}</span> : null}</p>
        </div>
      </div>

      <div className={s.features}>
        <div className={s.pokeRow} aria-hidden="true">
          <p className={`hand ${s.poke}`}>
            {POKE}
            <Doodle kind="arrow" i={8} className={s.pokeArrow} />
          </p>
          <PresetSticker name="norug" size="s" tilt={5} className={s.pokeSticker} />
        </div>
        <ul className={s.badges} aria-label="What it does">
          {FEATURES.map((f, i) => (
            <li key={f.id} className={s.badgeItem}>
              <button
                type="button"
                className={s.badge}
                aria-haspopup="dialog"
                data-reveal="pop"
                style={{ "--i": i, "--tilt": `${TILTS[i % TILTS.length]}deg` } as CSSProperties}
                onClick={(event) => {
                  dialogs.current[f.id]?.open(event);
                  setOpen(f.id);
                }}
              >
                <BadgeArt id={f.id} />
                <span className={s.badgeName}>{f.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* The pop-ups. Their words are in the page for search engines and for visitors without scripts. */}
      <div className={s.popups}>
        {FEATURES.map((f) => (
          <Dialog
            key={f.id}
            ref={(handle) => { dialogs.current[f.id] = handle; }}
            title={f.name}
            size="s"
            onClose={() => setOpen((now) => (now === f.id ? null : now))}
          >
            <FeatureDemo id={f.id} active={open === f.id} note={f.demoNote} />
            <p className={s.plain}>{f.plain}</p>
            <p className={`hand ${s.goofy}`}>{f.goofy}</p>
          </Dialog>
        ))}
      </div>
    </div>
  );
}
