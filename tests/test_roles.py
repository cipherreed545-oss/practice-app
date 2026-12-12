"""Clinic suite step 1a (migration 012): more roles, and more than one role per person.

Practice D has one person per new role, plus an owner who is both admin and practitioner. What a person
may do is the union of their roles. Every test runs as the application role, like the API. Dummy data only."""
import pytest
from conftest import ORG_A, PAT, USERS, Result, _psql

ORG_D = "d0000000-0000-0000-0000-00000000000d"
D = {  # name -> (user id, roles)
    "owner": ("d1000000-0000-0000-0000-0000000000d1", "admin,practitioner"),
    "front": ("d1000000-0000-0000-0000-0000000000d2", "front_desk"),
    "ther": ("d1000000-0000-0000-0000-0000000000d3", "therapist"),
    "pharm": ("d1000000-0000-0000-0000-0000000000d4", "pharmacist"),
    "visit": ("d1000000-0000-0000-0000-0000000000d5", "visiting_practitioner"),
    "entry": ("d1000000-0000-0000-0000-0000000000d6", "data_entry"),
    "admin2": ("d1000000-0000-0000-0000-0000000000d7", "admin"),
}
D_PATIENT = "d2000000-0000-0000-0000-0000000000d1"
D_VISIT = "d3000000-0000-0000-0000-0000000000d1"
D_VISIT2 = "d3000000-0000-0000-0000-0000000000d2"
D_SCAN = "d4000000-0000-0000-0000-0000000000d1"


@pytest.fixture(scope="module", autouse=True)
def practice_d(db):
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG_D}', 'Practice D (dummy, roles tests)');",
           f"insert into branches(org_id, name, is_main) values ('{ORG_D}', 'Main branch', true);"]
    for name, (uid, roles) in D.items():
        sql.append(f"insert into users(id, email) values ('{uid}', 'd_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{uid}', '{ORG_D}', '{{{roles}}}');")
        sql.append(f"insert into practice_staff values ('{ORG_D}', '{uid}', 'd_{name} (dummy)');")
        if "practitioner" in roles:   # checked registrations, so they can verify (migration 014)
            sql.append(f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until, checked_at) "
                       f"values ('{ORG_D}', '{uid}', 'Dummy council', 'DUMMY-D-{name}', '2099-12-31', now());")
    sql += [
        f"insert into patients(id, org_id, code) values ('{D_PATIENT}', '{ORG_D}', 'D-001');",
        f"insert into patient_identity values ('{D_PATIENT}', '{ORG_D}', 'Dummy Person D1', '000', 'x');",
        f"insert into visits(id, org_id, patient_id, visit_date, visit_type, status, schema_version, data, branch_id) "
        f"select v.id, '{ORG_D}', '{D_PATIENT}', v.d, v.t, 'draft', '1.0', '{{}}', b.id from branches b, (values "
        f"('{D_VISIT}'::uuid, '2024-01-01'::date, 'first_visit'), ('{D_VISIT2}', '2024-02-01', 'follow_up')) v(id, d, t) "
        f"where b.org_id = '{ORG_D}' and b.is_main;",
        f"insert into visit_reviews(org_id, visit_id, action, note) values ('{ORG_D}', '{D_VISIT}', 'sent_back', 'Dummy note');",
        f"insert into scans(id, org_id, patient_id, object_key, content_type, byte_size, sha256, width, height, page_number) "
        f"values ('{D_SCAN}', '{ORG_D}', '{D_PATIENT}', 'org/{ORG_D}/patient/{D_PATIENT}/{D_SCAN}.png', 'image/png', 1, "
        f"'{'0' * 64}', 1, 1, 1);",
        f"insert into formulary(org_id, name) values ('{ORG_D}', 'Dummy medicine D');",
    ]
    _psql("\n".join(sql))


def run(name, sql):
    uid = D[name][0] if name in D else USERS[name][0]
    script = ("begin;\nset local role practice_app;\n"
              f"select set_config('app.user_id', '{uid}', true) as _x \\gset\n{sql}\ncommit;\n")
    return Result(_psql(script, check=False))


def scalar(name, sql):
    r = run(name, sql)
    assert r.ok, r.err
    return r.out


def fails(name, sql, needle=None):
    r = run(name, sql)
    assert not r.ok, f"{name} was allowed: {sql}"
    if needle:
        assert needle in r.err, r.err


def count(name, table):
    return int(scalar(name, f"select count(*) from {table} where org_id = '{ORG_D}';"))


def test_existing_people_keep_their_one_role():
    rows = _psql("select array_to_string(roles, ',') from memberships "
                 f"where user_id in ('{USERS['a_admin'][0]}', '{USERS['a_pract'][0]}', '{USERS['a_entry'][0]}') "
                 "order by user_id;").stdout.split()
    assert rows == ["admin", "practitioner", "data_entry"]


def test_my_roles_lists_every_role_and_nothing_elsewhere():
    assert scalar("owner", f"select array_to_string(my_roles('{ORG_D}'), ',');") == "admin,practitioner"
    assert scalar("owner", f"select array_to_string(my_roles('{ORG_A}'), ',');") == ""
    assert scalar("owner", f"select has_role('{ORG_D}', 'practitioner', 'pharmacist');") == "t"
    assert scalar("ther", f"select has_role('{ORG_D}', 'practitioner', 'pharmacist');") == "f"


@pytest.mark.parametrize("roles,why", [
    ("{}", "no role"),
    ("{admin,admin}", "a role twice"),
    ("{owner}", "unknown role"),
    ("{admin,NULL}", "an empty role"),
])
def test_role_sets_are_checked(roles, why):
    fails("owner", f"select set_member_roles('{ORG_D}', '{D['entry'][0]}', '{roles}');", "Choose one or more roles")


def test_the_table_refuses_bad_role_sets_too():
    r = Result(_psql(f"update memberships set roles = '{{admin,admin}}' where user_id = '{D['entry'][0]}';", check=False))
    assert not r.ok and "memberships_roles_valid" in r.err, r.err


def test_owner_who_is_admin_and_practitioner_can_do_both():
    assert "d_front@example.test" in scalar("owner", f"select email from list_members('{ORG_D}');")
    scalar("owner", f"update visits set status = 'verified' where id = '{D_VISIT2}';")
    assert scalar("owner", f"select verified_by from visits where id = '{D_VISIT2}';") == D["owner"][0]
    assert int(scalar("owner", f"select count(*) from access_log where org_id = '{ORG_D}';")) >= 0


def test_front_desk_sees_patients_and_identity_but_no_clinical_records():
    assert count("front", "patients") >= 1
    assert count("front", "patient_identity") >= 1
    for t in ("visits", "scans", "visit_reviews", "audit_log", "access_log"):
        assert count("front", t) == 0, t
    scalar("front", f"insert into patients(org_id, code) values ('{ORG_D}', 'D-FD1');")
    pid = _psql(f"select id from patients where org_id = '{ORG_D}' and code = 'D-FD1';").stdout.strip()
    scalar("front", f"insert into patient_identity(patient_id, org_id, full_name) values ('{pid}', '{ORG_D}', 'Dummy Front Desk');")
    fails("front", f"insert into visits(org_id, patient_id, visit_date, visit_type, schema_version, data) "
                   f"values ('{ORG_D}', '{D_PATIENT}', '2024-03-01', 'follow_up', '1.0', '{{}}');")
    fails("front", f"insert into patient_consents(org_id, patient_id, purpose, status, given_by, notice_version) "
                   f"values ('{ORG_D}', '{D_PATIENT}', 'care_record', 'given', 'patient', 'n1');")
    fails("front", f"select list_members('{ORG_D}');", "Only an admin")


@pytest.mark.parametrize("who", ["ther", "pharm"])
def test_therapist_and_pharmacist_see_patient_codes_staff_and_medicines_only(who):
    assert count(who, "patients") >= 1
    assert count(who, "practice_staff") == len(D)
    assert count(who, "formulary") == 1
    for t in ("patient_identity", "visits", "scans", "visit_reviews", "audit_log", "access_log"):
        assert count(who, t) == 0, t
    fails(who, f"insert into patients(org_id, code) values ('{ORG_D}', 'D-{who}1');")
    fails(who, f"insert into formulary(org_id, name) values ('{ORG_D}', 'Not allowed {who}');")
    # Row-level security hides identity rows from them, so an update changes nothing.
    assert scalar(who, f"update patient_identity set phone = '1' where patient_id = '{D_PATIENT}' returning 1;") == ""


def test_visiting_practitioner_works_clinically_but_does_not_manage_medicines():
    assert count("visit", "visits") >= 1
    assert count("visit", "patient_identity") >= 1
    scalar("visit", f"update visits set status = 'verified' where id = '{D_VISIT}';")
    scalar("visit", f"insert into patient_consents(org_id, patient_id, purpose, status, given_by, notice_version) "
                    f"values ('{ORG_D}', '{D_PATIENT}', 'care_record', 'given', 'patient', 'n1');")
    fails("visit", f"insert into formulary(org_id, name) values ('{ORG_D}', 'Not allowed visiting');")


def test_data_entry_still_cannot_read_identity_or_verify():
    assert count("entry", "patient_identity") == 0
    assert count("entry", "visits") >= 1
    scalar("entry", f"insert into visits(id, org_id, patient_id, visit_date, visit_type, schema_version, data) "
                    f"values ('d3000000-0000-0000-0000-0000000000e1', '{ORG_D}', '{D_PATIENT}', '2024-03-02', 'follow_up', '1.0', '{{}}');")
    fails("entry", "update visits set status = 'verified' where id = 'd3000000-0000-0000-0000-0000000000e1';", "Only a practitioner")


@pytest.mark.parametrize("who", list(D))
def test_nobody_in_practice_d_sees_practice_a(who):
    for t in ("patients", "patient_identity", "visits", "scans", "patient_consents", "formulary", "practice_staff"):
        assert int(scalar(who, f"select count(*) from {t} where org_id = '{ORG_A}';")) == 0, t
    fails(who, f"insert into patients(org_id, code) values ('{ORG_A}', 'X-{who}');")


def test_practice_a_sees_nothing_of_practice_d():
    for who in ("a_admin", "a_pract", "a_entry"):
        for t in ("patients", "patient_identity", "visits", "scans", "memberships", "practice_staff"):
            assert int(scalar(who, f"select count(*) from {t} where org_id = '{ORG_D}';")) == 0, (who, t)


def test_the_last_admin_keeps_admin_even_with_other_roles():
    # Two admins: the owner may drop admin and stay a practitioner; then admin2 is the last admin.
    scalar("admin2", f"select set_member_roles('{ORG_D}', '{D['owner'][0]}', '{{practitioner}}');")
    fails("admin2", f"select set_member_roles('{ORG_D}', '{D['admin2'][0]}', '{{practitioner,front_desk}}');", "at least one admin")
    scalar("admin2", f"select set_member_roles('{ORG_D}', '{D['owner'][0]}', '{{admin,practitioner}}');")
    assert scalar("owner", f"select array_to_string(my_roles('{ORG_D}'), ',');") == "admin,practitioner"


def test_role_changes_are_in_the_audit_log():
    scalar("owner", f"select set_member_roles('{ORG_D}', '{D['ther'][0]}', '{{therapist,front_desk}}');")
    assert scalar("ther", f"select count(*) from patient_identity where org_id = '{ORG_D}';") != "0"
    scalar("owner", f"select set_member_roles('{ORG_D}', '{D['ther'][0]}', '{{therapist}}');")
    actions = scalar("owner", f"select string_agg(action, ' ' order by id) from audit_log "
                              f"where org_id = '{ORG_D}' and row_id = '{D['ther'][0]}';")
    assert "ROLES:therapist,front_desk" in actions and actions.endswith("ROLES:therapist")


def test_any_member_can_be_logged_viewing_but_not_an_outsider():
    scalar("ther", f"select log_access('{ORG_D}', 'patient', '{D_PATIENT}', null, null);")
    fails("a_admin", f"select log_access('{ORG_D}', 'patient', '{D_PATIENT}', null, null);", "Only people in this practice")


def test_no_rule_or_function_still_uses_the_single_role():
    assert _psql("select count(*) from pg_policies where coalesce(qual, '') || coalesce(with_check, '') ~ 'my_role\\(';").stdout.strip() == "0"
    leftover = _psql("select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
                     "where n.nspname = 'public' and p.prokind = 'f' and pg_get_functiondef(p.oid) ~ 'my_role\\(|\\.role\\b';").stdout.split()
    assert leftover == [], leftover
