"""Phase 5 (migration 006): managing people, the medicine list and identity details, enforced by the
database. Every test runs as the application role, like the API. Dummy data only."""
import uuid

import pytest
from conftest import ORG_A, ORG_B, PAT, USERS, Result, _psql, as_user

# The people tests use their own practice C, so the people and visits they add cannot change what
# the other test files count in practices A and B.
ORG_C = "c0000000-0000-0000-0000-00000000000c"
C_ADMIN = "c1000000-0000-0000-0000-0000000000c1"
C_PRACT = "c1000000-0000-0000-0000-0000000000c2"
C_PATIENT = "c2000000-0000-0000-0000-0000000000c1"


@pytest.fixture(scope="module", autouse=True)
def practice_c(db):
    _psql("set session_replication_role = replica;\n"
          f"insert into organizations(id, name) values ('{ORG_C}', 'Practice C (dummy, admin tests)');\n"
          f"insert into branches(org_id, name, is_main) values ('{ORG_C}', 'Main branch', true);\n"
          f"insert into users(id, email) values ('{C_ADMIN}', 'c_admin@example.test'), ('{C_PRACT}', 'c_pract@example.test');\n"
          f"insert into memberships(user_id, org_id, roles) values ('{C_ADMIN}', '{ORG_C}', '{{admin}}'), ('{C_PRACT}', '{ORG_C}', '{{practitioner}}');\n"
          f"insert into practice_staff values ('{ORG_C}', '{C_ADMIN}', 'c_admin (dummy)'), ('{ORG_C}', '{C_PRACT}', 'c_pract (dummy)');\n"
          f"insert into patients(id, org_id, code) values ('{C_PATIENT}', '{ORG_C}', 'C001');\n")


def as_id(user_id, sql):
    """Run SQL as the application role for any user id (for people invited during a test)."""
    script = ("begin;\nset local role practice_app;\n"
              f"select set_config('app.user_id', '{user_id}', true) as _x \\gset\n{sql}\ncommit;\n")
    return Result(_psql(script, check=False))


def scalar(user, sql):
    r = as_user(user, sql)
    assert r.ok, r.err
    return r.out


def must_fail(user, sql, *needles):
    r = as_user(user, sql)
    assert not r.ok, f"expected an error but got: {r.out}"
    if needles:
        assert any(n in r.err for n in needles), r.err
    return r


def uid(name):
    return USERS[name][0]


def c_admin(sql):
    r = as_id(C_ADMIN, sql)
    assert r.ok, r.err
    return r.out


def c_fail(sql, needle, user=C_ADMIN):
    r = as_id(user, sql)
    assert not r.ok, f"expected an error but got: {r.out}"
    assert needle in r.err, r.err


def invite(role="practitioner", name="New person (dummy)", org=ORG_C):
    new = str(uuid.uuid4())
    c_admin(f"select invite_member('{org}','{new}','{new[:8]}@example.test','{name}','{{{role}}}');")
    return new


def members(org=ORG_C):
    rows = c_admin(f"select user_id || ':' || array_to_string(roles, ',') || ':' || status from list_members('{org}');")
    return {r.split(":")[0]: r.split(":", 1)[1] for r in rows.splitlines()}


# ---- inviting --------------------------------------------------------------------------------

def test_an_admin_invites_someone_who_can_then_use_the_practice():
    new = invite(role="data_entry", name="Invited entry (dummy)")
    assert members()[new] == "data_entry:active"
    assert as_id(new, f"select count(*) from patients where org_id='{ORG_C}';").out == "1"
    assert as_id(new, f"select count(*) from patients where org_id in ('{ORG_A}','{ORG_B}');").out == "0"
    assert as_id(C_PRACT, f"select display_name from practice_staff where user_id='{new}';").out == "Invited entry (dummy)"
    assert c_admin(f"select action from audit_log where row_id='{new}';") == "INVITE:data_entry"


@pytest.mark.parametrize("who", ["a_pract", "a_entry"])
def test_only_admins_invite(who):
    must_fail(who, f"select invite_member('{ORG_A}','{uuid.uuid4()}','x@example.test','X','{{admin}}');",
              "Only an admin of this practice can manage people")
    c_fail(f"select invite_member('{ORG_C}','{uuid.uuid4()}','x@example.test','X','{{admin}}');", "Only an admin", user=C_PRACT)


def test_an_admin_cannot_manage_another_practice():
    for sql in (f"select invite_member('{ORG_B}','{uuid.uuid4()}','y@example.test','Y','{{admin}}');",
                f"select list_members('{ORG_B}');",
                f"select set_member_roles('{ORG_B}','{uid('b_entry')}','{{admin}}');",
                f"select remove_member('{ORG_B}','{uid('b_pract')}');",
                f"select set_display_name('{ORG_B}','{uid('b_pract')}','X');"):
        must_fail("a_admin", sql, "Only an admin of this practice")
    assert scalar("b_admin", f"select array_to_string(roles, ',') || status from list_members('{ORG_B}') where user_id='{uid('b_pract')}';") == "practitioneractive"


def test_invites_are_checked():
    c_fail(f"select invite_member('{ORG_C}','{uuid.uuid4()}','not-an-email','X','{{admin}}');", "email address")
    c_fail(f"select invite_member('{ORG_C}','{uuid.uuid4()}','z@example.test','  ','{{admin}}');", "display name")
    c_fail(f"select invite_member('{ORG_C}','{uuid.uuid4()}','z@example.test','Z','{{owner}}');", "Choose one or more roles")
    c_fail(f"select invite_member('{ORG_C}','{uuid.uuid4()}','c_pract@example.test','Z','{{admin}}');", "belongs to another account")
    c_fail(f"select invite_member('{ORG_C}','{C_PRACT}','c_pract@example.test','Z','{{admin}}');", "already in the practice")
    assert members()[C_PRACT] == "practitioner:active"


def test_one_person_can_belong_to_two_practices():
    new = invite()
    scalar("b_admin", f"select invite_member('{ORG_B}','{new}','{new[:8]}@example.test','Also in B (dummy)','{{data_entry}}');")
    assert as_id(new, "select count(*) from organizations;").out == "2"
    scalar("b_admin", f"select remove_member('{ORG_B}','{new}');")   # leave practice B as it was


# ---- roles and removing -------------------------------------------------------------------------

def test_an_admin_changes_a_role():
    new = invite(role="data_entry")
    c_admin(f"select set_member_roles('{ORG_C}','{new}','{{practitioner}}');")
    assert members()[new] == "practitioner:active"
    assert as_id(new, f"select array_to_string(my_roles('{ORG_C}'), ',');").out == "practitioner"


def test_the_last_admin_cannot_be_demoted_or_removed():
    must_fail("a_admin", f"select set_member_roles('{ORG_A}','{uid('a_admin')}','{{practitioner}}');", "at least one admin")
    must_fail("a_admin", f"select remove_member('{ORG_A}','{uid('a_admin')}');", "at least one admin")
    c_fail(f"select remove_member('{ORG_C}','{C_ADMIN}');", "at least one admin")
    # With a second admin, one may step down.
    second = invite(role="admin", name="Second admin (dummy)")
    r = as_id(second, f"select set_member_roles('{ORG_C}','{second}','{{practitioner}}');")
    assert r.ok, r.err
    assert members()[second] == "practitioner:active"
    assert members()[C_ADMIN] == "admin:active"


def test_a_removed_person_loses_access_but_keeps_their_name_on_history():
    gone = invite(role="data_entry", name="Leaver (dummy)")
    vid = as_id(gone, f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data) "
                      f"values ('{ORG_C}','{C_PATIENT}','2024-11-11','follow_up','2.0','{{}}') returning id;").out
    c_admin(f"select remove_member('{ORG_C}','{gone}');")
    assert members()[gone] == "data_entry:removed"
    for sql in ("select count(*) from patients;", "select count(*) from organizations;", "select count(*) from visits;",
                "select count(*) from practice_staff;"):
        assert as_id(gone, sql).out == "0", sql
    assert not as_id(gone, f"insert into patients(org_id, code) values ('{ORG_C}', 'GONE1');").ok
    assert as_id(C_PRACT, f"select entered_by from visits where id='{vid}';").out == gone
    assert as_id(C_PRACT, f"select display_name from practice_staff where user_id='{gone}';").out == "Leaver (dummy)"
    assert c_admin(f"select string_agg(action, ',' order by id) from audit_log where row_id='{gone}';") == "INVITE:data_entry,REMOVE"


def test_a_removed_person_can_be_invited_back():
    back = invite(role="data_entry")
    c_admin(f"select remove_member('{ORG_C}','{back}');")
    c_admin(f"select invite_member('{ORG_C}','{back}','{back[:8]}@example.test','Returner (dummy)','{{practitioner}}');")
    assert members()[back] == "practitioner:active"


def test_admins_rename_people():
    new = invite()
    c_admin(f"select set_display_name('{ORG_C}','{new}','Dr Renamed (dummy)');")
    assert as_id(C_PRACT, f"select display_name from practice_staff where user_id='{new}';").out == "Dr Renamed (dummy)"
    c_fail(f"select set_display_name('{ORG_C}','{new}','X');", "Only an admin", user=C_PRACT)


def test_the_app_cannot_write_people_tables_directly():
    for sql in (f"update memberships set roles='{{admin}}' where user_id='{uid('a_entry')}';",
                f"insert into memberships(user_id, org_id, roles) values ('{uid('b_entry')}','{ORG_A}','{{admin}}');",
                f"update users set email='x@example.test' where id='{uid('a_admin')}';",
                f"insert into users(id, email) values ('{uuid.uuid4()}','q@example.test');",
                f"update practice_staff set display_name='x' where org_id='{ORG_A}';"):
        must_fail("a_admin", sql, "permission denied")


def test_list_members_shows_emails_to_admins_of_that_practice_only():
    rows = scalar("a_admin", f"select email from list_members('{ORG_A}');")
    assert "a_entry@example.test" in rows and "b_entry@example.test" not in rows
    must_fail("a_pract", f"select list_members('{ORG_A}');", "Only an admin")
    assert scalar("a_pract", "select count(*) from users;") == "1"   # emails stay private otherwise


def test_admin_helpers_cannot_be_called_directly():
    must_fail("a_admin", f"select keep_an_admin('{ORG_A}','{uid('a_admin')}');", "permission denied")
    must_fail("a_admin", f"select log_people('{ORG_A}','{uid('a_admin')}','FAKE');", "permission denied")


# ---- medicine list ----------------------------------------------------------------------------

def test_medicines_are_managed_by_admins_and_practitioners_and_retired_not_deleted():
    scalar("a_pract", f"insert into formulary(org_id, name) values ('{ORG_A}','Dummy churna (test)');")
    must_fail("a_entry", f"insert into formulary(org_id, name) values ('{ORG_A}','Dummy vati (test)');", "row-level security")
    scalar("a_admin", f"update formulary set active=false where org_id='{ORG_A}' and name='Dummy churna (test)';")
    assert scalar("a_entry", f"select active from formulary where name='Dummy churna (test)';") == "f"
    must_fail("a_admin", f"delete from formulary where org_id='{ORG_A}';", "permission denied")
    assert scalar("b_pract", f"select count(*) from formulary where org_id='{ORG_A}';") == "0"
    must_fail("a_pract", f"insert into formulary(org_id, name) values ('{ORG_B}','Into B (test)');", "row-level security")


# ---- identity details -------------------------------------------------------------------------

def test_identity_details_stay_with_their_patient_and_practice():
    scalar("a_pract", f"update patient_identity set patient_id='{PAT['A2']}', org_id='{ORG_B}', phone='DUMMY-2' where patient_id='{PAT['A1']}';")
    assert scalar("a_pract", f"select org_id || '|' || phone from patient_identity where patient_id='{PAT['A1']}';") == f"{ORG_A}|DUMMY-2"
    assert scalar("a_entry", "select count(*) from patient_identity;") == "0"


# ---- audit of identity details and medicines (008) ----------------------------------------------

def test_identity_changes_are_audited_with_who_and_which_patient():
    scalar("a_pract", f"update patient_identity set address='Dummy road 2' where patient_id='{PAT['A1']}';")
    row = scalar("a_admin", f"select user_id || '|' || action from audit_log where table_name='patient_identity' "
                            f"and row_id='{PAT['A1']}' order by id desc limit 1;")
    assert row == f"{uid('a_pract')}|UPDATE"


def test_medicine_list_changes_are_audited():
    scalar("a_pract", f"insert into formulary(org_id, name) values ('{ORG_A}','Dummy audited medicine (test)');")
    assert scalar("a_admin", f"select user_id || '|' || action from audit_log where table_name='formulary' order by id desc limit 1;") \
        == f"{uid('a_pract')}|INSERT"
    assert scalar("b_admin", "select count(*) from audit_log where table_name='formulary';") == "0"


# ---- sign-in accounts after removal (migration 010, security review F17) -------------------------

def test_a_removed_one_practice_person_no_longer_needs_their_sign_in():
    gone = invite(role="data_entry", name="Leaver 010 (dummy)")
    c_admin(f"select remove_member('{ORG_C}','{gone}');")
    assert c_admin(f"select signin_still_needed('{ORG_C}','{gone}');") == "f"


def test_someone_still_active_in_another_practice_keeps_it():
    both = invite(name="Two practices 010 (dummy)")
    scalar("b_admin", f"select invite_member('{ORG_B}','{both}','{both[:8]}@example.test','Also in B (dummy)','{{data_entry}}');")
    c_admin(f"select remove_member('{ORG_C}','{both}');")
    assert c_admin(f"select signin_still_needed('{ORG_C}','{both}');") == "t"
    # Once B removes them too, nothing needs the account.
    scalar("b_admin", f"select remove_member('{ORG_B}','{both}');")
    assert scalar("b_admin", f"select signin_still_needed('{ORG_B}','{both}');") == "f"


def test_only_an_admin_of_the_removing_practice_may_ask_and_only_about_removed_people():
    gone = invite(role="data_entry", name="Leaver 010b (dummy)")
    # Still active: refused, so the function cannot be used to look people up.
    c_fail(f"select signin_still_needed('{ORG_C}','{gone}');", "Only someone removed from this practice")
    c_admin(f"select remove_member('{ORG_C}','{gone}');")
    # Not an admin of C.
    c_fail(f"select signin_still_needed('{ORG_C}','{gone}');", "Only an admin", user=C_PRACT)
    # Practice B's admin asking about C's person: refused, under B's name or C's.
    must_fail("b_admin", f"select signin_still_needed('{ORG_B}','{gone}');", "Only someone removed")
    must_fail("b_admin", f"select signin_still_needed('{ORG_C}','{gone}');", "Only an admin")
    # Nobody may ask about someone never in their practice.
    must_fail("a_admin", f"select signin_still_needed('{ORG_A}','{uid('b_entry')}');", "Only someone removed")
