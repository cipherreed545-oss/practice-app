"""Migration 015: diagnosis codes on a visit must come from the shared vocabulary. Dummy data and test
codes only (not real codes).

The database checks assessment.diagnosis_codes on every insert and every change of a visit's data: each
code must be a known diagnosis code, and a code no longer offered cannot be newly added, though records
that already have it keep it."""
import pytest
from conftest import Result, _psql

pytestmark = pytest.mark.usefixtures("db")

ORG = "a7000000-0000-0000-0000-00000000000a"
ENTRY = "a7100000-0000-0000-0000-000000000001"
PATIENT = "a7200000-0000-0000-0000-000000000001"
OLD_VISIT = "a7300000-0000-0000-0000-000000000001"   # saved before TEST-G9 stopped being offered


@pytest.fixture(scope="module", autouse=True)
def practice_g(db):
    _psql("\n".join([
        "set session_replication_role = replica;",
        f"insert into organizations(id, name) values ('{ORG}', 'Practice G (dummy, diagnosis code tests)');",
        f"insert into branches(org_id, name, is_main) values ('{ORG}', 'Main branch', true);",
        f"insert into users(id, email) values ('{ENTRY}', 'g_entry@example.test');",
        f"insert into memberships(user_id, org_id, roles) values ('{ENTRY}', '{ORG}', '{{data_entry}}');",
        f"insert into patients(id, org_id, code) values ('{PATIENT}', '{ORG}', 'G-001');",
        "insert into terminology(kind, code, label_en, active) values ('diagnosis', 'TEST-G1', 'Joint pain (test code)', true),"
        " ('diagnosis', 'TEST-G2', 'Indigestion (test code)', true), ('diagnosis', 'TEST-G9', 'Retired (test code)', false),"
        " ('medicine', 'TEST-M1', 'A medicine, not a diagnosis (test code)', true);",
        f"insert into visits(id, org_id, patient_id, visit_date, visit_type, schema_version, data, branch_id) values "
        f"('{OLD_VISIT}', '{ORG}', '{PATIENT}', '2023-01-01', 'follow_up', '1.0', "
        f"'{{\"assessment\": {{\"diagnosis_codes\": [\"TEST-G9\"]}}}}', (select id from branches where org_id = '{ORG}'));",
    ]))


def as_entry(sql):
    script = ("begin;\nset local role practice_app;\n"
              f"select set_config('app.user_id', '{ENTRY}', true) as _x \\gset\n{sql}\ncommit;\n")
    return Result(_psql(script, check=False))


def data(*codes, diagnosis="Sandhivata (dummy)"):
    import json
    return json.dumps({"assessment": {"diagnosis": diagnosis, "diagnosis_codes": list(codes)}}).replace("'", "''")


def add_visit(payload, day="2024-02-01"):
    return as_entry(f"insert into visits(org_id, patient_id, visit_date, visit_type, schema_version, data) "
                    f"values ('{ORG}', '{PATIENT}', '{day}', 'follow_up', '1.0', '{payload}');")


def test_codes_from_the_list_are_saved():
    r = add_visit(data("TEST-G1", "TEST-G2"))
    assert r.ok, r.err


def test_visits_without_codes_still_save():
    assert add_visit('{"assessment": {"diagnosis": "Free text only (dummy)"}}').ok
    assert add_visit("{}").ok


@pytest.mark.parametrize("code", ["TEST-NOPE", "TEST-M1", "test-g1"])
def test_a_code_not_on_the_diagnosis_list_is_refused(code):
    r = add_visit(data("TEST-G1", code))
    assert not r.ok
    assert "Choose each diagnosis code from the list" in r.err


def test_a_code_no_longer_offered_cannot_be_newly_added():
    r = add_visit(data("TEST-G9"))
    assert not r.ok and "no longer offered" in r.err


def test_a_record_that_already_has_it_keeps_it():
    keep = as_entry(f"update visits set data = '{data('TEST-G9', 'TEST-G1', diagnosis='Edited later (dummy)')}' "
                    f"where id = '{OLD_VISIT}' returning id;")
    assert keep.ok, keep.err
    assert keep.rows[0] == OLD_VISIT
    again = as_entry(f"update visits set data = '{data('TEST-G1')}' where id = '{OLD_VISIT}';")
    assert again.ok, again.err
    back = as_entry(f"update visits set data = '{data('TEST-G9')}' where id = '{OLD_VISIT}';")   # removed, so now new again
    assert not back.ok and "no longer offered" in back.err


def test_practices_cannot_add_codes():
    r = as_entry("insert into terminology(kind, code, label_en) values ('diagnosis', 'TEST-X', 'Made up');")
    assert not r.ok and "permission denied" in r.err
