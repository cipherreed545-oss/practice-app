#!/usr/bin/env python3
"""Apply db/migrations/*.sql in filename order, once each, as the migration role.

Connection settings come from the standard libpq environment variables
(PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD). Run this as the migration role,
never as the application role. Needs the `psql` client; no Python packages.

Each migration runs in a single transaction together with its bookkeeping row, so a
failed migration leaves nothing half-applied.
"""
import subprocess
import sys
from pathlib import Path

MIGRATIONS = Path(__file__).resolve().parent.parent / "db" / "migrations"


def psql(*args, stdin=None):
    r = subprocess.run(["psql", "-X", "-v", "ON_ERROR_STOP=1", "-At", *args],
                       input=stdin, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"psql failed: {r.stderr.strip()}")
    return r.stdout


def main():
    psql("-c", "create table if not exists schema_migrations("
               "version text primary key, applied_at timestamptz not null default now())")
    done = set(psql("-c", "select version from schema_migrations").split())
    files = sorted(MIGRATIONS.glob("*.sql"))
    if not files:
        sys.exit(f"no migrations found in {MIGRATIONS}")
    for f in files:
        if f.name in done:
            continue
        print("applying", f.name)
        body = f.read_text(encoding="utf-8")
        script = f"begin;\n{body}\ninsert into schema_migrations(version) values ('{f.name}');\ncommit;\n"
        psql("-f", "-", stdin=script)
    print("migrations up to date")


if __name__ == "__main__":
    main()
