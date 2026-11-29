#!/usr/bin/env bash
# Rebuild the LOCAL development database (practice_dev) with DUMMY data only.
# Needs the local PostgreSQL from `make db-start` and its superuser PG* variables.
# It drops and recreates practice_dev, so never point it at anything but your own machine.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${DEV_DB:-practice_dev}"
PY="${PYTHON:-python3}"
case "${PGHOST:-}" in
  /tmp/*|localhost|127.0.0.1) ;;
  *) echo "Refusing: PGHOST must be a local database (got '${PGHOST:-unset}')"; exit 1 ;;
esac
# Setup runs as the local superuser, whatever PGUSER says (.env sets PG* for the editor's terminal).
ADMIN="${PG_SUPERUSER:-postgres}"
q() { PGUSER="$ADMIN" psql -X -q -v ON_ERROR_STOP=1 "$@"; }
q -d postgres -c "drop database if exists $DB with (force);"
q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='migrator') then create role migrator login nosuperuser nobypassrls; end if; end \$\$;"
q -d postgres -c "create database $DB owner migrator;"
q -d "$DB" -f db/bootstrap.sql
q -d "$DB" -c "alter role practice_app login;"   # local only: the API logs in over the local socket
PGDATABASE="$DB" PGUSER=migrator "$PY" scripts/migrate.py
q -d "$DB" -f db/seed/dummy.sql
q -d "$DB" -f generated/seed_schema_version.sql   # register the current form version
echo "Development database $DB is ready (dummy data)."
