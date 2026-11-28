import Image from "next/image";
import { GooglyEyes } from "@/components/Logo";
import { stagger } from "./reveal";
import s from "./Faq.module.css";

const QUESTIONS: { q: string; a: string }[] = [
  { q: "do you hold my keys or my fees?", a: "no. you launch from your own wallet and we never see a key. creator fees go to the coin's vault, which is a program. it only moves money by the rules set at launch. this is a devnet preview, so right now it is all test money. we are very good with test money." },
  { q: "will my coin still show up on pump.fun?", a: "yes. it is a pump.fun coin, created by pump.fun's own program, listed and traded there like every other one. the only difference is where its creator fees go. that is our one idea. we are proud of it." },
  { q: "what does it cost?", a: "pump.fun's fees stay what they are. the creator fee is 0.30% on the bonding curve, then 0.95% down to 0.05% on PumpSwap as market cap grows. our own platform fee is not decided. Fee to confirm. we are thinking as fast as we can." },
  { q: "is this pump.fun?", a: "no. this is an independent project and it is not affiliated with pump.fun. the logo is a brick with googly eyes. that was meant to be a clue. also we cannot draw pills." },
  { q: "can pump.fun switch this off?", a: "yes. pump.fun sets the creator fee and can change it or send it somewhere else. this whole site depends on that not happening. if it does happen, your coin carries on as a normal pump.fun coin and the vault stops getting fed." },
  { q: "what if the keeper stops?", a: "the money stays in the vault under the same rules. nothing gets redirected. what stops is the doing: collecting, buying back, burning and paying out each need the keeper to trigger them. the rules are automatic. the button pressing is not." },
  { q: "is there a lottery?", a: "no. no draw, no wheel, no lucky wallet. no pooled presale either. holder rewards are paid pro rata, so your share of the holder bucket matches your share of the coins held. it is boring. boring is the feature." },
  { q: "is it audited?", a: "no. not yet. it is a devnet preview and nothing is live on mainnet. treat it like something a brick wrote, because one did." },
  { q: "what can't i change?", a: "the supply (1,000,000,000, with 6 decimals), the bonding curve, and transfer taxes: there are none and you can't add any. those are pump.fun's rules and we can't change them either. names stop at 32 characters and tickers at 13." },
];

export function Faq() {
  return (
    <section id="faq" className={`wrap ${s.faq}`} aria-labelledby="faq-title">
      <div className={s.side}>
        <h2 id="faq-title" className="head" data-reveal>questions we deserve</h2>
        <figure className={s.pump} data-reveal="side" style={stagger(1)}>
          <div className={s.frame}>
            <Image className={s.picture} src="/pictures/pump-upham-1809.jpg" width={1280} height={1871} sizes="(min-width: 60em) 30vw, 100vw" alt="A patent drawing from 1809 of Pliny Upham's pneumatic forcing pump: a pipe sunk into a brick-lined well, with a bellows at ground level." />
            <GooglyEyes className={s.eyes} />
          </div>
          <figcaption className="small">pliny upham’s forcing pump, patented in 1809. note the bricks. he had the idea first.</figcaption>
        </figure>
      </div>
      <div className={s.list} data-reveal="fade" style={stagger(1)}>
        {QUESTIONS.map((item) => (
          <details key={item.q} className={s.tile} name="faq">
            <summary className={s.q}><span>{item.q}</span><span className={s.plus} aria-hidden="true" /></summary>
            <p className={s.a}>{item.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
