"use client";
import { useState, type CSSProperties, type ReactNode } from "react";
import { BrickGuy, type Pose } from "@/components/Logo";
import { stagger } from "./reveal";
import s from "./How.module.css";

export type Stage = { id: string; pose: Pose; name: string; clause: string; body: string };

/** Four stages driven by one range input. Without script every stage is listed in order. */
export function HowStages({ stages, fragments }: { stages: Stage[]; fragments: ReactNode[] }) {
  const [at, setAt] = useState(0);
  const last = stages.length - 1;
  return (
    <section id="how" className={s.how} aria-labelledby="how-title">
      <h2 id="how-title" className="sr-only">How it works</h2>
      <ol className={s.stages}>
        {stages.map((stage, n) => (
          <li key={stage.id} className={s.stage} data-active={n === at ? "" : undefined}>
            <div className={s.words}>
              <h3 className="head" data-reveal>{stage.clause}</h3>
              <p data-reveal style={stagger(1)}>{stage.body}</p>
              <BrickGuy pose={stage.pose} className={s.guy} />
            </div>
            <div className={s.shot} data-reveal="fade" style={stagger(2)}>
              <div className={s.frame}>{fragments[n]}</div>
            </div>
          </li>
        ))}
      </ol>
      <div className={s.slider}>
        <div className={s.track} style={{ "--p": at / last } as CSSProperties}>
          <span className={s.rail} aria-hidden="true"><span className={s.fill} /></span>
          <input
            className={s.range}
            type="range"
            min={0}
            max={last}
            step={1}
            value={at}
            onChange={(e) => setAt(Number(e.target.value))}
            aria-label="Stage of a launch"
            aria-valuetext={`${stages[at].name}: ${stages[at].clause}`}
          />
        </div>
        <ul className={s.names}>
          {stages.map((stage, n) => (
            <li key={stage.id}>
              <button type="button" className={s.name} aria-current={n === at ? "step" : undefined} onClick={() => setAt(n)}>{stage.name}</button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
