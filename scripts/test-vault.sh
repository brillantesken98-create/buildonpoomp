#!/usr/bin/env bash
# Builds bop_vault, starts the local test bed (solana-test-validator with
# pump.fun's programs and state cloned read-only from mainnet), deploys the
# vault program to it and runs tests/vault.test.ts.
# Local validator only: nothing is ever sent to mainnet or devnet, and
# ~/.config/solana is never read (every solana command gets --url and --keypair).
#   SKIP_BUILD=1   reuse target/deploy/bop_vault.test.so and target/idl
#   KEEP_VALIDATOR=1  leave the validator running afterwards
#   SPIKE_LIVE_CLONE=1  clone pump.fun live from mainnet instead of using the snapshot
#   SPIKE_RPC_PORT=<port>  RPC port of the validator this script starts (default 8899).
#                    When another validator is already running on this machine, also
#                    give this one its own ledger and side ports, for example:
#                    SPIKE_LEDGER=/some/dir/ledger
#                    SPIKE_VALIDATOR_EXTRA="--faucet-port 18736 --gossip-port 18737 --dynamic-port-range 18740-18780"
#   SPIKE_REUSE_PATCHED=1  do not rewrite the patched fixture copy (see below)
#   SPIKE_VALIDATOR_LOG=<file>  validator log (default .spike-validator.log)
#   IDL_DEST=<dir>   where the built IDL (bop_vault.json, bop_vault.ts) is copied
#                    (default packages/sdk/idl, the copy @bop/sdk is generated from).
#                    Point it elsewhere to build and test without touching the SDK's copy.
#   BOP_IDL=<file>   the IDL the tests load (default $IDL_DEST/bop_vault.json;
#                    tests/helpers.ts falls back to packages/sdk/idl/bop_vault.json)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PORT="${SPIKE_RPC_PORT:-8899}"
URL="http://127.0.0.1:$PORT"
VALIDATOR_LOG="${SPIKE_VALIDATOR_LOG:-$ROOT/.spike-validator.log}"

cd "$ROOT"
IDL_DEST="${IDL_DEST:-$ROOT/packages/sdk/idl}"
case "$IDL_DEST" in /*) ;; *) IDL_DEST="$ROOT/$IDL_DEST" ;; esac
export BOP_IDL="${BOP_IDL:-$IDL_DEST/bop_vault.json}"
case "$BOP_IDL" in /*) ;; *) BOP_IDL="$ROOT/$BOP_IDL" ;; esac
mkdir -p .keys target/deploy "$IDL_DEST"
[ -f .keys/bop_vault-keypair.json ] || { echo "missing .keys/bop_vault-keypair.json (the program id keypair)" >&2; exit 1; }
[ -f .keys/bop-admin.json ] || (cd .keys && solana-keygen new --no-bip39-passphrase --silent -o bop-admin.json)
cp .keys/bop_vault-keypair.json target/deploy/bop_vault-keypair.json
# Two binaries are built from the same source:
#   target/deploy/bop_vault.test.so  cargo feature `short-timelocks` (rewards time
#                                    locks of seconds instead of days): the one
#                                    the tests deploy. NEVER deploy it elsewhere.
#   target/deploy/bop_vault.so       the production build (built last, so target/
#                                    and the IDL always describe production).
# The IDL is identical for both.
if [ -z "${SKIP_BUILD:-}" ]; then
  anchor build -- --features short-timelocks
  cp target/deploy/bop_vault.so target/deploy/bop_vault.test.so
  anchor build
fi
[ -f target/deploy/bop_vault.test.so ] || { echo "missing target/deploy/bop_vault.test.so: run without SKIP_BUILD" >&2; exit 1; }
cp target/idl/bop_vault.json "$IDL_DEST/bop_vault.json"
[ -f target/types/bop_vault.ts ] && cp target/types/bop_vault.ts "$IDL_DEST/bop_vault.ts"
[ -f "$BOP_IDL" ] || { echo "missing IDL $BOP_IDL" >&2; exit 1; }
[ -d tests/node_modules ] || (cd tests && npm install --no-audit --no-fund)

# pump.fun's programs and state come from the snapshot in
# scripts/spike/fixtures/mainnet when it exists (reproducible; refresh it with
# scripts/spike/snapshot-fixtures.sh). SPIKE_LIVE_CLONE=1 clones them live from
# mainnet instead (read-only), which tests against whatever is deployed today.
if [ -z "${SPIKE_LIVE_CLONE:-}" ] && [ -z "${SPIKE_FIXTURES:-}" ] && [ -d "$HERE/spike/fixtures/mainnet/accounts" ]; then
  export SPIKE_FIXTURES="$HERE/spike/fixtures/mainnet"
fi
if [ -n "${SPIKE_FIXTURES:-}" ]; then
  echo "test bed: pump.fun snapshot $SPIKE_FIXTURES (taken $(cat "$SPIKE_FIXTURES/SNAPSHOT_TAKEN_AT" 2>/dev/null || echo unknown))"
else
  echo "test bed: live clone from mainnet"
fi
# shellcheck source=lib/testbed.sh
source "$HERE/lib/testbed.sh"
# pump.fun's admin keys are replaced by a local test key and USDC / one
# quote-control mint get a local mint authority: version 2's tests run
# pump.fun's admin instructions and mint test quote tokens. Local validator only.
# SPIKE_REUSE_PATCHED=1 reuses scripts/spike/fixtures/patched-admin as it is
# instead of rewriting it (rewriting deletes the directory first, which would
# pull the fixtures from under another validator that is starting right now).
if [ -n "${SPIKE_REUSE_PATCHED:-}" ] && [ -z "${SPIKE_LIVE_CLONE:-}" ] && [ -d "$HERE/spike/fixtures/patched-admin/accounts" ] && [ -d "$HERE/spike/fixtures/v2-extra" ]; then
  export SPIKE_FIXTURES="$HERE/spike/fixtures/patched-admin"
  export SPIKE_EXTRA_ACCOUNTS="$HERE/spike/fixtures/v2-extra"
else
  [ -n "${SPIKE_LIVE_CLONE:-}" ] || testbed_patched_fixtures
fi
if solana cluster-version --url "$URL" >/dev/null 2>&1; then
  echo "something already answers on $URL: stop it first (this script resets its own ledger)" >&2
  exit 1
fi
stop() {
  if [ -z "${KEEP_VALIDATOR:-}" ]; then
    bash "$HERE/spike/stop-validator.sh" || true
    sleep 2
    rm -rf "${SPIKE_LEDGER:-$ROOT/.spike-ledger}"
  fi
}
trap stop EXIT

# One fresh validator per group: tests/vault.test.ts (version 1's suite, which
# initialises the platform itself and hands its roles away at the end) and the
# version 2 files (which share a platform set up by tests/v2-helpers.ts).
#   TEST_GROUPS="v1 v2"   which groups to run (default both)
#   V2_FILES="a.test.ts b.test.ts"   limit the version 2 group
run_group() {
  local name="$1"; shift
  echo "=== test group $name: $* ==="
  nohup bash "$HERE/spike/start-validator.sh" > "$VALIDATOR_LOG" 2>&1 &
  local i
  for i in $(seq 1 120); do
    if solana cluster-version --url "$URL" >/dev/null 2>&1; then break; fi
    sleep 1
    [ "$i" = 120 ] && { echo "validator did not start; see $VALIDATOR_LOG" >&2; exit 1; }
  done
  testbed_deploy_vault "$URL"
  local rc=0
  (cd "$ROOT/tests" && SPIKE_RPC="$URL" npx tsx --test --test-concurrency=1 "$@") || rc=$?
  bash "$HERE/spike/stop-validator.sh" || true
  sleep 3
  rm -rf "${SPIKE_LEDGER:-$ROOT/.spike-ledger}"
  return $rc
}
FAILED=0
for g in ${TEST_GROUPS:-v1 v2}; do
  case "$g" in
    v1) run_group v1 vault.test.ts || FAILED=1 ;;
    v2) # shellcheck disable=SC2086
        run_group v2 ${V2_FILES:-$(cd "$ROOT/tests" && ls *.test.ts | grep -v '^vault.test.ts$' | tr '\n' ' ')} || FAILED=1 ;;
  esac
done
exit $FAILED
