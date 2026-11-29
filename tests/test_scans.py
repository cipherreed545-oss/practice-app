"""Phase 4 (migration 005): scanned pages and their links to visits, enforced by the database.
Every test runs as the application role, like the API. No image files here: only the rows that
describe them. Dummy data only."""
import hashlib
import uuid

import pytest
from conftest import ORG_A, ORG_B, PAT, USERS, as_user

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


def scan_sql(org=ORG_A, patient="A1", sid=None, key=None, page=1, identity=False, extra_cols="", extra_vals=""):
    sid = sid or str(uuid.uuid4())
    key = key or f"org/{org}/patient/{PAT[patient]}/{sid}.jpg"
    digest = hashlib.sha256(sid.encode()).hexdigest()   # unique per test row
    return sid, (f"insert into scans(id, org_id, patient_id, object_key, content_type, byte_size, sha256, page_number, "
                 f"is_identity_page{extra_cols}) values ('{sid}','{org}','{PAT[patient]}','{key}','image/jpeg',1000,"
                 f"'{digest}',{page},{str(identity).lower()}{extra_vals});")


def add_scan(user="a_entry", **kw):
    sid, sql = scan_sql(**kw)
    scalar(user, sql)
    return sid


def new_visit(user="a_entry", patient="A1", org=ORG_A, scan_ids="{}"):
    return scalar(user, f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,scan_ids) "
                        f"values ('{org}','{PAT[patient]}','2024-10-10','follow_up','2.0','{{}}','{scan_ids}') returning id;")


# ---- storing --------------------------------------------------------------------------------

def test_any_role_can_add_a_page_and_the_database_records_who():
    for user in ("a_entry", "a_pract", "a_admin"):
        sid = add_scan(user)
        assert scalar("a_pract", f"select uploaded_by || '|' || status from scans where id='{sid}';") == f"{uid(user)}|active"


def test_the_storage_name_holds_only_codes_in_the_practice_and_patient_folder():
    sid = str(uuid.uuid4())
    for key in (f"org/{ORG_B}/patient/{PAT['A1']}/{sid}.jpg",           # another practice's folder
                f"org/{ORG_A}/patient/{PAT['A2']}/{sid}.jpg",           # another patient's folder
                f"org/{ORG_A}/patient/{PAT['A1']}/Ramesh Patil page 1.jpg"):  # a file name
        _, sql = scan_sql(sid=sid, key=key)
        must_fail("a_entry", sql, "storage name must be")


def test_uploader_and_status_cannot_be_chosen():
    _, sql = scan_sql(extra_cols=", uploaded_by, status", extra_vals=f", '{uid('a_admin')}', 'withdrawn'")
    sid = sql.split("'")[1]
    scalar("a_entry", sql)
    assert scalar("a_pract", f"select uploaded_by || '|' || status from scans where id='{sid}';") == f"{uid('a_entry')}|active"


def test_what_the_file_is_never_changes():
    sid = add_scan()
    before = scalar("a_pract", f"select object_key || sha256 || byte_size || patient_id || uploaded_by from scans where id='{sid}';")
    scalar("a_admin", f"update scans set object_key='x', sha256=repeat('0',64), byte_size=5, patient_id='{PAT['A2']}', "
                      f"uploaded_by='{uid('a_admin')}' where id='{sid}';")
    assert scalar("a_pract", f"select object_key || sha256 || byte_size || patient_id || uploaded_by from scans where id='{sid}';") == before


def test_rotation_and_page_number_can_be_corrected():
    sid = add_scan()
    scalar("a_entry", f"update scans set rotation=90, page_number=7 where id='{sid}';")
    assert scalar("a_pract", f"select rotation || '|' || page_number from scans where id='{sid}';") == "90|7"
    must_fail("a_entry", f"update scans set rotation=45 where id='{sid}';", "scans_rotation_check")


def test_the_same_image_twice_is_refused_unless_the_first_was_withdrawn():
    sid = str(uuid.uuid4())
    _, first = scan_sql(sid=sid)
    scalar("a_entry", first)
    sid2 = str(uuid.uuid4())
    _, dup = scan_sql(sid=sid2)
    dup = dup.replace(hashlib.sha256(sid2.encode()).hexdigest(), hashlib.sha256(sid.encode()).hexdigest())
    must_fail("a_entry", dup, "scans_no_duplicates")
    scalar("a_entry", f"update scans set status='withdrawn' where id='{sid}';")
    scalar("a_entry", dup)


def test_pages_are_never_deleted():
    sid = add_scan()
    must_fail("a_admin", f"delete from scans where id='{sid}';", "permission denied")


# ---- identity pages and withdrawing ----------------------------------------------------------

def test_data_entry_can_mark_an_identity_page_but_not_unmark_it():
    sid = add_scan()
    scalar("a_entry", f"update scans set is_identity_page=true where id='{sid}';")
    must_fail("a_entry", f"update scans set is_identity_page=false where id='{sid}';", "Only a practitioner or admin can unmark")
    scalar("a_pract", f"update scans set is_identity_page=false where id='{sid}';")


def test_data_entry_can_withdraw_a_page_but_not_restore_it():
    sid = add_scan()
    scalar("a_entry", f"update scans set status='withdrawn' where id='{sid}';")
    must_fail("a_entry", f"update scans set status='active' where id='{sid}';", "Only a practitioner or admin can restore")
    scalar("a_admin", f"update scans set status='active' where id='{sid}';")


def test_changes_are_audited():
    sid = add_scan()
    scalar("a_entry", f"update scans set rotation=180 where id='{sid}';")
    assert scalar("a_admin", f"select string_agg(action, ',' order by id) from audit_log where row_id='{sid}';") == "INSERT,UPDATE"


# ---- practice A and practice B ----------------------------------------------------------------

def test_practice_b_cannot_see_or_change_practice_a_pages():
    sid = add_scan()
    assert scalar("b_pract", f"select count(*) from scans where id='{sid}';") == "0"
    assert scalar("b_admin", f"select count(*) from scans where org_id='{ORG_A}';") == "0"
    assert scalar("nobody", "select count(*) from scans;") == "0"
    assert scalar("b_admin", f"with u as (update scans set status='withdrawn' where id='{sid}' returning 1) select count(*) from u;") == "0"
    assert scalar("a_pract", f"select status from scans where id='{sid}';") == "active"


def test_practice_a_cannot_add_pages_to_practice_b():
    _, into_b = scan_sql(org=ORG_B, patient="B1")
    must_fail("a_entry", into_b, "row-level security")
    _, b_patient_in_a = scan_sql(org=ORG_A, patient="B1")
    must_fail("a_entry", b_patient_in_a, "storage name must be", "foreign key")


# ---- linking pages to visits ------------------------------------------------------------------

def test_a_visit_links_its_own_patients_pages():
    s1, s2 = add_scan(page=3), add_scan(page=4)
    vid = new_visit(scan_ids=f"{{{s1},{s2}}}")
    assert scalar("a_pract", f"select cardinality(scan_ids) from visits where id='{vid}';") == "2"


@pytest.mark.parametrize("whose", ["other patient", "other practice", "withdrawn", "twice"])
def test_only_this_patients_active_pages_once_each(whose):
    if whose == "other patient":
        ids = add_scan(patient="A2")
    elif whose == "other practice":
        ids = add_scan(user="b_entry", org=ORG_B, patient="B1")
    elif whose == "withdrawn":
        ids = add_scan()
        scalar("a_entry", f"update scans set status='withdrawn' where id='{ids}';")
    else:
        s = add_scan()
        ids = f"{s},{s}"
    r = as_user("a_entry", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,scan_ids) "
                           f"values ('{ORG_A}','{PAT['A1']}','2024-10-10','follow_up','2.0','{{}}','{{{ids}}}');")
    assert not r.ok
    assert "own pages" in r.err or "twice" in r.err, r.err


def test_a_withdrawn_page_stays_on_the_visits_that_already_had_it():
    s = add_scan()
    vid = new_visit(scan_ids=f"{{{s}}}")
    scalar("a_entry", f"update scans set status='withdrawn' where id='{s}';")
    scalar("a_entry", f"update visits set source_text='edited' where id='{vid}';")   # still allowed


def test_changing_the_pages_of_a_verified_visit_sends_it_back_to_draft():
    s1, s2 = add_scan(), add_scan()
    vid = new_visit(scan_ids=f"{{{s1}}}")
    scalar("a_pract", f"update visits set status='verified' where id='{vid}';")
    assert scalar("a_entry", f"with u as (update visits set scan_ids='{{{s1},{s2}}}' where id='{vid}' returning 1) "
                             f"select count(*) from u;") == "0"   # data entry cannot change a verified visit
    scalar("a_pract", f"update visits set scan_ids='{{{s1},{s2}}}' where id='{vid}';")
    assert scalar("a_pract", f"select status from visits where id='{vid}';") == "draft"
