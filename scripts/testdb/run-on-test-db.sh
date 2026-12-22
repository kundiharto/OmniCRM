#!/usr/bin/env bash
# The ONLY sanctioned way to run a migration, seed, reset or integration test against the test database (D27).
#   scripts/testdb/run-on-test-db.sh <command...>
#   e.g. scripts/testdb/run-on-test-db.sh npx tsx packages/db/src/migrate.ts
# It loads ~/.config/omni-crm/test-db.env, runs the identity guard (fail-closed), points DATABASE_URL at the TEST
# database explicitly, removes every PG* variable that could redirect a client, and neutralises REDIS_URL so nothing
# can fall back to the development Redis (default redis://localhost:6380). Do NOT use `--env-file=.env` here.
set -euo pipefail
cd "$(dirname "$0")/../.."
ENVF="${TEST_DB_ENV_FILE:-$HOME/.config/omni-crm/test-db.env}"

[ $# -ge 1 ] || { echo "usage: $0 <command...>" >&2; exit 2; }
[ -f "$ENVF" ] || { echo "run-on-test-db: missing $ENVF (run scripts/testdb/pg-test.sh provision)" >&2; exit 1; }
perm="$(stat -f '%Lp' "$ENVF")"
[ "$perm" = "600" ] || { echo "run-on-test-db: $ENVF must be mode 600 (is $perm)" >&2; exit 1; }

for a in "$@"; do
  case "$a" in
    *--env-file*|*localhost:5433*|*127.0.0.1:5433*|*omni_crm\ *) echo "run-on-test-db: refusing argument that could target the dev database: $a" >&2; exit 1;;
  esac
done

# Start from a clean slate so nothing inherited can point at the dev instance.
unset DATABASE_URL PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGPASSFILE PGOPTIONS PGSSLMODE TEST_DATABASE_URL
set -a
# shellcheck disable=SC1090
. "$ENVF"
set +a
[ -n "${TEST_DATABASE_URL:-}" ] || { echo "run-on-test-db: TEST_DATABASE_URL missing in $ENVF" >&2; exit 1; }
export DATABASE_URL="$TEST_DATABASE_URL"

# Redis: the apps default to the DEVELOPMENT Redis when REDIS_URL is unset. Fail closed.
if [ -n "${TEST_REDIS_URL:-}" ]; then
  case "$TEST_REDIS_URL" in *:6380*|*:6380/*) echo "run-on-test-db: TEST_REDIS_URL points at the dev Redis (6380)" >&2; exit 1;; esac
  export REDIS_URL="$TEST_REDIS_URL"
else
  export REDIS_URL="redis://127.0.0.1:1/0"   # unreachable sentinel: commands needing Redis fail instead of using dev Redis
fi

node_bin="$(command -v npx)" ; [ -n "$node_bin" ] || { echo "run-on-test-db: npx not found" >&2; exit 1; }
npx tsx scripts/testdb/guard.mts      # exits non-zero (and nothing below runs) unless identity is verified
exec "$@"
