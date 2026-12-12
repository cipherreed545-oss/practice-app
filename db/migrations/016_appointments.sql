-- 016: appointments and the live queue (clinic suite step 2).
--
-- Therapy rooms belong to a branch. An appointment books a patient with a member of staff (a
-- practitioner, or for therapy a therapist or practitioner) at a branch, and for therapy in a room.
-- Kinds: in_clinic, video, new_patient, therapy. A walk-in is an appointment made at the desk and
-- checked in at once; it joins the queue but holds no slot in the calendar.
--
-- The database refuses double booking: one member of staff, or one room, can never have two
-- overlapping appointments that are still on (exclusion constraints below). It also refuses a booking
-- during leave or blocked time (blocked_times).
--
-- Life of an appointment: booked -> checked_in (gets the day's queue number at its branch) ->
-- in_consult (a practitioner started the visit) -> done. A booked or checked-in appointment may be
-- cancelled, and a booked one marked as no-show. Done, cancelled and no-show are final. Nothing is
-- deleted.
--
-- Who: admins, practitioners, visiting practitioners and front desk book, move, cancel and check in.
-- Only admins, practitioners and visiting practitioners start a consult (it opens a visit). Therapists
-- see the calendar. Pharmacists and data entry see none of it. Appointments hold no clinical text, so
-- front desk works with them without ever seeing a visit.

create extension if not exists btree_gist;   -- for "same member of staff and overlapping time"

-- 1. Rooms -----------------------------------------------------------------------------------------

create table rooms(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  name text not null,
  status text not null default 'active' check (status in ('active', 'closed')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (branch_id, org_id) references branches (id, org_id));
create unique index rooms_unique_name on rooms (branch_id, lower(name));

alter table rooms enable row level security;
alter table rooms force row level security;
-- Room names are not patient data: everyone in the practice may see them; admins manage them.
create policy room_read on rooms for select using (org_id in (select my_orgs()));
create policy room_add on rooms for insert with check (has_role(org_id, 'admin'));
create policy room_upd on rooms for update using (has_role(org_id, 'admin')) with check (has_role(org_id, 'admin'));
grant select, insert, update on rooms to practice_app;   -- no delete

create function guard_room() returns trigger language plpgsql as $$
begin
  new.name := trim(new.name);
  if new.name = '' or length(new.name) > 100 then
    raise exception 'A room name of up to 100 characters is needed';
  end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from branches where id = new.branch_id and org_id = new.org_id and status = 'active') then
      raise exception 'Choose an open branch of this practice';
    end if;
    new.status := 'active';
    new.created_by := current_user_id();
    new.created_at := now();
  else
    new.id := old.id;
    new.org_id := old.org_id;
    new.branch_id := old.branch_id;   -- a room does not move to another branch
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger rooms_guard before insert or update on rooms for each row execute function guard_room();
create trigger rooms_audit after insert or update on rooms for each row execute function audit();

-- 2. Who can be booked --------------------------------------------------------------------------------

-- The active roles of a member of staff in practice o, for the booking rules below. Members cannot
-- read each other's memberships (only their own), so this runs as the owner. It answers only for a
-- practice the caller is in, and only the roles that matter for booking.
create function staff_roles(o uuid, uid uuid) returns text[] language sql stable security definer
  set search_path = public, pg_temp as $$
  select coalesce((select array(select r from unnest(m.roles) r
                                 where r in ('practitioner', 'visiting_practitioner', 'therapist') order by r)
                     from memberships m
                    where m.org_id = o and m.user_id = uid and m.status = 'active'
                      and o in (select my_orgs())), '{}'::text[])
$$;
revoke execute on function staff_roles(uuid, uuid) from public;
grant execute on function staff_roles(uuid, uuid) to practice_app;

-- Is this practitioner's registration checked and current on day d? (A video consult needs it.)
create function registration_checked_on(o uuid, uid uuid, d date) returns boolean language sql stable security definer
  set search_path = public, pg_temp as $$
  select exists (select 1 from practitioner_registrations r
                  where r.org_id = o and r.user_id = uid and r.checked_at is not null and r.valid_until >= d
                    and o in (select my_orgs()))
$$;
revoke execute on function registration_checked_on(uuid, uuid, date) from public;
grant execute on function registration_checked_on(uuid, uuid, date) to practice_app;

-- The people who can be booked, with their names and bookable roles, for the calendar and the
-- booking form. Anyone who works with the calendar may ask; others get an error.
create function schedule_staff(o uuid) returns table(user_id uuid, display_name text, roles text[])
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not has_role(o, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'therapist') then
    raise exception 'Only people who work with appointments can see who can be booked';
  end if;
  return query
    select m.user_id, s.display_name,
           array(select r from unnest(m.roles) r where r in ('practitioner', 'visiting_practitioner', 'therapist') order by r)
      from memberships m
      left join practice_staff s on s.org_id = m.org_id and s.user_id = m.user_id
     where m.org_id = o and m.status = 'active'
       and m.roles && array['practitioner', 'visiting_practitioner', 'therapist']
     order by s.display_name;
end $$;
revoke execute on function schedule_staff(uuid) from public;
grant execute on function schedule_staff(uuid) to practice_app;

-- 3. Leave and blocked time -----------------------------------------------------------------------------

-- Leave of a member of staff, or time a room cannot be used. New bookings that overlap are refused.
-- Lifting it is a change of status to 'cancelled', never a delete.
create table blocked_times(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  staff_id uuid references users,
  room_id uuid,
  kind text not null check (kind in ('leave', 'blocked')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'cancelled')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (num_nonnulls(staff_id, room_id) = 1),
  check (ends_at > starts_at and ends_at - starts_at <= interval '366 days'),
  foreign key (room_id, org_id) references rooms (id, org_id));
create index on blocked_times (org_id, starts_at);

alter table blocked_times enable row level security;
alter table blocked_times force row level security;
create policy bt_read on blocked_times for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'therapist'));
-- Admins and front desk block anyone's time or any room; practitioners and therapists their own leave.
create policy bt_add on blocked_times for insert
  with check (has_role(org_id, 'admin', 'front_desk')
              or (staff_id = current_user_id() and has_role(org_id, 'practitioner', 'visiting_practitioner', 'therapist')));
create policy bt_upd on blocked_times for update
  using (has_role(org_id, 'admin', 'front_desk')
         or (staff_id = current_user_id() and has_role(org_id, 'practitioner', 'visiting_practitioner', 'therapist')))
  with check (has_role(org_id, 'admin', 'front_desk')
              or (staff_id = current_user_id() and has_role(org_id, 'practitioner', 'visiting_practitioner', 'therapist')));
grant select, insert, update on blocked_times to practice_app;   -- no delete

create function guard_blocked_time() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.staff_id is not null and cardinality(staff_roles(new.org_id, new.staff_id)) = 0 then
      raise exception 'Leave can be entered only for practitioners and therapists of this practice';
    end if;
    if new.room_id is not null and not exists (select 1 from rooms where id = new.room_id and org_id = new.org_id and status = 'active') then
      raise exception 'Choose an open room of this practice';
    end if;
    new.status := 'active';
    new.created_by := current_user_id();
    new.created_at := now();
  else
    -- Only lifting (or restoring) it changes; the times and whom it is for stay as entered.
    new.id := old.id;
    new.org_id := old.org_id;
    new.staff_id := old.staff_id;
    new.room_id := old.room_id;
    new.kind := old.kind;
    new.starts_at := old.starts_at;
    new.ends_at := old.ends_at;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger blocked_times_guard before insert or update on blocked_times for each row execute function guard_blocked_time();
create trigger blocked_times_audit after insert or update on blocked_times for each row execute function audit();

-- 4. Appointments ------------------------------------------------------------------------------------

create table appointments(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  patient_id uuid not null,
  kind text not null check (kind in ('in_clinic', 'video', 'new_patient', 'therapy')),
  walk_in boolean not null default false,
  staff_id uuid references users,
  room_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'booked'
    check (status in ('booked', 'checked_in', 'in_consult', 'done', 'cancelled', 'no_show')),
  queue_day date,
  queue_number integer,
  checked_in_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  visit_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  check (ends_at > starts_at and ends_at - starts_at <= interval '12 hours'),
  check (walk_in or staff_id is not null),
  check ((queue_number is null) = (queue_day is null)),
  foreign key (branch_id, org_id) references branches (id, org_id),
  foreign key (patient_id, org_id) references patients (id, org_id),
  foreign key (room_id, org_id) references rooms (id, org_id),
  foreign key (visit_id, org_id) references visits (id, org_id),
  -- No double booking: a member of staff, or a room, holds one appointment at a time. Walk-ins wait in
  -- the queue and hold no slot; cancelled and no-show appointments free theirs.
  constraint appointments_no_double_staff exclude using gist
    (staff_id with =, tstzrange(starts_at, ends_at) with &&)
    where (not walk_in and staff_id is not null and status not in ('cancelled', 'no_show')),
  constraint appointments_no_double_room exclude using gist
    (room_id with =, tstzrange(starts_at, ends_at) with &&)
    where (not walk_in and room_id is not null and status not in ('cancelled', 'no_show')));
create unique index appointments_queue_number on appointments (branch_id, queue_day, queue_number) where queue_number is not null;
create unique index appointments_one_visit on appointments (visit_id) where visit_id is not null;
create index on appointments (org_id, starts_at);
create index on appointments (org_id, patient_id);

alter table appointments enable row level security;
alter table appointments force row level security;
create policy appt_read on appointments for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'therapist'));
create policy appt_add on appointments for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk'));
create policy appt_upd on appointments for update
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk'))
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk'));
grant select, insert, update on appointments to practice_app;   -- no delete

-- Messages for the two exclusion constraints, so the API and the database tests read the same words.
-- (A violation is SQLSTATE 23P01 with the constraint's name.)
comment on constraint appointments_no_double_staff on appointments is 'This person already has an appointment at that time';
comment on constraint appointments_no_double_room on appointments is 'This room is already booked at that time';

-- Check the booking rules for the slot, the person and the room.
create function check_booking(a appointments) returns void language plpgsql as $$
declare
  roles text[] := case when a.staff_id is null then '{}'::text[] else staff_roles(a.org_id, a.staff_id) end;
begin
  if not exists (select 1 from branches where id = a.branch_id and org_id = a.org_id and status = 'active') then
    raise exception 'Choose an open branch of this practice';
  end if;
  if not a.walk_in and (a.starts_at at time zone 'Asia/Kolkata')::date < today_in_india() then
    raise exception 'An appointment cannot be booked on a day that has passed';
  end if;
  if a.kind = 'therapy' then
    if a.room_id is null then
      raise exception 'A therapy session needs a room';
    end if;
    if a.staff_id is not null and cardinality(roles) = 0 then
      raise exception 'A therapy session is with a therapist or practitioner of this practice';
    end if;
  else
    if a.staff_id is not null and not roles && array['practitioner', 'visiting_practitioner'] then
      raise exception 'A consultation is with a practitioner of this practice';
    end if;
  end if;
  if a.room_id is not null
     and not exists (select 1 from rooms where id = a.room_id and org_id = a.org_id and branch_id = a.branch_id and status = 'active') then
    raise exception 'Choose an open room at this branch';
  end if;
  if a.kind = 'video' then
    if a.walk_in then
      raise exception 'A video consultation cannot be a walk-in';
    end if;
    if a.room_id is not null then
      raise exception 'A video consultation does not use a room';
    end if;
    if not registration_checked_on(a.org_id, a.staff_id, (a.starts_at at time zone 'Asia/Kolkata')::date) then
      raise exception 'Video consultations need a practitioner whose registration has been checked and is current on that day';
    end if;
  end if;
  if not a.walk_in and exists (
       select 1 from blocked_times b
        where b.org_id = a.org_id and b.status = 'active'
          and tstzrange(b.starts_at, b.ends_at) && tstzrange(a.starts_at, a.ends_at)
          and (b.staff_id = a.staff_id or b.room_id = a.room_id)) then
    raise exception 'That time is blocked (leave or room not available)';
  end if;
end $$;

create function guard_appointment() returns trigger language plpgsql as $$
declare
  today date := today_in_india();
  starter boolean := has_role(new.org_id, 'admin', 'practitioner', 'visiting_practitioner');
begin
  if tg_op = 'INSERT' then
    new.created_by := current_user_id();
    new.created_at := now();
    new.visit_id := null;
    new.started_at := null;
    new.finished_at := null;
    new.queue_day := null;
    new.queue_number := null;
    if new.walk_in then
      -- A walk-in arrives now and goes straight into the queue.
      new.status := 'checked_in';
      new.starts_at := now();
      new.ends_at := now() + interval '15 minutes';
    else
      new.status := 'booked';
      new.checked_in_at := null;
    end if;
    perform check_booking(new);
  else
    new.id := old.id;
    new.org_id := old.org_id;
    new.patient_id := old.patient_id;
    new.walk_in := old.walk_in;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.queue_day := old.queue_day;
    new.queue_number := old.queue_number;
    new.checked_in_at := old.checked_in_at;
    new.started_at := old.started_at;
    new.finished_at := old.finished_at;

    -- What was booked changes only while it is still booked (moving it to another time, person or room).
    if (new.branch_id, new.kind, new.staff_id, new.room_id, new.starts_at, new.ends_at)
       is distinct from (old.branch_id, old.kind, old.staff_id, old.room_id, old.starts_at, old.ends_at) then
      if old.status <> 'booked' or new.status <> 'booked' then
        raise exception 'Only a booked appointment can be moved';
      end if;
      perform check_booking(new);
    end if;

    if new.status is distinct from old.status then
      if old.status = 'booked' and new.status = 'checked_in' then
        if (new.starts_at at time zone 'Asia/Kolkata')::date <> today then
          raise exception 'Patients can be checked in only on the day of their appointment';
        end if;
        new.checked_in_at := now();
      elsif old.status = 'checked_in' and new.status = 'in_consult' then
        if not starter then
          raise exception 'Only a practitioner or admin can start a consultation';
        end if;
        new.started_at := now();
      elsif old.status = 'in_consult' and new.status = 'done' then
        new.finished_at := now();
      elsif old.status in ('booked', 'checked_in') and new.status = 'cancelled' then
        null;
      elsif old.status = 'booked' and new.status = 'no_show' then
        null;
      else
        raise exception 'An appointment cannot go from % to %', old.status, new.status;
      end if;
    end if;

    if new.visit_id is distinct from old.visit_id then
      if old.visit_id is not null then
        raise exception 'This appointment already has its visit';
      end if;
      if not starter then
        raise exception 'Only a practitioner or admin can link a visit';
      end if;
      if new.status not in ('in_consult', 'done') then
        raise exception 'Start the consultation before linking its visit';
      end if;
      if not exists (select 1 from visits where id = new.visit_id and org_id = new.org_id and patient_id = new.patient_id) then
        raise exception 'The visit must be of the same patient';
      end if;
    end if;
  end if;

  -- The day's queue number at this branch, given at check-in (walk-ins at once). One at a time per
  -- branch, so two people checking in together never get the same number.
  if new.status = 'checked_in' and new.queue_number is null then
    perform pg_advisory_xact_lock(hashtextextended('queue:' || new.branch_id::text, 0));
    new.queue_day := today;
    new.checked_in_at := coalesce(new.checked_in_at, now());
    select coalesce(max(queue_number), 0) + 1 into new.queue_number
      from appointments where branch_id = new.branch_id and queue_day = today;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger appointments_guard before insert or update on appointments for each row execute function guard_appointment();
create trigger appointments_audit after insert or update on appointments for each row execute function audit();
