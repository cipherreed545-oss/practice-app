#!/usr/bin/env bash
# Throwaway local PostgreSQL for development and tests, without Docker.
# Needs the PostgreSQL 15+ server binaries (on Debian/Ubuntu: /usr/lib/postgresql/<ver>/bin).
# Usage: scripts/pg_local.sh start | stop | status
# After "start", point tools at it with:  export PGHOST=/tmp/practice-pg PGPORT=55432 PGUSER=postgres
set -euo pipefail

DIR="${PRACTICE_PG_DIR:-/tmp/practice-pg}"
PORT="${PRACTICE_PG_PORT:-55432}"
BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$BIN" ] || { echo "PostgreSQL server binaries not found"; exit 1; }

# PostgreSQL refuses to run as root, so drop to a normal user when needed.
if [ "$(id -u)" = 0 ]; then
  id pgtest >/dev/null 2>&1 || useradd -m pgtest
  RUN=(runuser -u pgtest --)
else
  RUN=()
fi

case "${1:-}" in
  start)
    mkdir -p "$DIR"; chown -R "$(${RUN[@]+"${RUN[@]}"} id -un)" "$DIR" 2>/dev/null || true
    if [ ! -f "$DIR/data/PG_VERSION" ]; then
      ${RUN[@]+"${RUN[@]}"} "$BIN/initdb" -D "$DIR/data" -U postgres --auth=trust >/dev/null
    fi
    ${RUN[@]+"${RUN[@]}"} "$BIN/pg_ctl" -D "$DIR/data" -o "-p $PORT -k $DIR -c listen_addresses=''" \
      -l "$DIR/log" -w start >/dev/null
    echo "PostgreSQL running. export PGHOST=$DIR PGPORT=$PORT PGUSER=postgres"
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
