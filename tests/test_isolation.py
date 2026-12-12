"""Proof that independent practices can never see or change each other's data,
and that roles are enforced by the database itself. Every test runs as the application role,
the same way the API will."""
import pytest
from conftest import ORG_A, ORG_B, PAT, USERS, VIS, as_user

pytestmark = pytest.mark.usefixtures("db")


def scalar(user, sql):
    r = as_user(user, sql)
    assert r.ok, r.err
    return r.out


def count(user, table, where="true"):
    return int(scalar(user, f"select count(*) from {table} where {where};"))


def must_fail(user, sql, *needles):
    r = as_user(user, sql)
    assert not r.ok, f"expected an error but got: {r.out}"
    if needles:
        assert any(n in r.err for n in needles), r.err
    return r


# ---- reading ---------------------------------------------------------------------------------

@pytest.mark.parametrize("user,mine,other", [("a_pract", ORG_A, ORG_B), ("b_pract", ORG_B, ORG_A),
                                              ("a_admin", ORG_A, ORG_B), ("a_entry", ORG_A, ORG_B)])
def test_users_see_only_their_own_practice(user, mine, other):
    for table in ("patients", "visits", "formulary", "patient_consents"):
        assert count(user, table, f"org_id = '{other}'") == 0, f"{user} can read {other} in {table}"
    assert count(user, "patients", f"org_id = '{mine}'") > 0
    assert scalar(user, "select count(*) from organizations;") == "1"


def test_practitioner_sees_exact_expected_rows():
    assert count("a_pract", "patients") == 2
    assert count("a_pract", "visits") == 3
    assert count("b_pract", "patients") == 1
    assert count("b_pract", "visits") == 2


def test_signed_in_user_without_practice_sees_nothing():
    for t in ("patients", "visits", "patient_identity", "patient_consents", "memberships", "organizations"):
        assert count("nobody", t) == 0, t


def test_no_user_context_sees_nothing():
    for t in ("patients", "visits", "patient_identity", "organizations", "terminology", "schema_versions"):
        assert int(scalar(None, f"select count(*) from {t};")) == 0, t


def test_users_cannot_see_other_users_memberships():
    assert count("a_pract", "memberships") == 1
    assert count("a_pract", "users") == 1


# ---- identity details -------------------------------------------------------------------------

def test_identity_visible_to_practitioner_and_admin_of_same_practice_only():
    assert count("a_pract", "patient_identity") == 1
    assert count("a_admin", "patient_identity") == 1
    assert count("a_entry", "patient_identity") == 0
    assert count("a_pract", "patient_identity", f"org_id = '{ORG_B}'") == 0


def test_data_entry_cannot_write_identity():
    must_fail("a_entry", f"insert into patient_identity values ('{PAT['A2']}','{ORG_A}','x','y','z');",
              "row-level security")


# ---- writing across practices -----------------------------------------------------------------

def test_cannot_insert_patient_into_another_practice():
    must_fail("a_pract", f"insert into patients(org_id,code) values ('{ORG_B}','HACK');", "row-level security")


def test_cannot_insert_visit_into_another_practice():
    must_fail("a_pract", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data) "
              f"values ('{ORG_B}','{PAT['B1']}','2024-01-01','first_visit','1.0','{{}}');",
              "row-level security", "Choose an open branch of this practice")  # practice B's branches are not visible


def test_cannot_attach_own_visit_to_another_practices_patient():
    must_fail("a_pract", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data) "
              f"values ('{ORG_A}','{PAT['B1']}','2024-01-01','first_visit','1.0','{{}}');", "foreign key")


def test_cannot_update_another_practices_rows():
    assert scalar("a_pract", f"with u as (update visits set visit_date='2000-01-01' where id='{VIS['B_draft']}' "
                  f"returning 1) select count(*) from u;") == "0"
    assert scalar("a_pract", f"with u as (update patients set code='X' where id='{PAT['B1']}' "
                  f"returning 1) select count(*) from u;") == "0"


def test_cannot_move_a_visit_to_another_practice():
    # The guard trigger ignores attempts to change org or patient, so the update is harmless;
    # what matters is that the row is still in practice A afterwards.
    as_user("a_pract", f"update visits set org_id='{ORG_B}' where id='{VIS['A_draft']}';")
    scalar("a_pract", f"update visits set visit_date='2024-03-03', patient_id='{PAT['A2']}' where id='{VIS['A_draft']}';")
    assert count("b_pract", "visits", f"id = '{VIS['A_draft']}'") == 0
    assert scalar("a_pract", f"select org_id || '/' || patient_id from visits where id='{VIS['A_draft']}';") \
        == f"{ORG_A}/{PAT['A1']}"


def test_cannot_read_other_practices_audit_log():
    # practitioners see no audit rows; admins only their own practice's
    scalar("a_pract", f"update visits set visit_date='2024-05-05' where id='{VIS['A_draft']}';")
    scalar("b_pract", f"update visits set visit_date='2024-05-05' where id='{VIS['B_draft']}';")
    assert count("a_pract", "audit_log") == 0
    assert count("a_admin", "audit_log", f"org_id = '{ORG_B}'") == 0
    assert count("a_admin", "audit_log", f"org_id = '{ORG_A}'") >= 1


# ---- no deletion, no tampering ----------------------------------------------------------------

@pytest.mark.parametrize("table", ["visits", "patients", "patient_identity", "formulary", "patient_consents",
                                   "organizations", "memberships", "audit_log", "scans", "visit_reviews",
                                   "practice_staff"])
def test_nothing_can_be_deleted(table):
    must_fail("a_admin", f"delete from {table};", "permission denied")


def test_consents_are_append_only():
    must_fail("a_pract", "update patient_consents set status='withdrawn';", "permission denied")


def test_audit_log_cannot_be_written_by_the_app():
    must_fail("a_admin", f"insert into audit_log(org_id,action) values ('{ORG_A}','fake');", "permission denied")


def test_practice_ai_settings_cannot_be_changed_by_the_app():
    must_fail("a_admin", "update organizations set allow_pooled_training = true;", "permission denied")


def test_shared_vocabulary_is_read_only():
    assert count("a_pract", "terminology", "kind = 'medicine' and code = 'm1'") == 1
    must_fail("a_admin", "insert into terminology(kind,code,label_en) values ('medicine','x','x');", "permission denied")


def test_cannot_touch_migration_bookkeeping():
    must_fail("a_admin", "select * from schema_migrations;", "permission denied")


# ---- roles -----------------------------------------------------------------------------------

def test_data_entry_can_add_visit_but_it_is_always_a_draft_with_true_author():
    vid = scalar("a_entry",
                 f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data,status,entered_by) "
                 f"values ('{ORG_A}','{PAT['A1']}','2024-02-02','follow_up','1.0','{{}}','verified','{USERS['a_pract'][0]}') "
                 f"returning id;")
    assert scalar("a_pract", f"select status || '/' || entered_by from visits where id='{vid}';") \
        == f"draft/{USERS['a_entry'][0]}"


def test_data_entry_can_edit_drafts_but_not_verified_visits():
    assert scalar("a_entry", f"with u as (update visits set visit_date='2024-04-04' where id='{VIS['A_draft']}' "
                  f"returning 1) select count(*) from u;") == "1"
    assert scalar("a_entry", f"with u as (update visits set visit_date='2024-04-04' where id='{VIS['A_ver']}' "
                  f"returning 1) select count(*) from u;") == "0"


def test_data_entry_cannot_verify():
    must_fail("a_entry", f"update visits set status='verified' where id='{VIS['A_draft']}';")


def test_admin_cannot_verify_only_practitioners_can():
    must_fail("a_admin", f"update visits set status='verified' where id='{VIS['A_draft']}';",
              "Only a practitioner can verify")


def test_practitioner_can_verify_and_is_recorded():
    # use a fresh draft so other tests are unaffected
    vid = scalar("a_entry", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data) "
                 f"values ('{ORG_A}','{PAT['A2']}','2024-06-06','first_visit','1.0','{{}}') returning id;")
    scalar("a_pract", f"update visits set status='verified' where id='{vid}';")
    assert scalar("a_pract", f"select status || '/' || verified_by from visits where id='{vid}';") \
        == f"verified/{USERS['a_pract'][0]}"


def test_verifier_cannot_be_rewritten():
    scalar("a_pract", f"update visits set verified_by='{USERS['a_entry'][0]}' where id='{VIS['A_ver']}';")
    assert scalar("a_pract", f"select coalesce(verified_by::text,'none') from visits where id='{VIS['A_ver']}';") \
        != USERS["a_entry"][0]


def test_only_practitioners_and_admins_record_consent():
    ins = (f"insert into patient_consents(org_id,patient_id,purpose,status,given_by,notice_version) "
           f"values ('{ORG_A}','{PAT['A1']}','care_record','given','patient','n1');")
    must_fail("a_entry", ins, "row-level security")
    scalar("a_pract", ins)
    must_fail("a_pract", ins.replace(ORG_A, ORG_B).replace(PAT["A1"], PAT["B1"]), "row-level security")


def test_writes_create_audit_rows():
    vid = scalar("a_entry", f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data) "
                 f"values ('{ORG_A}','{PAT['A1']}','2024-07-07','follow_up','1.0','{{}}') returning id;")
    assert count("a_admin", "audit_log", f"row_id = '{vid}' and action = 'INSERT' "
                 f"and user_id = '{USERS['a_entry'][0]}'") == 1


# ---- AI eligibility gate ----------------------------------------------------------------------

def test_ai_eligibility_view_only_returns_verified_consented_allowed_visits():
    # Practice A allows training. A_ver has current consent (eligible). A2_ver's consent was withdrawn. Drafts never qualify.
    ids = set(scalar("a_pract", "select id from ai_eligible_for_training;").split())
    assert ids == {VIS["A_ver"]}


def test_ai_eligibility_view_respects_practice_setting_and_isolation():
    # Practice B has a verified, consented visit, but has not allowed training.
    assert scalar("b_pract", "select count(*) from ai_eligible_for_training;") == "0"
    # A user from A never sees B's rows through the view either.
    assert scalar("a_pract", f"select count(*) from ai_eligible_for_training where org_id='{ORG_B}';") == "0"


# ---- consent (003) -----------------------------------------------------------------------------

def _consent(org, pat, purpose, status, extra_cols="", extra_vals=""):
    return (f"insert into patient_consents(org_id,patient_id,purpose,status,given_by,notice_version{extra_cols}) "
            f"values ('{org}','{pat}','{purpose}','{status}','patient','n1'{extra_vals});")


def test_withdrawal_in_the_same_transaction_wins():
    # Both rows share one transaction, so they get the same recorded_at. The later one must still win.
    scalar("a_pract", _consent(ORG_A, PAT["A1"], "ai_decision_support", "given")
           + _consent(ORG_A, PAT["A1"], "ai_decision_support", "withdrawn"))
    assert scalar("a_pract", f"select status from patient_consent_current where patient_id='{PAT['A1']}' "
                  f"and purpose='ai_decision_support';") == "withdrawn"


def test_consent_cannot_be_recorded_in_someone_elses_name_or_backdated():
    out = scalar("a_pract", _consent(ORG_A, PAT["A2"], "care_record", "given", ",recorded_by,recorded_at",
                                     f",'{USERS['a_admin'][0]}','2020-01-01'")
                 .replace(";", " returning recorded_by || '|' || (recorded_at > now() - interval '1 minute');"))
    assert out == f"{USERS['a_pract'][0]}|true"


def test_consent_order_cannot_be_set_by_the_app():
    must_fail("a_pract", _consent(ORG_A, PAT["A2"], "care_record", "given", ",seq", ",1"), "seq")


def test_recording_consent_creates_an_audit_row():
    cid = scalar("a_pract", _consent(ORG_A, PAT["A2"], "pooled_training", "given").replace(";", " returning id;"))
    assert count("a_admin", "audit_log", f"row_id='{cid}' and table_name='patient_consents' "
                 f"and user_id='{USERS['a_pract'][0]}'") == 1


def test_current_consent_view_is_isolated_by_practice():
    assert count("a_pract", "patient_consent_current", f"org_id='{ORG_B}'") == 0
    assert count("b_pract", "patient_consent_current", f"org_id='{ORG_A}'") == 0
    assert count("b_pract", "patient_consent_current", f"patient_id='{PAT['B1']}'") >= 1
    assert scalar("a_pract", f"select status from patient_consent_current where patient_id='{PAT['A2']}' "
                  f"and purpose='ai_model_training';") == "withdrawn"


def test_patients_have_no_separate_consent_status():
    must_fail("a_pract", "select consent_status from patients;", "does not exist")


# ---- codes (003) -------------------------------------------------------------------------------

def test_visit_type_is_stored_as_a_code():
    ins = (f"insert into visits(org_id,patient_id,visit_date,visit_type,schema_version,data) "
           f"values ('{ORG_A}','{PAT['A1']}','2024-08-08','{{t}}','2.0','{{{{}}}}');")
    must_fail("a_entry", ins.format(t="First visit"), "visits_visit_type_check")
    scalar("a_entry", ins.format(t="follow_up"))
