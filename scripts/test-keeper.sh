#!/usr/bin/env bash
# End-to-end test of @bop/sdk and the keeper against the local test bed:
# solana-test-validator with pump.fun's programs (snapshot or live clone, see
# scripts/test-vault.sh), bop_vault deployed from target/deploy/bop_vault.test.so
# (the short-timelocks TEST build), and a throwaway PostgreSQL.
# Local only: nothing is sent to mainnet or devnet; ~/.config/solana is never read.
# Every file under apps/keeper/test/e2e/ gets its own fresh ledger (each sets the
# platform up with its own stand-in keys), one after the other:
#   keeper.e2e.ts   version 2: three coins through every keeper task
#   v3.e2e.ts       version 3: the early rule, a hold that lapses and bop-crank,
#                   with the keeper running as its real loop
#   KEEPER_E2E=<name>  run only that file, for example KEEPER_E2E=v3 (default: all)
#   SPIKE_RPC_PORT=<port>  RPC port of the validator this script starts (default 8899).
#                    When another validator is already running on this machine, also
#                    give this one its own ledger and side ports (SPIKE_LEDGER,
#                    SPIKE_VALIDATOR_EXTRA, as in scripts/test-vault.sh).
#   SPIKE_REUSE_PATCHED=1  do not rewrite the patched fixture copy (rewriting deletes
#                    the directory first, under any validator that is starting from it)
#   SKIP_PREFLIGHT_BUILD=1  check that packages/sdk/dist is built and that the keeper's
#                    installed copy of it is the same bytes, instead of rebuilding the
#                    SDK and running `npm install` in apps/keeper. For a wave gate that
#                    has just built and synced both, and for a run with no network.
#   SPIKE_VALIDATOR_LOG=<file>  validator log (default .spike-validator.log)
#   PGPORT_TEST=<port>  port of the throwaway PostgreSQL (see scripts/with-test-db.sh)
# The program is NOT rebuilt here: run scripts/test-vault.sh first if the .so is missing.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PORT="${SPIKE_RPC_PORT:-8899}"
URL="http://127.0.0.1:$PORT"

cd "$ROOT"
# the shared pieces of the test bed (also used by scripts/dev-stack.sh)
. "$HERE/lib/testbed.sh"
if [ -n "${SKIP_PREFLIGHT_BUILD:-}" ]; then
  testbed_preflight_check
else
  testbed_preflight
fi
testbed_use_snapshot
# Version 2: the run launches a USDC coin and a custom-pair coin, so it needs
# the USDC and quote-control fixtures with a local mint authority (and, like
# scripts/test-vault.sh, pump.fun's snapshot with its admin keys replaced by a
# local key). Local validator only.
if [ -n "${SPIKE_REUSE_PATCHED:-}" ] && [ -z "${SPIKE_LIVE_CLONE:-}" ] && [ -d "$HERE/spike/fixtures/patched-admin/accounts" ] && [ -d "$HERE/spike/fixtures/v2-extra" ]; then
  export SPIKE_FIXTURES="$HERE/spike/fixtures/patched-admin"
  export SPIKE_EXTRA_ACCOUNTS="$HERE/spike/fixtures/v2-extra"
else
  [ -n "${SPIKE_LIVE_CLONE:-}" ] || testbed_patched_fixtures
fi
testbed_require_free "$URL"
trap testbed_stop_validator EXIT
VALIDATOR_LOG="${SPIKE_VALIDATOR_LOG:-$ROOT/.spike-validator.log}"
TSX="$ROOT/apps/keeper/node_modules/.bin/tsx"
FILES=()
for f in "$ROOT"/apps/keeper/test/e2e/*.e2e.ts; do
  name="$(basename "$f" .e2e.ts)"
  if [ -z "${KEEPER_E2E:-}" ] || [ "$KEEPER_E2E" = "$name" ]; then FILES+=("$f"); fi
done
[ "${#FILES[@]}" -gt 0 ] || { echo "no e2e file named ${KEEPER_E2E:-}.e2e.ts under apps/keeper/test/e2e" >&2; exit 1; }

FAILED=0
FIRST=1
for f in "${FILES[@]}"; do
  if [ -z "$FIRST" ]; then
    # the next file starts from nothing: stop the validator, drop its ledger, start again
    testbed_stop_validator
    for i in $(seq 1 30); do solana cluster-version --url "$URL" >/dev/null 2>&1 || break; sleep 1; done
  fi
  FIRST=""
  echo "--- $(basename "$f")"
  testbed_start_validator "$URL" "$VALIDATOR_LOG"
  testbed_deploy_vault "$URL"
  (cd "$ROOT/apps/keeper" && SPIKE_RPC="$URL" bash "$HERE/with-test-db.sh" "$TSX" --test --test-concurrency=1 "$f") || FAILED=1
done
exit "$FAILED"
