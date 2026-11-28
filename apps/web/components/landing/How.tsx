import { BurnReceipt, ListingPanel, RulesPanel, VaultBuckets } from "./CoinUi";
import { HowStages, type Stage } from "./HowStages";

const STAGES: Stage[] = [
  { id: "rules", pose: "stare", name: "rules", clause: "first, pick your rules", body: "three buckets for the creator fees: buyback and burn, holder rewards and your own payout. they add up to 100%. we checked twice. add a locked dev buy if you like. lock the lot forever if you are feeling brave." },
  { id: "launch", pose: "yay", name: "launch", clause: "then launch it on pump.fun", body: "yes, your coin still shows up on pump.fun. it is a pump.fun coin: made by pump.fun's own program, listed and traded there like any other. 1,000,000,000 supply, 6 decimals, same curve. we did not improve the coin. we would only break it." },
  { id: "fees", pose: "shrug", name: "fees", clause: "next, fees hit the vault", body: "pump.fun sets the creator fee: 0.30% on the bonding curve, then 0.95% down to 0.05% on PumpSwap as market cap grows. it is paid in SOL and it lands in the coin's vault. not in our pocket. our pocket has a hole in it anyway." },
  { id: "payout", pose: "derp", name: "payout", clause: "last, it buys, burns and pays", body: "a keeper pokes the vault. the vault follows your rules: it buys the coin back and burns it, pays holders pro rata and pays you. every step leaves a receipt on chain, so nobody has to take a brick's word for it." },
];

export function How() {
  return (
    <HowStages
      stages={STAGES}
      fragments={[<RulesPanel key="rules" />, <ListingPanel key="launch" />, <VaultBuckets key="fees" />, <BurnReceipt key="payout" />]}
    />
  );
}
