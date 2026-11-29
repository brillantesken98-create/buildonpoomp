#!/usr/bin/env bash
# Review test bed: local validator on port 9099 with pump.fun's snapshot and
# admin keys patched to the local test key (make-fixtures.py). LOCAL ONLY.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${REVIEW_SCRATCH:?set REVIEW_SCRATCH to a scratch directory}"
export SPIKE_FIXTURES="$REVIEW_SCRATCH/review-fixtures"
export SPIKE_EXTRA_ACCOUNTS="$HERE/../spike/fixtures/v2-extra"
export SPIKE_RPC_PORT=9099
export SPIKE_LEDGER="$REVIEW_SCRATCH/review-ledger"
export SPIKE_VALIDATOR_EXTRA="--faucet-port 9711 --gossip-port 9712 --dynamic-port-range 9720-9760"
exec bash "$HERE/../spike/start-validator.sh"
