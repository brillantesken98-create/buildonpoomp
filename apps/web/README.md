This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Pointing the site at a cluster

With no environment the site is the preview: the launch form checks itself and signs nothing, the board is empty, and no wallet code runs. Everything below is read in `lib/config.ts` (the rules have tests in `test/config.test.ts`).

| Variable | What it does |
|---|---|
| `NEXT_PUBLIC_CLUSTER` | `localnet`, `devnet` or `mainnet-beta`. Anything else switches nothing on. |
| `NEXT_PUBLIC_RPC_URL` | RPC of that cluster. `localnet` needs one on this machine; the others refuse one on this machine. Before anything is signed the RPC's genesis hash is checked against the cluster. |
| `NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID` | The vault program on that cluster. |
| `NEXT_PUBLIC_LOOKUP_TABLE` | The platform's launch lookup table (since version 2 of the vault: one table holding what a SOL launch and a USDC launch always touch; the site accepts exactly those addresses). Without it a launch with no dev buy is two transactions, and a launch with a dev buy does not fit at all: it is refused when it is priced, before any wallet opens. |
| `NEXT_PUBLIC_LAUNCH_ENABLED` | Exactly `true` lets the launch form sign and send. |
| `NEXT_PUBLIC_TRADE_ENABLED` | Exactly `true` lets the trade tab of a coin's pop-up build, sign and send buys and sells on pump.fun (needs a cluster configured). Anything else: the tab says trading is not switched on and holds no field and no button. |
| `NEXT_PUBLIC_CRANK_ENABLED` | Exactly `true` lets the site offer the public crank steps (collect, buy back and burn, pay out, settle a hold, expire a held share) as buttons a visitor's own wallet signs (needs a cluster configured). Off by default; with it off the site says the buttons are not switched on in this build and names the command line tool instead. It never changes what any wallet may send with the SDK. |
| `NEXT_PUBLIC_MAINNET_APPROVED` | `mainnet-beta` is refused unless this holds the phrase in `lib/config.ts` (`MAINNET_APPROVAL_PHRASE`). The owner has not approved mainnet: do not set it. |
| `NEXT_PUBLIC_SITE_URL` | Public origin of this site. Metadata URIs are built from it and are permanent, so set it before the first launch. |
| `DATABASE_URL` | The keeper's PostgreSQL (server only): the board, coin pages, claims and the metadata store. `DATABASE_SSL=true` for TLS. |
| `METADATA_TRUSTED_PROXY_HOPS` | How many proxies in front of the site append to `X-Forwarded-For`. **Required off localnet: uploads answer 503 until it is set** (the reason is in the server log). With `0` no proxy is trusted, a caller's address is not known, and the per-address limits are off (per-wallet and site-wide limits still hold); an unknown address is never counted under a key all callers share. Next.js only fills `X-Forwarded-For` from the socket when the client sent none, so without a proxy the header cannot be trusted. |
| `METADATA_IP_SALT` | Secret key (16+ characters) for the stored address hashes. **Required off localnet**; there is no built-in value. The hash is an HMAC that changes every UTC day, IPv6 callers are counted by /64, and hashes older than two days are deleted. |
| `METADATA_MIN_WALLET_LAMPORTS` | An upload needs a signing wallet holding at least this much on the configured cluster (default 12000000, about a launch). `0` switches the check off. |
| `METADATA_UPLOADS_PER_*`, `METADATA_TOTAL_BYTES`, `METADATA_PENDING_BYTES`, `METADATA_UNUSED_HOURS` | The upload limits (defaults in `lib/metadata-rules.ts`). `TOTAL_BYTES` counts pictures that coins on the board use; `PENDING_BYTES` (512 MB) counts uploads no coin uses yet, which are deleted after `UNUSED_HOURS` (24) while the keeper is running without discovery errors. |
| `NEXT_DIST_DIR` | Build folder, default `.next`. Use another one for a second build next to a running server. `next build` then adds that folder's type paths to `tsconfig.json`: put the file back afterwards (`git checkout tsconfig.json`). |

`NEXT_PUBLIC_*` values are written into the bundle at build time: build and start with the same values.

The whole platform on this machine: `bash ../../scripts/dev-stack.sh start` (local validator with pump.fun's programs, the vault's test build, the platform and its lookup table, a throwaway PostgreSQL, the keeper), which prints the env block; `... stop` removes it all. `... keeper stop|start` stops and restarts only the keeper, and `... crank [bop-crank options]` runs one round of the public crank with a throwaway wallet that has no role (`--dry-run` sends nothing).

```sh
set -a && . ../../.dev-stack/web.env && set +a
npx next build && npx next start -p 3331
```

A localnet build served from this machine also has a test wallet in the wallet menu (a keypair made in memory, funded by airdrop). No other build contains its code: `node scripts/check-no-test-wallet.mjs <build folder>` searches a build to prove it (with no folder given it searches `NEXT_DIST_DIR`, or `.next`).

| Check | Command |
|---|---|
| Types, lint | `npm run typecheck`, `npx eslint` |
| Unit tests (config, validation, error decoding, upload rules) | `npm test` (with no `NEXT_PUBLIC_*` in the environment) |
| Launch end to end on the dev stack, site on 3331 (or wherever `NEXT_PUBLIC_SITE_URL` in that env block points) | `set -a && . ../../.dev-stack/web.env && set +a && npm run test:e2e` |
| Trade tab end to end on a local validator of your own (never port 8899): curve and PumpSwap buys and sells in SOL and USDC, each held against what moved on the chain, and every refusal | `set -a && . <your stack>/web.env && set +a && npm run test:e2e:trade` (the env block needs `NEXT_PUBLIC_TRADE_ENABLED=true`; the dev stack prints it unless it was started with `DEV_TRADE_ENABLED=false`) |
| "Poke the vault" end to end on a local validator of your own (never port 8899): a wallet with no role reads what is ready and sends a collect and a buyback, each held against the chain and against the cost the row showed | `set -a && . <your stack>/web.env && set +a && npm run test:e2e:crank` (the env block needs `NEXT_PUBLIC_CRANK_ENABLED=true`, which the dev stack prints only when started with `DEV_CRANK_ENABLED=true`; no site needed) |
| Fine print end to end on the dev stack with the site running: after a launch `/api/disclosure` equals the SDK's `getDisclosure`, and the form's panel equals it too | `set -a && . ../../.dev-stack/web.env && set +a && npm run test:e2e:disclosure` |
| Upload guards and abuse cases against the running site (exits 1 if one is not held) | `node test/e2e/upload-guards.mjs some.jpg` |

Database: every migration in `packages/db/migrations` must be applied (`DATABASE_URL=... node packages/db/migrate.ts`). The board, the coin dialog and the claims route read the version 2 columns of `0003_vault_v2.sql` (`active`, `quote_*`, `reserve_bps`, `dev_holder_alloc_tokens`, and `asset` on the reward tables), so they fail against a database that stops at `0002`. The vault tab's "Waiting at pump.fun" row reads `coins.pending_creator_fee` and the status line's third chip reads `upstream_programs`, both from `0005_growth_v3.sql`; a database that stops at `0004` shows no chip and prints 0 there, and the server log says why.

pump.fun compatibility (P0): every quote carries pump.fun's first-slot fee when the trade is in the slot the coin was created in, and the trade tab shows it as its own row, already inside the figures above. A failed simulation is classified by the SDK from the program that actually refused (`tradeFailureOf`, keyed on the venue, because the same error number means different things on the bonding curve and on PumpSwap) and the site prints its own sentence for that class (`lib/copy/p0.ts`); no log text reaches the page. Launch and trade are stopped only when a live read of pump.fun's own programs on this cluster fails (`checkPumpCompat().ok === false`, read through `readPumpCompat` in `lib/chain/trade.ts` and kept for a minute); a read that could not be made pauses nothing. An account longer than the vendored IDL, or a changed pump.fun setting, is a note above the button and a chip in the status line, never a pause.

The launch form asks what it always asked (one split, one payout wallet, a lock, an optional locked dev buy) and then one more step, `extras`, with six options that are all off until a visitor opens one: the pair (SOL, or USDC when the platform has it switched on and pump.fun lists it), a second split after graduation, loyalty-weighted holder rewards, a team of up to 8 wallets, burn milestones and dev-lock milestones. Every rule, limit and sentence of the extras is in `lib/launch-extras.ts` (no React, no chain library; `test/launch-extras.test.ts`), and `toSdkParams` there is the one mapping onto the SDK's launch builder: with nothing switched on it produces exactly the launch the form sent before (the one split as both the bonding-curve split and the after-graduation split, no team list, burn reserve, milestones or loyalty weighting). A burn reserve is carved out of buyback and burn in both splits; burn rows and dev rows with the same reading become one milestone; a burn deadline is fixed once, when the launch is priced, and every later build of that launch carries it. pump.fun's starting figures (and whether USDC is on) are read from the chain when the extras step opens (`readLaunchFacts` in `lib/chain/launch.ts`); without them the form checks everything else and the chain refuses the rest when the launch is priced. A USDC coin's dev buy is paid in USDC and priced on its own line; rent and network fees are always SOL. The launch is the SDK's: one transaction (`launch`) when it fits, otherwise `init-vault` then `create`, both signed by the wallet and the mint key before either is sent (with a team, milestones and a dev buy together it is two). What is signed must match what was priced, the vault's rules included (`rulesDigest`). If the first lands and the second does not, no coin exists; the form can send the second again while its page is open, and the vault's page lets the launching wallet close the vault and take everything back, in USDC for a USDC coin. The end-to-end test expects the dev stack's TEST build of the vault program, whose confirmation times are seconds: it hands the SDK that build's limits through `Deps.testLimits`, which the site itself never sets. Against a stack that deployed the production build, run it with `E2E_VAULT_BUILD=prod`.

The trade tab of a coin's pop-up reads the market from the chain and holds this site's record of the coin against it: if the chain says the coin trades in something else (other decimals, SOL or not), nothing is quoted or built (`pairMismatch` in `lib/trade.ts`). A slippage limit above 10% is accepted for one trade (side, wallet, limit and a worst case no larger than the one that was shown); anything larger asks again. The creator fee is said to go to the coin's vault only while pump.fun, read just now, still pays it to the vault's inbox (`redirected` in `lib/chain/trade.ts`) and the keeper has not marked the vault detached.

Every page sends a Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff` and a referrer policy (`next.config.ts`). `connect-src` is this site plus the origin of `NEXT_PUBLIC_RPC_URL` and its websocket, so an RPC on a different host for websockets needs adding there.
