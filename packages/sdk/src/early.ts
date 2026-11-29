// F3: the early-buy rule and the holders figures. EMPTY ON PURPOSE.
//
// WP08 creates this file and exports it from `index.ts`; WP15 fills it in
// with `tokenDeltas`, `collectEarlyBuyers`, `fetchEarlyBuyers`,
// `buildEarlyFile`, `verifyEarlyFile`, `createdSlotOf`, `countableBalance`,
// `applyEarlyRule`, `fetchCountedBuys` and `holderBreakdown`.
//
// The rule it applies: coins bought in the first `sniperWindowSlots` slots
// after the create never count, and only coins a wallet bought itself after
// that do. There is no list on chain, so nothing here can be got wrong by a
// key; it is all recomputable from the coin's own trades.
export {};
