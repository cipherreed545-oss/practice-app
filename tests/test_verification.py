"""Phase 3 (migration 004): verification rules, review history and staff names, enforced by the
database itself. Every test runs as the application role, the same way the API does. Dummy data only."""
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
    return r


def uid(name):
    return USERS[name][0]


def new_draft(patient="A1", org=ORG_A, user="a_entry", date="2024-09-09"):
    return scalar(user, f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data) "
                        f"values ('{org}','{PAT[patient]}','{date}','follow_up','2.0','{{}}') returning id;")


def verified(vid=None):
    vid = vid or new_draft()
    scalar("a_pract", f"update visits set status='verified' where id='{vid}';")
    return vid


def row(vid, cols="status, coalesce(verified_by::text,'-'), verified_at is not null"):
    return scalar("a_pract", f"select {cols} from visits where id='{vid}';")


def reviews(vid, user="a_pract"):
    return scalar(user, f"select string_agg(action || ':' || coalesce(by_user::text,'-'), ',' order by seq) "
                        f"from visit_reviews where visit_id='{vid}';")


# ---- verifying -------------------------------------------------------------------------------

def test_verifying_records_who_and_when_and_is_in_the_history():
    vid = verified()
    assert row(vid) == f"verified|{uid('a_pract')}|t"
    assert reviews(vid) == f"verified:{uid('a_pract')}"


@pytest.mark.parametrize("user", ["a_entry", "a_admin"])
def test_only_practitioners_verify(user):
    vid = new_draft()
    must_fail(user, f"update visits set status='verified' where id='{vid}';", "Only a practitioner can verify")
    assert row(vid) == "draft|-|f"
    assert reviews(vid) == ""


def test_changing_a_verified_visit_sends_it_back_to_draft():
    vid = verified()
    scalar("a_pract", f"update visits set data='{{\"exam\": {{\"chest\": \"clear\"}}}}' where id='{vid}';")
    assert row(vid) == "draft|-|f"
    assert reviews(vid) == f"verified:{uid('a_pract')},reopened:{uid('a_pract')}"


@pytest.mark.parametrize("change", ["visit_date='2024-09-10'", "visit_type='first_visit'", "source_text='x'",
                                    "source_page_ref='p2'", "entry_mode='historical'"])
def test_every_kind_of_change_sends_it_back(change):
    vid = verified()
    scalar("a_admin", f"update visits set {change} where id='{vid}';")
    assert row(vid, "status") == "draft"


def test_verification_is_a_separate_step_from_changing():
    # Changing and verifying in one statement leaves a draft: the change wins.
    vid = new_draft()
    scalar("a_pract", f"update visits set status='verified', source_text='edited' where id='{vid}';")
    assert row(vid) == "draft|-|f"


def test_a_verified_visit_returns_to_draft_only_by_being_changed():
    vid = verified()
    must_fail("a_pract", f"update visits set status='draft' where id='{vid}';", "only when it is changed")


def test_who_verified_and_when_cannot_be_rewritten():
    vid = verified()
    before = row(vid, "verified_by || '|' || verified_at")
    scalar("a_pract", f"update visits set verified_by='{uid('a_entry')}', verified_at='2000-01-01' where id='{vid}';")
    assert row(vid, "verified_by || '|' || verified_at") == before


def test_form_version_never_changes():
    vid = new_draft()
    scalar("a_entry", f"update visits set schema_version='9.9' where id='{vid}';")
    assert row(vid, "schema_version") == "2.0"


def test_data_entry_still_cannot_change_a_verified_visit():
    vid = verified()
    assert scalar("a_entry", f"with u as (update visits set source_text='x' where id='{vid}' returning 1) "
                             f"select count(*) from u;") == "0"
    assert row(vid, "status") == "verified"


# ---- sending back with a note ----------------------------------------------------------------

def send_back(user, vid, note="'Dose unclear, check page 7'", org=ORG_A):
    return f"insert into visit_reviews(org_id, visit_id, action, note) values ('{org}','{vid}','sent_back',{note});"


def test_a_practitioner_sends_a_draft_back_with_a_note_in_their_own_name():
    vid = new_draft()
    scalar("a_pract", send_back("a_pract", vid).replace(";", "") + f", ('{ORG_A}','{vid}','sent_back','second note');")
    assert reviews(vid, "a_entry") == f"sent_back:{uid('a_pract')},sent_back:{uid('a_pract')}"
    assert scalar("a_entry", f"select note from visit_reviews where visit_id='{vid}' order by seq limit 1;") \
        == "Dose unclear, check page 7"


@pytest.mark.parametrize("user", ["a_entry", "a_admin"])
def test_only_practitioners_send_back(user):
    must_fail(user, send_back(user, new_draft()), "row-level security")


def test_sending_back_needs_a_note_and_a_draft():
    must_fail("a_pract", send_back("a_pract", new_draft(), note="null"), "needs a note")
    must_fail("a_pract", send_back("a_pract", verified()), "Only a draft visit of this practice")


def test_the_app_cannot_write_verifications_or_returns_to_draft_itself():
    vid = new_draft()
    for action in ("verified", "reopened"):
        must_fail("a_pract", f"insert into visit_reviews(org_id, visit_id, action) values ('{ORG_A}','{vid}','{action}');",
                  "row-level security")


def test_who_sent_back_and_when_cannot_be_chosen():
    vid = new_draft()
    out = scalar("a_pract", f"insert into visit_reviews(org_id, visit_id, action, note, by_user, at) values "
                            f"('{ORG_A}','{vid}','sent_back','n','{uid('a_admin')}','2000-01-01') "
                            f"returning by_user || '|' || (at > now() - interval '1 minute');")
    assert out == f"{uid('a_pract')}|true"


def test_review_history_is_append_only():
    vid = new_draft()
    scalar("a_pract", send_back("a_pract", vid))
    must_fail("a_pract", f"update visit_reviews set note='changed' where visit_id='{vid}';", "permission denied")
    must_fail("a_admin", f"delete from visit_reviews where visit_id='{vid}';", "permission denied")


# ---- practice A and practice B ---------------------------------------------------------------

def test_review_history_is_isolated_by_practice():
    vid = verified()
    assert scalar("b_pract", f"select count(*) from visit_reviews where visit_id='{vid}';") == "0"
    assert scalar("b_admin", f"select count(*) from visit_reviews where org_id='{ORG_A}';") == "0"
    assert scalar("nobody", "select count(*) from visit_reviews;") == "0"


def test_practice_a_cannot_verify_or_send_back_practice_b_visits():
    bvid = new_draft(patient="B1", org=ORG_B, user="b_entry")
    assert scalar("a_pract", f"with u as (update visits set status='verified' where id='{bvid}' returning 1) "
                             f"select count(*) from u;") == "0"
    refused = ("row-level security", "foreign key", "Only a draft visit of this practice")
    must_fail("a_pract", send_back("a_pract", bvid, org=ORG_B), *refused)
    must_fail("a_pract", send_back("a_pract", bvid, org=ORG_A), *refused)   # A's practice, B's visit
    assert scalar("b_pract", f"select status from visits where id='{bvid}';") == "draft"
    assert scalar("b_pract", f"select count(*) from visit_reviews where visit_id='{bvid}';") == "0"


# ---- staff names -----------------------------------------------------------------------------

def test_staff_names_are_visible_within_the_practice_only():
    assert scalar("a_entry", "select string_agg(display_name, ',' order by display_name) from practice_staff;") \
        == "a_admin (dummy),a_entry (dummy),a_pract (dummy)"
    assert scalar("b_pract", f"select count(*) from practice_staff where org_id='{ORG_A}';") == "0"
    assert scalar("nobody", "select count(*) from practice_staff;") == "0"


def test_staff_names_cannot_be_changed_by_the_app_yet():
    must_fail("a_admin", f"update practice_staff set display_name='x' where org_id='{ORG_A}';", "permission denied")
    must_fail("a_admin", f"insert into practice_staff values ('{ORG_A}','{uid('a_admin')}','x');", "permission denied")


def test_colleagues_emails_stay_private():
    assert scalar("a_pract", "select count(*) from users;") == "1"
    assert scalar("a_pract", "select count(*) from memberships;") == "1"


def test_seeded_verified_visit_still_counts_as_verified():
    assert scalar("a_pract", f"select status from visits where id='{VIS['A_ver']}';") == "verified"
