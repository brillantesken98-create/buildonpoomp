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

// "what if the keeper stops?" (F1) has two true answers: with this build's own buttons on it points at the coin's
// vault tab, with them off (the default) it names the bop-crank tool and says the buttons are not switched on here.
// Both are in lib/copy/poke.ts and both are held to the copy rules; the flag is a build setting, the same on the
// server and in the browser.
const KEEPER = keeperAnswer(CONFIG.crank);

// The three objections first, then the rest. Every fact is from the old page's answers, word for word where it counts.
export const QUESTIONS: Question[] = [
  {
    id: "keys", q: "do you hold my keys or my fees?", verdict: "no.", tone: "blush", pose: "looking",
    a: <>you launch from your own wallet and we never see a key. creator fees go to the coin&rsquo;s vault{"\u00a0"}<HelpDot label="the vault">A program. It only moves money by the rules set at launch.</HelpDot>, not to us. this is a devnet preview, so right now it is all test money.</>,
  },
  {
    id: "listed", q: "will my coin still show on pump.fun?", verdict: "yes.", tone: "green", pose: "happy",
    a: <>it is a pump.fun coin, created by pump.fun&rsquo;s own program, listed and traded there like every other one. the only difference is where its creator fees go. same pump.fun, on our own terms.</>,
  },
  {
    id: "cost", q: "what does it cost?", verdict: "Fee to confirm", tone: "butter", pose: "oops",
    a: <>our own platform fee is not decided, so we are not going to make one up. pump.fun&rsquo;s fees stay what they are{"\u00a0"}<HelpDot label="pump.fun's creator fee">0.30% on the bonding curve, then 0.95% down to 0.05% on PumpSwap as market cap grows. Paid in SOL. pump.fun sets it, not us.</HelpDot>.</>,
  },
  {
    id: "pumpfun", q: "is this pump.fun?", verdict: "no.", tone: "blush", pose: "idle",
    a: <>this is an independent project and it is not affiliated with pump.fun. the logo is a brick with googly eyes. that was meant to be a clue.</>,
  },
  {
    id: "off", q: "can pump.fun switch this off?", verdict: "yes.", tone: "peach", pose: "oops",
    a: <>pump.fun sets the creator fee and can change it or send it somewhere else. if that happens, your coin carries on as a normal pump.fun coin and the vault stops getting fed.</>,
  },
  {
    id: "keeper", q: KEEPER.q, verdict: KEEPER.verdict, tone: "green", pose: "sleepy",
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
    id: "lottery", q: "is there a lottery?", verdict: "no.", tone: "blush", pose: "idle",
    a: <>no draw, no wheel, no lucky wallet, no pooled presale. holder rewards go to eligible holders{"\u00a0"}<HelpDot label="eligible holders">Pro rata to the coins held, or weighted by time held if the creator chose that. Wallets owned by programs, and wallets under a minimum balance if the coin sets one, receive nothing.</HelpDot> by a published rule, never by a draw. it is boring. boring is the feature.</>,
  },
  {
    id: "audit", q: "is it audited?", verdict: "no. not yet.", tone: "butter", pose: "hiding",
    a: <>it is a devnet preview and nothing is live on mainnet. treat it like something a brick wrote, because one did.</>,
  },
  {
    id: "fixed", q: "what can’t i change?", verdict: "pump.fun’s rules.", tone: "peach", pose: "looking",
    // P0.2: pump.fun counts a name and a ticker in UTF-8 bytes, not characters. The sentence is in lib/copy/p0.ts.
    a: <>the supply (1,000,000,000, with 6 decimals), the bonding curve, and transfer taxes: there are none and you can&rsquo;t add any. {P0.bytes}</>,
  },
  {
    id: "firstblock", q: "what is the first-block fee?", verdict: "pump.fun’s, not ours.", tone: "butter", pose: "looking",
    a: <>pump.fun&rsquo;s program charges an extra fee on anyone who buys or sells a coin in the block it is created in, except one account fixed at creation. here that is the coin&rsquo;s own vault, so the locked dev buy does not pay it. a buy from your own wallet in that block does{"\u00a0"}<HelpDot label="the first-block fee">After that first block nobody pays it. pump.fun sets the rate. When this site is connected to a chain, the launch form reads it from pump.fun&rsquo;s program and shows it at the dev buy step. We never show a rate we have not read.</HelpDot>.</>,
  },
];
