"""Migration 022: dispensing from verified prescriptions. Dummy data only.

Dispensing takes stock from the branch's usable batches, the one that expires first first, and records
each batch used against the visit and the prescription row. Expired stock is never dispensed, only a
verified prescription can be dispensed, every movement is in the audit log, and pharmacists see the
prescription rows but not the rest of the visit or the patient's identity."""
import json

import pytest
from conftest import Result, _psql

pytestmark = pytest.mark.usefixtures("db")

# Practice D, made here so nothing in it changes what other test files count.
ORG = "3e000000-0000-0000-0000-00000000003e"
F = {"admin": "3e100000-0000-0000-0000-000000000001", "pharm": "3e100000-0000-0000-0000-000000000002",
     "pract": "3e100000-0000-0000-0000-000000000003", "entry": "3e100000-0000-0000-0000-000000000004",
     "front": "3e100000-0000-0000-0000-000000000005", "therapist": "3e100000-0000-0000-0000-000000000006",
     "b_admin": "b1000000-0000-0000-0000-000000000001"}
ROLES = {"admin": "admin", "pharm": "pharmacist", "pract": "practitioner", "entry": "data_entry",
         "front": "front_desk", "therapist": "therapist"}
MAIN = "3e600000-0000-0000-0000-000000000001"
SECOND = "3e600000-0000-0000-0000-000000000002"
CLOSED = "3e600000-0000-0000-0000-000000000003"
MED = {"vati": "3e700000-0000-0000-0000-000000000001", "churna": "3e700000-0000-0000-0000-000000000002"}
PATIENT = "3e800000-0000-0000-0000-000000000001"
VISIT = {"ver": "3e900000-0000-0000-0000-000000000001", "draft": "3e900000-0000-0000-0000-000000000002",
         "second": "3e900000-0000-0000-0000-000000000003"}
ITEMS = [
    {"medicine": "Dummy  VATI", "form": "vati_tablet", "dose": "1 tab", "frequency": "twice_daily", "days": 15},
    {"medicine": "Dummy churna", "form": "churna", "dose": "3 g", "frequency": "once_daily", "days": 10},
    {"medicine": "Not in the list (dummy)", "form": "other", "dose": None},
]
DATA = {"complaints": {"chief": ["Secret complaint (dummy)"]}, "prescription": {"items": ITEMS}}


def jq(o):
    return json.dumps(o).replace("'", "''")


@pytest.fixture(scope="module", autouse=True)
def practice_d(db):
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG}', 'Practice D (dummy, dispensing tests)');",
           f"insert into branches(id, org_id, name, is_main) values ('{MAIN}', '{ORG}', 'Main branch', true),"
           f"('{SECOND}', '{ORG}', 'Second branch', false);",
           f"insert into branches(id, org_id, name, is_main, status) values ('{CLOSED}', '{ORG}', 'Old branch', false, 'closed');",
           f"insert into formulary(id, org_id, name) values ('{MED['vati']}', '{ORG}', 'Dummy vati'),"
           f"('{MED['churna']}', '{ORG}', 'Dummy churna');",
           f"insert into patients(id, org_id, code) values ('{PATIENT}', '{ORG}', 'D-001');",
           f"insert into patient_identity values ('{PATIENT}', '{ORG}', 'Dummy Person D1', '000', 'x');"]
    for k, st, br, day in (("ver", "verified", MAIN, "2026-12-01"), ("draft", "draft", MAIN, "2026-12-02"),
                           ("second", "verified", SECOND, "2026-11-20")):
        sql.append(f"insert into visits(id, org_id, patient_id, visit_date, visit_type, status, schema_version, data, branch_id) "
                   f"values ('{VISIT[k]}', '{ORG}', '{PATIENT}', '{day}', 'follow_up', '{st}', '1.0', '{jq(DATA)}', '{br}');")
    for name, role in ROLES.items():
        sql.append(f"insert into users(id, email) values ('{F[name]}', 'dispensing_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{F[name]}', '{ORG}', '{{{role}}}');")
    _psql("\n".join(sql))
    # Stock at the main branch: vati in three batches (one expired), churna in one.
    for batch, qty, expires, med, unit in (("V-OLD", 50, "2020-01-31", "vati", "tablet"),
                                           ("V-LATE", 100, "2031-06-30", "vati", "tablet"),
                                           ("V-EARLY", 10, "2029-01-31", "vati", "tablet"),
                                           ("C-1", 500, "2030-01-31", "churna", "g")):
        ok("pharm", f"select receive_stock('{ORG}', '{MAIN}', '{MED[med]}', '{batch}', '{expires}', '{unit}', {qty});")


def as_user(name, sql):
    script = ("begin;\nset local role practice_app;\n"
              f"select set_config('app.user_id', '{F[name]}', true) as _x \\gset\n{sql}\ncommit;\n")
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


def batch(no, branch=MAIN):
    return _psql(f"select id from stock_batches where org_id = '{ORG}' and branch_id = '{branch}' and batch_no = '{no}';").stdout.strip()


def on_hand(no, branch=MAIN):
    return int(_psql(f"select batch_on_hand('{batch(no, branch)}');").stdout)


def dispense(visit, item, qty, branch=MAIN):
    return f"select batch_id, quantity from dispense('{ORG}', '{VISIT[visit]}', {item}, '{branch}', {qty});"


def test_dispensing_takes_the_batch_that_expires_first_and_never_expired_stock():
    before = {b: on_hand(b) for b in ("V-OLD", "V-EARLY", "V-LATE")}
    out = ok("pharm", dispense("ver", 0, 15))
    assert out.splitlines() == [f"{batch('V-EARLY')}|10", f"{batch('V-LATE')}|5"]
    assert on_hand("V-OLD") == before["V-OLD"]
    assert on_hand("V-EARLY") == before["V-EARLY"] - 10
    assert on_hand("V-LATE") == before["V-LATE"] - 5
    rows = _psql(f"select kind, quantity, visit_id, prescription_item, created_by from stock_movements "
                 f"where visit_id = '{VISIT['ver']}' order by quantity;").stdout.splitlines()
    assert rows == [f"dispensed|-10|{VISIT['ver']}|0|{F['pharm']}", f"dispensed|-5|{VISIT['ver']}|0|{F['pharm']}"]


def test_expired_stock_cannot_be_dispensed_even_by_hand():
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, visit_id, prescription_item) values "
                   f"('{ORG}', '{batch('V-OLD')}', 'dispensed', -1, '{VISIT['ver']}', 0);", "expired stock cannot be dispensed")


def test_dispensing_more_than_the_usable_stock_is_refused_without_touching_any_batch():
    left = on_hand("V-LATE") + on_hand("V-EARLY")
    fails("pharm", dispense("ver", 0, left + 1), "Not enough usable stock")
    assert on_hand("V-LATE") + on_hand("V-EARLY") == left


def test_only_a_verified_prescription_row_that_exists_can_be_dispensed():
    fails("pharm", dispense("draft", 0, 1), "Only a verified prescription")
    fails("pharm", dispense("ver", 7, 1), "not on the visit")
    fails("pharm", dispense("ver", 2, 1), "not in the practice's medicine list")
    fails("pharm", dispense("ver", 0, 0), "more than 0")


def test_a_batch_of_another_medicine_cannot_be_given_for_a_row():
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, visit_id, prescription_item) values "
                   f"('{ORG}', '{batch('C-1')}', 'dispensed', -1, '{VISIT['ver']}', 0);", "not the medicine on the prescription row")


def test_dispensing_happens_at_an_open_branch_with_its_own_stock():
    fails("pharm", dispense("ver", 0, 1, branch=CLOSED), "open branch")
    fails("pharm", dispense("ver", 0, 1, branch=SECOND), "Not enough usable stock")


def test_who_may_dispense():
    ok("pract", dispense("ver", 1, 3))
    ok("admin", dispense("ver", 1, 2))
    for who in ("entry", "front", "therapist"):
        fails(who, dispense("ver", 1, 1), "Only admins, pharmacists and practitioners")
    fails("b_admin", dispense("ver", 1, 1))


def test_a_mistake_is_put_right_by_returning_stock_to_the_same_batch():
    ok("pharm", dispense("ver", 1, 20))
    c1 = batch("C-1")
    given = -int(_psql(f"select sum(quantity) from stock_movements where visit_id = '{VISIT['ver']}' "
                       f"and prescription_item = 1 and batch_id = '{c1}';").stdout)
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, visit_id, prescription_item) values "
                   f"('{ORG}', '{c1}', 'returned', {given + 1}, '{VISIT['ver']}', 1);", "were dispensed for this prescription row")
    before = on_hand("C-1")
    ok("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, visit_id, prescription_item, note) values "
                f"('{ORG}', '{c1}', 'returned', 5, '{VISIT['ver']}', 1, 'Patient had some at home');")
    assert on_hand("C-1") == before + 5
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, visit_id, prescription_item) values "
                   f"('{ORG}', '{batch('V-LATE')}', 'returned', 1, '{VISIT['ver']}', 1);", "were dispensed for this prescription row")


def test_every_dispensing_movement_is_in_the_audit_log():
    ok("pharm", dispense("ver", 1, 1))
    missing = _psql(f"select count(*) from stock_movements m where m.visit_id is not null and m.org_id = '{ORG}' "
                    f"and not exists (select 1 from audit_log a where a.table_name = 'stock_movements' "
                    f"and a.row_id = m.id and a.action = 'INSERT' and a.user_id = m.created_by);").stdout.strip()
    assert missing == "0"


def test_dispensing_movements_cannot_be_changed_or_removed():
    m = _psql(f"select id from stock_movements where kind = 'dispensed' and org_id = '{ORG}' limit 1;").stdout.strip()
    for who in ("pharm", "admin"):
        fails(who, f"update stock_movements set quantity = -1 where id = '{m}';", "permission denied")
        fails(who, f"delete from stock_movements where id = '{m}';", "permission denied")


def test_pharmacists_see_prescription_rows_but_not_the_visit_or_identity():
    rows = ok("pharm", f"select visit_id, patient_code, item, medicine, dose, medicine_id is not null, dispensed "
                       f"from prescriptions_to_dispense('{ORG}', '{VISIT['ver']}');").splitlines()
    assert rows[0].startswith(f"{VISIT['ver']}|D-001|0|Dummy  VATI|1 tab|t|")
    assert rows[0].endswith("|15")
    assert rows[2] == f"{VISIT['ver']}|D-001|2|Not in the list (dummy)||f|0"
    every = ok("pharm", f"select distinct visit_id from prescriptions_to_dispense('{ORG}');").splitlines()
    assert VISIT["draft"] not in every and VISIT["ver"] in every and VISIT["second"] in every
    assert ok("pharm", f"select distinct visit_id from prescriptions_to_dispense('{ORG}', p_branch => '{SECOND}');") == VISIT["second"]
    assert ok("pharm", "select count(*) from visits;") == "0"
    assert ok("pharm", "select count(*) from patient_identity;") == "0"
    out = ok("pharm", f"select * from prescriptions_to_dispense('{ORG}', '{VISIT['ver']}');")
    assert "Secret complaint" not in out and "Dummy Person" not in out


def test_other_roles_and_other_practices_cannot_read_prescriptions_this_way():
    for who in ("entry", "front", "therapist", "b_admin"):
        fails(who, f"select * from prescriptions_to_dispense('{ORG}');", "Only admins, pharmacists and practitioners")
        fails(who, f"select * from prescription_line('{ORG}', '{VISIT['ver']}', 0);", "Only admins, pharmacists and practitioners")


def test_access_log_takes_prescription_reads_and_keeps_the_other_kinds():
    ok("pharm", f"select log_access('{ORG}', 'prescriptions', null, null, 3);")
    ok("pharm", f"select log_access('{ORG}', 'visit', null, null, 1);")
    fails("pharm", f"select log_access('{ORG}', 'not_a_kind', null, null, 1);", "access_log_kind_check")
