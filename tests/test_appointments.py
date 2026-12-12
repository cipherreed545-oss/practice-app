"""Migration 016: rooms, appointments, leave and blocked time, and the live queue. Dummy data only.

The database refuses double booking of a member of staff or a room, refuses bookings during leave or
blocked time, gives each check-in the day's next queue number at its branch, and lets front desk book
and check in without ever reading a visit. Practice B never sees practice F's calendar."""
import pytest
from conftest import ORG_B, Result, _psql

pytestmark = pytest.mark.usefixtures("db")

# Practice F, made here so these rows do not change what other test files count.
ORG = "da000000-0000-0000-0000-0000000000da"
F = {"admin": ("da100000-0000-0000-0000-000000000001", "admin"),
     "pract": ("da100000-0000-0000-0000-000000000002", "practitioner"),
     "pract2": ("da100000-0000-0000-0000-000000000003", "practitioner"),   # registration not checked
     "visiting": ("da100000-0000-0000-0000-000000000004", "visiting_practitioner"),
     "front": ("da100000-0000-0000-0000-000000000005", "front_desk"),
     "ther": ("da100000-0000-0000-0000-000000000006", "therapist"),
     "entry": ("da100000-0000-0000-0000-000000000007", "data_entry"),
     "pharm": ("da100000-0000-0000-0000-000000000008", "pharmacist")}
OTHERS = {"b_admin": "b1000000-0000-0000-0000-000000000001", "nobody": "c1000000-0000-0000-0000-000000000009"}
P1 = "da200000-0000-0000-0000-000000000001"
P2 = "da200000-0000-0000-0000-000000000002"
B_PATIENT = "b2000000-0000-0000-0000-000000000001"


def uid(name):
    return F[name][0] if name in F else OTHERS[name]


@pytest.fixture(scope="module", autouse=True)
def practice_f(db):
    sql = ["set session_replication_role = replica;",
           f"insert into organizations(id, name) values ('{ORG}', 'Practice F (dummy, appointment tests)');",
           f"insert into branches(org_id, name, is_main) values ('{ORG}', 'Main branch', true);",
           f"insert into branches(org_id, name) values ('{ORG}', 'Second branch (dummy)');",
           f"insert into patients(id, org_id, code) values ('{P1}', '{ORG}', 'F-001'), ('{P2}', '{ORG}', 'F-002');"]
    for name, (u, role) in F.items():
        sql.append(f"insert into users(id, email) values ('{u}', 'appt_{name}@example.test');")
        sql.append(f"insert into memberships(user_id, org_id, roles) values ('{u}', '{ORG}', '{{{role}}}');")
        sql.append(f"insert into practice_staff values ('{ORG}', '{u}', 'F {name} (dummy)');")
    sql.append(f"insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until, checked_at) values "
               f"('{ORG}', '{F['pract'][0]}', 'Dummy council', 'DUMMY-F-1', '2099-12-31', now()),"
               f"('{ORG}', '{F['visiting'][0]}', 'Dummy council', 'DUMMY-F-4', '2099-12-31', now()),"
               f"('{ORG}', '{F['pract2'][0]}', 'Dummy council', 'DUMMY-F-3', '2099-12-31', null);")
    _psql("\n".join(sql))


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


def main_branch(org=ORG):
    return _psql(f"select id from branches where org_id = '{org}' and is_main;").stdout.strip()


def second_branch():
    return _psql(f"select id from branches where org_id = '{ORG}' and not is_main;").stdout.strip()


def at(day, hhmm):
    """A time in India, `day` days from today."""
    return f"((today_in_india() + {day})::timestamp + time '{hhmm}') at time zone 'Asia/Kolkata'"


def add_room(name, branch=None):
    return ok("admin", f"insert into rooms(org_id, branch_id, name) values ('{ORG}', '{branch or main_branch()}', '{name}') returning id;")


def book(user="front", *, day, start, end, staff="pract", kind="in_clinic", room=None, patient=P1, branch=None, walk_in=False):
    staff_sql = "null" if staff is None else f"'{uid(staff)}'"
    room_sql = "null" if room is None else f"'{room}'"
    return as_user(user,
                   f"insert into appointments(org_id, branch_id, patient_id, kind, walk_in, staff_id, room_id, starts_at, ends_at) "
                   f"values ('{ORG}', '{branch or main_branch()}', '{patient}', '{kind}', {str(walk_in).lower()}, {staff_sql}, {room_sql}, "
                   f"{at(day, start)}, {at(day, end)}) returning id;")


def booked(**kw):
    r = book(**kw)
    assert r.ok, r.err
    return r.out.splitlines()[0]


def set_status(user, appt, status):
    return as_user(user, f"update appointments set status = '{status}' where id = '{appt}' returning status;")


# ---- who sees and books -----------------------------------------------------------------------------

def test_front_desk_and_clinicians_book_but_others_cannot():
    for i, user in enumerate(("front", "admin", "pract", "visiting")):
        r = book(user, day=1, start=f"0{i}:00", end=f"0{i}:30")
        assert r.ok, (user, r.err)
    for user in ("ther", "entry", "pharm"):
        r = book(user, day=1, start="05:00", end="05:30")
        assert not r.ok and "row-level security" in r.err, (user, r.err)


def test_who_sees_the_calendar():
    booked(day=2, start="09:00", end="09:30")
    for user in ("front", "admin", "pract", "visiting", "ther"):
        assert int(ok(user, f"select count(*) from appointments where org_id = '{ORG}';")) > 0, user
    for user in ("entry", "pharm"):
        assert ok(user, f"select count(*) from appointments;") == "0", user


def test_another_practice_sees_and_changes_nothing():
    booked(day=2, start="10:00", end="10:30")
    assert ok("b_admin", f"select count(*) from appointments where org_id = '{ORG}';") == "0"
    assert ok("b_admin", f"select count(*) from rooms where org_id = '{ORG}';") == "0"
    assert ok("b_admin", f"select count(*) from blocked_times where org_id = '{ORG}';") == "0"
    assert ok("nobody", "select count(*) from appointments;") == "0"
    assert ok("b_admin", f"with u as (update appointments set status = 'cancelled' where org_id = '{ORG}' returning 1) "
                         f"select count(*) from u;") == "0"
    fails("b_admin", f"insert into appointments(org_id, branch_id, patient_id, kind, staff_id, starts_at, ends_at) "
                     f"values ('{ORG}', '{main_branch()}', '{P1}', 'in_clinic', '{uid('pract')}', {at(3, '09:00')}, {at(3, '09:30')});",
          "row-level security", "Choose an open branch")


def test_a_booking_cannot_point_at_another_practices_patient_or_branch():
    fails("front", f"insert into appointments(org_id, branch_id, patient_id, kind, staff_id, starts_at, ends_at) "
                   f"values ('{ORG}', '{main_branch()}', '{B_PATIENT}', 'in_clinic', '{uid('pract')}', {at(3, '11:00')}, {at(3, '11:30')});",
          "foreign key")
    r = book(day=3, start="12:00", end="12:30", branch=main_branch(ORG_B))
    assert not r.ok and ("Choose an open branch" in r.err or "foreign key" in r.err), r.err
    # Practice B's practitioner is not a member of practice F.
    r = as_user("front", f"insert into appointments(org_id, branch_id, patient_id, kind, staff_id, starts_at, ends_at) "
                         f"values ('{ORG}', '{main_branch()}', '{P1}', 'in_clinic', 'b1000000-0000-0000-0000-000000000002', "
                         f"{at(3, '13:00')}, {at(3, '13:30')});")
    assert not r.ok and "practitioner of this practice" in r.err, r.err


def test_nothing_is_deleted():
    a = booked(day=3, start="14:00", end="14:30")
    for table, row in (("appointments", a), ("rooms", add_room("Delete test (dummy)"))):
        fails("admin", f"delete from {table} where id = '{row}';", "permission denied")


# ---- double booking, leave and blocked time ----------------------------------------------------------

def test_a_practitioner_cannot_be_double_booked():
    booked(day=4, start="10:00", end="10:30")
    r = book(day=4, start="10:15", end="10:45", patient=P2)
    assert not r.ok and "appointments_no_double_staff" in r.err, r.err
    # Back to back is fine, and so is another practitioner at the same time.
    booked(day=4, start="10:30", end="11:00", patient=P2)
    booked(day=4, start="10:15", end="10:45", patient=P2, staff="visiting")


def test_a_cancelled_or_missed_appointment_frees_its_slot():
    a = booked(day=4, start="12:00", end="12:30")
    assert book(day=4, start="12:00", end="12:30", patient=P2).ok is False
    assert set_status("front", a, "cancelled").ok
    booked(day=4, start="12:00", end="12:30", patient=P2)
    b = booked(day=4, start="13:00", end="13:30")
    assert set_status("front", b, "no_show").ok
    booked(day=4, start="13:00", end="13:30", patient=P2)


def test_a_room_cannot_be_double_booked():
    room = add_room("Therapy room 1 (dummy)")
    booked(day=5, start="09:00", end="10:00", kind="therapy", staff="ther", room=room)
    r = book(day=5, start="09:30", end="10:30", kind="therapy", staff="pract", room=room, patient=P2)
    assert not r.ok and "appointments_no_double_room" in r.err, r.err


def test_therapy_needs_a_room_and_a_therapist_or_practitioner():
    room = add_room("Therapy room 2 (dummy)")
    r = book(day=5, start="11:00", end="12:00", kind="therapy", staff="ther")
    assert not r.ok and "needs a room" in r.err, r.err
    r = book(day=5, start="11:00", end="12:00", kind="therapy", staff="front", room=room)
    assert not r.ok and "therapist or practitioner" in r.err, r.err
    # A therapist does not give consultations.
    r = book(day=5, start="11:00", end="12:00", kind="in_clinic", staff="ther")
    assert not r.ok and "practitioner of this practice" in r.err, r.err


def test_a_room_must_be_open_and_at_the_same_branch():
    other = add_room("Other branch room (dummy)", branch=second_branch())
    r = book(day=5, start="14:00", end="15:00", kind="therapy", staff="ther", room=other)
    assert not r.ok and "open room at this branch" in r.err, r.err
    closed = add_room("Closed room (dummy)")
    ok("admin", f"update rooms set status = 'closed' where id = '{closed}';")
    r = book(day=5, start="14:00", end="15:00", kind="therapy", staff="ther", room=closed)
    assert not r.ok and "open room at this branch" in r.err, r.err


def test_leave_blocks_new_bookings_until_it_is_lifted():
    leave = ok("pract", f"insert into blocked_times(org_id, staff_id, kind, starts_at, ends_at) "
                        f"values ('{ORG}', '{uid('pract')}', 'leave', {at(6, '00:00')}, {at(7, '00:00')}) returning id;")
    r = book(day=6, start="10:00", end="10:30")
    assert not r.ok and "That time is blocked" in r.err, r.err
    booked(day=6, start="10:00", end="10:30", staff="visiting")   # someone else is free
    ok("pract", f"update blocked_times set status = 'cancelled' where id = '{leave}';")
    booked(day=6, start="10:00", end="10:30")


def test_a_blocked_room_cannot_be_booked():
    room = add_room("Therapy room 3 (dummy)")
    ok("front", f"insert into blocked_times(org_id, room_id, kind, starts_at, ends_at) "
                f"values ('{ORG}', '{room}', 'blocked', {at(6, '12:00')}, {at(6, '14:00')});")
    r = book(day=6, start="13:00", end="14:00", kind="therapy", staff="ther", room=room)
    assert not r.ok and "That time is blocked" in r.err, r.err


def test_who_may_enter_leave():
    sql = (f"insert into blocked_times(org_id, staff_id, kind, starts_at, ends_at) "
           f"values ('{ORG}', '{{who}}', 'leave', {at(8, '09:00')}, {at(8, '10:00')});")
    ok("ther", sql.format(who=uid("ther")))                         # their own
    fails("ther", sql.format(who=uid("pract")), "row-level security")   # not someone else's
    ok("front", sql.format(who=uid("pract")))
    fails("entry", sql.format(who=uid("pract")), "row-level security")
    fails("front", sql.format(who=uid("entry")), "only for practitioners and therapists")


def test_leave_keeps_its_times_once_entered():
    leave = ok("admin", f"insert into blocked_times(org_id, staff_id, kind, starts_at, ends_at) "
                        f"values ('{ORG}', '{uid('visiting')}', 'leave', {at(9, '09:00')}, {at(9, '10:00')}) returning id;")
    ok("admin", f"update blocked_times set starts_at = {at(9, '06:00')}, staff_id = '{uid('pract')}' where id = '{leave}';")
    assert _psql(f"select staff_id = '{uid('visiting')}', starts_at = {at(9, '09:00')} from blocked_times where id = '{leave}';"
                 ).stdout.strip() == "t|t"


# ---- kinds ---------------------------------------------------------------------------------------------

def test_video_needs_a_checked_registration():
    booked(day=10, start="09:00", end="09:20", kind="video")
    r = book(day=10, start="09:00", end="09:20", kind="video", staff="pract2")
    assert not r.ok and "registration has been checked" in r.err, r.err
    r = book(day=10, start="10:00", end="10:20", kind="video", room=add_room("Video room (dummy)"))
    assert not r.ok and "does not use a room" in r.err, r.err


def test_new_patient_and_in_clinic_bookings_are_with_practitioners():
    booked(day=10, start="11:00", end="11:45", kind="new_patient", staff="pract2")   # no registration needed in clinic
    booked(day=10, start="11:00", end="11:30", kind="in_clinic", staff="visiting")


def test_a_booking_on_a_past_day_is_refused():
    r = book(day=-1, start="10:00", end="10:30")
    assert not r.ok and "day that has passed" in r.err, r.err


def test_an_appointment_is_at_most_twelve_hours():
    r = book(day=11, start="00:00", end="13:00")
    assert not r.ok and "check constraint" in r.err, r.err


# ---- the day: check-in, queue, consult ---------------------------------------------------------------

def test_checking_in_gives_the_days_next_queue_number_at_the_branch():
    a = booked(day=0, start="00:01", end="00:02", staff="pract2")
    b = booked(day=0, start="00:02", end="00:03", staff="pract2", patient=P2)
    w = book(day=0, start="00:00", end="00:01", staff=None, walk_in=True)   # walk-in: straight into the queue
    assert w.ok, w.err
    walk_in = w.out.splitlines()[0]
    assert set_status("front", a, "checked_in").ok
    assert set_status("front", b, "checked_in").ok
    rows = _psql(f"select id, queue_number, status, queue_day = today_in_india() from appointments "
                 f"where id in ('{a}', '{b}', '{walk_in}') order by queue_number;").stdout.split()
    numbers = [int(r.split("|")[1]) for r in rows]
    assert numbers == sorted(numbers) and len(set(numbers)) == 3
    assert [r.split("|")[0] for r in rows] == [walk_in, a, b]
    assert all(r.endswith("|checked_in|t") for r in rows)
    # Another branch counts from 1 again.
    c = booked(day=0, start="00:03", end="00:04", staff="pract2", branch=second_branch())
    assert set_status("front", c, "checked_in").ok
    assert _psql(f"select queue_number from appointments where id = '{c}';").stdout.strip() == "1"


def test_check_in_only_on_the_day():
    a = booked(day=12, start="10:00", end="10:30")
    r = set_status("front", a, "checked_in")
    assert not r.ok and "only on the day" in r.err, r.err


def test_a_walk_in_holds_no_slot():
    booked(day=0, start="23:30", end="23:45", staff="visiting")
    w = book(day=0, start="23:30", end="23:45", staff="visiting", walk_in=True, patient=P2)
    assert w.ok, w.err
    r = book(day=0, start="23:00", end="23:10", walk_in=True, kind="video")
    assert not r.ok and "cannot be a walk-in" in r.err, r.err


def test_only_clinicians_start_a_consult_and_link_its_visit():
    a = booked(day=0, start="22:00", end="22:15", staff="pract2")
    assert set_status("front", a, "checked_in").ok
    r = set_status("front", a, "in_consult")
    assert not r.ok and "Only a practitioner or admin can start" in r.err, r.err
    assert set_status("pract", a, "in_consult").ok
    visit = ok("pract", f"insert into visits(org_id, patient_id, visit_date, visit_type, schema_version, data) "
                        f"values ('{ORG}', '{P1}', today_in_india(), 'follow_up', '1.0', '{{}}') returning id;").splitlines()[0]
    other = ok("pract", f"insert into visits(org_id, patient_id, visit_date, visit_type, schema_version, data) "
                        f"values ('{ORG}', '{P2}', today_in_india(), 'follow_up', '1.0', '{{}}') returning id;").splitlines()[0]
    fails("front", f"update appointments set visit_id = '{visit}' where id = '{a}';", "Only a practitioner or admin can link")
    fails("pract", f"update appointments set visit_id = '{other}' where id = '{a}';", "same patient")
    ok("pract", f"update appointments set visit_id = '{visit}' where id = '{a}';")
    fails("pract", f"update appointments set visit_id = '{other}' where id = '{a}';", "already has its visit")
    # Front desk finishes the appointment, still without seeing the visit.
    assert set_status("front", a, "done").ok
    assert ok("front", f"select count(*) from visits where id = '{visit}';") == "0"
    assert _psql(f"select status, finished_at is not null, started_at is not null from appointments where id = '{a}';"
                 ).stdout.strip() == "done|t|t"


def test_status_moves_only_forward():
    a = booked(day=0, start="21:00", end="21:15", staff="pract2")
    for bad in ("in_consult", "done"):
        r = set_status("front", a, bad)
        assert not r.ok and "cannot go from booked" in r.err, r.err
    assert set_status("front", a, "cancelled").ok
    for again in ("booked", "checked_in", "no_show"):
        r = set_status("front", a, again)
        assert not r.ok and "cannot go from cancelled" in r.err, r.err


def test_only_a_booked_appointment_can_be_moved_and_it_is_checked_again():
    a = booked(day=13, start="09:00", end="09:30")
    booked(day=13, start="10:00", end="10:30", patient=P2)
    r = as_user("front", f"update appointments set starts_at = {at(13, '10:00')}, ends_at = {at(13, '10:30')} where id = '{a}';")
    assert not r.ok and "appointments_no_double_staff" in r.err, r.err
    ok("front", f"update appointments set starts_at = {at(13, '11:00')}, ends_at = {at(13, '11:30')}, staff_id = '{uid('visiting')}' "
                f"where id = '{a}';")
    b = booked(day=0, start="20:00", end="20:15", staff="pract2")
    assert set_status("front", b, "checked_in").ok
    fails("front", f"update appointments set starts_at = {at(0, '20:30')}, ends_at = {at(0, '20:45')} where id = '{b}';",
          "Only a booked appointment can be moved")


def test_the_patient_and_history_of_an_appointment_cannot_be_changed():
    a = booked(day=14, start="09:00", end="09:30")
    ok("front", f"update appointments set patient_id = '{P2}', created_by = null, queue_number = 99 where id = '{a}';")
    assert _psql(f"select patient_id = '{P1}', created_by = '{uid('front')}', queue_number is null "
                 f"from appointments where id = '{a}';").stdout.strip() == "t|t|t"


def test_changes_are_in_the_audit_log():
    a = booked(day=14, start="10:00", end="10:30")
    set_status("front", a, "cancelled")
    assert _psql(f"select string_agg(action, ',' order by id) from audit_log where table_name = 'appointments' and row_id = '{a}';"
                 ).stdout.strip() == "INSERT,UPDATE"


# ---- staff list ---------------------------------------------------------------------------------------

def test_schedule_staff_lists_bookable_people_for_calendar_users_only():
    rows = ok("front", f"select display_name, array_to_string(roles, ',') from schedule_staff('{ORG}');").splitlines()
    assert sorted(rows) == ["F pract (dummy)|practitioner", "F pract2 (dummy)|practitioner", "F ther (dummy)|therapist",
                    "F visiting (dummy)|visiting_practitioner"]
    fails("entry", f"select * from schedule_staff('{ORG}');", "Only people who work with appointments")
    fails("b_admin", f"select * from schedule_staff('{ORG}');", "Only people who work with appointments")


def test_staff_roles_answers_only_inside_your_own_practice():
    assert ok("front", f"select array_to_string(staff_roles('{ORG}', '{uid('ther')}'), ',');") == "therapist"
    assert ok("b_admin", f"select cardinality(staff_roles('{ORG}', '{uid('ther')}'));") == "0"
    assert ok("b_admin", f"select registration_checked_on('{ORG}', '{uid('pract')}', today_in_india());") == "f"
