#!/usr/bin/env python3
"""The one-off database task in AWS (Phase 7.6): set up roles, run migrations, create a practice.

Runs inside the private network as an ECS task (infra/modules/db_task), from the migrations image
(db/Dockerfile). Every command can be run again safely.

  setup             as the RDS administrator: create the migrator and practice_app roles with the
                    passwords kept in Secrets Manager, make migrator own the database, run
                    db/bootstrap.sql. (RDS has no superuser; the administrator can create roles.)
  migrate           as migrator: apply db/migrations/*.sql in order, then register the current form
                    version (generated/seed_schema_version.sql; already-registered versions are kept).
  create-practice NAME ADMIN_ID ADMIN_EMAIL ADMIN_NAME
                    as migrator: a new practice whose first admin is the Cognito account ADMIN_ID
                    ("sub"), created by hand once (infra/README.md). Prints the practice id.
  registrations     as migrator: list practitioner registrations not yet checked (practice, person,
                    council, number, valid until), for the platform owner to look up with the council.
  check-registration ORG_ID USER_ID NUMBER VALID_UNTIL NOTE
                    as migrator: mark that registration checked, after looking it up with the
                    council. NUMBER and VALID_UNTIL (YYYY-MM-DD) must match what was entered, so a
                    change made in between is never approved. Only then may that person verify visits.
  check             as practice_app: connect over TLS and read one row, to prove the API can.
  drill             read-only, as migrator, for the restore drill (scripts/restore_drill.sh) on a
                    restored copy: the migrations applied, and each table's approximate size.
                    Changes nothing.

Settings (environment): DB_HOST, DB_PORT (5432), DB_NAME, DB_SSLMODE (verify-full),
DB_SSLROOTCERT (the RDS certificates); ADMIN_SECRET, MIGRATOR_SECRET, APP_SECRET: the Secrets
Manager entries as JSON with "username" and "password" (ECS puts them in the environment).
Passwords reach psql through its environment or standard input, never its command line, and are
never printed. Needs only the psql client and Python's standard library.
"""
from __future__ import annotations
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def fail(message: str) -> None:
    sys.exit(f"database task failed: {message}")


def secret(name: str) -> dict:
    raw = os.environ.get(name)
    if not raw:
        fail(f"{name} is not set")
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        fail(f"{name} is not JSON")
    if not value.get("username") or not value.get("password"):
        fail(f"{name} needs a username and a password")
    return value


def connection(user: dict) -> dict:
    env = dict(os.environ)
    env.update({
        "PGHOST": os.environ.get("DB_HOST") or fail("DB_HOST is not set") or "",
        "PGPORT": os.environ.get("DB_PORT", "5432"),
        "PGDATABASE": os.environ.get("DB_NAME") or fail("DB_NAME is not set") or "",
        "PGUSER": user["username"],
        "PGPASSWORD": user["password"],
        "PGSSLMODE": os.environ.get("DB_SSLMODE", "verify-full"),
        "PGAPPNAME": "practice-db-task",
    })
    if os.environ.get("DB_SSLROOTCERT"):
        env["PGSSLROOTCERT"] = os.environ["DB_SSLROOTCERT"]
    for name in ("ADMIN_SECRET", "MIGRATOR_SECRET", "APP_SECRET"):
        env.pop(name, None)   # psql and migrate.py never see the other secrets
    return env


def psql(env: dict, script: str, *args: str) -> str:
    r = subprocess.run(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", *args, "-f", "-"],
                       input=script, capture_output=True, text=True, env=env)
    if r.returncode != 0:
        fail(r.stderr.strip())
    return r.stdout.strip()


def quote_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def setup() -> None:
    admin, migrator, app = secret("ADMIN_SECRET"), secret("MIGRATOR_SECRET"), secret("APP_SECRET")
    if migrator["username"] != "migrator" or app["username"] != "practice_app":
        fail("the secrets must be for the migrator and practice_app roles")
    env = connection(admin)
    # Passwords travel in the script on standard input, set as psql variables and quoted by psql.
    script = "\n".join([
        f"\\set mig_pw {quote_literal(migrator['password'])}",
        f"\\set app_pw {quote_literal(app['password'])}",
        "do $$ begin",
        "  if not exists (select 1 from pg_roles where rolname = 'migrator') then",
        "    create role migrator login nosuperuser nobypassrls;",
        "  end if;",
        "end $$;",
        "alter role migrator with login password :'mig_pw';",
        # The administrator must be able to act as migrator to hand it the database.
        "grant migrator to current_user with set true;",
        "select format('alter database %I owner to migrator', current_database()) \\gexec",
        (ROOT / "db" / "bootstrap.sql").read_text(encoding="utf-8"),
        "alter role practice_app with login password :'app_pw';",
        # Neither role may bypass row-level security (an administrator cannot even set these flags,
        # so check them instead).
        "do $$ begin",
        "  if exists (select 1 from pg_roles where rolname in ('migrator', 'practice_app') and (rolsuper or rolbypassrls)) then",
        "    raise exception 'migrator and practice_app must not be superusers or bypass row-level security';",
        "  end if;",
        "end $$;",
    ])
    psql(env, script)
    print("setup: roles migrator and practice_app ready; migrator owns the database")


def migrate() -> None:
    env = connection(secret("MIGRATOR_SECRET"))
    r = subprocess.run([sys.executable, str(ROOT / "scripts" / "migrate.py")], env=env, capture_output=True, text=True)
    print(r.stdout.strip())
    if r.returncode != 0:
        fail(r.stderr.strip() or "migrations failed")
    psql(env, (ROOT / "generated" / "seed_schema_version.sql").read_text(encoding="utf-8"))
    print("migrate: form version registered")


def create_practice(name: str, admin_id: str, admin_email: str, admin_name: str) -> None:
    env = connection(secret("MIGRATOR_SECRET"))
    script = "\n".join([
        f"\\set p_name {quote_literal(name)}",
        f"\\set admin_id {quote_literal(admin_id)}",
        f"\\set admin_email {quote_literal(admin_email)}",
        f"\\set admin_name {quote_literal(admin_name)}",
        "select create_practice(:'p_name', :'admin_id'::uuid, :'admin_email', :'admin_name');",
    ])
    print(f"create-practice: practice id {psql(env, script)}")


def registrations() -> None:
    env = connection(secret("MIGRATOR_SECRET"))
    out = psql(env, "\n".join([
        "select r.org_id || ' ' || r.user_id || ' | ' || u.email || ' | ' || r.council || ' | ' || r.registration_number",
        "       || ' | valid until ' || r.valid_until",
        "  from practitioner_registrations r join users u on u.id = r.user_id",
        " where r.checked_at is null order by r.updated_at;",
    ]))
    print("registrations waiting to be checked:\n" + (out or "none"))


def check_registration(org_id: str, user_id: str, number: str, valid_until: str, note: str) -> None:
    env = connection(secret("MIGRATOR_SECRET"))
    script = "\n".join([
        f"\\set org_id {quote_literal(org_id)}",
        f"\\set user_id {quote_literal(user_id)}",
        f"\\set number {quote_literal(number)}",
        f"\\set valid_until {quote_literal(valid_until)}",
        f"\\set note {quote_literal(note)}",
        "select check_registration(:'org_id'::uuid, :'user_id'::uuid, :'number', :'valid_until'::date, :'note');",
    ])
    psql(env, script)
    print("check-registration: marked checked")


def ai_reading(org_id: str, on_or_off: str) -> None:
    if on_or_off not in ("on", "off"):
        fail("ai-reading: say on or off")
    env = connection(secret("MIGRATOR_SECRET"))
    script = "\n".join([
        f"\\set org_id {quote_literal(org_id)}",
        f"select set_practice_ai_reading(:'org_id'::uuid, {'true' if on_or_off == 'on' else 'false'});",
    ])
    psql(env, script)
    print(f"ai-reading: switched {on_or_off} for practice {org_id}")


def check() -> None:
    env = connection(secret("APP_SECRET"))
    out = psql(env, "select current_user || ' ' || coalesce((select ssl::text from pg_stat_ssl where pid = pg_backend_pid()), 'unknown');")
    print(f"check: connected as {out.split()[0]}; TLS {'on' if out.endswith('true') else 'off'}")


def drill() -> None:
    env = connection(secret("MIGRATOR_SECRET"))
    # A read-only transaction: the restored copy is looked at, never changed.
    out = psql(env, "\n".join([
        "begin read only;",
        "select 'migrations applied: ' || count(*) || ', latest ' || max(version) from schema_migrations;",
        # Sizes from the catalog (row-level security does not apply to it, and no rows are read).
        "select 'table ' || relname || ': about ' || greatest(reltuples, 0)::bigint || ' rows' from pg_class",
        "  where relkind = 'r' and relnamespace = 'public'::regnamespace order by relname;",
        "commit;",
    ]))
    print("drill:\n" + out)


def main(argv: list[str]) -> None:
    commands = {"setup": (setup, 0), "migrate": (migrate, 0), "create-practice": (create_practice, 4), "check": (check, 0),
                "drill": (drill, 0), "registrations": (registrations, 0), "check-registration": (check_registration, 5),
                "ai-reading": (ai_reading, 2)}
    if not argv or argv[0] not in commands or len(argv) - 1 != commands[argv[0]][1]:
        fail("usage: aws_db_task.py setup | migrate | create-practice NAME ADMIN_ID ADMIN_EMAIL ADMIN_NAME | registrations"
             " | check-registration ORG_ID USER_ID NUMBER VALID_UNTIL NOTE | ai-reading ORG_ID on|off | check | drill")
    func, _ = commands[argv[0]]
    func(*argv[1:])


if __name__ == "__main__":
    main(sys.argv[1:])
