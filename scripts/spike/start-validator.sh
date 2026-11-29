#!/usr/bin/env bash
# Local test bed: solana-test-validator with pump.fun's programs and the state
# they need cloned from mainnet (READ-ONLY use of mainnet; nothing is sent there).
# Usage: bash scripts/spike/start-validator.sh   (runs in the foreground)
# Regenerate the account list first with: npx tsx spike/gen-clone-list.ts
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
LEDGER="${SPIKE_LEDGER:-$ROOT/.spike-ledger}"
MAINNET_RPC="${MAINNET_RPC:-https://api.mainnet-beta.solana.com}"
RPC_PORT="${SPIKE_RPC_PORT:-8899}"
LIST="$HERE/clone-accounts.txt"
[ -f "$LIST" ] || { echo "missing $LIST: run gen-clone-list.ts first" >&2; exit 1; }

# Two sources for pump.fun's programs and state:
#   default                 cloned live from mainnet at start (--maybe-clone skips
#                           accounts that do not exist; results follow whatever
#                           pump.fun has deployed that day)
#   SPIKE_FIXTURES=<dir>    loaded from a snapshot taken by snapshot-fixtures.sh
#                           (reproducible, no network needed)
# Optional fixture: SPIKE_GLOBAL_OVERRIDE=<file> loads pump's Global from a JSON
# file instead (see patch-global-block0-tax.ts).
GLOBAL_ADDR=4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf
PROGRAMS="6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e"
ARGS=()
if [ -n "${SPIKE_FIXTURES:-}" ]; then
  [ -d "$SPIKE_FIXTURES/accounts" ] && [ -d "$SPIKE_FIXTURES/programs" ] || { echo "no snapshot in $SPIKE_FIXTURES: run snapshot-fixtures.sh" >&2; exit 1; }
  for f in "$SPIKE_FIXTURES"/accounts/*.json; do
    addr="$(basename "$f" .json)"
    if [ -n "${SPIKE_GLOBAL_OVERRIDE:-}" ] && [ "$addr" = "$GLOBAL_ADDR" ]; then
      ARGS+=(--account "$GLOBAL_ADDR" "$SPIKE_GLOBAL_OVERRIDE")
    else
      ARGS+=(--account "$addr" "$f")
    fi
  done
  for prog in $PROGRAMS; do
    ARGS+=(--upgradeable-program "$prog" "$SPIKE_FIXTURES/programs/$prog.so" none)
  done
else
  while read -r addr _; do
    [ -n "$addr" ] || continue
    if [ -n "${SPIKE_GLOBAL_OVERRIDE:-}" ] && [ "$addr" = "$GLOBAL_ADDR" ]; then
      ARGS+=(--account "$GLOBAL_ADDR" "$SPIKE_GLOBAL_OVERRIDE")
    else
      ARGS+=(--maybe-clone "$addr")
    fi
  done < "$LIST"
  # pump, PumpSwap, pump-fees, mayhem
  for prog in $PROGRAMS ${SPIKE_EXTRA_PROGRAMS:-}; do
    ARGS+=(--clone-upgradeable-program "$prog")
  done
  ARGS+=(--url "$MAINNET_RPC")
fi

# Optional: SPIKE_EXTRA_ACCOUNTS=<dir> loads every <address>.json in the
# directory as an extra account (local fixtures such as the USDC mint with a
# test mint authority, see patch-usdc-mint.ts). An address listed here must not
# also be in the clone list / snapshot.
if [ -n "${SPIKE_EXTRA_ACCOUNTS:-}" ]; then
  for f in "$SPIKE_EXTRA_ACCOUNTS"/*.json; do
    [ -f "$f" ] || continue
    ARGS+=(--account "$(basename "$f" .json)" "$f")
  done
fi

mkdir -p "$LEDGER"
# pid file lives NEXT TO the ledger: --reset wipes the ledger directory
echo $$ > "$LEDGER.pid"
exec solana-test-validator \
  --reset \
  --quiet \
  --ledger "$LEDGER" \
  --rpc-port "$RPC_PORT" \
  --bind-address 127.0.0.1 \
  "${ARGS[@]}" \
  ${SPIKE_VALIDATOR_EXTRA:-}
