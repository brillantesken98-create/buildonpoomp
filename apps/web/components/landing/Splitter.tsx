import Image from "next/image";
import { FeeSplitter } from "@/components/FeeSplitter";
import { Scribble } from "./Scribble";
import { stagger } from "./reveal";
import s from "./Splitter.module.css";

/** The live thing: the fee splitter, placed straight after the features it proves. */
export function Splitter() {
  return (
    <section id="splitter" className={`wrap ${s.block}`} aria-labelledby="splitter-title">
      <div className={s.words}>
        <h2 id="splitter-title" className="head" data-reveal>split 1 SOL of fees</h2>
        <p data-reveal style={stagger(1)}>drag a brick. the other two shuffle over so the three always make 100%. we did not trust ourselves with free-form maths, so you don’t get any either.</p>
        <figure className={s.layer} data-reveal="side" style={stagger(2)}>
          <Image className={s.picture} src="/pictures/bricklayer-munch-1929.jpg" width={1280} height={1399} sizes="(min-width: 60em) 36vw, 100vw" alt="A crayon drawing by Edvard Munch from 1929: a bricklayer bends over a low wall of red bricks, with buckets beside him." />
          <figcaption className="small">a bricklayer, drawn by edvard munch in 1929. he does not work here. he lays them straighter than we do.</figcaption>
        </figure>
      </div>
      <div className={s.tool} data-reveal="settle" style={stagger(2)}>
        <Scribble point="down-left" className={s.drag}>drag these. they are bricks</Scribble>
        <FeeSplitter showOutcome continueHref="/launch" />
      </div>
    </section>
  );
}
