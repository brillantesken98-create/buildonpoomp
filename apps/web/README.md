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
| `NEXT_PUBLIC_MAINNET_APPROVED` | `mainnet-beta` is refused unless this holds the phrase in `lib/config.ts` (`MAINNET_APPROVAL_PHRASE`). The owner has not approved mainnet: do not set it. |
| `NEXT_PUBLIC_SITE_URL` | Public origin of this site. Metadata URIs are built from it and are permanent, so set it before the first launch. |
| `DATABASE_URL` | The keeper's PostgreSQL (server only): the board, coin pages, claims and the metadata store. `DATABASE_SSL=true` for TLS. |
| `METADATA_TRUSTED_PROXY_HOPS` | How many proxies in front of the site append to `X-Forwarded-For`. **Required off localnet: uploads answer 503 until it is set** (the reason is in the server log). With `0` no proxy is trusted, a caller's address is not known, and the per-address limits are off (per-wallet and site-wide limits still hold); an unknown address is never counted under a key all callers share. Next.js only fills `X-Forwarded-For` from the socket when the client sent none, so without a proxy the header cannot be trusted. |
| `METADATA_IP_SALT` | Secret key (16+ characters) for the stored address hashes. **Required off localnet**; there is no built-in value. The hash is an HMAC that changes every UTC day, IPv6 callers are counted by /64, and hashes older than two days are deleted. |
| `METADATA_MIN_WALLET_LAMPORTS` | An upload needs a signing wallet holding at least this much on the configured cluster (default 12000000, about a launch). `0` switches the check off. |
| `METADATA_UPLOADS_PER_*`, `METADATA_TOTAL_BYTES`, `METADATA_PENDING_BYTES`, `METADATA_UNUSED_HOURS` | The upload limits (defaults in `lib/metadata-rules.ts`). `TOTAL_BYTES` counts pictures that coins on the board use; `PENDING_BYTES` (512 MB) counts uploads no coin uses yet, which are deleted after `UNUSED_HOURS` (24) while the keeper is running without discovery errors. |
| `NEXT_DIST_DIR` | Build folder, default `.next`. Use another one for a second build next to a running server. |

`NEXT_PUBLIC_*` values are written into the bundle at build time: build and start with the same values.

The whole platform on this machine: `bash ../../scripts/dev-stack.sh start` (local validator with pump.fun's programs, the vault's test build, the platform and its lookup table, a throwaway PostgreSQL, the keeper), which prints the env block; `... stop` removes it all.

```sh
set -a && . ../../.dev-stack/web.env && set +a
npx next build && npx next start -p 3331
```

A localnet build served from this machine also has a test wallet in the wallet menu (a keypair made in memory, funded by airdrop). No other build contains its code: `node scripts/check-no-test-wallet.mjs <build folder>` searches a build to prove it.

| Check | Command |
|---|---|
| Types, lint | `npm run typecheck`, `npx eslint` |
| Unit tests (config, validation, error decoding, upload rules) | `npm test` (with no `NEXT_PUBLIC_*` in the environment) |
| Launch end to end on the dev stack, site on 3331 (or wherever `NEXT_PUBLIC_SITE_URL` in that env block points) | `set -a && . ../../.dev-stack/web.env && set +a && npm run test:e2e` |
| Upload guards and abuse cases against the running site (exits 1 if one is not held) | `node test/e2e/upload-guards.mjs some.jpg` |

Database: every migration in `packages/db/migrations` must be applied (`DATABASE_URL=... node packages/db/migrate.ts`). The board, the coin dialog and the claims route read the version 2 columns of `0003_vault_v2.sql` (`active`, `quote_*`, `reserve_bps`, `dev_holder_alloc_tokens`, and `asset` on the reward tables), so they fail against a database that stops at `0002`.

The launch form asks what it always asked (one split, one payout wallet, a lock, an optional locked dev buy on a SOL coin) and maps it onto version 2 of the vault in `lib/chain/launch.ts`: the one split is sent as both the bonding-curve split and the after-graduation split, with no team list, burn reserve, milestones or loyalty weighting. The launch is the SDK's: one transaction (`launch`) when it fits, otherwise `init-vault` then `create`, both signed by the wallet and the mint key before either is sent. If the first lands and the second does not, no coin exists; the form can send the second again while its page is open, and the vault's page lets the launching wallet close the vault and take everything back.

Every page sends a Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff` and a referrer policy (`next.config.ts`). `connect-src` is this site plus the origin of `NEXT_PUBLIC_RPC_URL` and its websocket, so an RPC on a different host for websockets needs adding there.
