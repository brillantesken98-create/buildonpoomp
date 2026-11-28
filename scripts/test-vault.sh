#!/usr/bin/env bash
# Builds bop_vault, starts the local test bed (solana-test-validator with
# pump.fun's programs and state cloned read-only from mainnet), deploys the
# vault program to it and runs tests/vault.test.ts.
# Local validator only: nothing is ever sent to mainnet or devnet, and
# ~/.config/solana is never read (every solana command gets --url and --keypair).
#   SKIP_BUILD=1   reuse target/deploy/bop_vault.test.so and target/idl
#   KEEP_VALIDATOR=1  leave the validator running afterwards
#   SPIKE_LIVE_CLONE=1  clone pump.fun live from mainnet instead of using the snapshot
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PORT="${SPIKE_RPC_PORT:-8899}"
URL="http://127.0.0.1:$PORT"

cd "$ROOT"
mkdir -p .keys target/deploy packages/sdk/idl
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
cp target/idl/bop_vault.json packages/sdk/idl/bop_vault.json
[ -f target/types/bop_vault.ts ] && cp target/types/bop_vault.ts packages/sdk/idl/bop_vault.ts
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
nohup bash "$HERE/spike/start-validator.sh" > "$ROOT/.spike-validator.log" 2>&1 &
for i in $(seq 1 120); do
  if solana cluster-version --url "$URL" >/dev/null 2>&1; then break; fi
  sleep 1
  [ "$i" = 120 ] && { echo "validator did not start; see .spike-validator.log" >&2; exit 1; }
done

# The solana CLI rejects keypair paths with spaces: run from .keys/ with bare names.
cd "$ROOT/.keys"
ADMIN="$(solana-keygen pubkey bop-admin.json)"
solana airdrop 100 "$ADMIN" --url "$URL" --keypair bop-admin.json >/dev/null
solana program deploy \
  --url "$URL" \
  --keypair bop-admin.json \
  --fee-payer bop-admin.json \
  --upgrade-authority bop-admin.json \
  --program-id bop_vault-keypair.json \
  "$ROOT/target/deploy/bop_vault.test.so"

cd "$ROOT/tests"
SPIKE_RPC="$URL" npm test
