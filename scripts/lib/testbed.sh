#!/usr/bin/env bash
# Shared pieces of the local test bed, sourced by scripts/test-keeper.sh and
# scripts/dev-stack.sh. Local only: every solana command gets --url and
# --keypair, and ~/.config/solana is never read.
# Callers set ROOT (repo root) and HERE (scripts/) first.

# testbed_preflight: the files a deployment needs, and fresh SDK / keeper builds.
testbed_preflight() {
  [ -f "$ROOT/target/deploy/bop_vault.test.so" ] || { echo "missing target/deploy/bop_vault.test.so: run scripts/test-vault.sh once to build it" >&2; return 1; }
  [ -f "$ROOT/.keys/bop_vault-keypair.json" ] && [ -f "$ROOT/.keys/bop-admin.json" ] || { echo "missing .keys/bop_vault-keypair.json or .keys/bop-admin.json" >&2; return 1; }
  cmp -s "$ROOT/target/idl/bop_vault.json" "$ROOT/packages/sdk/idl/bop_vault.json" || { echo "packages/sdk/idl/bop_vault.json differs from target/idl: run scripts/test-vault.sh" >&2; return 1; }
  (cd "$ROOT/packages/sdk" && { [ -d node_modules ] || npm install --no-audit --no-fund; } && npm run build)
  (cd "$ROOT/packages/db" && { [ -d node_modules ] || npm install --no-audit --no-fund; })
  # the keeper installs a packed copy of the SDK (install-links): refresh it
  (cd "$ROOT/apps/keeper" && npm run sync-sdk >/dev/null)
}

# testbed_preflight_check: the same files, but nothing is built or installed. It
# proves instead that packages/sdk/dist exists and that the keeper's installed
# copy of @bop/sdk is that build, file for file.
testbed_preflight_check() {
  [ -f "$ROOT/target/deploy/bop_vault.test.so" ] || { echo "missing target/deploy/bop_vault.test.so: run scripts/test-vault.sh once to build it" >&2; return 1; }
  [ -f "$ROOT/.keys/bop_vault-keypair.json" ] && [ -f "$ROOT/.keys/bop-admin.json" ] || { echo "missing .keys/bop_vault-keypair.json or .keys/bop-admin.json" >&2; return 1; }
  cmp -s "$ROOT/target/idl/bop_vault.json" "$ROOT/packages/sdk/idl/bop_vault.json" || { echo "packages/sdk/idl/bop_vault.json differs from target/idl: run scripts/test-vault.sh" >&2; return 1; }
  [ -f "$ROOT/packages/sdk/dist/index.js" ] || { echo "packages/sdk/dist is not built: run npm run build in packages/sdk" >&2; return 1; }
  diff -rq "$ROOT/packages/sdk/dist" "$ROOT/apps/keeper/node_modules/@bop/sdk/dist" >/dev/null \
    || { echo "apps/keeper's installed @bop/sdk is not packages/sdk/dist: run npm run sync-sdk in apps/keeper" >&2; return 1; }
}

# testbed_use_snapshot: point start-validator.sh at the mainnet snapshot unless told otherwise.
testbed_use_snapshot() {
  if [ -z "${SPIKE_LIVE_CLONE:-}" ] && [ -z "${SPIKE_FIXTURES:-}" ] && [ -d "$HERE/spike/fixtures/mainnet/accounts" ]; then
    export SPIKE_FIXTURES="$HERE/spike/fixtures/mainnet"
  fi
}

# testbed_require_free <rpc url>: refuse to go on if something already answers there.
# Call it BEFORE setting a trap that stops the validator, so a validator someone else started is left alone.
testbed_require_free() {
  if solana cluster-version --url "$1" >/dev/null 2>&1; then
    echo "something already answers on $1: stop it first (the test bed resets its own ledger)" >&2
    return 1
  fi
}

# testbed_start_validator <rpc url> <log file>: start it in the background and wait until it answers.
testbed_start_validator() {
  local url="$1" log="$2"
  nohup bash "$HERE/spike/start-validator.sh" > "$log" 2>&1 &
  local i
  for i in $(seq 1 120); do
    if solana cluster-version --url "$url" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "validator did not start; see $log" >&2
  return 1
}

# testbed_stop_validator: stop it and delete its ledger.
testbed_stop_validator() {
  bash "$HERE/spike/stop-validator.sh" || true
  sleep 2
  rm -rf "${SPIKE_LEDGER:-$ROOT/.spike-ledger}"
}

# testbed_deploy_vault <rpc url>: fund the admin key and deploy the TEST build of bop_vault.
# The solana CLI rejects keypair paths with spaces: run from .keys/ with bare names.
testbed_deploy_vault() {
  local url="$1"
  (
    cd "$ROOT/.keys"
    solana airdrop 100 "$(solana-keygen pubkey bop-admin.json)" --url "$url" --keypair bop-admin.json >/dev/null
    solana program deploy --url "$url" --keypair bop-admin.json --fee-payer bop-admin.json --upgrade-authority bop-admin.json \
      --program-id bop_vault-keypair.json "$ROOT/target/deploy/bop_vault.test.so"
  )
}

# testbed_pg_start <data dir> <port>: a throwaway PostgreSQL on 127.0.0.1 only, no unix socket, trust auth.
testbed_pg_start() {
  local dir="$1" port="$2"
  command -v initdb >/dev/null && command -v pg_ctl >/dev/null || { echo "initdb / pg_ctl not found: install PostgreSQL" >&2; return 1; }
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then echo "port $port is already in use" >&2; return 1; fi
  # macOS: without a valid locale the postmaster refuses to start
  export LC_ALL="${LC_ALL:-en_US.UTF-8}"
  mkdir -p "$dir"
  initdb -D "$dir/data" -U bop --auth=trust -E UTF8 --locale=C >/dev/null
  pg_ctl -D "$dir/data" -l "$dir/pg.log" -w \
    -o "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off" start >/dev/null
}

# testbed_pg_stop <data dir>
testbed_pg_stop() {
  pg_ctl -D "$1/data" -m immediate stop >/dev/null 2>&1 || true
}

# testbed_patched_fixtures: version 2 tests exercise pump.fun's ADMIN levers
# (takeover, fee gates, boost) on the local validator. This copies the snapshot
# with pump.fun's admin keys replaced by the local test key .keys/spike-payer.json
# (scripts/v2-review-pump.fun/make-fixtures.py) and points the validator at it,
# plus the extra local fixtures (USDC and one quote-control mint with a test
# mint authority, scripts/spike/patch-usdc-mint.ts). LOCAL VALIDATOR ONLY.
testbed_patched_fixtures() {
  [ -n "${SPIKE_FIXTURES:-}" ] || { echo "the version 2 tests need the snapshot (scripts/spike/snapshot-fixtures.sh)" >&2; return 1; }
  [ -f "$ROOT/.keys/spike-payer.json" ] || (cd "$ROOT/.keys" && solana-keygen new --no-bip39-passphrase --silent -o spike-payer.json)
  local hex out="$HERE/spike/fixtures/patched-admin"
  hex="$(python3 -I -c 'import json,sys; print(bytes(json.load(open(sys.argv[1]))[32:]).hex())' "$ROOT/.keys/spike-payer.json")"
  python3 -I "$HERE/v2-review-pump.fun/make-fixtures.py" "$hex" "$out" >/dev/null
  export SPIKE_FIXTURES="$out"
  [ -f "$HERE/spike/fixtures/v2-extra/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v.json" ] || { echo "missing scripts/spike/fixtures/v2-extra (run: cd scripts && npx tsx spike/patch-usdc-mint.ts, and again with the quote-control mint)" >&2; return 1; }
  export SPIKE_EXTRA_ACCOUNTS="$HERE/spike/fixtures/v2-extra"
}
