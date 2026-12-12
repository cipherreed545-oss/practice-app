"""Migration 040: panchakarma programmes. Dummy data only.

A 15-day programme books every session with a therapist and a room together, without clashes, or
books nothing; no session starts without the patient's recorded consent; each finished session
updates the package balance; therapists start and finish their own sessions and write notes; practice
B never sees practice G's programmes."""
import pytest
from conftest import Result, _psql

pytestmark = pytest.mark.usefixtures("db")

# Practice G, made here so these rows do not change what other test files count.
ORG = "e7000000-0000-0000-0000-0000000000e7"
G = {"admin": ("e7100000-0000-0000-0000-000000000001", "admin"),
     "pract": ("e7100000-0000-0000-0000-000000000002", "practitioner"),
     "visiting": ("e7100000-0000-0000-0000-000000000003", "visiting_practitioner"),
     "front": ("e7100000-0000-0000-0000-000000000004", "front_desk"),
     "ther": ("e7100000-0000-0000-0000-000000000005", "therapist"),
     "ther2": ("e7100000-0000-0000-0000-000000000006", "therapist"),
     "entry": ("e7100000-0000-0000-0000-000000000007", "data_entry"),
     "pharm": ("e7100000-0000-0000-0000-000000000008", "pharmacist")}
OTHERS = {"b_admin": "b1000000-0000-0000-0000-000000000001", "b_pract": "b1000000-0000-0000-0000-000000000002"}
P1 = "e7200000-0000-0000-0000-000000000001"
P2 = "e7200000-0000-0000-0000-000000000002"
P3 = "e7200000-0000-0000-0000-000000000003"
OIL = "e7300000-0000-0000-0000-000000000001"


def uid(name):
    return G[name][0] if name in G else OTHERS[name]


@pytest.fixture(scope="module", autouse=True)
def practice_g(db):
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG}', 'Practice G (dummy, programme tests)');",
           f"insert into branches(org_id, name, is_main) values ('{ORG}', 'Main branch', true);",
           f"insert into patients(id, org_id, code) values ('{P1}', '{ORG}', 'G-001'), ('{P2}', '{ORG}', 'G-002'), "
           f"('{P3}', '{ORG}', 'G-003');",
           f"insert into formulary(id, org_id, name) values ('{OIL}', '{ORG}', 'Dummy massage oil');"]
    for name, (u, role) in G.items():
        sql.append(f"insert into users(id, email) values ('{u}', 'prog_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{u}', '{ORG}', '{{{role}}}');")
        sql.append(f"insert into practice_staff values ('{ORG}', '{u}', 'G {name} (dummy)');")
    _psql("\n".join(sql))
    # Plenty of the oil, which sessions take from stock when they start (migration 041).
    ok("pharm", f"select receive_stock('{ORG}', '{main_branch()}', '{OIL}', 'OIL-G', '2031-06-30', 'ml', 100000);")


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


def main_branch(org=ORG):
    return q(f"select id from branches where org_id = '{org}' and is_main;")


def add_room(name):
    return ok("admin", f"insert into rooms(org_id, branch_id, name) values ('{ORG}', '{main_branch()}', '{name}') returning id;")


ITEMS_15 = ([(d, 1, "preparation", "Snehapana", 30, None) for d in range(1, 4)]
            + [(d, 1, "preparation", "Abhyanga", 45, 50) for d in range(4, 6)]
            + [(d, 2, "preparation", "Swedana", 20, None) for d in range(4, 6)]
            + [(d, 1, "main", "Virechana", 60, None) for d in range(6, 11)]
            + [(d, 1, "recovery", "Samsarjana karma", 30, None) for d in range(11, 16)])


def add_template(name, days=15, items=ITEMS_15, user="pract"):
    rows = ",\n".join(
        f"('{ORG}', :'tid', {d}, {pos}, '{phase}', '{therapy}', {mins}, "
        f"{('null, null' if oil is None else f"'{OIL}', {oil}")})" for d, pos, phase, therapy, mins, oil in items)
    out = ok(user, f"insert into programme_templates(org_id, name, days) values ('{ORG}', '{name}', {days}) returning id as tid \\gset\n"
                   f"insert into programme_template_items(org_id, template_id, day_no, position, phase, therapy, minutes, "
                   f"oil_medicine_id, oil_quantity) values {rows};\n select :'tid';")
    return out.splitlines()[-1]


def plan(template, patient=P1, start="today_in_india() + 1", user="pract"):
    return ok(user, f"select plan_programme('{ORG}', '{main_branch()}', '{patient}', '{template}', {start});")


def book_all(prog, ther, room, at, user="pract"):
    return as_user(user, f"select * from book_programme_sessions('{prog}', '{uid(ther)}', '{room}', '{at}');")


def balance(prog):
    return q(f"select sessions_included, done, cancelled, remaining, booked from programme_balance where id = '{prog}';")


def session_appt(prog, day, pos=1):
    return q(f"select appointment_id from programme_sessions where programme_id = '{prog}' and day_no = {day} and position = {pos};")


def set_status(user, appt, status):
    return as_user(user, f"update appointments set status = '{status}' where id = '{appt}' returning status;")


def consent(prog, status="given", user="pract"):
    return ok(user, f"insert into programme_consents(org_id, programme_id, patient_id, status, given_by, notice_version) "
                    f"values ('{ORG}', '{prog}', '{P1}', '{status}', 'patient', 'draft-2026-12') returning id;")


@pytest.fixture(scope="module")
def template15():
    return add_template("Virechana 15 days (dummy)")


@pytest.fixture(scope="module")
def short_template():
    return add_template("One day Abhyanga (dummy)", days=1,
                        items=[(1, 1, "main", "Abhyanga", 45, 40), (1, 2, "main", "Swedana", 15, None)])


# ---- templates --------------------------------------------------------------------------------------

def test_who_reads_and_manages_templates(template15):
    for user in ("admin", "pract", "visiting", "ther"):
        assert ok(user, f"select count(*) from programme_template_items where template_id = '{template15}';") == "17", user
    for user in ("front", "entry", "pharm", "b_admin"):
        assert ok(user, "select count(*) from programme_templates;") == "0", user
    for user in ("visiting", "ther", "front", "pharm"):
        fails(user, f"insert into programme_templates(org_id, name, days) values ('{ORG}', 'Not allowed {user}', 3);",
              "row-level security")


def test_template_therapies_cannot_change_once_saved(template15):
    fails("pract", f"insert into programme_template_items(org_id, template_id, day_no, position, phase, therapy, minutes) "
                   f"values ('{ORG}', '{template15}', 2, 5, 'main', 'Late addition', 30);", "cannot be changed once saved")
    fails("pract", f"update programme_template_items set minutes = 10 where template_id = '{template15}';", "permission denied")
    ok("pract", f"update programme_templates set days = 3, name = 'Renamed' where id = '{template15}';")
    assert q(f"select name, days from programme_templates where id = '{template15}';") == "Virechana 15 days (dummy)|15"


def test_template_days_and_oils_are_checked():
    fails("pract", f"insert into programme_templates(org_id, name, days) values ('{ORG}', 'Too short (dummy)', 2) returning id as tid \\gset\n"
                   f"insert into programme_template_items(org_id, template_id, day_no, position, phase, therapy, minutes) "
                   f"values ('{ORG}', :'tid', 3, 1, 'main', 'Abhyanga', 30);", "after the end")
    fails("pract", f"insert into programme_templates(org_id, name, days) values ('{ORG}', 'Odd oil (dummy)', 2) returning id as tid \\gset\n"
                   f"insert into programme_template_items(org_id, template_id, day_no, position, phase, therapy, minutes, oil_medicine_id) "
                   f"values ('{ORG}', :'tid', 1, 1, 'main', 'Abhyanga', 30, '{OIL}');", "oil_quantity", "check constraint")


def test_retired_template_cannot_be_planned():
    t = add_template("To retire (dummy)", days=1, items=[(1, 1, "main", "Shirodhara", 45, None)], user="admin")
    ok("admin", f"update programme_templates set status = 'retired' where id = '{t}';")
    fails("pract", f"select plan_programme('{ORG}', '{main_branch()}', '{P1}', '{t}', today_in_india() + 1);", "still in use")


# ---- planning ---------------------------------------------------------------------------------------

def test_planning_copies_the_template_into_sessions(template15):
    prog = plan(template15, patient=P3, user="visiting")
    assert balance(prog) == "17|0|0|17|0"
    assert q(f"select string_agg(distinct phase, ',' order by phase) from programme_sessions where programme_id = '{prog}';") \
        == "main,preparation,recovery"
    assert q(f"select count(*) from programme_sessions where programme_id = '{prog}' and oil_medicine_id = '{OIL}';") == "2"


def test_only_practitioners_and_admins_plan(template15):
    for user in ("ther", "front", "pharm", "entry"):
        fails(user, f"select plan_programme('{ORG}', '{main_branch()}', '{P1}', '{template15}', today_in_india() + 1);",
              "Only practitioners and admins")


def test_a_programme_cannot_start_in_the_past_or_in_another_practice(template15):
    fails("pract", f"select plan_programme('{ORG}', '{main_branch()}', '{P1}', '{template15}', today_in_india() - 1);", "passed")
    fails("b_pract", f"select plan_programme('{ORG}', '{main_branch()}', '{P1}', '{template15}', today_in_india() + 1);",
          "Only practitioners and admins")


def test_sessions_cannot_be_added_or_changed_after_planning(template15):
    prog = plan(template15, patient=P3)
    fails("pract", f"insert into programme_sessions(org_id, programme_id, day_no, position, phase, therapy, minutes) "
                   f"values ('{ORG}', '{prog}', 1, 9, 'main', 'Extra', 30);", "only when the programme is planned")
    ok("pract", f"update programme_sessions set therapy = 'Changed', minutes = 5 where programme_id = '{prog}';")
    assert q(f"select count(*) from programme_sessions where programme_id = '{prog}' and therapy = 'Changed';") == "0"
    ok("pract", f"update therapy_programmes set sessions_included = 99, start_date = start_date + 3 where id = '{prog}';")
    assert balance(prog).startswith("17|")


# ---- booking ----------------------------------------------------------------------------------------

def test_a_15_day_programme_books_every_session_with_a_therapist_and_a_room(template15):
    room = add_room("Panchakarma room 1")
    prog = plan(template15)
    r = book_all(prog, "ther", room, "07:00")
    assert r.ok, r.err
    assert len(r.rows) == 17
    assert balance(prog) == "17|0|0|17|17"
    # One therapy appointment per session, each on its programme day, with the same therapist and room;
    # the second session of a day follows the first.
    rows = q(f"select count(distinct a.id), bool_and(a.kind = 'therapy' and a.staff_id = '{uid('ther')}' and a.room_id = '{room}' "
             f"and (a.starts_at at time zone 'Asia/Kolkata')::date = p.start_date + s.day_no - 1 "
             f"and a.ends_at - a.starts_at = make_interval(mins => s.minutes)) "
             f"from programme_sessions s join therapy_programmes p on p.id = s.programme_id "
             f"join appointments a on a.id = s.appointment_id where s.programme_id = '{prog}';")
    assert rows == "17|t"
    assert q(f"select to_char(a.starts_at at time zone 'Asia/Kolkata', 'HH24:MI') from programme_sessions s "
             f"join appointments a on a.id = s.appointment_id where s.programme_id = '{prog}' and s.day_no = 4 order by s.position;") \
        == "07:00\n07:45"
    # Booking again changes nothing: every session already holds its appointment.
    r = book_all(prog, "ther", room, "07:00")
    assert r.ok and r.rows == [], r.err


def test_a_clash_books_nothing_and_names_the_days(template15):
    room = add_room("Panchakarma room 2")
    first = plan(template15)
    assert book_all(first, "ther2", room, "09:00").ok
    second = plan(template15, patient=P2)
    # The same therapist at the same time, in another room: every day clashes, nothing is booked.
    other_room = add_room("Panchakarma room 3")
    r = book_all(second, "ther2", other_room, "09:10")
    assert not r.ok
    assert "Nothing was booked" in r.err and "day 1 (" in r.err and "day 15 (" in r.err
    assert "the therapist already has an appointment" in r.err
    assert balance(second) == "17|0|0|17|0"
    # The same room with another therapist clashes too.
    r = book_all(second, "ther", room, "09:00")
    assert not r.ok and "the room is already booked" in r.err
    assert balance(second) == "17|0|0|17|0"
    # Later in the day it fits.
    assert book_all(second, "ther2", other_room, "13:00").ok
    assert balance(second) == "17|0|0|17|17"


def test_leave_on_one_day_stops_the_whole_booking(short_template, template15):
    room = add_room("Panchakarma room 4")
    prog = plan(template15, patient=P2)
    ok("front", f"insert into blocked_times(org_id, staff_id, kind, starts_at, ends_at) values ('{ORG}', '{uid('ther')}', 'leave', "
                f"((today_in_india() + 5)::timestamp + time '00:00') at time zone 'Asia/Kolkata', "
                f"((today_in_india() + 5)::timestamp + time '23:59') at time zone 'Asia/Kolkata');")
    r = book_all(prog, "ther", room, "16:00")
    assert not r.ok and "day 5 (" in r.err and "blocked" in r.err and "day 4 (" not in r.err
    assert balance(prog) == "17|0|0|17|0"


def test_only_practitioners_and_admins_book_programmes(short_template):
    room = add_room("Panchakarma room 5")
    prog = plan(short_template, patient=P2)
    for user in ("front", "ther", "pharm"):
        r = book_all(prog, "ther", room, "10:00", user=user)
        assert not r.ok and ("Only practitioners and admins" in r.err or "not in the practice" in r.err), (user, r.err)


def test_a_session_appointment_stays_on_its_day(short_template):
    room = add_room("Panchakarma room 6")
    prog = plan(short_template, patient=P2)
    assert book_all(prog, "ther", room, "11:00").ok
    appt = session_appt(prog, 1)
    fails("front", f"update appointments set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' "
                   f"where id = '{appt}';", "stays on")
    ok("front", f"update appointments set starts_at = starts_at + interval '3 hours', ends_at = ends_at + interval '3 hours' "
                f"where id = '{appt}';")


def test_a_cancelled_appointment_frees_the_session_to_be_booked_again(short_template):
    room = add_room("Panchakarma room 7")
    prog = plan(short_template, patient=P2)
    assert book_all(prog, "ther", room, "12:00").ok
    appt = session_appt(prog, 1)
    assert set_status("front", appt, "cancelled").ok
    assert balance(prog) == "2|0|0|2|1"
    r = as_user("pract", f"select book_programme_session(id, '{uid('ther2')}', '{room}', "
                         f"((today_in_india() + 1)::timestamp + time '12:00') at time zone 'Asia/Kolkata') "
                         f"from programme_sessions where programme_id = '{prog}' and position = 1;")
    assert r.ok, r.err
    assert balance(prog) == "2|0|0|2|2"
    assert session_appt(prog, 1) != appt
    # A session that holds a live appointment cannot be linked to another.
    fails("pract", f"select book_programme_session(id, '{uid('ther2')}', '{room}', "
                   f"((today_in_india() + 1)::timestamp + time '15:00') at time zone 'Asia/Kolkata') "
                   f"from programme_sessions where programme_id = '{prog}' and position = 1;", "already booked")


# ---- consent, running sessions, notes and the balance --------------------------------------------------

_hours = iter(range(0, 24))   # each of today's programmes gets its own hour with therapist 'ther'


@pytest.fixture()
def today_programme(short_template):
    """A one-day programme today, both sessions booked with therapist 'ther' and checked in."""
    n = next(_hours)
    room = add_room(f"Today room {n}")
    prog = plan(short_template, start="today_in_india()")
    r = book_all(prog, "ther", room, f"{n:02d}:00")
    assert r.ok, r.err
    for pos in (1, 2):
        assert set_status("front", session_appt(prog, 1, pos), "checked_in").ok
    return prog


def test_no_session_starts_without_consent(today_programme):
    appt = session_appt(today_programme, 1)
    for user in ("ther", "pract"):
        r = set_status(user, appt, "in_consult")
        assert not r.ok and "consent" in r.err, (user, r.err)
    consent(today_programme)
    assert set_status("ther", appt, "in_consult").ok


def test_withdrawn_consent_stops_later_sessions(today_programme):
    consent(today_programme)
    assert set_status("ther", session_appt(today_programme, 1, 1), "in_consult").ok
    consent(today_programme, "withdrawn")
    r = set_status("ther", session_appt(today_programme, 1, 2), "in_consult")
    assert not r.ok and "consent" in r.err


def test_consent_is_add_only_and_recorded_by_clinicians(today_programme):
    for user in ("ther", "front", "pharm", "b_pract"):
        fails(user, f"insert into programme_consents(org_id, programme_id, patient_id, status, given_by, notice_version) "
                    f"values ('{ORG}', '{today_programme}', '{P1}', 'given', 'patient', 'x');", "row-level security", "not in the practice")
    cid = consent(today_programme)
    fails("pract", f"update programme_consents set status = 'withdrawn' where id = '{cid}';", "permission denied")
    assert q(f"select recorded_by from programme_consents where id = '{cid}';") == uid("pract")


def test_finished_sessions_update_the_balance_and_complete_the_programme(today_programme):
    consent(today_programme, user="admin")
    first, second = session_appt(today_programme, 1, 1), session_appt(today_programme, 1, 2)
    assert set_status("ther", first, "in_consult").ok
    assert balance(today_programme) == "2|0|0|2|2"
    assert set_status("ther", first, "done").ok
    assert balance(today_programme) == "2|1|0|1|1"
    assert q(f"select status from therapy_programmes where id = '{today_programme}';") == "active"
    assert set_status("pract", second, "in_consult").ok
    assert set_status("pract", second, "done").ok
    assert balance(today_programme) == "2|2|0|0|0"
    assert q(f"select status from therapy_programmes where id = '{today_programme}';") == "completed"


def test_therapists_only_start_and_finish_their_own_sessions(today_programme):
    consent(today_programme)
    appt = session_appt(today_programme, 1)
    r = set_status("ther2", appt, "in_consult")
    assert r.ok and r.rows == [], "another therapist must not reach the appointment"
    assert set_status("ther", appt, "cancelled").ok is False
    fails("ther", f"update appointments set ends_at = ends_at + interval '5 minutes' where id = '{appt}';",
          "front desk changes bookings", "Only a booked appointment can be moved")
    assert set_status("ther", appt, "in_consult").ok
    # Therapists still cannot start a consultation with a practitioner, or book.
    fails("ther", f"insert into appointments(org_id, branch_id, patient_id, kind, staff_id, starts_at, ends_at) values "
                  f"('{ORG}', '{main_branch()}', '{P1}', 'in_clinic', '{uid('pract')}', now() + interval '1 day', "
                  f"now() + interval '1 day 30 minutes');", "row-level security")


def test_session_notes(today_programme):
    sess = q(f"select id from programme_sessions where programme_id = '{today_programme}' and position = 1;")
    note = f"insert into session_notes(org_id, session_id, note) values ('{ORG}', '{sess}', 'Dummy note: tolerated well') returning id;"
    fails("ther", note, "once the session has started")
    consent(today_programme)
    assert set_status("ther", session_appt(today_programme, 1), "in_consult").ok
    ok("ther", note)
    fails("ther2", note, "Only the therapist giving this session")
    ok("pract", note)
    for user in ("front", "pharm", "entry"):
        fails(user, note, "row-level security", "not in the practice")
    assert ok("ther2", f"select count(*) from session_notes where session_id = '{sess}';") == "2"
    fails("ther", f"update session_notes set note = 'changed' where session_id = '{sess}';", "permission denied")


def test_cancelling_a_session_and_stopping_a_programme(template15):
    room = add_room("Panchakarma room 8")
    prog = plan(template15, patient=P2)
    assert book_all(prog, "ther2", room, "20:00").ok
    appt = session_appt(prog, 2)
    fails("pract", f"select cancel_programme_session(id, '') from programme_sessions where programme_id = '{prog}' and day_no = 2;",
          "reason")
    ok("pract", f"select cancel_programme_session(id, 'Patient unwell (dummy)') from programme_sessions "
                f"where programme_id = '{prog}' and day_no = 2;")
    assert q(f"select status from appointments where id = '{appt}';") == "cancelled"
    assert balance(prog) == "17|0|1|16|16"
    ok("pract", f"select stop_programme('{prog}', 'Patient travelling (dummy)');")
    assert balance(prog) == "17|0|17|0|0"
    assert q(f"select count(*) from appointments a join programme_sessions s on s.appointment_id = a.id "
             f"where s.programme_id = '{prog}' and a.status <> 'cancelled';") == "0"
    fails("pract", f"select stop_programme('{prog}', 'again');", "Only an active programme")
    fails("pract", f"insert into programme_consents(org_id, programme_id, patient_id, status, given_by, notice_version) "
                   f"values ('{ORG}', '{prog}', '{P2}', 'given', 'patient', 'x');", "stopped")


# ---- who sees what, and isolation ---------------------------------------------------------------------

def test_front_desk_checks_in_programme_sessions_without_seeing_the_programme(today_programme):
    for table in ("therapy_programmes", "programme_sessions", "programme_consents", "session_notes", "programme_balance"):
        for user in ("front", "pharm", "entry"):
            assert ok(user, f"select count(*) from {table};") == "0", (table, user)
    # The appointments were checked in by front desk in the fixture.
    assert q(f"select count(*) from appointments a join programme_sessions s on s.appointment_id = a.id "
             f"where s.programme_id = '{today_programme}' and a.status = 'checked_in';") == "2"


def test_practice_b_sees_and_changes_nothing(template15):
    prog = plan(template15, patient=P3)
    for table in ("programme_templates", "programme_template_items", "therapy_programmes", "programme_sessions",
                  "programme_consents", "session_notes", "programme_balance"):
        for user in ("b_admin", "b_pract"):
            assert ok(user, f"select count(*) from {table} where org_id = '{ORG}';") == "0", (table, user)
    assert ok("b_pract", f"update therapy_programmes set status = 'stopped', stop_reason = 'x' where id = '{prog}' returning id;") == ""
    fails("b_pract", f"select stop_programme('{prog}', 'x');", "Only an active programme")
    fails("b_pract", f"select * from book_programme_sessions('{prog}', '{uid('ther')}', null, '10:00');", "not in the practice")
    b_org = q(f"select org_id from memberships where user_id = '{uid('b_pract')}';")
    fails("b_pract", f"insert into programme_consents(org_id, programme_id, patient_id, status, given_by, notice_version) "
                     f"values ('{b_org}', '{prog}', '{P3}', 'given', 'patient', 'x');", "not in the practice", "foreign key")
    assert q(f"select status from therapy_programmes where id = '{prog}';") == "active"


def test_session_of_appointment_answers_only_inside_the_callers_practice(today_programme):
    appt = session_appt(today_programme, 1)
    assert ok("front", f"select count(*) from session_of_appointment('{appt}');") == "1"
    assert ok("b_admin", f"select count(*) from session_of_appointment('{appt}');") == "0"


def test_programme_reads_can_be_logged():
    ok("pract", f"select log_access('{ORG}', 'programmes', '{P1}', null, 1);")
    assert q(f"select count(*) from access_log where org_id = '{ORG}' and kind = 'programmes';") == "1"
