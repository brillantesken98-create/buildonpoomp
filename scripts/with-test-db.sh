#!/usr/bin/env bash
# Starts a throwaway PostgreSQL (data directory in a temp folder, 127.0.0.1
# only, no unix socket), runs the given command with TEST_DATABASE_URL set, then
# stops it and deletes the data directory.
#   bash scripts/with-test-db.sh npm --prefix packages/db test
# Needs initdb / pg_ctl on PATH. PGPORT_TEST picks the port (default 54329).
set -euo pipefail
PORT="${PGPORT_TEST:-54329}"
command -v initdb >/dev/null && command -v pg_ctl >/dev/null || { echo "initdb / pg_ctl not found: install PostgreSQL or set TEST_DATABASE_URL yourself" >&2; exit 1; }
if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then echo "port $PORT is already in use" >&2; exit 1; fi
DIR="$(mktemp -d "${TMPDIR:-/tmp}/bop-pg.XXXXXX")"
stop() {
  pg_ctl -D "$DIR/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DIR"
}
trap stop EXIT
# macOS: without a valid locale the postmaster refuses to start
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
initdb -D "$DIR/data" -U bop --auth=trust -E UTF8 --locale=C >/dev/null
pg_ctl -D "$DIR/data" -l "$DIR/pg.log" -w \
  -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off" start >/dev/null
export TEST_DATABASE_URL="postgres://bop@127.0.0.1:$PORT/postgres"
"$@"
