#!/usr/bin/env bash
# Throwaway local PostgreSQL for development and tests, without Docker.
# Needs the PostgreSQL 15+ server binaries (on Debian/Ubuntu: /usr/lib/postgresql/<ver>/bin).
# Usage: scripts/pg_local.sh start | stop | status
# After "start", point tools at it with:  export PGHOST=/tmp/practice-pg PGPORT=55432 PGUSER=postgres
set -euo pipefail

DIR="${PRACTICE_PG_DIR:-/tmp/practice-pg}"
PORT="${PRACTICE_PG_PORT:-55432}"
# Find the server binaries: $PG_BIN if set, then Debian/Ubuntu, then Homebrew (macOS), then PATH.
BIN="${PG_BIN:-}"
[ -n "$BIN" ] || BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$BIN" ] || BIN="$(ls -d /opt/homebrew/opt/postgresql@*/bin /usr/local/opt/postgresql@*/bin 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$BIN" ] || { command -v pg_ctl >/dev/null 2>&1 && BIN="$(dirname "$(command -v pg_ctl)")"; } || true
[ -n "$BIN" ] || { echo "PostgreSQL server binaries not found (on macOS: brew install postgresql@16)"; exit 1; }
# On macOS the server refuses to start without a valid locale.
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

# PostgreSQL refuses to run as root, so drop to a normal user when needed.
if [ "$(id -u)" = 0 ]; then
  id pgtest >/dev/null 2>&1 || useradd -m pgtest
  RUN=(runuser -u pgtest --)
else
  RUN=()
fi

case "${1:-}" in
  start)
    if [ -f "$DIR/data/PG_VERSION" ] && ${RUN[@]+"${RUN[@]}"} "$BIN/pg_ctl" -D "$DIR/data" status >/dev/null 2>&1; then
      echo "OK: the local database is already running. Nothing to do."
      echo "Next: make dev-db (fresh dummy data), then make api, and make web in a second terminal."
      exit 0
    fi
    mkdir -p "$DIR"; chown -R "$(${RUN[@]+"${RUN[@]}"} id -un)" "$DIR" 2>/dev/null || true
    if [ ! -f "$DIR/data/PG_VERSION" ]; then
      ${RUN[@]+"${RUN[@]}"} "$BIN/initdb" -D "$DIR/data" -U postgres --auth=trust >/dev/null
    fi
    ${RUN[@]+"${RUN[@]}"} "$BIN/pg_ctl" -D "$DIR/data" -o "-p $PORT -k $DIR -c listen_addresses=''" \
      -l "$DIR/log" -w start >/dev/null
    echo "OK: the local database is running."
    echo "If this terminal did not load .env, run: export PGHOST=$DIR PGPORT=$PORT PGUSER=postgres"
    echo "Next: make dev-db (fresh dummy data), then make api, and make web in a second terminal."
    ;;
  stop)
    ${RUN[@]+"${RUN[@]}"} "$BIN/pg_ctl" -D "$DIR/data" -m fast stop >/dev/null || true
    echo "stopped"
    ;;
  status)
    ${RUN[@]+"${RUN[@]}"} "$BIN/pg_ctl" -D "$DIR/data" status || true
    ;;
  *)
    echo "usage: $0 start|stop|status"; exit 2 ;;
esac
