import type { ReactNode } from "react";
import { HelpDot } from "@/components/ui/HelpDot";
import { CONFIG } from "@/lib/config";
import { QUESTIONS as V3 } from "@/lib/copy/dialog";
import { QUESTIONS as P0 } from "@/lib/copy/p0";
import { keeperAnswer } from "@/lib/crank";
import type { Pose } from "@/components/Logo";

export type Question = {
  id: string;
  q: string;
  /** The answer in a word or three, set large. Facts: spelled right. */
  verdict: string;
  tone: "green" | "butter" | "peach" | "blush";
  a: ReactNode;
  /** How poomp takes it. */
  pose: Pose;
};

// "who keeps a vault going?" (F1) has two true answers: with this build's own buttons on it points at the coin's
// vault tab, with them off (the default) it names the bop-crank tool and says the buttons are not switched on here.
// Both are in lib/copy/poke.ts and both are held to the copy rules; the flag is a build setting, the same on the
// server and in the browser.
const KEEPER = keeperAnswer(CONFIG.crank);

// The three objections first, then the rest. Every fact is from the old page's answers, word for word where it counts.
export const QUESTIONS: Question[] = [
  {
    id: "keys", q: "who holds my keys and fees?", verdict: "you and the vault.", tone: "blush", pose: "looking",
    a: <>you launch from your own wallet, and your keys never leave it. creator fees go to the coin&rsquo;s vault{"\u00a0"}<HelpDot label="the vault">A program. It only moves money by the rules set at launch.</HelpDot>, split by its rules. this is a devnet preview, so right now it is all test money.</>,
  },
  {
    id: "listed", q: "will my coin still show on pump.fun?", verdict: "yes.", tone: "green", pose: "happy",
    a: <>it is a pump.fun coin, created by pump.fun&rsquo;s own program, listed and traded there like every other one. the difference: you write the rules for its creator fees.</>,
  },
  {
    id: "cost", q: "what does it cost?", verdict: "Fee to confirm", tone: "butter", pose: "oops",
    a: <>our own platform fee is not decided, so we are not going to make one up. pump.fun&rsquo;s fees stay what they are{"\u00a0"}<HelpDot label="pump.fun's creator fee">0.30% on the bonding curve, then 0.95% down to 0.05% on PumpSwap as market cap grows. Paid in SOL. pump.fun sets it, not us.</HelpDot>.</>,
  },
  {
    id: "pumpfun", q: "is this pump.fun?", verdict: "no. independent.", tone: "blush", pose: "idle",
    a: <>this is an independent project, not affiliated with pump.fun, built for the people who launch and hold. the brick with googly eyes is us.</>,
  },
  {
    id: "keeper", q: KEEPER.q, verdict: KEEPER.verdict, tone: "green", pose: "happy",
    a: <>{KEEPER.a}{"\u00a0"}<HelpDot label={KEEPER.helpLabel}>{KEEPER.help}</HelpDot></>,
  },
  {
    // F2: every coin's fine print tab.
    id: "who", q: V3.who.q, verdict: V3.who.verdict, tone: "green", pose: "looking",
    a: <>{V3.who.a}</>,
  },
  {
    // F3: the early rule leaves out early coins, never wallets, and only where the creator switched it on.
    id: "early", q: V3.early.q, verdict: V3.early.verdict, tone: "butter", pose: "looking",
    a: <>{V3.early.a}{"\u00a0"}<HelpDot label={V3.early.helpLabel}>{V3.early.help}</HelpDot></>,
  },
  {
    id: "lottery", q: "how do rewards work?", verdict: "by a published rule.", tone: "blush", pose: "idle",
    a: <>holder rewards go to eligible holders{"\u00a0"}<HelpDot label="eligible holders">Pro rata to the coins held, or weighted by time held if the creator chose that. Wallets owned by programs, and wallets under a minimum balance if the coin sets one, receive nothing.</HelpDot> by the coin&rsquo;s published rule, never by a draw: no wheel, no lucky wallet, no pooled presale. boring is the feature.</>,
  },
  {
    id: "audit", q: "is it audited?", verdict: "not yet.", tone: "butter", pose: "looking",
    a: <>it is a devnet preview with test money. nothing is live on mainnet. each coin&rsquo;s fine print shows what you trust us with.</>,
  },
  {
    id: "fixed", q: "what stays the same?", verdict: "pump.fun’s rules.", tone: "peach", pose: "looking",
    // P0.2: pump.fun counts a name and a ticker in UTF-8 bytes, not characters. The sentence is in lib/copy/p0.ts.
    a: <>the supply (1,000,000,000, with 6 decimals), the bonding curve, and transfer taxes: there are none and you can&rsquo;t add any. {P0.bytes}</>,
  },
  {
    id: "firstblock", q: "what is the first-block fee?", verdict: "it goes to pump.fun.", tone: "butter", pose: "looking",
    a: <>pump.fun&rsquo;s program charges an extra fee on anyone who buys or sells a coin in the block it is created in, except one account fixed at creation. here that is the coin&rsquo;s own vault, so the locked dev buy does not pay it. a buy from your own wallet in that block does{"\u00a0"}<HelpDot label="the first-block fee">After that first block nobody pays it. pump.fun sets the rate. When this site is connected to a chain, the launch form reads it from pump.fun&rsquo;s program and shows it at the dev buy step. We never show a rate we have not read.</HelpDot>.</>,
  },
];
