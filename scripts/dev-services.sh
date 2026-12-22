#!/usr/bin/env bash
# Menjalankan Postgres & Redis lokal untuk development, datanya disimpan di ./.data
# (tanpa launchd/brew services). Untuk server/produksi pakai docker-compose.yml.
set -euo pipefail
export LC_ALL="${LC_ALL:-en_US.UTF-8}" LANG="${LANG:-en_US.UTF-8}"
cd "$(dirname "$0")/.."

PG_BIN="${PG_BIN:-$(brew --prefix 2>/dev/null)/opt/postgresql@16/bin}"
PG_DATA=".data/pg"
PG_PORT="${PG_PORT:-5433}"
REDIS_PORT="${REDIS_PORT:-6380}"
mkdir -p .data/redis .data/uploads

start() {
  if [ ! -d "$PG_DATA" ]; then
    "$PG_BIN/initdb" -D "$PG_DATA" -U omni --auth=trust -E UTF8 --locale=C --no-instructions >/dev/null
  fi
  if ! "$PG_BIN/pg_ctl" -D "$PG_DATA" status >/dev/null 2>&1; then
    "$PG_BIN/pg_ctl" -D "$PG_DATA" -o "-p $PG_PORT -k /tmp" -l .data/pg.log start >/dev/null
    sleep 1
  fi
  "$PG_BIN/createdb" -h localhost -p "$PG_PORT" -U omni omni_crm 2>/dev/null || true
  if ! redis-cli -p "$REDIS_PORT" ping >/dev/null 2>&1; then
    redis-server --port "$REDIS_PORT" --dir "$(pwd)/.data/redis" --daemonize yes \
      --logfile "$(pwd)/.data/redis.log" --appendonly yes >/dev/null
  fi
  echo "Postgres :$PG_PORT  Redis :$REDIS_PORT  — siap"
}

stop() {
  "$PG_BIN/pg_ctl" -D "$PG_DATA" stop >/dev/null 2>&1 || true
  redis-cli -p "$REDIS_PORT" shutdown >/dev/null 2>&1 || true
  echo "Services dihentikan"
}

"${1:-start}"
