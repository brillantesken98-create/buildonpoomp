# End-to-end proof: a coin launched through the site, with its rules running

Run on 2026-11-28, 15:40 to 15:55 UTC, on this computer only.

**What this is.** One coin was launched through the site's `/launch` form in a real browser, on pump.fun's real programs, with custom rules attached. Two other wallets traded it, the keeper ran, and every result was then read back from the chain directly and compared with what the site showed.

**What this is not.** It ran on a local `solana-test-validator` loaded with pump.fun's programs copied from mainnet (`scripts/spike/fixtures`), with the vault's TEST build (short time locks) and a throwaway PostgreSQL. Nothing was sent to devnet or mainnet. The chain and the database were deleted when the stack was stopped, so the signatures below cannot be looked up again. The raw readings taken while it was alive are in `data/`.

## Result per step

| # | Step | Result |
|---|---|---|
| 1 | Start `scripts/dev-stack.sh`, build the site for localnet into `.next-agent`, serve on 3331 | Pass, after one defect was fixed (see "Defect hit and fixed") |
| 2 | Open `/launch`, connect the test wallet, fill the form, price it | Pass on the second stack. **The first attempt failed** with the defect below |
| 3 | Review step read and recorded | Pass |
| 4 | Sign and launch: real mint and signature | Pass |
| 5 | Chain: mint is a pump.fun `create_v2` coin, Token-2022, 6 decimals, 1,000,000,000 supply | Pass |
| 6 | Chain: bonding curve creator is the vault inbox | Pass |
| 7 | Chain: vault stores the same split and locked flag the review showed | Pass |
| 8 | Chain: dev buy tokens sit in the vault's lock | Pass |
| 9 | Trades from two other local wallets | Pass (buys only, no sells) |
| 10 | Fees collected into the vault | Pass |
| 11 | Buyback executed, bought tokens burned, supply down by exactly that amount | Pass (4 buybacks) |
| 12 | Creator payout arrived at the payout wallet | Pass |
| 13 | Holder rewards epoch posted | Pass on chain. **Not shown on the coin page** (the page lists claims, not epochs) |
| 14 | A claim paid to a holder | Pass, claimed with the site's own Claim button |
| 15 | Platform fee reached the treasury | Pass, but only after a second round of trades (see notes) |
| 16 | Each of these appears on `/coins/[mint]` | Pass for collect, buyback, burn, creator payout, holder claim, platform fee. Not for the epoch posting |
| 17 | Each of these appears on `/coins` | **Partly.** The board only has a burned column, rules and lock. It shows no collected, payout, rewards or fee figures. Its first load was stale and empty (see notes) |
| 18 | Each receipt works | **Failed in this browser.** The links carry the right signatures (all 10 checked against the chain), but Solana Explorer could not reach the local RPC from the browser pane, so no receipt page rendered |
| 19 | Changing the locked rules is refused by the program | Pass, with one limit: the launcher's own signed attempt could not be made (see step 19 below) |
| 20 | Stack and every process stopped | Pass. Only the owner's server on 3311 is listening |

## Defect hit and fixed

**What happened.** On the first stack, pressing "Price this launch" answered:

> Pricing the launch: it stopped with this error: The platform's lookup table failed its check (it holds GXPFM2caqTtQYC2cJ5yJRi9VDkpsYZXzYdwYpGnLmtDL, which no launch uses). Nothing was built or signed.

**Why.** `getLaunchLookupAddresses` in `packages/sdk/src/launch.ts` built two sample launches and kept the addresses they share. pump.fun's SDK picks its fee recipient at random from a list of 8 on every build, so about one time in eight both samples drew the same one and the result held 17 addresses instead of 16. `scripts/dev-stack.sh` made the lookup table from one such call; the site worked out its own list later, got 16, and refused the table. With that table no launch through the site was possible at all. Measured before the fix: 12 calls gave 16, 16, 17, 16, 16, 16, 16, 16, 16, 16, 16, 17 addresses.

**Fix.** One change, in `packages/sdk/src/launch.ts`: eight samples instead of two, keeping only what all eight share. After it, 12 calls gave 16 every time and the table held 16. A lookup table cannot lose entries, so the stack was stopped and started again to get a clean one, the SDK was rebuilt, its `dist` copied into `apps/web/node_modules/@bop/sdk/dist`, and the site rebuilt. Afterwards: SDK tests 29 of 29, `apps/web` launch e2e 13 of 13.

**Still open.** The chance is now tiny, not zero, and a table already made with an extra address on a real cluster would still be refused by the site with no way to repair it except a new table. No other product code was changed.

## Addresses

| What | Address |
|---|---|
| Vault program (TEST build) | `2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW` |
| pump.fun program | `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` |
| Lookup table | `F9QTTh1PUQN1P1fDEgYnBToSYJWcCqA2CQT3XdeY3TuX` |
| Launcher (site test wallet, key made in the browser, 10 SOL airdrop) | `C4YoW6nXuArNzFNuGw48rhXYVm4LSZkZVZBcaBzKZFAf` |
| **Mint** | `6CA7rdu3PrYYcLw82gq1xCGJukYCerrYAG2g7ociuH1r` |
| Vault | `AngRZEHBAQgd8bCPCnak5NoAKaeLvSFFgU9yy8uysxRc` |
| Vault inbox | `5wo7XUeEApsr8BdMSV2xQx2q6DuUc9gf4BAs8ZUUT5R8` |
| Bonding curve | `A6SjuSXXaEmXzcjdworJDuNbEi9dmdKNdMVfmgdsGdXQ` |
| Dev lock (token account) | `CTykEwvhcHhDxgcbnQ7xBms3aSpU51yZSQAhuDe3vGKC` |
| Creator payout wallet (`.keys/proof-payout.json`) | `8TdewxJ6sgmp6zVQmCCc2TyMjzPJmanwe2fBjEPYEtLN` |
| Platform treasury (`.keys/dev-treasury.json`) | `CUkTM7KGLD3wx5ENtnKcKS9EH2Xciedv2zWXyT5n3WEP` |
| Keeper and rewards authority (`.keys/dev-keeper.json`) | `36u3TzdVULaLVn2CLpuDtrBMfLrekzB9YPsGoFboLBYj` |
| Trader A (`.keys/proof-trader-a.json`) | `4ijUfkDZ59E7tCZbtUYMAYZVt4xvNCNCHP1Q9tpCqCB4` |
| Trader B (`.keys/proof-trader-b.json`) | `FS6sebD6tG3VhhWLWU5GvCAkzFe6zuRG24d4Vy5vp11g` |
| Stranger (`.keys/proof-stranger.json`) | `EnxxefHkfsDKceiu6wzkDRv1qNhQ7UY1aGH6snSYnhj1` |

## Steps 2 to 4: the launch, in the browser

Browser: the desktop app's built-in browser pane on `http://localhost:3331`. Playwright could not be used (no Chrome installed for it, and a download was not allowed).

What was done by real clicks and typing: wallet menu, "test wallet (localnet only)", Name `proof brick`, Ticker `PROOF`, Description `a test coin on a local chain. it proves the rules run. it is worth nothing.`, the buyback slider moved one step up and back with the arrow keys (65/20/15, then 60/25/15), "Lock these rules forever" on, payout wallet typed, dev buy on, Amount `0.1`, Cliff `1`, Vesting `2`, "Price this launch", "Sign and launch".

One thing was not a real click: the pane has no file picker tool, so the picture (`proof-brick.png`, 964 bytes, in this folder) was put into the file input with a script and a `change` event. The form, the upload and the server then handled it as usual.

### What the review said (screenshots `01-review-*.png`)

| Row | Value |
|---|---|
| Coin | proof brick, PROOF |
| Image | proof-brick.png |
| Supply | 1,000,000,000, 6 decimals, both fixed by pump.fun |
| Buyback and burn / Holder rewards / Creator payout | 60% / 25% / 15% |
| Split | Locked forever, "nobody can change it, us included" |
| Payout wallet | `8TdewxJ6sgmp6zVQmCCc2TyMjzPJmanwe2fBjEPYEtLN` |
| Most one buyback spends | 0.25 SOL, frozen by the lock |
| Shortest gap between buybacks | 60 seconds, frozen by the lock |
| Buyback slippage limit | 3%, "with the lock on it can be raised, never lowered" |
| Dev buy | 0.1 SOL, bought at launch, then locked |
| Dev buy unlocks to | the payout wallet, "not the wallet that pays for it" |
| First unlock / Fully unlocked | 2026-11-29 / 2026-11-30 |
| Platform fee | 1%, of creator fees, taken before the split, read from the chain |
| pump.fun fees | Unchanged, creator fee 0.30% on the bonding curve |

Cost, as priced: dev buy 0.1, vault rent 0.0034452, inbox reserve 0.00089088, other account rent 0.01399656, network fee 0.00001. **Total 0.11834264 SOL.** Wallet held 10 SOL.

"What your wallet will ask you to sign", word for word:

1. A message, not a transaction. It says this wallet is uploading this picture and description. It moves no money.
2. The launch transaction (1,067 bytes):
   - Creates proof brick (PROOF) on pump.fun, with the vault's inbox as its creator.
   - Creates the coin's vault with your fee split, locked forever, and 8TdewxJ6sgmp6zVQmCCc2TyMjzPJmanwe2fBjEPYEtLN as the creator payout wallet.
   - Buys the coin with 0.1 SOL in the same transaction and locks what it bought.
   - When the lock opens, the tokens go to the creator payout wallet 8TdewxJ6sgmp6zVQmCCc2TyMjzPJmanwe2fBjEPYEtLN, not to the wallet that pays for them.

"The dev buy is quoted at about 3,564,784 tokens before pump.fun's fee. It fails, and buys nothing, if it would get fewer than 3,341,985." "The coin's address will be 6CA7rdu3PrYYcLw82gq1xCGJukYCerrYAG2g7ociuH1r".

### What the success state said (screenshots `02-success*.`)

"Launched. The coin and its vault exist now, on localnet." Mint `6CA7rdu3PrYYcLw82gq1xCGJukYCerrYAG2g7ociuH1r`.

Launch signature: `4zeaCCm6PRUCSYdBiJEXjAk2XLM8A71YUKJJEU9Giu4h85dqJq7tZwZhYfmXavYncpLfw2PC5LtGgKwsecPEbpru`

## Steps 5 to 8: read from the chain, not the site

Script `scripts/state.mts` (RPC only). Full output: `data/state-1-after-launch.json`.

| Check | Read from the chain | Matches the review |
|---|---|---|
| Launch transaction | slot 238, no error, version 0, 2 signatures, fee 10,000 lamports. Top-level instructions: ComputeBudget, vault `InitVault`, pump.fun `CreateV2`, vault `DevBuy` (which calls pump.fun `BuyExactQuoteInV3`) | one transaction, as stated |
| Mint owner program | `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` (Token-2022) | yes |
| Decimals | 6 | yes |
| Supply | 1,000,000,000,000,000 base units = 1,000,000,000 tokens | yes |
| Mint and freeze authority | none | |
| Metadata | name `proof brick`, symbol `PROOF`, uri `http://localhost:3331/m/089ec06692bb0df66a6656b2d7770417.json` | yes |
| Bonding curve owner | pump.fun program | |
| Bonding curve creator | `5wo7XUeEApsr8BdMSV2xQx2q6DuUc9gf4BAs8ZUUT5R8`, equal to the vault inbox PDA | yes |
| Vault split | buyback 6000, holders 2500, creator 1500 bps | 60 / 25 / 15 |
| Vault `locked` | true | Locked forever |
| Vault `active` | true | |
| Vault authority | the launcher | |
| Vault creator wallet | `8TdewxJ6…YEtLN` | the payout wallet typed |
| Platform fee stored in the vault | 100 bps | 1% |
| Buyback limits | max spend 250,000,000 lamports, min interval 60 s, slippage 300 bps | 0.25 SOL, 60 s, 3% |
| Dev lock | cliff 86,400 s, vesting 86,400 s after the cliff, start 1795880843 | 1 day, fully unlocked on day 2 |
| Dev lock token account | exists, mint is the coin, owned by the inbox PDA, holds 3,520,918,711,316 base units (3,520,918.711316 tokens) | above the 3,341,985 floor |
| `vault.devLockedTokens` | 3,520,918,711,316, equal to the lock's balance | |
| Curve tokens + lock tokens | 996,479,081,288,684 + 3,520,918,711,316 = 1,000,000,000,000,000 | whole supply accounted for |
| Launcher balance | 10,000,000,000 to 9,881,657,360: spent 118,342,640 lamports | exactly the priced 0.11834264 SOL |

## Step 9: trades

Script `scripts/trade.mts`, two local wallets buying on pump.fun's bonding curve with `BuyExactQuoteInV3`. Trader A also sent a quarter of its tokens to the launcher wallet, so the wallet connected in the browser became a holder. Output: `data/trades.json`, `data/trades-2.json`.

Round 1 (27 SOL):
- Trader A, 5 buys of 3 SOL: `5KrdnQ6iFXwj4ED95EmrSF1JN4RL3yZnTyyuaLYihnX1Acqmvd6fpjWBp56NmDPaCTxhMqUtKHTv95bZMz9Nmwut`, `3183Niaxei3oJ3GatKDfdo8bqbAToCZohs1dqwpvcGYqPMYUqCvdrBzJn1iDUmTPez7qZuRTKnXcCrvfdHAiu9xf`, `22HZvGjUeaNcuNTiWna54S2S4mzj7BqLCP4BiXCttDqWMqpdhucYEjqVSdr9BuqXaHGzkhM2KmL78tjJ8W1eyyBL`, `3TgUBdLsjg7WW4onK8bhvmWP523qWzaoFHiTU8SSXw6AXjvQTKBz4kYQP4Sa5pcW2jx1ckKL1gXhvdXi8fumwS4g`, `mpwYEn8s1ZfGLCA9B9tSAm1PXjzWD28ExYvy7fdDnUGSUQgyDvK2PGg32DfZx1hfAoKHTDuv7xPdokw7x7Scnvm`
- Trader A to launcher, 88,192,337.614071 tokens: `Sqdm1iKVQAMJrGmhNzevchJXk3i5Cdi63TzBxG1iVrNFbnbryu3a2qPtZPSMTUoMipSFyVyDxAyb6etA5fPAwnt`
- Trader B, 4 buys of 3 SOL: `41CY1hxAQ3qPGWL1jGTorbXmhs1c2Pix12aHPMcqLZRYwVhsmVLZA77Do52BZguouKViCiSTgcnbaPX56Hh78VPi`, `33MP5etjypmQPGgZuPWMDT3QaAMWMsQLLDaVubGimDzugLoMdSJLLqojeS1zmhWfyEmVtskUbVSK6Cx7KhGF3hHw`, `4uiwHcwyCbnhcQqwiWfhEDJEvYxwTVKFnyRjpPVhNniUVnQJSoaJMPyFzcC6bsXmUT3Zg8PBycDb9RYuAQH5vgHg`, `5jMPrrhXALWghyToAqBUYPQ8hva6jKup2CMmGDJ1Gcv7E4UEXJDfr1eC6K19AXWSMkWMuZDUbQmK7A6Cwyrm2g14`

Round 2 (12 SOL), needed for the platform fee (see step 15):
- Trader A, 2 buys of 3 SOL: `3GKYQvKkxjSJNb3eNCiUaRJvg157kuSahJifDYzTNDy7BrGVMKUjj3UREXtSUtFfXqvQJNEbfW3pQuNPNZhsVPkp`, `4rqhU6XyR1RqLxEtSYWA7TifFNdsdTE1qFEyaBj8dMoQf8aARcwcBdTtjJkyW4XSsdYgjrxBmemuPLjuCop6nNVB`
- Trader A to launcher, 79,523,767.762608 tokens: `3G9tM5Re9RSpGrkAQ3RedgcjefpjWSGTXv6SgaC7cQ6MXBWM6NNbcF1EVxQmk8ZMqcW5aA84sZ6e96NR2c7PQyt`
- Trader B, 2 buys of 3 SOL: `5oPS5sraZTDDE53e66Lji3gXUc3oi6K5SSeimiXTsz14mKigdQwjwAKCcu5pUvScbWf1N36qFTPrCwoeRqFy4hWU`, `pXt133LL9QFqmrHHAkBcjcC8EuyvymmdPoGJephSYe252WpzEacqEjjgh3mX7nwr839BjtYzFx1rHefd9C4hSPq`

(`tokensBought` in `trades-2.json` is the wallet's balance after the buys, not the round's purchase.)

## Steps 10 to 15: what the keeper did, read from the chain

Script `scripts/history.mts` lists every transaction that touched the vault account, decodes the vault's events from the logs, and reads SOL and token balance changes from the transaction itself. Full output: `data/history.json`. Every keeper run ended `ok`; the keeper log (`data/keeper-log.jsonl`) has no error lines.

| Slot | Time UTC | What | Signature | Read from the transaction |
|---|---|---|---|---|
| 238 | 15:47:23 | Launch | `4zeaCCm6PRUCSYdBiJEXjAk2XLM8A71YUKJJEU9Giu4h85dqJq7tZwZhYfmXavYncpLfw2PC5LtGgKwsecPEbpru` | VaultInitialized, VaultActivated, DevBuyExecuted (101,844,400 lamports spent, 3,520,918,711,316 locked) |
| 416 | 15:48:46 | Fees collected | `35ZY5qyKYpyRTZNbonaTBnwjtJxyNQLw22pnbXfTzeCM8aTUWqn13AJq2DT9jv5oBqCnAULEezZDHqJ4LorCNn5u` | 80,296,297 lamports from pump.fun's creator vault into the inbox. Split: platform 802,962, buyback 47,696,001, holders 19,873,334, creator 11,924,000 |
| 426 | 15:48:50 | Buyback and burn 1 | `3rSL7oziwBKMAnsepwaVrpN3Y3pg3FRPDp5pPyLrhrfzWZyWVxrfa9DWs6GaALG2G12PbHhDkHEdAZSQTp57WHMS` | inbox −46,176,644 lamports; curve −455,230,776,114 tokens; burned 455,230,776,114 |
| 427 | 15:48:51 | Creator payout 1 | `2hTpsCBJmq47JuoJpBgzyy3F7vnS1HqbWes4i2aUQB6fxjY27unL7KT3oYEr11mXPu4F5ZkGWfrCBuA5egtw8E8B` | inbox −11,924,000; payout wallet +11,924,000 |
| 469 | 15:49:10 | Rewards epoch 0 posted | `5kiFoa945DM346QXfvhtLPkdnXKCFdggEeay3DnReicBVhgJn3AhgBA8Kr9jYX58J99YKzC2VcA2EvBcF89fenpk` | 9,936,666 lamports, 3 leaves, root `130878df…a1e3e4` |
| 525 | 15:49:36 | Rewards epoch 1 posted | `L9g2MzqBPjtuWRPGhfsN3YPV4uSMNBGh8zmzgVesgZ4FegfaRSbrQVbe4ocLEHK4k1tAZppFafHYNVZtESbwRWk` | 4,096,197 lamports, 2 leaves |
| 549 | 15:49:47 | **Holder claim**, from the site | `3LDzEZko6MzJhhbiNbFzRPkAm6rG6Ek9CiW8JRyH4B2nLd3JetY9pvje3s567NEEtUqYefg2ryZVHaAh6xpXW768` | epoch 0, leaf 2; inbox −1,744,273; launcher wallet +1,739,273 (the reward less its own 5,000 fee) |
| 561 | 15:49:53 | Buyback and burn 2 | `5XsmQxztiufpxrkr5pxukCnHBKtMxBgwVjyLn3oMeG98QJmE7JoEmhQJnMeDixNAf3H1Y6DMBM9bCeGsGRJ2vZJp` | inbox −1,432,951; burned 14,114,991,617 |
| 582 | 15:50:03 | Rewards epoch 2 posted | `51wb4PzDu2cK3FzozWojACbdwake8FRJZHHfahkPd8vgP7YjhQEA3H5B12bEXNZUQQtSPvi66njDqvkhYMzUEJ4W` | 1,308,205 lamports, 1 leaf |
| 599 | 15:50:11 | Fees collected | `44swPZ17165aB3Nd7XZQntbesPyCPuTAJsUSY8Fw2yZZs9qkmF3u7vpvBNhLnuC6SzuVTiEzJUTM82SodNyeXUP3` | 35,696,622 lamports. Split: platform 356,966, buyback 21,203,794, holders 8,834,914, creator 5,300,948 |
| 607 | 15:50:14 | Creator payout 2 | `4L3CGARD1MGxUip3Wh4RLKDBB1Fd7MUSLLRT2bS3JVhkDJUALx72eQpGe83TUyUJgagVvyAuZbRuUTGFWirqd3ju` | payout wallet +5,300,948 |
| 608 | 15:50:15 | **Platform fee** | `4BCvoApf3yEFWbq44KkLS1PxJftW9hYy2oZp4Qc65rYB6HRkewrdmQiqkHYD1TkU8Ltwjnxe4chAuMSrk1P1uSEk` | inbox −1,159,928; treasury +1,159,928 |
| 639 | 15:50:29 | Rewards epoch 3 posted | `43WYNyqCpSj4mbKHxYZsiM9ch2pEGqHA3w1qpHYXeDsL2wbhXRaShZt5aj5M5w12a6B6THsh7t2ysJYjWKLTE3Yv` | 6,683,589 lamports, 3 leaves |
| 695 | 15:50:55 | Rewards epoch 4 posted | `2zSjPPJuJ4fAk8XxZVvX7GhkAELXM6mrY2uMRYkhLULvCAxpfhoExDNu5eAqpeKdayj7jMztpQRw3qwFcMVfphHP` | 3,341,794 lamports, 3 leaves |
| 701 | 15:50:58 | Buyback and burn 3 | `3jiaZ6qseMrYPALCC7k7c77X6dWhSs5mjANAKrSfLKrWRXXwLnHJsQf2PAJc15nBSJB4GeZwuN1LFt79qSHVAwXu` | inbox −19,205,621; burned 129,470,921,564 |
| 720 | 15:51:07 | Rule change by a stranger, **refused** | `2MG4ou63QfGhb3nGFDQqa8FDzqwYKZKCXMqQuuBap227pFG4DTppSeZ7aBvNXjGwrp8ofHLzAtbKptGHD1UoMGPM` | error 6004 NotVaultAuthority |
| 834 | 15:52:00 | Buyback and burn 4 | `uvqdVXhKGZ7CqcvEny7jZePEqsRD6osnaEkfmwQuFUmTtfFRAkLTUzPZ5HAEumg9vWGRSZyHXg7KVbVwXpR8cjY` | inbox −1,990,815; burned 13,416,584,966 |

### The arithmetic

- **Creator fee rate.** 27.1 SOL of buys (27 traded plus the 0.1 dev buy) gave 80,296,297 lamports: 0.296%, against pump.fun's 0.30%. The second 12 SOL gave 35,696,622: 0.297%.
- **Split of the first collect.** 1% of 80,296,297 is 802,962 (platform). Of the 79,493,335 left: 60% is 47,696,001, 25% is 19,873,334, 15% is 11,924,000. One lamport of dust. These are the event's own figures and they add up exactly.
- **Burn equals supply drop.** After buyback 1 the mint's supply read 999,544,769,223,886, which is 1,000,000,000,000,000 minus exactly 455,230,776,114. At the end the supply read **999,387,766,725,739**, which is 1,000,000,000,000,000 minus **612,233,274,261**, exactly the sum of the four burns (455,230,776,114 + 14,114,991,617 + 129,470,921,564 + 13,416,584,966) and exactly `vault.totalTokensBurned`. In each buyback the tokens that left the curve equal the tokens burned, and the inbox's token account ended at 0.
- **Buyback limits held.** No buyback spent more than 0.25 SOL, and they were 63, 65 and 62 seconds apart (minimum 60).
- **Payout wallet.** Started at 0, ended at **17,224,948** lamports = 11,924,000 + 5,300,948 = `vault.totalCreatorPaidLamports`.
- **Treasury.** Started at 0, ended at **1,159,928** lamports = 802,962 + 356,966 = 1% of the 115,992,919 collected = `vault.totalPlatformPaidLamports`.
- **Holder rewards.** Epoch 0 was posted from a snapshot at slot 468. Eligible holders then: trader A 264,577,012.842215, trader B 149,639,265.179144, launcher 88,192,337.614071 tokens. Leaves: 5,232,819 / 2,959,574 / 1,744,273 lamports, which is 52.66% / 29.78% / 17.55% of 9,936,666, the same as their shares of the tokens. The bonding curve and the dev lock got nothing.
- **The claim.** The epoch account on chain shows epoch 0 with 1 of 3 leaves claimed and 1,744,273 lamports claimed. The launcher's balance rose by 1,739,273.
- **Dev lock** still held 3,520,918,711,316 at the end. Nothing was released.

Final vault state (`data/state-3-final.json`, slot 1116): collected 115,992,919; spent on buybacks 68,806,031; burned 612,233,274,261; rewards claimed 1,744,273; creator paid 17,224,948; platform paid 1,159,928; buyback bucket 93,764; holder bucket 3,341,797 free and 23,622,178 reserved in 5 open epochs; `locked` true; split 6000 / 2500 / 1500.

### Notes on these steps

- **Platform fee needed a second round of trades.** After round 1 the platform bucket held 802,962 lamports, below the keeper's `MIN_PAYOUT_LAMPORTS` of 1,000,000 on the dev stack, so no platform payout happened until round 2 took it to 1,159,928. On a quiet coin the treasury waits for that minimum.
- **Five epochs in two minutes.** With the test intervals the keeper posted a new epoch about every 26 seconds, each taking at most half of what was left (the program's limit). Each one costs the keeper 2,106,920 lamports of rent until it expires. Epochs 1 and 2 left out holders whose share was under the 890,880 lamport minimum leaf; the keeper's database carries that as accrual. This is the test timing, not what a real 24 hour delay would do.
- **Only one claim was made**, the launcher's for epoch 0. The other 11 leaves were left unclaimed (`data/keeper-db-reward-claims.txt`); the dev stack runs the keeper with claim cranking off.
- The first collect cost the keeper 895,880 lamports (rent for an account plus the fee), the second 5,000.

## Steps 16 to 18: the site against the chain

### Coin page `/coins/6CA7rdu3…ciuH1r` (screenshots `03-*`, `05-coin-page-*`)

Read at 15:52:37 UTC, after a full reload.

| On the page | On the chain | |
|---|---|---|
| "612,233 PROOF burned so far, 0.06% of the fixed supply" | 612,233.274261 | match |
| Collected 0.12 SOL | 0.115992919 | match, rounded |
| Spent on buybacks 0.07 SOL, bought 612,233 PROOF | 0.068806031 | match, rounded |
| To holders **0.00 SOL** | 0.001744273 | rounds to zero |
| To creator 0.02 SOL | 0.017224948 | match, rounded |
| Locked forever, 60% / 25% / 15%, platform fee 1% | 6000 / 2500 / 1500, locked, 100 bps | match |
| Launcher, mint, "Launched 2026-11-28 15:47 UTC", "On the bonding curve" | same | match |
| Dev lock 3,520,919 PROOF, cliff 2026-11-29, fully vested 2026-11-30 | 3,520,918.711316, 86,400 s + 86,400 s | match |
| Vault activity: 14 rows | 10 transactions | every row matched below |

The 14 activity rows carry 10 different receipt links (a buyback shows as two rows, Buyback and Burn, with one receipt). All 10 signatures were looked up on the chain and each one is a successful transaction holding the event the row names:

| Row | Receipt | Chain event |
|---|---|---|
| Fees collected +0.08 SOL | `35ZY…Nn5u` | FeesCollected 80,296,297 |
| Buyback −0.05 SOL / Burn −455,231 PROOF | `3rSL…WHMS` | BuybackBurned |
| Paid to creator −0.01 SOL | `2hTp…8E8B` | CreatorPaid 11,924,000 |
| Paid to holders −0.00 SOL | `3LDz…W768` | RewardClaimed 1,744,273 |
| Buyback −0.00 SOL / Burn −14,115 PROOF | `5Xsm…vZJp` | BuybackBurned |
| Fees collected +0.04 SOL | `44sw…XUP3` | FeesCollected 35,696,622 |
| Paid to creator −0.01 SOL | `4L3C…d3ju` | CreatorPaid 5,300,948 |
| Platform fee −0.00 SOL | `4BCv…uSEk` | PlatformPaid 1,159,928 |
| Buyback −0.02 SOL / Burn −129,471 PROOF | `3jia…AwXu` | BuybackBurned |
| Buyback −0.00 SOL / Burn −13,417 PROOF | `uvqd…8cjY` | BuybackBurned |

No transaction on the chain that moved money for this vault was missing from the page.

**The claim on the page.** With the launcher wallet still connected (reached by the "Open the coin page" link, not a reload), "Your holder rewards" showed "0.001744273 SOL. Epoch 0. Claims open 2026-11-28 15:49 UTC. Closes 2026-11-28 16:19 UTC." and a Claim button. After pressing it: "Claimed. See the transaction", linking to `3LDz…W768`.

What the coin page does **not** show:
- **Reward epochs being posted.** The five `RewardsEpochPosted` transactions have no row. A visitor sees a holder reward only once someone claims, or in their own claim panel.
- **Small amounts.** SOL figures are shown to two decimals, so the platform fee (0.00116 SOL), the claim (0.00174 SOL) and two of the buybacks read "−0.00 SOL", and "To holders" reads "0.00 SOL" although a claim was paid.
- There is no platform fee total in "Vault totals", only the row in the activity table.

### Board `/coins` (screenshots `04-*`)

- **First load was stale.** Opened at about 15:52 UTC, five minutes after the launch, the board said "No coins have launched here yet" and "0 so far" (`04-board-first-load-stale-empty.jpg`). The page is cached (`s-maxage=20, stale-while-revalidate=3580`), so the first visitor after a quiet spell gets the old copy and triggers the refresh. The next load, seconds later, showed the coin.
- Second load: "2 coins launched through build on poomp on localnet." Row: `proof brick PROOF`, with its picture, `60 / 25 / 15`, `Locked forever`, `612,233 PROOF, 0.06% of supply`, `2026-11-28`, linking to the coin page. All match the chain.
- The other row, `control brick CTRL`, 50 / 30 / 20, is the control coin from step 19, launched by script.
- The board has no columns for fees collected, payouts, rewards or the platform fee. Of the things this proof checks, only the burn total, the split and the lock appear there.
- The board's side panel says "Platform fee: Fee to confirm" while the coin page and the review say 1%. The footer says "devnet preview" on a localnet build.

### Receipts

Every receipt link has the form `https://explorer.solana.com/tx/<signature>?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899`, with the right signature.

**The link did not work in this browser.** Opening the first buyback's receipt showed Solana Explorer with "RPC is not responding. Please change your RPC url and try again." (`06-receipt-link-explorer-could-not-reach-local-rpc.jpg`). The browser pane blocked the public explorer page from calling `127.0.0.1` (`net::ERR_BLOCKED_BY_CLIENT`). So no receipt was seen rendered. What stands in for it is the lookup of all 10 signatures over RPC above. Whether the link renders in an ordinary Chrome, Brave or Safari was not tried. On devnet or mainnet the link would point at a public cluster and would not have this problem; that was not tested either.

## Step 19: trying to change the locked rules

Script `scripts/locked.mts`. Output: `data/locked.json`.

The site has no rule-change control, and the launcher's key lives only inside the browser page's test wallet, which will not sign anything the site itself does not ask for. So the launcher's own signed attempt on this coin could not be made. Three things were done instead:

1. **This coin, as the launcher, simulated.** `update_rules` (0 / 0 / 100, payout to the launcher, unlocked) built with the launcher as authority and simulated on the chain with signature checks off, which runs the program exactly as if the launcher had signed. Result: `AnchorError thrown in programs/vault/src/lib.rs:320. Error Code: RulesLocked. Error Number: 6007. Error Message: Vault rules are locked forever.`
2. **This coin, a real signed transaction from a stranger.** Sent without preflight so it landed: `2MG4ou63QfGhb3nGFDQqa8FDzqwYKZKCXMqQuuBap227pFG4DTppSeZ7aBvNXjGwrp8ofHLzAtbKptGHD1UoMGPM`, failed with 6004 `NotVaultAuthority`.
   The vault's rules read before and after are identical: locked, 6000 / 2500 / 1500, same payout wallet, same buyback limits.
3. **Control coin, real signed transactions by its own authority.** The stranger launched a second coin through the SDK (not the site), unlocked: mint `9U8WCHNZzdfsQMajhhUjQ7BD2CZmiWy9h896uJQQTpHL`, launch `5ttJwrJPBJoHUw49AY2DN6nHZv4kkvj3EWsdFgXi7c475boMRhfQeksoKrA3Rb2RqnuSGcb6vW55duygC1718xcD`.
   - Change while unlocked, 60/25/15 to 50/30/20: **accepted**, `129YDYe1zMg8nscegmGx9ut2PG7oXVKRUA1bWXHFdMQ49w8UeJxrH8eGx7RCLAwWRGsDU1KVvzXiSx1Wpeat2FV3`. The vault then read 5000 / 3000 / 2000.
   - Same rules with the lock set: **accepted**, `3HoZ1ciyHNY6S82e2TGgFe6Q5puUDPZ5aJaVPraq1ymgYrgqGDFZ2Cqq2Dd3YbgqUJ8bSVNDFUFPDpKmb1Pai7Xk`. The vault then read locked.
   - Change after the lock, to 0/0/100: **refused on chain**, `2HWttTAoQCwZZYr5uBPe78iMz96ZY1bXhX2d44ztPNQNdbzgC9mDpoMmmjRSSRBLYCahn7gqvsUUCpxurFgAmELG`, error 6007 `RulesLocked`. The vault still read 5000 / 3000 / 2000, locked.

Not tried: `raise_buyback_slippage`, the one change the program allows on a locked vault.

## What was NOT proven

- **Nothing here ran on devnet or mainnet.** The chain was a local validator with pump.fun's programs and accounts copied from mainnet at one moment. Today's live pump.fun may differ. The vault program was the TEST build with short time locks (6 second claim delay, 5 second minimum claim window, 30 minute claim window here), which must never be deployed. The real build's 24 hour delay and 3 day window were not exercised.
- **No real wallet.** The site's dev-only test wallet signed with no prompt. Phantom, Solflare and Backpack were not tried.
- **Receipts were never seen rendered** (see above).
- **The launcher's own signed rule change on the site-launched coin** was simulated, not sent.
- **The dev lock releasing.** The cliff is a real day away, so no unlock was seen. Only that the tokens are in the lock and none left.
- **Sells, graduation to PumpSwap, the AMM fee path, AMM buybacks, epoch expiry, the keeper cranking claims, a failed or half-done launch** were not part of this run. Only buys on the bonding curve.
- **One coin, one run.** The numbers are from a single launch with one split. Unlocked rules through the site, a launch without a dev buy, and a payout wallet equal to the launcher were not run here (the `apps/web` e2e covers some of them in node).
- **The picture upload was scripted into the file input**, not chosen through a file dialog.
- **The board's cache** was seen stale once; how long a real visitor can be shown an old board under real traffic was not measured.
- The screenshots are small (the browser pane returns 800 pixel wide images). The text in this file was read from the page's DOM, not from the pictures.
- After the proof readings were taken, the `apps/web` e2e suite launched more coins on the same local chain. They are not in the screenshots or the data.

## Files

- `01-review-page.jpg`, `01-review-a-rules.png`, `01-review-b-cost.png`, `01-review-c-what-is-signed.png`: the review step after pricing.
- `02-success-page.jpg`, `02-success.png`: the success state.
- `03-coin-page-claim-paid.jpg`: the coin page right after the claim, wallet connected.
- `04-board-first-load-stale-empty.jpg`, `04-board.jpg`, `04-board-rows.png`: the board.
- `05-coin-page-1…4`: the coin page, top to bottom, after everything ran.
- `06-receipt-link-explorer-could-not-reach-local-rpc.jpg`: the receipt link failing.
- `proof-brick.png`: the uploaded picture.
- `scripts/`: `state.mts`, `history.mts`, `trade.mts`, `locked.mts`, `lookup-table-check.mts`. They import from `apps/keeper/node_modules`; to rerun, copy them into a folder with a `node_modules` link to it and a `package.json` of `{"type":"module"}`, set `KEYS_DIR` to `.keys` (and `IDL` to `packages/sdk/idl/bop_vault.json` for `locked.mts`), and run with `apps/keeper/node_modules/.bin/tsx`. They refuse any RPC that is not this machine.
- `data/`: the raw chain readings (`state-1…3`, `history.json`), trade and lock-test output, the keeper's log and two tables from its database.
