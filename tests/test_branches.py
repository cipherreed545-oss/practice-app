"""Migration 013: branches within a practice. Dummy data only.

Each practice has one main branch, made with the practice; admins add, rename, close and reopen
other branches; nobody deletes one. Each visit records its branch, and a visit can only be at an open
branch of its own practice."""
import uuid

import pytest
from conftest import DB, ORG_B, PAT, ROOT, Result, _psql

pytestmark = pytest.mark.usefixtures("db")

# Practice E, made here so these visits do not change what other test files count in practice A.
ORG_A = "e0000000-0000-0000-0000-00000000000e"
E = {"a_admin": "e1000000-0000-0000-0000-000000000001", "a_pract": "e1000000-0000-0000-0000-000000000002",
     "a_entry": "e1000000-0000-0000-0000-000000000003"}
E_PATIENT = "e2000000-0000-0000-0000-000000000001"
OTHERS = {"b_admin": "b1000000-0000-0000-0000-000000000001", "nobody": "c1000000-0000-0000-0000-000000000009"}


@pytest.fixture(scope="module", autouse=True)
def practice_e(db):
    roles = {"a_admin": "admin", "a_pract": "practitioner", "a_entry": "data_entry"}
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG_A}', 'Practice E (dummy, branch tests)');",
           f"insert into branches(org_id, name, is_main) values ('{ORG_A}', 'Main branch', true);",
           f"insert into patients(id, org_id, code) values ('{E_PATIENT}', '{ORG_A}', 'E-001');"]
    for name, uid in E.items():
        sql.append(f"insert into users(id, email) values ('{uid}', 'e_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{uid}', '{ORG_A}', '{{{roles[name]}}}');")
    sql.append(f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until, checked_at) "
               f"values ('{ORG_A}', '{E['a_pract']}', 'Dummy council', 'DUMMY-E-1', '2099-12-31', now());")
    _psql("\n".join(sql))


def as_user(name, sql):
    uid = E.get(name) or OTHERS[name]
    script = ("begin;\nset local role practice_app;\n"
              f"select set_config('app.user_id', '{uid}', true) as _x \\gset\n{sql}\ncommit;\n")
    return Result(_psql(script, check=False))


def ok(name, sql):
    r = as_user(name, sql)
    assert r.ok, r.err
    return r.out


def fails(name, sql, *needles):
    r = as_user(name, sql)
    assert not r.ok, f"expected an error but got: {r.out}"
    if needles:
        assert any(n in r.err for n in needles), r.err
    return r.err


def main_branch(org):
    return _psql(f"select id from branches where org_id = '{org}' and is_main;").stdout.strip()


def add_branch(name):
    return ok("a_admin", f"insert into branches(org_id, name) values ('{ORG_A}', '{name}') returning id;")


def new_visit(user="a_pract", branch=None, org=ORG_A, patient=E_PATIENT):
    cols, vals = "", ""
    if branch:
        cols, vals = ", branch_id", f", '{branch}'"
    return as_user(user, f"insert into visits(org_id, patient_id, visit_date, visit_type, schema_version, data{cols}) "
                         f"values ('{org}', '{patient}', '2024-03-01', 'follow_up', '1.0', '{{}}'{vals}) returning branch_id;")


def test_every_practice_has_exactly_one_main_branch():
    rows = _psql("select o.id, count(b.id) filter (where b.is_main) from organizations o "
                 "left join branches b on b.org_id = o.id group by o.id;").stdout.split()
    assert rows and all(r.endswith("|1") for r in rows), rows


def test_a_new_practice_gets_its_main_branch():
    admin = str(uuid.uuid4())
    r = Result(_psql(f"select create_practice('Branch test (dummy)', '{admin}', '{admin[:8]}@example.test', 'Admin (dummy)');",
                     user="migrator", check=False))
    assert r.ok, r.err
    assert _psql(f"select name, is_main, status from branches where org_id = '{r.out}';").stdout.strip() == "Main branch|t|active"


def test_everyone_in_a_practice_sees_its_branches_and_no_others():
    for user in ("a_admin", "a_pract", "a_entry"):
        assert ok(user, f"select count(*) from branches where org_id = '{ORG_A}' and is_main;") == "1"
        assert ok(user, f"select count(*) from branches where org_id = '{ORG_B}';") == "0"
    assert ok("b_admin", f"select count(*) from branches where org_id = '{ORG_A}';") == "0"
    assert ok("nobody", "select count(*) from branches;") == "0"


def test_an_admin_adds_a_branch():
    bid = add_branch("  Kothrud (dummy)  ")
    row = _psql(f"select b.name, b.is_main, b.status, b.created_by = u.id from branches b, users u "
                f"where b.id = '{bid}' and u.email = 'e_a_admin@example.test';").stdout.strip()
    assert row == "Kothrud (dummy)|f|active|t"
    assert _psql(f"select action from audit_log where table_name = 'branches' and row_id = '{bid}';").stdout.strip() == "INSERT"


def test_only_admins_add_or_change_branches():
    for user in ("a_pract", "a_entry"):
        fails(user, f"insert into branches(org_id, name) values ('{ORG_A}', 'Sneaky (dummy)');", "row-level security")
        assert ok(user, f"with u as (update branches set name = 'X' where org_id = '{ORG_A}' returning 1) select count(*) from u;") == "0"
    fails("a_admin", f"insert into branches(org_id, name) values ('{ORG_B}', 'Sneaky (dummy)');", "row-level security")
    assert ok("a_admin", f"with u as (update branches set name = 'X' where org_id = '{ORG_B}' returning 1) select count(*) from u;") == "0"


def test_branch_names_are_needed_and_unique_in_a_practice():
    add_branch("Baner (dummy)")
    fails("a_admin", f"insert into branches(org_id, name) values ('{ORG_A}', 'baner (DUMMY)');", "branches_unique_name")
    fails("a_admin", f"insert into branches(org_id, name) values ('{ORG_A}', '   ');", "A branch name")
    # Another practice may use the same name.
    ok("b_admin", f"insert into branches(org_id, name) values ('{ORG_B}', 'Baner (dummy)');")


def test_there_is_only_one_main_branch_and_it_stays_open():
    fails("a_admin", f"insert into branches(org_id, name, is_main) values ('{ORG_A}', 'Second main (dummy)', true);", "one main branch")
    main = main_branch(ORG_A)
    fails("a_admin", f"update branches set status = 'closed' where id = '{main}';", "main branch cannot be closed")
    other = add_branch("Aundh (dummy)")
    ok("a_admin", f"update branches set is_main = true, org_id = '{ORG_B}', created_by = null where id = '{other}';")
    assert _psql(f"select is_main, org_id = '{ORG_A}', created_by is not null from branches where id = '{other}';").stdout.strip() == "f|t|t"


def test_branches_are_closed_and_reopened_never_deleted():
    bid = add_branch("Wakad (dummy)")
    ok("a_admin", f"update branches set status = 'closed' where id = '{bid}';")
    assert ok("a_entry", f"select status from branches where id = '{bid}';") == "closed"
    ok("a_admin", f"update branches set status = 'active', name = 'Wakad East (dummy)' where id = '{bid}';")
    assert ok("a_entry", f"select name, status from branches where id = '{bid}';") == "Wakad East (dummy)|active"
    fails("a_admin", f"delete from branches where id = '{bid}';", "permission denied")


def test_a_visit_saved_without_a_branch_is_at_the_main_branch():
    r = new_visit()
    assert r.ok, r.err
    assert r.out.splitlines()[0] == main_branch(ORG_A)


def test_a_visit_records_the_branch_it_took_place_at():
    bid = add_branch("Hadapsar (dummy)")
    r = new_visit("a_entry", bid)
    assert r.ok, r.err
    assert r.out.splitlines()[0] == bid


def test_a_visit_cannot_be_at_a_closed_branch_or_another_practices_branch():
    closed = add_branch("Closed (dummy)")
    ok("a_admin", f"update branches set status = 'closed' where id = '{closed}';")
    r = new_visit("a_pract", closed)
    assert not r.ok and "Choose an open branch" in r.err
    r = new_visit("a_pract", main_branch(ORG_B))
    assert not r.ok and "Choose an open branch" in r.err


def test_old_visits_keep_their_closed_branch():
    bid = add_branch("Moving away (dummy)")
    assert new_visit("a_pract", bid).ok
    vid = ok("a_pract", f"select id from visits where branch_id = '{bid}';")
    ok("a_admin", f"update branches set status = 'closed' where id = '{bid}';")
    # Editing something else leaves the branch alone.
    ok("a_pract", f"update visits set source_text = 'edited' where id = '{vid}';")
    assert ok("a_pract", f"select branch_id from visits where id = '{vid}';") == bid


def test_moving_a_verified_visit_to_another_branch_returns_it_to_draft():
    bid = add_branch("Pimpri (dummy)")
    vid = ok("a_pract", f"with v as (insert into visits(org_id, patient_id, visit_date, visit_type, schema_version, data) "
                        f"values ('{ORG_A}', '{E_PATIENT}', '2024-04-01', 'follow_up', '1.0', '{{}}') returning id) select id from v;")
    ok("a_pract", f"update visits set status = 'verified' where id = '{vid}';")
    ok("a_pract", f"update visits set branch_id = '{bid}' where id = '{vid}';")
    assert ok("a_pract", f"select status, verified_by is null from visits where id = '{vid}';") == "draft|t"
    fails("a_pract", f"update visits set branch_id = '{main_branch(ORG_B)}' where id = '{vid}';", "Choose an open branch")


def test_existing_visits_are_put_at_the_main_branch_without_any_other_change():
    """Run migrations 001 to 012 on a new database, add a practice and a visit, then run 013."""
    tmp = f"{DB}_branches"
    _psql(f"drop database if exists {tmp} with (force);", db="postgres")
    _psql(f"create database {tmp} owner migrator;", db="postgres")
    try:
        _psql((ROOT / "db" / "bootstrap.sql").read_text(), db=tmp)
        files = sorted((ROOT / "db" / "migrations").glob("*.sql"))
        before = [f for f in files if f.name < "013"]
        for f in before:
            _psql(f.read_text(encoding="utf-8"), db=tmp, user="migrator")
        org, pat, vis = ORG_B, PAT["B1"], str(uuid.uuid4())
        _psql("set session_replication_role = replica;\n"
              f"insert into organizations(id, name) values ('{org}', 'Old practice (dummy)');\n"
              f"insert into patients(id, org_id, code) values ('{pat}', '{org}', 'P001');\n"
              f"insert into visits(id, org_id, patient_id, visit_date, visit_type, status, schema_version, data, updated_at) "
              f"values ('{vis}', '{org}', '{pat}', '2024-01-01', 'first_visit', 'verified', '1.0', '{{}}', '2024-01-02T00:00:00Z');",
              db=tmp)
        _psql((ROOT / "db" / "migrations" / "013_branches.sql").read_text(encoding="utf-8"), db=tmp, user="migrator")
        row = _psql(f"select b.is_main, v.status, v.updated_at = '2024-01-02T00:00:00Z' from visits v join branches b on b.id = v.branch_id "
                    f"where v.id = '{vis}';", db=tmp).stdout.strip()
        assert row == "t|verified|t"
        assert _psql("select count(*) from audit_log where table_name = 'visits';", db=tmp).stdout.strip() == "0"
        assert _psql("select relforcerowsecurity from pg_class where relname = 'visits';", db=tmp).stdout.strip() == "t"
        assert _psql("select count(*) from pg_trigger where tgrelid = 'visits'::regclass and not tgisinternal and tgenabled <> 'O';",
                     db=tmp).stdout.strip() == "0"
    finally:
        _psql(f"drop database if exists {tmp} with (force);", db="postgres")
