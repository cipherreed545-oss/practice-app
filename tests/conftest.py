"""Test fixtures: build a fresh database, run the real migrations, seed dummy data.

Connection comes from the standard PG* environment variables, using a superuser
(for example PGHOST=/tmp/practice-pg PGPORT=55432 PGUSER=postgres after scripts/pg_local.sh start).
Only the `psql` client is needed. All data here is dummy data.
"""
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
DB = "practice_test"

# Fixed ids so tests read clearly. Practice A and practice B must never see each other.
ORG_A = "a0000000-0000-0000-0000-00000000000a"
ORG_B = "b0000000-0000-0000-0000-00000000000b"
USERS = {  # name -> (user id, org, role)
    "a_admin": ("a1000000-0000-0000-0000-000000000001", ORG_A, "admin"),
    "a_pract": ("a1000000-0000-0000-0000-000000000002", ORG_A, "practitioner"),
    "a_entry": ("a1000000-0000-0000-0000-000000000003", ORG_A, "data_entry"),
    "b_admin": ("b1000000-0000-0000-0000-000000000001", ORG_B, "admin"),
    "b_pract": ("b1000000-0000-0000-0000-000000000002", ORG_B, "practitioner"),
    "b_entry": ("b1000000-0000-0000-0000-000000000003", ORG_B, "data_entry"),
    "nobody": ("c1000000-0000-0000-0000-000000000009", None, None),  # signed in, no practice
}
PAT = {"A1": "a2000000-0000-0000-0000-000000000001", "A2": "a2000000-0000-0000-0000-000000000002",
       "B1": "b2000000-0000-0000-0000-000000000001"}
VIS = {"A_draft": "a3000000-0000-0000-0000-000000000001", "A_ver": "a3000000-0000-0000-0000-000000000002",
       "A2_ver": "a3000000-0000-0000-0000-000000000003", "B_draft": "b3000000-0000-0000-0000-000000000001",
       "B_ver": "b3000000-0000-0000-0000-000000000002"}


def _psql(sql, db=DB, user=None, check=True, extra_env=None):
    env = dict(os.environ)
    if user:
        env["PGUSER"] = user
    if extra_env:
        env.update(extra_env)
    r = subprocess.run(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", "-d", db, "-f", "-"],
                       input=sql, capture_output=True, text=True, env=env)
    if check and r.returncode != 0:
        raise RuntimeError(f"psql failed: {r.stderr.strip()}")
    return r


class Result:
    def __init__(self, r):
        self.ok = r.returncode == 0
        self.out = r.stdout.strip()
        self.err = r.stderr.strip()
        self.rows = self.out.splitlines() if self.out else []


def as_user(name, sql):
    """Run SQL exactly as the API would: as the application role, with the user id set for this transaction."""
    uid = USERS[name][0] if name else ""
    script = ("begin;\nset local role practice_app;\n"
              f"select set_config('app.user_id', '{uid}', true) as _x \\gset\n{sql}\ncommit;\n")
    return Result(_psql(script, check=False))


@pytest.fixture(scope="session")
def db():
    _psql("select 1", db="postgres")  # fail early with a clear error if no server
    _psql(f"drop database if exists {DB} with (force);", db="postgres")
    _psql("do $$ begin if not exists (select 1 from pg_roles where rolname='migrator') then "
          "create role migrator login nosuperuser nobypassrls; end if; end $$;", db="postgres")
    _psql(f"create database {DB} owner migrator;", db="postgres")
    _psql((ROOT / "db" / "bootstrap.sql").read_text())
    env = dict(os.environ, PGDATABASE=DB, PGUSER="migrator")
    r = subprocess.run([sys.executable, str(ROOT / "scripts" / "migrate.py")], capture_output=True, text=True, env=env)
    assert r.returncode == 0, r.stdout + r.stderr

    seed = ["set session_replication_role = replica;  -- seed raw rows without firing triggers"]
    seed.append(f"insert into organizations(id,name,allow_inhouse_training) values "
                f"('{ORG_A}','Practice A',true),('{ORG_B}','Practice B',false);")
    # Replica mode skips the trigger that makes each practice's main branch.
    seed.append(f"insert into branches(org_id,name,is_main) values ('{ORG_A}','Main branch',true),('{ORG_B}','Main branch',true);")
    for n, (uid, org, role) in USERS.items():
        seed.append(f"insert into users(id,email) values ('{uid}','{n}@example.test');")
        if org:
            seed.append(f"insert into memberships(user_id, org_id, roles) values ('{uid}','{org}','{{{role}}}');")
            seed.append(f"insert into practice_staff values ('{org}','{uid}','{n} (dummy)');")
    # Practitioners' registrations, already checked by the platform owner, so they can verify.
    for n, (uid, org, role) in USERS.items():
        if role == "practitioner":
            seed.append(f"insert into practitioner_registrations(org_id,user_id,council,registration_number,valid_until,checked_at) "
                        f"values ('{org}','{uid}','Dummy council','DUMMY-{n}','2099-12-31',now());")
    seed.append(f"insert into patients(id,org_id,code) values ('{PAT['A1']}','{ORG_A}','A-001'),"
                f"('{PAT['A2']}','{ORG_A}','A-002'),('{PAT['B1']}','{ORG_B}','B-001');")
    seed.append(f"insert into patient_identity values ('{PAT['A1']}','{ORG_A}','Dummy Person A1','000','x'),"
                f"('{PAT['B1']}','{ORG_B}','Dummy Person B1','000','x');")
    rows = [("A_draft", "A1", ORG_A, "draft"), ("A_ver", "A1", ORG_A, "verified"),
            ("A2_ver", "A2", ORG_A, "verified"), ("B_draft", "B1", ORG_B, "draft"), ("B_ver", "B1", ORG_B, "verified")]
    for k, p, o, st in rows:
        seed.append(f"insert into visits(id,org_id,patient_id,visit_date,visit_type,status,schema_version,data,branch_id) "
                    f"values ('{VIS[k]}','{o}','{PAT[p]}','2024-01-01','first_visit','{st}','1.0','{{}}',"
                    f"(select id from branches where org_id = '{o}' and is_main));")
    pc = "insert into patient_consents(org_id,patient_id,purpose,status,given_by,notice_version,recorded_at) values "
    seed.append(pc + f"('{ORG_A}','{PAT['A1']}','ai_model_training','given','patient','n1','2024-01-01'),"
                f"('{ORG_A}','{PAT['A2']}','ai_model_training','given','patient','n1','2024-01-01'),"
                f"('{ORG_A}','{PAT['A2']}','ai_model_training','withdrawn','patient','n1','2024-02-01'),"
                f"('{ORG_B}','{PAT['B1']}','ai_model_training','given','patient','n1','2024-01-01');")
    seed.append("insert into schema_versions(version,schema) values ('1.0','{}');")
    seed.append("insert into terminology(kind,code,label_en) values ('medicine','m1','Dummy medicine');")
    _psql("\n".join(seed))
    return True
