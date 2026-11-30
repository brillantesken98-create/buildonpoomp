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
# Local only: nothing is sent to mainnet or devnet, and ~/.config/solana is never read.
# Ports: DEV_RPC_PORT (8899; the validator also takes the next one for websockets),
# DEV_PG_PORT (54330), DEV_KEEPER_PORT (18081), DEV_WEB_PORT (3331, only printed).
# When another validator is already running here, give this one its own side ports too
# (SPIKE_VALIDATOR_EXTRA, as in scripts/test-vault.sh). SKIP_PREFLIGHT_BUILD=1 and
# SPIKE_REUSE_PATCHED=1 mean what they mean in scripts/test-keeper.sh: nothing is rebuilt or
# installed, and the patched fixture copy is used as it is. DEV_NEXT_DIST_DIR names the build
# folder written into the env block (default .next-agent). DEV_CRANK_ENABLED=true switches the
# site's "Poke the vault" section on in that block (off by default, like every new feature).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
STATE="$ROOT/.dev-stack"
RPC_PORT="${DEV_RPC_PORT:-8899}"
PG_PORT="${DEV_PG_PORT:-54330}"
KEEPER_PORT="${DEV_KEEPER_PORT:-18081}"
WEB_PORT="${DEV_WEB_PORT:-3331}"
URL="http://127.0.0.1:$RPC_PORT"
export SPIKE_RPC_PORT="$RPC_PORT"
export SPIKE_LEDGER="$STATE/ledger"
DB_URL="postgres://bop@127.0.0.1:$PG_PORT/bop_dev"
. "$HERE/lib/testbed.sh"

stop_all() {
  if [ -f "$STATE/keeper.pid" ]; then
    kill -TERM "$(cat "$STATE/keeper.pid")" 2>/dev/null && echo "stopped keeper pid $(cat "$STATE/keeper.pid")" || true
    rm -f "$STATE/keeper.pid"
    sleep 1
  fi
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
    # Short intervals and the TEST build's short time locks, so a launch shows up on the site in seconds.
    # The keeper does not crank holder claims here unless DEV_CRANK_CLAIMS=true, so the site's claim button has something to claim.
    RPC_URL="$URL" DATABASE_URL="$DB_URL" KEEPER_KEYPAIR="$ROOT/.keys/dev-keeper.json" BOP_VAULT_PROGRAM_ID="$PROGRAM_ID" \
      PORT="$KEEPER_PORT" DISCOVER_INTERVAL_SECS=3 INDEX_INTERVAL_SECS=4 COLLECT_INTERVAL_SECS=8 BUYBACK_INTERVAL_SECS=10 \
      PAYOUT_INTERVAL_SECS=20 REWARDS_INTERVAL_SECS=25 CLAIMS_INTERVAL_SECS=30 CRANK_CLAIMS="${DEV_CRANK_CLAIMS:-false}" \
      MIN_COLLECT_LAMPORTS=1000000 MIN_PAYOUT_LAMPORTS=1000000 MIN_REWARDS_EPOCH_LAMPORTS=5000000 \
      REWARDS_CLAIM_DELAY_SECS=6 REWARDS_CLAIM_WINDOW_SECS="${DEV_CLAIM_WINDOW_SECS:-1800}" BUYBACK_JITTER_SECS=0 \
      TRADES_INTERVAL_SECS=3 SAMPLING_INTERVAL_SECS=3 MILESTONES_INTERVAL_SECS=1 TOKEN_QUOTE_THRESHOLD_DIVISOR=300000 \
      LATCH_FALLBACK_SECS=4 REARM_COOLDOWN_SECS=2 OBSERVE_MIN_DELAY_SECS=0 OBSERVE_MAX_DELAY_SECS=0 CONFIRM_POLL_MS=100 \
      SAMPLE_PERIOD_SLOTS="${DEV_SAMPLE_PERIOD_SLOTS:-150}" MIN_WINDOW_SAMPLES=4 \
      nohup node "$ROOT/apps/keeper/dist/main.js" > "$STATE/keeper.log" 2>&1 &
    echo $! > "$STATE/keeper.pid"
    for i in $(seq 1 30); do
      curl -s -m 2 -o /dev/null "http://127.0.0.1:$KEEPER_PORT/healthz" && break
      sleep 1
      [ "$i" = 30 ] && { echo "the keeper did not answer; see $STATE/keeper.log" >&2; false; }
    done
    trap - ERR

    cat > "$STATE/web.env" <<ENV
NEXT_PUBLIC_CLUSTER=localnet
NEXT_PUBLIC_RPC_URL=http://127.0.0.1:$RPC_PORT
NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID=$PROGRAM_ID
NEXT_PUBLIC_LOOKUP_TABLE=$LOOKUP_TABLE
NEXT_PUBLIC_LAUNCH_ENABLED=true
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
    echo "usage: bash scripts/dev-stack.sh start|stop|env|status|trade <mint> [holder] [sol per buy] [buys]" >&2
    exit 2
    ;;
esac
