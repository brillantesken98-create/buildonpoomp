import { EXAMPLE_COIN } from "@/lib/platform-shared";
import { BrickGuy } from "@/components/Logo";
import { stagger } from "./reveal";
import s from "./Cta.module.css";

const NAME_MAX = 32; // pump.fun's limit
const SYMBOL_MAX = 13; // pump.fun's limit

/** The close: the first step of the launch form, already open. Submitting carries the values to /launch. */
export function Cta() {
  return (
    <section id="start" className={`on-accent ${s.cta}`} aria-labelledby="start-title">
      <div className={s.words}>
        <BrickGuy pose="yay" className={s.guy} />
        <h2 id="start-title" className="display" data-reveal>go on then,<br />name it</h2>
        <p data-reveal style={stagger(1)}>this is the first box of the launch form. the button takes what you typed to the next one, where you pick the fee rules. nothing is created until you say so. even we could work that out.</p>
      </div>
      <form data-ui className={s.dialog} method="get" action="/launch">
        <p className={s.title}>Name your coin</p>
        <div className={s.field}>
          <label htmlFor="start-name">Name</label>
          <input id="start-name" name="name" type="text" defaultValue={EXAMPLE_COIN.name} maxLength={NAME_MAX} required autoComplete="off" aria-describedby="start-name-hint" />
          <p id="start-name-hint" className={s.hint}>Up to {NAME_MAX} characters.</p>
        </div>
        <div className={s.field}>
          <label htmlFor="start-symbol">Ticker</label>
          <input id="start-symbol" name="symbol" type="text" defaultValue={EXAMPLE_COIN.symbol} maxLength={SYMBOL_MAX} required autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-describedby="start-symbol-hint" />
          <p id="start-symbol-hint" className={s.hint}>Up to {SYMBOL_MAX} characters.</p>
        </div>
        <button type="submit" className={s.submit}>Continue to the rules</button>
        <p className={s.hint}>Nothing is created yet. Devnet preview.</p>
      </form>
    </section>
  );
}
