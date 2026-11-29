"""Phase 6 (migration 007): the access log, enforced by the database. Runs as the application role,
like the API. Dummy data only."""
import pytest
from conftest import ORG_A, ORG_B, PAT, USERS, VIS, as_user

pytestmark = pytest.mark.usefixtures("db")


def scalar(user, sql):
    r = as_user(user, sql)
    assert r.ok, r.err
    return r.out


def must_fail(user, sql, *needles):
    r = as_user(user, sql)
    assert not r.ok, f"expected an error but got: {r.out}"
    if needles:
        assert any(n in r.err for n in needles), r.err


def log(user, kind, org=ORG_A, patient="A1", obj="null", count="null"):
    pid = f"'{PAT[patient]}'" if patient else "null"
    return scalar(user, f"select log_access('{org}', '{kind}', {pid}, {obj}, {count});")


def test_anyone_in_the_practice_logs_their_own_views():
    log("a_entry", "patient")
    log("a_pract", "visit", obj=f"'{VIS['A_draft']}'")
    rows = scalar("a_admin", f"select user_id || '|' || kind from access_log where org_id='{ORG_A}' order by id desc limit 2;")
    assert rows.splitlines() == [f"{USERS['a_pract'][0]}|visit", f"{USERS['a_entry'][0]}|patient"]


def test_only_admins_read_the_log_and_only_their_own_practice():
    log("a_entry", "identity_search", patient=None, count="3")
    assert int(scalar("a_admin", "select count(*) from access_log;")) > 0
    for user in ("a_pract", "a_entry"):
        assert scalar(user, "select count(*) from access_log;") == "0"
    assert scalar("b_admin", f"select count(*) from access_log where org_id='{ORG_A}';") == "0"


def test_the_log_cannot_be_written_changed_or_deleted_by_the_app():
    must_fail("a_admin", f"insert into access_log(org_id, user_id, kind) values ('{ORG_A}','{USERS['a_admin'][0]}','patient');", "permission denied")
    must_fail("a_admin", "update access_log set kind='visit';", "permission denied")
    must_fail("a_admin", "delete from access_log;", "permission denied")


def test_nobody_can_log_in_another_practice_or_for_its_patients():
    must_fail("a_pract", f"select log_access('{ORG_B}', 'patient', '{PAT['B1']}', null, null);", "Only people in this practice")
    must_fail("a_pract", f"select log_access('{ORG_A}', 'patient', '{PAT['B1']}', null, null);", "foreign key")
    must_fail("nobody", f"select log_access('{ORG_A}', 'patient', null, null, null);", "Only people in this practice")
    must_fail("a_pract", f"select log_access('{ORG_A}', 'gossip', null, null, null);", "access_log_kind_check")


def test_the_log_records_the_signed_in_person_whatever_is_asked():
    # There is no way to pass a user id: it always comes from the signed-in session.
    log("a_entry", "scans")
    assert scalar("a_admin", "select user_id from access_log order by id desc limit 1;") == USERS["a_entry"][0]
