import Image from "next/image";
import { BrickGuy, GooglyEyes } from "@/components/Logo";
import { Scribble } from "./Scribble";
import { stagger } from "./reveal";
import s from "./Pump.module.css";

/** The idea, as a dumb collage: a real pump (an 1831 patent drawing), and our brick on top of it. */
export function Pump() {
  return (
    <section id="idea" className={`wrap ${s.idea}`} aria-labelledby="idea-title">
      <div className={s.words}>
        <h2 id="idea-title" className="head" data-reveal>pump. then brick.</h2>
        <p data-reveal style={stagger(1)}>pump.fun is the pump. it makes the coin, lists it and trades it. we are the brick on top: a vault that takes the coin’s creator fees and does what the rules say. buy back and burn. pay holders pro rata. pay you.</p>
        <p data-reveal style={stagger(2)}>that is the whole business plan. it fit on a brick, with room left over.</p>
      </div>

      <figure className={s.pump} data-reveal="side">
        <div className={s.frame}>
          <Image className={s.picture} src="/pictures/pump-reed-1831.jpg" width={1920} height={1523} sizes="(min-width: 60em) 56vw, 100vw" alt="A patent drawing from 1831 of Jesse Reed's hand pump: a cross-section on the left and the whole pump with its curved handle on the right." />
          <GooglyEyes className={s.eyes} />
          <BrickGuy pose="yay" className={s.rider} />
        </div>
        <Scribble point="down-right" className={s.us}>us (the brick)</Scribble>
        <figcaption className="small">jesse reed’s pump, patented in 1831. not ours, not a coin. we added the eyes and sat a brick on it.</figcaption>
      </figure>

      <figure className={s.wall} data-reveal="settle" style={stagger(3)}>
        <Image className={s.picture} src="/pictures/brick-wall.jpg" width={960} height={641} sizes="(min-width: 60em) 38vw, 100vw" alt="An old wall of red and dark bricks in uneven rows." />
        <figcaption className="small">a wall. somebody competent built it. included for morale.</figcaption>
      </figure>
    </section>
  );
}
