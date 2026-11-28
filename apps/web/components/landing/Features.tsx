import type { ReactNode } from "react";
import { EXAMPLE_COIN, EXAMPLE_EVENTS, TOTAL_SUPPLY, pct, sol, totals } from "@/lib/platform-shared";
import { Scribble } from "./Scribble";
import { stagger } from "./reveal";
import s from "./Features.module.css";

const coin = EXAMPLE_COIN;
const sums = totals(EXAMPLE_EVENTS);
const count = (n: number) => n.toLocaleString("en-US");
const lastBurn = EXAMPLE_EVENTS.filter((e) => e.kind === "burn").at(-1);
const HOLDER_SHARE_BPS = 200; // an example holder with 2% of the supply
const holderCut = (sums.toHoldersLamports * HOLDER_SHARE_BPS) / 10000;

type Tone = "surface" | "accent" | "paper";
const toneClass: Record<Tone, string> = { surface: "", accent: "on-accent", paper: "on-paper" };

function Tile({ area, tone = "surface", name, line, i, note, children }: { area: string; tone?: Tone; name: string; line: string; i: number; note?: ReactNode; children: ReactNode }) {
  return (
    <li className={`${s.tile} ${toneClass[tone]}`} data-area={area} data-tone={tone} data-reveal="lay" style={stagger(i)}>
      {/* An enlarged piece of the interface, cropped by the tile. The caption carries the meaning. */}
      <div className={s.zoom} data-ui aria-hidden="true">{children}</div>
      {note}
      <div className={s.cap}>
        <h3 className={s.name}>{name}</h3>
        <p className="small">{line}</p>
      </div>
    </li>
  );
}

export function Features() {
  return (
    <section id="features" className={`wrap ${s.features}`} aria-labelledby="features-title">
      <ul className={s.board}>
        <li className={s.tile} data-area="head">
          <h2 id="features-title" className="head" data-reveal>your rules,<br />bricked in</h2>
        </li>

        <Tile area="split" tone="accent" i={0} name="split the fees" line="three bricks: buyback and burn, holder rewards, your payout. always 100%. we counted.">
          <div className={s.split}>
            <span data-part="burn" style={{ flexGrow: coin.rules.buybackBurnBps }}>{pct(coin.rules.buybackBurnBps)}</span>
            <span data-part="holders" style={{ flexGrow: coin.rules.holderRewardsBps }}>{pct(coin.rules.holderRewardsBps)}</span>
            <span data-part="creator" style={{ flexGrow: coin.rules.creatorPayoutBps }}>{pct(coin.rules.creatorPayoutBps)}</span>
          </div>
        </Tile>

        <Tile area="lock" tone="paper" i={1} name="lock the rules forever" line="one switch. no undo. not even for us. especially not for us.">
          <div className={s.lock}><span className={s.switch}><span /></span><span>locked</span></div>
        </Tile>

        <Tile area="page" i={2} name="a page with receipts" line="every coin gets its own page. every vault step is listed on it, so you never have to trust us. good.">
          <div className={s.receipt}><span className={s.tag}>Burned</span><span>{count(lastBurn?.tokens ?? 0)}</span></div>
        </Tile>

        <Tile area="dev" i={0} name="locked dev buy" line="optional. buy your own bag in public. it sits in the vault past a cliff, then vests where everyone can watch.">
          <div className={s.vest}>
            <span className={s.tiny}>vesting</span>
            <span className={s.fig}>{Math.round((coin.devLock?.vestSeconds ?? 0) / 86400)} days</span>
            <span className={s.meter}><span /></span>
            <span className={s.tiny}>cliff {Math.round((coin.devLock?.cliffSeconds ?? 0) / 86400)} days</span>
          </div>
        </Tile>

        <Tile area="burn" tone="accent" i={1} note={<Scribble point="up-left" tone="ink" className={s.down}>number go down (supply)</Scribble>} name="buyback and burn" line="the vault buys the coin with fees, then burns it. supply only goes down. that one is on purpose.">
          <div className={s.burn}>
            <span className={s.tag}>Supply</span>
            <span className={s.fig}>{count(TOTAL_SUPPLY - sums.burnedTokens)}</span>
            <span className={s.tiny}>-{count(sums.burnedTokens)} burned</span>
          </div>
        </Tile>

        <Tile area="holders" i={2} name="holder rewards, pro rata" line="paid in SOL by share of coins held. no lottery, no lucky wallet, no wheel to spin.">
          <div className={s.holder}>
            <span className={s.chip}>H</span>
            <span>holds {pct(HOLDER_SHARE_BPS)}</span>
            <span className={s.gets}>gets {sol(holderCut, 3)} SOL</span>
          </div>
        </Tile>

        <Tile area="fixed" tone="paper" i={3} name="what you can't change" line="supply, the curve and taxes. those are pump.fun's rules. we can't touch them either, which is safer for everyone.">
          <div className={s.fixed}>
            <span className={s.input}>{count(TOTAL_SUPPLY)}</span>
            <span className={s.tag}>Fixed</span>
          </div>
        </Tile>
      </ul>
    </section>
  );
}
