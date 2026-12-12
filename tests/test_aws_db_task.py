"""The one-off database task for AWS (scripts/aws_db_task.py), tried against a local database set up
the way RDS is: the database belongs to an administrator who can create roles but is not a superuser.

Locally there is no TLS, and the local socket does not check passwords; AWS uses TLS with the RDS
certificates (verify-full) and real passwords. Dummy data only."""
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from conftest import _psql

ROOT = Path(__file__).resolve().parent.parent
DB = "practice_task_test"
ADMIN = "task_admin"


@pytest.fixture(scope="module")
def rds_like():
    # Like RDS: an administrator with CREATEROLE and CREATEDB, not a superuser, owning the database.
    _psql(f"drop database if exists {DB} with (force);", db="postgres")
    _psql(f"do $$ begin if not exists (select 1 from pg_roles where rolname = '{ADMIN}') then "
          f"create role {ADMIN} login createrole createdb nosuperuser nobypassrls; end if; end $$;", db="postgres")
    _psql(f"create database {DB} owner {ADMIN};", db="postgres")
    # On a fresh RDS database the administrator creates migrator and practice_app itself, and so may
    # manage them. Locally they already exist (other tests), so give it the same rights.
    _psql("do $$ begin if not exists (select 1 from pg_roles where rolname = 'migrator') then "
          "create role migrator login nosuperuser nobypassrls; end if; "
          "if not exists (select 1 from pg_roles where rolname = 'practice_app') then "
          "create role practice_app nologin nosuperuser nobypassrls; end if; end $$;", db="postgres")
    _psql(f"grant migrator, practice_app to {ADMIN} with admin option;", db="postgres")
    yield
    _psql(f"drop database if exists {DB} with (force);", db="postgres")


def run(*args, secrets=None):
    s = {"ADMIN_SECRET": {"username": ADMIN, "password": "dmy-pw1"},
         "MIGRATOR_SECRET": {"username": "migrator", "password": "dmy-pw2"},
         "APP_SECRET": {"username": "practice_app", "password": "dmy-pw3"}}
    s.update(secrets or {})
    env = dict(os.environ, DB_HOST=os.environ.get("PGHOST", ""), DB_PORT=os.environ.get("PGPORT", "5432"),
               DB_NAME=DB, DB_SSLMODE="disable", **{k: json.dumps(v) for k, v in s.items()})
    return subprocess.run([sys.executable, str(ROOT / "scripts" / "aws_db_task.py"), *args],
                          capture_output=True, text=True, env=env)


def test_setup_migrate_create_practice_and_check(rds_like):
    for step in (["setup"], ["setup"], ["migrate"], ["migrate"]):   # each step twice: safe to repeat
        r = run(*step)
        assert r.returncode == 0, r.stderr
    assert _psql("select pg_get_userbyid(datdba) from pg_database where datname = current_database();", db=DB).stdout.strip() == "migrator"
    assert _psql("select count(*) from schema_migrations;", db=DB).stdout.strip() == str(len(list((ROOT / "db" / "migrations").glob("*.sql"))))
    assert _psql("select count(*) from schema_versions;", db=DB).stdout.strip() == "1"

    admin_id = str(uuid.uuid4())
    r = run("create-practice", "Staging practice (dummy)", admin_id, "first.admin@example.test", "First admin (dummy)")
    assert r.returncode == 0, r.stderr
    org = r.stdout.strip().rsplit(" ", 1)[-1]
    uuid.UUID(org)
    role = _psql(f"begin; set local role practice_app; select set_config('app.user_id', '{admin_id}', true) as _x \\gset\n"
                 f"select array_to_string(my_roles('{org}'), ','); commit;", db=DB).stdout.strip()
    assert role == "admin"

    # The first admin is also a practitioner here; the platform owner checks their registration.
    _psql(f"begin; set local role practice_app; select set_config('app.user_id', '{admin_id}', true) as _x \\gset\n"
          f"select set_member_roles('{org}', '{admin_id}', '{{admin,practitioner}}');\n"
          f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until) "
          f"values ('{org}', '{admin_id}', 'Dummy council', 'DMY-1', '2099-01-01'); commit;", db=DB)
    r = run("registrations")
    assert r.returncode == 0, r.stderr
    assert f"{org} {admin_id} | first.admin@example.test | Dummy council | DMY-1 | valid until 2099-01-01" in r.stdout
    assert run("check-registration", org, admin_id, "DMY-2", "2099-01-01", "Looked up (dummy)").returncode != 0
    r = run("check-registration", org, admin_id, "DMY-1", "2099-01-01", "Looked up on the council site (dummy)")
    assert r.returncode == 0, r.stderr
    assert run("registrations").stdout.strip().endswith("none")

    # Reading pages with AI is off until the platform owner switches it on for the practice.
    allowed = lambda: _psql(f"select allow_frontier_api from organizations where id = '{org}';", db=DB).stdout.strip()
    assert allowed() == "f"
    assert run("ai-reading", org, "maybe").returncode != 0
    assert run("ai-reading", str(uuid.uuid4()), "on").returncode != 0
    r = run("ai-reading", org, "on")
    assert r.returncode == 0, r.stderr
    assert allowed() == "t"
    assert run("ai-reading", org, "off").returncode == 0
    assert allowed() == "f"
    assert _psql(f"select string_agg(action, ',' order by id) from audit_log where row_id = '{org}' and action like 'AI_%';",
                 db=DB).stdout.strip() == "AI_READING_ON,AI_READING_OFF"

    r = run("check")
    assert r.returncode == 0, r.stderr
    assert "connected as practice_app" in r.stdout

    r = run("drill")
    assert r.returncode == 0, r.stderr
    assert "migrations applied: " in r.stdout and "table visits: about" in r.stdout


def test_passwords_never_reach_the_output_or_the_command_line(rds_like):
    r = run("setup")
    assert r.returncode == 0, r.stderr
    for pw in ("dmy-pw1", "dmy-pw2", "dmy-pw3"):
        assert pw not in r.stdout and pw not in r.stderr
    source = (ROOT / "scripts" / "aws_db_task.py").read_text(encoding="utf-8")
    assert '"-v", "mig_pw' not in source and "PGPASSWORD=" not in source


def test_it_refuses_wrong_or_missing_secrets(rds_like):
    r = run("setup", secrets={"APP_SECRET": {"username": "postgres", "password": "x"}})
    assert r.returncode != 0 and "migrator and practice_app" in r.stderr
    r = run("setup", secrets={"MIGRATOR_SECRET": {"username": "migrator"}})
    assert r.returncode != 0 and "needs a username and a password" in r.stderr
    r = run("nonsense")
    assert r.returncode != 0 and "usage:" in r.stderr
