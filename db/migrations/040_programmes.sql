-- 040: panchakarma programmes (clinic suite step 7a).
--
-- A programme template is a practice's standard course: a number of days, and for each day the
-- therapies in order, each with its phase (preparation, main therapy, recovery), its length and,
-- if it uses one, the oil from the practice's medicine list and how much. Templates are never
-- edited: a practice retires one and adds a new one, so a programme always shows what was planned.
--
-- A programme is one patient's course at one branch, planned by a practitioner from a template and a
-- start date. Planning copies the template's therapies into programme_sessions, one row per therapy
-- per day. The number of sessions planned is the package (sessions_included); programme_balance
-- shows how many are done, cancelled and still to come.
--
-- Each session is booked as a therapy appointment (migration 016) with a therapist and a room
-- together, on its programme day, so the appointment rules refuse double booking of either.
-- book_programme_sessions books all open sessions in one go and books nothing if any one clashes.
-- A session is done when its appointment is finished. Therapists start and finish their own therapy
-- appointments (until now only practitioners and admins could start one).
--
-- Procedure consent: programme_consents is add-only (given, then possibly withdrawn). No session of a
-- programme can be started unless the latest consent for it is given, and none once the programme is
-- stopped.
--
-- Therapists' session notes are in session_notes, add-only: a correction is a new note.
--
-- Who (keep in step with shared/src/roles.ts):
--   seeProgrammes:    admin, practitioner, visiting_practitioner, therapist
--   planProgrammes:   admin, practitioner, visiting_practitioner (plan, book, cancel, stop, consent)
--   manageTemplates:  admin, practitioner
--   session notes:    the session's therapist, and admin, practitioner, visiting_practitioner
-- Front desk sees the booked therapy appointments in the calendar but not the programme.
--
-- Oils taken from pharmacy stock and money for the package come in later migrations.

-- 1. Templates ----------------------------------------------------------------------------------------

create table programme_templates(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  name text not null,
  days integer not null check (days between 1 and 60),
  description text check (description is null or length(description) <= 500),
  status text not null default 'active' check (status in ('active', 'retired')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id));
create unique index programme_templates_name on programme_templates (org_id, lower(name));

alter table programme_templates enable row level security;
alter table programme_templates force row level security;
create policy pt_read on programme_templates for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'therapist'));
create policy pt_add on programme_templates for insert with check (has_role(org_id, 'admin', 'practitioner'));
create policy pt_upd on programme_templates for update
  using (has_role(org_id, 'admin', 'practitioner')) with check (has_role(org_id, 'admin', 'practitioner'));
grant select, insert, update on programme_templates to practice_app;   -- no delete

create function guard_programme_template() returns trigger language plpgsql as $$
begin
  new.name := regexp_replace(trim(new.name), '\s+', ' ', 'g');
  if new.name = '' or length(new.name) > 100 then
    raise exception 'A programme name of up to 100 characters is needed';
  end if;
  new.description := nullif(trim(new.description), '');
  if tg_op = 'INSERT' then
    new.status := 'active';
    new.created_by := current_user_id();
    new.created_at := now();
  else
    -- Only retiring (or restoring) a template changes it; what it plans stays as written.
    new.id := old.id;
    new.org_id := old.org_id;
    new.days := old.days;
    new.name := old.name;
    new.description := old.description;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger programme_templates_guard before insert or update on programme_templates
  for each row execute function guard_programme_template();
create trigger programme_templates_audit after insert or update on programme_templates
  for each row execute function audit();

create table programme_template_items(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  template_id uuid not null,
  day_no integer not null check (day_no between 1 and 60),
  position integer not null check (position between 1 and 20),
  phase text not null check (phase in ('preparation', 'main', 'recovery')),
  therapy text not null,
  minutes integer not null check (minutes between 5 and 240),
  oil_medicine_id uuid,
  oil_quantity integer check (oil_quantity between 1 and 100000),
  created_by uuid,
  created_at timestamptz not null default now(),
  check ((oil_medicine_id is null) = (oil_quantity is null)),
  foreign key (template_id, org_id) references programme_templates (id, org_id),
  foreign key (oil_medicine_id, org_id) references formulary (id, org_id));
create unique index programme_template_items_slot on programme_template_items (template_id, day_no, position);

alter table programme_template_items enable row level security;
alter table programme_template_items force row level security;
create policy pti_read on programme_template_items for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'therapist'));
create policy pti_add on programme_template_items for insert with check (has_role(org_id, 'admin', 'practitioner'));
grant select, insert on programme_template_items to practice_app;   -- no update, no delete

create function guard_programme_template_item() returns trigger language plpgsql as $$
declare
  t programme_templates;
begin
  select * into t from programme_templates where id = new.template_id and org_id = new.org_id;
  if not found then
    raise exception 'This programme template is not in the practice';
  end if;
  -- Therapies are added only while the template is new (made in the same transaction), so a template
  -- that has been used never changes.
  if t.created_at <> now() then
    raise exception 'A programme template cannot be changed once saved; retire it and add a new one';
  end if;
  if new.day_no > t.days then
    raise exception 'Day % is after the end of the programme (% days)', new.day_no, t.days;
  end if;
  new.therapy := regexp_replace(trim(new.therapy), '\s+', ' ', 'g');
  if new.therapy = '' or length(new.therapy) > 100 then
    raise exception 'A therapy name of up to 100 characters is needed';
  end if;
  if new.oil_medicine_id is not null
     and not exists (select 1 from formulary where id = new.oil_medicine_id and org_id = new.org_id and active) then
    raise exception 'Choose the oil from the practice''s medicine list';
  end if;
  new.created_by := current_user_id();
  new.created_at := now();
  return new;
end $$;
create trigger programme_template_items_guard before insert on programme_template_items
  for each row execute function guard_programme_template_item();
create trigger programme_template_items_audit after insert on programme_template_items
  for each row execute function audit();

-- 2. Programmes ---------------------------------------------------------------------------------------

create table therapy_programmes(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  patient_id uuid not null,
  template_id uuid not null,
  name text not null,
  days integer not null check (days between 1 and 60),
  start_date date not null,
  status text not null default 'active' check (status in ('active', 'completed', 'stopped')),
  stop_reason text check (stop_reason is null or length(stop_reason) <= 500),
  sessions_included integer not null default 0 check (sessions_included between 0 and 1200),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  check ((status = 'stopped') = (stop_reason is not null)),
  foreign key (branch_id, org_id) references branches (id, org_id),
  foreign key (patient_id, org_id) references patients (id, org_id),
  foreign key (template_id, org_id) references programme_templates (id, org_id));
create index on therapy_programmes (org_id, patient_id);
create index on therapy_programmes (org_id, start_date);

alter table therapy_programmes enable row level security;
alter table therapy_programmes force row level security;
create policy tp_read on therapy_programmes for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'therapist'));
create policy tp_add on therapy_programmes for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'));
create policy tp_upd on therapy_programmes for update
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'))
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'));
grant select, insert, update on therapy_programmes to practice_app;   -- no delete

create function guard_programme() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    -- Made only by plan_programme(), which copies the template in the same transaction.
    if not exists (select 1 from branches where id = new.branch_id and org_id = new.org_id and status = 'active') then
      raise exception 'Choose an open branch of this practice';
    end if;
    if new.start_date < today_in_india() then
      raise exception 'A programme cannot start on a day that has passed';
    end if;
    if new.start_date > today_in_india() + 366 then
      raise exception 'A programme must start within a year';
    end if;
    new.status := 'active';
    new.stop_reason := null;
    new.sessions_included := 0;
    new.created_by := current_user_id();
    new.created_at := now();
  else
    new.id := old.id;
    new.org_id := old.org_id;
    new.branch_id := old.branch_id;
    new.patient_id := old.patient_id;
    new.template_id := old.template_id;
    new.name := old.name;
    new.days := old.days;
    new.start_date := old.start_date;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    -- The package size is set once, when the plan is made.
    if old.sessions_included <> 0 or old.created_at <> now() then
      new.sessions_included := old.sessions_included;
    end if;
    if new.status is distinct from old.status then
      if old.status <> 'active' then
        raise exception 'A % programme does not change any more', old.status;
      end if;
      if new.status = 'stopped' then
        new.stop_reason := nullif(trim(new.stop_reason), '');
        if new.stop_reason is null then
          raise exception 'Give a reason for stopping the programme';
        end if;
      end if;
    else
      new.stop_reason := old.stop_reason;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger therapy_programmes_guard before insert or update on therapy_programmes
  for each row execute function guard_programme();
create trigger therapy_programmes_audit after insert or update on therapy_programmes
  for each row execute function audit();

-- 3. Sessions ------------------------------------------------------------------------------------------

create table programme_sessions(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  programme_id uuid not null,
  day_no integer not null check (day_no between 1 and 60),
  position integer not null check (position between 1 and 20),
  phase text not null check (phase in ('preparation', 'main', 'recovery')),
  therapy text not null,
  minutes integer not null check (minutes between 5 and 240),
  oil_medicine_id uuid,
  oil_quantity integer check (oil_quantity between 1 and 100000),
  status text not null default 'planned' check (status in ('planned', 'done', 'cancelled')),
  cancel_reason text check (cancel_reason is null or length(cancel_reason) <= 500),
  appointment_id uuid,
  done_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  check ((oil_medicine_id is null) = (oil_quantity is null)),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  check ((status = 'done') = (done_at is not null)),
  foreign key (programme_id, org_id) references therapy_programmes (id, org_id),
  foreign key (appointment_id, org_id) references appointments (id, org_id),
  foreign key (oil_medicine_id, org_id) references formulary (id, org_id));
create unique index programme_sessions_slot on programme_sessions (programme_id, day_no, position);
create unique index programme_sessions_appointment on programme_sessions (appointment_id) where appointment_id is not null;

alter table programme_sessions enable row level security;
alter table programme_sessions force row level security;
create policy ps_read on programme_sessions for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'therapist'));
create policy ps_add on programme_sessions for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'));
create policy ps_upd on programme_sessions for update
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'))
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'));
grant select, insert, update on programme_sessions to practice_app;   -- no delete

-- The day a programme session falls on.
create function programme_day(prog uuid, day_no integer) returns date language sql stable as $$
  select start_date + day_no - 1 from therapy_programmes where id = prog
$$;

-- Is this appointment still holding its slot (booked, waiting or in progress)?
create function appointment_active(appt uuid) returns boolean language sql stable as $$
  select exists (select 1 from appointments where id = appt and status in ('booked', 'checked_in', 'in_consult'))
$$;

create function guard_programme_session() returns trigger language plpgsql as $$
declare
  p therapy_programmes;
  a appointments;
begin
  select * into p from therapy_programmes where id = new.programme_id and org_id = new.org_id;
  if not found then
    raise exception 'This programme is not in the practice';
  end if;
  if tg_op = 'INSERT' then
    if p.created_at <> now() then
      raise exception 'Sessions are added only when the programme is planned';
    end if;
    if new.day_no > p.days then
      raise exception 'Day % is after the end of the programme (% days)', new.day_no, p.days;
    end if;
    new.status := 'planned';
    new.cancel_reason := null;
    new.appointment_id := null;
    new.done_at := null;
    new.created_by := current_user_id();
    new.created_at := now();
  else
    new.id := old.id;
    new.org_id := old.org_id;
    new.programme_id := old.programme_id;
    new.day_no := old.day_no;
    new.position := old.position;
    new.phase := old.phase;
    new.therapy := old.therapy;
    new.minutes := old.minutes;
    new.oil_medicine_id := old.oil_medicine_id;
    new.oil_quantity := old.oil_quantity;
    new.created_by := old.created_by;
    new.created_at := old.created_at;

    if old.status <> 'planned' and (new.status, new.appointment_id, new.cancel_reason, new.done_at)
                                   is distinct from (old.status, old.appointment_id, old.cancel_reason, old.done_at) then
      raise exception 'A % session does not change any more', old.status;
    end if;

    if new.appointment_id is distinct from old.appointment_id then
      if p.status <> 'active' then
        raise exception 'This programme is %; its sessions cannot be booked', p.status;
      end if;
      if new.appointment_id is null then
        raise exception 'A session keeps its booking; cancel the appointment instead';
      end if;
      if old.appointment_id is not null and appointment_active(old.appointment_id) then
        raise exception 'This session is already booked; cancel that appointment first';
      end if;
      select * into a from appointments where id = new.appointment_id and org_id = new.org_id;
      if not found then
        raise exception 'This appointment is not in the practice';
      end if;
      if a.kind <> 'therapy' or a.walk_in or a.status <> 'booked' then
        raise exception 'A programme session is booked as a therapy appointment';
      end if;
      if a.patient_id <> p.patient_id or a.branch_id <> p.branch_id then
        raise exception 'The appointment must be for the programme''s patient at its branch';
      end if;
      if (a.starts_at at time zone 'Asia/Kolkata')::date <> p.start_date + new.day_no - 1 then
        raise exception 'Day % of this programme is %', new.day_no, to_char(p.start_date + new.day_no - 1, 'DD Mon YYYY');
      end if;
    end if;

    if new.status is distinct from old.status then
      if new.status = 'done' then
        -- Set when the session's appointment is finished (sync_programme_session below).
        if new.appointment_id is null or not exists (select 1 from appointments where id = new.appointment_id and status = 'done') then
          raise exception 'A session is done when its appointment is finished';
        end if;
        new.done_at := coalesce(new.done_at, now());
        new.cancel_reason := null;
      elsif new.status = 'cancelled' then
        new.cancel_reason := nullif(trim(new.cancel_reason), '');
        if new.cancel_reason is null then
          raise exception 'Give a reason for cancelling the session';
        end if;
        if new.appointment_id is not null and appointment_active(new.appointment_id) then
          raise exception 'Cancel the session''s appointment first';
        end if;
        new.done_at := null;
      else
        raise exception 'A session cannot go back to planned';
      end if;
    else
      new.cancel_reason := old.cancel_reason;
      new.done_at := old.done_at;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger programme_sessions_guard before insert or update on programme_sessions
  for each row execute function guard_programme_session();
create trigger programme_sessions_audit after insert or update on programme_sessions
  for each row execute function audit();

-- 4. Procedure consent --------------------------------------------------------------------------------

create table programme_consents(
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  org_id uuid not null references organizations,
  programme_id uuid not null,
  patient_id uuid not null,
  status text not null check (status in ('given', 'withdrawn')),
  given_by text not null check (given_by in ('patient', 'guardian')),
  notice_version text not null check (length(notice_version) between 1 and 50),
  scan_id uuid,
  recorded_by uuid,
  recorded_at timestamptz not null default now(),
  foreign key (programme_id, org_id) references therapy_programmes (id, org_id),
  foreign key (patient_id, org_id) references patients (id, org_id),
  foreign key (scan_id, org_id) references scans (id, org_id));
create index on programme_consents (programme_id, seq);

alter table programme_consents enable row level security;
alter table programme_consents force row level security;
create policy pc_read on programme_consents for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'therapist'));
create policy pc_add on programme_consents for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'));
grant select, insert on programme_consents to practice_app;   -- add-only

create function guard_programme_consent() returns trigger language plpgsql as $$
declare
  p therapy_programmes;
begin
  select * into p from therapy_programmes where id = new.programme_id and org_id = new.org_id;
  if not found then
    raise exception 'This programme is not in the practice';
  end if;
  if new.status = 'given' and p.status <> 'active' then
    raise exception 'This programme is %; consent cannot be recorded for it', p.status;
  end if;
  new.patient_id := p.patient_id;
  if new.scan_id is not null
     and not exists (select 1 from scans where id = new.scan_id and org_id = new.org_id and patient_id = p.patient_id) then
    raise exception 'The signed form must be one of this patient''s pages';
  end if;
  new.recorded_by := current_user_id();
  new.recorded_at := now();
  return new;
end $$;
create trigger programme_consents_guard before insert on programme_consents
  for each row execute function guard_programme_consent();
create trigger programme_consents_audit after insert on programme_consents
  for each row execute function audit();

-- The latest consent for a programme says whether its sessions may run.
create function programme_consent_given(prog uuid) returns boolean language sql stable as $$
  select coalesce((select status = 'given' from programme_consents where programme_id = prog
                    order by seq desc limit 1), false)
$$;

-- 5. Session notes ------------------------------------------------------------------------------------

create table session_notes(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  session_id uuid not null,
  note text not null check (length(note) between 1 and 2000),
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (session_id, org_id) references programme_sessions (id, org_id));
create index on session_notes (session_id);

alter table session_notes enable row level security;
alter table session_notes force row level security;
create policy sn_read on session_notes for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'therapist'));
create policy sn_add on session_notes for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'therapist'));
grant select, insert on session_notes to practice_app;   -- add-only

create function guard_session_note() returns trigger language plpgsql as $$
declare
  s programme_sessions;
  a appointments;
begin
  select * into s from programme_sessions where id = new.session_id and org_id = new.org_id;
  if not found then
    raise exception 'This session is not in the practice';
  end if;
  select * into a from appointments where id = s.appointment_id;
  if s.status <> 'done' and (a.id is null or a.status <> 'in_consult') then
    raise exception 'Notes are written once the session has started';
  end if;
  -- A therapist writes notes only for the sessions they give.
  if not has_role(new.org_id, 'admin', 'practitioner', 'visiting_practitioner')
     and a.staff_id is distinct from current_user_id() then
    raise exception 'Only the therapist giving this session, or a practitioner, can write its notes';
  end if;
  new.note := trim(new.note);
  if new.note = '' then
    raise exception 'The note is empty';
  end if;
  new.created_by := current_user_id();
  new.created_at := now();
  return new;
end $$;
create trigger session_notes_guard before insert on session_notes for each row execute function guard_session_note();
create trigger session_notes_audit after insert on session_notes for each row execute function audit();

-- 6. Planning, booking, cancelling and stopping ---------------------------------------------------------

-- Plan a programme for a patient from a template, starting on start_date. Returns the programme id.
create function plan_programme(o uuid, branch uuid, patient uuid, template uuid, start_date date)
returns uuid language plpgsql as $$
declare
  t programme_templates;
  prog uuid;
  n integer;
begin
  if not has_role(o, 'admin', 'practitioner', 'visiting_practitioner') then
    raise exception 'Only practitioners and admins plan programmes';
  end if;
  select * into t from programme_templates where id = template and org_id = o;
  if not found or t.status <> 'active' then
    raise exception 'Choose a programme template of this practice that is still in use';
  end if;
  insert into therapy_programmes(org_id, branch_id, patient_id, template_id, name, days, start_date)
    values (o, branch, patient, t.id, t.name, t.days, start_date) returning id into prog;
  insert into programme_sessions(org_id, programme_id, day_no, position, phase, therapy, minutes, oil_medicine_id, oil_quantity)
    select o, prog, i.day_no, i.position, i.phase, i.therapy, i.minutes, i.oil_medicine_id, i.oil_quantity
      from programme_template_items i where i.template_id = t.id;
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'This template has no therapies';
  end if;
  update therapy_programmes set sessions_included = n where id = prog;
  return prog;
end $$;

-- Book one session as a therapy appointment with a therapist and a room at a given time.
create function book_programme_session(sess uuid, therapist uuid, room uuid, starts timestamptz)
returns uuid language plpgsql as $$
declare
  s programme_sessions;
  p therapy_programmes;
  appt uuid;
begin
  select * into s from programme_sessions where id = sess;
  if not found then
    raise exception 'This session is not in the practice';
  end if;
  if s.status <> 'planned' then
    raise exception 'This session is %', s.status;
  end if;
  select * into p from therapy_programmes where id = s.programme_id;
  if p.status <> 'active' then
    raise exception 'This programme is %; its sessions cannot be booked', p.status;
  end if;
  if s.appointment_id is not null and appointment_active(s.appointment_id) then
    raise exception 'This session is already booked; cancel that appointment first';
  end if;
  insert into appointments(org_id, branch_id, patient_id, kind, staff_id, room_id, starts_at, ends_at)
    values (s.org_id, p.branch_id, p.patient_id, 'therapy', therapist, room, starts, starts + make_interval(mins => s.minutes))
    returning id into appt;
  update programme_sessions set appointment_id = appt where id = sess;
  return appt;
end $$;

-- Book every session of a programme that is not booked yet, each day from first_start (India time),
-- the day's therapies one after another, all with the same therapist and room. All or nothing: if any
-- session cannot be booked (a clash, leave, a day that has passed), nothing is booked and the error
-- lists every day that failed.
create function book_programme_sessions(prog uuid, therapist uuid, room uuid, first_start time)
returns table(session_id uuid, appointment_id uuid) language plpgsql as $$
declare
  p therapy_programmes;
  s record;
  starts timestamptz;
  cur_day integer := 0;
  offset_min integer := 0;
  problems text[] := '{}';
  appt uuid;
  msg text;
begin
  select * into p from therapy_programmes where id = prog;
  if not found then
    raise exception 'This programme is not in the practice';
  end if;
  if not has_role(p.org_id, 'admin', 'practitioner', 'visiting_practitioner') then
    raise exception 'Only practitioners and admins book programme sessions';
  end if;
  if p.status <> 'active' then
    raise exception 'This programme is %; its sessions cannot be booked', p.status;
  end if;
  for s in
    select ps.* from programme_sessions ps
     where ps.programme_id = prog and ps.status = 'planned'
       and (ps.appointment_id is null or not appointment_active(ps.appointment_id))
     order by ps.day_no, ps.position
  loop
    if s.day_no <> cur_day then
      cur_day := s.day_no;
      offset_min := 0;
    end if;
    starts := ((p.start_date + s.day_no - 1)::timestamp + first_start + make_interval(mins => offset_min))
              at time zone 'Asia/Kolkata';
    offset_min := offset_min + s.minutes;
    begin
      appt := book_programme_session(s.id, therapist, room, starts);
      session_id := s.id;
      appointment_id := appt;
      return next;
    exception
      when exclusion_violation then
        get stacked diagnostics msg = constraint_name;
        problems := problems || format('day %s (%s %s): %s', s.day_no, to_char(starts at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'),
          s.therapy, case msg when 'appointments_no_double_room' then 'the room is already booked'
                              else 'the therapist already has an appointment' end);
      when raise_exception then
        get stacked diagnostics msg = message_text;
        problems := problems || format('day %s (%s %s): %s', s.day_no, to_char(starts at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'),
          s.therapy, msg);
    end;
  end loop;
  if cardinality(problems) > 0 then
    raise exception 'Nothing was booked. These sessions could not be booked: %', array_to_string(problems, '; ');
  end if;
end $$;

-- Cancel one session (it will not be given), with its appointment if it still holds a slot.
create function cancel_programme_session(sess uuid, reason text) returns void language plpgsql as $$
declare
  s programme_sessions;
begin
  select * into s from programme_sessions where id = sess;
  if not found then
    raise exception 'This session is not in the practice';
  end if;
  if s.appointment_id is not null then
    update appointments set status = 'cancelled' where id = s.appointment_id and status in ('booked', 'checked_in');
    if appointment_active(s.appointment_id) then
      raise exception 'This session has started; finish it instead';
    end if;
  end if;
  update programme_sessions set status = 'cancelled', cancel_reason = reason where id = sess;
end $$;

-- Stop a programme early: every session still to come is cancelled with the same reason.
create function stop_programme(prog uuid, reason text) returns void language plpgsql as $$
declare
  s record;
begin
  if nullif(trim(reason), '') is null then
    raise exception 'Give a reason for stopping the programme';
  end if;
  for s in select id from programme_sessions where programme_id = prog and status = 'planned' order by day_no, position loop
    perform cancel_programme_session(s.id, reason);
  end loop;
  update therapy_programmes set status = 'stopped', stop_reason = reason where id = prog and status = 'active';
  if not found then
    raise exception 'Only an active programme can be stopped';
  end if;
end $$;

grant execute on function programme_day(uuid, integer), appointment_active(uuid), programme_consent_given(uuid),
  plan_programme(uuid, uuid, uuid, uuid, date), book_programme_session(uuid, uuid, uuid, timestamptz),
  book_programme_sessions(uuid, uuid, uuid, time), cancel_programme_session(uuid, text), stop_programme(uuid, text)
  to practice_app;

-- 7. Appointments that are programme sessions ----------------------------------------------------------

-- The programme session an appointment is for, read as the table owner (front desk, who books and
-- checks in, cannot read programmes). Only within the caller's own practice.
create function session_of_appointment(appt uuid)
returns table(session_id uuid, programme_id uuid, day_no integer, programme_status text, consent boolean, day date)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.id, p.id, s.day_no, p.status, programme_consent_given(p.id), p.start_date + s.day_no - 1
    from programme_sessions s join therapy_programmes p on p.id = s.programme_id
   where s.appointment_id = appt and s.org_id in (select my_orgs())
$$;
revoke execute on function session_of_appointment(uuid) from public;
grant execute on function session_of_appointment(uuid) to practice_app;

-- When a programme session's appointment changes: it stays on its programme day, it cannot start
-- without consent or once the programme is stopped, and when it is finished the session is done.
create function guard_programme_appointment() returns trigger language plpgsql as $$
declare
  link record;
begin
  select * into link from session_of_appointment(new.id);
  if not found then
    return new;
  end if;
  if (new.starts_at at time zone 'Asia/Kolkata')::date <> link.day then
    raise exception 'This is day % of a programme and stays on %; book another time that day', link.day_no,
      to_char(link.day, 'DD Mon YYYY');
  end if;
  if new.status = 'in_consult' and old.status <> 'in_consult' then
    if link.programme_status <> 'active' then
      raise exception 'This programme is %; its sessions cannot start', link.programme_status;
    end if;
    if not link.consent then
      raise exception 'Record the patient''s consent to the programme before its first session starts';
    end if;
  end if;
  return new;
end $$;
create trigger appointments_programme_guard before update on appointments
  for each row execute function guard_programme_appointment();

-- Runs as the owner so that a therapist finishing their appointment marks the session done.
create function sync_programme_session() returns trigger language plpgsql security definer
  set search_path = public, pg_temp as $$
declare
  prog uuid;
begin
  if new.status = 'done' and old.status <> 'done' then
    update programme_sessions set status = 'done', done_at = now()
     where appointment_id = new.id and status = 'planned' and org_id = new.org_id
    returning programme_id into prog;
    if prog is not null and not exists (select 1 from programme_sessions where programme_id = prog and status = 'planned') then
      update therapy_programmes set status = 'completed' where id = prog and status = 'active';
    end if;
  end if;
  return new;
end $$;
create trigger appointments_programme_done after update of status on appointments
  for each row execute function sync_programme_session();

-- The owner reads and updates sessions and programmes, and reads consents and appointments, for the
-- two functions above. Written with the
-- owner's name, as in migration 009.
do $$
declare
  owner name;
begin
  select c.relowner::regrole::name into owner from pg_class c where c.oid = 'public.programme_sessions'::regclass;
  if owner is distinct from current_user then
    raise exception 'Run this migration as the owner of the tables (%), not as %', owner, current_user;
  end if;
  if owner = 'practice_app' then
    raise exception 'The application role must not own the tables';
  end if;
  execute format('create policy ps_owner_read on programme_sessions for select using (current_user = %L)', owner);
  execute format('create policy ps_owner_upd on programme_sessions for update using (current_user = %L) with check (current_user = %L)', owner, owner);
  execute format('create policy tp_owner_read on therapy_programmes for select using (current_user = %L)', owner);
  execute format('create policy tp_owner_upd on therapy_programmes for update using (current_user = %L) with check (current_user = %L)', owner, owner);
  execute format('create policy pc_owner_read on programme_consents for select using (current_user = %L)', owner);
  execute format('create policy appt_owner_read on appointments for select using (current_user = %L)', owner);
end $$;

-- Therapists start and finish their own therapy appointments (and change nothing else about them).
drop policy appt_upd on appointments;
create policy appt_upd on appointments for update
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk')
         or (kind = 'therapy' and staff_id = current_user_id() and has_role(org_id, 'therapist')))
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk')
              or (kind = 'therapy' and staff_id = current_user_id() and has_role(org_id, 'therapist')));

create function guard_therapist_appointment() returns trigger language plpgsql as $$
begin
  if has_role(new.org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk') then
    return new;
  end if;
  if (new.branch_id, new.kind, new.staff_id, new.room_id, new.starts_at, new.ends_at, new.visit_id)
     is distinct from (old.branch_id, old.kind, old.staff_id, old.room_id, old.starts_at, old.ends_at, old.visit_id)
     or not ((old.status = 'checked_in' and new.status = 'in_consult') or (old.status = 'in_consult' and new.status = 'done')) then
    raise exception 'Therapists start and finish their own therapy sessions; the front desk changes bookings';
  end if;
  return new;
end $$;
create trigger appointments_therapist_guard before update on appointments
  for each row execute function guard_therapist_appointment();

-- Same as migration 016, except that the therapist of a therapy appointment may also start it.
create or replace function guard_appointment() returns trigger language plpgsql as $$
declare
  today date := today_in_india();
  starter boolean := has_role(new.org_id, 'admin', 'practitioner', 'visiting_practitioner');
  therapist_starts boolean := new.kind = 'therapy' and new.staff_id = current_user_id()
                              and has_role(new.org_id, 'therapist');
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
        if not (starter or therapist_starts) then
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

-- 8. What the screens read ----------------------------------------------------------------------------

-- Each programme with its package balance: sessions planned when it was made, done, cancelled and
-- still to come. security_invoker: the caller's own rules apply.
create view programme_balance with (security_invoker = true) as
  select p.id, p.org_id, p.sessions_included,
         count(*) filter (where s.status = 'done')::integer as done,
         count(*) filter (where s.status = 'cancelled')::integer as cancelled,
         count(*) filter (where s.status = 'planned')::integer as remaining,
         count(*) filter (where s.status = 'planned' and s.appointment_id is not null
                            and appointment_active(s.appointment_id))::integer as booked
    from therapy_programmes p
    left join programme_sessions s on s.programme_id = p.id
   group by p.id;
grant select on programme_balance to practice_app;

-- Reading programmes is logged: add 'programmes' to the kinds of access log rows, keeping whatever
-- kinds other migrations allow.
do $$
declare
  def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.access_log'::regclass and conname = 'access_log_kind_check';
  if def is null or def !~ '^CHECK \(' then
    raise exception 'access_log_kind_check is missing or not a check';
  end if;
  alter table access_log drop constraint access_log_kind_check;
  execute format('alter table access_log add constraint access_log_kind_check check (%s or kind = %L)',
                 substring(def from '^CHECK \((.*)\)$'), 'programmes');
end $$;
