"""Migration 041: oils for panchakarma sessions come out of pharmacy stock. Dummy data only.

When a session with an oil starts, its oil is taken from the programme branch's usable stock, the
batch that expires first first; without enough usable oil the session does not start; unused oil
goes back into the same batch; therapists never read the stock itself."""
import pytest
from conftest import Result, _psql

pytestmark = pytest.mark.usefixtures("db")

ORG = "e7b00000-0000-0000-0000-0000000000e7"
MAIN = "e7b00000-0000-0000-0000-0000000000b1"
SECOND = "e7b00000-0000-0000-0000-0000000000b2"
U = {"admin": ("e7b10000-0000-0000-0000-000000000001", "admin"),
     "pract": ("e7b10000-0000-0000-0000-000000000002", "practitioner"),
     "front": ("e7b10000-0000-0000-0000-000000000003", "front_desk"),
     "ther": ("e7b10000-0000-0000-0000-000000000004", "therapist"),
     "pharm": ("e7b10000-0000-0000-0000-000000000005", "pharmacist")}
PATIENTS = [f"e7b20000-0000-0000-0000-{i:012d}" for i in range(1, 16)]
OIL = "e7b30000-0000-0000-0000-000000000001"
OIL2 = "e7b30000-0000-0000-0000-000000000002"
_patients = iter(PATIENTS)
_hours = iter(range(0, 24))


def uid(name):
    return U[name][0] if name in U else "b1000000-0000-0000-0000-000000000001"


def as_user(name, sql):
    script = ("begin;\nset local role practice_app;\n"
              f"select set_config('app.user_id', '{uid(name)}', true) as _x \\gset\n{sql}\ncommit;\n")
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


@pytest.fixture(scope="module", autouse=True)
def practice(db):
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG}', 'Practice O (dummy, programme oil tests)');",
           f"insert into branches(id, org_id, name, is_main) values ('{MAIN}', '{ORG}', 'Main branch', true), "
           f"('{SECOND}', '{ORG}', 'Second branch', false);",
           f"insert into formulary(id, org_id, name) values ('{OIL}', '{ORG}', 'Dummy massage oil'), ('{OIL2}', '{ORG}', 'Dummy head oil');"]
    sql.append("insert into patients(id, org_id, code) values " +
               ", ".join(f"('{p}', '{ORG}', 'O-{i:03d}')" for i, p in enumerate(PATIENTS, 1)) + ";")
    for name, (u, role) in U.items():
        sql.append(f"insert into users(id, email) values ('{u}', 'oil_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{u}', '{ORG}', '{{{role}}}');")
        sql.append(f"insert into practice_staff values ('{ORG}', '{u}', 'O {name} (dummy)');")
    _psql("\n".join(sql))
    for batch, qty, expires, med, branch in (("OLD", 500, "2020-01-31", OIL, MAIN), ("EARLY", 60, "2029-01-31", OIL, MAIN),
                                             ("LATE", 1000, "2031-06-30", OIL, MAIN), ("THERE", 1000, "2031-06-30", OIL, SECOND),
                                             ("HEAD", 30, "2031-06-30", OIL2, MAIN)):
        ok("pharm", f"select receive_stock('{ORG}', '{branch}', '{med}', '{batch}', '{expires}', 'ml', {qty});")


def batch(no, branch=MAIN):
    return q(f"select id from stock_batches where org_id = '{ORG}' and branch_id = '{branch}' and batch_no = '{no}';")


def on_hand(no, branch=MAIN):
    return int(q(f"select batch_on_hand('{batch(no, branch)}');"))


def today_session(oil=OIL, quantity=50, consent=True):
    """A one-day programme today with one oil therapy, booked with 'ther' and checked in. Returns (session, appointment, programme)."""
    n = next(_hours)
    patient = next(_patients)
    room = ok("admin", f"insert into rooms(org_id, branch_id, name) values ('{ORG}', '{MAIN}', 'Oil room {n}') returning id;")
    tpl = ok("pract", f"insert into programme_templates(org_id, name, days) values ('{ORG}', 'Oil day {n}', 1) returning id as tid \\gset\n"
                      f"insert into programme_template_items(org_id, template_id, day_no, position, phase, therapy, minutes, "
                      f"oil_medicine_id, oil_quantity) values ('{ORG}', :'tid', 1, 1, 'main', 'Abhyanga', 45, '{oil}', {quantity});\n"
                      f"select :'tid';").splitlines()[-1]
    prog = ok("pract", f"select plan_programme('{ORG}', '{MAIN}', '{patient}', '{tpl}', today_in_india());")
    ok("pract", f"select * from book_programme_sessions('{prog}', '{uid('ther')}', '{room}', '{n:02d}:00');")
    sess, appt = q(f"select id, appointment_id from programme_sessions where programme_id = '{prog}';").split("|")
    ok("front", f"update appointments set status = 'checked_in' where id = '{appt}';")
    if consent:
        ok("pract", f"insert into programme_consents(org_id, programme_id, patient_id, status, given_by, notice_version) "
                    f"values ('{ORG}', '{prog}', '{patient}', 'given', 'patient', 'practice-form-2026-12');")
    return sess, appt, prog


def start(appt, user="ther"):
    return as_user(user, f"update appointments set status = 'in_consult' where id = '{appt}' returning status;")


def used(sess):
    return q(f"select b.batch_no, -m.quantity from stock_movements m join stock_batches b on b.id = m.batch_id "
             f"where m.programme_session_id = '{sess}' and m.kind = 'session_use' order by b.expires_on;").splitlines()


def test_starting_a_session_takes_its_oil_from_the_batch_that_expires_first_never_expired():
    early, late, old = on_hand("EARLY"), on_hand("LATE"), on_hand("OLD")
    sess, appt, _ = today_session(quantity=50)
    assert start(appt).ok
    assert used(sess) == ["EARLY|50"]
    assert (on_hand("EARLY"), on_hand("LATE"), on_hand("OLD")) == (early - 50, late, old)
    # The next session runs over into the next batch, and never touches the expired one.
    sess2, appt2, _ = today_session(quantity=50)
    assert start(appt2).ok
    assert used(sess2) == ["EARLY|10", "LATE|40"]
    assert on_hand("OLD") == old
    who = q(f"select distinct created_by from stock_movements where programme_session_id = '{sess2}';")
    assert who == uid("ther")


def test_finishing_does_not_take_the_oil_again():
    sess, appt, _ = today_session(quantity=20)
    assert start(appt).ok
    ok("ther", f"update appointments set status = 'done' where id = '{appt}';")
    assert len(used(sess)) == 1


def test_without_enough_usable_oil_the_session_does_not_start_and_nothing_is_taken():
    head = on_hand("HEAD")
    sess, appt, _ = today_session(oil=OIL2, quantity=head + 1)
    err = start(appt).err
    assert "Not enough usable Dummy head oil" in err and f"{head} ml are left" in err, err
    assert q(f"select status from appointments where id = '{appt}';") == "checked_in"
    assert used(sess) == [] and on_hand("HEAD") == head


def test_no_oil_is_taken_without_consent():
    early = on_hand("LATE")
    sess, appt, _ = today_session(quantity=5, consent=False)
    assert "consent" in start(appt).err
    assert used(sess) == [] and on_hand("LATE") == early


def test_unused_oil_goes_back_into_the_same_batch_never_more_than_was_taken():
    sess, appt, prog = today_session(quantity=30)
    assert start(appt).ok
    [line] = used(sess)
    no = line.split("|")[0]
    before = on_hand(no)
    for user in ("ther", "pract", "front"):
        fails(user, f"select return_session_oil('{sess}', '{batch(no)}', 5);", "Only admins and pharmacists")
    ok("pharm", f"select return_session_oil('{sess}', '{batch(no)}', 10, 'Bottle left over (dummy)');")
    assert on_hand(no) == before + 10
    fails("pharm", f"select return_session_oil('{sess}', '{batch(no)}', 21);", "Only 20 ml")
    fails("pharm", f"select return_session_oil('{sess}', '{batch('HEAD')}', 1);", "not the oil of the session")
    # What the programme shows: 20 ml still used from that batch.
    assert ok("ther", f"select batch_no, used from programme_oil_used('{prog}');").strip() == f"{no}|20"


def test_nobody_adds_session_movements_by_hand():
    sess, appt, _ = today_session(quantity=5)
    for user in ("pharm", "admin", "ther"):
        fails(user, f"insert into stock_movements(org_id, batch_id, kind, quantity, programme_session_id) "
                    f"values ('{ORG}', '{batch('LATE')}', 'session_use', -5, '{sess}');",
              "row-level security", "permission denied", "not in the practice")
    # Other kinds of movement never carry a session.
    fails("pharm", f"insert into stock_movements(org_id, batch_id, kind, quantity, programme_session_id) "
                   f"values ('{ORG}', '{batch('LATE')}', 'received', 5, '{sess}');", "stock_movements_session_check")


def test_the_oil_comes_from_the_programme_branch_only():
    # Plenty of oil at the second branch does not help a session at the main branch.
    early = [on_hand(b) for b in ("EARLY", "LATE")]
    total = sum(early)
    sess, appt, _ = today_session(quantity=total + 1)
    assert "Not enough usable Dummy massage oil" in start(appt).err
    assert on_hand("THERE", SECOND) == 1000


def test_therapists_still_cannot_read_stock_and_other_practices_see_nothing():
    sess, appt, prog = today_session(quantity=5)
    assert start(appt).ok
    assert ok("ther", f"select count(*) from stock_movements where programme_session_id = '{sess}';").strip() == "0"
    assert ok("ther", f"select count(*) from stock_batches where org_id = '{ORG}';").strip() == "0"
    assert ok("front", f"select count(*) from stock_movements where programme_session_id = '{sess}';").strip() == "0"
    fails("front", f"select * from programme_oil_used('{prog}');", "shown to admins")
    assert ok("b_admin", f"select count(*) from programme_oil_used('{prog}');").strip() == "0"
    fails("b_admin", f"select return_session_oil('{sess}', '{batch('LATE')}', 1);", "not in the practice")


def test_session_movements_are_in_the_audit_log_and_cannot_be_changed():
    sess, appt, _ = today_session(quantity=5)
    assert start(appt).ok
    mid = q(f"select id from stock_movements where programme_session_id = '{sess}';")
    assert q(f"select count(*) from audit_log where table_name = 'stock_movements' and row_id = '{mid}';") == "1"
    fails("pharm", f"update stock_movements set quantity = -1 where id = '{mid}';", "permission denied")
    fails("pharm", f"delete from stock_movements where id = '{mid}';", "permission denied")
