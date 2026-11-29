import type { Metadata } from "next";
import { ViewTransition } from "react";
import { Poomp } from "@/components/Logo";
import { Button } from "@/components/ui/Button";
import { PresetSticker } from "@/components/decor/stickers";
import { ConfettiField } from "@/components/decor/ConfettiField";
import s from "./not-found.module.css";

export const metadata: Metadata = {
  title: "404, this brick fell off",
  description: "There is no page at this address on build on poomp.",
};

export default function NotFound() {
  return (
    <ViewTransition enter="page-in" exit="page-out" default="none">
    <main id="main" className={s.page} tabIndex={-1}>
      <section className={s.card} data-field="deep" aria-labelledby="lost-title">
        <ConfettiField density="mid" seed={4} tones={["green", "butter", "peach", "blush"]} edgesOnly />
        <div className={s.inner}>
          <div className={s.art} aria-hidden="true">
            <Poomp pose="oops" className={s.poomp} />
            <PresetSticker name="brick" className={s.sticker} />
          </div>
          <h1 id="lost-title" className="display">this brick fell off</h1>
          <p className="lead">404. there is no page at this address. we checked twice, because the first time we forgot what we were looking for.</p>
          <ul className={s.links}>
            <li><Button href="/">Back to the start</Button></li>
            <li><Button tone="soft" href="/#launch">launch a coin</Button></li>
          </ul>
          <p className={`small ${s.status}`}>devnet preview. not affiliated with pump.fun.</p>
        </div>
      </section>
    </main>
    </ViewTransition>
  );
}
