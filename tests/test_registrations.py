"""Migration 014: practitioner registration. Dummy data only.

A practitioner verifies visits only while their registration has been checked by the platform owner
and has not expired. The practitioner or an admin enters it; nobody in a practice can mark it checked,
not even an admin who is also a practitioner."""
import pytest
from conftest import Result, _psql

pytestmark = pytest.mark.usefixtures("db")

ORG = "f0000000-0000-0000-0000-00000000000f"
OTHER = "a0000000-0000-0000-0000-00000000000a"   # practice A, from conftest
F = {
    "boss": ("f1000000-0000-0000-0000-000000000001", "admin,practitioner"),   # a doctor who is also the admin
    "doc": ("f1000000-0000-0000-0000-000000000002", "practitioner"),
    "visit": ("f1000000-0000-0000-0000-000000000003", "visiting_practitioner"),
    "entry": ("f1000000-0000-0000-0000-000000000004", "data_entry"),
    "admin": ("f1000000-0000-0000-0000-000000000005", "admin"),
}
A_ADMIN = "a1000000-0000-0000-0000-000000000001"
PATIENT = "f2000000-0000-0000-0000-000000000001"


@pytest.fixture(scope="module", autouse=True)
def practice_f(db):
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG}', 'Practice F (dummy, registration tests)');",
           f"insert into branches(org_id, name, is_main) values ('{ORG}', 'Main branch', true);",
           f"insert into patients(id, org_id, code) values ('{PATIENT}', '{ORG}', 'F-001');"]
    for name, (uid, roles) in F.items():
        sql.append(f"insert into users(id, email) values ('{uid}', 'f_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{uid}', '{ORG}', '{{{roles}}}');")
    _psql("\n".join(sql))


def as_user(name, sql):
    uid = F[name][0] if name in F else name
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


def as_owner(sql):
    return Result(_psql(sql, user="migrator", check=False))


def enter(by, who, number="MH-12345", until="2099-03-31", council="Maharashtra Council of Indian Medicine (dummy)"):
    uid = F[who][0]
    return as_user(by, f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until) "
                       f"values ('{ORG}', '{uid}', '{council}', '{number}', '{until}') "
                       f"on conflict (org_id, user_id) do update set council = excluded.council, "
                       f"registration_number = excluded.registration_number, valid_until = excluded.valid_until;")


def check(who, number="MH-12345", until="2099-03-31", note="Checked on the council website (dummy)"):
    return as_owner(f"select check_registration('{ORG}', '{F[who][0]}', '{number}', '{until}', '{note}');")


def new_draft(by="entry"):
    return ok(by, f"with v as (insert into visits(org_id, patient_id, visit_date, visit_type, schema_version, data) "
                  f"values ('{ORG}', '{PATIENT}', '2024-05-01', 'follow_up', '1.0', '{{}}') returning id) select id from v;")


def verify(who, vid):
    return as_user(who, f"update visits set status = 'verified' where id = '{vid}';")


def test_a_practitioner_without_a_checked_registration_cannot_verify():
    vid = new_draft()
    r = verify("doc", vid)
    assert not r.ok and "registration has been checked and is current" in r.err
    assert enter("doc", "doc", "MH-1").ok
    r = verify("doc", vid)
    assert not r.ok and "registration has been checked" in r.err
    assert ok("doc", f"select my_registration('{ORG}');") == "not_checked"


def test_once_the_owner_checks_it_they_can_verify():
    assert enter("doc", "doc", "mh  777 ").ok
    assert ok("doc", f"select registration_number from practitioner_registrations where user_id = '{F['doc'][0]}';") == "MH 777"
    r = check("doc", "MH 777")
    assert r.ok, r.err
    assert ok("doc", f"select my_registration('{ORG}');") == "checked"
    vid = new_draft()
    assert verify("doc", vid).ok
    assert ok("doc", f"select status from visits where id = '{vid}';") == "verified"


def test_the_owner_must_name_the_number_and_expiry_they_checked():
    assert enter("admin", "visit", "KA-9", "2098-01-01").ok
    r = check("visit", "KA-8", "2098-01-01")
    assert not r.ok and "No registration with that number" in r.err
    r = check("visit", "KA-9", "2097-01-01")
    assert not r.ok and "No registration with that number" in r.err
    assert check("visit", "KA-9", "2098-01-01").ok


def test_nobody_in_a_practice_can_mark_a_registration_checked():
    assert enter("boss", "boss", "MH-BOSS").ok
    # Not by setting the column, not even an admin who is also a practitioner, and not by the function.
    ok("boss", f"update practitioner_registrations set checked_at = now(), check_note = 'self' where user_id = '{F['boss'][0]}';")
    assert ok("boss", f"select checked_at is null, check_note is null from practitioner_registrations where user_id = '{F['boss'][0]}';") == "t|t"
    fails("boss", f"select check_registration('{ORG}', '{F['boss'][0]}', 'MH-BOSS', '2099-03-31', 'self');", "permission denied")
    # A checked date sent with a new row is dropped.
    assert ok("boss", f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until, checked_at) "
                      f"values ('{ORG}', '{F['admin'][0]}', 'x', 'y', '2099-01-01', now()) returning checked_at is null;") == "t"
    r = verify("boss", new_draft())
    assert not r.ok and "registration has been checked" in r.err


def test_changing_the_details_needs_a_new_check():
    assert enter("admin", "visit", "KA-55", "2098-01-01").ok
    assert check("visit", "KA-55", "2098-01-01").ok
    vid = new_draft()
    # Renaming the council to the same thing changes nothing.
    ok("visit", f"update practitioner_registrations set council = council where user_id = '{F['visit'][0]}';")
    assert ok("visit", f"select my_registration('{ORG}');") == "checked"
    ok("visit", f"update practitioner_registrations set valid_until = '2099-12-31' where user_id = '{F['visit'][0]}';")
    assert ok("visit", f"select my_registration('{ORG}');") == "not_checked"
    assert not verify("visit", vid).ok


def test_an_expired_registration_cannot_verify():
    assert enter("doc", "doc", "MH-OLD", "2020-01-01").ok
    assert check("doc", "MH-OLD", "2020-01-01").ok
    assert ok("doc", f"select my_registration('{ORG}');") == "expired"
    r = verify("doc", new_draft())
    assert not r.ok and "registration has been checked and is current" in r.err


def test_who_sees_and_enters_registrations():
    assert enter("doc", "doc", "MH-SEE").ok
    # The practitioner sees their own; admins see everyone's in the practice; data entry sees none.
    assert ok("doc", "select count(*) from practitioner_registrations;") == "1"
    assert int(ok("admin", "select count(*) from practitioner_registrations;")) >= 2
    assert ok("entry", "select count(*) from practitioner_registrations;") == "0"
    # A practitioner cannot enter someone else's; data entry cannot enter any.
    fails("doc", f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until) "
                 f"values ('{ORG}', '{F['visit'][0]}', 'x', 'y', '2099-01-01');", "row-level security")
    fails("entry", f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until) "
                   f"values ('{ORG}', '{F['entry'][0]}', 'x', 'y', '2099-01-01');", "row-level security")
    # Another practice's admin sees none of them and cannot add one here.
    assert as_user(A_ADMIN, f"select count(*) from practitioner_registrations where org_id = '{ORG}';").out == "0"
    assert not as_user(A_ADMIN, f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until) "
                                f"values ('{ORG}', '{F['doc'][0]}', 'x', 'y', '2099-01-01');").ok
    fails("admin", f"delete from practitioner_registrations where user_id = '{F['doc'][0]}';", "permission denied")


def test_a_registration_is_for_someone_in_the_practice():
    fails("admin", f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until) "
                   f"values ('{ORG}', '{A_ADMIN}', 'x', 'y', '2099-01-01');", "foreign key")


def test_details_are_checked_and_changes_are_audited():
    r = enter("admin", "boss", "   ")
    assert not r.ok and "registration number" in r.err
    r = enter("admin", "boss", "X", "1990-01-01")
    assert not r.ok and "valid until" in r.err
    assert enter("admin", "boss", "MH-AUD").ok
    rid = _psql(f"select id from practitioner_registrations where user_id = '{F['boss'][0]}';").stdout.strip()
    assert int(_psql(f"select count(*) from audit_log where table_name = 'practitioner_registrations' and row_id = '{rid}';").stdout) >= 1
