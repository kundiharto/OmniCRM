#!/usr/bin/env bash
# Isolated PostgreSQL TEST instance for Omni CRM / Marketing OS (decision D27, ADR n/a).
#
#   pg-test.sh init        create the data directory with scram-sha-256 auth (never trust)
#   pg-test.sh start|stop|status
#   pg-test.sh provision   create roles + database omni_crm_test, write ~/.config/omni-crm/test-db.env
#   pg-test.sh verify      read-only: verify instance, roles, memberships, database identity, migrations, guard
#   pg-test.sh reset --confirm omni_crm_test
#                          fail-closed: recreate ONLY omni_crm_test on 5434 and migrate it, using a TEMPORARY
#                          ADMIN OPTION on omni_app that is revoked afterwards (migration 0009 needs it).
#                          Never uses CASCADE or FORCE; on any failure it stops and prints the state.
#
# HARD RULES (enforced below):
#   * Port is fixed to 5434. The development instance (port 5433, ./.data/pg) is never touched.
#   * Data directory lives OUTSIDE the repository. It must not be ./.data/pg.
#   * Authentication is scram-sha-256 on a loopback listener; no `trust`, no replication entries.
#   * The bootstrap superuser (omni_pg_admin) is for provisioning only; tests run as omni_test.
set -euo pipefail
umask 077
# macOS: the postmaster aborts with "became multithreaded during startup" without a valid locale (the dev script sets the same).
export LC_ALL="${LC_ALL:-en_US.UTF-8}" LANG="${LANG:-en_US.UTF-8}"

PORT=5434
PG_BIN="${PG_BIN:-/opt/homebrew/opt/postgresql@16/bin}"
ROOT="$HOME/.local/share/omni-crm/pg-test"
DATA="$ROOT/data"
RUN="$ROOT/run"
LOG="$ROOT/pg.log"
CFG="$HOME/.config/omni-crm"
ADMIN_ENV="$CFG/test-pg-admin.env"
TEST_ENV="$CFG/test-db.env"
ADMIN_ROLE="omni_pg_admin"
TEST_ROLE="omni_test"
TEST_DB="omni_crm_test"
MARKER="omni-crm-test-5434"

die() { echo "pg-test: $*" >&2; exit 1; }

# --- safety: this script can only ever address the test instance --------------------------------
[ "$PORT" = "5434" ] || die "port must be 5434"
case "$ROOT" in */.data/*|*/.data) die "refusing: data root must not be inside a .data directory (dev instance)";; esac
[ -x "$PG_BIN/initdb" ] || die "PostgreSQL binaries not found at $PG_BIN (set PG_BIN)"

psql_admin() { # run psql as the bootstrap admin against the TEST instance only
  [ -f "$ADMIN_ENV" ] || die "missing $ADMIN_ENV (run init first)"
  # shellcheck disable=SC1090
  . "$ADMIN_ENV"
  PGPASSWORD="$TEST_PG_ADMIN_PASSWORD" "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U "$ADMIN_ROLE" -At "$@"
}

cmd_init() {
  [ ! -e "$DATA" ] || die "$DATA already exists; not overwriting"
  [ ! -e "$ADMIN_ENV" ] || die "$ADMIN_ENV already exists; not overwriting"
  mkdir -p "$ROOT" "$RUN" "$CFG"; chmod 700 "$ROOT" "$RUN" "$CFG"
  local pwfile pw
  pw="$(openssl rand -hex 24)"
  pwfile="$ROOT/.initpw"; printf '%s' "$pw" > "$pwfile"; chmod 600 "$pwfile"
  "$PG_BIN/initdb" -D "$DATA" -U "$ADMIN_ROLE" --pwfile="$pwfile" \
    --auth-local=scram-sha-256 --auth-host=scram-sha-256 -E UTF8 --locale=C --no-instructions >/dev/null
  rm -f "$pwfile"
  # Replace pg_hba.conf entirely: scram only, loopback only, no replication rules.
  cat > "$DATA/pg_hba.conf" <<EOF
# Omni CRM TEST instance (port $PORT). Managed by scripts/testdb/pg-test.sh. No 'trust' anywhere.
# TYPE  DATABASE  USER  ADDRESS        METHOD
local   all       all                  scram-sha-256
host    all       all   127.0.0.1/32   scram-sha-256
host    all       all   ::1/128        scram-sha-256
EOF
  cat >> "$DATA/postgresql.conf" <<EOF

# --- Omni CRM TEST instance overrides (scripts/testdb/pg-test.sh) ---
port = $PORT
listen_addresses = '127.0.0.1'
unix_socket_directories = '$RUN'
unix_socket_permissions = 0700
password_encryption = scram-sha-256
ssl = off
max_connections = 50
shared_buffers = 128MB
fsync = on
log_connections = on
log_disconnections = on
log_line_prefix = '%m [%p] %u@%d '
EOF
  printf 'TEST_PG_ADMIN_PASSWORD=%s\n' "$pw" > "$ADMIN_ENV"; chmod 600 "$ADMIN_ENV"
  echo "initialised $DATA (scram-sha-256, 127.0.0.1:$PORT)"
}

cmd_start() {
  [ -d "$DATA" ] || die "not initialised"
  "$PG_BIN/pg_ctl" -D "$DATA" -l "$LOG" -w start >/dev/null
  echo "started on 127.0.0.1:$PORT"
}
cmd_stop()   { "$PG_BIN/pg_ctl" -D "$DATA" -m fast -w stop >/dev/null; echo "stopped"; }
cmd_status() { "$PG_BIN/pg_ctl" -D "$DATA" status || true; "$PG_BIN/pg_isready" -h 127.0.0.1 -p "$PORT" || true; }

cmd_provision() {
  [ ! -e "$TEST_ENV" ] || die "$TEST_ENV already exists; move it away first (not overwriting)"
  local exists
  exists="$(psql_admin -d postgres -c "select (select count(*) from pg_roles where rolname in ('$TEST_ROLE','omni_app')) + (select count(*) from pg_database where datname='$TEST_DB')")"
  [ "$exists" = "0" ] || die "roles/database already exist (count=$exists); not provisioning twice"
  local pw; pw="$(openssl rand -hex 24)"
  # 1) roles. omni_app is the RLS role that migration 0009 expects; it is created here (NOLOGIN) so the
  #    migrating role needs no CREATEROLE. It exists ONLY in this cluster and holds no development privileges.
  psql_admin -d postgres -v pw="$pw" <<SQL
CREATE ROLE omni_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE $TEST_ROLE LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 20 PASSWORD :'pw';
-- Migration 0009 executes "GRANT omni_app TO current_user"; ADMIN OPTION lets that statement succeed for a non-superuser.
GRANT omni_app TO $TEST_ROLE WITH ADMIN OPTION;
CREATE DATABASE $TEST_DB OWNER $TEST_ROLE TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C';
REVOKE ALL ON DATABASE $TEST_DB FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE $TEST_DB TO $TEST_ROLE;
-- Identity marker read by the guard (scripts/testdb/guard.mts)
ALTER DATABASE $TEST_DB SET omni.test_instance = '$MARKER';
COMMENT ON DATABASE $TEST_DB IS 'Isolated TEST database (instance :$PORT). Never use for development data.';
-- Reduce the surface of the maintenance databases
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
SQL
  printf 'TEST_DATABASE_URL=postgres://%s:%s@127.0.0.1:%s/%s\nTEST_DB_EXPECTED_HOST=127.0.0.1\nTEST_DB_EXPECTED_PORT=%s\nTEST_DB_EXPECTED_NAME=%s\nTEST_DB_EXPECTED_ROLE=%s\nTEST_DB_INSTANCE_MARKER=%s\n' \
    "$TEST_ROLE" "$pw" "$PORT" "$TEST_DB" "$PORT" "$TEST_DB" "$TEST_ROLE" "$MARKER" > "$TEST_ENV"
  chmod 600 "$TEST_ENV"
  echo "provisioned role $TEST_ROLE + database $TEST_DB; wrote $TEST_ENV"
}


# ======================================================================================================
# verify / reset (D29). All checks are server-side and fail closed.
# ======================================================================================================
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MIG_DIR="$REPO_ROOT/packages/db/migrations"
DB_COMMENT="Isolated TEST database (instance :$PORT). Never use for development data."
STEP="(not started)"
IN_RESET=0

q()  { psql_admin -d postgres -c "$1"; }                 # admin query on the TEST instance, DB postgres
qd() { local d="$1"; shift; psql_admin -d "$d" -c "$1"; }  # admin query on a given database

mode_of() { stat -f '%Lp' "$1"; }

# Target identity: the server itself must confirm it is the isolated test instance. Dies otherwise.
verify_target() {
  [ -f "$ADMIN_ENV" ] && [ -f "$TEST_ENV" ] || die "credential files missing ($ADMIN_ENV / $TEST_ENV)"
  [ "$(mode_of "$ADMIN_ENV")" = "600" ] && [ "$(mode_of "$TEST_ENV")" = "600" ] || die "credential files must be mode 600"
  # shellcheck disable=SC1090
  ( . "$TEST_ENV"
    [ "${TEST_DB_EXPECTED_HOST:-}" = "127.0.0.1" ] && [ "${TEST_DB_EXPECTED_PORT:-}" = "$PORT" ] \
      && [ "${TEST_DB_EXPECTED_NAME:-}" = "$TEST_DB" ] && [ "${TEST_DB_EXPECTED_ROLE:-}" = "$TEST_ROLE" ] \
      && [ "${TEST_DB_INSTANCE_MARKER:-}" = "$MARKER" ] || exit 1
    case "$TEST_DATABASE_URL" in "postgres://$TEST_ROLE:"*"@127.0.0.1:$PORT/$TEST_DB") exit 0;; *) exit 1;; esac ) \
    || die "$TEST_ENV does not describe exactly 127.0.0.1:$PORT/$TEST_DB as $TEST_ROLE"
  local ident
  ident="$(q "select inet_server_port()||'|'||current_setting('port')||'|'||current_setting('data_directory')||'|'||current_user||'|'||(select rolsuper::text from pg_roles where rolname=current_user)")" \
    || die "cannot reach the test instance on 127.0.0.1:$PORT"
  [ "$ident" = "$PORT|$PORT|$DATA|$ADMIN_ROLE|true" ] || die "server identity mismatch: '$ident'"
  [ "$(q "select count(*) from pg_database where datname='omni_crm'")" = "0" ] || die "a database named like the dev DB exists on this instance"
  [ "$(q "select rolsuper::text||rolcreatedb::text||rolcreaterole::text||rolreplication::text||rolbypassrls::text||rolcanlogin::text||rolconnlimit from pg_roles where rolname='$TEST_ROLE'")" = "falsefalsefalsefalsefalsetrue20" ] \
    || die "role $TEST_ROLE attributes differ from the expected least-privilege profile"
  [ "$(q "select count(*) from pg_hba_file_rules where auth_method='trust'")" = "0" ] || die "a trust rule exists in pg_hba"
}

# Memberships in the cluster that are not predefined pg_* roles, in creation order, one line each.
membership_rows() {
  q "select r.rolname||' in '||g.rolname||' grantor='||gr.rolname||' admin='||m.admin_option::text||' inherit='||m.inherit_option::text||' set='||m.set_option::text from pg_auth_members m join pg_roles g on g.oid=m.roleid join pg_roles r on r.oid=m.member join pg_roles gr on gr.oid=m.grantor where g.rolname !~ '^pg_' or r.rolname !~ '^pg_' order by m.oid"
}
CLEAN_MEMBERSHIP="omni_test in omni_app grantor=omni_pg_admin admin=false inherit=true set=true"

verify_database_identity() {
  [ "$(q "select count(*) from pg_database where datname='$TEST_DB'")" = "1" ] || die "database $TEST_DB does not exist"
  [ "$(q "select pg_get_userbyid(datdba)||'|'||coalesce(datacl::text,'')||'|'||coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname='$TEST_DB'")" \
      = "$TEST_ROLE|{$TEST_ROLE=CTc/$TEST_ROLE}|$DB_COMMENT" ] || die "database owner/ACL/comment differ from expected"
  [ "$(q "select coalesce(s.setconfig::text,'') from pg_db_role_setting s join pg_database d on d.oid=s.setdatabase where d.datname='$TEST_DB' and s.setrole=0")" = "{omni.test_instance=$MARKER}" ] \
    || die "instance marker missing on $TEST_DB"
}

cmd_verify() {
  verify_target
  verify_database_identity
  local m; m="$(membership_rows)"
  [ "$m" = "$CLEAN_MEMBERSHIP" ] || die "membership state is not the expected single plain membership. Found:
$m"
  local files applied
  files="$(ls "$MIG_DIR"/*.sql | wc -l | tr -d ' ')"
  applied="$(qd "$TEST_DB" "select count(*) from drizzle.__drizzle_migrations")" || die "cannot read migration table"
  [ "$files" = "$applied" ] || die "migrations applied ($applied) != migration files ($files)"
  [ "$(qd "$TEST_DB" "select count(*) from pg_class where relname in ('agent_style_profiles','agent_style_examples','ai_feedback_events') and relrowsecurity and relforcerowsecurity")" = "3" ] \
    || die "RLS from migration 0009 not in place"
  [ "$(q "select (pg_has_role('$TEST_ROLE','omni_app','MEMBER') and pg_has_role('$TEST_ROLE','omni_app','USAGE') and pg_has_role('$TEST_ROLE','omni_app','SET'))::text")" = "true" ] \
    || die "$TEST_ROLE lacks effective membership in omni_app"
  bash "$REPO_ROOT/scripts/testdb/run-on-test-db.sh" true >/dev/null || die "identity guard failed"
  echo "VERIFIED: 127.0.0.1:$PORT $TEST_DB as $TEST_ROLE; $applied/$files migrations; single plain omni_app membership (no ADMIN OPTION); RLS in place; guard passes"
}

reset_failure_report() {
  trap - EXIT
  {
    echo ""
    echo "================ RESET FAILED at step: $STEP ================"
    echo "No cleanup was attempted. Current state of the TEST instance (127.0.0.1:$PORT):"
    echo "- database $TEST_DB exists: $(q "select count(*) from pg_database where datname='$TEST_DB'" 2>/dev/null || echo '?')"
    echo "- omni_app memberships:"; membership_rows 2>/dev/null | sed 's/^/    /' || true
    echo "If a TEMPORARY ADMIN OPTION is still present (admin=true above), after fixing the cause re-run (it resumes safely)"
    echo "  pg-test.sh reset --confirm omni_crm_test"
    echo "or remove it manually (no CASCADE needed; use the first line only if a row with grantor=omni_test exists):"
    echo "  REVOKE omni_app FROM omni_test GRANTED BY omni_test;   -- only if a row with grantor=omni_test exists"
    echo "  REVOKE ADMIN OPTION FOR omni_app FROM omni_test GRANTED BY omni_pg_admin;"
    echo "The development instance (5433) was never contacted."
  } >&2
}

cmd_reset() {
  [ "${1:-}" = "--confirm" ] && [ "${2:-}" = "$TEST_DB" ] || die "usage: $0 reset --confirm $TEST_DB"
  STEP="verify target"; verify_target
  STEP="verify starting state"
  verify_database_identity
  local m; m="$(membership_rows)"
  case "$m" in
    "$CLEAN_MEMBERSHIP") ;;
    "omni_test in omni_app grantor=omni_pg_admin admin=true inherit=true set=true")
      echo "note: resuming after an earlier failed reset (the temporary ADMIN OPTION is still present, no self-grant exists)";;
    *) die "starting membership state unexpected (refusing to proceed). Found:
$m";;
  esac
  [ "$(q "select count(*) from pg_stat_activity where datname='$TEST_DB'")" = "0" ] || die "sessions are connected to $TEST_DB (no FORCE is used); close them first"
  trap 'rc=$?; if [ "$IN_RESET" = 1 ] && [ $rc -ne 0 ]; then reset_failure_report; fi' EXIT
  IN_RESET=1

  STEP="temporary ADMIN OPTION grant"
  q "GRANT omni_app TO $TEST_ROLE WITH ADMIN OPTION" >/dev/null
  [ "$(membership_rows)" = "omni_test in omni_app grantor=omni_pg_admin admin=true inherit=true set=true" ] || die "unexpected state after temporary grant"
  echo "[1/5] temporary ADMIN OPTION granted by $ADMIN_ROLE"

  STEP="drop $TEST_DB (no FORCE)"
  q "DROP DATABASE $TEST_DB" >/dev/null
  STEP="create $TEST_DB"
  psql_admin -d postgres <<SQL >/dev/null
CREATE DATABASE $TEST_DB OWNER $TEST_ROLE TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C';
REVOKE ALL ON DATABASE $TEST_DB FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE $TEST_DB TO $TEST_ROLE;
ALTER DATABASE $TEST_DB SET omni.test_instance = '$MARKER';
COMMENT ON DATABASE $TEST_DB IS '$DB_COMMENT';
SQL
  echo "[2/5] $TEST_DB dropped and recreated (only this database)"

  STEP="guarded migration"
  local mig_out
  mig_out="$( cd "$REPO_ROOT" && bash scripts/testdb/run-on-test-db.sh npx tsx packages/db/src/migrate.ts 2>&1 )" \
    || { printf '%s\n' "$mig_out" | tail -25 >&2; die "migration failed"; }
  printf '%s\n' "$mig_out" | grep -E 'identity verified|Migrasi|Referensi' || true
  echo "[3/5] migrations applied through the guarded wrapper"

  STEP="revoke temporary ADMIN OPTION"
  # Expected dependents: exactly one self-grant made by omni_test using that admin option (created by migration 0009).
  [ "$(q "select count(*) from pg_auth_members where grantor='$TEST_ROLE'::regrole")" = "1" ] || die "unexpected dependents of $TEST_ROLE's admin option (expected exactly 1)"
  psql_admin -d postgres <<SQL >/dev/null
BEGIN;
DO \$\$
BEGIN
  IF (SELECT count(*) FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid JOIN pg_roles r ON r.oid=m.member
        WHERE g.rolname !~ '^pg_' OR r.rolname !~ '^pg_') <> 2 THEN RAISE EXCEPTION 'unexpected membership count'; END IF;
  PERFORM 1 FROM pg_auth_members WHERE roleid='omni_app'::regrole AND member='$TEST_ROLE'::regrole AND grantor='$ADMIN_ROLE'::regrole AND admin_option AND inherit_option AND set_option;
  IF NOT FOUND THEN RAISE EXCEPTION 'admin grant row missing'; END IF;
  PERFORM 1 FROM pg_auth_members WHERE roleid='omni_app'::regrole AND member='$TEST_ROLE'::regrole AND grantor='$TEST_ROLE'::regrole AND NOT admin_option;
  IF NOT FOUND THEN RAISE EXCEPTION 'self-grant row missing'; END IF;
END \$\$;
REVOKE omni_app FROM $TEST_ROLE GRANTED BY $TEST_ROLE;
REVOKE ADMIN OPTION FOR omni_app FROM $TEST_ROLE GRANTED BY $ADMIN_ROLE RESTRICT;
COMMIT;
SQL
  echo "[4/5] temporary ADMIN OPTION revoked (RESTRICT semantics; the single dependent self-grant removed explicitly first)"

  STEP="final verification"
  IN_RESET=0
  trap - EXIT
  cmd_verify
  echo "[5/5] reset complete"
}

case "${1:-}" in
  init) cmd_init ;; start) cmd_start ;; stop) cmd_stop ;; status) cmd_status ;; provision) cmd_provision ;;
  verify) cmd_verify ;; reset) shift; cmd_reset "$@" ;;
  *) echo "usage: $0 {init|start|stop|status|provision|verify|reset --confirm omni_crm_test}" >&2; exit 2 ;;
esac
