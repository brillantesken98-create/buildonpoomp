import Link from "next/link";
import { BrickGuy } from "@/components/Logo";
import { BrickCourse } from "./BrickCourse";
import { Board, BurnReceipt, VaultBuckets } from "./CoinUi";
import { HeroStates } from "./HeroStates";
import { Scribble } from "./Scribble";
import s from "./Hero.module.css";

export function Hero() {
  return (
    <section id="top" className={s.hero} aria-labelledby="hero-title">
      <div className={s.card}>
        <BrickCourse count={28} crooked />
        <div className={s.body}>
          <BrickGuy pose="derp" className={s.guy} />
          <h1 id="hero-title" className={s.title}>pump.fun, plus one<br />extra brain cell.</h1>
          <p className={s.sub}>an independent launcher for pump.fun coins. same coin, but its creator fees go to an on-chain vault that follows rules locked at launch.</p>
          <Link className="button" href="/launch">launch a coin</Link>
        </div>
        <ul className={s.links}>
          <li><a className="link-plain" href="#how">how it works</a></li>
          <li><Link className="link-plain" href="/coins">the coins</Link></li>
          <li><a className="link-plain" href="#faq">questions</a></li>
        </ul>
      </div>
      <div className={s.stage}>
        <div className={s.big} aria-hidden="true" />
        {/* Three states of one coin. The board shows first; HeroStates crossfades them. */}
        <HeroStates states={[
          { id: "board", label: "board", node: <Board /> },
          { id: "buckets", label: "vault", node: <VaultBuckets /> },
          { id: "receipt", label: "burn", node: <BurnReceipt /> },
        ]} />
        <Scribble point="up-left" tone="paper" className={s.you}>this is you</Scribble>
      </div>
    </section>
  );
}
