# Mainnet readiness

Written on 2026-12-02 by Claude Code, for the owner first and later for an auditor. It covers commit `d7a4460` on branch `growth-v3`, which is also what `main` and the live site run.

Nothing was sent to any chain for this report. The mainnet facts come from read-only RPC calls to `https://api.mainnet-beta.solana.com` made on 2026-12-02. Every test ran on a local validator, against a snapshot of pump.fun's mainnet programs taken on 2026-11-28 (`scripts/spike/fixtures/mainnet/`).

How to read it: section 1 is the answer. Sections 2 and 3 are the evidence. Section 4 is the whole checklist. Sections 5, 6 and 7 are the decisions, the order and the bill.

**Evidence files.** The scripts and outputs behind this report are kept on this machine in `.audit-evidence/2026-12-02/` at the repository root, called `SCRATCH` below. That folder is excluded from git on this machine only (`.git/info/exclude`), so it is never pushed: it holds a local proof for an unfixed finding (U1). The throwaway local test keys and the copies of the repository that the review made were left out of it. Hand it to the auditor directly, not through the repository.

## 1. Verdict

Not today: the program has never been deployed on any cluster, it has had an internal pre-review but no independent audit, and the mainnet keys, tools, monitoring and named people that the runbook depends on are not in place yet. The pre-review found no way for a stranger to withdraw a vault's money, but it confirmed six medium findings, led by a stolen hot rewards key that cannot be switched off for 48 hours, and it left two items unverified, one of them a local proof that an attacker can make a buyback get half the coins it should. Before any real launch these must be done: an independent audit with fixes and a re-audit, a keeper fix for the version 1 transactions mainnet now carries (without it the keeper stops indexing a coin for good), mainnet keys on hardware wallets and a multisig, a signing tool and alerts for the guardian, a devnet rehearsal of the exact procedure, and a legal review.

## 2. Security pre-review

### 2.1 What this is, and what it is not

- **What it is.** An internal review by Claude Code agents on 2026-12-02, against commit `d7a4460`. Four lenses read the code: access control and account checks (all 51 instructions in `programs/vault/src/lib.rs`, their contexts in `ctx.rs` and their handlers), money and arithmetic, the pump.fun call layer (`programs/vault/src/pump.rs` and the buyback paths), and the keeper's rewards path (`apps/keeper`, `packages/sdk`). A second pass re-read every cited line, re-ran what it could, and then confirmed, merged, re-rated or refuted each finding.
- **What it is not.** It is not an audit. No outside firm has looked at this code. Most findings rest on reading code. A few were run on local validators with the TEST build (time locks of seconds) against the 2026-11-28 snapshot. Nothing ran on devnet or mainnet. There was no fuzzing and no formal verification. "Found fine" below means "nobody found a problem in this pass", not "safe". The site's own line stays true: "No audit has been done." (`apps/web/lib/disclosure.ts:415`).
- **What the program trusts by design** (`programs/vault/src/lib.rs:23-30`, `docs/V2_SPEC.md:1540-1557`): the rewards authority for every merkle root, at least one honest party during milestone windows, pump.fun's own admins, and this program's upgrade authority.

Ratings below are the second pass's. In plain words:

- **Medium:** money, or a promise the site makes to users, can be lost in a realistic case. Most need a stolen hot key, a hostile pump.fun upgrade, or someone paying for an attack.
- **Low:** a smaller loss, a stuck feature, or a case that needs an operator mistake or an unusual setup.
- **Info:** no money at risk today. A guard worth adding, a cost to disclose, or a sentence to correct.

Id prefixes: SA is the access lens, MONEY the money lens, CPI the pump.fun call layer, SR the rewards path. "With" means two lenses found the same root cause and the second pass merged them.

### 2.2 Summary

| Rating | Count | Items |
|---|---|---|
| Open, not yet verified | 2 | U1 (probably CPI-1), U2 (probably SR-01) |
| Critical or high | 0 confirmed | U1 may rate high once verified |
| Medium | 6 | MONEY-01 with SR-05, SR-02, CPI-2, SR-04, SR-03, SR-06 |
| Low | 15 | SA-1, SA-2 with MONEY-04, SA-3 (with the test-build half of SR-19), SA-4, MONEY-02, CPI-3, SR-08, SR-10, SR-11, SR-12, SR-13, SR-14, SR-15, SR-16, SR-17 |
| Info | 17 | SA-5, SA-6, SA-7, SA-8, SA-9 with MONEY-08, MONEY-03, MONEY-05, MONEY-06, MONEY-07, MONEY-09 with CPI-7, MONEY-10, CPI-4, CPI-5, SR-07, SR-09, SR-18, SR-19 (rent half) |
| Refuted | 1 | CPI-6 |

### 2.3 Open: found, not yet verified (treat both as blocking)

The verified list this report was built from skips two lens ids, CPI-1 and SR-01. The lens folders hold work that matches them, so the ids below are inferred. The second pass for critical and high items was stopped part way by the AI provider's automated safeguards and returned no verdict, so neither item has a rating yet. Ask the independent auditor to verify both first.

**U1 (probably CPI-1). The pool buyback can be sandwiched through pump.fun's multi-hop route.**

- **Where.** `programs/vault/src/h_trade.rs:194-226`: the pool buyback reads the pool as it is at that moment (line 208), then sets both its spend cap (line 221) and its minimum-out floor (lines 225-226) from that reading. `programs/vault/src/util.rs:816-840` (`fee_awareness`, `impact_cap_amount`): the cap assumes that a sandwicher pays pump.fun's protocol fee and the part of the creator fee the coin's team does not get back. `util.rs:892-907` (`min_out_floor`). The curve buyback has the same shape at `h_trade.rs:30-90`. The design's premise is written at `docs/V2_SPEC.md:538-546`. For milestone readings, `docs/V2_SPEC.md:719` already notes that a bundle can hold a buy, a reading and a sell; the buyback has no one-transaction rule at all.
- **What could happen.** An attacker sends three transactions in one bundle. First, buy the vault's coin through pump.fun's `multi_hop_swap` (SOL, then the vault's coin, then a throwaway coin the attacker created that is quoted in the vault's coin). Second, crank the vault's buyback, which anyone may do, at the raised price. Third, sell back along the same route. In the CPI lens's local proof (TEST build, 2026-11-28 snapshot):
  - the attacker's buy paid no creator fee and only part of the protocol fee on the coin's pool (0 lamports and 9,245,378 lamports on 37 SOL);
  - the raised price let the cap grow from about 0.223 SOL to 0.316 SOL;
  - the vault received 49.8% of the coins per SOL that an honest buyback received;
  - the attacker put up 37 SOL and came out about 0.1197 SOL ahead, 37.9% of the vault's spend, mostly from creator fees on its own throwaway coin.

  It needs no key, and it can be tried at every buyback interval. A second probe found that an inner bonding-curve hop of a multi-hop route also paid no creator fee, so curve buybacks may be exposed too.
- **Evidence.** `SCRATCH/sec-cpi/poc/poc-multihop-sandwich.mjs` and `SCRATCH/sec-cpi/poc/result.json`; the probe `SCRATCH/sec-cpi/poc/probe-multihop-curve-fees.mjs` and `SCRATCH/sec-cpi/poc/probe3.json`; the model `SCRATCH/sec-cpi/tools/sandwich_sim.py`.
- **Fix.** To be chosen after verification, with the auditor. Directions to weigh: set the cap and the floor from a price the vault recorded in an earlier slot instead of from the pool as the caller leaves it; stop counting the creator fee as a cost to a sandwicher (a multi-hop route can skip it), which shrinks the cap; or limit who may crank buybacks. Smaller buybacks lower the take per bundle but do not remove it. If confirmed, this is likely the most serious item in this report.

**U2 (probably SR-01). The stall rule can send holder rewards to buy and burn while the keeper is healthy.**

- **Applies to** coins whose launcher switched the stall rule on. It is the creator's opt-in rule and is off by default (`programs/vault/src/h_fallback.rs:1-4`; `apps/web/lib/launch-extras.ts:713`).
- **Where.** `programs/vault/src/util.rs:101-103`: only a round that takes at least a tenth of the bucket restarts the stall clock (also `h_rewards.rs:64-69`). `programs/vault/src/h_fallback.rs:21-47`: `release_stalled_rewards`, open to anyone. `constants.rs:97` (14 day minimum period) and `constants.rs:198` (0.05 SOL floor). On a SOL coin a leaf must be at least the rent-exempt minimum (`h_rewards.rs:49-52`), so the keeper's plan pays a holder only once their share reaches it, and smaller shares accrue off chain (`packages/sdk/src/rewards.ts:177`). The keeper's own stall task assumes it "can only fire" when the rewards task posted nothing (`apps/keeper/src/keeper.ts:1201-1206`), and it sends the release itself (`keeper.ts:1214-1217`).
- **What could happen.** On a coin with many small holders and modest fee income, each round is a small part of the bucket, so the clock never restarts. After the stall period the bucket goes to buy and burn, sent by the operator's own keeper. The shares the keeper had recorded as owed to small holders are dropped: the next round starts from no accruals (`apps/keeper/src/keeper.ts:1052-1056`, `packages/sdk/src/rewards.ts:411`). A rerun of the rewards lens's model for this report (the SDK's real `planEpoch`, a model of the program's clock, rent 650,240 lamports; not run on a validator):

  | Holders | Holder income a day | Release possible on day | Sent to burn | Recorded as owed |
  |---|---|---|---|---|
  | 1,000 | 0.01 SOL | 19.3 | 0.161 SOL | 0.158 SOL |
  | 1,000 | 0.03 SOL | 15.8 | 0.302 SOL | 0.298 SOL |
  | 5,000 | 0.1 SOL | 19.5 | 1.068 SOL | 0.968 SOL |
  | 1,000 or 2,000 | 0.1 SOL | no release in 90 days | none | none |

- **Evidence.** `SCRATCH/sec-rewards/sim/stall-sim2.mjs`; the rerun is saved at `SCRATCH/report/stall-sim2-rerun.txt`.
- **Fix.** To be chosen after verification. Directions: restart the clock on any round that pays every holder at or above the minimum leaf, or measure the tenth against what a round could pay rather than the whole bucket. Settle this before acting on MONEY-07, whose fix (the rule on by default) would spread U2 to every coin.

### 2.4 Confirmed: medium

**MONEY-01 with SR-05. A stolen rewards key keeps posting for at least 48 hours; the only brake is the guardian cancelling one round at a time.**

- **Where.** `programs/vault/src/h_core.rs:66-78` (a new rewards authority only by proposal plus a 48 hour lock, `constants.rs:78`); `h_core.rs:103-122` (apply and veto touch only the pending key); `ctx.rs:804-821` and `ctx.rs:925-952` (posting needs only the current key); `h_rewards.rs:39-48` and `h_rewards.rs:275-279` (one round per 24 hours per vault, at most half the bucket); `h_rewards.rs:209-229` and `h_rewards.rs:424-447` (each cancel handles one round); `docs/DEPLOY.md:48`, `:413`, `:433-434`, `:473`.
- **What could happen.** The rewards key is hot, a secret on Render (`docs/DEPLOY.md:48`). A thief can post a round on every coin at once, again 24 hours later, and race the replacement at 48 hours. Rounds the guardian does not cancel pay out 50%, then 25%, then 12.5% of each coin's holder bucket (87.5% in all), plus one fired dev tranche per dev round. Posted rounds stay claimable after the key changes. The guardian is an offline hardware key with no tool to cancel with (`docs/DEPLOY.md:413`: no SDK helper), spotting a bad round depends on a person reading it, and the keeper does not alert on rounds it did not post (SR-16). This trust is documented (`docs/V2_SPEC.md:1544`, row 1), but the response does not scale past a handful of coins.
- **Established by** reading every cited line. The money lens rated it low, the rewards lens medium; kept at medium because the key is hot and the exposure is most of every holder bucket on every coin.
- **Fix.** Add a guardian instruction that freezes the rewards authority at once (a platform flag, or setting it to the default key), so posting, dev posting and sampling are refused until a replacement is applied after its lock or the guardian unfreezes. Add a batched guardian cancel. Ship SDK helpers and a rehearsed runbook for both, plus the SR-16 alert. Optionally refuse posts while a replacement is pending.

**SR-02. Holder snapshots treat DEX and lending authority addresses as wallets; their share of every round goes to addresses nobody can spend from.**

- **Where.** `apps/keeper/src/snapshot.ts:24-35` (line 31 excludes an owner only if its account exists and is executable or not owned by the System Program); `snapshot.ts:42-50` (fixed exclusions); `apps/keeper/src/keeper.ts:720-731`; `keeper.ts:1142-1179` (claims cranked with no check); `docs/V2_SPEC.md:915-919`.
- **What could happen.** A pool's authority address has no account, or is an empty system account once it holds SOL, so the test above never excludes it. On mainnet on 2026-12-02 (slot 476,420,437) four such authorities were empty system accounts holding SOL: Raydium CPMM 1,274.76 SOL, Meteora DAMM v2 181.49 SOL, Meteora DBC 68.83 SOL, Raydium AMM v4 34.60 SOL. When a graduated platform coin gets a pool on such a venue, that pool's share of every round is paid, automatically, to an address that cannot spend it. The loss per round equals the share of eligible supply those pools hold.
- **Established by** a mainnet read (`SCRATCH/verify-rest/sr02-authorities.json`) and tracing the code from snapshot to claims.
- **Fix.** Exclude owners that are not on the ed25519 curve unless an allowlist names them. Ship a default exclusion list of known pool, lending and locker authorities on top of `EXTRA_EXCLUDED_OWNERS`. Record why each owner was excluded in the round file, make `verifyEpochFile` apply the same test, and never crank a claim to an off-curve holder.

**CPI-2. The inbox that holds every bucket signs pump.fun buys, and only balances are checked afterwards.**

- **Where.** `programs/vault/src/pump.rs:276` and `:288-310` (the inbox is a writable signer of the curve buy); `pump.rs:439` and `:458-480` (the pool buy); `h_trade.rs:115-138`, `:277-300`, `:435-458`; `util.rs:927-947` (`settle_sol`), `:954-977` (`settle_token`), `:223-234` (`assert_solvent`).
- **What could happen.** A signer's rights pass into whatever the called program calls next. A malicious pump.fun or PumpSwap upgrade could, inside one ordinary buyback, take ownership of the inbox (a system account with no data, signing at that moment) or approve itself to spend the inbox's token account, while leaving the balances exactly as the vault expects. The vault's checks pass, and the attacker drains every bucket of that coin later, not just one spend. Trust in pump.fun is documented (`docs/V2_SPEC.md:1549`, row 6), but pinned program ids do not protect against the pinned program itself.
- **Established by** reading code and standard runtime rules. Not run: it needs a patched pump.fun build at the pinned id.
- **Fix.** After each pump.fun or PumpSwap call the inbox signs, require the inbox to still be owned by the System Program with no data, and require every inbox token account passed in to have the inbox as owner, no delegate, normal state and no close authority (a few hundred compute units). The stronger option: trade from a separate per-vault buyer account funded with exactly the spend plus the cushion and swept back, so the account that holds the buckets never signs into pump.fun.

**SR-04. `verifyEpochFile` accepts whatever starting accruals and bucket a file states, so a forged round that pays the poster passes.**

- **Where.** `packages/sdk/src/rewards.ts:380-411` and `:491` (the plan is replayed from the file's own `bucket` and `accrualsBefore`); `packages/sdk/src/epoch-file.ts:102` and `:116`; `programs/vault/src/h_rewards.rs:92-105` (the posted event carries no bucket); `apps/keeper/src/keeper.ts:1059-1072`.
- **What could happen.** Files carry no closing accruals, the verifier never reads the previous file, and nothing ties the stated bucket to the chain. Accruals live only in the keeper's database, and a thief who took the rewards key from Render can usually reach that database too and publish a file that matches a forged root. In the second pass's run of the SDK's own plan (a 10 SOL bucket, 200 honest holders, one attacker holding 1 unit), honest accruals pay the attacker 0, while a forged starting accrual of 9 SOL pays it 4.5000 SOL of a 5.0000 SOL round, and the verifier reports no problem.
- **Established by** running the repo's `planEpoch` (`SCRATCH/verify-rest/sr03-sr04-check.mjs`).
- **Fix.** Add closing accruals to every round file. Have `verifyEpochFile` fetch the coin's previous file through `/epoch-files/<mint>/index.json` and require the opening accruals to equal the previous closing ones minus forfeits, changed only by a stall release it confirms on chain. Add the bucket before the round to the `RewardsEpochPosted` event (a program change, so before the audit freeze) and require the file's bucket to equal it. Run this check in a guardian watcher on every post.

**SR-03. The early-buy rule counts only trades, so a buy after the window, a transfer out and a sale elsewhere make sniped coins count in full.**

- **Where.** `packages/sdk/src/early.ts:576-580` (`countableBalance`), `early.ts:592-604`, `:621-628`; `apps/keeper/src/repo-holders.ts:158-176`; `apps/keeper/src/tasks/early.ts:239-240`; the promise at `docs/V3_SPEC.md:124-126`.
- **What could happen.** A sniper who bought S coins inside the window buys X more after it, sends X to a second wallet that sells them, and keeps the S window coins. The rule then counts the smaller of S and X, because a transfer out never lowers the "bought after the window" number. In the second pass's run of the SDK's own code, a wallet holding 50,000,000 window coins counted 0 without the trick and 50,000,000 with it. The cost to the sniper is one round trip of fees and slippage on X. The promise at `docs/V3_SPEC.md:124` does not hold.
- **Established by** running the repo's `computeEarlyWeights` (`SCRATCH/verify-rest/sr03-sr04-check.mjs`).
- **Fix.** Subtract the outflows that trades do not explain. With W the wallet's window position (from the early file) or a snapshot at the window's last slot: E = W + bought - sold, U = max(0, E - balance), countable = min(balance, max(0, bought - sold - U)). With loyalty samples, apply it per sample with that sample's balance. Or index Token-2022 transfers out of each wallet. Until fixed, say on the site that the rule can be bypassed for the cost of a round trip.

**SR-06. Cheap address spam stalls every keeper task, and an early-rule coin can lose its window read for good.**

- **Where.** `apps/keeper/src/keeper.ts:1247-1286` (`indexCoin` pages every signature of the vault address and reads each transaction, with no cap); `keeper.ts:998` (the same index run inline in rewards); `keeper.ts:1296-1338` (trades, at most 500 per venue per pass at line 1317); `keeper.ts:1467-1503` (one loop, 14 tasks in order, index second); `apps/keeper/src/main.ts:33-36` (`/healthz` fails when the loop is stale, and Render restarts the keeper); `apps/keeper/src/tasks/counted.ts:30` and `:63-69`; `apps/keeper/src/config.ts:280-281`; `packages/sdk/src/early.ts:200-221`.
- **What could happen.** Anyone can add transactions to an address's history for the base fee of 5,000 lamports. One spam transaction a second naming about 60 vault addresses costs about 0.432 SOL a day and keeps the keeper inside its index task, so collect, buyback, payouts, sampling, milestones, rewards and claims all wait. A keeper stuck there fails `/healthz`, is restarted, and runs into the same backlog again. About 20,000 transactions naming a new early-rule coin's curve before its window is read (about 0.1 SOL) make that read fail for ever (`EARLY_MAX_SIGNATURES`). Missed samples are not retaken, and milestone safety relies on honest readings during armed windows (`programs/vault/src/lib.rs:28-29`).
- **Established by** reading code; costs computed from the base fee.
- **Fix.** Give each task and coin a budget of items and time, and never run the index inline without one. Index vault events from the program's own history or a filtered stream instead of each vault address. Run rewards, sampling and milestones on their own schedule. Read the early window block by block over its at most 150 slots. Report task overrun apart from loop liveness, so `/healthz` does not restart a keeper in the middle of a backlog, and alert on overrun.

### 2.5 Confirmed: low

All established by reading code unless noted.

- **SA-1. The runbook puts the mainnet program keypair on this machine in two places; whoever deploys first at that id can take it.** Rated medium by the access lens, lowered to low on verification.
  - Where: `docs/DEPLOY.md:113` (same id on devnet and mainnet), `:121` (copy into `.keys/`), `:167` (only the `.keys/` copy is deleted), against `:41`, `:52`, `:462` and `:466`; `scripts/test-vault.sh:35-37` (a second copy at `target/deploy/bop_vault-keypair.json`, which exists today); `scripts/lib/testbed.sh:67-75`; `programs/vault/src/ctx.rs:15-36`.
  - What could happen: someone who reads either copy deploys first at the mainnet id. That is loud: the owner's deploy fails and `solana program show` prints a stranger as authority (DEPLOY 4.4 checks it), and `initialize_platform` needs the upgrade authority. The realistic cost is losing an id the audit pinned. Funds are at risk only if the site or keeper are pointed at an id the owner did not deploy. On 2026-12-02 nothing was deployed on mainnet at the current test id `2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW`.
  - Fix: make the mainnet program keypair offline and never copy it into the repository. Load the program in the test bed with `solana-test-validator --upgradeable-program <id> <so> <authority>`, as `scripts/spike/start-validator.sh` does for pump.fun, so tests need no program keypair. If the devnet keypair is reused, delete both copies and treat the id as burned if either was ever readable. Claim the mainnet id early. Make the keeper and site refuse to run unless the program's upgrade authority and data hash match pinned values.
- **SA-2 with MONEY-04. The admin handover path does not keep admin, guardian and rewards authority apart.**
  - Where: `programs/vault/src/h_core.rs:58-61`, `:95-101`, `:124-133`, `:70-77`; `ctx.rs:50-60`; `docs/DEPLOY.md:47`; `programs/vault/src/lib.rs:57-58`.
  - What could happen: by operator mistake or collusion (each route needs the second key's own signature), the guardian or the hot rewards key can become the admin. One key then proposes and vetoes rewards-authority changes, which removes the only brake in MONEY-01.
  - Fix: in `update_platform` refuse a new admin equal to the guardian, the rewards authority or the pending rewards authority; in `accept_admin` refuse a pending admin equal to the guardian or the rewards authority; in `set_guardian` also refuse the pending admin; refuse a rewards-authority proposal equal to the admin or the pending admin; re-check all of these in `apply_rewards_authority`.
- **SA-3, with the test-build half of SR-19. The short-time-lock test build carries the production program id; only a manual check keeps it off mainnet.**
  - Where: `programs/vault/src/constants.rs:108-131`; `h_core.rs:27-28` (a log line only); `lib.rs:52` (one `declare_id!` for both builds); `programs/vault/Cargo.toml:22`; `scripts/test-vault.sh:46-48`; `docs/DEPLOY.md:131-145`.
  - What could happen: in the test build the rewards-authority lock is 8 seconds, the claim delay 6 seconds and the claim-window floor 5 seconds. Deployed by mistake, the guardian's veto and every time promise are void. If the second build in `scripts/test-vault.sh` fails, `target/deploy/bop_vault.so` stays the test build. Today the DEPLOY 4.3 check passes: 0 "TEST BUILD" strings in `bop_vault.so`, 1 in `bop_vault.test.so`.
  - Fix: give the test build its own program id, so a test binary at the production address fails every instruction; build it in its own target folder; keep the DEPLOY 4.3 check and pin the audited hash. Optionally store the time-lock values in the platform account at init and have the keeper and site refuse values below production.
- **SA-4. Only the guardian can replace the guardian; a lost or hostile guardian needs a program upgrade.**
  - Where: `programs/vault/src/ctx.rs:80-91`, `h_core.rs:124-133`, `h_core.rs:115-122`, `h_milestones.rs:357-373`; `docs/DEPLOY.md:433-434`.
  - What could happen: with the guardian key lost, nothing can cancel a stolen rewards key's rounds during the 48 hour rotation. With it stolen, the thief can veto every rotation, cancel every round, abandon every sampling period and keep the role; it cannot move money.
  - Fix: let the admin propose a new guardian that takes over after a long delay (for example 7 days) unless the current guardian vetoes; or name the upgrade authority as the recovery path in the runbook and rehearse it on devnet.
- **MONEY-02. The fallback latch can book bonding-phase fees under the graduated split.**
  - Where: `programs/vault/src/h_core.rs:999-1034` (the attached branch checks only the curve's waiting fee, line 1023); `h_core.rs:858-865`; `pump.rs:140-176` and `:178-215` (pump.fun's sweep and collect need no inbox signature); `docs/V2_SPEC.md:381-383` (a documented residual).
  - What could happen: anyone can sweep the curve's creator fee into pump.fun's creator vault for the inbox, so the curve reads 0 while those fees have not reached the inbox. If nobody collects in the hour after completion (SR-06 spam is one way to arrange that), the latch closes and the next pool collect books those curve-phase fees under the graduated split. Bounded by the curve-phase fees uncollected at completion.
  - Fix: in the attached branch pass pump.fun's creator vault for the inbox (and its quote account on a token quote) and require it to hold no more than its rent-exempt minimum before latching.
- **CPI-3. On SOL coins one account of the curve buyback and the dev buy is not pinned, yet it is passed writable into a call the inbox signs.**
  - Where: `programs/vault/src/ctx.rs:469-471` (BuybackAndBurn) and `:642-644` (DevBuy); `h_trade.rs:56-58` and `:404-406` (checked only for token quotes); `pump.rs:278`; compare `ctx.rs:520-526`, where the pool buyback pins it.
  - What could happen: harmless while pump.fun ignores the account on SOL coins (a probe on the snapshot accepted a random address). If pump.fun ever pays a refund, a partial fill or cashback there, a cranker could pass its own account and receive it, and the vault would count it as spent.
  - Fix: pin it to the inbox's associated quote account for every quote kind, as the pool buyback already does.
- **SR-08. A guardian cancel after claims began pays early claimers again and drops the cancelled leaves from accruals.**
  - Where: `programs/vault/src/h_rewards.rs:209-229`, `:424-447`; `apps/keeper/src/repo.ts:448-449`, `:554-566`; `apps/keeper/src/keeper.ts:1080-1098`.
  - What could happen: on fee rounds, accruals were reduced when the round was confirmed and are not restored on cancel, and the returned money is shared again, including with holders who already claimed. On dev rounds: 100 split 50/50, A claims 50, the cancel returns 50, the re-plan gives 25 each, so A ends with 75 and B with 25. Needs a cancel after claims open.
  - Fix: on a cancel, restore each unclaimed leaf to its holder's accruals; for dev rounds, carry the unclaimed leaves into the re-plan and subtract what each holder already claimed from the same milestone.
- **SR-10. A round that landed but was recorded as abandoned is never reconciled or expired by the keeper.** Not reproduced: the trigger depends on RPC behaviour.
  - Where: `apps/keeper/src/keeper.ts:1122-1133`, `:866-890`; `apps/keeper/src/chain.ts:283-287`, `:311-314`; `apps/keeper/src/repo.ts:576-587`.
  - What could happen: a send that errors after the node forwarded it, or a status read from a lagging node, makes the keeper delete a round that may still land. If it lands, its total stays reserved until someone expires it, and if anyone saved its file its leaves can be claimed while the next round pays the same accruals again.
  - Fix: before abandoning, wait until the blockhash has expired on the node that took the send, then read the epoch account and `next_epoch` again; reconcile every epoch id below `next_epoch`, not only database rows; alert on a landed epoch with an unexpected root.
- **SR-11. Retrying a mode-0 round reuses the sample id, so the published sample is not the one the round used.**
  - Where: `apps/keeper/src/keeper.ts:1016`, `:1026`, `:733-738`, `:1412-1417`; `apps/keeper/src/repo.ts:622-627`.
  - What could happen: after an abandoned post the same id is cut again from a new snapshot, but the database keeps the old sample, so `verifyEpochFile` reports that the file does not match its root and invites a cancel of a correct round (with SR-08's losses).
  - Fix: put the snapshot slot or a nonce into the id, or reuse the stored body when the row already exists.
- **SR-12. Samples are read without a minimum context slot.**
  - Where: `apps/keeper/src/snapshot.ts:8-22`; `apps/keeper/src/keeper.ts:766`, `:794-799`, `:736`; `packages/sdk/src/rewards.ts:434`.
  - What could happen: behind a load-balanced RPC the snapshot can come from a node below the target slot. The sample is stored, never retaken, and every round that uses it fails verification.
  - Fix: pass `minContextSlot` set to the target and refuse to store a sample read below it.
- **SR-13. One failing claim blocks its whole batch on every pass.**
  - Where: `apps/keeper/src/keeper.ts:1142-1179`; `apps/keeper/src/repo.ts:593-596`.
  - What could happen: one bad claim fails the transaction's preflight, and the same batch forms again next pass. Blocked holders can still claim themselves; otherwise their leaves expire and go back to the bucket, and expiry does not restore accruals (`repo.ts:448-449`).
  - Fix: simulate each claim before batching, drop the failing ones and back off per leaf; after a failed batch, retry one claim per transaction.
- **SR-14. The program-owned check runs over every dust holder before the minimum balance is applied.** Rent read on mainnet 2026-12-02.
  - Where: `apps/keeper/src/keeper.ts:728-730`; `apps/keeper/src/snapshot.ts:25-35`.
  - What could happen: 100,000 one-unit accounts (about 149 SOL of refundable rent at today's mainnet rent) add 1,000 RPC calls to every snapshot of that coin. Popular coins reach this naturally.
  - Fix: apply the minimum balance and the exclusion set before the program-owned check.
- **SR-15. Samples of an open sampling period are public as soon as they are taken.**
  - Where: `apps/keeper/src/keeper.ts:1412-1417`; `apps/keeper/src/health.ts:29-41`; `render.yaml:103-120` (a public web service); `packages/sdk/src/rewards.ts:50-60` (one target per stratum).
  - What could happen: a poller sees a sample appear, learns that no other sample can come before the next stratum, and can stay out of the coin for the rest of this one while keeping its average.
  - Fix: serve a sample only after its period is revealed, and answer 404 the same way before that.
- **SR-16. The keeper never alerts on a reward round it did not post.**
  - Where: `apps/keeper/src/repo.ts:442-447`; `apps/keeper/src/keeper.ts:866-890`; `docs/DEPLOY.md:472` (the alert is an open checklist line).
  - What could happen: a round posted with a stolen key matches no row and is dropped silently. The keeper's own next post then fails as too soon and is abandoned without an alert. This is the signal the guardian's 24 hour window depends on.
  - Fix: log an ALERT and fail `/healthz` on any posted round that is not one of the keeper's pending or posted rows; compare `next_epoch` with the database on every rewards pass.
- **SR-17. The trusted root is built from one RPC provider's answer, and plain http is accepted.**
  - Where: `apps/keeper/src/config.ts:181-187`; `apps/keeper/src/snapshot.ts:8-22`.
  - What could happen: a compromised provider, or a man in the middle on http, returns token accounts that credit chosen wallets. The keeper signs a root that pays them (up to half a bucket a day), and the file still verifies, because nothing checks balances against an archive.
  - Fix: require https on mainnet; cross-check each snapshot's total against the token supply minus excluded accounts and against a second provider; alert on large changes in the holder set between samples.

### 2.6 Confirmed: info

- **SA-5. Treasury and admin changes take effect at once.** `programs/vault/src/h_core.rs:58-65`, `:95-101`; `h_rewards.rs:506-541`; `docs/DEPLOY.md:46`. Documented as intended. A stolen admin key redirects every unpaid platform bucket and can move the admin role; holder, team, reserve and buyback buckets stay out of reach. Fix (optional): time-lock both changes with a guardian veto, or pay platform buckets often.
- **SA-6. `register_held_share` checks that the vault does not exist, not that the coin does not.** `programs/vault/src/h_held.rs:20-35`; `ctx.rs:1132-1146`; `state.rs:326-331`; `h_core.rs:328-332`; `apps/keeper/src/repo.ts:463-468`. No money at risk; an indexer could show a dead claim link. Fix: refuse when pump.fun owns the bonding-curve address, or correct the comments; show a share only once a team names it.
- **SA-7. A held share for an unused slot locks its rent while the vault exists.** `programs/vault/src/h_held.rs:165-175`, `:84-86`, `:143-145`. A few thousandths of a SOL each. Fix: allow `close_held_share` when the slot is unused or holds another wallet.
- **SA-8. Team wallets may be accounts of this program that someone else can close.** `programs/vault/src/h_core.rs:243-258`, `:1236-1253`; `h_held.rs:95`; `h_rewards.rs:461-475`, `:484-486`; `ctx.rs:880-911`. An epoch address accepted as a team wallet is paid, then closed to the rewards authority, team money included. Only the launcher picks team wallets, and the stated reason (keeping version 2 vaults working) does not apply because nothing is deployed. Fix: refuse wallets owned by this program except the slot's own held share at init; remove the version 2 exception, its test and the comment.
- **SA-9 with MONEY-08. A custom-pair vault whose authority never binds, or loses its key, strands its creator fees and cannot be closed.** `programs/vault/src/state.rs:66-67`; `h_core.rs:530`, `:660-671`, `:704`; `util.rs:494-500`, `:551-561`; `ctx.rs:194-203`. Needs a hand-built launch or a lost key. Fix: store the seed range at init and let anyone bind inside it, or add a two-step authority handover; say on the launch page that the launcher key cannot be recovered.
- **MONEY-03. Lifetime counters use checked adds.** `programs/vault/src/util.rs:703-705`; `h_rewards.rs:122`, `:152`, `:479`, `:514`; `h_trade.rs:171-172`, `:338-339`; `h_milestones.rs:234`; `h_fallback.rs:96`; `util.rs:435-441`. A hostile quote issuer could eventually stop booking, though not with one mint (SPL caps supply). That issuer can already inflate the quote (`docs/V2_SPEC.md:1550`, row 7). Fix: saturating adds for the lifetime counters; keep checked math for the buckets and `total_reserve_booked`.
- **MONEY-05. On a custom pair the unused rent prepayment can never be recovered.** `programs/vault/src/util.rs:356-380`; `h_core.rs:1116-1121`, `:686-689`; `constants.rs:167` (12,000,000 lamports). Fix: let the vault authority reclaim it once pump.fun's one-time accounts exist, or call it a cost, not a deposit, on the launch page.
- **MONEY-06. The vault's own buybacks pay pump.fun's creator fee back to the inbox, where it is split again.** `programs/vault/src/h_trade.rs:115-138`, `:277-300`; `util.rs:638-705`. The accounting is exact; the team receives its creator share of money meant to be burned. Fix: disclose it next to the split.
- **MONEY-07. With the stall rule off (the default), the holder bucket and fired dev tranches have no exit if the rewards authority stops for good.** `programs/vault/src/h_fallback.rs:25`, `:61`; `h_rewards.rs:16-107`, `:241-323`; `apps/web/lib/launch-extras.ts:713`; `docs/V2_SPEC.md:1544-1545`, `:1554`. Fix: default the rule on only after U2 is settled, or add a long fixed fallback in the program (for example 365 days); say in trust rows 1 and 2 that this money has no exit without the rewards authority.
- **MONEY-09 with CPI-7. Value the program can never move.** `programs/vault/src/h_trade.rs:115-138`, `:277-300`; `ctx.rs:449`, `:612`, `:622`; `constants.rs:47`; `util.rs:778-795`, `:816-836`, `:857`; `h_trade.rs:61`, `:203-204`; `docs/pump-fun-modifiable-surface.md:51`, `:180`. After graduation the buyback bucket can only be spent on the canonical PumpSwap pool, so it waits for ever if pump.fun disables pool buys, changes its migration target or returns a zero fee, and on an immutable program it is locked for good. Smaller items: rents on an active vault, buyback dust under the minimum spend, and whether vault trades earn pump.fun's volume incentives. Fix: keep the upgrade path in a multisig as the remedy (and decide against immutability while this holds), or add a time-locked fallback for a buyback bucket no buyback could touch for a full period; disclose the rest.
- **MONEY-10. SOL pool buybacks cannot create a missing fee-recipient WSOL account.** `programs/vault/src/util.rs:322-345` (early return at 332-334); `h_trade.rs:237-246`. Liveness only; anyone can create the account cheaply. Fix: drop the SOL early return on the pool path, or have the keeper pick a recipient whose account exists.
- **CPI-4. The coin's own Token-2022 mint is not checked for extensions or authorities at binding.** `programs/vault/src/util.rs:420`, compare `util.rs:449-475`. Needs pump.fun to change `create_v2`. Fix: apply the same extension allow-list to the coin mint and require no mint authority and no freeze authority.
- **CPI-5. Fee view return data is accepted at any length of 24 bytes or more.** `programs/vault/src/pump.rs:550`; bounded by `util.rs:816-836` and `constants.rs:26-28`. A fee program upgrade that inserts a field would be misread silently. Fix: require exactly 24 bytes (buybacks stop on a mismatch), or bound each field; alert on invalid fee data.
- **SR-07. A small round that takes the bucket under the floor leaves the stall clock running.** `programs/vault/src/h_rewards.rs:60-69`; `util.rs:97-114`; `h_fallback.rs:26-32`. The stall release can come earlier by at most the time spent under the floor; nothing leaves the vault. Fix: call `touch_rewards_due` after every post.
- **SR-09. Any dev round restarts the burn clock of every fired tranche.** `programs/vault/src/h_fallback.rs:66-69`; `h_rewards.rs:275-279`. The trusted poster can keep tranches from ever burning with tiny rounds. Fix: keep the last post time per milestone, or require a minimum share of the tranche.
- **SR-18. One secret can hold both hot roles and every future sample target, and `/healthz` publishes task error text.** `apps/keeper/src/config.ts:194`, `:198-200`; `apps/keeper/src/main.ts:33-53`; `apps/keeper/src/log.ts:41`. Checked: with web3.js 1.99.0 an unreachable RPC does not put its URL into the error text (`SCRATCH/verify-rest/sr18-rpc-url-leak.mjs`). Fix: refuse to start on mainnet when the two keys are the same or `SAMPLE_MASTER_SECRET` is unset; publish only task names, times and an error code.
- **SR-19 (rent half). Mainnet rent is now 650,240 lamports for 0 bytes, not the 890,880 the SDK and docs hard-code.** `packages/sdk/src/constants.ts:37` (used by `state.ts:266`, `launch.ts:714`, `crank.ts:682-698`); `apps/keeper/src/keeper.ts:991`; the program reads rent live (`programs/vault/src/util.rs:203-213`, `h_core.rs:468`); `docs/DEPLOY.md:411`. Read on mainnet 2026-12-02: 650,240 (0 bytes) and 1,488,440 (165 bytes). The SDK underestimates a SOL vault's unbooked income by 240,640 lamports. If rent rises again, SOL inboxes without slack fail their solvency check until topped up, and a keeper with a cached lower rent plans leaves that can never be claimed. Fix: read rent from the cluster everywhere, re-read it on each rewards pass, update the docs, and keep a little slack on each SOL inbox.

### 2.7 Ruled out or re-rated

So the auditor sees these were looked at:

- **CPI-6, refuted: "the pool's attached check ignores `Pool.is_holder_reward`".** Offset 270 is that flag (`packages/sdk/idl/pump/pump_amm.json`). But PumpSwap's own rule 6076 requires a holder-reward pool's coin creator to be pump.fun's holder-rewards address, which can never be the inbox. Such a pool already fails the `coin_creator == inbox` check, so the vault treats it as detached (`programs/vault/src/h_core.rs:903-906`, `:1059-1061`). No fix needed; reading the flag anyway would be harmless extra defence.
- **SA-1, lowered from medium to low:** a squat is loud and is caught before `initialize_platform` (see 2.5).
- **MONEY-03, exploit overstated:** one mint cannot overflow the counters; kept as info.
- **MONEY-07, documentation point weaker than reported:** trust row 2 already trusts the rewards authority for "being up".
- **CPI-4, info rather than low:** it needs pump.fun to change `create_v2`.
- **SR-18, suspected leak of the RPC URL through `/healthz`:** checked and not seen.
- **MONEY-01 (low) and SR-05 (medium):** the same missing brake; kept at medium.

### 2.8 What the lenses checked and found fine

From the access lens (all 51 instructions, their contexts and handlers, and the pump.fun IDLs in `packages/sdk/idl/pump/`):

- `initialize_platform` runs once, only for the program's upgrade authority, and refuses default keys, a fee above 10%, a claim window outside 3 to 365 days, and a guardian equal to the admin or the rewards authority (`programs/vault/src/ctx.rs:19-34`, `h_core.rs:20-26`).
- Every role-gated instruction checks its signer against the role stored on the platform or vault. The admin handover is two steps (`ctx.rs:50-60`). The rewards authority changes only through a proposal, a 48 hour lock and an apply, and the guardian can veto before the apply (`h_core.rs:66-78`, `:103-122`).
- Every account the program owns is found by canonical-bump seeds from the vault's own mint, so look-alike vaults, inboxes, epochs or held shares cannot be passed in, and the seed prefixes cannot collide.
- Money leaves only to addresses fixed by the vault or platform, or named in a proven merkle leaf: a team slot, the treasury, a leaf holder, the creator wallet. Mint, quote and token-account substitution are blocked by address checks wherever money moves. pump.fun accounts are pinned, derived, or checked by pump.fun per its IDL.
- The rewards-authority limits hold: at most half the bucket, one round per 24 hours per vault, claims 24 hours after posting, guardian cancel until expiry, at most 64,000 leaves, proofs of at most 16 hashes, separated leaf and node hashing, a claim bitmap (`h_rewards.rs:26-59`, `util.rs:1034-1088`).
- Permissionless cranks only move money between buckets or to fixed recipients; `refund_rent` is bounded (`util.rs:356-380`). `observe_market` must be alone at the top level of its transaction (`h_milestones.rs:26-42`). Every one of the 124 error variants is used.

From the money lens:

- The split conserves value exactly: shares round down, and the dust stays unbooked and joins the next income (`programs/vault/src/util.rs:638-728`). A 200,000-case random test added in a scratch copy agreed, and the program's 29 Rust unit tests passed there.
- Overflow checks are on in the release profile (`Cargo.toml:7`), products use 128-bit math, casts are checked and divisions by zero are guarded.
- The 0.01 SOL cushion comes back in the same instruction, minus only the rent pump.fun really charged (`util.rs:927-977`). Solvency is checked after every payout, and no account the program controls can fall below its rent-exempt minimum.
- No double payout, no double claim, no claim after a cancel; the cancel and expire windows do not overlap. Holder bucket, dev lock, burn reserve, hold and held-share bookkeeping conserve value, and coins are isolated from each other.

From the mainnet reads: nothing is deployed at the current test program id, and the local production binary has no "TEST BUILD" string while the test binary has one.

The CPI lens's and the rewards lens's own "found fine" notes did not reach this report; their findings above show what they read.

### 2.9 What nobody covered

- **Fuzzing or property tests across instructions.** The only new random test covers the split.
- **Mainnet's runtime.** The tests ran on `solana-test-validator` 2.1.0 with every feature on. The mainnet RPC node reports solana-core 4.4.2, and 24 features that the 2.1.0 tools know are inactive there (read 2026-12-02, `SCRATCH/pump-mainnet/cli/features.json`), among them the one that raises the per-transaction account limit from 64 to 128. Nobody checked the largest transactions (a launch with a dev buy, batched claims) against that, or compute use under mainnet's runtime. Mainnet's lower rent (SR-19) is one visible sign of this gap.
- **Economics beyond U1:** the cost of faking milestones (documented at `docs/V2_SPEC.md:817`), the fill rule, and impact caps on low-fee pool tiers were not re-examined.
- **Token-2022 extension parsing for quote kind 3:** skimmed only.
- **pump.fun's own code:** its checks were taken from the vendored IDLs and `docs/pump-fun-modifiable-surface.md`, not its bytecode. A stranger calling `create_fee_sharing_config` was not tested.
- **Outside the program:** the site (`apps/web`: API routes, uploads, metadata serving, wallet flows), poomp (`apps/poomp`), Render secrets and who can read them, database roles (all services use the owner role, `docs/DEPLOY.md:481`), the lookup table's authority, and devnet state.
- **Real wallets:** Phantom, Solflare and Backpack were never tested (`docs/DEPLOY.md:491`).
- **The production build:** it has never run with its real time locks, not even locally (`docs/DEPLOY.md:511`, `:629`; `docs/V3_SPEC.md:98`).

## 3. pump.fun on mainnet today versus what the tests ran on

Checked read-only on 2026-12-02 at about 03:05 UTC (mainnet slot 476,411,235), about 60 requests, nothing signed or simulated.

| Thing | Tests ran on (snapshot 2026-11-28) | Mainnet, 2026-12-02 | Matters? |
|---|---|---|---|
| Pump `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` | sha256 `4df2b92842f6b6c0ed8e44c0834615e088c0cf362994c8b58dfdd1ce68ad266f` | Same bytes (0 differing in the 10,485,715-byte dump). Last deployed slot 474,715,515, 2026-11-27 22:20 UTC, 15 hours before the snapshot | No |
| PumpSwap `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` | sha256 `c75b6c042e6111965915ebafaba02fd4b241ff508326f6d7c83873910bba1722` | Same bytes. Last deployed slot 471,854,493, 2026-11-20 | No |
| Fee program `pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ` | sha256 `303fd7a4540bcd42e9ce715cb7ee5bcde9a1dae27605955d6a45228ed9503e73` | Same bytes. Last deployed slot 471,854,409, 2026-11-20 | No |
| Mayhem `MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e` | sha256 `a87fa9f866272514e6acb852b668c4a08aeb173d56c883039991d114d1199bdb` | Same bytes. Last deployed slot 452,655,053, 2026-10-02 | No, but the keeper does not watch it |
| pump Global, PumpSwap GlobalConfig, both FeeConfigs, fee program global, both volume accumulators, WSOL mint | fixture bytes | Byte for byte the same | No |
| QuoteControl (tokens pump.fun accepts as a quote) | 229 mints | 205 mints: 25 removed (including what look like tokenized-stock mints), 1 added; the tests' DOGE mint is still listed | Only for quote-control pairs |
| New bonding curves | 206 bytes | 206 bytes, at the offsets `programs/vault/src/pump.rs:100-120` reads | No |
| Canonical pools | 301 bytes | 301 bytes, at the offsets `pump.rs:368-388` reads | No |
| Old bonding curves | not in the tests | 256 bytes, all zero past byte 150 | Only if one is used as the compat check's sample mint |
| Fees | curve 0/95/30 bps (LP, protocol, creator), one tier; pool 25 tiers from 2/93/30 to 20/5/5 at 98,240 SOL market cap | Same | No |
| SDK `checkPumpCompat` with program hashing | not applicable | ok, no problems; one warning: no read-only survey of mainnet is recorded (`packages/sdk/src/generated/pump-caps.ts:43`) | Fill the row (A6) |
| Runtime | `solana-test-validator` 2.1.0, every feature on | solana-core 4.4.2, feature set 2681577653, 24 known features inactive (among them the one that raises the account limit per transaction from 64 to 128), rent 650,240 lamports for 0 bytes instead of 890,880 | Not checked: see 2.9 and SR-19 |
| Transaction versions | legacy and version 0 | Version 1 now appears: 2 of the 7 newest pump.fun transactions near slot 476,412,859 | **Yes: a blocker** |

What this means:

1. **Today the vault is expected to work against mainnet pump.fun.** The code the vault calls is byte for byte the tested code, so `sweep_creator_fee`, `collect_creator_fee_v2`, `buy_exact_quote_in_v3`, PumpSwap's buy and the fee view behave as in the tests (`programs/vault/src/pump.rs:139-312`, `:425-482`, `:524-561`, `:597-689`). The pump.fun side needs no re-test until pump.fun redeploys.
2. **Blocker: version 1 transactions.** Every reader in the keeper and SDK asks for version 0 at most: `apps/keeper/src/keeper.ts:1267` (index) and `:1325` (trades), `apps/keeper/src/chain.ts:126`, `packages/sdk/src/early.ts:277`, `:333` and `:674`, `packages/sdk/src/trade.ts:1044`, and `packages/sdk/src/rewards.ts:351` (stall-release confirmation). The RPC refuses such a read with error -32015, seen directly. On mainnet a coin's trade index and event index stop for good at its first version 1 transaction (their cursors only move past transactions they read); the early-window read retries for ever, so reward rounds of an early-rule coin wait (`apps/keeper/src/keeper.ts:917-929`), until the stall rule takes the bucket where that rule is on; and a stall release in a version 1 transaction cannot be confirmed. The repo's web3.js 1.99.0 already decodes version 1, so the fix looks small, but the 2.1.0 test validator cannot make version 1 transactions. Test the fix against the recorded one: `SCRATCH/pump-mainnet/txs/v1-sample.json`.
3. **Today's match lasts until pump.fun's next deploy.** All four programs share one upgrade authority, `7gZufwwAo17y5kg8FMyJy2phgpvv9RSdzWtdXiWHjFr8`. Whether it is one key or a multisig was not checked, and no on-chain notice or delay is visible. Recent deploys came about a week apart.
4. **What the keeper's hourly watch catches.** On a fresh mainnet database it reports ok with three "no acknowledged build" notes plus the survey warning, at info level, with no chip on the site; after `npm --prefix apps/keeper run ack-upstream` only the survey warning stays. It catches a redeploy of Pump, PumpSwap or the fee program and changes to four settings. It never catches Mayhem, PumpSwap's fee tiers, the quote-control list (already changed since the snapshot) or the version 1 problem (`packages/sdk/src/compat.ts:113-117`).
5. **Devnet is a different pump.fun.** Devnet's build is older, with curves 100 times smaller, no USDC and no quote-control pairs (`docs/DEPLOY.md:85-98`). A devnet rehearsal tests the platform and the people, not pump.fun's mainnet trading code.
6. **RPC.** The public endpoint answered the keeper's exact holder-snapshot call once (60,178 token accounts in 4.7 seconds, `SCRATCH/checklist/gpa-probe2.txt`), but the checklist pass notes that Solana publishes that endpoint as not for production use.

Evidence: `SCRATCH/pump-mainnet/` (program dumps, `accounts/compare.json`, `compat-report.json`, `decoded-config.json`, `sample-markets.json`, `txs/v1-sample.json`, a refreshed fixture folder `fixtures-mainnet-2026-12-02`, and the scripts in `tools/`), and `SCRATCH/checklist/`.

## 4. The checklist

Who: **Claude Code**, the **Owner**, or **External** (a firm or professional the owner hires). Status is as of 2026-12-02. "Blocks" names what cannot happen until the item is done. Items A1 to A6, L1, K1 to K7, M1 to M5, R1 and R2 come from the checklist pass; the rest are rebuilt from `docs/DEPLOY.md` section 9 and the findings in section 2. `docs/DEPLOY.md:451` still applies: do not set the mainnet approval phrase until every line has a name and a date.

Already in place:

- The site switches nothing on for mainnet without the exact approval phrase (`apps/web/lib/config.ts:10`, checked at `:65-68`); its tests passed 9 of 9 in the checklist pass, and the mainnet genesis hash read on 2026-12-02 matches `apps/web/lib/config.ts:13`.
- `bop-crank` stops on mainnet (`apps/keeper/src/crank-main.ts:539-541`).
- The devnet init script refuses mainnet by genesis hash (`docs/DEPLOY.md:220`). It exists only as text in `docs/DEPLOY.md:181-297`, not as a file in the repository.
- The production and TEST binaries can be told apart (`docs/DEPLOY.md:143`).
- Not in place: **the keeper has no network check at all** (`apps/keeper/src/main.ts`, `apps/keeper/src/config.ts`).

### 4.1 Review, build and tests

| ID | Item | Who | Status | Blocks |
|---|---|---|---|---|
| A1 | Independent audit of `programs/vault` on the frozen commit and binary hash; findings fixed and re-audited (`docs/DEPLOY.md:455`). Claude Code prepares the package: freeze tag, hash, threat model from `programs/vault/src/lib.rs:23-30` and the specs, known limits, how to run the suites on private ports, and this report's evidence files. | External (Owner hires); Claude Code prepares and fixes | Not started | S1. Any program change after the freeze reopens it |
| A2 | Review of the keeper's rewards path and the SDK math the program trusts: snapshot, plan, merkle, round files, early rule, sampling seed, `verifyEpochFile` (`docs/DEPLOY.md:456`). | External; Claude Code fixes | Not started | Holder rewards on mainnet |
| A3 | Reproducible build in CI with solana-verify, without `short-timelocks`, checked for the "TEST BUILD" string, hash published; deploy only that artifact; upload the verification after deploy (`docs/DEPLOY.md:457`). Docker and solana-verify are not installed here, the root `Cargo.toml` has no `[workspace.metadata.cli]` block, and a macOS build will not match a Docker build byte for byte. | Claude Code; Owner decides visibility (decision 11) | Not started | A1 hash, S1 |
| A4 | Mainnet program id in `programs/vault/src/lib.rs:52` and `Anchor.toml:9`, IDL regenerated, every suite rerun with the new id (never done before, `docs/DEPLOY.md:131`), in one pre-freeze commit with every program change in 4.2 below. | Owner gives the public key only; Claude Code | Not started | A1 freeze, A3 |
| A5 | The production build tested with its real time locks: a functional run on a private validator, and time-travel tests of the 24 hour, 48 hour, 3 day, 14 day and longer periods (`docs/DEPLOY.md:511`, `:629`; `docs/V3_SPEC.md:98`). | Claude Code; Owner approves a test dependency (decision 18) | Not started | Confidence for A1 and S1 |
| A6 | pump.fun watch: re-snapshot at the freeze and right before deploy, rerun the suites, fill the mainnet survey row (`packages/sdk/src/generated/pump-caps.ts:43`); name the person who owns "pump.fun changed" (`docs/DEPLOY.md:507`). | Claude Code; Owner names the person | Partly: mainnet matched the snapshot on 2026-12-02 | S1 if pump.fun changes what the vault calls |
| A7 | Rerun the suites on a validator with mainnet's inactive features turned off, and measure the largest transactions against the 64-account limit; bump the toolchain if A3 needs it. | Claude Code | Not started | S1 |

### 4.2 Program changes before the audit freeze (each with a regression test)

| ID | Item | Who | Status | Blocks |
|---|---|---|---|---|
| PF1 | Verify U1 and U2; fix what is confirmed. | Claude Code; the auditor reviews | Not started | A1 freeze |
| PF2 | MONEY-01: a guardian freeze of the rewards authority and a batched cancel, with SDK helpers. | Claude Code; Owner picks the design (decision 6) | Not started | A1 freeze, holder rewards |
| PF3 | CPI-2: checks after every pump.fun call the inbox signs, or a separate buyer account. | Claude Code | Not started | A1 freeze |
| PF4 | SA-2 and SA-4: keep the roles apart; a guardian replacement path or a documented upgrade path. | Claude Code; Owner (decision 7) | Not started | A1 freeze |
| PF5 | SA-3: the test build gets its own program id and its own build folder. | Claude Code | Not started | A1 freeze, A3 |
| PF6 | SR-04, program half: the bucket before the round in `RewardsEpochPosted`. | Claude Code | Not started | A1 freeze |
| PF7 | The program lows and infos the owner chooses to fix: MONEY-02, CPI-3, CPI-4, CPI-5, MONEY-03, MONEY-05, MONEY-07, MONEY-09, MONEY-10, SA-5 to SA-9, SR-07, SR-09. Anything left unfixed goes into the audit scope as accepted. | Claude Code; Owner chooses (decision 8) | Not started | A1 freeze |
| P1 | Emergency stop: the program has no pause (`programs/vault/src/state.rs:9-32`); add one, or rely on a multisig upgrade. | Owner decides (decision 5); Claude Code builds | Not started | A1 freeze |
| P2 | A security contact embedded in the program, so researchers know where to report. | Owner decides (decision 19); Claude Code | Not started | A1 freeze |

### 4.3 Keeper, SDK, site and tools

| ID | Item | Who | Status | Blocks |
|---|---|---|---|---|
| KF1 | Read version 1 transactions in every reader listed in section 3, tested against the recorded mainnet transaction. | Claude Code | Not started | S1 |
| KF2 | SR-02: exclude off-curve owners, ship a default exclusion list, apply the same test in `verifyEpochFile`. | Claude Code | Not started | Holder rewards |
| KF3 | SR-04, keeper half: closing accruals in round files, the chained check in `verifyEpochFile`, a guardian watcher that runs it. | Claude Code | Not started | Holder rewards |
| KF4 | SR-03: fix the early rule, or say on the site that it can be bypassed. | Claude Code; Owner (decision 8) | Not started | Offering the early rule |
| KF5 | SR-06: task budgets, indexing from the program's history, a `/healthz` that separates overrun from liveness. | Claude Code | Not started | S1 |
| KF6 | SR-16 and SR-18: alert on foreign rounds; refuse shared hot keys and a missing `SAMPLE_MASTER_SECRET`; trim `/healthz`. | Claude Code | Not started | M2, M3 |
| KF7 | The other keeper lows: SR-08, SR-10 to SR-15, SR-17, SR-19. | Claude Code | Not started | Holder rewards; SR-17 and SR-19 also block S1 |
| KF8 | A mainnet guard in the keeper like the site's, and a refusal to start when `REWARDS_KEYPAIR` is not the on-chain rewards authority (today `apps/keeper/src/main.ts:20-28` only warns about balances). | Claude Code | Not started | S1 |
| KF9 | A lock so only one keeper runs with the mainnet keys, wherever it runs (`docs/DEPLOY.md:510`). | Claude Code | Not started | S1 |
| G2 | Let `bop-crank` run on mainnet, so the "anyone can crank" fallback in `docs/V2_SPEC.md:1554` exists there. | Claude Code; Owner decides when | Not started | The Render-outage path in M5 |
| G6 | A mainnet script for init, lookup table, table freeze and upgrade-authority handover, with read-back checks. The devnet script refuses mainnet by design, and the SDK builds only create and extend for tables (`packages/sdk/src/launch.ts:760`). | Claude Code | Not started | S1 |
| K6 | A way for the hardware-wallet and multisig roles to sign: guardian cancel and veto, admin `update_platform`, `accept_admin`, `set_guardian`, the table freeze (a transaction builder plus a local-only signing page). | Claude Code | Not started | K3 drills, M3, S1 |
| W1 | Remove "devnet preview" wording on mainnet: the status line, home description, share image, 404 page, FAQ, launch message, stickers and poomp's persona (`docs/DEPLOY.md:500`; `apps/web/lib/disclosure.ts:416`). | Claude Code | Not started | S2 |
| W2 | Site items open since 2026-11-28 (`docs/DEPLOY.md:491-501`): real wallets, Safari and Firefox, the half-done panel, failure messages, GIF, WebP and 4 MB uploads, pump.fun reading this site's metadata (needs mainnet), unknown mints answering 200, no paging, Lighthouse and screen reader. | Claude Code; Owner tests real wallets | Not started | T5 (real wallets), S2 |
| W3 | Terms, privacy notice and footer links from the lawyer's text only; any place blocking or sanctions screening the owner decides. | Claude Code after L1 | Not started | S2 |

### 4.4 Keys

| ID | Item | Who | Status | Blocks |
|---|---|---|---|---|
| K1 | New mainnet keys made in a key ceremony on a clean machine: a one-time deployer, rewards, keeper, and a separate `SAMPLE_MASTER_SECRET` (otherwise it is derived from the rewards key, `apps/keeper/src/config.ts:198-200`). Nothing from `.keys/`, `target/deploy/` or any devnet file (`docs/DEPLOY.md:462`). | Owner | Not started | Everything from S1 on |
| K2 | Upgrade authority in a Squads multisig whose signers hold hardware wallets and are different people, or a written decision to make the program immutable (`docs/DEPLOY.md:463`). Deploy and init with the deployer, then hand the authority to the Squads vault address, never the multisig account address. | Owner; Claude Code writes the steps | Not started | S1 sign-off |
| K3 | Admin and guardian on separate hardware wallets held by different people; treasury a multisig or cold wallet (`docs/DEPLOY.md:464`). | Owner (decision 10) | Not started | S1: init writes them once and a wrong one cannot be re-sent (`docs/DEPLOY.md:322`) |
| K4 | Hot rewards and keeper keys for mainnet only, pasted only into the mainnet keeper, with one offline backup. Three drills done once on devnet: replace the keeper key; replace the rewards key (propose, veto once for practice, propose, apply after 48 hours); cancel a round within its 24 hours (`docs/DEPLOY.md:465`). | Owner and Claude Code | Not started | S1 |
| K5 | The program keypair used once and stored offline; the lookup table frozen after its contents are read back (`docs/DEPLOY.md:466`). Decide the quote kinds first: a frozen SOL-only table cannot gain USDC addresses. | Owner; Claude Code (G6) | Not started | Dev-buy launches, which need the table |
| K7 | Two-factor on every Render, GitHub and registrar account; a list of who has access; mainnet services in a protected Render environment; registrar lock on buildonpoomp.fun, whose address is written into every coin's metadata (`docs/DEPLOY.md:403`, `:467`). | Owner | Not started | S1 |

### 4.5 Monitoring and operations

| ID | Item | Who | Status | Blocks |
|---|---|---|---|---|
| M1 | An alert from outside Render when the keeper's `/healthz` is not ok, plus Render's own notifications (`docs/DEPLOY.md:471`). | Owner (accounts); Claude Code | Not started | S1 |
| M2 | Alerts on low SOL on the keeper and rewards keys, on rounds nobody expected, and on platform or program changes, including an independent hourly watcher that runs `verifyEpochFile` on every new round (`docs/DEPLOY.md:472`). | Claude Code; Owner receives them | Not started | M3, S1 |
| M3 | A named person reads every rewards round within its 24 hours, with the guardian key in reach, plus a backup reader (`docs/DEPLOY.md:473`). | Owner (decision 10) | Not started | Holder rewards |
| M4 | Database backups restored once, weekly exports kept off Render, round files mirrored outside Render (`docs/DEPLOY.md:474`). | Owner and Claude Code | Not started | S1 |
| M5 | A written runbook for every off switch and incident (`docs/DEPLOY.md:427-437`, `:599-605`), followed once on devnet by someone other than the owner (`docs/DEPLOY.md:476`). | Claude Code writes; Owner and a second person follow it | Partly: the off-switch tables exist | S1 |
| R1 | A second RPC provider with failover for the keeper; separate keys for keeper, site and watcher; the site's key locked to the domain or kept behind a proxy; the holder snapshot measured on the chosen plan (`docs/DEPLOY.md:475`, `:509`). | Owner (accounts, decision 12); Claude Code | Not started | S1 |
| R2 | A decision on priority fees: `PRIORITY_FEE_MICROLAMPORTS` is 0 today, and the site's own transactions carry none (`docs/DEPLOY.md:475`). | Owner (decision 15); Claude Code wires it | Not started | S1 |

### 4.6 Infrastructure

| ID | Item | Who | Status | Blocks |
|---|---|---|---|---|
| I1 | A separate database and services for mainnet: rows are not labelled by cluster (`docs/DEPLOY.md:480`). Today's services were created one by one with the Render CLI, and `render.yaml` must not be applied as a blueprint over them (`docs/DEPLOY.md:334`). | Owner (Render, decision 14); Claude Code (blueprint) | Not started | S1 |
| I2 | Separate database roles: read-only for the site, a narrow one for poomp (`docs/DEPLOY.md:481`). | Claude Code; Owner applies | Not started | S2 |
| I3 | `METADATA_TRUSTED_PROXY_HOPS` measured; with 0 every visitor shares one upload limit (`docs/DEPLOY.md:445-447`, `:482`). | Owner and Claude Code | Not started | S2 |
| I4 | Memory measured for the site and for a keeper snapshotting a large coin; plans sized (`docs/DEPLOY.md:483`, `:539`, `:634`). | Claude Code measures on devnet; Owner picks plans | Not started | S1 |
| I5 | CI that runs the tests, `autoDeployTrigger: checksPass` on both services, a protected default branch; today a push deploys at once (`docs/DEPLOY.md:484`). | Claude Code; Owner sets GitHub | Not started | S1 |
| I6 | A decision on the keeper's public `/healthz` (`docs/DEPLOY.md:35`, `:485`). | Owner (decision 13) | Not started | M1 |

### 4.7 Legal and poomp

| ID | Item | Who | Status | Blocks |
|---|---|---|---|---|
| L1 | Legal review where the owner and the users are: what the platform fee, the buyback and the holder rewards are in law (holder rewards first), who the operator is, terms of use, a privacy notice (wallet addresses, salted IP hashes, uploaded pictures), places to block, sanctions screening, the parody name next to pump.fun's marks and terms, poomp's automated posts, tax on treasury income, and the disclosure wording (`docs/DEPLOY.md:458`; `docs/V3_SPEC.md:181`; `apps/web/lib/disclosure.ts:415-431`). | External (Owner hires) | Not started | S2; arguably T5, because real money is involved |
| PO1 | poomp's own "Not verified" list (`apps/poomp/README.md`); poomp moves to mainnet last (`docs/DEPLOY.md:513`). | Owner and Claude Code | Not started | poomp on mainnet only |

### 4.8 Rehearsal and the switch

| ID | Item | Who | Status | Blocks |
|---|---|---|---|---|
| T4 | Devnet rehearsal of the exact mainnet procedure with the frozen binary: deploy, init, table and freeze, Squads handover and one buffer upgrade, hardware wallets signing through K6, at least a week of running with real wallets, the 24 hour and 48 hour locks and a 3 day window waited out for real, the K4 drills, the M1 and M2 alerts seen firing, an M4 restore, and a second person following M5. | Owner and Claude Code | Not started | S1 |
| S1 | Mainnet deploy of the audited CI artifact with the mainnet keys; init; table; freeze; handover to Squads; `solana program show` checked; verification uploaded. From here the program is public: anyone can call it directly even while the site is closed (`docs/DEPLOY.md:431`). | Owner signs; Claude Code prepares and checks | Not started | T5 |
| T5 | Owner-only trial on mainnet while the public site stays closed: one small SOL coin launched by the owner and watched through collect, buyback, payout, one rewards round with its 24 hour delay, and a claim. | Owner and Claude Code | Not started | S2 |
| S2 | The public switch: the mainnet blueprint values, `NEXT_PUBLIC_MAINNET_APPROVED`, launches on, then poomp last (`docs/DEPLOY.md:513`). | Owner | Not started | Nothing after it |

## 5. Decisions only the owner can make

1. **Holder rewards in the first mainnet release, or later.** (a) At launch, but only after A2, PF2, KF2 to KF7, M2 and M3 are done. (b) Launch with the holder share and the dev share switched off in the form, keep the rewards key offline, and add them once the brake, the watcher and the reader exist. Most medium findings sit in the rewards path, and (b) keeps the hot key out of reach until then. Coins launched straight against the program with a holder share would wait for their rounds; say so in the docs.
2. **Quote kinds at the start.** SOL only; SOL and USDC; or all four. Custom pairs carry SA-9 and MONEY-05 and a creator rate pump.fun can change (`docs/V2_SPEC.md:132`). USDC needs the treasury's USDC account first. The table must hold the addresses before it is frozen.
3. **Program id.** (a) The same id on devnet and mainnet: the devnet binary is byte for byte the mainnet one, but the keypair must stay secret between the two deploys (SA-1). (b) A fresh mainnet id: no squatting window, but the rehearsed binary differs by the id. `docs/DEPLOY.md:113` recommends (a).
4. **Upgrade authority.** A Squads multisig (who signs, what threshold) or an immutable program. Immutability removes the upgrade trust (`docs/V2_SPEC.md:1553`, row 10), but leaves no fix when pump.fun changes and locks the buyback bucket for good if pool buys stop (MONEY-09).
5. **Emergency stop (P1).** None, so a multisig upgrade is the only brake; a guardian pause of buybacks and rewards posts; or a wider pause. Each changes the binary before the freeze, and each is a new trust to disclose.
6. **The rewards-key brake (PF2).** Who may freeze (guardian only, or guardian or admin); whether posts are refused while a replacement is pending; how many cancels per transaction.
7. **Guardian replacement and instant admin changes.** For SA-4: the admin proposes a new guardian with a long delay and a guardian veto, or the upgrade authority stays the recovery path. For SA-5: keep treasury and admin changes instant, or add a time lock with a guardian veto.
8. **Creator options at the start.** The early rule (SR-03): fix first, offer with a warning, or hide. The stall rule: keep it off by default until U2 is settled, then default it on or add a long fixed fallback (MONEY-07). Holds, claim links, milestones and the dev share: on or off. Which program lows and infos to fix before the freeze (PF7).
9. **Platform fee.** `PLATFORM_FEE_BPS` has no default (`docs/DEPLOY.md:312`): 0 to 1,000 basis points of creator fees. Each coin keeps the fee it launched with.
10. **People.** Who holds the admin wallet; who holds the guardian wallet (a different person); who signs the multisig and at what threshold; who reads rounds, in which hours, and who backs them up; who owns "pump.fun changed".
11. **Repository visibility.** Public: CI runs free on standard runners, and anyone can check the deployed program against the source. Private: CI has a monthly allowance and then costs per minute (section 7), and checking the deployed build needs readers who can see the source.
12. **RPC.** Which two providers and plans; the site's key locked to the domain at the provider, or kept server-side behind a proxy with a method allowlist.
13. **The keeper's `/healthz`.** Keep the keeper a public web service so an outside monitor can read it, or make it a private worker and add a heartbeat route on the site.
14. **Render.** The mainnet set of services and database; the Hobby workspace (3 days of point-in-time recovery) or Pro (7 days); whether the devnet set keeps running after the switch; where round files are mirrored.
15. **Priority fees (R2).** A fixed setting or a dynamic one, for the keeper and for the site's own transactions.
16. **Devnet rehearsal (T4).** How long (at least a week, `docs/DEPLOY.md:415`), and whether it must run the frozen audit binary (recommended).
17. **Legal choices after L1.** Where to operate, places to block, sanctions screening, the name.
18. **A test dependency** (litesvm or solana-program-test, already in the local cargo cache) for time-travel tests of the production build (A5).
19. **A security contact (P2):** which address or page researchers should use.

## 6. Recommended order

**Rehearse on devnet first: yes.** Nothing has run on a real cluster yet: not the deploy, the init, the table, a real wallet, Render, or the keeper against a public RPC. The 24 hour, 48 hour and 3 day locks have never been waited out, and on devnet they can be, for free. The guardian and admin have no signing tool yet (K6), and devnet is where the hardware wallets practise. Alerts, restores and the runbook need a live system to be seen working. Mistakes there cost nothing, while on mainnet the init values cannot be sent again (`docs/DEPLOY.md:322`). The limit: devnet's pump.fun is a different, older build (section 3, point 5). It cannot prove pump.fun's mainnet trading code or the version 1 fix; the local mainnet-snapshot suites and the T5 trial cover those.

1. **Start the longest waits now (Owner).** Ask two or three firms that audit Solana programs for scope, quote and start date: the audit and re-audit are the longest path. Engage a lawyer (L1). Open RPC accounts (R1). Get the hardware wallets. Name the people (decision 10).
2. **Settle the decisions that change the program** (decisions 3, 5, 6, 7 and 19, and the PF7 part of decision 8), so the freeze is not reopened later. Decisions 2 and 4 are needed before the key ceremony and the table freeze.
3. **Claude Code, before the freeze:** verify U1 and U2; fix KF1 first, since it stops any mainnet keeper; then PF1 to PF7; the A5 and A7 test lanes; CI and the verifiable build (A3, I5); the G6 and K6 tools; KF2 to KF9; the M2 watcher; the M5 runbook; W1.
4. **Freeze:** the A4 commit with the mainnet program id, a tag, the verifiable hash, a fresh pump.fun snapshot (A6). Send the package to the auditor.
5. **During the audit:** the T4 devnet rehearsal with the frozen binary; the A2 review of the keeper; L1; I1 to I6; W2 and W3.
6. **After the audit:** fix its findings, re-audit, get the final hash. Rerun the T4 steps the changes touch. Refresh the pump.fun snapshot again.
7. **Key ceremony** (K1, K3, K5, K7), the Squads multisig (K2), and the mainnet services (I1), with the hot keys only in the mainnet keeper (K4).
8. **S1:** deploy the audited CI artifact, init, table, freeze, hand over to Squads, upload the verification.
9. **T5:** the owner-only trial with a small SOL coin through a full cycle, including one rewards round and its 24 hours.
10. **S2:** the public switch, with poomp last.

## 7. What it costs

Only prices published in the repo, or read by the checklist pass on 2026-12-02, are listed, each with its source. Everything else says "price to confirm". Prices change: check each one again before paying.

| Item | Price | Source |
|---|---|---|
| Render, the current (devnet) set | About $21.55 a month: site $7.00, keeper $7.00, keeper disk $0.25, database $6.00, database storage $0.30, poomp cron $0.00016 a running minute with a $1.00 minimum, Hobby workspace $0.00 | `docs/DEPLOY.md:13-22`, Render pricing read 2026-11-28 |
| Render, a separate mainnet set (I1) | $20.55 a month at the same list prices for site, keeper, disk, database and storage (this report's sum of the line above) | `docs/DEPLOY.md:15-19` |
| Render extras | Bandwidth past 5 GB at $0.15 a GB; build minutes past 500 at $5 per 1,000; custom domains past 2 at $0.25 each | `docs/DEPLOY.md:26-28` |
| Render Pro workspace | $25 a month: 7 days of point-in-time recovery instead of 3, and needed for poomp's webhook | `docs/DEPLOY.md:31`; checklist pass M4 (Render pricing and backup pages, read 2026-12-02) |
| A database recovery instance, while it exists (M4) | The `0.1c-256mb` plan lists at $6 a month; billing granularity not read | Checklist pass M4 (render.com/pricing, read 2026-12-02) |
| Program deploy (S1) | 9,245,615,280 lamports (about 9.25 SOL) at the rent of the local validator, plus about 0.007 SOL for the write transactions. At the mainnet rent read on 2026-12-02 (650,240 lamports for 0 bytes, which is 5,080 lamports per byte counting the 128-byte account overhead) the same 1,328,393 rent bytes (program data plus program account, overheads included) come to 6,748,236,440 lamports (about 6.75 SOL). This is a deposit that stays with the program, not a fee | `docs/DEPLOY.md:149`; the rent from SR-19; the arithmetic is this report's |
| Lookup table | About 0.008 SOL for create and extend, measured on the local validator | `docs/DEPLOY.md:324` |
| Squads multisig | 0.1 SOL one-time deployment fee; Basic plan $0 a month, Pro $49 a month. A third-party page reports 0.05 SOL: check in the app | Checklist pass K2 (Squads docs, read 2026-12-02) |
| GitHub Actions | On a private repository, GitHub Free includes $12 of compute a month, then $0.006 per Linux minute; public repositories run free on standard runners. An hourly one-minute watcher (M2) is about 720 minutes, about $4.32 a month on a private repository | Checklist pass A3 and M2 (docs.github.com billing page, read 2026-12-02) |
| UptimeRobot (M1) | Free: 50 monitors, 5 minute interval, keyword monitors, email alerts, commercial use allowed. Solo: $9 a month billed annually, 60 second interval | Checklist pass M1 (uptimerobot.com/pricing, read 2026-12-02) |
| Render notifications | No charge stated | Checklist pass M1 |
| Helius RPC (R1) | Free $0: 1M credits, 10 requests a second, getProgramAccounts 5 a second. Developer $49 a month: 10M credits, 50 a second, 25 a second. Business $499 a month: 100M credits, 200 a second. getProgramAccounts costs 10 credits; extra credits $5 per million on paid plans | Checklist pass R1 (helius.dev/pricing, read 2026-12-02) |
| QuickNode RPC (R1) | Free trial $0: 10M credits, 15 a second. Build $49 a month: 80M credits, 50 a second. The page did not name Solana mainnet explicitly | Checklist pass R1 (quicknode.com/pricing, read 2026-12-02) |
| X API for poomp | $0.015 per post; $0.20 per post with a URL | `apps/poomp/README.md:201` (docs.x.com pricing, read 2026-11-28) |
| Solana network fee | 5,000 lamports per signature | Used in SR-06's estimate |

Price to confirm:

- The independent audit and the re-audit (A1, A2): firms quote per scope.
- The legal review (L1).
- Hardware wallets (K3): at least two, more if each multisig signer uses their own.
- SOL for the keeper and the rewards key on mainnet. It depends on the number of coins and cranks. The keeper pays network fees and pump.fun's one-time account rents on SOL and USDC coins, and lends 0.01 SOL per buyback that comes back in the same instruction (`docs/DEPLOY.md:50`). The rewards key pays the rent of every round it posts (`apps/keeper/src/main.ts:23-24`), returned when the round expires or is cancelled.
- Priority fees (R2).
- Which RPC plan is enough: the keeper's RPC use on mainnet has not been measured (`docs/DEPLOY.md:634`).
- Bigger Render plans if 512 MB is not enough (I4), and whether a protected Render environment for mainnet needs a paid workspace.
- Anthropic API use for poomp (`apps/poomp/README.md`).
- The renewal of buildonpoomp.fun.
- The price of SOL in dollars: not in the repo.
