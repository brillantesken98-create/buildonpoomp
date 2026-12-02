# buildonpoomp.fun: notes for Claude Code

Start with `docs/HANDOFF.md`: what is live, what is not, and what comes next. The mainnet plan is `docs/MAINNET_READINESS.md`; the deploy runbook is `docs/DEPLOY.md`.

## What this is

A launch platform on top of pump.fun (Solana): coins are created and traded on pump.fun, and a vault program enforces the creator's fee rules (split, buyback and burn, holder rewards, locks). It is a parody of pump.fun with a brick mascot, poomp, and it presents itself as a people's platform. It is independent and not affiliated with pump.fun.

- `apps/web`: the site (Next.js 16, CSS Modules, one fixed screen of tab-switched panels: home, launch, how, questions). Read `apps/web/AGENTS.md`.
- `apps/keeper`: cranks vaults and, with a hot rewards key, posts reward rounds.
- `apps/poomp`: the mascot's automated posts on X (parked).
- `programs/vault`: the Anchor 0.31.1 program `bop_vault`.
- `packages/sdk`, `packages/db`: shared SDK and the database schema and migrations.
- `tools/logo`: brand art and memes (`tools/logo/src/meme-*.svg`, rendered by `node tools/logo/meme.mjs <names>`).
- `apps/web/.taste-skill/card.md`: the site's direction card and a dated log of every design change. Add a short dated section for each change you make to the site.

Work on branch `growth-v3`. `main` is what the live site runs.

## The owner's standing rules

Chain and keys:
- Never send a transaction to mainnet or devnet, and never sign anything outside a local validator. Read-only RPC calls are fine.
- Never read, print or handle keys, seed phrases, API keys or passwords. Never read `.keys/` or `~/.config/solana`, never run `solana config set`. The owner makes every real key in their own Terminal app (not a terminal Claude can read) and pastes only public addresses into chat. Secrets go straight into Render or GitHub fields, typed by the owner.
- On the owner's Mac, ports 8899, 3311 and 3100 belong to other processes: never use or stop them, and never stop a process you did not start. Local validators run on private ports with their own ledgers.

Deploys, money and accounts:
- Ask before every production deploy, anything that costs money, global installs and the first download of a tool. Ask before every `git push`.
- The owner does sign-ins, account creation, CAPTCHAs and security or login changes.

Words on the site (`apps/web/test/copy-rules.test.ts` enforces many of these):
- Never invent proof or promises: no testimonials, logos, counts, stats, prices, dates or guarantees. The platform fee reads "Fee to confirm" until the owner sets one.
- "devnet preview" and "not affiliated with pump.fun" stay visible while the site runs on devnet.
- No em dashes or en dashes in site copy. Never the word "retard" or any variant, no slurs, no disability jokes.
- No lottery, presale, fixed-price first buy, paid promotion, points or platform token. No price talk and no buy or sell advice.
- No claim that users or a community own, run or govern the platform. No "market cap" on home. Holders are always "eligible holders". A release goes "to buy and burn".
- poomp's voice is lowercase, short and misspelled ("am brick", "stil", "bilding"); labels, figures and facts are spelled right.
- The logo stays a brick with a face. Memes name pump.fun in words only (never its logo, pill or capsule), carry no bottom labels, and show no prices, stats, advice, real people or allegations. A pump.fun parody is the default meme angle.

Design: the owner's global Website Build Standard (`~/.claude/CLAUDE.md` and the `website-standard` skill on the owner's Mac) governs every site change. If you do not have them, keep to the direction card and verify every change in a real browser, at phone and desktop sizes, before calling it done.

## How to check work

- From `apps/web`: `npm run typecheck`, `npm run lint`, `npm test`.
- Program and keeper: `bash scripts/test-vault.sh`, `bash scripts/test-keeper.sh` (check their ports first).
- Production builds go into a scratch folder, never `.next`: copy `tsconfig.json` and `next-env.d.ts` aside, run `NEXT_DIST_DIR=.next-<name> npx --offline next build`, restore both files, serve with `NEXT_DIST_DIR=.next-<name> npx --offline next start -p <free port>`, and delete the folder when done.
- Home must fit one screen with no scrolling at common sizes. The last fixes were measured by sweeping thousands of viewport sizes in one headless page load; the numbers are in `card.md` and in the commit messages of `cc28b31` and `d7a4460`.
- On the owner's Mac, Playwright's Chrome is not installed (ask before installing it); the Taste skill's `scripts/lib/cdp.mjs` drives the installed Brave headless. Reduce Motion is on there and headless Brave inherits it, so emulate `no-preference` when checking motion.

## How the site is deployed

Render, in the owner's account. Push the exact commit to main (`git push origin <sha>:refs/heads/main`) only after the owner says yes. Then watch `render deploys list srv-dc5r1he1egvs73cvor0g --output json` until the deploy for that commit is `live`, and check the live site. Each service rebuilds only when its own folders change (bop-web: `apps/web/**` and `packages/sdk/**`), so a docs-only push deploys nothing. Never apply `render.yaml` as a blueprint: the services already exist (`docs/DEPLOY.md` section 5).
