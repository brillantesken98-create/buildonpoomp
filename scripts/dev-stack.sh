#!/usr/bin/env bash
# The whole platform on this machine, for working on apps/web:
#   bash scripts/dev-stack.sh start    validator (pump.fun snapshot) + bop_vault TEST build + platform
#                                      initialised + launch lookup table + throwaway PostgreSQL with
#                                      migrations + the keeper; prints the env block for apps/web
#   bash scripts/dev-stack.sh stop     stops all of it and deletes its ledger and database
#   bash scripts/dev-stack.sh env      prints the env block again
#   bash scripts/dev-stack.sh status   what is running
#   bash scripts/dev-stack.sh trade <mint> [holder] [sol per buy] [buys]
#                                      a throwaway trader buys the coin (and sends a holder some), so the
#                                      vault has creator fees to collect
#   bash scripts/dev-stack.sh keeper stop|start
#                                      stops or restarts only the keeper, leaving the validator and the
#                                      database up: what a coin looks like when the operator is away
#   bash scripts/dev-stack.sh crank [bop-crank options]
#                                      one round of the public crank (bop-crank --once) against this stack,
#                                      signed by a throwaway wallet with no role (.keys/dev-cranker.json,
#                                      made and funded on first use). With the keeper stopped this is what
#                                      keeps a coin collecting, burning and paying. Add --mint <mint> to
#                                      crank one coin, --dry-run to send nothing.
# Local only: nothing is sent to mainnet or devnet, and ~/.config/solana is never read.
# Ports: DEV_RPC_PORT (8899; the validator also takes the next one for websockets),
# DEV_PG_PORT (54330), DEV_KEEPER_PORT (18081), DEV_WEB_PORT (3331, only printed).
# DEV_STATE_DIR is where the ledger, the database, the logs and web.env live (default .dev-stack
# in the repo); a second stack on other ports needs its own, and every later command (stop, env,
# status, trade, keeper, crank) must be given the same ports and the same folder.
# When DEV_RPC_PORT is not 8899 the validator's side ports (faucet, gossip, the dynamic range)
# move with it, so a second validator can run beside one on the default ports; set
# SPIKE_VALIDATOR_EXTRA yourself to choose them (as in scripts/test-vault.sh). SKIP_PREFLIGHT_BUILD=1 and
# SPIKE_REUSE_PATCHED=1 mean what they mean in scripts/test-keeper.sh: nothing is rebuilt or
# installed, and the patched fixture copy is used as it is. DEV_NEXT_DIST_DIR names the build
# folder written into the env block (default .next-agent). DEV_CRANK_ENABLED=true switches the
# site's "Poke the vault" section on in that block (off by default, like every new feature).
# DEV_TRADE_ENABLED=false takes the trade tab's fields and buttons out of that block's build (on by
# default here, on a local validator, so the tab and its e2e can be worked on).
# Version 3: the keeper runs its new tasks on short intervals too (the early window is read a
# few seconds after it settles, the holders figures every 10 s, the stall check every 15 s), and
# the program under it is the TEST build: holds of seconds instead of days. Nothing here says
# anything about timing under the production constants.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
STATE="${DEV_STATE_DIR:-$ROOT/.dev-stack}"
RPC_PORT="${DEV_RPC_PORT:-8899}"
PG_PORT="${DEV_PG_PORT:-54330}"
KEEPER_PORT="${DEV_KEEPER_PORT:-18081}"
WEB_PORT="${DEV_WEB_PORT:-3331}"
URL="http://127.0.0.1:$RPC_PORT"
export SPIKE_RPC_PORT="$RPC_PORT"
# beside another validator: side ports that follow the RPC port (the defaults would collide)
if [ "$RPC_PORT" != "8899" ] && [ -z "${SPIKE_VALIDATOR_EXTRA:-}" ]; then
  export SPIKE_VALIDATOR_EXTRA="--faucet-port $((RPC_PORT + 37)) --gossip-port $((RPC_PORT + 38)) --dynamic-port-range $((RPC_PORT + 41))-$((RPC_PORT + 81))"
fi
export SPIKE_LEDGER="$STATE/ledger"
DB_URL="postgres://bop@127.0.0.1:$PG_PORT/bop_dev"
. "$HERE/lib/testbed.sh"

# start_keeper <program id>: the built keeper against this stack, in the background.
# Short intervals and the TEST build's short time locks, so a launch shows up on the site in seconds.
# The keeper does not crank holder claims here unless DEV_CRANK_CLAIMS=true, so the site's claim button
# (and `dev-stack.sh crank`) has something to claim.
start_keeper() {
  RPC_URL="$URL" DATABASE_URL="$DB_URL" KEEPER_KEYPAIR="$ROOT/.keys/dev-keeper.json" BOP_VAULT_PROGRAM_ID="$1" \
    PORT="$KEEPER_PORT" DISCOVER_INTERVAL_SECS=3 INDEX_INTERVAL_SECS=4 COLLECT_INTERVAL_SECS=8 BUYBACK_INTERVAL_SECS=10 \
    PAYOUT_INTERVAL_SECS=20 REWARDS_INTERVAL_SECS=25 CLAIMS_INTERVAL_SECS=30 CRANK_CLAIMS="${DEV_CRANK_CLAIMS:-false}" \
    MIN_COLLECT_LAMPORTS=1000000 MIN_PAYOUT_LAMPORTS=1000000 MIN_REWARDS_EPOCH_LAMPORTS=5000000 \
    REWARDS_CLAIM_DELAY_SECS=6 REWARDS_CLAIM_WINDOW_SECS="${DEV_CLAIM_WINDOW_SECS:-1800}" BUYBACK_JITTER_SECS=0 \
    TRADES_INTERVAL_SECS=3 SAMPLING_INTERVAL_SECS=3 MILESTONES_INTERVAL_SECS=1 TOKEN_QUOTE_THRESHOLD_DIVISOR=300000 \
    LATCH_FALLBACK_SECS=4 REARM_COOLDOWN_SECS=2 TRIAL_COMMIT_WINDOW_SECS=8 OBSERVE_MIN_DELAY_SECS=0 OBSERVE_MAX_DELAY_SECS=0 CONFIRM_POLL_MS=100 \
    SAMPLE_PERIOD_SLOTS="${DEV_SAMPLE_PERIOD_SLOTS:-150}" MIN_WINDOW_SAMPLES=4 \
    EARLY_INTERVAL_SECS=3 HOLDERS_INTERVAL_SECS=10 STALL_INTERVAL_SECS=15 \
    nohup node "$ROOT/apps/keeper/dist/main.js" >> "$STATE/keeper.log" 2>&1 &
  echo $! > "$STATE/keeper.pid"
  local i
  for i in $(seq 1 30); do
    curl -s -m 2 -o /dev/null "http://127.0.0.1:$KEEPER_PORT/healthz" && return 0
    sleep 1
  done
  echo "the keeper did not answer; see $STATE/keeper.log" >&2
  return 1
}

stop_keeper() {
  [ -f "$STATE/keeper.pid" ] || { echo "the keeper is not running"; return 0; }
  local pid i
  pid="$(cat "$STATE/keeper.pid")"
  kill -TERM "$pid" 2>/dev/null && echo "stopped keeper pid $pid" || true
  rm -f "$STATE/keeper.pid"
  # it finishes the task in flight first
  for i in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
}

env_value() { sed -n "s/^$1=//p" "$STATE/web.env" | head -1; }

stop_all() {
  [ -f "$STATE/keeper.pid" ] && stop_keeper
  if [ -d "$STATE/pg/data" ]; then testbed_pg_stop "$STATE/pg" && echo "stopped postgres"; fi
  if [ -f "$SPIKE_LEDGER.pid" ]; then testbed_stop_validator; fi
  rm -rf "$STATE"
}

print_env() {
  [ -f "$STATE/web.env" ] || { echo "the dev stack is not running: bash scripts/dev-stack.sh start" >&2; exit 1; }
  cat "$STATE/web.env"
}

case "${1:-start}" in
  stop)
    stop_all
    ;;
  env)
    print_env
    ;;
  status)
    solana cluster-version --url "$URL" >/dev/null 2>&1 && echo "validator: up on $URL" || echo "validator: down"
    (exec 3<>"/dev/tcp/127.0.0.1/$PG_PORT") 2>/dev/null && echo "postgres: up on $PG_PORT" || echo "postgres: down"
    echo "keeper: $(curl -s -m 2 "http://127.0.0.1:$KEEPER_PORT/healthz" || echo down)"
    ;;
  trade)
    shift
    RPC_URL="$URL" "$ROOT/apps/keeper/node_modules/.bin/tsx" "$ROOT/apps/keeper/scripts/dev-stack-trade.ts" "$@"
    ;;
  keeper)
    [ -f "$STATE/web.env" ] || { echo "the dev stack is not running: bash scripts/dev-stack.sh start" >&2; exit 1; }
    case "${2:-}" in
      stop) stop_keeper ;;
      start)
        [ -f "$STATE/keeper.pid" ] && kill -0 "$(cat "$STATE/keeper.pid")" 2>/dev/null && { echo "the keeper is already running" >&2; exit 1; }
        start_keeper "$(env_value NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID)"
        echo "keeper started: http://127.0.0.1:$KEEPER_PORT/healthz"
        ;;
      *) echo "usage: bash scripts/dev-stack.sh keeper stop|start" >&2; exit 2 ;;
    esac
    ;;
  crank)
    shift
    [ -f "$STATE/web.env" ] || { echo "the dev stack is not running: bash scripts/dev-stack.sh start" >&2; exit 1; }
    # a wallet with no role anywhere: not the keeper, not a platform key. Local validator only.
    if [ ! -f "$ROOT/.keys/dev-cranker.json" ]; then (cd "$ROOT/.keys" && solana-keygen new --no-bip39-passphrase --silent -o dev-cranker.json); fi
    CRANKER="$(cd "$ROOT/.keys" && solana-keygen pubkey dev-cranker.json)"
    if [ "$(cd "$ROOT/.keys" && solana balance "$CRANKER" --url "$URL" --keypair dev-cranker.json --lamports | cut -d' ' -f1)" -lt 100000000 ]; then
      (cd "$ROOT/.keys" && solana airdrop 2 "$CRANKER" --url "$URL" --keypair dev-cranker.json >/dev/null)
    fi
    # the TEST build's waiting periods; the round files come from the keeper's public file server when it is up
    cd "$ROOT/apps/keeper"
    exec "$ROOT/apps/keeper/node_modules/.bin/tsx" src/crank-main.ts --rpc "$URL" --program "$(env_value NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID)" \
      --keypair "$ROOT/.keys/dev-cranker.json" --once --min-collect 1000000 --min-payout 1000000 \
      --latch-fallback-secs 4 --rearm-cooldown-secs 2 --trial-commit-window-secs 8 \
      --epoch-files "http://127.0.0.1:$KEEPER_PORT" "$@"
    ;;
  start)
    [ -e "$STATE" ] && { echo "$STATE exists: run 'bash scripts/dev-stack.sh stop' first" >&2; exit 1; }
    cd "$ROOT"
    if [ -n "${SKIP_PREFLIGHT_BUILD:-}" ]; then testbed_preflight_check; else testbed_preflight; fi
    testbed_use_snapshot
    # version 2: USDC and one quote-control mint with a local mint authority, so USDC and custom-pair
    # launches can be tried (mint test tokens with the key .keys/spike-payer.json). Local validator only.
    if [ -n "${SPIKE_REUSE_PATCHED:-}" ] && [ -z "${SPIKE_LIVE_CLONE:-}" ] && [ -d "$HERE/spike/fixtures/patched-admin/accounts" ] && [ -d "$HERE/spike/fixtures/v2-extra" ]; then
      export SPIKE_FIXTURES="$HERE/spike/fixtures/patched-admin"
      export SPIKE_EXTRA_ACCOUNTS="$HERE/spike/fixtures/v2-extra"
    else
      [ -n "${SPIKE_LIVE_CLONE:-}" ] || testbed_patched_fixtures
    fi
    testbed_require_free "$URL"
    mkdir -p "$STATE"
    trap 'echo "start failed: stopping what was started" >&2; stop_all' ERR
    testbed_start_validator "$URL" "$STATE/validator.log"
    testbed_deploy_vault "$URL" >/dev/null
    INIT="$(RPC_URL="$URL" "$ROOT/apps/keeper/node_modules/.bin/tsx" "$ROOT/apps/keeper/scripts/dev-stack-init.ts")"
    field() { node -e 'process.stdout.write(String(JSON.parse(process.argv[1])[process.argv[2]]))' "$INIT" "$1"; }
    PROGRAM_ID="$(field programId)"
    LOOKUP_TABLE="$(field lookupTable)"

    testbed_pg_start "$STATE/pg" "$PG_PORT"
    psql -q "postgres://bop@127.0.0.1:$PG_PORT/postgres" -c "CREATE DATABASE bop_dev" >/dev/null
    DATABASE_URL="$DB_URL" node "$ROOT/packages/db/migrate.ts" >/dev/null

    (cd "$ROOT/apps/keeper" && npm run build >/dev/null)
    start_keeper "$PROGRAM_ID"
    trap - ERR

    cat > "$STATE/web.env" <<ENV
NEXT_PUBLIC_CLUSTER=localnet
NEXT_PUBLIC_RPC_URL=http://127.0.0.1:$RPC_PORT
NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID=$PROGRAM_ID
NEXT_PUBLIC_LOOKUP_TABLE=$LOOKUP_TABLE
NEXT_PUBLIC_LAUNCH_ENABLED=true
NEXT_PUBLIC_TRADE_ENABLED=${DEV_TRADE_ENABLED:-true}
NEXT_PUBLIC_CRANK_ENABLED=${DEV_CRANK_ENABLED:-false}
NEXT_PUBLIC_SITE_URL=http://localhost:$WEB_PORT
DATABASE_URL=$DB_URL
NEXT_DIST_DIR=${DEV_NEXT_DIST_DIR:-.next-agent}
# localnet only: METADATA_TRUSTED_PROXY_HOPS and METADATA_IP_SALT may stay unset here. No proxy is trusted, so a
# caller's address is not known and the per-address upload limits are off; the per-wallet and site-wide ones hold.
# Any other cluster refuses uploads until both are set (apps/web/README.md).
ENV
    echo "dev stack is up: validator $URL, postgres 127.0.0.1:$PG_PORT, keeper http://127.0.0.1:$KEEPER_PORT/healthz"
    echo "logs: $STATE/validator.log, $STATE/pg/pg.log, $STATE/keeper.log"
    echo
    echo "# env for apps/web (NEXT_PUBLIC_* are read at build time, so build and start with the same block):"
    echo "#   cd apps/web && set -a && . \"$STATE/web.env\" && set +a && npx next build && npx next start -p $WEB_PORT"
    cat "$STATE/web.env"
    ;;
  *)
    echo "usage: bash scripts/dev-stack.sh start|stop|env|status|trade <mint> [holder] [sol per buy] [buys]|keeper stop|start|crank [options]" >&2
    exit 2
    ;;
esac
