#!/usr/bin/env bash
# Builds the test-only PDA signer proxy and deploys it to the LOCAL validator at
# the placeholder vault program id (.keys/placeholder-vault-program.json).
# Never points at any cluster other than localhost; never uses ~/.config/solana.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
URL="http://127.0.0.1:${SPIKE_RPC_PORT:-8899}"
PAYER="$ROOT/.keys/spike-payer.json"
PROGRAM_KP="$ROOT/.keys/placeholder-vault-program.json"
[ -f "$PAYER" ] && [ -f "$PROGRAM_KP" ] || { echo "run 01-pda-creator-direct.ts first to create the keypairs" >&2; exit 1; }
# Toolchain note: with solana-cli 2.1.0 (platform-tools v1.43, cargo 1.79) the
# lockfile must avoid edition-2024 crates. Cargo.lock in signer-program pins
# blake3 1.5.5 for that reason; do not delete it.
(cd "$HERE/signer-program" && cargo build-sbf)
# The solana CLI rejects keypair paths containing spaces ("unrecognized signer
# source"), so run from .keys/ and pass bare file names.
cd "$ROOT/.keys"
solana program deploy \
  --url "$URL" \
  --keypair spike-payer.json \
  --fee-payer spike-payer.json \
  --upgrade-authority spike-payer.json \
  --program-id placeholder-vault-program.json \
  "$HERE/signer-program/target/deploy/spike_signer.so"
