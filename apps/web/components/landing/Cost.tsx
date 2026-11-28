import Image from "next/image";
import Link from "next/link";
import { BrickGuy, GooglyEyes } from "@/components/Logo";
import { Scribble } from "./Scribble";
import { stagger } from "./reveal";
import s from "./Cost.module.css";

export function Cost() {
  return (
    <section id="cost" className={`wrap ${s.cost}`} aria-labelledby="cost-title">
      <div className={s.words}>
        <h2 id="cost-title" className="head" data-reveal>what it costs</h2>
        <p data-reveal style={stagger(1)}>we have not decided our own fee yet, so we are not going to make one up. making numbers up is the one thing we are trying not to do. pump.fun’s fees stay exactly what they are.</p>
        <figure className={s.pump} data-reveal="side" style={stagger(2)}>
          <div className={s.frame}>
            <Image className={s.picture} src="/pictures/pump-white-1836.jpg" width={1280} height={1879} sizes="(min-width: 60em) 30vw, 100vw" alt="A patent drawing from 1836 of John G. White's pump: a tall upright barrel on a block, with a coiled hose on one side and two spouts on the other." />
            <GooglyEyes className={s.eyes} />
          </div>
          <figcaption className="small">john g. white’s pump, patented in 1836. it has no fee either. the eyes are ours.</figcaption>
        </figure>
      </div>
      <div className={s.price}>
        <div className={s.figureWrap} data-reveal style={stagger(1)}>
          {/* The marked slot: no platform fee has been set. */}
          <p className={s.figure}>Fee to<br />confirm</p>
          <BrickGuy pose="shrug" className={s.mark} />
        </div>
        <Scribble point="up-left" className={s.blank}>blank on purpose</Scribble>
        <ul className={s.lines} data-reveal="fade" style={stagger(2)}>
          <li>pump.fun’s creator fee is 0.30% on the bonding curve.</li>
          <li>after graduation to PumpSwap it runs from 0.95% down to 0.05% as market cap grows.</li>
          <li>fees are paid in SOL. pump.fun sets them, not us.</li>
          <li>our platform fee: Fee to confirm.</li>
        </ul>
        {/* The reveal sits on a wrapper so the button keeps its own press and hover timing. */}
        <div className={s.goWrap} data-reveal style={stagger(3)}><Link className={`button ${s.go}`} href="/launch">launch a coin</Link></div>
      </div>
    </section>
  );
}
