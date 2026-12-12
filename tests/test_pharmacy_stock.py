"""Migration 020: pharmacy stock (batches, the movement ledger, reorder levels). Dummy data only.

Stock is kept per branch in batches; a batch's stock is the sum of its movements, which are never
changed or deleted, and every movement is in the audit log. Admins and pharmacists receive and adjust
stock; practitioners can see it; nobody else can, and another practice never can."""
import pytest
from conftest import ORG_B, Result, _psql

pytestmark = pytest.mark.usefixtures("db")

# Practice P, made here so nothing in it changes what other test files count.
ORG = "3f000000-0000-0000-0000-00000000003f"
F = {"admin": "3f100000-0000-0000-0000-000000000001", "pharm": "3f100000-0000-0000-0000-000000000002",
     "pract": "3f100000-0000-0000-0000-000000000003", "entry": "3f100000-0000-0000-0000-000000000004",
     "front": "3f100000-0000-0000-0000-000000000005", "therapist": "3f100000-0000-0000-0000-000000000006"}
ROLES = {"admin": "admin", "pharm": "pharmacist", "pract": "practitioner", "entry": "data_entry",
         "front": "front_desk", "therapist": "therapist"}
OTHERS = {"b_admin": "b1000000-0000-0000-0000-000000000001"}
MAIN = "3f600000-0000-0000-0000-000000000001"
SECOND = "3f600000-0000-0000-0000-000000000002"
CLOSED = "3f600000-0000-0000-0000-000000000003"
MED = {"ashwa": "3f700000-0000-0000-0000-000000000001", "triphala": "3f700000-0000-0000-0000-000000000002",
       "retired": "3f700000-0000-0000-0000-000000000003"}
B_MAIN_SQL = f"(select id from branches where org_id = '{ORG_B}' and is_main)"


@pytest.fixture(scope="module", autouse=True)
def practice_f(db):
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG}', 'Practice P (dummy, pharmacy tests)');",
           f"insert into branches(id, org_id, name, is_main) values ('{MAIN}', '{ORG}', 'Main branch', true),"
           f"('{SECOND}', '{ORG}', 'Second branch', false);",
           f"insert into branches(id, org_id, name, is_main, status) values ('{CLOSED}', '{ORG}', 'Old branch', false, 'closed');",
           f"insert into formulary(id, org_id, name) values ('{MED['ashwa']}', '{ORG}', 'Ashwagandha churna (dummy)'),"
           f"('{MED['triphala']}', '{ORG}', 'Triphala vati (dummy)');",
           f"insert into formulary(id, org_id, name, active) values ('{MED['retired']}', '{ORG}', 'Old medicine (dummy)', false);"]
    for name, uid in F.items():
        sql.append(f"insert into users(id, email) values ('{uid}', 'p_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{uid}', '{ORG}', '{{{ROLES[name]}}}');")
    _psql("\n".join(sql))


def as_user(name, sql):
    uid = F.get(name) or OTHERS[name]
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


def receive(who, batch, qty, expires="2030-06-30", med="ashwa", branch=MAIN, unit="g"):
    return f"select receive_stock('{ORG}', '{branch}', '{MED[med]}', '{batch}', '{expires}', '{unit}', {qty}, 'INV-1', null);"


def on_hand(batch_id):
    return int(_psql(f"select coalesce(sum(quantity), 0) from stock_movements where batch_id = '{batch_id}';").stdout)


def test_a_pharmacist_receives_stock_into_a_batch_and_more_of_the_same_batch_adds_to_it():
    b = ok("pharm", receive("pharm", " ab 101 ", 500))
    assert ok("pharm", receive("pharm", "AB 101", 250)) == b
    assert on_hand(b) == 750
    row = ok("pharm", f"select batch_no, unit, on_hand, expired, medicine from batch_stock where id = '{b}';")
    assert row == "AB 101|g|750|f|Ashwagandha churna (dummy)"


def test_an_admin_may_receive_stock_too():
    ok("admin", receive("admin", "ADM-1", 10))


def test_the_same_batch_number_must_keep_its_expiry_date_and_unit():
    ok("pharm", receive("pharm", "EXP-1", 5, expires="2031-01-31"))
    fails("pharm", receive("pharm", "EXP-1", 5, expires="2031-02-28"), "was received here before")


def test_all_batches_of_a_medicine_use_one_unit():
    ok("pharm", receive("pharm", "TV-1", 100, med="triphala", unit="tablet"))
    fails("pharm", receive("pharm", "TV-2", 100, med="triphala", unit="g"), "already counted in tablet")


def test_stock_is_received_only_for_an_active_medicine_at_an_open_branch():
    fails("pharm", receive("pharm", "R-1", 5, med="retired"), "from the practice's list")
    fails("pharm", receive("pharm", "C-1", 5, branch=CLOSED), "open branch")


def test_received_quantity_must_be_positive():
    fails("pharm", receive("pharm", "Z-1", 0), "more than 0")
    fails("pharm", receive("pharm", "Z-1", -5), "more than 0")


def test_only_admins_and_pharmacists_receive_and_adjust_stock():
    for who in ("pract", "entry", "front", "therapist"):
        fails(who, receive(who, f"NO-{who}", 5))
    b = ok("pharm", receive("pharm", "ADJ-ROLES", 20))
    for who in ("pract", "entry", "front", "therapist"):
        fails(who, f"insert into stock_movements(org_id, batch_id, kind, quantity, reason) values "
                   f"('{ORG}', '{b}', 'adjusted', -1, 'damaged');")
    assert on_hand(b) == 20


def test_practitioners_see_stock_but_other_roles_do_not():
    ok("pharm", receive("pharm", "SEE-1", 7))
    assert ok("pract", f"select count(*) > 0 from batch_stock where org_id = '{ORG}';") == "t"
    for who in ("entry", "front", "therapist"):
        assert ok(who, "select count(*) from stock_batches;") == "0"
        assert ok(who, "select count(*) from stock_movements;") == "0"
        assert ok(who, "select count(*) from batch_stock;") == "0"
        assert ok(who, "select count(*) from stock_levels;") == "0"


def test_another_practice_sees_nothing_and_cannot_touch_this_stock():
    b = ok("pharm", receive("pharm", "ISO-1", 30))
    assert ok("b_admin", f"select count(*) from stock_batches where org_id = '{ORG}';") == "0"
    assert ok("b_admin", f"select count(*) from batch_stock where org_id = '{ORG}';") == "0"
    assert ok("b_admin", f"select count(*) from stock_movements where org_id = '{ORG}';") == "0"
    # Writing into practice F's rows, or pointing B's rows at F's batch, branch or medicine, fails.
    fails("b_admin", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason) values "
                     f"('{ORG}', '{b}', 'adjusted', -30, 'damaged');")
    fails("b_admin", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason) values "
                     f"('{ORG_B}', '{b}', 'adjusted', -30, 'damaged');")
    fails("b_admin", f"select receive_stock('{ORG}', '{MAIN}', '{MED['ashwa']}', 'B-1', '2030-01-01', 'g', 5);")
    fails("b_admin", f"select receive_stock('{ORG_B}', {B_MAIN_SQL}, '{MED['ashwa']}', 'B-1', '2030-01-01', 'g', 5);")
    fails("b_admin", f"insert into stock_batches(org_id, branch_id, medicine_id, batch_no, expires_on, unit) values "
                     f"('{ORG_B}', '{MAIN}', '{MED['ashwa']}', 'B-2', '2030-01-01', 'g');")
    fails("b_admin", f"insert into stock_levels(org_id, branch_id, medicine_id, reorder_level) values "
                     f"('{ORG_B}', {B_MAIN_SQL}, '{MED['ashwa']}', 5);")
    assert on_hand(b) == 30


def test_adjustments_need_a_reason_and_cannot_take_stock_below_zero():
    b = ok("pharm", receive("pharm", "ADJ-1", 10))
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity) values ('{ORG}', '{b}', 'adjusted', -1);")
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason) values "
                   f"('{ORG}', '{b}', 'adjusted', -11, 'damaged');", "Not enough stock")
    ok("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason, note) values "
                f"('{ORG}', '{b}', 'adjusted', -4, 'damaged', 'Two packs wet');")
    ok("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason) values "
                f"('{ORG}', '{b}', 'adjusted', 1, 'count_correction');")
    assert on_hand(b) == 7


def test_a_received_movement_cannot_be_negative_or_carry_a_reason():
    b = ok("pharm", receive("pharm", "REC-1", 10))
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity) values ('{ORG}', '{b}', 'received', -3);")
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason) values "
                   f"('{ORG}', '{b}', 'received', 3, 'damaged');")


def test_expired_stock_shows_as_expired_and_can_be_written_off():
    b = ok("pharm", receive("pharm", "OLD-1", 12, expires="2020-01-31"))
    assert ok("pharm", f"select expired from batch_stock where id = '{b}';") == "t"
    ok("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason) values "
                f"('{ORG}', '{b}', 'adjusted', -12, 'expired');")
    assert on_hand(b) == 0


def test_a_batch_is_usable_on_its_expiry_date_in_india():
    today = _psql("select today_in_india();").stdout.strip()
    b = ok("pharm", receive("pharm", "TODAY-1", 3, expires=today))
    assert ok("pharm", f"select expired from batch_stock where id = '{b}';") == "f"


def test_nobody_changes_or_deletes_batches_or_movements():
    b = ok("pharm", receive("pharm", "LOCK-1", 10))
    fails("admin", f"update stock_batches set expires_on = '2040-01-01' where id = '{b}';", "permission denied")
    fails("admin", f"update stock_movements set quantity = 1000 where batch_id = '{b}';", "permission denied")
    fails("admin", f"delete from stock_movements where batch_id = '{b}';", "permission denied")
    fails("admin", f"delete from stock_batches where id = '{b}';", "permission denied")
    assert on_hand(b) == 10


def test_who_made_a_movement_and_when_is_set_by_the_database():
    b = ok("pharm", receive("pharm", "WHO-1", 10))
    ok("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason, created_by, created_at) values "
                f"('{ORG}', '{b}', 'adjusted', -1, 'damaged', '{F['admin']}', '2001-01-01');")
    rows = _psql(f"select created_by, created_at > now() - interval '1 minute' from stock_movements "
                 f"where batch_id = '{b}' and kind = 'adjusted';").stdout.strip()
    assert rows == f"{F['pharm']}|t"


def test_every_movement_is_in_the_audit_log():
    b = ok("pharm", receive("pharm", "AUD-1", 10))
    ok("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, reason) values "
                f"('{ORG}', '{b}', 'adjusted', -2, 'damaged');")
    missing = _psql(f"select count(*) from stock_movements m where m.batch_id = '{b}' and not exists "
                    f"(select 1 from audit_log a where a.table_name = 'stock_movements' and a.row_id = m.id "
                    f"and a.action = 'INSERT' and a.org_id = m.org_id and a.user_id = m.created_by);").stdout.strip()
    assert missing == "0"
    assert _psql(f"select count(*) from audit_log where table_name = 'stock_batches' and row_id = '{b}';").stdout.strip() == "1"


def test_reorder_levels_are_set_by_admins_and_pharmacists_per_branch():
    ok("pharm", f"insert into stock_levels(org_id, branch_id, medicine_id, reorder_level) values "
                f"('{ORG}', '{MAIN}', '{MED['triphala']}', 50);")
    ok("admin", f"update stock_levels set reorder_level = 60 where branch_id = '{MAIN}' and medicine_id = '{MED['triphala']}';")
    ok("pharm", f"insert into stock_levels(org_id, branch_id, medicine_id, reorder_level) values "
                f"('{ORG}', '{SECOND}', '{MED['triphala']}', 10);")
    # A practitioner's change finds no row to change.
    assert ok("pract", f"with u as (update stock_levels set reorder_level = 1 where branch_id = '{MAIN}' returning 1) "
                       f"select count(*) from u;") == "0"
    assert _psql(f"select reorder_level from stock_levels where branch_id = '{MAIN}' and medicine_id = '{MED['triphala']}';").stdout.strip() == "60"
    fails("pharm", f"insert into stock_levels(org_id, branch_id, medicine_id, reorder_level) values "
                   f"('{ORG}', '{MAIN}', '{MED['ashwa']}', -1);")
    # Moving a reorder level to another medicine or branch is ignored.
    ok("pharm", f"update stock_levels set medicine_id = '{MED['ashwa']}' where branch_id = '{SECOND}';")
    assert _psql(f"select medicine_id from stock_levels where branch_id = '{SECOND}';").stdout.strip() == MED["triphala"]


def test_renaming_a_medicine_keeps_its_stock():
    b = ok("pharm", receive("pharm", "REN-1", 9, med="triphala", unit="tablet"))
    ok("admin", f"update formulary set name = 'Triphala vati 500 mg (dummy)' where id = '{MED['triphala']}';")
    ok("admin", f"update formulary set id = gen_random_uuid() where id = '{MED['triphala']}';")
    assert ok("pharm", f"select medicine, on_hand from batch_stock where id = '{b}';") == "Triphala vati 500 mg (dummy)|9"


# Migration 021: transfers between branches -------------------------------------------------------

def transfer(batch_id, qty, dest=SECOND):
    return f"select transfer_stock('{ORG}', '{batch_id}', '{dest}', {qty}, 'For the weekend clinic');"


def batch_at(branch, batch_no):
    return _psql(f"select id from stock_batches where branch_id = '{branch}' and batch_no = '{batch_no}';").stdout.strip()


def test_a_transfer_moves_stock_into_the_same_batch_at_the_other_branch():
    b = ok("pharm", receive("pharm", "TR-1", 100))
    there = ok("pharm", transfer(b, 30))
    assert there == batch_at(SECOND, "TR-1") and there != b
    assert on_hand(b) == 70 and on_hand(there) == 30
    assert ok("pharm", f"select medicine_id, expires_on, unit from stock_batches where id = '{there}';") == \
        f"{MED['ashwa']}|2030-06-30|g"
    # A second transfer adds to the same batch there, and stock can come back.
    assert ok("admin", transfer(b, 10)) == there
    assert ok("pharm", transfer(there, 5, dest=MAIN)) == b
    assert on_hand(b) == 65 and on_hand(there) == 35
    kinds = _psql(f"select kind, quantity from stock_movements where transfer_id is not null and batch_id in ('{b}', '{there}') "
                  f"order by created_at, quantity;").stdout.split()
    assert kinds == ["transfer_out|-30", "transfer_in|30", "transfer_out|-10", "transfer_in|10", "transfer_out|-5", "transfer_in|5"]


def test_a_transfer_cannot_send_more_than_there_is_expired_stock_or_to_the_same_or_a_closed_branch():
    b = ok("pharm", receive("pharm", "TR-2", 10))
    fails("pharm", transfer(b, 11), "Not enough stock")
    fails("pharm", transfer(b, 0), "more than 0")
    fails("pharm", transfer(b, 1, dest=MAIN), "different branch")
    fails("pharm", transfer(b, 1, dest=CLOSED), "open branch")
    old = ok("pharm", receive("pharm", "TR-OLD", 10, expires="2020-03-31"))
    fails("pharm", transfer(old, 1), "expired on 2020-03-31 and cannot be sent")
    assert on_hand(b) == 10 and on_hand(old) == 10
    assert batch_at(SECOND, "TR-2") == ""


def test_a_transfer_is_refused_when_the_batch_at_the_other_branch_differs():
    ok("pharm", receive("pharm", "TR-3", 5, branch=SECOND, expires="2031-01-31"))
    b = ok("pharm", receive("pharm", "TR-3", 5, expires="2031-02-28"))
    fails("pharm", transfer(b, 1), "different expiry date or unit")


def test_transfers_are_for_admins_and_pharmacists_in_their_own_practice():
    b = ok("pharm", receive("pharm", "TR-4", 10))
    for who in ("pract", "entry", "front", "therapist"):
        fails(who, transfer(b, 1))
    fails("b_admin", transfer(b, 1))
    fails("b_admin", f"select transfer_stock('{ORG_B}', '{b}', {B_MAIN_SQL}, 1);")
    assert on_hand(b) == 10


def test_stock_cannot_be_made_from_nothing_with_a_lone_or_unequal_transfer():
    b = ok("pharm", receive("pharm", "TR-5", 10))
    there = ok("pharm", transfer(b, 1))
    lone_in = (f"insert into stock_movements(org_id, batch_id, kind, quantity, transfer_id) values "
               f"('{ORG}', '{there}', 'transfer_in', 500, gen_random_uuid());")
    fails("pharm", lone_in, "same stock into another")
    t = "'7f000000-0000-0000-0000-000000000001'"
    unequal = (f"insert into stock_movements(org_id, batch_id, kind, quantity, transfer_id) values "
               f"('{ORG}', '{b}', 'transfer_out', -1, {t}), ('{ORG}', '{there}', 'transfer_in', 50, {t});")
    fails("pharm", unequal, "same stock into another")
    other_med = ok("pharm", receive("pharm", "TR-5V", 10, med="triphala", unit="tablet", branch=SECOND))
    t2 = "'7f000000-0000-0000-0000-000000000002'"
    mismatched = (f"insert into stock_movements(org_id, batch_id, kind, quantity, transfer_id) values "
                  f"('{ORG}', '{b}', 'transfer_out', -1, {t2}), ('{ORG}', '{other_med}', 'transfer_in', 1, {t2});")
    fails("pharm", mismatched, "same stock into another")
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity) values ('{ORG}', '{there}', 'transfer_in', 5);")
    assert on_hand(b) == 9 and on_hand(there) == 1 and on_hand(other_med) == 10


def test_both_sides_of_a_transfer_are_in_the_audit_log():
    b = ok("pharm", receive("pharm", "TR-6", 10))
    there = ok("pharm", transfer(b, 4))
    n = _psql(f"select count(*) from stock_movements m join audit_log a on a.table_name = 'stock_movements' "
              f"and a.row_id = m.id and a.action = 'INSERT' where m.transfer_id is not null and m.batch_id in ('{b}', '{there}');").stdout.strip()
    assert n == "2"
