#!/usr/bin/env bash
# End-to-end test of @bop/sdk and the keeper against the local test bed:
# solana-test-validator with pump.fun's programs (snapshot or live clone, see
# scripts/test-vault.sh), bop_vault deployed from target/deploy/bop_vault.test.so
# (the short-timelocks TEST build), and a throwaway PostgreSQL.
# Local only: nothing is sent to mainnet or devnet; ~/.config/solana is never read.
# The program is NOT rebuilt here: run scripts/test-vault.sh first if the .so is missing.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PORT="${SPIKE_RPC_PORT:-8899}"
URL="http://127.0.0.1:$PORT"

cd "$ROOT"
# the shared pieces of the test bed (also used by scripts/dev-stack.sh)
. "$HERE/lib/testbed.sh"
testbed_preflight
testbed_use_snapshot
# Version 2: the run launches a USDC coin and a custom-pair coin, so it needs
# the USDC and quote-control fixtures with a local mint authority (and, like
# scripts/test-vault.sh, pump.fun's snapshot with its admin keys replaced by a
# local key). Local validator only.
[ -n "${SPIKE_LIVE_CLONE:-}" ] || testbed_patched_fixtures
testbed_require_free "$URL"
trap testbed_stop_validator EXIT
testbed_start_validator "$URL" "$ROOT/.spike-validator.log"
testbed_deploy_vault "$URL"

SPIKE_RPC="$URL" bash "$HERE/with-test-db.sh" npm --prefix "$ROOT/apps/keeper" run test:e2e
