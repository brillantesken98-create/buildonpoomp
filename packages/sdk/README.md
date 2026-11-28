# @bop/sdk

TypeScript client for the `bop_vault` program: launch transactions, vault state, listings, fee quotes, the holder-rewards merkle tree and one builder per instruction. ESM, strict types, no Node-only APIs in the entry (it bundles for the browser with nothing left external; about 2.8 MB unminified, mostly pump.fun's own SDKs).

The RPC endpoint and the vault program id are always passed in. Nothing here defaults to a cluster. pump.fun's three program ids are constants because the vault program has them compiled in.

Everything builds instructions or unsigned transactions. Nothing in this package signs or sends.

## Use it from another package

```sh
cd packages/sdk && npm ci && npm run build      # writes dist/
```

In the consumer (`apps/web`, `apps/keeper`): depend on `"@bop/sdk": "file:../../packages/sdk"` and put `install-links=true` in that package's `.npmrc`, so npm installs a copy with one shared `@solana/web3.js`. After changing the SDK, rebuild it and reinstall the copy (`rm -rf node_modules/@bop/sdk && npm install`).

| Script | What it does |
|---|---|
| `npm run build` | regenerate `src/generated` from `idl/`, compile to `dist/` |
| `npm run typecheck` | `tsc --noEmit` over `src` and `test` |
| `npm test` | build, then the unit tests (29) |

The typed client is generated from `idl/bop_vault.json` and `idl/bop_vault.ts`, which `scripts/test-vault.sh` copies from `target/` after `anchor build`.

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
  rules: { buybackBurnBps: 6000, holderRewardsBps: 2500, creatorPayoutBps: 1500, locked: true },
  creatorPayoutWallet,
  devBuy: { solAmount: "0.5", slippageBps: 500, cliffSeconds: 30 * 86400, vestSeconds: 180 * 86400 },
  lookupTables: [table],
});

for (const t of plan.transactions) {                               // in order, confirm each
  if (t.label === "launch") t.transaction.sign([mint]);            // the mint keypair signs the first one
  const signed = await wallet.signTransaction(t.transaction);
  await connection.sendRawTransaction(signed.serialize());
}
```

What to know:

- **One transaction or two.** Without a dev buy the launch is always one transaction. With a dev buy it is one only when `lookupTables` holds the platform table (1041 bytes in the end-to-end test); otherwise it is split into `launch` then `dev-buy`, and `plan.atomic` is `false`. In the split case someone can buy between the two, and a dev buy that then misses its slippage bound fails. Rebuild it with `buildDevBuyTransaction`, or refund the deposit with `cancelDevBuyInstruction`.
- **The lookup table** is made once per cluster: `getLaunchLookupAddresses` gives its contents (16 addresses today), `lookupTableInstructions` the instructions.
- **`mayhemMode: true` throws.** The vault refuses mayhem-mode coins, so such a coin could never be activated.
- **Platform fee.** `maxPlatformFeeBps` defaults to the fee in force when the transaction is built. If the admin raises it before the transaction lands, the launch fails instead of accepting the higher fee.
- **Vesting.** On-chain, nothing is released until `cliffSeconds` after the buy; the tokens then release linearly over `vestSeconds`. Everything is out at buy time + cliff + vest, not at buy time + vest.
- **Buyback limits** default to 0.25 SOL per call, 60 s between calls and 300 bps slippage. Pass `buyback` to change them. Once `locked`, only the slippage can change, and only upward.
- **A vault is inactive** until the program has checked the coin (`VaultState.active`). A dev buy activates it; otherwise anyone can send `activateInstruction`, and the keeper does.

`LaunchPlan`: `transactions` (`{ label, transaction, signers, bytes }[]`), `atomic`, `mint`, `vault`, `inbox`, `bondingCurve`, `platformFeeBps`, `maxPlatformFeeBps`, `devBuy` (`{ lamports, minTokensOut, expectedTokensBeforeFees }` or `null`), `recentBlockhash`, `lastValidBlockHeight`.

Other launch exports:

| Export | Purpose |
|---|---|
| `buildDevBuyTransaction(p)` | the dev buy alone, unsigned |
| `buildUnsignedTransaction(p)` | wrap any instructions in an unsigned v0 transaction; throws above 1232 bytes |
| `quoteDevBuy(connection, { lamports, slippageBps, payer })` | `minTokensOut` for a dev buy on a fresh curve |
| `estimateLaunchCost(connection, { programId, devBuyLamports })` | vault rent, inbox reserve, dev buy and refundable cushion; network fees and pump.fun's own create cost are not included |
| `getLaunchLookupAddresses(ctx)`, `lookupTableInstructions(p)` | the platform lookup table |

## Read state

`ProgramRef` is `{ programId }`. All readers return `null` when the account does not exist.

| Export | Returns |
|---|---|
| `getVaultState(connection, mint, { programId })` | `VaultState`: rules, `locked`, `active`, the five buckets, lifetime totals, dev lock |
| `getPlatformState(connection, { programId })` | `PlatformState`: admin, guardian, treasury, rewards authority, fee |
| `getRewardEpoch(connection, mint, epochId, ref)` | `RewardEpochState`: root, totals, `claimStart`, `expiresAt`, claimed bitmap |
| `listRewardEpochs(connection, mint, ref)` | open epochs of a coin (closed ones no longer exist on-chain) |
| `listVaults(connection, { programId, authority?, activeOnly? })` | every vault, newest first; one `getProgramAccounts` call |
| `listCoins(connection, opts)` | vaults plus bonding curve, inbox balance and unsplit fees |
| `getCoinMarket(connection, mint, ref?)` | curve, pool, `graduated`, `venue`, spot price, `unsupportedReason` |
| `getCoinMetadata(connection, mint)` | name, symbol and uri from the Token-2022 metadata extension |
| `isRewardClaimed(epoch, index)` | one bit of the claimed bitmap |
| `accountedLamports(v)`, `unbookedLamports(inboxLamports, v)` | what is booked, and what the next collect will split |
| `decodeCurve`, `decodePool`, `tokenAccountAmount`, `unsupportedReason` | raw account decoding at the offsets the program reads |
| `toVaultState`, `toPlatformState`, `toRewardEpochState` | convert raw Anchor accounts |
| `getProgram(connection, programId)`, `bopVaultIdl(programId)`, `BOP_VAULT_IDL_JSON` | the typed Anchor `Program<BopVault>` and the IDL |

Amounts are `bigint` (lamports or token base units), times are `bigint` unix seconds, addresses are `PublicKey`.

`listVaults` and `listCoins` scan the chain. A production site should page from the keeper's database (`packages/db/schema.sql`: `coins`, `vault_events`, `reward_epochs`, `reward_claims`).

## Fee quotes and bounds (pure)

| Export | Purpose |
|---|---|
| `splitFees(fresh, rules)` | what the program books for `fresh` lamports: platform fee first, then the three shares, each rounded down, plus `dust` |
| `effectiveShares(rules)` | each share as basis points of the whole |
| `quoteVolumeSplit(volume, creatorFeeBps, rules)` | creator fees a trade volume produces and how they split |
| `fetchPumpFees(connection, { configProgram, marketCap, payer })` | pump.fun's LP, protocol and creator fee for a market cap, by simulating its fee program (nothing is sent; `payer` must be a funded account) |
| `getFeesInstruction`, `curveMarketCap`, `poolMarketCap`, `totalFeeBps`, `nonLpFeeBps` | inputs and helpers for the above |
| `minOutFloor(tokenRes, quoteRes, spend, feeBps, slippageBps)` | the program's floor for `min_tokens_out` |
| `impactCapBps(fees, venue)` | share of the quote reserves one buyback may spend |
| `curveBuybackPlan(curve, fees, vault)`, `poolBuybackPlan(base, quote, fees, vault)` | `BuybackPlan`: `allowed`, `minSpend`, `available`, `floor(spend)`, `minTokensOut(spend, slippageBps)` |
| `chooseBuybackSpend(plan, rand?)` | a random spend inside the 90% to 100% band the program accepts |
| `curveRemainingCost(curve)` | quote that would complete the curve; the vault never spends that much |
| `validateRules(r)`, `validateDevLock(cliff, vest)` | the program's limits, as messages |
| `devVested(v, now)`, `devReleasable(v, now)` | dev-lock schedule |
| `solToLamports`, `lamportsToSol`, `minBig`, `maxBig` | conversions without floating point |

## Holder rewards

Leaf = `keccak256(0x00 || keccak256(epoch || index u32 LE || holder || amount u64 LE))`; node = `keccak256(0x01 || min || max)`; an odd node is carried up.

| Export | Purpose |
|---|---|
| `buildRewardTree(epoch, leaves)` | `{ root, proof(i), depth }`; `leaves[i].index` must equal `i` |
| `leafHash`, `nodeHash`, `verifyRewardProof(proof, root, leaf)` | the program's verifier |
| `toHex`, `fromHex` | proofs are stored as hex in `reward_claims.proof` |
| `claimRewardInstruction(ctx, { mint, epochId, index, holder, amount, proof })` | pays the wallet in the leaf; anyone may send it, the holder does not sign |

Claims open at `claimStart` (24 h after posting on a production build) and close at `expiresAt`. A leaf below `minLeafLamports` (890,880) cannot exist.

## Instruction builders

`Ctx` is `{ connection, programId }`. Each returns a `TransactionInstruction`.

| Who | Builders |
|---|---|
| Launcher | `initVaultInstruction`, `devBuyInstruction`, `cancelDevBuyInstruction`, `updateRulesInstruction`, `raiseBuybackSlippageInstruction`, `closeUnboundVaultInstruction` |
| Anyone (cranks) | `activateInstruction`, `collectInstruction`, `collectAmmInstruction`, `syncInstruction`, `unwrapQuoteInstruction`, `buybackAndBurnInstruction`, `buybackAndBurnAmmInstruction`, `payCreatorInstruction`, `payPlatformInstruction`, `releaseDevTokensInstruction`, `claimRewardInstruction`, `expireRewardsEpochInstruction` |
| Rewards authority | `postRewardsEpochInstruction` |
| Upgrade authority, once | `initializePlatformInstruction` (admin, guardian, treasury, rewards authority and fee are all arguments; none is defaulted) |

Not wrapped (use `getProgram(...).methods`): `update_platform`, `accept_admin`, `apply_rewards_authority`, `veto_rewards_authority`, `set_guardian`, `cancel_rewards_epoch`.

A buyback or dev buy needs 0.01 SOL spare on the signer: it is lent to the inbox for pump.fun's rent and returned in the same instruction.

Account sets for pump.fun's side: `pumpBuyAccounts`, `collectAccounts`, `collectAmmAccounts`, `buybackAmmAccounts`, `tokenAta`. They are read from the instructions pump.fun's SDK builds, and throw if its account layout changes.

## Events

`parseVaultEvents(programId, logs)` returns `VaultEvent[]` (`{ name, index, data }`) with camelCase fields, `bigint` amounts and `PublicKey` keys. `eventDataToJson(data)` makes it JSON-safe. Names are in `VaultEventName`.

## PDAs and constants

`platformPda`, `vaultPda`, `inboxPda`, `inboxPdaWithBump`, `devLockPda`, `epochPda`, `programDataPda` take the program id first. `bondingCurvePda`, `pumpCreatorVaultPda`, `pumpPoolAuthorityPda`, `canonicalPoolPda`, `pumpFeeConfigPda` are pump.fun's.

Constants mirror `programs/vault/src/constants.rs` (a test fails if they drift): `BPS_DENOMINATOR`, `MAX_PLATFORM_FEE_BPS`, `MAX_BUYBACK_IMPACT_BPS`, `MAX_AMM_BUYBACK_IMPACT_BPS`, `IMPACT_CAP_FEE_DIVISOR`, `MIN_`/`MAX_BUYBACK_SLIPPAGE_BPS`, `MIN_`/`MAX_BUYBACK_INTERVAL_SECS`, `MIN_BUYBACK_MAX_SPEND_LAMPORTS`, `MIN_BUYBACK_SPEND_LAMPORTS`, `MIN_BUYBACK_FILL_BPS`, `MAX_DEV_LOCK_SECS`, `MAX_REWARD_LEAVES`, `MAX_PROOF_LEN`, `MAX_CLAIM_WINDOW_SECS`, `MAX_EPOCH_BUCKET_BPS`, `RENT_CUSHION_LAMPORTS`, and the production time locks `MIN_CLAIM_WINDOW_SECS`, `REWARDS_CLAIM_DELAY_SECS`, `REWARDS_AUTHORITY_TIMELOCK_SECS`.

Others: `PUMP_PROGRAM_ID`, `PUMP_AMM_PROGRAM_ID`, `PUMP_FEE_PROGRAM_ID`, `WSOL_MINT`, `BPF_UPGRADEABLE_LOADER_ID`, `INBOX_RESERVE_LAMPORTS`, `CURVE_MARKET_CAP_SUPPLY`, `LAMPORTS_PER_SOL`, `MAX_TRANSACTION_BYTES`, `DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS`, `DEFAULT_BUYBACK_MIN_INTERVAL_SECS`, `DEFAULT_BUYBACK_MAX_SLIPPAGE_BPS`, `BURN_ADDRESSES`.

## Types

`BuildLaunchParams`, `LaunchRules`, `LaunchBuybackLimits`, `LaunchDevBuy`, `LaunchPlan`, `LaunchTransaction`, `UnsignedTransactionParams`, `VaultState`, `PlatformState`, `RewardEpochState`, `CoinMarket`, `CoinListing`, `CoinMetadata`, `CurveState`, `PoolState`, `CurveReserves`, `ListVaultsOptions`, `ProgramRef`, `Ctx`, `VaultRules`, `InitVaultParams`, `InitializePlatformParams`, `BuybackParams`, `PostRewardsEpochParams`, `ClaimRewardParams`, `SplitRules`, `FeeSplit`, `RulesInput`, `PumpFees`, `FetchPumpFeesParams`, `BuybackLimits`, `BuybackPlan`, `DevLock`, `RewardLeaf`, `RewardTree`, `VaultEvent`, `VaultEventName`, `VaultEventValue`, `PumpBuyAccounts`, `CollectAccounts`, `CollectAmmAccounts`, `BuybackAmmAccounts`, and the raw Anchor types `BopVault`, `BopVaultProgram`, `RawVaultAccount`, `RawPlatformAccount`, `RawRewardEpochAccount`, `RawRulesArgs`, `RawInitVaultArgs`, `RawVaultEvents`.
