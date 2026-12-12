"""Migration 011: practices and their first admin are created by the database owner only.

In AWS there is no superuser, so the one-off database task (step 7.6) runs this as the migration
role. The app can never create a practice. Dummy data only."""
import uuid

import pytest
from conftest import Result, _psql, as_user

pytestmark = pytest.mark.usefixtures("db")


def as_owner(sql):
    return Result(_psql(sql, user="migrator", check=False))


def as_id(user_id, sql):
    script = ("begin;\nset local role practice_app;\n"
              f"select set_config('app.user_id', '{user_id}', true) as _x \\gset\n{sql}\ncommit;\n")
    return Result(_psql(script, check=False))


def create(name="Practice D (dummy)", admin=None, email=None, display="First admin (dummy)"):
    admin = admin or str(uuid.uuid4())
    email = email or f"{admin[:8]}@example.test"
    r = as_owner(f"select create_practice('{name}', '{admin}', '{email}', '{display}');")
    return r, admin


def test_the_owner_creates_a_practice_whose_first_admin_can_manage_it():
    r, admin = create()
    assert r.ok, r.err
    org = r.out
    assert as_id(admin, f"select array_to_string(my_roles('{org}'), ',');").out == "admin"
    assert as_id(admin, "select name from organizations;").out == "Practice D (dummy)"
    assert as_id(admin, f"select display_name from practice_staff where org_id = '{org}';").out == "First admin (dummy)"
    # The new admin can then invite people in the app.
    new = str(uuid.uuid4())
    invited = as_id(admin, f"select invite_member('{org}','{new}','{new[:8]}@example.test','Invited (dummy)','{{practitioner}}');")
    assert invited.ok, invited.err
    # Recorded in the practice's audit log, which its admin can read (the owner cannot).
    assert as_id(admin, f"select action from audit_log where row_id = '{org}' and table_name = 'organizations';").out == "CREATE_PRACTICE"


def test_the_app_cannot_create_practices():
    r = as_user("a_admin", f"select create_practice('Sneaky (dummy)', '{uuid.uuid4()}', 'x@example.test', 'X');")
    assert not r.ok and "permission denied" in r.err
    r = as_user("a_admin", "insert into organizations(name) values ('Sneaky (dummy)');")
    assert not r.ok


def test_bad_details_are_refused():
    assert "practice name" in create(name="  ")[0].err
    assert "display name" in create(display=" ")[0].err
    assert "email address" in create(email="not-an-email")[0].err
    taken = create()[1]
    r, _ = create(email=f"{taken[:8]}@example.test")
    assert "belongs to another account" in r.err


def test_only_the_owner_registers_form_versions():
    r = as_user("a_admin", "insert into schema_versions(version, schema) values ('9.9-test', '{}');")
    assert not r.ok
    r = as_owner("insert into schema_versions(version, schema) values ('9.9-test', '{}') on conflict (version) do nothing;")
    assert r.ok, r.err
