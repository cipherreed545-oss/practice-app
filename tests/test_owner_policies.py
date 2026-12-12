"""Security review F16: the owner-only rules let nobody but the table owner through.

A throwaway role stands in for a role added later (for example a read-only role for AI datasets)
that is given grants on these tables. It must see none of their rows and be unable to write them.
Dummy data only.
"""
import pytest
from conftest import ORG_A, USERS, VIS, Result, _psql

pytestmark = pytest.mark.usefixtures("db")

PROBE = "f16_probe"
TABLES = ["users", "memberships", "practice_staff", "access_log", "visit_reviews"]
RLS_REFUSED = "violates row-level security policy"


@pytest.fixture(scope="module")
def probe():
    # Rows to hide, added as the superuser (the fixture seeds no reviews or access-log entries).
    a_admin = USERS["a_admin"][0]
    _psql(f"insert into access_log(org_id, user_id, kind) values ('{ORG_A}', '{a_admin}', 'members');"
          f"insert into visit_reviews(org_id, visit_id, action) values ('{ORG_A}', '{VIS['A_ver']}', 'verified');")
    _psql(f"do $$ begin if not exists (select 1 from pg_roles where rolname = '{PROBE}') then "
          f"create role {PROBE} nologin nosuperuser nobypassrls; end if; end $$;", db="postgres")
    _psql(f"grant select, insert, update on {', '.join(TABLES)} to {PROBE};"
          f"grant execute on all functions in schema public to {PROBE};")
    yield
    _psql(f"drop owned by {PROBE};")
    _psql(f"drop role if exists {PROBE};", db="postgres")


def as_probe(sql):
    """As the new role, with no signed-in person (like a background job)."""
    return Result(_psql(f"begin;\nset local role {PROBE};\n{sql}\ncommit;\n", check=False))


@pytest.mark.parametrize("table", TABLES)
def test_new_role_reads_nothing(probe, table):
    assert _psql(f"select count(*) from {table};").stdout.strip() != "0", "test needs rows to hide"
    r = as_probe(f"select count(*) from {table};")
    assert r.ok, r.err
    assert r.rows == ["0"], f"a new role can read {table}"


@pytest.mark.parametrize("table,sql", [
    ("users", "insert into users(id, email) values (gen_random_uuid(), 'probe@example.test');"),
    ("memberships", f"insert into memberships(user_id, org_id, roles) values ('{USERS['nobody'][0]}', '{ORG_A}', '{{admin}}');"),
    ("practice_staff", f"insert into practice_staff values ('{ORG_A}', '{USERS['nobody'][0]}', 'Probe');"),
    ("access_log", f"insert into access_log(org_id, user_id, kind) values ('{ORG_A}', '{USERS['a_admin'][0]}', 'patient');"),
    ("visit_reviews", f"insert into visit_reviews(org_id, visit_id, action) values ('{ORG_A}', '{VIS['A_draft']}', 'verified');"),
])
def test_new_role_cannot_add_rows(probe, table, sql):
    r = as_probe(sql)
    assert not r.ok, f"a new role could add a row to {table}"
    assert RLS_REFUSED in r.err, r.err


@pytest.mark.parametrize("table,sql", [
    ("users", "update users set email = email;"),
    ("memberships", "update memberships set roles = '{admin}';"),
    ("practice_staff", "update practice_staff set display_name = 'Changed';"),
])
def test_new_role_cannot_change_rows(probe, table, sql):
    before = _psql(f"select md5(string_agg(t::text, ',' order by t::text)) from {table} t;").stdout
    r = as_probe(sql)
    assert r.ok, r.err   # the rows are invisible to it, so nothing is updated
    assert _psql(f"select md5(string_agg(t::text, ',' order by t::text)) from {table} t;").stdout == before
