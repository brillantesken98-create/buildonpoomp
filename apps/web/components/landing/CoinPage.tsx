import type { ReactNode } from "react";
import Link from "next/link";
import { BurnReceipt, DevLockPanel, RulesPanel, VaultBuckets } from "./CoinUi";
import { EXAMPLE_COIN } from "@/lib/platform-shared";
import { stagger } from "./reveal";
import s from "./CoinPage.module.css";

const PARTS: { id: string; name: string; fact: string; ui: ReactNode }[] = [
  { id: "rules", name: "rules", fact: "set at launch. once locked, nobody can edit them. that includes us. mostly us.", ui: <RulesPanel /> },
  { id: "buckets", name: "buckets", fact: "the fees sit in a vault program, split by the rules. not in a wallet we hold. we lose wallets.", ui: <VaultBuckets /> },
  { id: "burns", name: "burns", fact: "every buyback and every burn is a transaction you can look up yourself. please do.", ui: <BurnReceipt /> },
  { id: "devlock", name: "dev lock", fact: "the dev buy stays in the vault until the cliff, then vests. everyone can watch it. it is not exciting.", ui: <DevLockPanel /> },
];

/** Showcase: one coin page, one part at a time. Native radios pick the part, so it works without script. */
export function CoinPage() {
  return (
    <section id="coin-page" className={`wrap ${s.show}`} aria-labelledby="coin-page-title">
      <div className={s.intro} data-reveal="fade" style={stagger(1)}>
        <p>do we hold your keys or your fees? no. you sign with your own wallet. the fees sit in the coin’s vault, a program that only moves them by the coin’s rules.</p>
        <p>a keeper triggers each step. it can press the button. it cannot choose where the money goes. this is a devnet preview, so today it is all test money. pretend money. our favourite kind.</p>
        <p><Link className="link-plain" href={`/coins/${EXAMPLE_COIN.mint}`}>see the example coin’s page</Link></p>
      </div>

      <div className={s.list}>
        <h2 id="coin-page-title" className={`head ${s.heading}`} data-reveal>a page<br />per coin</h2>
        <div className={s.names} role="radiogroup" aria-labelledby="coin-page-title">
          {PARTS.map((p, n) => (
            <label key={p.id} className={s.pick}>
              <input className="sr-only" type="radio" name="coin-part" value={p.id} defaultChecked={n === 0} />
              <span>{p.name}</span>
            </label>
          ))}
        </div>
      </div>

      <div className={s.stage} data-reveal="settle" style={stagger(2)}>
        <div className={s.brick} aria-hidden="true" />
        {PARTS.map((p) => <div key={p.id} className={s.part} data-part={p.id}>{p.ui}</div>)}
      </div>

      <div className={s.facts}>
        {PARTS.map((p) => <p key={p.id} className={s.fact} data-part={p.id}>{p.fact}</p>)}
      </div>
    </section>
  );
}
