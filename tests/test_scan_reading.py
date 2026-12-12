"""Clinic suite step 5a (migration 030): records behind reading scanned pages with Claude.
Every test runs as the application role, like the API. Rows only, no images and no model calls.
Dummy data only. Named to run after test_isolation.py, which counts practice A's rows exactly."""
import json
import uuid

import pytest
from conftest import ORG_A, ORG_B, PAT, USERS, _psql, as_user
from test_scans import add_scan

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
    return r


def uid(name):
    return USERS[name][0]


OUTPUT = json.dumps({"complaints": {"items": [{"complaint": "Acidity", "score": 7}]}})


def run_sql(scan_ids, org=ORG_A, patient="A1", status="succeeded", output=OUTPUT, extra=""):
    out = "null" if output is None else f"'{output}'"
    err = "'The reading service did not answer.'" if status == "failed" else "null"
    ids = "{" + ",".join(scan_ids) + "}"
    return (f"insert into ai_runs(org_id, patient_id, task, provider, model, scan_ids, status, output, error, "
            f"input_tokens, output_tokens, cost_usd{extra and ', ' + extra.split('=')[0]}) values "
            f"('{org}','{PAT[patient]}','scan_reading','fake','fake-reader-1','{ids}','{status}',{out},{err},"
            f"1200,300,0.0081{extra and ', ' + extra.split('=')[1]}) returning id;")


def add_run(user="a_entry", pages=None, **kw):
    pages = pages or [add_scan(page=4)]
    return scalar(user, run_sql(pages, **kw))


def ai_visit(user="a_entry", run=None, patient="A1", org=ORG_A):
    run = run or add_run(user)
    return scalar(user, f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,ai_run_id) "
                        f"values ('{org}','{PAT[patient]}','2024-10-10','follow_up','2.0','{{}}','{run}') returning id;")


def row(vid, cols="data_origin"):
    return scalar("a_pract", f"select {cols} from visits where id='{vid}';")


def version(vid):
    return row(vid, "updated_at::text")


def feedback(vid, user="a_pract", fields='{"complaints.items.0.complaint": "kept"}', ver=None, run=None):
    run = run or row(vid, "ai_run_id")
    ver = ver or version(vid)
    return as_user(user, f"insert into ai_feedback(org_id, visit_id, ai_run_id, visit_version, fields) values "
                         f"('{ORG_A}','{vid}','{run}','{ver}','{fields}') returning id;")


# ---- runs ---------------------------------------------------------------------------------------

def test_every_reading_is_logged_with_who_model_pages_and_cost():
    page = add_scan(page=5)
    rid = add_run("a_entry", [page])
    got = scalar("a_pract", f"select requested_by, model, scan_ids[1], status, input_tokens, output_tokens, cost_usd "
                            f"from ai_runs where id='{rid}';")
    assert got == f"{uid('a_entry')}|fake-reader-1|{page}|succeeded|1200|300|0.008100"


def test_failed_readings_are_logged_too_with_a_message_and_no_output():
    rid = add_run(status="failed", output=None)
    assert scalar("a_pract", f"select status, output is null, error from ai_runs where id='{rid}';") == \
        "failed|t|The reading service did not answer."
    # A success must carry its output; a success has no error.
    must_fail("a_entry", run_sql([add_scan(page=6)], output=None), "check")


def test_who_ran_it_and_when_cannot_be_chosen():
    page = add_scan(page=7)
    rid = scalar("a_entry", run_sql([page], extra=f"requested_by, requested_at='{uid('a_pract')}', '2020-01-01'"))
    assert scalar("a_pract", f"select requested_by, requested_at > now() - interval '1 hour' from ai_runs where id='{rid}';") == \
        f"{uid('a_entry')}|t"


def test_identity_pages_and_page_1_are_never_read():
    must_fail("a_entry", run_sql([add_scan(page=8, identity=True)]), "never an identity page or page 1")
    must_fail("a_entry", run_sql([add_scan(page=1)]), "never an identity page or page 1")
    # One bad page spoils the whole reading.
    must_fail("a_entry", run_sql([add_scan(page=9), add_scan(page=10, identity=True)]), "never an identity page")


def test_only_active_pages_of_this_patient_in_this_practice():
    withdrawn = add_scan(page=11)
    scalar("a_entry", f"update scans set status='withdrawn' where id='{withdrawn}';")
    must_fail("a_entry", run_sql([withdrawn]), "own active pages")
    other_patient = add_scan(page=12, patient="A2")
    must_fail("a_entry", run_sql([other_patient], patient="A1"), "own active pages")
    b_page = add_scan("b_entry", org=ORG_B, patient="B1", page=3)
    must_fail("a_entry", run_sql([b_page], patient="A1"), "own active pages")


def test_a_page_listed_twice_is_refused():
    p = add_scan(page=13)
    must_fail("a_entry", run_sql([p, p]), "listed twice")


@pytest.mark.parametrize("user", ["a_admin", "a_pract", "a_entry"])
def test_clinical_roles_run_and_read(user):
    rid = add_run(user)
    assert scalar(user, f"select count(*) from ai_runs where id='{rid}';") == "1"


def test_runs_are_add_only():
    rid = add_run()
    for sql in (f"update ai_runs set model='x' where id='{rid}';", f"delete from ai_runs where id='{rid}';"):
        must_fail("a_admin", sql, "permission denied")


def test_runs_are_isolated_by_practice():
    rid = add_run()
    assert scalar("b_admin", f"select count(*) from ai_runs where id='{rid}';") == "0"
    assert scalar("nobody", "select count(*) from ai_runs;") == "0"
    must_fail("b_entry", run_sql([add_scan(page=14)]), "row-level security", "own active pages")


@pytest.mark.parametrize("role", ["front_desk", "therapist", "pharmacist"])
def test_roles_without_visits_see_no_runs(role):
    rid = add_run()
    tmp = str(uuid.uuid4())
    _psql(f"insert into users(id,email) values ('{tmp}','{role}-{tmp[:8]}@example.test');"
          f"insert into memberships(user_id,org_id,roles) values ('{tmp}','{ORG_A}','{{{role}}}');")
    USERS[f"tmp_{role}"] = (tmp, ORG_A, role)
    try:
        assert scalar(f"tmp_{role}", f"select count(*) from ai_runs where id='{rid}';") == "0"
    finally:
        del USERS[f"tmp_{role}"]


def test_the_consent_purpose_for_reading_exists_and_others_are_still_refused():
    sql = ("insert into patient_consents(org_id,patient_id,purpose,status,given_by,notice_version) values "
           f"('{ORG_A}','{PAT['A1']}','{{}}','given','patient','draft-2026-11');")
    scalar("a_pract", sql.format("ai_scan_reading"))
    must_fail("a_pract", sql.format("anything_else"), "purpose_check")


# ---- provenance -------------------------------------------------------------------------------

def test_a_visit_from_a_reading_is_marked_ai_extracted_with_its_run():
    rid = add_run()
    vid = ai_visit(run=rid)
    assert row(vid, "data_origin, ai_run_id, extraction_meta->>'model', status") == \
        f"ai_extracted|{rid}|fake-reader-1|draft"


def test_data_origin_cannot_be_chosen_by_the_app():
    vid = scalar("a_entry", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,data_origin,extraction_meta) "
                            f"values ('{ORG_A}','{PAT['A1']}','2024-10-11','follow_up','2.0','{{}}','ai_extracted','{{\"x\":1}}') returning id;")
    assert row(vid, "data_origin, extraction_meta is null") == "manual|t"
    scalar("a_entry", f"update visits set data_origin='ai_extracted' where id='{vid}';")
    assert row(vid) == "manual"


def test_only_the_person_who_ran_it_and_only_from_a_success():
    rid = add_run("a_entry")
    r = as_user("a_pract", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,ai_run_id) "
                           f"values ('{ORG_A}','{PAT['A1']}','2024-10-10','follow_up','2.0','{{}}','{rid}');")
    assert not r.ok and "person who ran it" in r.err
    failed = add_run(status="failed", output=None)
    must_fail("a_entry", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,ai_run_id) "
                         f"values ('{ORG_A}','{PAT['A1']}','2024-10-10','follow_up','2.0','{{}}','{failed}');", "person who ran it")


def test_a_reading_makes_one_visit_for_its_own_patient():
    rid = add_run()
    ai_visit(run=rid)
    must_fail("a_entry", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,ai_run_id) "
                         f"values ('{ORG_A}','{PAT['A1']}','2024-10-12','follow_up','2.0','{{}}','{rid}');", "visits_one_per_ai_run")
    rid2 = add_run()
    must_fail("a_entry", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,ai_run_id) "
                         f"values ('{ORG_A}','{PAT['A2']}','2024-10-12','follow_up','2.0','{{}}','{rid2}');", "person who ran it")


def test_editing_an_ai_visit_marks_it_edited_and_its_run_never_changes():
    vid = ai_visit()
    other = add_run()
    scalar("a_entry", f"update visits set ai_run_id='{other}', extraction_meta='{{}}', data_origin='manual' where id='{vid}';")
    assert row(vid, "data_origin, ai_run_id <> '" + other + "', extraction_meta ? 'model'") == "ai_extracted|t|t"
    scalar("a_entry", f"update visits set source_text='Follow-up, acidity better' where id='{vid}';")
    assert row(vid) == "ai_extracted_edited"


def test_changes_outside_what_was_read_keep_it_ai_extracted():
    vid = ai_visit()
    scalar("a_entry", f"update visits set source_page_ref='File A-001, page 4' where id='{vid}';")
    assert row(vid) == "ai_extracted"


# ---- field checks and verifying -----------------------------------------------------------------

def test_verifying_an_ai_visit_needs_the_verifiers_check_of_this_version():
    vid = ai_visit()
    must_fail("a_pract", f"update visits set status='verified' where id='{vid}';", "Check every field")
    r = feedback(vid)
    assert r.ok, r.err
    scalar("a_pract", f"update visits set status='verified' where id='{vid}';")
    assert row(vid, "status, verified_by") == f"verified|{uid('a_pract')}"


def test_a_check_of_an_older_version_does_not_count():
    vid = ai_visit()
    old = version(vid)
    assert feedback(vid, ver=old).ok
    scalar("a_entry", f"update visits set data='{{\"complaints\": {{\"notes\": \"x\"}}}}' where id='{vid}';")
    must_fail("a_pract", f"update visits set status='verified' where id='{vid}';", "Check every field")
    # And a check cannot claim the old version once the visit moved on.
    r = feedback(vid, ver=old)
    assert not r.ok and "does not match the visit" in r.err


def test_save_check_and_verify_in_one_transaction():
    vid = ai_visit()
    run = row(vid, "ai_run_id")
    r = as_user("a_pract", f"""
      update visits set data='{{"complaints": {{"notes": "checked"}}}}' where id='{vid}';
      insert into ai_feedback(org_id, visit_id, ai_run_id, visit_version, fields)
        select org_id, id, ai_run_id, updated_at, '{{"complaints.notes": "added"}}' from visits where id='{vid}';
      update visits set status='verified' where id='{vid}';""")
    assert r.ok, r.err
    assert row(vid, "status, data_origin, ai_run_id") == f"verified|ai_extracted_edited|{run}"


def test_someone_elses_check_does_not_count():
    vid = ai_visit()
    tmp = str(uuid.uuid4())
    _psql("set session_replication_role = replica;  -- a checked registration, as the platform owner leaves it\n"
          f"insert into users(id,email) values ('{tmp}','p2-{tmp[:8]}@example.test');"
          f"insert into memberships(user_id,org_id,roles) values ('{tmp}','{ORG_A}','{{practitioner}}');"
          f"insert into practitioner_registrations(org_id,user_id,council,registration_number,valid_until,checked_at) "
          f"values ('{ORG_A}','{tmp}','Dummy council','DUMMY-P2-{tmp[:6]}','2099-12-31',now());")
    USERS["tmp_p2"] = (tmp, ORG_A, "practitioner")
    try:
        assert feedback(vid, user="tmp_p2").ok
        must_fail("a_pract", f"update visits set status='verified' where id='{vid}';", "Check every field")
    finally:
        del USERS["tmp_p2"]


@pytest.mark.parametrize("user", ["a_admin", "a_entry"])
def test_only_practitioners_check_readings(user):
    vid = ai_visit()
    r = feedback(vid, user=user)
    assert not r.ok and ("row-level security" in r.err or "registration" in r.err), r.err


def test_who_checked_and_when_cannot_be_chosen_and_outcomes_are_fixed():
    vid = ai_visit()
    r = as_user("a_pract", f"insert into ai_feedback(org_id, visit_id, ai_run_id, visit_version, fields, checked_by, checked_at) "
                           f"select org_id, id, ai_run_id, updated_at, '{{}}', '{uid('a_admin')}', '2020-01-01' from visits "
                           f"where id='{vid}' returning checked_by, checked_at > now() - interval '1 hour';")
    assert r.ok and r.out == f"{uid('a_pract')}|t", r.err
    bad = feedback(vid, fields='{"complaints.notes": "probably fine"}')
    assert not bad.ok and "kept, changed, added or removed" in bad.err


def test_a_manual_visit_verifies_as_before():
    vid = scalar("a_entry", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data) "
                            f"values ('{ORG_A}','{PAT['A1']}','2024-10-13','follow_up','2.0','{{}}') returning id;")
    scalar("a_pract", f"update visits set status='verified' where id='{vid}';")
    assert row(vid, "status") == "verified"


def test_checks_are_add_only_and_isolated():
    vid = ai_visit()
    fid = feedback(vid).out
    for sql in (f"update ai_feedback set fields='{{}}' where id='{fid}';", f"delete from ai_feedback where id='{fid}';"):
        must_fail("a_admin", sql, "permission denied")
    assert scalar("b_admin", f"select count(*) from ai_feedback where id='{fid}';") == "0"


def test_accuracy_per_field_folds_row_numbers_and_counts_the_latest_check_only():
    vid = ai_visit()
    first = feedback(vid, fields='{"acc_test.items.0.score": "changed", "acc_test.items.1.score": "changed"}')
    assert first.ok, first.err
    second = feedback(vid, fields='{"acc_test.items.0.score": "kept", "acc_test.items.1.score": "changed", '
                                  '"acc_test.agni": "removed"}')
    assert second.ok, second.err
    got = scalar("a_admin", f"select field, kept, changed, added, removed, total from ai_field_accuracy "
                            f"where org_id='{ORG_A}' and field like 'acc_test.%' order by field;")
    assert got.splitlines() == ["acc_test.*.score|1|1|0|0|2", "acc_test.agni|0|0|0|1|1"] or \
        got.splitlines() == ["acc_test.agni|0|0|0|1|1", "acc_test.items.*.score|1|1|0|0|2"]
    assert scalar("b_admin", "select count(*) from ai_field_accuracy;") == "0"


# ---- the practice switch (migration 031) --------------------------------------------------------

def test_only_the_owner_switches_reading_on_for_a_practice():
    allowed = lambda org: _psql(f"select allow_frontier_api from organizations where id = '{org}';").stdout.strip()
    try:
        r = _psql(f"select set_practice_ai_reading('{ORG_B}', true);", user="migrator")
        assert r.returncode == 0, r.stderr
        assert allowed(ORG_B) == "t" and allowed(ORG_A) == "f"
        assert _psql(f"select set_practice_ai_reading('{uuid.uuid4()}', true);", user="migrator", check=False).returncode != 0
        must_fail("b_admin", f"select set_practice_ai_reading('{ORG_B}', false);", "permission denied")
        must_fail("b_admin", f"update organizations set allow_frontier_api = false where id = '{ORG_B}';", "permission denied")
        assert allowed(ORG_B) == "t"
    finally:
        _psql(f"select set_practice_ai_reading('{ORG_B}', false);", user="migrator")
    assert allowed(ORG_B) == "f"
