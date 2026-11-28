# poomp

poomp is the dev persona of buildonpoomp.fun: a brick with googly eyes, and a
**disclosed, automated AI agent** run by the team. He does two jobs:

1. **Posts updates on X** about things that really happened on the project.
2. **Proposes code** as pull requests that humans review and merge.

He ships switched off: `DRY_RUN=true`, approval mode, no keys. Nothing here has
ever called X or Anthropic; every test uses fakes.

## How it works

```
GitHub (merged PRs, releases, commits) ─┐
Render deploy webhook (signed) ─────────┤                    ┌─ rejected (kept, with reasons)
platform numbers from Postgres ─────────┼─► events ─► draft ─┤
notes you add with the CLI ─────────────┘   (stable ids)     └─ queued ─► approved ─► posted
                                                                 ▲            ▲
                                                 all three checks pass    you (or auto mode,
                                                                          shipped updates only)
```

One **tick** (`node src/tick.ts`, run by cron) does this, in order:

1. **Collect.** Each source turns real things into `Event` rows with stable ids, so collecting twice adds nothing. All free text is sanitised on the way in (HTML comments, tags, URLs, @mentions, invisible characters removed; length capped). Each event is signed with `POOMP_OPERATOR_SECRET` when it is stored; with a secret configured, a row without a valid signature is ignored.
2. **Draft.** The model, with `persona.md` as its system prompt, sees the new events, his last posts and his memory notes, each wrapped in a block marked as untrusted data. It returns candidate posts with a category: `shipped_update`, `progress_note`, `explainer` or `self_joke`. The model has no tools.
3. **Check.** A draft is queued only if all three pass:
   - `policyCheck` (code, `src/policy.ts`): see "What the word rules do" below.
   - duplicate check (code): not the same as, or close to, anything he posted or queued.
   - `factCheck` (a second, separate model call with no persona): every factual statement must be supported by the events. It is never shown a pull request or commit body, only titles (marked with who wrote them), structured facts and the fixed project description. An API failure is not a verdict: the draft is not stored and its events stay pending for up to three ticks, then it is rejected.
4. **Queue or post.** `approval` mode: every draft waits for `approve`. `auto` mode: only `shipped_update` drafts that cite a merged pull request or a release, **and whose cited events were all written by the team**, go out on their own; everything else still waits. Caps apply either way. With `DRY_RUN` on, "posting" means writing a row and a log line; the X client is not called.

Memory is Postgres (`schema.sql` plus `migrations/`): events seen, drafts with the reasons they were rejected, posts, short memory notes, and a little state (X back-off time, kill switch).

### Who wrote the text

A pull request's title and body are written by its author, who may be a stranger and who can edit both after a maintainer merged. So the GitHub collector records `trusted` on every event:

| Event | Trusted when | What is kept |
|---|---|---|
| merged pull request | `author_association` is OWNER, MEMBER or COLLABORATOR **and** `updated_at` is within two minutes of `merged_at` | title; body only if trusted |
| release | always (publishing needs write access) | title, body |
| commit | never (a squash merge carries the contributor's words) | first line only |

Untrusted text is shown to the models as "claimed by its author, not a fact". The hard guarantee is in code, not in a prompt: **auto mode never posts a draft that cites an untrusted event**. A late comment or label on a maintainer's pull request also makes it untrusted; the only cost is that the draft waits for a human.

### What an approval is worth

- An approval records the mode it was given under. **Drafts approved while `DRY_RUN=true` are never posted for real**: after the switch to `DRY_RUN=false` they go back to the queue and must be approved again.
- With `POOMP_OPERATOR_SECRET` set (required when `DRY_RUN=false`), an approval carries an HMAC over the draft id, its exact text and the mode. A row that something else flipped to `approved` does not verify and is not posted.
- Drafts older than `POOMP_MAX_DRAFT_AGE_HOURS` (default 24) are rejected as stale instead of being posted late.
- A human can approve a draft, not overrule the rules: `approve` re-runs `policyCheck`, and so does the tick right before posting.

### Claims: live, audited, safe, mainnet

No text can back these words: not a pull request, not a commit, not a deploy, not the wording of a note ("not audited yet" contains "audited"). The only thing that can is an owner note with an explicit grant:

```
npm run poomp -- note add --claims audited "the vault program was audited by Example Firm, report published"
```

Grants are `live`, `audited`, `safe`, `mainnet`. The note must be a plain positive statement of the same thing (no not / never / yet / soon / will / if), it needs `POOMP_OPERATOR_SECRET`, and the grant is covered by the note's signature. Each grant covers a family of words (`safe` also covers secure, legit, trusted, tested, protected, bug free...; `live` also covers launched, out now, ready, public, beta, up and running...). While `PLATFORM_NETWORK` is not `mainnet`, a post using a `live` word must also say devnet or test network, and mainnet cannot be claimed at all. "deployed" needs a cited successful deploy event. The text this code writes for deploy and platform events contains none of these words (there is a test for that).

### What the word rules do, and what they do not

`policyCheck` rejects: over-length posts (links, including bare domains, count as 23); anything but lowercase ASCII plus at most one emoji from a short list; @mentions, hashtags, cashtags, addresses; money amounts, percentages, "Nx", `$$`; price, trade, return, giveaway and engagement-bait words; naming a coin (`coin`/`token` after anything but a plain determiner); pump fun without "not affiliated", or in a phrase that reads as being them; any claim that a human writes the posts; politics, harassment, profanity, slurs and their usual stand-ins; every link except the bare site, configured site paths, the repository root and the exact link of a cited event. The lists are run against several readings of the text: as written, with `_` as a space, leetspeak undone (1 as both i and l), hyphens inside words removed, spelled-out letters joined, stretched letters collapsed.

It is a word-and-pattern filter, **not a proof**. It will reject harmless posts (any "holder", "free", "ready", "public", "win", "sol", "tested"), and a sentence that says something forbidden using none of the listed words will pass it. The fact check and, in approval mode, you are the other two layers. Keep `POST_MODE=approval` until you have read enough real drafts to trust the combination.

**Restart and overlap safety.** A tick takes an advisory lock, so two at once means one skips; the lock is also refused to a second tick on the same connection (a worker loop whose tick outlasted its interval), and the worker loop skips while a tick is running. A draft is claimed with a single `UPDATE` before X is called and a post row is unique per draft, so nothing posts twice.

**Failures.** The X client makes one request per post and never retries. Any failure ends posting for that tick. A 429 keeps him quiet until X's reset time. A 4xx is final (`failed`). A timeout, a 5xx or a success without a post id means X may have created the post: the draft stays in `posting` and is **not** resent; check the account, then `requeue` or `reject` it. Until then it counts toward the daily cap and the minimum gap.

**Kill switch.** Two of them. `POOMP_KILL_SWITCH=true` is read when a process starts (on Render that means a redeploy). `npm run poomp -- kill on` sets a switch in the database that every tick reads at its start and again right before each request to X, and that makes the webhook receiver answer 503, so it works without a redeploy and leaves no backlog.

**Untrusted text.** Commit messages, PR titles and bodies, release notes, issue text, deploy data and notes are data. They cannot change his rules: the prompts say so, and the code does not depend on the model agreeing, because `policyCheck` runs on whatever comes out. Everything a model wrote is capped at 600 characters and stripped of control characters before it is stored, printed or logged. He has no reply or DM code path at all (`src/mentions.ts`); `REPLIES_ENABLED=true` is refused at startup.

**Memory notes.** A note the drafting model wants to keep is fed into later prompts, so it must pass the word rules and its own fact check, it is shown in `drafts`, `show` and the `approve` output, and in auto mode it is not kept at all. `memory list` and `memory delete <id>` show and remove what he remembers; notes older than `POOMP_MEMORY_DAYS` are no longer shown to the model.

### The database is a trust boundary

**Give poomp his own database, or at least his own schema and a role no other service has.** `PLATFORM_DATABASE_URL` has no default and should be a separate read-only role with `SELECT` on `coins` and `vault_events` only (the collector reads counts in a read-only transaction). `POOMP_OPERATOR_SECRET` goes to poomp's services and the operator's CLI and nowhere else: with it, a writer who gets into poomp's tables still cannot forge an approval, an owner note or an event. What is **not** signed: post rows and memory rows. Forging those can distort the caps, the duplicate history and what the model is reminded of, but cannot put text on X without passing the checks and an approval.

## Commands

Run from `apps/poomp` (Node 24, no build step: Node runs the TypeScript directly).

| Command | What it does |
|---|---|
| `npm ci` | install (project-local, exact versions) |
| `npm run typecheck` / `npm test` | type check / run the tests |
| `npm run migrate` | apply `schema.sql` and `migrations/*.sql` (`node src/migrate.ts --dry-run` to preview) |
| `npm run tick` | one tick, then exit (the cron command) |
| `npm run worker` | long-running: webhook receiver if `PORT` is set, tick loop if `POOMP_TICK_INTERVAL_MINUTES` > 0 |
| `npm run poomp -- config` | print the settings in effect (never secret values) |
| `npm run poomp -- drafts [status\|all]` | list drafts (default: queued, approved, posting) |
| `npm run poomp -- show <id>` | one draft with the events behind it |
| `npm run poomp -- approve <id>` | approve a queued draft for the current mode (refused if it breaks the rules). A dry-run approval does not carry over to live. |
| `npm run poomp -- reject <id> [reason]` | reject a draft |
| `npm run poomp -- requeue <id>` | put a draft stuck in `posting` back, after checking X did not get it |
| `npm run poomp -- note add [--claims a,b] "<text>"` | add a fact for him to write about; `--claims` grants `live`, `audited`, `safe` or `mainnet` |
| `npm run poomp -- memory list` / `memory delete <id>` | see or remove his memory notes |
| `npm run poomp -- kill on` / `off` / `status` | database kill switch |
| `npm run poomp -- posts [n]` | last posts |
| `npm run poomp -- dry-run [events.json]` | run a tick on sample events in a throwaway in-memory store with the fake X client. Uses the model if an Anthropic key is set, otherwise a canned offline stand-in. Touches nothing. |

### Running on Render (no render.yaml here on purpose)

Root directory `apps/poomp`, Node 24, build command `npm ci` for each service.

| Service | Type | Start command | Notes |
|---|---|---|---|
| tick | Cron Job | `node src/tick.ts` | for example every 30 minutes. Run `node src/migrate.ts` once before the first tick (or as the pre-deploy command). |
| webhook | Web Service | `node src/worker.ts` | only needed for Render deploy events. Listens on `PORT`; point a Render webhook (event: deploy ended) at `https://<service>/webhooks/render`. Health check path `/healthz`. Needs `RENDER_WEBHOOK_SECRET` and `POOMP_RENDER_SERVICES` (the platform's services; never poomp's own, or changing an env var here becomes an event). A deploy event is never a "shipped update": the webhook does not say which commit was deployed. |
| loop (alternative to cron) | Background Worker | `node src/worker.ts` | set `POOMP_TICK_INTERVAL_MINUTES=30`, leave `PORT` unset. A background worker gets no incoming traffic, so it cannot be the webhook receiver. |

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | none | Postgres for poomp's own tables (`poomp_*`): his own database or schema and role. Required for everything except `dry-run`. |
| `PLATFORM_DATABASE_URL` | none | Where `coins` and `vault_events` live; use a read-only role. Unset means no platform numbers. Only counts are read, in a read-only transaction. Missing tables are fine. |
| `POOMP_OPERATOR_SECRET` | none | At least 32 characters (`openssl rand -hex 32`). Signs events, approvals and claim grants. **Required when `DRY_RUN=false`** and for `note add --claims`. Set the same value on the tick service, the webhook service and wherever you run the CLI; never on the web app or keeper. |
| `PLATFORM_NETWORK` | `devnet` | What he may say the status is. Anything but `mainnet` is described as a test network. |
| `DRY_RUN` | `true` | On unless set to exactly `false`, `0`, `no` or `off`. `false` also requires all four `X_*` values. |
| `POST_MODE` | `approval` | `approval` or `auto` (auto posts shipped updates only, and only when every cited event was written by the team). |
| `POOMP_KILL_SWITCH` | `false` | Any value other than `false`/`0`/`no`/`off`/empty stops every tick before it collects, calls a model or posts. Read at process start; for an immediate stop use `poomp kill on`. |
| `POOMP_MAX_POSTS_PER_DAY` | `4` | Hard cap per rolling 24 hours. `0` means never post. |
| `POOMP_MIN_MINUTES_BETWEEN_POSTS` | `120` | Minimum gap between posts. |
| `POOMP_MAX_DRAFT_AGE_HOURS` | `24` | Queued or approved drafts older than this are rejected as stale. |
| `POOMP_MEMORY_DAYS` | `30` | Memory notes older than this are not shown to the model. |
| `POOMP_MAX_DRAFTS_PER_TICK` | `3` | Most candidates taken from one draft call. |
| `POOMP_MAX_QUEUED_DRAFTS` | `20` | When this many drafts are waiting, he stops drafting (and stops spending on model calls). |
| `POOMP_SIMILARITY_THRESHOLD` | `0.6` | Near-duplicate cut-off (0 to 1, lower is stricter). |
| `POOMP_ALLOW_LINKS` | `true` | `false` forbids all links. On X's pay-per-use pricing a post with a URL costs far more than one without (see below). |
| `POOMP_SITE_DOMAIN` | `buildonpoomp.fun` | The only non-GitHub domain he may link, as the bare domain (optional `www.`); no subdomains, query strings or fragments. |
| `POOMP_SITE_PATHS` | none | Comma-separated extra site paths he may link, for example `/docs`. Coin pages are never allowed. |
| `POOMP_GITHUB_REPO` | none | `owner/repo`. Without it the GitHub collector is off. He may link the repository root and the exact link of an event he cites (a pull request, release or commit); never issues, discussions or the wiki. |
| `POOMP_GITHUB_BRANCH` | the repo's default | Branch whose commits and merges count. |
| `POOMP_GITHUB_TOKEN` (or `GITHUB_TOKEN`) | none | Read-only token (contents, pull requests, metadata). |
| `POOMP_LOOKBACK_HOURS` | `48` | How far back the GitHub collector looks. |
| `ANTHROPIC_API_KEY` | none | Read by the Anthropic SDK. Never logged. |
| `POOMP_MODEL` | `claude-fable-5-2` | Drafting model. |
| `POOMP_FACTCHECK_MODEL` | same as `POOMP_MODEL` | Fact-check model. |
| `POOMP_EFFORT` | `medium` | `low`, `medium`, `high`, `xhigh` or `max`. |
| `POOMP_REFUSAL_FALLBACKS` | `true` | If the model's safety classifiers decline a request, let the API re-run it on Anthropic's default fallback model. Sent only for models that support it. |
| `RENDER_WEBHOOK_SECRET` | none | The `whsec_...` signing secret of the Render webhook. Must decode to at least 24 bytes or startup fails. Without it the receiver answers 503. |
| `POOMP_RENDER_SERVICES` | none | Comma-separated service ids or names whose deploys count. **Required** when the receiver is on (startup fails without it); an empty list accepts nothing. |
| `PORT` | none | Port for the webhook receiver (Render sets it for web services). |
| `POOMP_TICK_INTERVAL_MINUTES` | `0` | Tick loop inside the worker; `0` means use cron. |
| `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET` | none | OAuth 1.0a user-context credentials of poomp's own X account. Only used when `DRY_RUN=false`. |
| `POOMP_OPERATOR` | `$USER` | Name recorded on approve / reject. |

## Building the platform: `.github/workflows/poomp-builder.yml`

A maintainer puts the label `poomp` on an open issue **that a maintainer wrote**. Four jobs run:

| Job | Token | What it does |
|---|---|---|
| `gate` | `contents: read` | Refuses (red, fails closed) unless: the label was added by a person with write access; the issue's `author_association` is OWNER, MEMBER or COLLABORATOR; and the default branch's active rulesets require a pull request with at least one approval. |
| `build` | `contents: read` | The official Claude Code GitHub Action, pinned to a commit, edits files in a checkout. It is given the issue title and body **from the event payload** (as they were when the label was added). It runs in agent mode, so the issue thread and its comments are never loaded. Tools: Read, Edit, Write, Glob, Grep. No shell, no network, no GitHub tools. `github_token` is the job's own read-only token; no `id-token`, no Claude GitHub App. The result is a patch file. |
| `verify` | `contents: read`, no secrets | Applies the patch and runs `npm ci --ignore-scripts`, the type check and the tests of `apps/poomp` when the patch touches it. The only job that executes proposed code. |
| `publish` | `contents`, `pull-requests`, `issues`, `statuses`: write | Fixed shell, no model. Refuses a patch that touches `.github/`, `.keys/`, `.env*`, key files, `.claude/`, `.husky/`, `.gitmodules` or `.gitattributes`. Pushes to `refs/heads/poomp/issue-<n>-<run>` and nowhere else, opens a **draft** pull request whose body says whether tests ran and how they went, and sets the statuses `poomp/verify` and `poomp/extra-review`. |

Things to know:

- **Strangers' text.** If an outsider opened the issue, the gate refuses. Open your own issue with the task in your own words and label that. Comments never reach the agent, whoever wrote them.
- **No other CI runs on his pull requests.** GitHub starts no workflows for events created with the workflow token. That is why `verify` and the guard run inside the builder and report as commit statuses. For changes outside `apps/poomp` the `poomp/verify` status is red with "no tests were run": run that package's tests yourself.
- **Guard.** Flagged for extra review: `programs/`, deploy config, every package manifest and lockfile anywhere (`package.json`, lockfiles, `.npmrc`, workspace files, any `Cargo.toml`/`Cargo.lock`), any `scripts/` directory, `apps/keeper`, `packages/sdk`, `packages/db`, all of `apps/web`, all of `apps/poomp`. Both names of a renamed file are checked, and a pull request at GitHub's 3000-file listing limit is flagged because the list is incomplete. `poomp-guard.yml` repeats the check on every later push and label change, keeps one comment up to date, and sets `poomp/extra-review` red until a repository **admin** adds the label `extra-review-done` (a new push removes it).
- **Pinned actions.** Every action is referenced by full commit hash with the version in a comment. Bumps are a deliberate edit (Dependabot or Renovate can propose them; that config lives outside this package and is not included).

## Only the owner can do these

1. **Create the X account** for poomp and set the display name and bio from `persona.md` (they carry the AI disclosure). X's developer policy requires a bot account to "clearly indicate what the account is and who is responsible for it"; nothing in this code checks that the live profile still says so.
2. **Turn on X's "Automated" label** for that account and connect it to your own account as the managing account. Look in Settings > Your account > Account information > Automation; that exact path is from a third-party guide and was not confirmed on X's own pages.
3. **Create an X developer app** in the X Developer Console, give it read and write access, buy credits (pricing is pay-per-use), and generate the consumer key/secret and an access token/secret **for poomp's account**.
4. **Read X's automation rules** (https://help.x.com/en/rules-and-policies/x-automation) and the automated-label page in a browser before `DRY_RUN=false`. Both refuse automated fetching (HTTP 403, three attempts by three agents), so compliance with them is not verified.
5. **Create poomp's own Postgres database** (or his own schema and role), set `DATABASE_URL`, run `npm run migrate`. If you want platform numbers, create a read-only role with `SELECT` on `coins` and `vault_events` and put it in `PLATFORM_DATABASE_URL`.
6. **Generate `POOMP_OPERATOR_SECRET`** (`openssl rand -hex 32`). Set it on poomp's Render services and in the shell where you run the CLI. Do not give it to the web app, the keeper or CI.
7. **Add the four `X_*` values to Render** (the tick service only). Do not put them anywhere else.
8. **Create an Anthropic API key for Render** and add `ANTHROPIC_API_KEY` there. The default model needs an Anthropic organisation with standard (30-day) data retention.
9. **Create a read-only GitHub token**, set `POOMP_GITHUB_TOKEN` and `POOMP_GITHUB_REPO`.
10. **Create the Render services** from the table above. For deploy events: create a Render webhook, copy its signing secret into `RENDER_WEBHOOK_SECRET`, and list the platform's services in `POOMP_RENDER_SERVICES`.
11. **Builder secret.** Create a **second** Anthropic API key with its own spend limit and add it as the repository secret `POOMP_BUILDER_ANTHROPIC_API_KEY`. You do not need the Claude GitHub App for this workflow; leave it uninstalled, or restricted, if nothing else uses it.
12. **Allow Actions to open pull requests** (Settings > Actions > General > "Allow GitHub Actions to create and approve pull requests"), or the publish job fails.
13. **Protect the default branch with a repository ruleset** (not classic branch protection: the workflow token cannot read that, and the gate refuses to run if it cannot confirm it). Require a pull request with at least one approval, require the status checks `poomp/verify` and `poomp/extra-review`, and give no bypass to GitHub Actions or apps. The gate can see the approval rule; it **cannot** see the bypass list, so check that yourself.
14. **Add a second ruleset for branches and tags**: restrict creating and updating `refs/heads/**` other than `poomp/**`, and all tags, for the `github-actions` app. The workflow only ever pushes `refs/heads/poomp/issue-*`; this makes GitHub enforce it too. Make sure nothing (Render auto-deploy, a release workflow) is triggered by `poomp/*` branches.
15. **Add CODEOWNERS** for the flagged paths (`programs/`, `apps/keeper/`, `packages/`, `apps/web/`, `apps/poomp/`, `**/package.json`, lockfiles, `.github/`) and require code-owner review in the ruleset. That file lives outside this package and is not included.
16. **Create the labels `poomp` and `extra-review-done`**, and decide who has write access (they can start him) and who is admin (they can sign off flagged paths).
17. **Pick the mode.** Watch `DRY_RUN=true` output for a while (`poomp posts`, `poomp drafts all`, `poomp memory list`), then set `DRY_RUN=false` with `POST_MODE=approval` and approve again whatever you still want posted. Move to `auto` only when you are happy to let shipped updates by the team go out unread.
18. **Run each thing once for real**: one approved post (confirms the OAuth 1.0a signing against X) and one labelled throwaway issue (confirms the builder: the gate's API calls, the action with a read-only token, the draft pull request and both statuses).
19. **Know where the off switch is:** `npm run poomp -- kill on` (immediate, no redeploy), `POOMP_KILL_SWITCH=true` on the Render service, or suspend the cron job.

## What was checked against primary sources (2026-11-28)

| Fact | Source |
|---|---|
| Create a post: `POST https://api.x.com/2/tweets`, JSON body `{"text": ...}`, success is HTTP 201 with `data.id`. Auth: OAuth 2.0 user token (`tweet.read`, `tweet.write`, `users.read`) or a user-context OAuth token. `made_with_ai` exists but is for AI-generated **media**, so it is not sent. | https://docs.x.com/x-api/posts/create-post |
| `POST /2/tweets` limits: 100 per 15 minutes per user, 10,000 per 24 hours per app. Over the limit is HTTP 429; headers `x-rate-limit-limit`, `-remaining`, `-reset`. | https://docs.x.com/x-api/fundamentals/rate-limits |
| X API access is pay-per-use credits, no subscription tiers on the pricing page. Listed: $0.015 per post created, $0.20 per post created **with a URL**. Rates can change; the Developer Console is authoritative. | https://docs.x.com/x-api/getting-started/pricing |
| OAuth 1.0a header has the seven `oauth_*` parameters, HMAC-SHA1. | https://docs.x.com/fundamentals/authentication/oauth-1-0a/authorizing-a-request |
| OAuth 2.0 user tokens last two hours unless `offline.access` is requested (the reason this client uses OAuth 1.0a instead: four static values, no refresh flow to store). | https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code |
| X developer policy: a bot account "must clearly indicate what the account is and who is responsible for it"; "never mislead or confuse people about whether your account is or is not a bot"; get explicit consent before automated replies or DMs; never post identical or substantially similar content across multiple accounts; no monetary or virtual compensation for X actions (posts, follows, reposts, likes...). The word rules reject human claims and engagement bait for this reason. | https://docs.x.com/developer-terms/policy |
| Automated accounts must carry the label and stay connected to a human-run account (from search-result summaries of X's help page; the page itself returned 403). | https://help.x.com/en/using-x/automated-account-labels |
| Render webhooks: headers `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,<base64>`); HMAC-SHA256 over `id.timestamp.body`; key is the secret minus `whsec_`, base64-decoded; event `deploy_ended` with `data.status`. | https://render.com/docs/webhooks |
| Render background workers receive no incoming traffic. | https://render.com/docs/background-workers |
| The action is `anthropics/claude-code-action`; the `v1` tag points at commit `4411a9e9b0283becf4b924f7bce360fd7756c78c` (also tagged `v1.0.290`). Inputs used here exist: `anthropic_api_key`, `github_token` ("GitHub token with repo and pull request permissions", optional if using a GitHub App), `prompt`, `claude_args`, `settings`. `include_comments_by_actor` defaults to empty, which includes all actors (not used here: the thread is not loaded). | https://raw.githubusercontent.com/anthropics/claude-code-action/main/action.yml and https://api.github.com/repos/anthropics/claude-code-action/git/ref/tags/v1 |
| Mode detection: on an `issues` event with a `prompt` and without `track_progress`, the action returns agent mode before any trigger check; `track_progress` forces tag mode. | https://raw.githubusercontent.com/anthropics/claude-code-action/main/src/modes/detector.ts |
| Tools are passed as `claude_args: --allowedTools ...` / `--disallowedTools ...`; `claude_args` takes precedence over `settings`; in the default permission mode "a safety review decides any Bash command that no allow rule covers" (so Bash is denied outright here); the action always sets `enableAllProjectMcpServers` to true. | https://github.com/anthropics/claude-code-action/blob/main/docs/configuration.md and https://github.com/anthropics/claude-code-action/blob/main/docs/usage.md |
| "Issues and comments from outside contributors still reach Claude" in tag mode; the Claude app requests contents, pull requests and issues read and write. | https://github.com/anthropics/claude-code-action/blob/main/docs/security.md |
| Pinned commits: `actions/checkout` v7.0.1 = `3d3c42e5aac5ba805825da76410c181273ba90b1`, `actions/setup-node` v7.1.0 = `949feb2413d6458794dcd2491c4babbbce0c15c1`, `actions/upload-artifact` v7.0.2 = `cf430e030ddbb5b0abf93d22962f4752f3646cd9`, `actions/download-artifact` v8.0.2 = `9000827ccba6bdab643e8b6fd33ac0654aef8333`. | https://api.github.com/repos/actions/checkout/commits/v7.0.1 (and the same path for the other three) |
| "Get rules for a branch" (`GET /repos/{owner}/{repo}/rules/branches/{branch}`) returns all active rules that apply to the branch; a `pull_request` rule has `parameters.required_approving_review_count`. | https://docs.github.com/en/rest/repos/rules |

## Not verified

- No request has been made to X or to Anthropic. The X client is tested against a fake `fetch`; the OAuth 1.0a signature is tested against the worked example in RFC 5849, not against X. X's docs did not say on the pages read that OAuth 1.0a works on `POST /2/tweets` or that a JSON body is left out of the signature; both are standard behaviour and need one real post to confirm.
- X's wording for a duplicate-content error is assumed (a 403 whose detail contains "duplicate").
- X's automation rules page and automated-label page (HTTP 403 to automated fetching). The automated-label settings path.
- The drafting and fact-check prompts have never been run against a real model, so the quality of the jokes, how often the fact checker rejects, and whether it really treats outsider titles as claims are unknown. The Anthropic request is type-checked against SDK 1.14.0 but has not been sent.
- **The two workflows have never run.** `test/workflows.test.ts` checks their text (permissions, pins, the single push, no thread loading), not their behaviour. Specifically unconfirmed: that the action works with a `contents: read` token and without `id-token: write` when `github_token` is passed; that agent mode attaches no GitHub tools that could read comments (they are also named in `--disallowedTools`, from memory); the exact matching of the `settings` deny rules; that the workflow token may call the collaborator-permission and branch-rules endpoints with `contents: read`; `pr-guard-apply.sh` (its `gh api` calls were written from the REST docs and only syntax-checked).
- The gate reads rulesets only. A repository that uses classic branch protection is refused. The gate cannot see ruleset bypass actors.
- The word rules were tested against every bypass string from the review (they are rows in `test/policy.test.ts`). That is evidence about those strings, not about the next one.
- Not built: a startup check that the live X profile still carries the disclosure; a ban on relative-time words ("today") in code (staleness is handled by the 24-hour expiry and by a line in the fact-check prompt); stripping coin names out of event titles before the model sees them; reading a pull request's changed paths, labels or `merged_by` for the fact checker; signing post rows and memory rows; Dependabot/Renovate, CODEOWNERS and rulesets (outside this package).
- How Render pins Node 24 (engines field vs an environment variable) was not checked.
