# Deploying buildonpoomp.fun

Status on 2026-11-28: **nothing is deployed.** No Render account was touched, the Render CLI was not run, and no transaction has ever been sent to devnet or mainnet. This file and `render.yaml` are a plan that was checked on this machine as far as that is possible (see "What was checked" and "Not verified" at the end).

The order is devnet first, all of it. Mainnet is a separate decision with its own checklist (section 9), and the code refuses mainnet until you say so.

Contents: 1 what you get and what it costs, 2 the keys and what each can do, 3 put the code on GitHub, 4 the vault program on devnet, 5 Render, 6 the domain, 7 first launch on devnet, 8 day to day, 9 before mainnet, 10 what was checked, 11 not verified, 12 sources.

## 1. What the blueprint creates, and the bill

Prices are Render's list prices read from https://render.com/pricing on 2026-11-28. You approve the blueprint in the dashboard; check the prices there again before you do, because this file cannot see your account.

| Thing | Render type | Plan id | Per month |
|---|---|---|---|
| `bop-web`, the site (`apps/web`) | web service | `0.5c-512mb` | $7.00 |
| `bop-keeper`, the keeper (`apps/keeper`) | web service, one instance | `0.5c-512mb` | $7.00 |
| disk on `bop-keeper` (1 GB, stores nothing, see below) | persistent disk | | $0.25 |
| `bop-db` | Render Postgres 17 | `0.1c-256mb` | $6.00 |
| storage on `bop-db` (1 GB) | | | $0.30 |
| `poomp-tick`, poomp every 30 minutes (`apps/poomp`) | cron job | `0.5c-512mb` | $0.00016 per running minute, $1.00 minimum |
| workspace | Hobby | | $0.00 |
| **Total** | | | **about $21.55** |

Not in the total:

- Bandwidth past the 5 GB a Hobby workspace includes: $0.15 per GB. Coin pictures are served by the site, so this grows with use.
- Build minutes past 500 a month: $5 per 1,000.
- Custom domains: Hobby includes 2. `buildonpoomp.fun` and its `www` redirect are at most 2. More cost $0.25 each.
- An RPC provider for devnet, if the public endpoint is not enough. Not a Render cost.
- poomp's own costs once he is live: Anthropic API usage and X API credits (see `apps/poomp/README.md`).
- Commented out in `render.yaml`: `poomp-webhook` needs a **Pro workspace at $25 a month**, because Render webhooks are not available on Hobby. `poomp-loop` is a $7 worker that replaces the cron job, if you ever want that.

Three choices in the blueprint that you might not expect:

1. **The keeper is a "web service", not a "background worker".** Render runs HTTP health checks on web services only. Private services get a TCP check, background workers get none, and a background worker cannot receive a request at all, so nothing could ever read the keeper's `/healthz`. As a web service, Render calls `/healthz`, and after 60 seconds of failures it restarts the keeper. The cost is that `/healthz` is reachable from the internet on the keeper's `onrender.com` address. It answers with task status, the keeper's public address and the program id. No secret is in it and every other path is a 404. If you would rather have no public address, change `type: web` to `type: worker` and delete `healthCheckPath` **before** the first apply (a type cannot be changed later), and accept that a stalled keeper is then only restarted when it crashes.
2. **The keeper has a 1 GB disk it never writes to.** Render deploys without downtime by starting the new instance first and stopping the old one 60 seconds later, so every deploy would run two keepers at once. A service with a disk is stopped before its replacement starts and cannot be scaled past one instance. That is the only documented way to get "exactly one, always" from Render. The keeper has no lock of its own.
3. **The migration runs as the pre-deploy command of both `bop-web` and `bop-keeper`.** Render does not promise which service deploys first. The runner takes a database lock and skips what is applied, so running it twice is safe.

## 2. The keys, and what each one can do

There are six keys on a cluster. **All six must be yours, made by you, on your machine, outside this repository.** Everything under `.keys/` in this folder is a test key that programs on this machine have read. Never use any of them on devnet or mainnet, not even for a minute.

| Key | Signs with it | What it can do | What it cannot do | Where it lives |
|---|---|---|---|---|
| **Upgrade authority** (the "deployer") | you, by hand | Replace the whole program with different code. Run `initialize_platform`, once. It is the strongest key there is: new code could do anything with every vault. | Nothing is out of its reach. | Offline. On mainnet: a multisig or a hardware wallet. |
| **Admin** | you, by hand | `update_platform`: set the platform fee for coins launched from then on (never above 10%, existing coins keep the fee they launched with); change the treasury address, at once; change the minimum claim window (3 to 365 days); propose a new admin (the new key must accept); propose a new rewards authority (takes 48 hours, and the guardian can veto it). | Change any existing coin's rules. Touch any coin's money. Replace the guardian. | Offline. |
| **Guardian** | you, or a second person | Cancel a holder-rewards epoch (the money goes back to that coin's holder bucket). Veto a pending rewards-authority change. Hand the guardian role to another key, which must co-sign. | Move money anywhere. Change fees. The program refuses a guardian that is also the admin or the rewards authority. | Offline, and ideally not with the same person or device as the admin. It is the check on the hot rewards key. |
| **Rewards authority** | the keeper, on Render (`REWARDS_KEYPAIR`) | Post the merkle root that says which holder gets how much of a coin's holder bucket. The program cannot check a root against real balances, so this key is **trusted**. The limits: at most half a coin's bucket per epoch, one epoch per 24 hours per coin, no claim for 24 hours after posting, and the guardian can cancel in that window. | Pay itself directly. Touch the buyback, creator or platform buckets. | Hot, as a Render secret. A stolen key can steer up to half of each coin's holder bucket per day until the guardian cancels and the admin replaces it (48 hours). Watch it. |
| **Treasury** | nobody | It is only an address. `pay_platform` sends every coin's platform fee to it. | It never signs anything for the platform. | A cold wallet or a multisig. The secret key is needed only to spend what arrives. |
| **Keeper** | the keeper, on Render (`KEEPER_KEYPAIR`) | Pay network fees and rent for the cranks (collect, buyback, payouts, claims). For a buyback it lends the vault 0.01 SOL that comes back in the same instruction. Everything it sends, anyone could send. | It receives no fee income and has no authority over anything. | Hot, as a Render secret. Keep only fee money on it. |

A seventh thing looks like a key and matters once: the **program keypair** (`bop_vault-keypair.json`). Its public key is the program id. Whoever holds the file can deploy something at that address on any cluster where nothing is deployed yet. After your deploy it is worthless. So: make a fresh one, keep it secret until the program is on every cluster you will use, then store it offline.

Make the keys. The Solana CLI refuses keypair paths that contain spaces, so use a folder without spaces and `cd` into it. **Do not run `solana config set`; every command below names its cluster and its key.** Write the seed phrases down on paper.

```sh
mkdir -p ~/bop-keys/devnet && chmod 700 ~/bop-keys ~/bop-keys/devnet && cd ~/bop-keys/devnet
for k in deployer admin guardian treasury rewards keeper bop_vault-keypair; do
  solana-keygen new -o "$k.json"        # asks for a passphrase and prints a seed phrase each time
done
chmod 600 *.json
for k in deployer admin guardian treasury rewards keeper bop_vault-keypair; do
  printf '%-20s %s\n' "$k" "$(solana-keygen pubkey "$k.json")"
done
```

For devnet, files on your own disk are acceptable. For mainnet they are not: see section 9.

## 3. Put the code on GitHub

This folder is not a git repository yet. Render deploys from GitHub, so this comes first and only you can do it.

1. Create a **private** repository on GitHub. Do not push yet.
2. Before the first commit, check what would go in. These must **not** be committed, and the root `.gitignore` already lists them: `.keys/`, `.env`, `target/`, `node_modules/`, `dist/`, `.dev-stack/`, `*.log`. Run `git status --short | grep -i -E 'key|\.env|\.json$'` and read the result with your own eyes before `git add`.
3. These **must** be committed, or the Render build fails: every `package-lock.json`, `apps/web/.npmrc` and `apps/keeper/.npmrc` (they hold `install-links=true`), `packages/sdk/idl/bop_vault.json` and `packages/sdk/idl/bop_vault.ts`, `packages/db/schema.sql` and `packages/db/migrations/`, and `render.yaml` at the root.
4. Do section 4 **before** the first push if you take the fresh program id (recommended), so the id in the repository is the one you deployed.
5. Push to the default branch. `apps/poomp/README.md` lists the GitHub settings poomp's two workflows need (branch protection, the `poomp` label, a repository secret). They are not needed for the deploy.

## 4. The vault program on devnet

Needs on your machine: the Solana CLI (this repo was built with `solana-cli 2.1.0`), Anchor `0.31.1`, Node 24. All commands run from the repository root unless they say otherwise.

### 4.1 Is pump.fun on devnet what the code expects?

Checked on 2026-11-30, read-only. pump.fun on devnet is a **different build** from the one every test here ran on (a snapshot of pump.fun's **mainnet** programs taken on 2026-11-28), but everything the code calls is there and looks the same from the outside. How: account reads against `https://api.devnet.solana.com` only (`solana program show`, `solana program dump`, `getAccountInfo`, `getMultipleAccounts`, and `getProgramAccounts` with tight filters; nothing was signed, sent or simulated), then the dumped devnet programs were compared with the tested ones by disassembly, without running them.

- **The programs.** Pump, PumpSwap and the fee program are deployed and executable, and so is Mayhem (`MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e`), a fourth pump.fun program every launch passes to `create_v2`. All four have upgrade authority `GUYCUEpxSkm1ccDo3LSKMR4Xpe5bgMnEZaFygWUSEVH3` and were last deployed in devnet slots 510,657,843 (Pump), 508,659,436 (PumpSwap), 508,659,783 (fees) and 483,199,576 (Mayhem). pump.fun can redeploy them at any time; the keeper's hourly check notes it when it does.
- **What differs in the build.** None of the four is byte for byte the tested program. Devnet's Pump (1,996,760 bytes, sha256 `bcee35d3eeb158090dd08764a8c5c03a2852c3cee553a0ce61dd5482469a5ec7`) has no first-slot fee, no minimum creator fee and no Token-2022 transfer-fee code, and lacks one admin instruction, `set_block0_tax_bps`. The fee program lacks `withdraw` and three protocol-fee instructions. PumpSwap has the same 45 instructions.
- **What matches in the interface.** The 7 instructions the vault calls and the 5 more the SDK builds are all there. For each of the 12, the devnet build checks the same accounts in the same order, with the same error codes and pinned addresses, and reads the instruction data with the same code as the tested build. So the vault's 24-byte `buy_exact_quote_in_v3` (no `partial_fill`) is read as two amounts with `partial_fill` false, as in the tests. `get_fees_with_quote_mint` is the same code all the way down (78 functions compared), so its 24-byte answer is the same too. What differs is the trading logic inside (the missing features above), and only a launch runs that.
- **What matches in the accounts.** Every account a SOL launch, trade, collect, buyback, migration or the lookup table uses exists, with the owner the code expects. The 8 buyback fee recipients are the same, in the same order. Nothing is switched off (`create_v2_enabled` is on, PumpSwap's `disable_flags` is 0). The bonding curve fee is 0/95/30 basis points (lp, protocol, creator) in one tier, as tested. The SDK's own `checkPumpCompat` passes, with two warnings: Global is 1,088 bytes (1,104 tested, the two fields at the end read as 0), and no survey is recorded in `pump-caps.ts`.
- **Curves and pools.** Devnet makes 166-byte bonding curves (the tested build makes 206). All 21 curves sampled (those carrying today's seed whose creator starts with one given byte) are 166 bytes, with the creator, the flags, the quote (zeroes, which the vault and the SDK read as SOL), the creator fee, the depth and the seed where the vault reads them. Two coins made and migrated at today's settings are Token-2022 mints with metadata, and their pools sit at the canonical address with the layout the vault reads (301 bytes: 287 plus 14 that PumpSwap's own `extend_account` adds, in both builds).
- **What changes what you can test.**
  - Curves are 100 times smaller. Global seeds them with 0.3 SOL (30 SOL on mainnet): about 0.85 SOL of buys completes a curve and a coin graduates at about 4.11 SOL market cap. The SDK refuses a dev buy above about 0.85 SOL. A curve buyback on a fresh curve is at most 0.0014 to 0.0015 SOL, just above the program's 0.001 SOL minimum.
  - Fees are small. At 30 basis points a curve that fills pays about 0.0026 SOL of creator fees, but the keeper waits for 0.005 SOL before it collects (`MIN_COLLECT_LAMPORTS`) and for 0.05 SOL in a coin's holder bucket before it posts a round (`MIN_REWARDS_EPOCH_LAMPORTS`). For section 7, lower both on the devnet keeper (it accepts down to 1 and 890,880 lamports), or trade a lot more.
  - **No USDC.** The program and the SDK pin mainnet USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`), which on devnet is an empty system account; devnet's Global lists `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` instead. A new platform is SOL only and the site hides USDC there: keep it that way on devnet.
  - No quote-control pairs (devnet's list is empty), no per-coin creator fee rates (switched off), no first-slot fee, and quote coins at most 2 deep.
  - Curves carry no `created_at_slot`, so the early rule takes a coin's creation slot from its create transaction instead, a path the tests have only run on made-up chain data.
  - Devnet's trade events may be shorter (their last two fields belong to the missing features). The SDK then falls back to the older decoder, which allows for that. Not seen on a real transaction yet.

What this means: nothing found stops a SOL launch on devnet, so going ahead with 4.2 to 4.5 is reasonable. The trading code inside pump.fun's devnet build is still not the code the tests ran, so section 7 remains the real test, and a failed simulation there is a finding, not a mistake. To repeat the first look (read-only):

```sh
for p in 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e; do
  solana program show "$p" --url https://api.devnet.solana.com
done
solana account 4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf --url https://api.devnet.solana.com | head -5   # pump.fun's Global
```

If a program is missing, stop: the platform cannot run on devnet as it is, and the honest options are a private test cluster or a very small, guarded mainnet trial after the checklist. If all four exist, step 4.5 checks the remaining accounts for you and refuses to go on if one is missing. Even then, devnet's pump.fun is a different build from mainnet's (see above); only a real launch (section 7) shows how its trading code behaves.

### 4.2 A fresh program id (recommended)

The id in the source today, `2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW`, belongs to a test keypair in `.keys/`. Use your own, and use the same one on devnet and later on mainnet, so the program you test is byte for byte the program that gets audited and shipped.

```sh
NEW_ID="$(solana-keygen pubkey ~/bop-keys/devnet/bop_vault-keypair.json)"; echo "$NEW_ID"
```

1. In `programs/vault/src/lib.rs` change the one `declare_id!("...")` line to the new id.
2. In `Anchor.toml` change `bop_vault = "..."` under `[programs.localnet]` to the new id.
3. Copy your program keypair over the test one so the local tests deploy at the new id: `cp ~/bop-keys/devnet/bop_vault-keypair.json .keys/bop_vault-keypair.json` (`.keys/` is ignored by git; delete this copy again after step 4.4).
4. Rebuild and run everything locally. This builds both binaries, rewrites the IDL in `packages/sdk/idl/` with the new address, and runs the 21 program tests, then the keeper's end-to-end tests:

```sh
bash scripts/test-vault.sh
bash scripts/test-keeper.sh
```

5. Commit `programs/vault/src/lib.rs`, `Anchor.toml` and `packages/sdk/idl/*`.

A search of the repository found the old id only in those places (and as a stand-in address in four `apps/web/test` files, where it means nothing). The tests have **not** been run with a different id, so treat a failure here as real and stop.

### 4.3 The right binary

`scripts/test-vault.sh` leaves two files in `target/deploy/`:

- `bop_vault.so`: the production build. **This is the one to deploy.**
- `bop_vault.test.so`: built with `short-timelocks`, where the 24-hour and 48-hour safety delays are seconds. **Never deploy it anywhere.**

Check the file you are about to deploy:

```sh
strings target/deploy/bop_vault.so | grep -c "TEST BUILD"     # must print 0 (the test build prints 1)
shasum -a 256 target/deploy/bop_vault.so                       # write this down
```

### 4.4 Deploy

The version 3 production build is 1,328,056 bytes. Its rent, for the program data and the program account, is 9,245,615,280 lamports (about 9.25 SOL) and stays with the program; the write transactions cost about 0.007 SOL more. Have about 10 devnet SOL on the deployer. (Version 1 was 829,096 bytes and cost 5.777 SOL on a local validator.) Devnet SOL is free but rationed: `solana airdrop 5 <deployer address> --url https://api.devnet.solana.com`, or https://faucet.solana.com.

```sh
REPO="$(pwd)"                      # the repository root; if this path has spaces, copy bop_vault.so somewhere without
cd ~/bop-keys/devnet
solana balance --url https://api.devnet.solana.com --keypair deployer.json
solana program deploy \
  --url https://api.devnet.solana.com \
  --keypair deployer.json \
  --fee-payer deployer.json \
  --upgrade-authority deployer.json \
  --program-id bop_vault-keypair.json \
  "$REPO/target/deploy/bop_vault.so"
solana program show "$(solana-keygen pubkey bop_vault-keypair.json)" --url https://api.devnet.solana.com
```

`program show` must print your program id, `Authority:` equal to your deployer address, and `Data Length: 1328056`. If a deploy stops halfway it prints a seed phrase for a buffer account; `solana program close --buffers --url https://api.devnet.solana.com --keypair deployer.json` gets that SOL back.

Now move `bop_vault-keypair.json` offline, and delete the copy in `.keys/` if you made one.

### 4.5 Initialise the platform and make the lookup table

`initialize_platform` can be sent once, only by the upgrade authority. It writes the admin, guardian, treasury and rewards authority. The existing helper (`apps/keeper/scripts/dev-stack-init.ts`) is for the local stack only: it refuses any other RPC and uses test keys. There is no devnet script in the repository, because this task was limited to `render.yaml` and this file. Save the script below as `apps/keeper/scripts/platform-init.ts`. It was run, exactly as printed here, against a local validator holding the production build (see section 10); it has never been run against devnet.

What it does and does not do:

- It reads **one** secret key, the deployer's. The four roles are passed as addresses.
- It refuses mainnet by genesis hash, and refuses any cluster that is neither devnet nor a validator on your machine.
- It sends nothing unless `CONFIRM=yes`. Without it, it prints what it would send.
- `init` checks first that the deployer really is the program's upgrade authority.
- `table` lists the 16 addresses a launch uses and refuses to go on if one that should exist on the cluster does not.

```ts
// One-time platform setup on DEVNET: initialize_platform and the launch lookup table.
// Run from apps/keeper:   npx tsx scripts/platform-init.ts show|init|table
// Signs with ONE key only: the program's upgrade authority (DEPLOYER_KEYPAIR), which also pays.
// Admin, guardian, treasury and rewards authority are given as ADDRESSES; their secret keys are never read here.
// Refuses mainnet. Sends nothing unless CONFIRM=yes.
import fs from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, type TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getLaunchLookupAddresses, getPlatformState, initializePlatformInstruction, lookupTableInstructions, programDataPda, type Ctx } from "@bop/sdk";

const GENESIS = { mainnet: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" };
const need = (name: string): string => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
};
const address = (name: string): PublicKey => {
  try {
    return new PublicKey(need(name));
  } catch {
    throw new Error(`${name} is not a Solana address`);
  }
};
const whole = (name: string): number => {
  const v = need(name);
  if (!/^\d+$/.test(v)) throw new Error(`${name} must be a whole number`);
  return Number(v);
};

const step = process.argv[2] ?? "show";
if (!["show", "init", "table"].includes(step)) throw new Error("usage: platform-init.ts show|init|table");
const rpc = need("RPC_URL");
const connection = new Connection(rpc, "confirmed");
const programId = address("PROGRAM_ID");
const ctx: Ctx = { connection, programId };
const send = process.env.CONFIRM === "yes";

const genesis = await connection.getGenesisHash();
const local = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(rpc).hostname);
if (genesis === GENESIS.mainnet) throw new Error("this RPC is MAINNET. This script is for devnet and stops here.");
if (genesis !== GENESIS.devnet && !local) throw new Error(`this RPC is neither devnet nor a validator on this machine (genesis ${genesis})`);
console.log(`cluster: ${genesis === GENESIS.devnet ? "devnet" : "local validator"}   program: ${programId.toBase58()}`);

const show = async () => {
  const p = await getPlatformState(connection, { programId });
  if (!p) return console.log("platform: not initialised");
  console.log("platform:", JSON.stringify(p, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v), 2));
};

if (step === "show") {
  await show();
  process.exit(0);
}

const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(need("DEPLOYER_KEYPAIR"), "utf8"))));
const sendTx = (ixs: TransactionInstruction[]) => sendAndConfirmTransaction(connection, new Transaction().add(...ixs), [deployer], { commitment: "confirmed" });
console.log(`signer (upgrade authority, pays): ${deployer.publicKey.toBase58()}   balance: ${(await connection.getBalance(deployer.publicKey)) / 1e9} SOL`);

if (step === "init") {
  if (await getPlatformState(connection, { programId })) throw new Error("the platform is already initialised (it can be done once). Use `show`.");
  // The program data account says who the upgrade authority is: bytes 13..45 after a 1-byte "some" flag at 12.
  const data = await connection.getAccountInfo(programDataPda(programId));
  if (!data) throw new Error("the program is not deployed at PROGRAM_ID on this cluster");
  const authority = data.data[12] === 1 ? new PublicKey(data.data.subarray(13, 45)) : null;
  if (!authority?.equals(deployer.publicKey)) throw new Error(`DEPLOYER_KEYPAIR is not the program's upgrade authority (${authority?.toBase58() ?? "none: the program is immutable"})`);

  const args = {
    upgradeAuthority: deployer.publicKey,
    admin: address("ADMIN"),
    guardian: address("GUARDIAN"),
    treasury: address("TREASURY"),
    rewardsAuthority: address("REWARDS_AUTHORITY"),
    platformFeeBps: whole("PLATFORM_FEE_BPS"),
    minClaimWindowSecs: whole("MIN_CLAIM_WINDOW_SECS"),
  };
  if (args.guardian.equals(args.admin) || args.guardian.equals(args.rewardsAuthority)) throw new Error("GUARDIAN must differ from ADMIN and from REWARDS_AUTHORITY (the program enforces it)");
  if (args.platformFeeBps > 1000) throw new Error("PLATFORM_FEE_BPS is at most 1000 (10%)");
  if (args.minClaimWindowSecs < 259_200 || args.minClaimWindowSecs > 31_536_000) throw new Error("MIN_CLAIM_WINDOW_SECS must be between 259200 (3 days) and 31536000 (365 days) on a production build");
  console.log("initialize_platform with:");
  for (const [k, v] of Object.entries(args)) console.log(`  ${k}: ${v instanceof PublicKey ? v.toBase58() : v}`);
  if (!send) {
    console.log("nothing sent. Read the values above, then run again with CONFIRM=yes.");
    process.exit(0);
  }
  console.log("signature:", await sendTx([await initializePlatformInstruction(ctx, args)]));
  await show();
}

if (step === "table") {
  if (!(await getPlatformState(connection, { programId }))) throw new Error("initialise the platform first");
  const addresses = await getLaunchLookupAddresses(ctx);
  console.log(`lookup table contents (${addresses.length} addresses):`);
  // Two entries are addresses pump.fun derives and signs with. They hold no account on the local test bed
  // (a mainnet snapshot), where launches work. Every other entry must exist.
  const EMPTY_BY_DESIGN = ["TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM", "Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1"];
  const missing: string[] = [];
  for (const a of addresses) {
    const exists = (await connection.getAccountInfo(a)) !== null;
    if (!exists && !EMPTY_BY_DESIGN.includes(a.toBase58())) missing.push(a.toBase58());
    console.log(`  ${a.toBase58()}${exists ? "" : "   (no account on this cluster)"}`);
  }
  if (missing.length) throw new Error(`these accounts exist on the local test bed (a mainnet snapshot) but not on this cluster, so a launch will not work here: ${missing.join(", ")}`);
  if (!send) {
    console.log("nothing sent. Run again with CONFIRM=yes to create the table.");
    process.exit(0);
  }
  const lut = lookupTableInstructions({ authority: deployer.publicKey, payer: deployer.publicKey, recentSlot: await connection.getSlot("finalized"), addresses });
  console.log("create:", await sendTx([lut.create]));
  for (const ext of lut.extend) console.log("extend:", await sendTx([ext]));
  // a table can be used one slot after its last extension
  const start = await connection.getSlot("confirmed");
  while ((await connection.getSlot("confirmed")) < start + 2) await new Promise((r) => setTimeout(r, 400));
  const table = (await connection.getAddressLookupTable(lut.table)).value;
  if (!table || table.state.addresses.length !== addresses.length) throw new Error("the lookup table was not filled; do not use it");
  console.log(`NEXT_PUBLIC_LOOKUP_TABLE=${lut.table.toBase58()}`);
}
```

Run it (from `apps/keeper`; the SDK must be built first):

```sh
(cd ../../packages/sdk && npm ci && npm run build)
npm ci

export RPC_URL=https://api.devnet.solana.com
export PROGRAM_ID="$(solana-keygen pubkey ~/bop-keys/devnet/bop_vault-keypair.json)"   # or paste the id
export DEPLOYER_KEYPAIR="$HOME/bop-keys/devnet/deployer.json"
export ADMIN="$(solana-keygen pubkey ~/bop-keys/devnet/admin.json)"
export GUARDIAN="$(solana-keygen pubkey ~/bop-keys/devnet/guardian.json)"
export TREASURY="$(solana-keygen pubkey ~/bop-keys/devnet/treasury.json)"
export REWARDS_AUTHORITY="$(solana-keygen pubkey ~/bop-keys/devnet/rewards.json)"
export PLATFORM_FEE_BPS=            # YOUR decision. 100 = 1% of creator fees. At most 1000. No default.
export MIN_CLAIM_WINDOW_SECS=259200 # 3 days, the shortest the production build allows

npx tsx scripts/platform-init.ts show                 # "platform: not initialised"
npx tsx scripts/platform-init.ts init                 # prints the seven values, sends nothing
CONFIRM=yes npx tsx scripts/platform-init.ts init     # sends, then prints the stored platform
npx tsx scripts/platform-init.ts table                # lists the addresses, sends nothing
CONFIRM=yes npx tsx scripts/platform-init.ts table    # prints NEXT_PUBLIC_LOOKUP_TABLE=...
```

Read the output of the plain `init` line by line before the `CONFIRM=yes` one. A wrong admin or guardian cannot be fixed by sending it again: the admin can only be changed by the admin, the guardian only by the guardian.

About the lookup table: with version 2 of the vault a launch fits in one transaction only with this table. Without it a launch with no dev buy is two transactions (the vault first, then the coin), and a launch with a dev buy does not fit at all: the site refuses it when it is priced, before any wallet opens. So the table is required for dev buys. The script above puts in the addresses every SOL launch uses, which is all this site launches; the site also accepts a table that holds the addresses a USDC launch uses as well (the union, which is what `scripts/dev-stack.sh` makes locally), and refuses a table that holds anything else. The table is made once per cluster and per program id. The deployer is its authority, which lets the deployer add addresses later but never change or remove one; on mainnet, freeze it. On the local validator the two steps together cost about 0.008 SOL.

Write down three values for the next section: the **program id**, the **lookup table address**, and the **keeper's address**. Then give the keeper fee money: 2 devnet SOL is plenty (it warns below 0.05).

```sh
solana airdrop 2 "$(solana-keygen pubkey ~/bop-keys/devnet/keeper.json)" --url https://api.devnet.solana.com
```

## 5. Render

**Update, 2026-11-30.** The services were created one at a time with the Render CLI, not from this blueprint: `bop-web` (live, serving the domain), `bop-db`, `bop-keeper` (no keys yet, so it cannot start) and `poomp-tick` (parked on a once-a-year schedule until its keys are in). **Do not apply `render.yaml` as a blueprint now**: it would try to create them a second time. What is left is the values in 5.1, pasted on each service's Environment page (the database URL is `bop-db`'s Internal Database URL), and the keeper's 1 GB disk at `/var/data/bop-keeper` (section 1, choice 2), added before the keeper first starts.

Only you can do these: they need your GitHub and Render logins and your card.

### 5.1 Have these ready

Render asks for every `sync: false` value **once**, on the screen where the blueprint is first created. It never asks again. Later you change them on each service's Environment page.

| Service | Variable | Secret? | What to enter |
|---|---|---|---|
| `bop-web` | `NEXT_PUBLIC_RPC_URL` | no, it is public | A devnet RPC URL. It is compiled into the page and anyone can read it, so if it carries an API key, lock that key to `buildonpoomp.fun` at the provider. `https://api.devnet.solana.com` works for a first try and is rate limited. The site refuses a URL whose host name contains "mainnet" while the cluster is devnet. |
| `bop-web` | `NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID` | no | The program id from 4.4. |
| `bop-web` | `NEXT_PUBLIC_LOOKUP_TABLE` | no | The table address from 4.5. Required for launches with a dev buy: without it the site refuses them at pricing, and every other launch takes two transactions. |
| `bop-web` | `NEXT_PUBLIC_LAUNCH_ENABLED` | no | `false` for now. Section 7 turns it on. |
| `bop-web` | `METADATA_TRUSTED_PROXY_HOPS` | no | `0` for now. See 8.4. |
| `bop-keeper` | `RPC_URL` | **yes** | A devnet RPC URL for the keeper. A separate key from the site's, never the public one from the page. |
| `bop-keeper` | `KEEPER_KEYPAIR` | **yes** | The contents of `keeper.json`: the one line that starts with `[` and ends with `]`. (A base58 secret key also works.) |
| `bop-keeper` | `REWARDS_KEYPAIR` | **yes** | The contents of `rewards.json`, the same way. Its address must be the `REWARDS_AUTHORITY` you initialised with, or every rewards epoch fails. |
| `bop-keeper` | `BOP_VAULT_PROGRAM_ID` | no | The program id again. |
| `poomp-tick` | `POOMP_GITHUB_REPO` | no | `owner/repo`. |
| `poomp-tick` | `POOMP_GITHUB_TOKEN` | **yes** | A read-only GitHub token (contents, pull requests, metadata). |
| `poomp-tick` | `ANTHROPIC_API_KEY` | **yes** | An Anthropic API key. |
| `poomp-tick` | `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET` | **yes** | Only used when `DRY_RUN` is `false`. Leave them empty until poomp goes live, if the form lets you (not verified; if it insists, finish the rest first and suspend `poomp-tick` until you have them). |

Paste secrets straight from the key file into the browser field. Not into a chat, a note or a commit.

Two values Render makes by itself and that you never type: `METADATA_IP_SALT` on `bop-web` and `POOMP_OPERATOR_SECRET` on `poomp-tick`. The database URL is wired in by the blueprint.

If poomp is not ready yet, the simplest path is to delete the whole `poomp-tick` block from `render.yaml` before the first apply and add it back later. A service added by a later sync does **not** get the prompt for its `sync: false` values: you add them on its Environment page.

### 5.2 Create it

1. Sign up at https://render.com, create a workspace on the **Hobby** plan, add a payment method.
2. Connect GitHub: when Render asks, install its GitHub app and give it access to **this repository only**.
3. In the dashboard: **New > Blueprint**, then **Connect** next to the repository.
4. Give the blueprint a name, pick the default branch, leave the blueprint path as `render.yaml`.
5. Render shows the list of what it will create. It must be exactly: `bop-web`, `bop-keeper`, `poomp-tick`, `bop-db`. If it shows errors instead, stop and fix the file. Check each plan against the table in section 1. **This screen is where you approve the cost.**
6. Fill in the values from 5.1.
7. **Deploy Blueprint.**

### 5.3 Watch the first deploy

In this order, in each service's Logs and Events:

1. `bop-db` becomes available.
2. `bop-web` and `bop-keeper` build (a few minutes each). Then the pre-deploy command prints `applied -> 0000_schema` and `applied -> 0001_coin_metadata` in one of them and `applied   ...` (already there) in the other.
3. `bop-keeper` logs `starting` with its settings (no secret is printed; check that `keeper` and `rewardsKey` are the two addresses you expect and `programId` is yours), then `health endpoint listening`. Open `https://<bop-keeper address>.onrender.com/healthz`: `"status":"ok"`.
4. `bop-web` goes live on its `onrender.com` address. With `NEXT_PUBLIC_LAUNCH_ENABLED=false` the launch form still only checks itself. `/coins` is an empty board, not "could not be read".
5. `poomp-tick` runs at the next half hour. Its first log line shows `"dryRun":true`.

If the keeper exits at once with `... is required` or `... is not a keypair`, the message names the variable. Fix it on the Environment page and choose **Save and deploy**.

## 6. The domain (Namecheap)

The blueprint already asks Render for `buildonpoomp.fun` on `bop-web`, and Render adds `www.buildonpoomp.fun` as a redirect to it. The records below are from Render's Namecheap guide as read on 2026-11-28; the dashboard shows the same values next to the domain, and the dashboard wins if they differ.

1. In Render: `bop-web` > Settings > Custom Domains. Note the service's `onrender.com` address shown there (it may be `bop-web.onrender.com` or have a suffix).
2. In Namecheap: Domain List > Manage next to `buildonpoomp.fun` > **Advanced DNS**.
3. Delete what is in the way: any `A` record for `@`, any `CNAME` or `URL Redirect` record for `www` or `@` (Namecheap adds a parking page and a redirect by default), and **every `AAAA` record** (Render is IPv4 only).
4. Add:

| Type | Host | Value | TTL |
|---|---|---|---|
| A Record | `@` | `216.24.57.1` | 1 min |
| CNAME Record | `www` | the `onrender.com` address from step 1 | 1 min |

5. Back in Render, press **Verify** next to each domain. If it fails, wait a few minutes and press it again. Render then issues the TLS certificates by itself. A 502 for a short while after that is normal.
6. If you ever add `CAA` records, Render needs `letsencrypt.org` and `pki.goog` among them.

Do this **before the first launch.** A coin's metadata address is `https://buildonpoomp.fun/m/...` and is written on-chain for good. If the domain does not answer, that coin's name and picture do not load anywhere.

## 7. First launch on devnet

1. Check the domain serves the site over https.
2. On `bop-web` > Environment set `NEXT_PUBLIC_LAUNCH_ENABLED` to `true` and choose **Save, rebuild, and deploy** (it is compiled into the page, so a plain "Save and deploy" is not enough).
3. Set a real wallet (Phantom, Solflare or Backpack) to devnet, put devnet SOL in it, and launch a coin with a small dev buy, paid in SOL (devnet has no USDC this platform can use; a devnet curve fills at about 0.85 SOL, so the site refuses a bigger dev buy). No real wallet has been tested with this site: only a test wallet on a local validator. The site refuses to send a launch transaction that a wallet has rewritten; if you see that, it is a finding, not a mistake of yours.
4. Watch `bop-keeper`'s log: `coin discovered`, then the coin appears on `/coins` within about a minute.
5. Trade it a little from a second wallet so there are creator fees. Over the next hours the keeper should collect, buy back and burn, and pay the creator. Holder rewards take longer by design: the keeper looks once an hour, posts an epoch only when a coin's holder bucket holds at least 0.05 SOL (`MIN_REWARDS_EPOCH_LAMPORTS`), and the program opens claims 24 hours after that. **On devnet, lower two keeper settings first** (`bop-keeper` > Environment): devnet curves are 100 times smaller than mainnet's, so a filled curve pays only about 0.0026 SOL of creator fees, under the default `MIN_COLLECT_LAMPORTS` of 0.005 SOL, and a holder round needs 0.05 SOL in the bucket. The keeper accepts down to `1` for `MIN_COLLECT_LAMPORTS` and `890880` for `MIN_REWARDS_EPOCH_LAMPORTS`. Without that, steps 5 to 7 will not happen on devnet.
6. Claim a reward from the coin page with the holder wallet once the 24 hours have passed.
7. Use the guardian key once, on purpose: cancel one epoch during its 24 hours, so you know you can. (`cancel_rewards_epoch` has no helper in the SDK; it is called through `getProgram(...).methods`.)

Leave it running on devnet for at least a week before thinking about section 9.

## 8. Day to day

### 8.1 Changing things

- **A push to the default branch** redeploys the services whose folders changed (`bop-web`: `apps/web`, `packages/sdk`, `packages/db`; `bop-keeper`: `apps/keeper`, `packages/sdk`, `packages/db`; `poomp-tick`: `apps/poomp`).
- **A push that changes `render.yaml`** makes Render sync the blueprint. Plain `value:` lines are written back to what the file says. `sync: false` values and variables the file does not mention are left alone.
- **Removing something from `render.yaml` does not delete it** on Render. Delete it in the dashboard after the sync.
- **Environment changes in the dashboard** offer three buttons. For any `NEXT_PUBLIC_*` value: "Save, rebuild, and deploy". For everything else: "Save and deploy".
- **A schema change** is a new file in `packages/db/migrations/`; it is applied by the next deploy. Never edit a file that has been applied: the runner compares checksums and fails the deploy.

### 8.2 Off switches

| To stop | Do this |
|---|---|
| New launches from the site | `NEXT_PUBLIC_LAUNCH_ENABLED=false` on `bop-web`, "Save, rebuild, and deploy". This stops the site only: the program is public and anyone can still call it directly. |
| The keeper sending anything | Add `DRY_RUN=true` on `bop-keeper` (it then simulates only and writes nothing), or **Suspend** the service. Coins keep trading on pump.fun; fees wait in each vault until someone cranks. Every crank except posting a rewards epoch is open to anyone. |
| A bad rewards epoch | The guardian sends `cancel_rewards_epoch` within 24 hours of the post. |
| A stolen rewards key | Guardian cancels open epochs; admin proposes a new rewards authority with `update_platform` (48 hours); replace `REWARDS_KEYPAIR` on Render. |
| poomp | Add `POOMP_KILL_SWITCH=true` on `poomp-tick`, or suspend the cron job. |

`DRY_RUN` on the keeper and `POOMP_KILL_SWITCH` are deliberately **not** in `render.yaml`, so a blueprint sync can never switch them back.

### 8.3 poomp's command line

`npm run poomp -- approve <id>` and friends need the database. `bop-db` accepts no connection from the internet (`ipAllowList: []`). To use the CLI or `psql` from your machine, add your address to `ipAllowList` in `render.yaml` as a commit, use the **external** database URL from the dashboard with `sslmode=require`, and set `POOMP_OPERATOR_SECRET` locally to the value shown on `poomp-tick`'s Environment page. Whether poomp's CLI turns TLS on from the URL alone was not checked.

### 8.4 The upload limit and `METADATA_TRUSTED_PROXY_HOPS`

The site limits picture uploads per wallet and per network address. To know the caller's address it must know how many proxies in front of it add to the `X-Forwarded-For` header. That number is **not known for Render** and was not measured. With `0`, every visitor counts as one address, so the per-address limit (12 an hour, 40 a day) is shared by everyone. Fine for a first devnet week, wrong for anything public.

To find the number once the domain is live: set it to `1`, upload from two different networks (home and a phone hotspot), and look at `ip_hash` in the `coin_metadata` table. Right is: same network gives the same hash, different networks give different hashes, and sending your own `X-Forwarded-For: 1.2.3.4` header changes nothing. If two networks give the same hash, try `2`. Never pick a number by which a made-up header changes the hash.

## 9. Before mainnet

Nothing below is done. Mainnet stays refused by the code until `NEXT_PUBLIC_MAINNET_APPROVED` holds the phrase in `apps/web/lib/config.ts`, and the cluster in `render.yaml` is `devnet`. Do not set either until every line here has a name and a date next to it.

**Independent review**

- [ ] An independent security audit of `programs/vault` by a firm that audits Solana programs, on the exact commit and binary hash you will deploy. Findings fixed, fixes re-audited.
- [ ] The same reviewers, or others, read the keeper's rewards path (`apps/keeper/src/snapshot.ts`, `rewards-plan.ts`): the program trusts whatever root this code signs.
- [ ] A reproducible build (`anchor build --verifiable` or `solana-verify`) so anyone can check the deployed program against the source. Not tried here.
- [ ] Legal review in the places you and your users are: what the platform fee, the buyback and the holder rewards are in law, what the site may say, terms of use, who the operator is. Holder rewards paid pro rata from fees are the part to ask about first.

**Keys**

- [ ] New keys for mainnet. Nothing that was ever a file on a laptop for devnet, and nothing from `.keys/`.
- [ ] Upgrade authority in a multisig (for example Squads) with more than one person, or a written decision to make the program immutable and what that costs you when pump.fun changes.
- [ ] Admin and guardian on separate hardware wallets held by different people. Treasury a multisig or cold wallet.
- [ ] Rewards and keeper keys made for mainnet only, known to Render and one offline backup. A written drill for replacing each, done once on devnet.
- [ ] The program keypair used once and stored offline. The lookup table frozen.
- [ ] Who can log in to Render and GitHub, with two-factor on both. Anyone who can edit `bop-keeper`'s environment can read both hot keys.

**Monitoring**

- [ ] An alert when `bop-keeper`'s `/healthz` is not 200, from outside Render. Render's own notifications turned on for failed deploys and restarts.
- [ ] An alert on the keeper's SOL balance, and on the rewards key posting an epoch you did not expect.
- [ ] A person who reads each rewards epoch during its 24 hours, with the guardian key in reach. Without that the guardian is decoration.
- [ ] Database backups you have restored once. What Render's `0.1c-256mb` plan keeps, and for how long, was not checked.
- [ ] A second RPC provider and a decision on `PRIORITY_FEE_MICROLAMPORTS` (0 today).
- [ ] A written runbook for section 8.2 that someone other than you has followed once.

**Infrastructure**

- [ ] A **separate** database and services for mainnet (a second blueprint or a Render project environment). The site and keeper do not label rows by cluster: devnet coins left in the database would show on a mainnet board.
- [ ] Separate database roles: read-only for the site's reads, a narrow one for poomp. Today all three use the owner role.
- [ ] `METADATA_TRUSTED_PROXY_HOPS` measured (8.4).
- [ ] Bigger plans if needed. Whether 512 MB is enough for the site (Next.js plus image re-encoding) and for a keeper snapshotting a coin with many holders was not measured.
- [ ] `autoDeployTrigger: checksPass` on both services, with CI that runs the tests, and a protected default branch. Today a push deploys at once.
- [ ] A decision on the keeper's public `/healthz` (section 1).

**Open items from the build reports**

From the site wiring report (2026-11-28), still open:

- [ ] No real wallet (Phantom, Solflare, Backpack) has been tested. Whether one rewrites a two-signer launch transaction is unknown.
- [ ] The genesis-hash check and the whole launch were only exercised on a local validator.
- [ ] Safari and Firefox untested, including where the wallet menu opens without CSS anchor positioning.
- [ ] The two-transaction "half done" panel (retry, refund) was never clicked in a browser; its functions pass in node.
- [ ] The messages for a failed simulation, "sent but expired" and "sent but unconfirmed" were never seen in a browser; the last two were never triggered at all.
- [ ] Animated GIF and WebP uploads, and an upload at the 4 MB limit, untested.
- [ ] Whether pump.fun fetches metadata and pictures from this site correctly. Needs mainnet.
- [ ] An unknown but valid mint on `/coins/<mint>` answers 200 with the not-found content.
- [ ] The board shows at most 200 coins and a coin page at most 100 events; no paging.
- [ ] The landing page, FAQ and footer say "devnet preview" whatever the cluster.
- [ ] No Lighthouse run, screen reader pass or reduced-motion check on the new wallet and claim controls.

From poomp: the "Not verified" list at the end of `apps/poomp/README.md` (no request has ever been made to X or Anthropic; the two workflows have never run).

From the program and the keeper: **their reports were not given to the author of this file.** Paste their "unverified" lists here before using this checklist. What can be said from reading the code and READMEs, which is not a substitute:

- [ ] The program has only run on a local validator against a pump.fun mainnet snapshot from 2026-11-28. pump.fun can upgrade its programs at any time; the vault reads their accounts at fixed offsets and the SDK throws when the layout changes. Someone must own "pump.fun changed" as an incident.
- [ ] By design the program trusts three parties: the rewards authority for merkle roots, pump.fun's own admins, and the upgrade authority (the header of `programs/vault/src/lib.rs` says so).
- [ ] The keeper has never run against a public RPC. Its holder snapshot is one `getProgramAccounts` call per coin, which public and cheap RPC plans often refuse or throttle.
- [ ] The keeper has no lock against a second copy of itself. The blueprint prevents a second copy on Render; nothing prevents one elsewhere with the same keys.
- [ ] The program's time locks (24 hours, 48 hours, 3 days) have never been waited out for real; tests use the short-timelock build.

**The switch itself**, when everything above is done: deploy the audited binary to mainnet with the mainnet keys, initialise, make the table (the script in 4.5 refuses mainnet on purpose; changing that is a reviewed commit), then a commit that sets the mainnet values in the mainnet blueprint, then `NEXT_PUBLIC_MAINNET_APPROVED`, then `PLATFORM_NETWORK=mainnet` for poomp last.

## 10. What was checked (2026-11-28, on this machine)

| Check | Result |
|---|---|
| `render.yaml` parses, and validates against Render's published schema (`https://render.com/schema/render.yaml.json`, fetched today) with ajv 8.17.1; a deliberately broken copy fails the same check | Pass |
| `bop-keeper` build command, run word for word in a clean copy of the repository (no `node_modules`, no `dist`) with `NODE_ENV=production` | Pass. `node dist/main.js` then stops with `RPC_URL is required`, as it should with no environment. |
| `bop-web` build command, same way, with devnet values and a database URL that refuses connections | Pass. The board is prerendered in its "could not be read" state and re-read 5 seconds after the first request. So a build does not need the database. |
| `bop-web` start command with `PORT=3331` | `/`, `/coins`, `/launch` answer 200. Stopped afterwards. |
| The pre-deploy path `node ../../packages/db/migrate.ts` resolves from `apps/web` | Yes: it ran and failed on the refused connection, exit 1 (which on Render cancels the deploy). It was not run against a database in this task. |
| `poomp-tick` build command `npm ci --omit=dev` | Pass. `node src/tick.ts` starts, prints its settings with `"dryRun":true`, and stops with `DATABASE_URL is not set`. |
| Production `bop_vault.so` deployed to a second local validator (own ports, own ledger, throwaway keys) with the exact `solana program deploy` flags of 4.4 | Pass. Cost 5.777 SOL. |
| The script in 4.5 against that validator: `show`; `init` with the wrong signer, with a 60 second window, and with guardian equal to admin (each refused before sending); `table` before `init` (refused); `init` without `CONFIRM` (nothing sent, platform still not initialised); `init` (stored admin, guardian, treasury, rewards authority, fee 100, window 259200 read back and correct); `init` again (refused); `table` dry run; `table` (16 addresses, table read back) | Pass. The script text in this file is compared with the tested file byte for byte. |
| `strings ... | grep -c "TEST BUILD"` tells the two binaries apart | 0 for `bop_vault.so`, 1 for `bop_vault.test.so` |
| Cleanup | The validator, its ledger and its throwaway keys are gone. Port 3311 and `apps/web/.next` were not touched. Another agent's dev stack was running on 8899 and was left alone. |

## 11. Not verified

- **The blueprint has never been applied.** Schema-valid is not the same as accepted by Render: plan availability on a Hobby workspace, the `domains` entry before DNS exists, a disk on a `0.5c-512mb` web service and the blank-secret question are all untested.
- Whether Render's blueprint screen shows prices. The docs do not say. Section 1 is from the pricing page.
- Whether an empty `sync: false` field is accepted at creation.
- Whether the build and pre-deploy steps can reach the database's internal URL. Render's docs do not say. The site's build does not need it (checked); the pre-deploy migration does. If the first deploy fails there with a connection error, that is this.
- Whether Render sets `NODE_ENV=production` during builds. The build commands use `--include=dev` so they work either way.
- Whether `NODE_VERSION=24.21.0` is a version Render can install. It is the one on this machine. Render's default on 2026-11-28 is 24.22.1; if the pinned one is refused, use that and re-run the tests on it.
- The Linux build. Everything was built on macOS. `sharp` and the optional native modules install different binaries on Render; the lockfile lists the Linux ones.
- Whether 512 MB is enough for `bop-web` and `bop-keeper`.
- How Render combines `rootDir` with `buildFilter.paths`. The docs say they can be combined and that filter paths are relative to the repository root; the exact rule is not written down.
- That a service with a disk is really stopped before the new one starts, in practice. It is what the disks page says.
- Whether a 503 from `/healthz` for 60 seconds restarts a web service that has a disk the same way as one without.
- **pump.fun on devnet** (4.1). Not looked at. This is the biggest unknown in the whole plan.
- Devnet faucet limits, and whether 7 SOL is easy to get.
- The fresh-program-id steps in 4.2 were written from a search of the repository, not run.
- The script in 4.5 against devnet, and its mainnet refusal (the genesis-hash comparison was not exercised, because no mainnet or devnet RPC was contacted).
- Namecheap's current screens. The records are Render's; the menu names are from memory of Namecheap.
- The number of proxy hops on Render (8.4), and the method given there.
- Render Postgres backup and recovery on the smallest plan.
- Everything in section 9.

## 12. Sources (all read 2026-11-28)

| What | Page |
|---|---|
| Service types, fields, plan ids, `sync: false`, `generateValue`, `fromDatabase`, `preDeployCommand` (paid web, private, worker), `healthCheckPath` (web only), `numInstances`, `disk`, `domains`, database fields, `ipAllowList` | https://render.com/docs/blueprint-spec |
| Creating a blueprint in the dashboard, sync behaviour, removed resources are kept | https://render.com/docs/infrastructure-as-code |
| Root directory, build filters, "native runtime can access files outside their root directory" | https://render.com/docs/monorepo-support |
| Node version: `NODE_VERSION` first, then `.node-version`, `.nvmrc`, `engines`; default 24.22.1 | https://render.com/docs/node-version |
| Deploy sequence, 60 seconds overlap, pre-deploy command, overlapping deploys | https://render.com/docs/deploys |
| Health checks: HTTP for web services, TCP for private services, 15 s and 60 s thresholds | https://render.com/docs/health-checks |
| Disks: old instance stopped first, no scaling, paid web, private and worker services | https://render.com/docs/disks |
| Cron jobs: UTC, one run at a time, $1 minimum, 12 hour limit | https://render.com/docs/cronjobs |
| Background workers and cron jobs can send but not receive private network traffic; same region and workspace | https://render.com/docs/private-network |
| Postgres internal and external URLs, TLS, access control | https://render.com/docs/postgresql-creating-connecting |
| Environment variables, the three save buttons, secret files (dashboard only, `/etc/secrets/<name>`, 1 MB) | https://render.com/docs/configure-environment-variables |
| Free plan limits (15 minutes idle, 30 day database) | https://render.com/docs/free |
| Webhooks need a Pro workspace; 15 second timeout, 8 attempts | https://render.com/docs/webhooks |
| Custom domains, root and `www`, certificates, CAA, 2 included on Hobby | https://render.com/docs/custom-domains |
| Namecheap records: `A @ 216.24.57.1`, `CNAME www <service>.onrender.com`, remove `AAAA` | https://render.com/docs/configure-namecheap-dns |
| Prices | https://render.com/pricing |
| The blueprint JSON schema used for validation | https://render.com/schema/render.yaml.json |

## 13. Version 3 (added 2026-11-30)

Sections 1 to 12 were written for version 2 and still hold. This section is what version 3 changes for whoever deploys and runs the platform. What version 3 is: `docs/V3_SPEC.md`. Nothing in this section was run against devnet, mainnet or Render.

### 13.1 What changes at deploy time

| Piece | What to know |
|---|---|
| The program | Same program id, new binary. Build both binaries as in 4.3 and deploy the production one (`target/deploy/bop_vault.so`, never `bop_vault.test.so`: the TEST build has holds of seconds). The IDL has 51 instructions. No account needs migrating and none exists yet. |
| The database | One new migration, `0005_growth_v3.sql`, applied by the next deploy like any other (8.1). It only adds columns and tables. |
| The SDK | `@bop/sdk` 3.0.0. The site and the keeper each install a packed copy, so both must be rebuilt after it changes. |
| pump.fun on devnet (4.1) | **Looked at on 2026-11-30, read-only** (see 4.1). A different, older build than the tests used, but every instruction the vault and the SDK call is there with the same interface. SOL only (no USDC), curves 100 times smaller, and the keeper's collect and rewards thresholds need lowering for section 7. `pump-caps.ts` still has no devnet row, so the SDK and the keeper keep warning that devnet's capabilities are unknown; that is a note, not a pause. |
| Site flags | `NEXT_PUBLIC_TRADE_ENABLED` and `NEXT_PUBLIC_CRANK_ENABLED` are not in `render.yaml`, so both are off on a blueprint deploy: the trade tab holds no field and "Poke the vault" has no button. Each needs exactly `true` and "Save, rebuild, and deploy". Every creator option of version 3 is off until a creator switches it on in the form. |

### 13.2 Running it

- **New keeper tasks and their intervals** (all optional, defaults in brackets): `EARLY_INTERVAL_SECS` (30), `HOLDERS_INTERVAL_SECS` (120), `STALL_INTERVAL_SECS` (3600), `UPSTREAM_INTERVAL_SECS` (3600). Limits: `EARLY_MAX_COINS_PER_TICK`, `EARLY_MAX_SIGNATURES`, `HOLDERS_MAX_COINS_PER_TICK`, `HOLDERS_MAX_AGE_SECS`. `apps/keeper/README.md` has each one.
- **`TRIAL_COMMIT_WINDOW_SECS`** (1209600) joins `LATCH_FALLBACK_SECS` and `REARM_COOLDOWN_SECS` as a setting that must match the deployed program build. Leave it unset in production. It exists so a TEST build's 8 second collect window can be told to the keeper.
- **`MIN_REWARDS_EPOCH_LAMPORTS` may not be above 0.05 SOL** any more, and `TOKEN_QUOTE_THRESHOLD_DIVISOR` has a floor. The keeper refuses to start otherwise: a keeper that waited for a bigger bucket than the program's stall floor could be raced by the stall release on a coin that switched the rule on.
- **The pump.fun watch.** Once an hour the keeper checks pump.fun's three programs and their config. A changed build or config sets a note on `/healthz` and on the site. It never stops cranking. After the compatibility tests pass against a refreshed snapshot, clear the note with `npm --prefix apps/keeper run ack-upstream` (it needs the database and nothing else: no key, no RPC).
- **ALERT lines in the keeper log.** A stall release or a stalled dev-token burn means holder rewards went unposted for a coin's whole stall period. Check the rewards key and the sampling task.
- **`bop-crank`**: `npm --prefix apps/keeper run crank -- --help`. Anyone can run it with any funded wallet; it is what keeps coins collecting, burning and paying if the operator's keeper is down. It reads one keypair file, named with `--keypair`, and never the Solana CLI config. Do not give it the rewards key: it has no use for it. To let it pay out posted rounds, point `--epoch-files` at the keeper's public address (or at a folder made with `--save-epoch-files`, served by any web server).
- **Published files.** The keeper's HTTP port now also serves `/early/<mint>.json` and `/epoch-files/<mint>/index.json`, and the site serves a coin's window file and round files from the database at `/early/<mint>` and `/epoch-files/<mint>/<asset>/<epoch>`. They hold no secret.
- **Claim links.** A creator who holds a team share for a claim link sees the link once, in the launch form. The site, the keeper and the database never store it. If it is lost, the share goes to buy and burn at its deadline; nobody can reissue it.

Off switches (adds to 8.2):

| To stop | Do this |
|---|---|
| "Poke the vault" buttons on the site | `NEXT_PUBLIC_CRANK_ENABLED` unset or not `true`, "Save, rebuild, and deploy". The instructions stay public on chain. |
| The trade tab | `NEXT_PUBLIC_TRADE_ENABLED` unset or not `true`, same button. |
| A stall release you think is wrong | There is no switch: it is the coin's own rule, on chain, and anyone can send it once it is due. Posting a real round of at least a tenth of the bucket is what restarts the clock. |

### 13.3 What was checked (2026-11-30, on this machine)

Local validators on private ports with their own ledgers, a throwaway PostgreSQL, the TEST build of the program. Port 8899, port 3311 and `apps/web/.next` were not touched; the site was built into its own folder and that folder was deleted afterwards. Everything started for these checks was stopped.

| Check | Result |
|---|---|
| `scripts/test-keeper.sh` (each e2e file on its own fresh ledger) | `keeper.e2e.ts` 13 of 13, `v3.e2e.ts` 3 of 3 |
| `scripts/test-vault.sh` with `SKIP_BUILD=1` (the binaries on disk, no program source changed since they were built) | `vault.test.ts` 21 of 21; the other files 110 of 111, the one left being probe P1, which is marked as a measurement and does not fail the run (`docs/V3_SPEC.md`) |
| `scripts/dev-stack.sh start`, `status`, `trade`, `keeper stop`, `crank --dry-run`, `crank`, `keeper start`, `stop`, on `DEV_RPC_PORT=18799` with its own `DEV_STATE_DIR` | Pass |
| Site e2e against that stack: `npm run test:e2e` (39), `test:e2e:trade` (9), `test:e2e:crank` (5), `test:e2e:disclosure` (3) | All pass |
| `next build` with the stack's env block and `NEXT_PUBLIC_CRANK_ENABLED=true`, then `next start` | Built, served |
| Browser, 360x740: home, launch (all 8 steps, "more rules" with everything off and with the hold and the early rule on, the review opened by a real press), how, questions, and a coin's pop-up on all nine tabs | No page scroll in either direction on any of them. The "more rules" dialog fits with everything off and scrolls inside itself, not the page, once rules are switched on. |
| The fixed labels | "devnet preview" and "not affiliated with pump.fun" are on screen under every panel. "Fee to confirm" is printed where the platform fee was not read from the chain (the fee splitter, the questions panel); the review says the fee is read from the chain when the launch is priced, and a launched coin's fine print prints the fee its vault was made with. |
| Touch targets, measured by script on every screen above | Every visible control is at least 44 by 44, counting the enlarged hit area the small help dots and the mascot button carry (their painted size is 32 by 32 and 88 by 26). |
| Contrast, measured by script on every screen above (text against its painted background, 4.5:1, 3:1 for large text) | No failure found once transitions had finished. Text over gradients and pictures is not measured by the script. |
| Keyboard, in the coin pop-up | Arrow keys move between the nine tabs (one tab stop), Tab goes into the panel, the focus ring is a solid 3px outline, Escape closes the pop-up. The "more rules" and review dialogs put focus on their heading when they open, and the review returns focus to the button that opened it. A pop-up opened straight from its address leaves focus on the page body when it closes. |
| Console at 360 and at 1440 wide | No errors |
| The how panel at 360 wide | The wave gate found the story's "launch a coin" button, meant for wide screens only, showing on phones and cut off by the panel's edge (in a production build the shared button's own `display` won over the rule that hides it). `how.module.css` now hides it with two classes. Checked on a production build: hidden at 360, shown at 1280. |

### 13.4 Not verified for version 3

- Anything on real devnet, including that pump.fun's devnet build has the calls the vault makes.
- Timing under the production constants (3 to 90 day holds, the 14 day collect window, 14 to 365 day stall periods, 30 to 730 day claim deadlines, 7 day vesting floor). Tests use the TEST build.
- Real wallet behaviour: every test wallet is a keypair in memory.
- Screen reader output.
- Reduced motion beyond a first look. The wave gate's browser reported `prefers-reduced-motion: reduce`, and on a production build the home, how and launch panels at 360 wide ran nothing but a 200 ms panel fade and 160 ms colour changes. The coin pop-up, the dialogs and every other screen were not watched under it; their stylesheets were read.
- A full keyboard pass of every screen, widths between 360 and 1440, Lighthouse, and the house inspector scripts. This package changed no page code.
- The new routes and tasks on Render: memory, the keeper's extra RPC use from the `holders` and `early` tasks, and whether the site can reach the keeper's files.
- Everything in section 11 that was unverified before is still unverified.
