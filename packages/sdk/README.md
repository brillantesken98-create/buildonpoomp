# @bop/sdk

TypeScript client for the `bop_vault` program, version 3: launch transactions for SOL, USDC and custom pairs, vault state, milestones, fee quotes, holder-reward epochs with their published inputs, one builder per instruction, and trading helpers for an ordinary wallet on the bonding curve and on PumpSwap. ESM, strict types, no Node-only APIs in the entry (it bundles for the browser with nothing left external; about 3.1 MB unminified, mostly pump.fun's own SDKs).

The RPC endpoint and the vault program id are always passed in. Nothing here defaults to a cluster. pump.fun's three program ids are constants because the vault program has them compiled in.

Everything builds instructions or unsigned transactions. Nothing in this package signs or sends.

**Units.** Every amount is a `bigint` in the coin's **quote units**: lamports for a SOL coin, 1e-6 USDC for a USDC coin, the quote token's smallest unit on a custom pair. Coin amounts are base units (6 decimals: 1 coin = 1,000,000). Times are `bigint` unix seconds. Addresses are `PublicKey`. A vault's quote is `vault.quote` (`QuoteRef`: `{ kind, mint, tokenProgram }`) and its decimals `vault.quoteDecimals`. Never print a quote amount as SOL or dollars without checking the quote.

## Contents

1. [Use it from another package](#use-it-from-another-package)
2. [What changed from version 1](#what-changed-from-version-1)
3. [Launch a coin](#launch-a-coin)
4. [Trade a coin (F8)](#trade-a-coin-f8)
5. [Read state](#read-state)
6. [Fee quotes and bounds](#fee-quotes-and-bounds-pure)
7. [Holder rewards and dev-token releases](#holder-rewards-and-dev-token-releases)
8. [Instruction builders](#instruction-builders)
9. [Events](#events)
10. [PDAs, quotes and constants](#pdas-quotes-and-constants)
11. [Version 3: the new rules](#version-3-the-new-rules)
12. [pump.fun compatibility (P0)](#pumpfun-compatibility-p0)
13. [Types](#types)

## Use it from another package

```sh
cd packages/sdk && npm ci && npm run build      # writes dist/
```

In the consumer (`apps/web`, `apps/keeper`): depend on `"@bop/sdk": "file:../../packages/sdk"` and put `install-links=true` in that package's `.npmrc`, so npm installs a copy with one shared `@solana/web3.js`. After changing the SDK, rebuild it and reinstall the copy (`rm -rf node_modules/@bop/sdk && npm install`).

| Script | What it does |
|---|---|
| `npm run build` | regenerate `src/generated` from `idl/`, compile to `dist/` |
| `npm run typecheck` | `tsc --noEmit` over `src` and `test` |
| `npm test` | build, then the unit tests (112) |

The typed client is generated from `idl/bop_vault.json` and `idl/bop_vault.ts`, which `scripts/test-vault.sh` copies from `target/` after `anchor build` (51 instructions, 5 account types, 45 events, 124 errors). Version 3 appends: the 42 version 2 instructions keep their discriminators and account lists, and error codes 6000 to 6102 never move.

## What changed from version 1

| Version 1 | Version 2 |
|---|---|
| `rules: { buybackBurnBps, holderRewardsBps, creatorPayoutBps, locked }` | `rules: { bonding: LaunchSplit, graduated?: LaunchSplit, locked }`; each split has a fourth share, `burnReserveBps` |
| one creator wallet is paid | `team`: 1 to 8 wallets; `creatorPayoutWallet` still receives the vested dev tokens and is the whole team when `team` is left out |
| SOL only | `quote: { kind: "sol" } \| { kind: "usdc" } \| { kind: "custom", mint, creatorFeeBps? }` |
| `devBuy.solAmount` | still there for SOL; `devBuy.amount` (quote units) for any quote; `devBuy.maxTokensOut` |
| launch split as `launch` then `dev-buy` | one `launch` transaction, or `init-vault` then `create`; the last one always binds the vault |
| `VaultState.buybackLamports`, `rewardsLamports`, `rewardsReservedLamports`, `platformLamports`, `devBuyPendingLamports` | `buybackAmount`, `rewardsAmount`, `rewardsReservedAmount`, `platformAmount`, `devBuyPendingAmount` (quote units) |
| `VaultState.creatorLamports`, `totalCreatorPaidLamports` | `team[i].owed`, `teamOwedTotal`, `totalTeamPaid` |
| `VaultState.buybackBps` / `holdersBps` / `creatorBps` | `splits[0]`, `splits[1]`, `splitInForce` |
| `totalCollectedLamports`, `totalBuybackSpentLamports`, `totalRewardsClaimedLamports`, `totalPlatformPaidLamports`, `buybackMaxSpendLamports` | `totalCollected`, `totalBuybackSpent`, `totalRewardsClaimed`, `totalPlatformPaid`, `buybackMaxSpend` |
| `RewardEpochState.totalLamports` / `claimedLamports` / `minLeafLamports` | `totalAmount` / `claimedAmount` / `minLeafAmount`, plus `asset`, `commitment`, `weighting`, `milestoneIndex` |
| `accountedLamports`, `unbookedLamports` | `accountedAmount`, `unbookedAmount` |
| `payCreatorInstruction` | `payTeamMemberInstruction` |
| `impactCapBps(fees, venue)` | `feeAwareness(fees, coinRate, creatorShare, venue)`, `capCreatorShare(vault)` |
| `BuybackParams.spendLamports` | `BuybackParams.spend` |
| `getCoinMarket().venue`: `"curve" \| "pool" \| null` | `"curve" \| "migrating" \| "pool" \| null`; `priceLamportsPerToken` is now `priceQuotePerToken` |
| `CurveState.quoteMint` could be `null` | always a mint (wrapped SOL for a SOL coin) |
| `quoteDevBuy(connection, { lamports, ... })` | `quoteDevBuy(connection, { amount, slippageBps, payer, quote?, creatorFeeBps? })` |
| `estimateLaunchCost` returns `{ vaultRent, inboxReserve, devBuy, refundableCushion, total }` | returns `LaunchCost` with `totalLamports` and `totalQuoteTokens` |
| `MAX_PROOF_LEN` 24 | 16 |

A vault enforces nothing until `VaultState.active` is true. Show a vault that is not active as "not bound", whatever its `locked` flag says.

## Launch a coin

```ts
import { Connection, Keypair } from "@solana/web3.js";
import { buildLaunchTransaction } from "@bop/sdk";

const connection = new Connection(rpcUrl, "confirmed");
const mint = Keypair.generate();                                   // made in the browser
const table = (await connection.getAddressLookupTable(platformLookupTable)).value!;

const plan = await buildLaunchTransaction({
  connection, programId,                                           // from your config
  launcher: wallet.publicKey,
  mint: mint.publicKey,
  name, symbol, uri,
  mayhemMode: false,
  quote: { kind: "sol" },                                          // F6: { kind: "usdc" }; F7: { kind: "custom", mint, creatorFeeBps }
  rules: {                                                         // F1: two splits
    bonding:   { buybackBurnBps: 3000, holderRewardsBps: 3000, creatorPayoutBps: 2000, burnReserveBps: 2000 },
    graduated: { buybackBurnBps: 2000, holderRewardsBps: 4000, creatorPayoutBps: 3000, burnReserveBps: 1000 },
    locked: true,
  },
  creatorPayoutWallet,                                             // receives the vested dev tokens
  team: [{ wallet: a, bps: 5000 }, { wallet: b, bps: 3000 }, { wallet: c, bps: 2000 }],   // F3
  loyalty: { boostBps: 5000, lookbackSeconds: 7 * 86400 },         // F2
  milestones: {                                                    // F4 and F5; thresholds in quote units
    confirmSeconds: 21600,
    items: [
      { threshold: 100_000_000_000n, burnReserveReleaseBps: 5000 },                     // 100 SOL: release half of the burn reserve
      { threshold: 700_000_000_000n, burnReserveReleaseBps: 5000, devReleaseBps: 2500 }, // 700 SOL: the rest, and 25% of the dev tokens
    ],
  },
  reserveDeadline: Math.floor(Date.now() / 1000) + 180 * 86400,
  devBuy: { solAmount: "0.5", slippageBps: 500, cliffSeconds: 30 * 86400, vestSeconds: 180 * 86400 },
  lookupTables: [table],
});

for (const t of plan.transactions) {                               // in order, confirm each
  t.transaction.sign([mint]);                                      // the mint keypair signs every launch transaction
  const signed = await wallet.signTransaction(t.transaction);
  await connection.sendRawTransaction(signed.serialize());
}
```

### `BuildLaunchParams`, field by field

| Field | Limits and default |
|---|---|
| `connection`, `programId`, `launcher`, `mint`, `name`, `symbol`, `uri` | required. The launcher pays, signs and becomes the vault authority. The mint keypair signs every transaction of the plan. |
| `mayhemMode` | must be `false`; `true` throws (the vault refuses mayhem-mode coins) |
| `quote` (`LaunchQuote`) | default `{ kind: "sol" }`. `{ kind: "usdc" }`. `{ kind: "custom", mint, creatorFeeBps?, seedTolerancePercent? }`: a quote-control mint (plain SPL Token, no freeze authority) or another pump.fun coin. The platform admin must have switched the kind on (`PlatformState.allowedQuoteKinds`, `isQuoteKindAllowed`). |
| `quote.creatorFeeBps` (custom only) | pump.fun's creator fee rate for the coin. Must be inside `getCreatorFeeLimits(connection)` (`minBps` to `maxBps`: 30 to 100 on the snapshot the tests use). Leave out for pump.fun's minimum. When `limits.configurable` is false pump.fun has per-coin rates switched off: nothing is sent and `plan.creatorFee.sentBps` is `null`. |
| `quote.seedTolerancePercent` (custom only) | 0 to 20. How far the seed pump.fun computes at creation may differ from the one read when building; outside it the whole launch reverts. Default 0 for a quote-control mint, 10 for a pump.fun coin. |
| `rules.bonding`, `rules.graduated` (`LaunchSplit`) | four whole basis-point shares each summing to 10000: `buybackBurnBps`, `holderRewardsBps`, `creatorPayoutBps`, `burnReserveBps` (default 0). `graduated` defaults to `bonding`. `burnReserveBps` needs at least one milestone and a SOL or USDC coin. |
| `rules.locked` | `true` makes every rule final in the launch transaction |
| `creatorPayoutWallet` | receives the vested (creator) part of the locked dev buy; not the zero address |
| `team` | 1 to 8 `{ wallet, bps }`, distinct, basis points summing to 10000. Default: `creatorPayoutWallet` with 10000. A wallet that is a program is refused on chain. |
| `buyback` (`LaunchBuybackLimits`) | `maxSpend` (quote units; default 0.25 SOL for SOL, at least 0.01 SOL; default `seed / 3000` for a token quote), `minIntervalSeconds` (default 60, 10 to 86400), `maxSlippageBps` (default 300, 50 to 1000) |
| `devBuy` (`LaunchDevBuy`) | `amount` (quote units) or `solAmount` (SOL coins only); `slippageBps` 0 to 9999; `cliffSeconds`, `vestSeconds` 0 to 10 years; `maxTokensOut` (0 = none). On a token quote the launcher must hold the quote token. |
| `loyalty` (`LaunchLoyalty`) | leave out for one-snapshot rewards. `boostBps` 0 to 10000; `lookbackSeconds` 86400 to 2592000 |
| `minEligibleBalance` | coin base units, 10,000 to 1,000,000 coins (`MIN_ELIGIBLE_BALANCE_FLOOR` to `MIN_ELIGIBLE_BALANCE_CEIL`). Required with `loyalty` or a dev-token milestone (default then: 10,000 coins); otherwise default none. |
| `milestones` (`LaunchMilestones`) | SOL and USDC coins only. `items`: 1 to 8 `LaunchMilestone`, `threshold` strictly ascending. `confirmSeconds`: a multiple of 300 from 3600 to 604800, at least 21600 when any item has `devReleaseBps`. |
| `milestones.items[i].threshold` | price x 1,000,000,000 coins, in quote units. The first must be at least 2 x the seed (`plan.seed`): 60 SOL or 8,584 USDC today. |
| `milestones.items[i].burnReserveReleaseBps` | share of ALL burn-reserve fees (past and future) released to buybacks when it fires; the items sum to at most 10000; the last milestone releases whatever is left |
| `milestones.items[i].devReleaseBps` | at most 2500 each, summing to at most 10000. Needs `devBuy`, and a threshold of at least 1.5 x the graduation market cap (`plan.graduationMarketCap`): about 617 SOL or 88,175 USDC today. |
| `milestones.testLimits` | only for a TEST build of the program. Never set it for a real launch. |
| `reserveDeadline` | unix seconds, 7 to 730 days from now. Required when either split has `burnReserveBps`, refused otherwise. |
| `maxPlatformFeeBps` | default: the fee in force when the transaction is built, so a later raise makes the launch fail instead of applying |
| `lookupTables`, `recentBlockhash`, `computeUnitLimit` (default 600000), `computeUnitPriceMicroLamports` | optional |

The builder throws `invalid launch: ...` with one message per problem before anything is built.

### `LaunchPlan`: what to show before signing

| Field | Meaning |
|---|---|
| `transactions` (`LaunchTransaction[]`: `{ label, transaction, signers, bytes }`) | one `"launch"`, or `"init-vault"` then `"create"`. Send in order. `signers` is always the launcher and the mint. |
| `atomic` | true when it is one transaction |
| `mint`, `vault`, `inbox`, `bondingCurve`, `milestones` | addresses (`milestones` is null without a table) |
| `quote`, `quoteDecimals` | the pair |
| `seed`, `seedRange` | the curve's starting virtual quote reserves as read, and the range the binding accepts |
| `launchMarketCap`, `graduationMarketCap` | price x 1e9 coins at launch and at graduation, quote units: show each milestone as a multiple of both |
| `binding` | `"dev-buy"` or `"activate"`: the last instruction, which binds the vault |
| `platformFeeBps`, `maxPlatformFeeBps` | the fee the vault will snapshot |
| `rules` (`VaultRules`), `milestoneTable`, `milestoneConfirmSeconds` | exactly what is sent, defaults filled in |
| `devBuy` | `{ amount, minTokensOut, maxTokensOut, expectedTokensBeforeFees }` or null |
| `creatorFee` | custom pairs: `{ sentBps, limits }` (`CreatorFeeLimits`) |
| `cost` (`LaunchCost`) | `vaultRent`, `milestonesRent`, `inboxReserve`, `inboxQuoteAccountRent`, `customPairRentPrepay`, `refundableCushion`, `devBuyAmount` (quote units), `totalLamports`, `totalQuoteTokens`. Network fees and pump.fun's own create costs are not included. |
| `recentBlockhash`, `lastValidBlockHeight` | for confirmation |

What to know:

- **One transaction or two.** With the platform lookup table a plain SOL launch with a dev buy is one transaction (1162 of the 1232 bytes allowed in the end-to-end run, with a short name and metadata address; a long one tips it into two). A launch with a team, milestones and a dev buy is two (760 and 994 bytes): `init-vault`, then `create` (pump.fun's `create_v2` plus the binding). The second fails as a whole if the first did not land, so a coin is never created without a bound vault. If the first lands and the second never does, `closeUnboundVaultInstruction` returns the launcher's money.
- **`init_vault` must come before the coin exists.** It fails with `CoinAlreadyCreated` for a coin pump.fun has already created.
- **Dev-token milestones** make the dev buy the first trade on the curve, in the same transaction as `create_v2`. Such a launch cannot be bound later.
- **Custom pairs** have no milestones and no burn reserve. Only the launcher can bind one. The launcher prepays 0.012 SOL (`CUSTOM_PAIR_RENT_PREPAY_LAMPORTS`) for pump.fun's account rents. The creator fee rate applies only while pump.fun keeps per-coin rates switched on; pump.fun can switch it off or change it.
- **The lookup table** is made once per cluster: `getLaunchLookupAddresses(ctx, quote?)` gives the addresses for one quote (call it for SOL and for USDC and put the union in the table), `lookupTableInstructions(p)` the instructions.
- **Vesting.** Nothing vests to the creator until `cliffSeconds` after the buy; the creator portion (`devLockedTokens - devHolderAllocTokens`) then releases linearly over `vestSeconds`.

Other launch exports:

| Export | Purpose |
|---|---|
| `resolveLaunchQuote(connection, choice?)` | `ResolvedLaunchQuote`: the `QuoteRef`, decimals, the seed a curve created now gets, the fresh curve's token reserves, and for a pump.fun-coin quote whether that coin has graduated. Throws when pump.fun does not accept the mint. |
| `getCreatorFeeLimits(connection)` | `CreatorFeeLimits`: `configurable`, `minBps`, `maxBps`, `poolConfigurable`, `poolMaxBps`, read from pump.fun's `Global` and PumpSwap's `GlobalConfig` |
| `quoteDevBuy(connection, { amount, slippageBps, payer, quote?, creatorFeeBps? })` | `minTokensOut`, `expectedTokensBeforeFees`, `feeBps` for a dev buy on a fresh curve |
| `estimateLaunchCost(connection, { programId, quote?, devBuyAmount?, milestones? })` | `LaunchCost` for any quote |
| `buildDevBuyTransaction(p)` | the dev buy alone, for a vault without dev-token milestones whose dev buy did not happen in the launch |
| `buildUnsignedTransaction(p)` (`UnsignedTransactionParams`) | wrap any instructions in an unsigned v0 transaction; throws above 1232 bytes |
| `getLaunchLookupAddresses(ctx, quote?)`, `lookupTableInstructions(p)` | the platform lookup table |

## Trade a coin (F8)

For the coin pop-up. An ordinary wallet trades straight against pump.fun: `buy_exact_quote_in_v3` / `sell_v3` on the bonding curve, `buy_exact_quote_in_v2` / `sell_v2` on the PumpSwap pool, built by pump.fun's own SDKs. No vault instruction is involved and the platform adds no fee and no instruction. The connection is always a parameter.

```ts
import { getTradeState, quoteBuy, buildBuyTransaction, buildSellTransaction } from "@bop/sdk";

const state = await getTradeState(connection, mint, wallet.publicKey);   // live reserves, venue, fee rates
const quote = quoteBuy(state, 500_000_000n, 300);                        // pay 0.5 SOL, 3% slippage
// show quote.tokensOut, quote.minTokensOut, quote.feeProtocol / feeCreator / feeLp, quote.priceImpactBps ...

const built = await buildBuyTransaction({ connection, user: wallet.publicKey, mint, quoteIn: 500_000_000n, slippageBps: 300 });
const signed = await wallet.signTransaction(built.transaction);
await connection.sendRawTransaction(signed.serialize());
```

| Export | Returns |
|---|---|
| `getTradeState(connection, mint, user?, options?)` | `TradeState`: `market` (`CoinMarket`), `venue`, `quoteMint`, `quoteTokenProgram`, `quoteDecimals`, `quoteIsSol`, `fees` (`TradeFees`: `protocolBps`, `creatorBps`, `lpBps`, `totalBps`, the rates in force), `buysDisabled`, `sellsDisabled`, `block0` (pump.fun's first-slot fee, `TradeBlock0` or null: see below). Pass `user` to build transactions from it, and `TradeStateOptions` to quote a trade sent inside a launch. |
| `quoteBuy(state, quoteIn, slippageBps?)` | `BuyQuote`: `tokensOut`, `minTokensOut`, `worstCaseLossQuote`, `crossesGraduation`, plus `TradeQuoteBase` (`venue`, `quoteMint`, `quoteDecimals`, `slippageBps`, `fees`, `feeProtocol`, `feeCreator`, `feeLp`, `feeBlock0`, `priceImpactBps`, `priceBefore`, `priceAfter`, `slot`). `quoteIn` is what the wallet pays at most, fees included. |
| `quoteSell(state, tokensIn, slippageBps?)` | `SellQuote`: `quoteOut` (after fees), `minQuoteOut`, `worstCaseLossQuote`, plus `TradeQuoteBase` |
| `buildBuyTransaction({ connection, user, mint, quoteIn, slippageBps?, acknowledgeHighSlippage?, computeUnitPriceMicroLamports?, computeUnitLimit?, lookupTables?, recentBlockhash?, simulate?, state? })` | `BuiltTrade<BuyQuote>`: `transaction` (unsigned v0, `user` is the only signer), `quote`, `venue`, `bytes`, `recentBlockhash`, `lastValidBlockHeight`, `tokenAccountCreates`, `unitsConsumed` |
| `buildSellTransaction({ connection, user, mint, tokensIn, ... })` | `BuiltTrade<SellQuote>` (`BuildTradeParams` plus `tokensIn`) |
| `buildMigrateTransaction({ connection, user, mint })` | pump.fun's permissionless `migrate_v2`, for a coin whose status is `"migrating"`. About 0.025 SOL of pump.fun's rents from the sender. |
| `createTokenAccountInstruction({ payer, owner, tokenMint, tokenProgram })` | idempotent creation of a wallet's own token account: what a holder or team member needs once before a payout in a quote token can reach them |
| `getCurveProgress(connection, mint)`, `curveProgressOf(market, initialRealTokens)` | `CurveProgress`: `progressBps` (0 to 10000), `complete`, `tokensSold`, `tokensLeft`, `quoteToComplete`, `quoteRaised`, `quoteMint`, `quoteDecimals`; null when there is no curve |
| `getMarketCap(connection, mint)`, `marketCapOf(market)` | `MarketCap`: `unit` (`"SOL"`, `"USDC"` or `"token"`), `quoteMint`, `quoteDecimals`, `marketCap` (price x live supply), `marketCapFixedSupply` (price x 1e9 coins: the figure milestones use), `pricePerToken`, `venue`, `slot`; null when there is no price |
| `getGraduationStatus(connection, mint)`, `graduationStatusOf(market)` | `GraduationStatus`: `status` (`"curve"`, `"migrating"`, `"pool"`, `"none"`), `curveComplete`, `pool`, `quoteMint` |
| `getTopHolders(connection, mint, { programId?, limit? })` | `TopHolders`: `holders` (`TopHolder`: `owner`, `tokenAccount`, `amount`, `shareBps` of the live supply), `excluded` (the same rows with a `HolderLabel`: `"bonding-curve"`, `"pool"`, `"vault"`, `"dev-lock"`, `"burn"`, `"boost-vault"`), `supply`, `slot`. From the RPC's 20 largest token accounts. Pass `programId` to leave out the vault's inbox and dev lock. |
| `parseTradeEvents(tx, signature, { mint, pool?, quoteMint? })` | `TradeRecord[]` decoded from a fetched transaction (`ParseTradeFilter`); pump.fun emits its events as inner instructions, so the transaction must carry its metadata |
| `fetchRecentTrades(connection, filter, { venue?, limit?, until? })` | `FetchTradesResult`: `trades` (oldest first) and `newest`. One RPC call per transaction: for a quick list only. The chart reads the keeper's `trades` table. |
| `tradePrice(record, coinDecimals?)` | a trade's price in quote units per whole coin, as a decimal string with 12 decimals |
| `resolveSlippageBps(venue, slippageBps?)` | the slippage a trade is built with; throws outside the range |
| `explainTradeError(logsOrMessage, venue?)` | one plain sentence for a failed or simulated trade; `tradeFailureOf` gives the class instead. See [pump.fun compatibility](#pumpfun-compatibility-p0). |

`TradeRecord` (the row shape of the `trades` table and of the recent-trades feed): `mint`, `signature`, `eventIndex`, `slot`, `blockTime`, `venue` (`"curve"`, `"curve-completion"`, `"pool"`), `side` (`"buy"`, `"sell"`, `"boost"`), `trader` (null for `"boost"`), `tokenAmount`, `quoteAmount` (what the trader paid or received, fees included), `quoteMint`, `feeProtocol`, `feeCreator`, `feeLp`, `feeBlock0` (part of `feeProtocol`: pump.fun's first-slot fee), `feeBuyback` (pump.fun's buyback slice; whether it sits inside `feeProtocol` is not confirmed, so do not add them together) - every fee figure copied from pump.fun's event - `priceNum`, `priceDen` (reserves after the trade), `marketCapAfter` (price x 1e9 coins). Boost rows carry a real price now, from the reserves the event reports after the burn.

Events are decoded with Anchor's Borsh coder over the vendored official IDLs, so the fields pump-sdk 4.3.1 predates are read. If an event does not decode, the row is read again with pump-sdk's older decoder, which reports the fields it does not know as 0, so an upgrade upstream never silently drops a trade.

Rules the builders follow:

- **Slippage.** Default 300 bps on a curve (`DEFAULT_CURVE_SLIPPAGE_BPS`), 100 bps on a pool (`DEFAULT_POOL_SLIPPAGE_BPS`). Allowed 10 to 2500 (`MIN_TRADE_SLIPPAGE_BPS`, `MAX_TRADE_SLIPPAGE_BPS`). Above 1000 (`HIGH_TRADE_SLIPPAGE_BPS`) the builder refuses unless `acknowledgeHighSlippage` is true: show `quote.worstCaseLossQuote` first.
- **Minimum out.** `minTokensOut = tokensOut x (10000 - slippage) / 10000`, and the same for `minQuoteOut`. The transaction fails below it.
- **Simulation.** A built transaction is simulated and returned only when the simulation succeeds (`simulate: false` skips it). Simulation does not protect against a sandwich; only the minimum-out does.
- **Token accounts.** The wallet's coin account is created when missing. On a SOL pool, SOL is wrapped and unwrapped in the same transaction. On a non-SOL pair pump.fun's buyback fee recipient needs a quote token account: it is created when missing (the first trader pays that rent once per recipient).
- **Non-SOL pairs.** The wallet must hold the quote token (USDC, or the quote coin). The buy builder checks the balance and says so. There is no route through SOL: a coin priced in another coin can only be bought with that coin here.
- **`venue === "migrating"`.** No trade can be built; offer `buildMigrateTransaction`.
- **Paused pool.** When PumpSwap has buys switched off the buy quote throws "pump.fun has paused buying on PumpSwap. Selling still works."
- Quotes use pump.fun's own SDK math. In the end-to-end run curve buys and token-quote sells delivered exactly the quoted amount; pool trades were within 0.1% of it.

## Read state

`ProgramRef` is `{ programId }`. All readers return `null` when the account does not exist.

| Export | Returns |
|---|---|
| `getVaultState(connection, mint, { programId })` | `VaultState` (below) |
| `getMilestones(connection, mint, ref)` | `MilestonesState`: `count`, `next`, `confirmSecs`, `intervals`, `needGood`, `maxBad`, `windowOpen`, `ready`, `windowStartTs`, `windowStartSlot`, `good`, `bad`, `curIdx`, `lastReadingTs`, `lastDisarmTs`, `items` (`MilestoneState`: `index`, `threshold`, `reserveReleaseBps`, `devReleaseBps`, `fired`, `firedAt`, `firedSlot`, `windowStartSlotAtFire`, `goodAtFire`, `badAtFire`, `devPendingTokens`), `recent` (`MarketObservation`: `slot`, `ts`, `marketCap`, `depth`, `onPool`). Null when the launch set no milestones. |
| `getPlatformState(connection, ref)` | `PlatformState`: admin, pending admin, guardian, treasury, rewards authority (and the pending one with its time), `platformFeeBps`, `minClaimWindowSecs`, `allowedQuoteKinds` |
| `isQuoteKindAllowed(platform, kind)` | whether new launches on a quote kind are switched on |
| `getRewardEpoch(connection, mint, epochId, { programId, asset? })` | `RewardEpochState`: `asset` (`EpochAsset`: 0 fee epoch in the quote token, 1 dev-token epoch in the coin), `merkleRoot`, `totalAmount`, `claimedAmount`, `numLeaves`, `claimedCount`, `postedAt`, `claimStart`, `expiresAt`, `minLeafAmount`, `payer`, `commitment`, `weighting`, `milestoneIndex`, `claimedBitmap` |
| `getDevEpoch(connection, mint, epochId, ref)` | the same with `asset: 1` |
| `epochAddress(programId, mint, epochId, asset?)` | the epoch account's address (it is part of every leaf hash) |
| `listRewardEpochs(connection, mint, { programId, asset? })` | open epochs of a coin (closed ones no longer exist on-chain) |
| `listVaults(connection, { programId, authority?, activeOnly? })` | every vault, newest first; one `getProgramAccounts` call (`ListVaultsOptions`) |
| `listCoins(connection, opts)` | `CoinListing[]`: `vault`, `curve`, `curveComplete`, `held`, `unbookedAmount` |
| `getCoinMarket(connection, mint, ref?)` | `CoinMarket`: `curve` (`CurveState`), `pool` (`PoolState` plus `baseReserves`, `quoteReserves` effective, `realQuoteReserves`), `quoteMint`, `quoteTokenProgram`, `quoteDecimals`, `supply`, `decimals`, `graduated`, `venue` (`Venue`), `price` (`{ num, den }`), `priceQuotePerToken`, `marketCapFixedSupply`, `marketCapLiveSupply`, `slot`, `unsupportedReason` |
| `getCoinMetadata(connection, mint)` | `CoinMetadata`: name, symbol and uri from the Token-2022 metadata extension |
| `isRewardClaimed(epoch, index)` | one bit of the claimed bitmap |
| `accountedAmount(v)`, `unbookedAmount(held, v)` | what is booked, and what the next collect will split |
| `decodeCurve`, `decodePool`, `decodeMintSupply`, `tokenAccountAmount`, `unsupportedReason` | raw account decoding at the offsets the program reads |
| `toVaultState`, `toPlatformState`, `toRewardEpochState`, `toMilestonesState` | convert raw Anchor accounts (`RawVaultAccount`, `RawPlatformAccount`, `RawRewardEpochAccount`, `RawMilestonesAccount`) |
| `getProgram(connection, programId)`, `bopVaultIdl(programId)`, `BOP_VAULT_IDL_JSON` | the typed Anchor program (`BopVaultProgram`, `BopVault`) and the IDL; `RawRulesArgs`, `RawInitVaultArgs`, `RawVaultEvents` are its argument and event types |

### `VaultState`

| Group | Fields |
|---|---|
| identity | `address`, `inbox`, `mint`, `authority`, `creatorWallet`, `locked`, `active`, `createdAt` |
| quote (F6, F7) | `quote` (`QuoteRef`), `quoteDecimals`, `seed`, `gradCap` (0 = unknown: show "unknown", the vault was bound after migration), `pumpCreatorFeeBpsAtLaunch` (a record of the launch, not the rate in force), `rentPrepaidLamports` |
| rules (F1, F3) | `platformFeeBps`, `splits` (`[SplitState, SplitState]`: on the curve, after graduation), `splitInForce`, `team` (`TeamMemberState[]`: `wallet`, `bps`, `owed`), `buybackMaxSpend`, `buybackMinIntervalSecs`, `buybackMaxSlippageBps` |
| loyalty (F2) | `loyaltyMode` (0 one snapshot, 1 loyalty weighted), `loyaltyBoostBps`, `loyaltyLookbackSecs`, `minEligibleBalance` |
| graduation | `graduated` (the latch), `graduatedAt`, `graduatedSlot`, `completionNotedAt`, `detachedAt` (non-zero: pump.fun has redirected the coin's creator fees; the vault earns nothing any more) |
| buckets | `buybackAmount`, `rewardsAmount`, `rewardsReservedAmount`, `platformAmount`, `devBuyPendingAmount`, `reserveAmount`, `reserveCumBps`, `reserveDeadlineTs`, `teamOwedTotal` |
| lifetime | `totalCollected`, `totalBuybackSpent`, `totalTokensBurned` (the vault's own burns only; for "total burned" use 1e15 minus the mint's supply), `totalRewardsClaimed`, `totalTeamPaid`, `totalPlatformPaid`, `totalReserveBooked`, `totalReserveReleased`, `lastBuybackTs`, `nextEpoch`, `lastEpochPostedAt` |
| dev lock (F5) | `devCliffSecs`, `devVestingSecs`, `devBuyDone`, `devLockStartTs`, `devLockedTokens`, `devReleasedTokens` (to the creator), `devHasShares`, `devHolderAllocTokens`, `devCreatorPortionTokens`, `devDistPendingTokens`, `devDistReservedTokens`, `devDistClaimedTokens`, `devDistBurnedTokens`, `nextDevEpoch`, `lastDevEpochPostedAt` |
| sampling | `sampleCommitment`, `samplePeriodOpen`, `samplePeriodIndex`, `samplePeriodStartSlot`, `samplePeriodSlots`, `samplePeriodsRevealed`, `lastRevealedEndSlot` |
| milestones | `hasMilestones`, `msFirstThreshold`, `msMinDevThreshold` |
| version 3 (F1, F3, F5, F6, F7) | `rewardsStallSecs` and `rewardsDueSince` (the stall clock; read them through `rewardsStallAt`), `stallAnchorTs` (the notice anchor), `sniperWindowSlots` (F3; nothing on chain acts on it), `devVestStart` (F6), `trialSecs`, `trialState`, `trialEndTs`, `trialEscrowAmount` (F5; read them through `trialStatus`), `heldExpired` (F7; bit i is set when slot i's claim link expired). **All of them are 0 on a vault made by version 2 code, and 0 means the feature is off**, so a version 2 vault reads as a version 3 vault with nothing switched on. `accountedAmount` counts `trialEscrowAmount` as a bucket. |

`listVaults` and `listCoins` scan the chain. A production site should page from the keeper's database (`packages/db`: `coins`, `team_members`, `milestones`, `vault_events`, `reward_epochs`, `reward_claims`, `trades`, `candles_1m`).

## Fee quotes and bounds (pure)

| Export | Purpose |
|---|---|
| `splitFees(fresh, { platformFeeBps, split, teamBps?, reserveCumBps?, trialState?, heldExpired? })` | `FeeSplit`: what the program books for `fresh` quote units: `platform`, `buyback`, `holders`, `creator`, `team[]`, `reserve`, `reserveToBuyback`, `toTrialEscrow`, `creatorRedirected`, `dust`, `booked` (`SplitRules`, `Split`). The last two are version 3's routing of the creator share; left out, the state reads as off and the numbers are version 2's. |
| `effectiveShares(rules)` | each share as basis points of the whole |
| `quoteVolumeSplit(volume, creatorFeeBps, rules)` | creator fees a trade volume produces and how they split |
| `fetchPumpFees(connection, { configProgram, marketCap, payer, quoteMint? })` | `PumpFees`: pump.fun's SCHEDULE rates for a market cap and quote, by simulating its fee program (`FetchPumpFeesParams`; `payer` must be a funded account). A custom pair's own creator rate is not in it: read `curve.creatorFeeBps` / `pool.creatorFeeBps`, or use `getTradeState().fees` for the rates in force. |
| `getFeesInstruction`, `curveMarketCap`, `poolMarketCap`, `totalFeeBps`, `nonLpFeeBps` | inputs and helpers for the above |
| `minOutFloor(tokenRes, quoteRes, spend, feeBps, slippageBps)` | the program's floor for `min_tokens_out` |
| `feeAwareness(fees, coinRate, creatorShareBps, venue)` | `{ feeForFloorBps, capCentiBps }`: the fee the floor assumes and the buyback impact cap in hundredths of a basis point |
| `capCreatorShare(vault)` | the creator share the cap assumes: 10000 while the rules are not locked, the graduated split's when locked and graduated, the larger of the two before |
| `buybackSpendBounds(vault)` | the per-call minimum and maximum spend: 0.001 SOL and the setting for SOL; `seed / 30000` and at least `seed / 3000` for a token quote |
| `curveBuybackPlan(curve, fees, vault)`, `poolBuybackPlan(base, quote, fees, vault, coinRate?)` | `BuybackPlan`: `allowed`, `minSpend`, `minCallSpend`, `available`, `capCentiBps`, `impactCap`, `feeForFloorBps`, `toComplete`, `floor(spend)`, `minTokensOut(spend, slippageBps)` (`BuybackLimits`, `CurveReserves`) |
| `chooseBuybackSpend(plan, rand?)` | a random spend inside the 90% to 100% band the program accepts |
| `curveRemainingCost(curve)` | quote that would complete the curve; the vault never spends that much |
| `validateRules(r)` (`RulesInput`), `validateSplit(s)`, `validateTeam(team)`, `validateLoyalty(l)` (`LoyaltyInput`), `validateMilestones(t)` (`MilestoneTableInput`, `MilestoneInput`), `validateDevLock(cliff, vest)` | the program's limits, as messages (empty = valid) |
| `gradCapOf(curve)`, `milestoneFloors(seed, gradCap)` | the graduation reading of a curve, and the two floors a milestone table must clear at binding |
| `devVested(v, now)`, `devReleasable(v, now)` (`DevLock`), `devMilestoneAllocations(locked, bps[])` | the creator's vesting schedule and each milestone's share of the dev lock |
| `solToLamports`, `lamportsToSol`, `minBig`, `maxBig` | conversions without floating point |

An unlocked vault gets smaller buybacks than a locked one: on the curve 47.5 bps of the reserves per call instead of 50, on a pool tier with a 5 bps protocol fee 2.5 bps instead of up to 25. Locking the rules lifts this.

## Holder rewards and dev-token releases

Leaf = `keccak256(0x00 || keccak256(epoch || index u32 LE || holder || amount u64 LE))`; node = `keccak256(0x01 || min || max)`; an odd node is carried up. A fee epoch's address is `["epoch", vault, id]`, a dev-token epoch's `["dev_epoch", vault, id]`, so a leaf of one can never be claimed in the other.

| Export | Purpose |
|---|---|
| `buildRewardTree(epoch, leaves)` | `RewardTree`: `{ root, proof(i), depth }`; `leaves[i].index` must equal `i` (`RewardLeaf`) |
| `leafHash`, `nodeHash`, `verifyRewardProof(proof, root, leaf)` | the program's verifier |
| `toHex`, `fromHex` | proofs are stored as hex in `reward_claims.proof` |
| `claimRewardInstruction(ctx, { mint, epochId, index, holder, amount, proof, quote?, payer?, createIfMissing? })` | pays one leaf of a fee epoch: lamports for a SOL coin, the quote token otherwise (then `payer` is needed). Anyone may send it; the holder does not sign. |
| `claimDevTokensInstruction(ctx, { mint, epochId, index, holder, amount, proof, payer, createIfMissing? })` | pays one leaf of a dev-token epoch into the holder's coin account |
| `planEpoch(input)` | `EpochPlan`: how a fee epoch is cut from the holder bucket by weight (`EpochPlanInput`, `PlannedLeaf`): at most half the bucket, amounts under the minimum leaf accrue, a holder with no weight forfeits an accrual |
| `planDevShares(total, weights)` | `DevEpochPlan`: a whole tranche of dev tokens by weight, shares under 1/10000 dropped, largest remainders first |
| `computeLoyaltyWeights(window, lookback, boostBps)` | F2: per wallet `HolderWeight` `{ avg, floor, weight }` with `weight = avg x 10000 + floor x boost` |
| `deriveSampleSeed(masterSecret, vault, index)`, `sampleCommitment(seed, vault, index)`, `sampleTargetSlots(seed, startSlot, periodSlots, samples?)` | the sampling schedule: a period's seed, the commitment the program stores, the slots it is sampled at (`SAMPLES_PER_PERIOD` = 8) |
| `encodeSampleFile(balances)`, `decodeSampleFile(body)`, `sampleFileRoot(body)` | a balance sample as published: 40-byte records (wallet, balance u64 LE) sorted by wallet, and its merkle root |
| `canonicalJson(value)`, `epochFileCommitment(text)` | the exact bytes of an epoch file and the keccak256 the epoch account stores as `commitment` |
| `verifyEpochFile(text, { fetchSample, onChain? })` | recomputes an epoch from its published file (`EpochFile`, `EpochFilePeriod`, `EpochFileSample`, `VerifyEpochFileOptions`): sample roots, seeds against commitments, scheduled slots, weights, shares, leaves and the root. Returns `{ ok, problems }`. |

The keeper serves the files at `GET /epoch-files/<mint>/<asset>/<epoch id>.json` and `GET /samples/<mint>/<sample id>.bin`.

To show a holder what they can claim: read `reward_claims` (database) for the wallet, check `isRewardClaimed`, and build `claimRewardInstruction` or `claimDevTokensInstruction` with `createIfMissing: true` when the holder's token account does not exist (the holder pays about 0.002 SOL of rent once; the keeper never does). Claims open at `claimStart` (24 h after posting on a production build) and close at `expiresAt`. Unclaimed quote returns to the holder bucket; unclaimed dev tokens are burned.

## Instruction builders

`Ctx` is `{ connection, programId }`. Each returns a `TransactionInstruction`. Builders that touch the coin's quote token take an optional `quote`; leave it out and they read it from the vault (one RPC call), or pass `vault.quote`. `resolveQuote(ctx, mint, quote?)` is that lookup.

| Who | Builders |
|---|---|
| Launcher (vault authority) | `initVaultInstruction` (`InitVaultParams`, `VaultRules`, `SplitInput`, `TeamMemberInput`, `MilestoneArgsInput`), `devBuyInstruction` (`DevBuyParams`), `cancelDevBuyInstruction`, `updateRulesInstruction`, `raiseBuybackSlippageInstruction`, `closeUnboundVaultInstruction`, and `activateInstruction` (`ActivateParams`) on a custom pair. Version 3: `commitTrialInstruction` and `walkAwayInstruction` (F5), `registerHeldShareInstruction` (F7, which the coin's mint keypair signs too, before the vault exists) |
| Anyone (cranks) | `activateInstruction` (SOL and USDC coins), `collectInstruction`, `collectAmmInstruction`, `syncInstruction`, `unwrapQuoteInstruction` (SOL coins), `sweepInboxLamportsInstruction` (token-quote coins), `noteCompletionInstruction`, `latchGraduationInstruction`, `checkBindingInstruction`, `buybackAndBurnInstruction`, `buybackAndBurnAmmInstruction` (`BuybackParams`), `payTeamMemberInstruction` (`PayTeamMemberParams`), `payPlatformInstruction`, `releaseDevTokensInstruction`, `observeMarketInstruction`, `fireMilestoneInstruction`, `releaseReserveInstruction`, `claimRewardInstruction` (`ClaimRewardParams`), `claimDevTokensInstruction` (`ClaimDevTokensParams`), `expireRewardsEpochInstruction`, `expireDevEpochInstruction`, `applyRewardsAuthorityInstruction`. Version 3: `releaseStalledRewardsInstruction` and `burnStalledDevTokensInstruction` (F1), `settleTrialInstruction` (F5), `expireHeldShareInstruction` (F7) |
| Rewards authority | `postRewardsEpochInstruction` (`PostRewardsEpochParams`), `postDevEpochInstruction` (`PostDevEpochParams`), `commitSamplesInstruction`, `revealSamplesInstruction`, `rollSamplesInstruction`, `abandonSamplesInstruction` (after a grace) |
| Guardian | `cancelRewardsEpochInstruction`, `cancelDevEpochInstruction` (both only before the epoch expires), `abandonSamplesInstruction`, `vetoRewardsAuthorityInstruction`, `setGuardianInstruction` |
| Admin | `updatePlatformInstruction` (`UpdatePlatformParams`, including `allowedQuoteKinds`), `acceptAdminInstruction` (the pending admin) |
| A claim link's own key | `claimHeldShareInstruction` (F7): the key inside the link signs, and nothing else has to |
| Whoever paid a HeldShare's rent | `closeHeldShareInstruction` (F7), once that slot is claimed or expired, or the vault never came to exist |
| Upgrade authority, once | `initializePlatformInstruction` (`InitializePlatformParams`; admin, guardian, treasury, rewards authority and fee are all arguments; only SOL launches are allowed until the admin switches other quotes on) |

Notes:

- `observeMarketInstruction` must be alone in its transaction (compute-budget instructions aside).
- `payTeamMemberInstruction`, `claimRewardInstruction` (token quote) and `claimDevTokensInstruction` take `createIfMissing`. With `false` (the default, and what the keeper sends) they fail with `RecipientAccountMissing` when the recipient has no token account.
- `collectInstruction` on a complete curve sets the graduation latch; `collectAmmInstruction` and `buybackAndBurnAmmInstruction` need the latch.
- `registerHeldShareInstruction` must run BEFORE `init_vault` and in the same transaction: it refuses once the vault exists, which is also why a held share can never be made for a coin that already trades. `buildLaunchTransaction` puts them in that order for you.
- A buyback or a SOL dev buy needs 0.01 SOL spare on the signer: it is lent to the inbox for pump.fun's rent and returned in the same instruction.

Account sets for pump.fun's side, for any quote: `pumpBuyAccounts` (`PumpBuyAccounts`), `collectAccounts` (`CollectAccounts`), `collectAmmAccounts` (`CollectAmmAccounts`), `buybackAmmAccounts` (`BuybackAmmAccounts`), `feeRecipientRemainingAccounts`, `tokenAta`. They are read from the instructions pump.fun's SDK builds where it offers one, and throw if its account layout changes.

## Events

`parseVaultEvents(programId, logs)` returns `VaultEvent[]` (`{ name, index, data }`) with camelCase fields, `bigint` amounts, `PublicKey` keys and nested objects for structs and lists (`VaultEventValue`). `eventDataToJson(data)` makes it JSON-safe (`JsonValue`). `VaultEventName` is a string; the 45 names are in `VAULT_EVENT_NAMES`, read from the IDL itself.

New in version 2: `Graduated`, `CompletionNoted`, `VaultDetached`, `TeamMemberPaid` (replaces `CreatorPaid`), `MarketObserved`, `MilestoneArmed`, `MilestoneConfirmed`, `MilestoneDisarmed` (`reason` 0 below, 1 unwatched, 2 expired), `MilestoneFired`, `ReserveReleased`, `SamplesCommitted`, `SamplesRevealed`, `SamplesAbandoned`, `DevEpochPosted`, `DevTokensClaimed`, `DevEpochExpired`, `DevEpochCancelled`, `RentRefunded`, `InboxLamportsSwept`. Changed: `FeesCollected` (`quoteMint`, `phase` 0 bonding or 1 graduated, `toReserve`, `reserveToBuyback`, `pumpCalled`), `BuybackBurned` (`quoteSpent`, `buybackLeft`, `impactCapCentiBps`), `RewardsEpochPosted` (`totalAmount`, `minLeafAmount`, `commitment`, `weighting`, `asset`), `VaultInitialized` and `RulesUpdated` (`splits`, `team`, loyalty settings, `reserveDeadlineTs`), `VaultActivated` (`quoteMint`, `quoteKind`, `quoteDecimals`, `seed`, `gradCap`, `pumpCreatorFeeBpsAtLaunch`), `DevBuyExecuted` (`holderAllocTokens`, `creatorPortionTokens`), `VaultClosed` (`leftLamports`, `leftQuoteTokens`).

## PDAs, quotes and constants

PDAs of the vault program (program id first): `platformPda`, `vaultPda`, `inboxPda`, `inboxPdaWithBump`, `devLockPda`, `epochPda`, `devEpochPda`, `milestonesPda`, `programDataPda`.

pump.fun's: `bondingCurvePda`, `pumpCreatorVaultPda`, `pumpPoolAuthorityPda`, `canonicalPoolPda(mint, quoteMint?)` (pass the quote mint for a non-SOL coin), `pumpFeeConfigPda`, `pumpGlobalPda`, `pumpEventAuthorityPda`, `ammGlobalConfigPda`, `ammEventAuthorityPda`, `ammCreatorVaultAuthorityPda`, `ammUserVolumeAccumulatorPda`, `boostVaultAuthorityPda`.

Quotes: `QuoteRef`, `QuoteKind`, `SOL_QUOTE`, `USDC_QUOTE`, `quoteControlQuote(mint)`, `pumpCoinQuote(mint)`, `isSolQuote`, `isCustomQuote`, `quoteKindBit`, `QUOTE_KIND_NAMES`, `normalizeQuoteMint`, and the kind numbers `QUOTE_SOL`, `QUOTE_USDC`, `QUOTE_CONTROL`, `QUOTE_PUMP_COIN`.

Constants that mirror `programs/vault/src/constants.rs` (a test fails if they drift): `BPS_DENOMINATOR`, `MAX_PLATFORM_FEE_BPS`, `MAX_BUYBACK_IMPACT_BPS`, `MAX_AMM_BUYBACK_IMPACT_BPS`, `IMPACT_CAP_FEE_DIVISOR`, `MIN_BUYBACK_SLIPPAGE_BPS`, `MAX_BUYBACK_SLIPPAGE_BPS`, `MIN_BUYBACK_INTERVAL_SECS`, `MAX_BUYBACK_INTERVAL_SECS`, `MIN_BUYBACK_MAX_SPEND_LAMPORTS`, `MIN_BUYBACK_SPEND_LAMPORTS`, `MIN_BUYBACK_FILL_BPS`, `MAX_DEV_LOCK_SECS`, `MAX_REWARD_LEAVES`, `MAX_PROOF_LEN`, `MAX_CLAIM_WINDOW_SECS`, `MAX_EPOCH_BUCKET_BPS`, `RENT_CUSHION_LAMPORTS`, `CUSTOM_PAIR_RENT_PREPAY_LAMPORTS`, `SEED_MAX_SPEND_DIVISOR`, `SEED_MIN_SPEND_DIVISOR`, `MAX_TEAM`, `MAX_MILESTONES`, `MAX_DEV_RELEASE_BPS`, `FIXED_SUPPLY`, `MAX_BAD_DIVISOR`, `MIN_LOYALTY_LOOKBACK_SECS`, `MAX_LOYALTY_LOOKBACK_SECS`, `MIN_ELIGIBLE_BALANCE_FLOOR`, `MIN_ELIGIBLE_BALANCE_CEIL`, `DEV_MIN_LEAF_DIVISOR`, `MAX_DEV_LEAVES`, `MAX_RESERVE_DEADLINE_SECS`, `MAX_SAMPLE_PERIOD_SLOTS`, and the production time locks `MIN_CLAIM_WINDOW_SECS`, `REWARDS_CLAIM_DELAY_SECS`, `REWARDS_AUTHORITY_TIMELOCK_SECS`, `LATCH_FALLBACK_SECS`, `MILESTONE_INTERVAL_SECS`, `MILESTONE_PAIR_MIN_SLOTS`, `MILESTONE_REARM_COOLDOWN_SECS`, `MIN_CONFIRM_SECS`, `MIN_CONFIRM_SECS_DEV`, `MAX_CONFIRM_SECS`, `MAX_SAMPLE_AGE_SLOTS`, `MIN_SAMPLE_PERIOD_SLOTS`, `MIN_RESERVE_DEADLINE_SECS` (a test build of the program uses seconds and a few slots).

Others: `PUMP_PROGRAM_ID`, `PUMP_AMM_PROGRAM_ID`, `PUMP_FEE_PROGRAM_ID`, `WSOL_MINT`, `USDC_MINT`, `BPF_UPGRADEABLE_LOADER_ID`, `INBOX_RESERVE_LAMPORTS`, `TOKEN_ACCOUNT_RENT_LAMPORTS`, `CURVE_MARKET_CAP_SUPPLY`, `LAMPORTS_PER_SOL`, `MAX_TRANSACTION_BYTES`, `SAMPLES_PER_PERIOD`, `DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS`, `DEFAULT_BUYBACK_MIN_INTERVAL_SECS`, `DEFAULT_BUYBACK_MAX_SLIPPAGE_BPS`, `DEFAULT_CURVE_SLIPPAGE_BPS`, `DEFAULT_POOL_SLIPPAGE_BPS`, `MIN_TRADE_SLIPPAGE_BPS`, `MAX_TRADE_SLIPPAGE_BPS`, `HIGH_TRADE_SLIPPAGE_BPS`, `BURN_ADDRESSES`.

pump.fun's first-block fee (unchanged from version 1): `getBlock0Tax`, `decodeBlock0TaxBps`, `decodeCurveBlock0`, `block0Applies`, `block0AppliesAtLaunch`, `block0BuyFees`, `describeBlock0`, `GLOBAL_BLOCK0_TAX_OFFSET`, `CURVE_CREATED_AT_SLOT_OFFSET`, `CURVE_TAX_EXEMPT_CREATOR_OFFSET`, `MAX_BLOCK0_TAX_BPS`, with the types `Block0Tax`, `CurveBlock0`, `Block0AppliesParams`, `Block0AtLaunchParams`, `Block0BuyParams`, `Block0BuySide`, `Block0BuyFees`, `Block0Description`.

## Version 3: the new rules

Version 3 adds five options to a launch and nine instructions to the program. **Every one of them is off unless the launch asks for it**, and with all of them off a launch is byte for byte the one version 2 sent, apart from four appended arguments that encode as zero. The `extras` block of `LaunchPlan` is what a review screen should show and digest.

| Option | `BuildLaunchParams` | What it does |
|---|---|---|
| F1 the holder-reward fallback | `rules.rewardsStallSeconds` | After this long with the holder bucket unpaid, anyone may move it to buy and burn (`releaseStalledRewardsInstruction`) and burn a stalled dev tranche (`burnStalledDevTokensInstruction`). 0 (the default) is off; otherwise `MIN_REWARDS_STALL_SECS` to `MAX_REWARDS_STALL_SECS` (14 to 365 days). The creator may still change it while the vault is unlocked, and every change restarts the clock. |
| F3 the early-buy window | `earlyRule: { windowSlots }` | Coins bought in the first N slots after the create never count for rewards, and only coins a wallet bought itself after that do. 1 to `MAX_SNIPER_WINDOW_SLOTS` (150). The program records the number and nothing else: the rule is applied by whoever posts the rounds. |
| F5 the creator holds its share first | `trial: { seconds }` | The creator's fee share waits in the vault for this long (`MIN_TRIAL_SECS` to `MAX_TRIAL_SECS`, 3 to 90 days), then there are `TRIAL_COMMIT_WINDOW_SECS` (14 days) to collect it (`commitTrialInstruction`) or give it up (`walkAwayInstruction`); miss them and it goes to buy and burn and the rules lock (`settleTrialInstruction`). SOL and USDC coins with a creator share and no dev-token milestones only. The clock starts at binding, which is in the launch transaction, so a launch with a hold is never split in two. |
| F6 vesting from graduation | `devBuy.vestStart: "graduation"` | The dev lock's cliff and vesting clock starts at the graduation latch instead of at the dev buy. Needs a dev buy and cliff plus vesting of at least `MIN_GRAD_VEST_SECS` (7 days). Nothing vests at all until the coin graduates. |
| F7 claim-link team shares | a `team` row `{ held: { claimKey, deadline }, bps }` | That slot's share waits in the vault at its own `heldSharePda` address until the claim link points it at a wallet (`claimHeldShareInstruction`), with a deadline `MIN_HELD_DEADLINE_SECS` to `MAX_HELD_DEADLINE_SECS` (30 to 730 days) away. After the deadline anyone may close it off (`expireHeldShareInstruction`) and the share books to buy and burn from then on. |

### F7: claim keys and claim links (`held.ts`)

```ts
const key = newClaimKey();                                  // random, one per row
const link = claimLink(site, mint, slot, key);              // <site>/coins/<mint>#claim-<slot>-<secret>
// ... later, in the browser the link opened:
const f = parseClaimFragment(location.hash);                // { slot, secret } | null
const signer = claimKeyFromSecret(f.secret);                // signs claim_held_share
```

| Export | What it is |
|---|---|
| `newClaimKey()` | a fresh random `Keypair` from `crypto.getRandomValues`. Never derived from a wallet signature: one leaked signature would otherwise open every slot of a coin, and some wallets do not sign the same message twice the same way. |
| `claimSecret(key)` | the key's 32-byte seed in base58. This is the whole secret. |
| `claimKeyFromSecret(secret)` | the signer back from that text; throws on anything that is not a 32-byte base58 seed. |
| `claimLink(site, mint, slot, secret)` | the link. The secret sits after the `#`, which browsers never send to a server. This string is the only copy: show it once, say so, and store nothing. |
| `parseClaimFragment(hash)` (`ClaimFragment`), `CLAIM_FRAGMENT_PREFIX` | reads `#claim-<slot>-<secret>` out of a fragment or a whole link; null for anything else, a mistyped secret included. |
| `validateHeldShare(input, now)` (`HeldShareInput`) | the checks `register_held_share` makes, before anything is signed: slot 0 to 7, a real claim key, deadline 30 to 730 days out. |
| `heldSharePda(programId, mint, slot)`, `heldSharePdaWithBump` | the address a held slot waits on: `["held", mint, [slot]]`, canonical bump. `HELD_SEED` is the seed. |
| `getHeldShare`, `getHeldShares`, `decodeHeldShare` (`HeldShareState`) | reading them back. `HELD_SHARE_SIZE` is 260 bytes, `HELD_KIND_LINK` the only kind, `HELD_STATUS` the status byte (0 open, 2 claimed, 3 expired; 1 is deliberately unused). |

### The version 3 readings (`math.ts`)

| Export | What it answers |
|---|---|
| `rewardsStallFloor(vault)` | how much the holder bucket must hold before the stall clock runs at all: `REWARDS_STALL_FLOOR_LAMPORTS` for a SOL coin, `seed / REWARDS_STALL_FLOOR_SEED_DIVISOR` (never 0) for a token quote. Dust can never open the fallback. |
| `rewardsStallAt(vault)` | the unix second from which anyone may release the bucket, or null when nobody can. The clock is `rewardsDueSince` alone, so a claim never moves it. |
| `stallResetByRound(bucketBefore, amount)` | whether a reward round restarts that clock: only one taking at least `1 / STALL_RESET_DIVISOR` of the bucket does. |
| `devStallAt(vault, tranche)` | the same for a fired dev tranche, counted from the latest of the firing, the last dev round and `stallAnchorTs` (the notice anchor), so a cancelled round can never be burned in the same breath. |
| `trialStatus(vault, now)` (`TrialStatus`) | where a hold stands: `off`, `not-started`, `running`, `commit-window`, `committed`, `walked`, `lapsed-unsettled` (the window closed and nothing has settled it yet) or `lapsed`. `destination` is always `buyback`. `TRIAL_STATE` is the state byte and `FORFEIT_REASON` the one in `TrialForfeited`. |
| `devClockStart(lock)`, `devLockStatus(lock, now)` (`DevLockStatus`) | when the dev lock's clock starts (null while it has not), and the phase: `none`, `waiting-graduation`, `cliff`, `unlocking`, `done`. `DEV_VEST_START` is the mode byte. One function so the site and the keeper never disagree. |
| `validateRules`, `validateRewardsStall`, `validateEarlyRule`, `validateTrial`, `validateDevLock`, `validateTeam` | the program's own checks, before anything is signed. `splitFees` and `effectiveShares` take the hold's state and `heldExpired` and route the creator share exactly as `allocate` does, down to the rounding. |
| `LAUNCH_SLOT_SPAN`, `SNIPER_DISPLAY_SLOTS` | the slot the create lands in, and the fixed first-slots window the holders figures show on every coin, rule or no rule. |

`TeamMemberInput` is now `{ wallet, bps } | { held: HeldClaimInput, bps }`; `isHeldTeamMember(row)` tells them apart and `teamWalletOf(programId, mint, row, index)` gives the address a row carries on the wire. `RegisterHeldShareParams` is `registerHeldShareInstruction`'s own.

### Reward-round files (`epoch-file.ts`)

The published inputs of a round are one settled type, so the planner, the verifier and the keeper cannot drift: `EpochFile` with `version: 1 | 2`, `EpochFileSample`, `EpochFilePeriod`, `EpochFileWeight`, `EpochFileEarly` (version 2: the early rule as it was applied, and how far the trade history reached), `EpochFileReset` (what emptied the bucket since the last round), `EPOCH_FILE_VERSIONS`, `isEpochFileV2(file)` and `epochFileVersion(value)`, which returns null for a version this build does not know, so a caller refuses the file rather than guessing.

### Events

`VAULT_V3_EVENT_NAMES` is the ten names version 3 adds: `StalledRewardsReleased`, `StalledDevTokensBurned`, `TrialStarted`, `TrialCommitted`, `TrialForfeited`, `DevVestingStarted`, `HeldShareRegistered`, `HeldShareClaimed`, `HeldShareExpired`, `HeldShareClosed`. `FeesCollected` gains `toTrialEscrow` and `creatorRedirected`, and `feesCollectedIdentity(data)` checks the identity the program keeps: `amount` is exactly the sum of the eight parts, `dust` apart. `VaultInitialized` gains `rewardsStallSecs`, `sniperWindowSlots`, `devVestStart` and `trialSecs`; `RulesUpdated` gains `rewardsStallSecs`; `DevBuyExecuted` gains `vestStart`.

### What a version 2 caller has to change

Nothing, unless it touches one of these. Every addition is optional and every default is version 2's behaviour.

| Changed | Why |
|---|---|
| `TeamMemberInput` is `{ wallet, bps } \| { held: HeldClaimInput, bps }` | a team row can now be a held slot. `{ wallet, bps }` still compiles; code that reads `.wallet` off a row without narrowing does not. Use `isHeldTeamMember` or `teamWalletOf`. |
| `FeeSplit` gains `toTrialEscrow` and `creatorRedirected`; `effectiveShares` gains `heldBps` | the creator share has somewhere else to go. Both read 0 on a vault with no hold and no expired slot. |
| `LaunchPlan` gains `extras`; `LaunchCost` gains `heldShareRent` | the version 3 options as sent, for a review screen's digest, and the HeldShare rent as its own line. |
| `validateDevLock(cliff, vesting, { vestStart?, hasDevBuy? })` | a third, optional argument for F6's floor. |
| `validateTeam` rows are `{ wallet?, held?, bps }` | a held row carries no wallet. |
| `EpochFile.version` is `1 \| 2`, and the epoch-file types come from `epoch-file.ts` | one settled shape for the planner, the verifier and the keeper. Version 1 files are unchanged. |
| `VaultState` gains ten fields | all 0 on a version 2 vault; `accountedAmount` now counts `trialEscrowAmount`. |

## Cranks anyone can send (F1)

`crank.ts` reads a coin's vault and says what it needs done now. It never signs or sends, and it never returns an action that needs a signer other than the wallet named as `cranker`.

| Export | Purpose |
|---|---|
| `planCranks(connection, PlanCranksOptions)` | `CrankAction[]`: what the vault needs done now, for any wallet, in send order. `onSkip(kind, reason)` reports a part of the plan that could not be worked out; the rest carries on. |
| `CRANK_KINDS`, `CrankKind` | the 23 kinds, in send order |
| `CrankThresholds`, `DEFAULT_CRANK_THRESHOLDS` | the smallest collect and payout worth a transaction, the buyback slippage, claims per plan and the divisor for token quotes (the keeper's own defaults) |
| `CrankTimelocks`, `DEFAULT_CRANK_TIMELOCKS` | the production waits. On a test build of the program pass that build's own, or `settle_trial`, re-arming and the fallback latch are offered far later than the build allows. |
| `buildCrankTransaction(connection, { payer, action, priorityFeeMicroLamports?, recentBlockhash? })` | an unsigned v0 transaction for one action |
| `simulateCrank(connection, tx, payer, programId?)` | `{ ok, payerDelta, events, error }`: what the send would cost the sender, before a wallet opens. Event names are decoded only when `programId` is given. The sender pays one-off account rents on a coin's first collect, first buyback and migrate; this is where that figure comes from. |
| `EpochFileSource`, `httpEpochFiles(baseUrl)` | where published round files come from: `GET <base>/epoch-files/<mint>/<asset>/<epoch id>.json`. A mirror that wraps the file as `{ ..., body }` is unwrapped. |
| `claimsFromEpochFile(text, epoch)` | `EpochClaim[]` with proofs, only from the file the epoch account commits to and only if its leaves give the on-chain root |
| `decideCollectCranks(CollectRulesInput)` | `CollectDecision[]` from `CollectSimulation` results: the collect, latch and fallback rules as one pure function, so a keeper applies the same rule. `latch_graduation` is never offered while a simulated `collect` succeeds or the curve has a parked fee. |
| `collectAmmFallbackInstructions(ctx, { mint, cranker, quote })` | pump.fun's documented single-creator route as one transaction: the PumpSwap sweep, `collect_coin_creator_fee` into the inbox's quote account, then `unwrapQuoteInstruction` or `syncInstruction`. Offered only when `collect_amm` fails simulation inside PumpSwap and the pool still names the inbox. |

## What a coin's rules say (F2)

`disclosure.ts` turns a vault, the platform account and the program's upgrade key into codes and values. It holds no sentences: the caller owns the wording.

| Export | Purpose |
|---|---|
| `buildDisclosure(DisclosureInput)` | `Disclosure` (`{ state, locked, facts, keys, ... }`), pure. `DisclosureVault`, `DisclosurePlatform` and `DisclosureHeldShare` are the fields it reads, so database rows will do. `preview` says whether the money is test money; `trialCommitWindowSecs` is for a test build. |
| `getDisclosure(connection, GetDisclosureOptions)` | the same from the chain alone; null when the mint has no vault of this program |
| `Fact`, `FactCode`, `FactValue`, `FactGroup`, `FACT_CODES`, `FACT_GROUPS` | one fact is `{ group, code, values }`; the lists let a caller prove it has a sentence per code |
| `PERMANENT_CODES` | the codes that say "locked for good". They are emitted only on a locked, bound vault with no hold pending and no held share open. |
| `OFFCHAIN_CODES`, `KEEPER_SILENT_SECS` | the codes that rest on our operator and not on the program, and how long the keeper may be quiet before the panel says so |
| `KeyRow`, `KeyRole`, `KeyKind`, `KEY_ROLES`, `classifyKeys(connection, keys)` | who holds which key and what kind of account is behind it |
| `PlatformRole`, `PLATFORM_ROLES`, `ROLE_INSTRUCTIONS`, `RoleInstruction`, `RoleClause`, `roleClauses(role)` | every instruction a platform key can sign, mapped to a clause; a test walks the IDL against it |
| `LAUNCHER_INSTRUCTIONS` | the instructions only the coin's launcher can sign |
| `decodeProgramData(data)`, `getProgramUpgradeAuthority(connection, programId)` | the program's upgrade key and last deploy slot; `undefined` when it cannot be read, which is never shown as immutable |
| `diffDisclosure(a, b)` | `DisclosureDifference[]` between two reads, for a "the chain says otherwise" line |

## The first slots of a coin (F3)

`early.ts` reads who bought in a coin's first slots and applies the early rule: coins bought inside the window, and coins that reach a wallet by transfer, do not count toward holder rewards. There is no list of wallets and no following of coins. Verifying a window needs a node that still serves the coin's first transactions.

| Export | Purpose |
|---|---|
| `createdSlotOf(connection, mint, { source? })` | `CreatedSlot` `{ slot, source }` with `CreatedSlotSource` `"curve" \| "create-transaction"`: the curve's field when it is above 0, else the slot of the oldest successful transaction the mint itself signed. `EarlyConnection` is the part of a connection it needs. |
| `earlyWindowLastSlot(createdSlot, slots)`, `earlyExemptOwners(programId, mint, quoteMint?)` | the window's last slot, and the owners that are never listed (the curve, the pool, our own accounts) |
| `tokenDeltas(tx, mint)`, `collectEarlyBuyers(txs, CollectEarlyOptions)` | per owner balance change of one transaction, and the `EarlyBuyer` rows of a window from its transactions |
| `fetchEarlyBuyers(connection, FetchEarlyOptions)` | pages the curve's and the pool's signatures back to the creation slot. Throws past `EARLY_MAX_SIGNATURES` and never returns part of a window. |
| `buildEarlyFile(BuildEarlyFileInput)`, `EarlyFile` | `{ file, body, commitment }`: the published window file, with per-buyer fills by slot offset |
| `verifyEarlyFile(text, VerifyEarlyFileOptions)` | `{ ok, problems }`: self-consistency, and with a connection the window is read again and compared wallet by wallet |
| `earlyBuyersFromFile(file)`, `earlyTokensWithin(buyer, slots)`, `earlyCoinsOf(file, wallet)` | buyers back out of a file, a buyer's coins inside a shorter window, and one wallet's coins inside the coin's own window |
| `countableBalance(balance, boughtAfter, soldAfter)` | `min(balance, max(0, bought - sold))` with `CountedBuys` `{ bought, sold }` taken after the window |
| `applyEarlyRule(samples, counted)`, `computeEarlyWeights(window, lookback, boostBps, counted)` | the rule over a round's samples and the `EarlyWeight` per wallet `{ avg, countable, floor, weight }`; one function for the keeper and the verifier |
| `fetchCountedBuys(connection, mint, wallet, lastSlot, { throughSlot? })` | `CountedBuysRead`: one wallet's own check from the chain |
| `holderBreakdown(rows, HolderBreakdownInput)` | `HolderBreakdown`: the figures behind a coin's holders section |

`verifyEpochFile` reads versions 1 and 2. On a version 2 file it recomputes weights from `countable`. Optional inputs: `countedBuys` (recomputes every `countable` and finds a wallet let in or left out), `onChain.sniperWindowSlots` (a round that ignores or changes the coin's window is refused), and `connection` with `programId` (a `resets` marker is accepted only when that transaction holds a `StalledRewardsReleased` event of this program for this mint).

## pump.fun compatibility (P0)

pump.fun is somebody else's program and it changes. Everything in this section
exists so a change shows up as a sentence instead of a silent wrong number.

**The vendored official IDLs are the only source for pump.fun's layouts, error
numbers and discriminators.** They live in `idl/pump/` with the docs commit and
the day they were read in `idl/pump/SOURCE.json`; `src/generated/pump-layout.ts`
is generated from them. The on-chain Anchor IDL accounts of pump.fun's programs
are stale on every cluster and are never read.

| Export | What it is |
|---|---|
| `PUMP_LAYOUT` | Size and the byte offsets this code reads, per account: `global`, `bondingCurve`, `pool`, `ammGlobalConfig`. Numbers of the vendored IDL, not a claim about a live cluster. |
| `PUMP_FIELDS` | Every field of those four accounts by its IDL name, as `PumpField` (`offset`, `size`). |
| `PUMP_ERRORS`, `PUMP_AMM_ERRORS`, `PUMP_FEES_ERRORS` | Error number to name, per program. The same number means a different thing on each. |
| `PUMP_DISCRIMINATORS` | The 8-byte discriminators of the instructions, events and accounts this code base uses, and `cpi`: the instructions the vault program calls itself. |
| `PUMP_IDL_SOURCE`, `PUMP_IDL_ADDRESSES` | Where the vendored IDLs came from (repository, commit, `fetchedAt`), and the program addresses they carry. |
| `VAULT_ERRORS` | The vault program's own error numbers and names, read from its IDL. |

### Does this cluster still match? `checkPumpCompat`

```ts
import { checkPumpCompat, pumpCompatSummary } from "@bop/sdk";

const report = await checkPumpCompat(connection, { mint: anyCoinOfThisCluster });
if (!report.ok) show("Paused. pump.fun's program on this network does not match what this site was built for.");
```

Read-only: it reads accounts, and never signs, sends or simulates.
`CheckPumpCompatOptions`: `mint` (any coin of that cluster, so a bonding curve
can be measured), `genesisHash` (skips one round trip), `hashPrograms` (reads
and hashes each program's whole executable; off by default, the hourly keeper
check turns it on). `pumpCompatKeys(mint?)` lists the accounts it reads, for a
caller that batches its own.

`PumpCompatReport`:

- `ok` is false only when a program is missing or not executable, the fee
  config or PumpSwap's global config is missing, an account is shorter than the
  last offset a path in use reads, or a recorded capability says an instruction
  the vault calls is absent here. That, and only that, pauses launching and trading.
- `caps` (`PumpCaps`, each `PumpCapState` = `true`, `false` or `null` for "nobody
  measured it"): `block0Tax`, `createdAtSlot`, `v3Trades`, `sweeps`, `usdc`. A
  field past the end of an account reads as 0 and turns its capability off; that
  is not a problem by itself. `usdc` is false where that cluster's Global does
  not list the USDC mint this SDK pins, and then USDC launches stay hidden.
- `warnings` and `upstreamChanged`: an account LONGER than the vendored IDL
  describes means pump.fun has added fields. A note and a chip, never a pause.
- `configFingerprint`: a hash of the settings pump.fun can change without a
  deploy (the first-slot fee rate, the create flag, PumpSwap's disable flags and
  the fee config account). A change is a note, not a pause.
- `programs` (`PumpProgramStatus`): `id`, `executable`, `lastDeploySlot` (from an
  upgradeable program's ProgramData), `dataHash` (with `hashPrograms`).
- `cluster`: `genesisHash`, `label`, `globalSize`, `feeConfigFound`,
  `ammGlobalConfigFound`, `curveSize`.
- `pumpCompatSummary(report)` is one line for a log or a status row.
- `VAULT_CPI_INSTRUCTIONS` is the list of pump.fun instructions the vault calls
  itself, taken from the vendored IDLs.

Which instructions a cluster's build actually has cannot be read from an
account. `PUMP_CAPS` (rows of `PumpClusterCaps`, looked up with
`pumpCapsFor(genesisHash)`, compared against `PUMP_CAPS_IDL_COMMIT`) holds what a
read-only survey of a cluster measured. **It is empty: that survey needs the
owner's approval and has not been run**, so every recorded capability is `null`,
unknown, and no cluster is reported as able or unable to do anything nobody
measured.

### Why a trade failed: `explainTradeError` and friends

```ts
import { explainTradeError, tradeFailureOf, decodePumpError } from "@bop/sdk";

show(explainTradeError(simulation.logs, "pool"));          // one fixed sentence
const failure = tradeFailureOf(simulation.logs, "pool");   // map it to your own copy instead
```

| Export | What it does |
|---|---|
| `decodePumpError(logsOrMessage, { vaultProgramId? })` | `PumpError`: `program` (`PumpProgramName`: `"pump"`, `"pumpswap"`, `"pumpfees"`, `"vault"`, `"other"`), `code`, `name`. The failing program is read from the logs first, then the number is looked up in that program's own table, so no two programs' errors are ever mixed up. The innermost failing frame is the real reason. Only pump.fun's three programs and the vault program id you pass are accepted, so another program in the same transaction cannot make a sentence appear. |
| `pumpErrorName(program, code)` | the name that program's IDL gives a number |
| `classifyTradeError(error, venue?)` | `TradeFailure`: `"slippage"`, `"curve-complete"`, `"wallet-short"`, `"paused-buy"`, `"paused-sell"`, `"coin-type"`, `"first-slot-route"`, `"amount-too-big"`, `"unknown"` |
| `tradeFailureOf(logsOrMessage, venue?)` | the class, with a short balance reported by the system or token program folded into `"wallet-short"` |
| `explainTradeError(logsOrMessage, venue?)` | one plain sentence, from `TRADE_FAILURE_SENTENCES` |
| `TRADE_FAILURE_SENTENCES` | the sentence per class. No price, no time, no promise. The site may map `TradeFailure` to its own copy. |

### pump.fun's first-slot fee in a quote

`getTradeState` reads pump.fun's first-slot fee ("block 0 tax") from the same
bytes it already fetches, so there is no extra round trip unless a rate is
actually set. `TradeState.block0` is `TradeBlock0 | null`: `bps`,
`createdAtSlot`, `exemptCreator`, `applies`. While `applies` is true the rate is
inside `fees.protocolBps` and inside every quote made from that state, and
`BuyQuote.feeBlock0` / `SellQuote.feeBlock0` say how much of the protocol fee it
is. `TradeStateOptions.assumeCreationSlot` quotes as if the read slot were the
coin's creation slot, for a trade built into the launch transaction itself.

`withBlock0(feeConfig, global, bps)` makes the copies of pump.fun's fee config
(`Block0FeeConfig`) and Global (`Block0Global`) that carry the rate: it raises
the protocol rate of every tier and the fallback rate, and nothing else. Quotes
then go through pump.fun's own code instead of re-implementing its rounding.
Checked against a measured 500 bps buy on the local snapshot.

### Fees waiting at pump.fun

```ts
import { getPendingCreatorFees } from "@bop/sdk";
const waiting = await getPendingCreatorFees(connection, programId, mint);
```

`PendingCreatorFees`: `onCurve`, `inPool`, `inPumpCreatorVault`,
`inAmmCreatorVault`, `unbookedOnInbox` and `total`, in quote units. Anyone can
run the next `collect` / `collect_amm`, and then the vault splits them by the
coin's rules; this is not a promise about when that happens. `CurveState` carries
`creatorFeeWaiting`, `protocolFeesWaiting` and `createdAtSlot`, `PoolState`
carries `creatorFeesWaiting` and `protocolFeesWaiting` (0 on an account too short
to hold the field). `pendingCreatorFeesFrom(parts)` is the same sum over accounts
a caller has already read, and `listCoins` reports `pendingCreatorFees` next to
`unbookedAmount`. After pump.fun redirects a coin's creator, `onCurve` and
`inPool` go to 0 and the two creator vaults keep counting, because the drain
calls still bring those in.

### Limits a launch has to respect

| Export | Limit |
|---|---|
| `PUMP_NAME_MAX_BYTES`, `PUMP_SYMBOL_MAX_BYTES`, `PUMP_URI_MAX_BYTES` | 32, 13 and 200 UTF-8 bytes. One emoji takes four. |
| `validateCoinText({ name, symbol, uri })` | a `CoinTextProblem` per value that is too long (`field`, `bytes`, `max`); `coinTextProblemMessage(problem)` words it. `buildLaunchTransaction` refuses before it builds anything. |
| `maxDevBuy(resolvedQuote, feeBps)` | the largest dev buy that still leaves the bonding curve open. `buy_exact_quote_in_v3` spends the whole budget and completes the curve past its end, and the program refuses a dev buy that would do that (`DevBuyCompletesCurve`), so `quoteDevBuy` throws above this and reports it as `maxAmount`. |
| `CURVE_FEE_SUPPLY` | the fixed 1e15 supply pump.fun keys a curve's fee tier on. Burns never move the tier. |

## Types

Launch: `BuildLaunchParams`, `LaunchQuote`, `LaunchRules`, `LaunchSplit`, `LaunchBuybackLimits`, `LaunchDevBuy`, `LaunchLoyalty`, `LaunchMilestone`, `LaunchMilestones`, `LaunchPlan`, `LaunchTransaction`, `LaunchCost`, `CreatorFeeLimits`, `ResolvedLaunchQuote`, `UnsignedTransactionParams`.

State: `VaultState`, `SplitState`, `TeamMemberState`, `HeldShareState`, `PlatformState`, `RewardEpochState`, `EpochAsset`, `MilestonesState`, `MilestoneState`, `MarketObservation`, `CoinMarket`, `Venue`, `CoinListing`, `CoinMetadata`, `CurveState`, `PoolState`, `ListVaultsOptions`, `ProgramRef`, `QuoteRef`, `QuoteKind`.

Instructions: `Ctx`, `VaultRules`, `SplitInput`, `TeamMemberInput`, `HeldClaimInput`, `RegisterHeldShareParams`, `MilestoneArgsInput`, `InitVaultParams`, `InitializePlatformParams`, `UpdatePlatformParams`, `ActivateParams`, `DevBuyParams`, `BuybackParams`, `PayTeamMemberParams`, `PostRewardsEpochParams`, `PostDevEpochParams`, `ClaimRewardParams`, `ClaimDevTokensParams`.

Arithmetic: `Split`, `SplitRules`, `FeeSplit`, `RulesInput`, `LoyaltyInput`, `MilestoneInput`, `MilestoneTableInput`, `PumpFees`, `FetchPumpFeesParams`, `CurveReserves`, `BuybackLimits`, `BuybackPlan`, `DevLock`, `DevLockStatus`, `TrialStatus`.

Rewards: `RewardLeaf`, `RewardTree`, `EpochPlanInput`, `EpochPlan`, `PlannedLeaf`, `DevEpochPlan`, `HolderWeight`, `VerifyEpochFileOptions`, and, from `epoch-file.ts`, `EpochFile`, `EpochFilePeriod`, `EpochFileSample`, `EpochFileWeight`, `EpochFileEarly`, `EpochFileReset`.

Trading: `TradeState`, `TradeStateOptions`, `TradeBlock0`, `TradeFees`, `TradeQuoteBase`, `BuyQuote`, `SellQuote`, `BuildTradeParams`, `BuiltTrade`, `CurveProgress`, `MarketCap`, `GraduationStatus`, `TopHolders`, `TopHolder`, `HolderLabel`, `TradeRecord`, `ParseTradeFilter`, `FetchTradesResult`.

pump.fun compatibility: `PumpError`, `PumpProgramName`, `TradeFailure`, `PumpCompatReport`, `CheckPumpCompatOptions`, `PumpCaps`, `PumpCapState`, `PumpProgramStatus`, `PumpClusterCaps`, `PumpField`, `PendingCreatorFees`, `CoinTextProblem`, `Block0FeeConfig`, `Block0Global`.

F7 links: `ClaimFragment`, `HeldShareInput`.

Events and program: `VaultEvent`, `VaultEventName`, `VaultEventValue`, `JsonValue`, `BopVault`, `BopVaultProgram`, `RawVaultAccount`, `RawPlatformAccount`, `RawRewardEpochAccount`, `RawMilestonesAccount`, `RawHeldShareAccount`, `RawRulesArgs`, `RawInitVaultArgs`, `RawVaultEvents`, `PumpBuyAccounts`, `CollectAccounts`, `CollectAmmAccounts`, `BuybackAmmAccounts`.
