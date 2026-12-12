-- 014: practitioner registration (clinic suite step 1c).
--
-- A practitioner may verify a visit only while their registration (council and number) has been
-- checked and has not expired. The practitioner or an admin of the practice enters the details; only
-- the platform owner (the database owner, through the one-off database task) marks them checked, after
-- looking them up with the council. So a doctor who is also the practice's admin cannot approve
-- themselves.
--
-- One row per person per practice. Changing the council, number or expiry date makes the row
-- unchecked again. Rows are never deleted; every change is in the audit log.

create table practitioner_registrations(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  user_id uuid not null references users,
  council text not null,
  registration_number text not null,
  valid_until date not null,
  entered_by uuid,
  checked_at timestamptz,
  check_note text,
  updated_at timestamptz not null default now(),
  unique (org_id, user_id),
  foreign key (user_id, org_id) references memberships (user_id, org_id));

alter table practitioner_registrations enable row level security;
alter table practitioner_registrations force row level security;
-- Admins see and enter the registrations of their practice; a practitioner sees and enters their own.
create policy reg_read on practitioner_registrations for select
  using (has_role(org_id, 'admin') or (user_id = current_user_id() and org_id in (select my_orgs())));
create policy reg_add on practitioner_registrations for insert
  with check (has_role(org_id, 'admin') or (user_id = current_user_id() and has_role(org_id, 'practitioner', 'visiting_practitioner')));
create policy reg_upd on practitioner_registrations for update
  using (has_role(org_id, 'admin') or (user_id = current_user_id() and has_role(org_id, 'practitioner', 'visiting_practitioner')))
  with check (has_role(org_id, 'admin') or (user_id = current_user_id() and has_role(org_id, 'practitioner', 'visiting_practitioner')));
grant select, insert, update on practitioner_registrations to practice_app;   -- no delete

-- The owner marks registrations checked (check_registration below) and lists those waiting.
do $$
declare
  owner name;
begin
  select c.relowner::regrole::name into owner from pg_class c where c.oid = 'public.practitioner_registrations'::regclass;
  if owner is distinct from current_user then
    raise exception 'Run this migration as the owner of table practitioner_registrations (%), not as %', owner, current_user;
  end if;
  execute format('create policy reg_system on practitioner_registrations using (current_user = %1$L) with check (current_user = %1$L)', owner);
end $$;

create function guard_registration() returns trigger language plpgsql as $$
declare
  owner name := (select c.relowner::regrole::name from pg_class c where c.oid = 'public.practitioner_registrations'::regclass);
begin
  new.council := trim(new.council);
  new.registration_number := upper(regexp_replace(trim(new.registration_number), '\s+', ' ', 'g'));
  if new.council = '' or length(new.council) > 200 then
    raise exception 'Name the council or board the practitioner is registered with (up to 200 characters)';
  end if;
  if new.registration_number = '' or length(new.registration_number) > 50 then
    raise exception 'A registration number of up to 50 characters is needed';
  end if;
  if new.valid_until < date '2000-01-01' or new.valid_until > date '2100-01-01' then
    raise exception 'Check the date the registration is valid until';
  end if;
  new.updated_at := now();
  if tg_op = 'INSERT' then
    new.entered_by := current_user_id();
    new.checked_at := null;
    new.check_note := null;
    return new;
  end if;
  new.id := old.id;
  new.org_id := old.org_id;
  new.user_id := old.user_id;
  if current_user = owner then
    return new;   -- check_registration
  end if;
  new.entered_by := current_user_id();
  if (new.council, new.registration_number, new.valid_until) is distinct from (old.council, old.registration_number, old.valid_until) then
    new.checked_at := null;   -- new details need checking again
    new.check_note := null;
  else
    new.checked_at := old.checked_at;
    new.check_note := old.check_note;
  end if;
  return new;
end $$;
create trigger registrations_guard before insert or update on practitioner_registrations
  for each row execute function guard_registration();
create trigger registrations_audit after insert or update on practitioner_registrations
  for each row execute function audit();

-- Today in India: a registration valid until 31 March may verify visits all of 31 March, Indian time.
create function today_in_india() returns date language sql stable
  as $$ select (now() at time zone 'Asia/Kolkata')::date $$;

-- The caller's registration in practice o: 'checked', 'not_checked', 'expired' or null (none entered).
create function my_registration(o uuid) returns text language sql stable security definer set search_path = public, pg_temp
  as $$
    select case when r.valid_until < today_in_india() then 'expired'
                when r.checked_at is null then 'not_checked'
                else 'checked' end
      from practitioner_registrations r
     where r.org_id = o and r.user_id = current_user_id()
  $$;
revoke execute on function my_registration(uuid) from public;
grant execute on function my_registration(uuid) to practice_app;

-- The platform owner marks a registration checked, naming the number and expiry they checked, so a
-- change made in between is never approved by mistake.
create function check_registration(o uuid, uid uuid, p_number text, p_valid_until date, p_note text) returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  update practitioner_registrations
     set checked_at = now(), check_note = nullif(trim(p_note), '')
   where org_id = o and user_id = uid
     and registration_number = upper(regexp_replace(trim(p_number), '\s+', ' ', 'g'))
     and valid_until = p_valid_until;
  if not found then
    raise exception 'No registration with that number and expiry date for this person in this practice';
  end if;
end $$;
revoke execute on function check_registration(uuid, uuid, text, date, text) from public;

-- Verifying needs a practitioner role and a checked, current registration. Same function as
-- migration 013, with the registration added.
create or replace function guard_visit() returns trigger language plpgsql as $$
declare
  changed boolean;
begin
  if tg_op = 'INSERT' then
    new.status := 'draft';
    new.entered_by := current_user_id();
    new.verified_by := null;
    new.verified_at := null;
    return new;
  end if;

  new.org_id := old.org_id;
  new.patient_id := old.patient_id;
  new.entered_by := old.entered_by;
  new.schema_version := old.schema_version;
  new.updated_at := now();
  changed := (new.visit_date, new.visit_type, new.data, new.source_text, new.source_page_ref, new.entry_mode, new.scan_ids, new.branch_id)
             is distinct from
             (old.visit_date, old.visit_type, old.data, old.source_text, old.source_page_ref, old.entry_mode, old.scan_ids, old.branch_id);

  if changed then
    new.status := 'draft';
    new.verified_by := null;
    new.verified_at := null;
  elsif new.status = 'verified' and old.status = 'draft' then
    if not has_role(new.org_id, 'practitioner', 'visiting_practitioner') then
      raise exception 'Only a practitioner can verify a visit';
    end if;
    if my_registration(new.org_id) is distinct from 'checked' then
      raise exception 'Only a practitioner whose registration has been checked and is current can verify a visit';
    end if;
    new.verified_by := current_user_id();
    new.verified_at := now();
  elsif new.status = 'draft' and old.status = 'verified' then
    raise exception 'A verified visit returns to draft only when it is changed';
  else
    new.verified_by := old.verified_by;
    new.verified_at := old.verified_at;
  end if;
  return new;
end $$;
