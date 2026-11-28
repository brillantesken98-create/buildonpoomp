#!/usr/bin/env bash
# Smoke test of the BUILT keeper (node apps/keeper/dist/main.js) as a real
# process: local validator + bop_vault test build + throwaway PostgreSQL,
# migrations through the CLI, /healthz over HTTP, SIGTERM shutdown.
# Local only. Run scripts/test-keeper.sh for the functional end-to-end test.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
URL="http://127.0.0.1:${SPIKE_RPC_PORT:-8899}"
HEALTH_PORT="${HEALTH_PORT:-18080}"
cd "$ROOT"
[ -f apps/keeper/dist/main.js ] || { echo "build the keeper first: (cd apps/keeper && npm run build)" >&2; exit 1; }
[ -n "${TEST_DATABASE_URL:-}" ] || { echo "run through scripts/with-test-db.sh" >&2; exit 1; }
if [ -z "${SPIKE_FIXTURES:-}" ] && [ -d "$HERE/spike/fixtures/mainnet/accounts" ]; then export SPIKE_FIXTURES="$HERE/spike/fixtures/mainnet"; fi
if solana cluster-version --url "$URL" >/dev/null 2>&1; then echo "something already answers on $URL" >&2; exit 1; fi
KEEPER_PID=""
stop() {
  [ -n "$KEEPER_PID" ] && kill "$KEEPER_PID" 2>/dev/null || true
  bash "$HERE/spike/stop-validator.sh" || true
  sleep 2
  rm -rf "${SPIKE_LEDGER:-$ROOT/.spike-ledger}"
}
trap stop EXIT
nohup bash "$HERE/spike/start-validator.sh" > "$ROOT/.spike-validator.log" 2>&1 &
for i in $(seq 1 120); do solana cluster-version --url "$URL" >/dev/null 2>&1 && break; sleep 1; done
(
  cd "$ROOT/.keys"
  solana airdrop 100 "$(solana-keygen pubkey bop-admin.json)" --url "$URL" --keypair bop-admin.json >/dev/null
  solana program deploy --url "$URL" --keypair bop-admin.json --fee-payer bop-admin.json --upgrade-authority bop-admin.json \
    --program-id bop_vault-keypair.json "$ROOT/target/deploy/bop_vault.test.so" >/dev/null
  [ -f smoke-keeper.json ] || solana-keygen new --no-bip39-passphrase --silent -o smoke-keeper.json
  solana airdrop 2 "$(solana-keygen pubkey smoke-keeper.json)" --url "$URL" --keypair bop-admin.json >/dev/null
)
PROGRAM_ID="$(cd "$ROOT/.keys" && solana-keygen pubkey bop_vault-keypair.json)"

echo "--- migrate (CLI), twice"
DATABASE_URL="$TEST_DATABASE_URL" node packages/db/migrate.ts
DATABASE_URL="$TEST_DATABASE_URL" node packages/db/migrate.ts
DATABASE_URL="$TEST_DATABASE_URL" node packages/db/migrate.ts --status

echo "--- bad configuration exits 1 without a stack trace or a secret"
set +e
RPC_URL="$URL" DATABASE_URL="$TEST_DATABASE_URL" KEEPER_KEYPAIR="not-a-key" BOP_VAULT_PROGRAM_ID="$PROGRAM_ID" node apps/keeper/dist/main.js
echo "exit code $?"
set -e

echo "--- keeper process"
RPC_URL="$URL" DATABASE_URL="$TEST_DATABASE_URL" KEEPER_KEYPAIR="$ROOT/.keys/smoke-keeper.json" BOP_VAULT_PROGRAM_ID="$PROGRAM_ID" \
  PORT="$HEALTH_PORT" DISCOVER_INTERVAL_SECS=2 node apps/keeper/dist/main.js > "$ROOT/.keeper-smoke.log" 2>&1 &
KEEPER_PID=$!
sleep 6
echo "healthz: $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$HEALTH_PORT/healthz") $(curl -s "http://127.0.0.1:$HEALTH_PORT/healthz" | head -c 300)"
echo "other path: $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$HEALTH_PORT/admin")"
kill -TERM "$KEEPER_PID"
set +e
wait "$KEEPER_PID"
echo "keeper exit code after SIGTERM: $?"
set -e
KEEPER_PID=""
echo "--- keeper log"
cat "$ROOT/.keeper-smoke.log"
