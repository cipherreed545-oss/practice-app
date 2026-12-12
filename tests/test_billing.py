"""Migration 050: billing. Dummy data only.

Invoices are built from appointments the patient came to, medicines dispensed from verified
prescriptions, packages and other price list items. An issued invoice is never changed or deleted:
mistakes are put right with credit notes. Payments (cash, UPI, card, recorded by hand) and refunds are
add-only. Numbers run per branch per financial year. GST rates are placeholders until an accountant
confirms them; the arithmetic is checked against docs/billing/gst-worked-examples.json."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from conftest import Result, _psql

pytestmark = pytest.mark.usefixtures("db")

ROOT = Path(__file__).resolve().parent.parent
EXAMPLES = json.loads((ROOT / "docs" / "billing" / "gst-worked-examples.json").read_text())

# Practice E, made here so nothing in it changes what other test files count.
ORG = "4e000000-0000-0000-0000-00000000004e"
F = {"admin": "4e100000-0000-0000-0000-000000000001", "pharm": "4e100000-0000-0000-0000-000000000002",
     "pract": "4e100000-0000-0000-0000-000000000003", "entry": "4e100000-0000-0000-0000-000000000004",
     "front": "4e100000-0000-0000-0000-000000000005", "therapist": "4e100000-0000-0000-0000-000000000006",
     "b_admin": "b1000000-0000-0000-0000-000000000001"}
ROLES = {"admin": "admin", "pharm": "pharmacist", "pract": "practitioner", "entry": "data_entry",
         "front": "front_desk", "therapist": "therapist"}
MAIN = "4e600000-0000-0000-0000-000000000001"     # registered for GST
SECOND = "4e600000-0000-0000-0000-000000000002"   # not registered
CLOSED = "4e600000-0000-0000-0000-000000000003"
GSTIN = "27ABCDE1234F1Z5"   # made-up, in the right shape
MED = {"vati": "4e700000-0000-0000-0000-000000000001", "churna": "4e700000-0000-0000-0000-000000000002"}
PAT = {"p1": "4e800000-0000-0000-0000-000000000001", "p2": "4e800000-0000-0000-0000-000000000002"}
VISIT = "4e900000-0000-0000-0000-000000000001"
ROOM = "4ea00000-0000-0000-0000-000000000001"
ITEMS = [{"medicine": "Dummy vati", "form": "vati_tablet", "dose": "1 tab", "frequency": "twice_daily", "days": 15},
         {"medicine": "Dummy churna", "form": "churna", "dose": "3 g", "frequency": "once_daily", "days": 10}]
DATA = {"complaints": {"chief": ["Secret complaint (dummy)"]}, "prescription": {"items": ITEMS}}


def india_today():
    return (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).date()


def fy(d):
    start = d.year if d.month >= 4 else d.year - 1
    return f"{start}-{(start + 1) % 100:02d}"


FY = fy(india_today())
FYN = FY.replace("-", "")


def jq(o):
    return json.dumps(o).replace("'", "''")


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


def q(sql):
    return _psql(sql).stdout.strip()


APPTS = {}


def appointment(key, kind="in_clinic", status="done", branch=MAIN, patient="p1"):
    """A raw appointment row (seeded without triggers), today in India."""
    import uuid
    aid = str(uuid.uuid4())
    start = f"{india_today()} 10:00+05:30"
    room = f"'{ROOM}'" if kind == "therapy" else "null"
    _psql("set session_replication_role = replica;\n"
          f"insert into appointments(id, org_id, branch_id, patient_id, kind, walk_in, staff_id, room_id, starts_at, ends_at, status) "
          f"values ('{aid}', '{ORG}', '{branch}', '{PAT[patient]}', '{kind}', true, '{F['pract']}', {room}, "
          f"'{start}', timestamptz '{start}' + interval '30 minutes', '{status}');")
    APPTS[key] = aid
    return aid


ITEM = {}


@pytest.fixture(scope="module", autouse=True)
def practice_e(db):
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG}', 'Practice E (dummy, billing tests)');",
           f"insert into branches(id, org_id, name, is_main, invoice_prefix, gstin) values "
           f"('{MAIN}', '{ORG}', 'Main branch', true, 'MB', '{GSTIN}'),"
           f"('{SECOND}', '{ORG}', 'Second branch', false, null, null);",
           f"insert into branches(id, org_id, name, is_main, status) values ('{CLOSED}', '{ORG}', 'Old branch', false, 'closed');",
           f"insert into rooms(id, org_id, branch_id, name) values ('{ROOM}', '{ORG}', '{MAIN}', 'Therapy room 1');",
           f"insert into formulary(id, org_id, name) values ('{MED['vati']}', '{ORG}', 'Dummy vati'),"
           f"('{MED['churna']}', '{ORG}', 'Dummy churna');",
           f"insert into patients(id, org_id, code) values ('{PAT['p1']}', '{ORG}', 'E-001'), ('{PAT['p2']}', '{ORG}', 'E-002');",
           f"insert into visits(id, org_id, patient_id, visit_date, visit_type, status, schema_version, data, branch_id) "
           f"values ('{VISIT}', '{ORG}', '{PAT['p1']}', '2026-12-01', 'follow_up', 'verified', '1.0', '{jq(DATA)}', '{MAIN}');"]
    for name, role in ROLES.items():
        sql.append(f"insert into users(id, email) values ('{F[name]}', 'billing_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{F[name]}', '{ORG}', '{{{role}}}');")
    _psql("\n".join(sql))
    for key, kind, name, price, extra in (("consult", "consultation", "Consultation", 50000, ""),
                                          ("therapy", "therapy", "Abhyanga (60 min)", 150000, ""),
                                          ("package", "package", "Panchakarma 15 days", 3000000, ", sessions"),
                                          ("other", "other", "Diet chart booklet", 11800, "")):
        cols = "org_id, kind, name, price_paise" + extra
        vals = f"'{ORG}', '{kind}', '{name}', {price}" + (", 15" if extra else "")
        ITEM[key] = ok("admin", f"insert into billing_items({cols}) values ({vals}) returning id;")
    ITEM["vati"] = ok("admin", f"insert into billing_items(org_id, kind, name, medicine_id, price_paise) values "
                               f"('{ORG}', 'medicine', '', '{MED['vati']}', 18000) returning id;")
    ITEM["churna"] = ok("admin", f"insert into billing_items(org_id, kind, name, medicine_id, price_paise) values "
                                 f"('{ORG}', 'medicine', 'Dummy churna 100 g', '{MED['churna']}', 21000) returning id;")
    for batch, qty, med, unit in (("V-1", 100, "vati", "tablet"), ("C-1", 50, "churna", "packet")):
        ok("pharm", f"select receive_stock('{ORG}', '{MAIN}', '{MED[med]}', '{batch}', '2031-01-31', '{unit}', {qty});")
    ok("pharm", f"select * from dispense('{ORG}', '{VISIT}', 0, '{MAIN}', 10);")
    ok("pharm", f"select * from dispense('{ORG}', '{VISIT}', 1, '{MAIN}', 4);")


def lines(*ls):
    return "'" + jq(list(ls)) + "'::jsonb"


def issue(who, lines_sql, branch=MAIN, patient="p1", note="null"):
    return f"select issue_invoice('{ORG}', '{branch}', '{PAT[patient]}', {lines_sql}, {note});"


def inv_row(inv):
    return q(f"select number, financial_year, document_type, coalesce(gstin, ''), taxable_paise, cgst_paise, sgst_paise, "
             f"total_paise, line_count from invoices where id = '{inv}';").split("|")


# ---- arithmetic ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("case", EXAMPLES["lines"], ids=[c["name"] for c in EXAMPLES["lines"]])
def test_line_amounts_match_the_worked_examples(case):
    out = q(f"select taxable, cgst, sgst, total from line_amounts({case['quantity']}, {case['unit_price']}, "
            f"{case['discount']}, {case['rate_bp']});")
    assert out == f"{case['taxable']}|{case['cgst']}|{case['sgst']}|{case['total']}"


def test_financial_years_run_from_april_to_march():
    assert q("select financial_year('2026-03-31'), financial_year('2026-04-01'), financial_year('2099-12-31');") == \
        "2025-26|2026-27|2099-00"


def test_gst_rates_are_placeholders_that_the_app_can_read_but_not_change():
    assert ok("front", "select count(*), bool_or(confirmed) from gst_rates;") == "5|f"
    fails("admin", "insert into gst_rates values ('other', '2030-01-01', 0, '9997', 'x', true);", "permission denied")
    fails("admin", "update gst_rates set rate_bp = 0;", "permission denied")


# ---- issuing --------------------------------------------------------------------------------------------

def test_an_invoice_from_a_consultation_and_dispensed_medicine_matches_the_worked_example():
    a = appointment("first")
    inv = ok("front", issue("front", lines({"item": ITEM["consult"], "appointment": a},
                                           {"item": ITEM["vati"], "quantity": 2, "visit": VISIT, "prescription_item": 0})))
    case = EXAMPLES["invoices"][0]
    number, year, kind, gstin, taxable, cgst, sgst, total, count = inv_row(inv)
    assert number.startswith(f"MB/{FYN}/") and len(number) <= 16
    assert (year, kind, gstin, count) == (FY, "tax_invoice", GSTIN, "2")
    assert [int(x) for x in (taxable, cgst, sgst, total)] == [case["taxable"], case["cgst"], case["sgst"], case["total"]]
    rows = q(f"select position, kind, description, quantity, gst_rate_bp, hsn_sac, total_paise from invoice_lines "
             f"where invoice_id = '{inv}' order by position;").splitlines()
    assert rows == ["0|consultation|Consultation|1|0|9993|50000", "1|medicine|Dummy vati|2|500|3004|36000"]
    assert q(f"select issued_by from invoices where id = '{inv}';") == F["front"]


def test_numbers_run_on_per_branch_and_year():
    a, b = appointment("n1"), appointment("n2")
    first = ok("front", issue("front", lines({"item": ITEM["consult"], "appointment": a})))
    second = ok("front", issue("front", lines({"item": ITEM["consult"], "appointment": b})))
    s1, s2 = (int(q(f"select seq from invoices where id = '{i}';")) for i in (first, second))
    assert s2 == s1 + 1
    assert inv_row(second)[0] == f"MB/{FYN}/{s2}"


def test_a_branch_without_a_gstin_charges_no_gst_and_issues_a_bill_of_supply():
    inv = ok("front", issue("front", lines({"item": ITEM["other"]}), branch=SECOND))
    number, _, kind, gstin, taxable, cgst, sgst, total, _ = inv_row(inv)
    assert (kind, gstin, taxable, cgst, sgst, total) == ("bill_of_supply", "", "11800", "0", "0", "11800")
    # A branch seeded with no prefix gets the next free one when it first issues.
    assert number.startswith("B1/") or number.startswith("B2/")


def test_a_registered_branch_with_only_exempt_lines_issues_a_bill_of_supply():
    inv = ok("front", issue("front", lines({"item": ITEM["package"]})))
    assert inv_row(inv)[2] == "bill_of_supply"
    assert q(f"select sessions from invoice_lines where invoice_id = '{inv}';") == "15"


def test_an_appointment_is_billed_once_and_only_after_the_patient_came():
    a = appointment("once")
    ok("front", issue("front", lines({"item": ITEM["consult"], "appointment": a})))
    fails("front", issue("front", lines({"item": ITEM["consult"], "appointment": a})), "already been billed")
    b = appointment("twice")
    fails("front", issue("front", lines({"item": ITEM["consult"], "appointment": b},
                                        {"item": ITEM["consult"], "appointment": b})), "already been billed")
    fails("front", issue("front", lines({"item": ITEM["consult"], "appointment": appointment("booked", status="booked")})),
          "patient came to")
    fails("front", issue("front", lines({"item": ITEM["consult"], "appointment": appointment("x", status="cancelled")})),
          "patient came to")
    fails("front", issue("front", lines({"item": ITEM["therapy"], "appointment": appointment("c1")})), "bill a therapy session")
    fails("front", issue("front", lines({"item": ITEM["consult"], "appointment": appointment("t1", kind="therapy")})),
          "bill a therapy session")
    fails("front", issue("front", lines({"item": ITEM["consult"], "appointment": appointment("other", branch=SECOND)})),
          "another branch")
    fails("front", issue("front", lines({"item": ITEM["consult"], "appointment": appointment("p2", patient="p2")})),
          "not this patient's")
    fails("front", issue("front", lines({"item": ITEM["consult"], "appointment": appointment("q2"), "quantity": 2})),
          "quantity 1")
    fails("front", issue("front", lines({"item": ITEM["other"], "appointment": appointment("o1")})),
          "consultation or a therapy")


def test_medicines_are_billed_only_from_what_was_dispensed_and_not_billed_yet():
    # 4 packets of churna were dispensed at the main branch for row 1.
    fails("front", issue("front", lines({"item": ITEM["churna"], "quantity": 5, "visit": VISIT, "prescription_item": 1})),
          "only 4 of")
    fails("front", issue("front", lines({"item": ITEM["churna"]})), "prescription row it was dispensed for")
    fails("front", issue("front", lines({"item": ITEM["vati"], "visit": VISIT, "prescription_item": 1})),
          "not the medicine on the prescription row")
    fails("front", issue("front", lines({"item": ITEM["churna"], "visit": VISIT, "prescription_item": 1}), branch=SECOND),
          "only 0 of")
    fails("front", issue("front", lines({"item": ITEM["consult"], "visit": VISIT, "prescription_item": 1})),
          "Only a medicine line", "only a medicine line")
    fails("front", issue("front", lines({"item": ITEM["churna"], "visit": VISIT, "prescription_item": 1}), patient="p2"),
          "not on this patient's visit")
    ok("front", issue("front", lines({"item": ITEM["churna"], "quantity": 3, "visit": VISIT, "prescription_item": 1})))
    fails("front", issue("front", lines({"item": ITEM["churna"], "quantity": 1, "visit": VISIT, "prescription_item": 1},
                                        {"item": ITEM["churna"], "quantity": 1, "visit": VISIT, "prescription_item": 1})),
          "only 0 of", "only 1 of")


def test_lines_are_checked():
    fails("front", issue("front", "'[]'::jsonb"), "at least one line")
    fails("front", issue("front", lines({"item": "00000000-0000-0000-0000-000000000000"})), "price list")
    fails("front", issue("front", lines({"item": "not-a-uuid"})), "not valid")
    fails("front", issue("front", lines({"item": ITEM["other"], "quantity": 0})), "between 1 and 10000")
    fails("front", issue("front", lines({"item": ITEM["other"], "discount": 11801})), "more than the line")
    fails("front", issue("front", lines({"item": ITEM["other"], "discount": -1})), "less than 0")
    fails("front", issue("front", lines({"item": ITEM["other"]}), branch=CLOSED), "open branch")
    fails("front", issue("front", lines(*([{"item": ITEM["other"]}] * 101))), "at most 100")


def test_a_retired_price_list_item_cannot_be_billed_but_its_old_lines_stay():
    item = ok("admin", f"insert into billing_items(org_id, kind, name, price_paise) values ('{ORG}', 'other', 'Old leaflet', 500) returning id;")
    inv = ok("front", issue("front", lines({"item": item})))
    ok("admin", f"update billing_items set active = false, price_paise = 900 where id = '{item}';")
    fails("front", issue("front", lines({"item": item})), "no longer on the price list")
    assert inv_row(inv)[7] == "500"


# ---- never changed ------------------------------------------------------------------------------------

def test_an_issued_invoice_can_never_be_changed_or_deleted_by_anyone():
    inv = ok("front", issue("front", lines({"item": ITEM["other"]})))
    for t, col in (("invoices", "total_paise"), ("invoice_lines", "total_paise")):
        where = f"id = '{inv}'" if t == "invoices" else f"invoice_id = '{inv}'"
        fails("admin", f"update {t} set {col} = 1 where {where};", "permission denied")
        fails("admin", f"delete from {t} where {where};", "permission denied")
        # Not even the table owner or a superuser.
        r = _psql(f"update {t} set {col} = 1 where {where};", check=False)
        assert r.returncode != 0 and "never changed or deleted" in r.stderr
        r = _psql(f"delete from {t} where {where};", check=False)
        assert r.returncode != 0 and "never changed or deleted" in r.stderr
    assert inv_row(inv)[7] == "11800"


def test_the_app_cannot_write_billing_records_except_through_the_functions():
    inv = ok("front", issue("front", lines({"item": ITEM["other"]})))
    fails("admin", f"insert into invoices(org_id, branch_id, patient_id, number, financial_year, seq, invoice_date, "
                   f"document_type, taxable_paise, cgst_paise, sgst_paise, total_paise, line_count, issued_by) values "
                   f"('{ORG}', '{MAIN}', '{PAT['p1']}', 'X/1', '{FY}', 999, current_date, 'bill_of_supply', 1, 0, 0, 1, 1, "
                   f"'{F['admin']}');", "permission denied")
    fails("admin", f"insert into invoice_lines(org_id, invoice_id, position, kind, item_id, description, quantity, "
                   f"unit_price_paise, discount_paise, gst_rate_bp, hsn_sac, taxable_paise, cgst_paise, sgst_paise, total_paise) "
                   f"values ('{ORG}', '{inv}', 5, 'other', '{ITEM['other']}', 'x', 1, 1, 0, 0, '9997', 1, 0, 0, 1);",
          "permission denied")
    fails("admin", f"insert into payments(org_id, branch_id, invoice_id, kind, method, amount_paise, received_by) values "
                   f"('{ORG}', '{MAIN}', '{inv}', 'payment', 'cash', 1, '{F['admin']}');", "permission denied")
    fails("admin", "select * from document_counters;", "permission denied")


def test_every_billing_record_is_in_the_audit_log():
    inv = ok("front", issue("front", lines({"item": ITEM["other"]})))
    ok("front", f"select record_payment('{ORG}', '{inv}', 'cash', 100);")
    ok("admin", f"select issue_credit_note('{ORG}', '{inv}', null, 'Billed by mistake (dummy)');")
    missing = q(f"select count(*) from (select id from invoices where org_id = '{ORG}' union all "
                f"select id from invoice_lines where org_id = '{ORG}' union all select id from credit_notes where org_id = '{ORG}' "
                f"union all select id from credit_note_lines where org_id = '{ORG}' union all "
                f"select id from payments where org_id = '{ORG}') x where not exists "
                f"(select 1 from audit_log a where a.row_id = x.id and a.action = 'INSERT');")
    assert missing == "0"


# ---- credit notes ---------------------------------------------------------------------------------------

def test_a_credit_note_cancels_lines_once_and_frees_them_to_be_billed_again():
    a = appointment("credit")
    inv = ok("front", issue("front", lines({"item": ITEM["consult"], "appointment": a}, {"item": ITEM["other"]})))
    fails("front", f"select issue_credit_note('{ORG}', '{inv}', '{{0}}', 'Wrong fee (dummy)');", "Only admins")
    fails("admin", f"select issue_credit_note('{ORG}', '{inv}', '{{0}}', '');", "Say why")
    fails("admin", f"select issue_credit_note('{ORG}', '{inv}', '{{2}}', 'Wrong fee (dummy)');", "lines that are on the invoice")
    cn = ok("admin", f"select issue_credit_note('{ORG}', '{inv}', '{{0}}', 'Wrong fee (dummy)');")
    number, total = q(f"select number, total_paise from credit_notes where id = '{cn}';").split("|")
    assert number.startswith(f"MB/CN{FYN}/") and len(number) <= 16 and total == "50000"
    fails("admin", f"select issue_credit_note('{ORG}', '{inv}', '{{0}}', 'Again (dummy)');", "already been credited")
    # The appointment can now be billed again, at the right fee.
    ok("front", issue("front", lines({"item": ITEM["consult"], "appointment": a, "discount": 10000})))
    cn2 = ok("admin", f"select issue_credit_note('{ORG}', '{inv}', null, 'Rest of it (dummy)');")
    assert q(f"select total_paise from credit_notes where id = '{cn2}';") == "11800"
    fails("admin", f"select issue_credit_note('{ORG}', '{inv}', null, 'Nothing left (dummy)');", "Every line")
    assert inv_row(inv)[7] == "61800"


def test_credited_medicine_can_be_billed_again():
    # Churna row 1: 4 dispensed; another test may have billed 3. Bill what is left, credit it, bill it again.
    left = int(q(f"select dispensed_at('{MAIN}', '{VISIT}', 1) - billed_at('{MAIN}', '{VISIT}', 1);"))
    if left == 0:
        pytest.skip("nothing left to bill")
    inv = ok("pharm", issue("pharm", lines({"item": ITEM["churna"], "quantity": left, "visit": VISIT, "prescription_item": 1})))
    ok("admin", f"select issue_credit_note('{ORG}', '{inv}', null, 'Wrong price (dummy)');")
    ok("pharm", issue("pharm", lines({"item": ITEM["churna"], "quantity": left, "visit": VISIT, "prescription_item": 1})))


# ---- payments ---------------------------------------------------------------------------------------------

def due(inv):
    return int(q(f"select total_paise - credited_paise - paid_paise + refunded_paise from invoice_balances where invoice_id = '{inv}';"))


def test_a_package_is_paid_in_parts_and_never_more_than_is_due():
    inv = ok("front", issue("front", lines({"item": ITEM["package"]}), patient="p2"))
    ok("front", f"select record_payment('{ORG}', '{inv}', 'upi', 1000000, 'UPI 123456789012');")
    ok("admin", f"select record_payment('{ORG}', '{inv}', 'cash', 500000);")
    assert due(inv) == 1500000
    fails("front", f"select record_payment('{ORG}', '{inv}', 'card', 1500001);", "Only Rs 15000.00 is still due")
    fails("front", f"select record_payment('{ORG}', '{inv}', 'cheque', 100);", "cash, UPI or card")
    fails("front", f"select record_payment('{ORG}', '{inv}', 'cash', 0);", "more than 0")
    fails("front", f"select record_payment('{ORG}', '{inv}', 'card', 100, '4111 1111 1111 1111');", "card number")
    ok("pharm", f"select record_payment('{ORG}', '{inv}', 'card', 1500000, 'Slip 42');")
    assert due(inv) == 0
    fails("front", f"select record_payment('{ORG}', '{inv}', 'cash', 1);", "Only Rs 0.00 is still due")
    for who in ("therapist", "entry", "b_admin"):
        fails(who, f"select record_payment('{ORG}', '{inv}', 'cash', 1);", "Only admins, practitioners")


def test_a_refund_is_only_for_money_paid_beyond_what_the_invoice_now_charges():
    inv = ok("front", issue("front", lines({"item": ITEM["other"]}, {"item": ITEM["other"]})))
    ok("front", f"select record_payment('{ORG}', '{inv}', 'cash', 23600);")
    fails("admin", f"select record_refund('{ORG}', '{inv}', 'cash', 1, 'Nothing to refund (dummy)');", "Only Rs 0.00")
    ok("admin", f"select issue_credit_note('{ORG}', '{inv}', '{{1}}', 'One booklet returned (dummy)');")
    fails("front", f"select record_refund('{ORG}', '{inv}', 'cash', 11800, 'Booklet returned (dummy)');", "Only admins")
    fails("admin", f"select record_refund('{ORG}', '{inv}', 'cash', 11800, '');", "Say why")
    fails("admin", f"select record_refund('{ORG}', '{inv}', 'cash', 11801, 'Booklet returned (dummy)');", "Only Rs 118.00")
    ok("admin", f"select record_refund('{ORG}', '{inv}', 'cash', 11800, 'Booklet returned (dummy)');")
    assert due(inv) == 0


def test_payments_can_never_be_changed_or_deleted():
    inv = ok("front", issue("front", lines({"item": ITEM["other"]})))
    pid = ok("front", f"select record_payment('{ORG}', '{inv}', 'cash', 100);")
    fails("admin", f"update payments set amount_paise = 1 where id = '{pid}';", "permission denied")
    r = _psql(f"delete from payments where id = '{pid}';", check=False)
    assert r.returncode != 0 and "never changed or deleted" in r.stderr


# ---- who --------------------------------------------------------------------------------------------------

def test_who_may_issue_and_read_invoices():
    for who in ("admin", "pract", "pharm", "front"):
        ok(who, issue(who, lines({"item": ITEM["other"]})))
        assert int(ok(who, f"select count(*) from invoices where org_id = '{ORG}';")) > 0
    for who in ("therapist", "entry"):
        fails(who, issue(who, lines({"item": ITEM["other"]})), "Only admins, practitioners, front desk")
        for t in ("invoices", "invoice_lines", "credit_notes", "payments", "billing_items"):
            assert ok(who, f"select count(*) from {t};") == "0", f"{who} can read {t}"
        fails(who, f"select * from billable_items('{ORG}', '{PAT['p1']}', '{MAIN}');", "Only admins")


def test_only_admins_change_the_price_list():
    for who in ("pract", "front", "pharm"):
        fails(who, f"insert into billing_items(org_id, kind, name, price_paise) values ('{ORG}', 'other', 'X', 1);",
              "row-level security")
        assert ok(who, f"update billing_items set price_paise = 1 where id = '{ITEM['other']}' returning id;") == ""
    fails("admin", f"insert into billing_items(org_id, kind, name, medicine_id, price_paise) values "
                   f"('{ORG}', 'medicine', 'Again', '{MED['vati']}', 1);", "billing_items_one_per_medicine")
    fails("admin", f"update billing_items set kind = 'other' where id = '{ITEM['consult']}';", "cannot change")
    fails("admin", f"insert into billing_items(org_id, kind, name, price_paise) values ('{ORG}', 'medicine', 'No med', 1);",
          "check constraint")
    fails("admin", f"delete from billing_items where id = '{ITEM['other']}';", "permission denied")
    assert q(f"select name from billing_items where id = '{ITEM['vati']}';") == "Dummy vati"


def test_billable_items_list_unbilled_appointments_and_medicines_without_the_visit():
    a = appointment("billable")
    rows = ok("front", f"select source, appointment_id, medicine, quantity from billable_items('{ORG}', '{PAT['p1']}', '{MAIN}');")
    assert f"appointment|{a}||1" in rows.splitlines()
    vati_left = int(q(f"select dispensed_at('{MAIN}', '{VISIT}', 0) - billed_at('{MAIN}', '{VISIT}', 0);"))
    if vati_left:
        assert f"dispensed||Dummy vati|{vati_left}" in rows.splitlines()
    assert "Secret complaint" not in rows
    ok("front", issue("front", lines({"item": ITEM["consult"], "appointment": a})))
    assert a not in ok("front", f"select appointment_id from billable_items('{ORG}', '{PAT['p1']}', '{MAIN}');")


# ---- branches ---------------------------------------------------------------------------------------------

def test_branch_prefix_and_gstin_are_checked_and_the_prefix_is_fixed_once_used():
    ok("front", issue("front", lines({"item": ITEM["other"]})))
    fails("admin", f"update branches set invoice_prefix = 'TOOLONG' where id = '{SECOND}';", "1 to 3 letters")
    fails("admin", f"update branches set gstin = 'NOT A GSTIN' where id = '{SECOND}';", "15 characters")
    fails("admin", f"update branches set invoice_prefix = 'MB' where id = '{CLOSED}';", "branches_unique_prefix")
    fails("admin", f"update branches set invoice_prefix = 'ZZ' where id = '{MAIN}';", "cannot change once")
    ok("admin", f"update branches set gstin = ' 27abcde1234f1z5 ' where id = '{CLOSED}';")
    assert q(f"select gstin from branches where id = '{CLOSED}';") == GSTIN
    new = ok("admin", f"insert into branches(org_id, name) values ('{ORG}', 'New branch (dummy)') returning invoice_prefix;")
    assert new.startswith("B")


# ---- GST report and isolation ---------------------------------------------------------------------------

def test_gst_report_lists_documents_by_rate_with_credit_notes_negative_for_admins_only():
    a = appointment("report")
    inv = ok("front", issue("front", lines({"item": ITEM["consult"], "appointment": a}, {"item": ITEM["other"]})))
    ok("admin", f"select issue_credit_note('{ORG}', '{inv}', '{{1}}', 'Report test (dummy)');")
    number = inv_row(inv)[0]
    rows = ok("admin", f"select document, number, invoice_number, gst_rate_bp, taxable_paise, cgst_paise, sgst_paise, total_paise "
                       f"from gst_report('{ORG}', current_date - 2, current_date + 2) where invoice_number = '{number}';").splitlines()
    assert f"invoice|{number}|{number}|0|50000|0|0|50000" in rows
    assert f"invoice|{number}|{number}|1800|10000|900|900|11800" in rows
    assert any(r.startswith("credit_note|") and r.endswith(f"|{number}|1800|-10000|-900|-900|-11800") for r in rows)
    for who in ("front", "pract", "pharm"):
        fails(who, f"select * from gst_report('{ORG}', current_date, current_date);", "Only admins")
    fails("admin", f"select * from gst_report('{ORG}', current_date, current_date - 1);", "up to 400 days")


def test_another_practice_sees_and_bills_nothing_here():
    inv = ok("front", issue("front", lines({"item": ITEM["other"]})))
    for t in ("invoices", "invoice_lines", "credit_notes", "credit_note_lines", "payments", "billing_items", "invoice_balances"):
        assert ok("b_admin", f"select count(*) from {t} where org_id = '{ORG}';") == "0", t
    fails("b_admin", issue("b_admin", lines({"item": ITEM["other"]})), "Only admins, practitioners")
    fails("b_admin", f"select record_payment('{ORG}', '{inv}', 'cash', 1);", "Only admins")
    fails("b_admin", f"select issue_credit_note('{ORG}', '{inv}', null, 'Not mine (dummy)');", "Only admins")
    fails("b_admin", f"select * from gst_report('{ORG}', current_date, current_date);", "Only admins")
    fails("b_admin", f"select * from billable_items('{ORG}', '{PAT['p1']}', '{MAIN}');", "Only admins")
    # Practice B's own invoice cannot name practice E's patient or item.
    org_b = "b0000000-0000-0000-0000-00000000000b"
    b_main = q(f"select id from branches where org_id = '{org_b}' and is_main;")
    fails("b_admin", f"select issue_invoice('{org_b}', '{b_main}', '{PAT['p1']}', {lines({'item': ITEM['other']})});",
          "not in the practice")
    b_pat = "b2000000-0000-0000-0000-000000000001"
    fails("b_admin", f"select issue_invoice('{org_b}', '{b_main}', '{b_pat}', {lines({'item': ITEM['other']})});",
          "price list")
