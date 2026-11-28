#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
LEDGER="${SPIKE_LEDGER:-$ROOT/.spike-ledger}"
if [ -f "$LEDGER.pid" ]; then
  kill "$(cat "$LEDGER.pid")" 2>/dev/null && echo "stopped validator pid $(cat "$LEDGER.pid")"
  rm -f "$LEDGER.pid"
else
  echo "no pid file at $LEDGER.pid"
fi
