#!/usr/bin/env bash
# Snapshots pump.fun's programs and the accounts the test bed needs from mainnet
# (READ-ONLY: `solana account` and `solana program dump`, nothing is sent) into
# a fixtures directory. Start the validator from it with
#   SPIKE_FIXTURES=<dir> bash scripts/test-vault.sh
# so a test run no longer depends on what pump.fun has deployed that day or on
# the public RPC answering. Re-run this script to refresh the snapshot.
# Usage: bash scripts/spike/snapshot-fixtures.sh [out-dir]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${1:-$HERE/fixtures/mainnet}"
MAINNET_RPC="${MAINNET_RPC:-https://api.mainnet-beta.solana.com}"
LIST="$HERE/clone-accounts.txt"
PROGRAMS="6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e"
mkdir -p "$OUT/accounts" "$OUT/programs"
# The solana CLI is unreliable with paths that contain spaces: work in the
# directory and use bare file names.
cd "$OUT/accounts"
missing=0
while read -r addr _; do
  [ -n "$addr" ] || continue
  ok=""
  for attempt in 1 2 3 4; do
    if solana account "$addr" --url "$MAINNET_RPC" --output json --output-file "$addr.json" >/dev/null 2>"$addr.err"; then ok=1; break; fi
    grep -qi "AccountNotFound\|not found" "$addr.err" && break
    sleep $((attempt * 2))
  done
  if [ -z "$ok" ]; then echo "skipped $addr: $(tr '\n' ' ' < "$addr.err")"; rm -f "$addr.json"; missing=$((missing + 1)); fi
  rm -f "$addr.err"
  sleep 0.3
done < "$LIST"
cd "$OUT/programs"
for prog in $PROGRAMS; do
  for attempt in 1 2 3 4; do
    if solana program dump --url "$MAINNET_RPC" "$prog" "$prog.so" >/dev/null; then break; fi
    [ "$attempt" = 4 ] && { echo "could not dump $prog" >&2; exit 1; }
    sleep $((attempt * 3))
  done
  sleep 1
done
date -u +"%Y-%m-%dT%H:%M:%SZ" > "$OUT/SNAPSHOT_TAKEN_AT"
echo "snapshot in $OUT: $(ls "$OUT/accounts" | wc -l | tr -d ' ') accounts ($missing not on chain), $(ls "$OUT/programs" | wc -l | tr -d ' ') programs"
