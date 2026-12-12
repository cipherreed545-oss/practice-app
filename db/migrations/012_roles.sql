-- 012: more roles, and more than one role per person (clinic suite step 1a).
--
-- A membership now holds a set of roles (memberships.roles), so a doctor who owns the practice can be
-- practitioner and admin at once. What a person may do is the union of their roles. New roles:
--   front_desk             patients and their identity details (to register and book), never clinical records
--   therapist              patient codes and staff names only, until panchakarma (step 7) gives them work
--   pharmacist             patient codes, staff names and the medicine list, until pharmacy (step 3)
--   visiting_practitioner  a practitioner who visits: clinical records, identity, consent and verifying,
--                          but not managing the practice's medicine list
--
-- my_role(o), which returned a single role, is replaced by my_roles(o) and has_role(o, ...). Every rule
-- that used my_role is recreated here with has_role. Clinical records (visits, scans, review history)
-- are now readable only by roles that work with them; before this, every member could read them.

-- 1. Roles as a set ------------------------------------------------------------------------------

create function valid_roles(r text[]) returns boolean language sql immutable as $$
  select r is not null
     and cardinality(r) between 1 and 7
     and array_position(r, null) is null
     and r <@ array['admin', 'practitioner', 'visiting_practitioner', 'data_entry',
                    'front_desk', 'therapist', 'pharmacist']::text[]
     and cardinality(r) = (select count(distinct x) from unnest(r) x)
$$;

alter table memberships add column roles text[];
update memberships set roles = array[role];
alter table memberships alter column roles set not null;
alter table memberships add constraint memberships_roles_valid check (valid_roles(roles));

-- Rules and functions that read the old column are replaced below; drop them first.
drop policy pat_add on patients;
drop policy pat_upd on patients;
drop policy pat_read on patients;
drop policy id_read on patient_identity;
drop policy id_add on patient_identity;
drop policy id_upd on patient_identity;
drop policy vis_read on visits;
drop policy vis_add on visits;
drop policy vis_upd on visits;
drop policy fm_add on formulary;
drop policy fm_upd on formulary;
drop policy audit_read on audit_log;
drop policy pc_add on patient_consents;
drop policy vr_read on visit_reviews;
drop policy vr_send_back on visit_reviews;
drop policy scan_read on scans;
drop policy scan_add on scans;
drop policy scan_upd on scans;
drop policy access_read on access_log;

drop function my_role(uuid);
alter table memberships drop column role;

-- The caller's active roles in practice o (empty when they are not in it).
create function my_roles(o uuid) returns text[] language sql stable as $$
  select coalesce((select roles from memberships
                    where user_id = current_user_id() and org_id = o and status = 'active'), '{}'::text[])
$$;

-- Does the caller hold at least one of these roles in practice o?
create function has_role(o uuid, variadic r text[]) returns boolean language sql stable as $$
  select my_roles(o) && r
$$;

grant execute on function my_roles(uuid), has_role(uuid, text[]), valid_roles(text[]) to practice_app;

-- 2. Rules, recreated with has_role ---------------------------------------------------------------
-- Groups used below (keep in step with shared/src/roles.ts):
--   clinical: admin, practitioner, visiting_practitioner, data_entry
--   identity: admin, practitioner, visiting_practitioner, front_desk
--   clinician (verify, consent, unmark identity pages): practitioner, visiting_practitioner (+ admin where noted)

create policy pat_read on patients for select using (org_id in (select my_orgs()));
create policy pat_add on patients for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry', 'front_desk'));
create policy pat_upd on patients for update
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'))
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'));

create policy id_read on patient_identity for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk'));
create policy id_add on patient_identity for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk'));
create policy id_upd on patient_identity for update
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk'))
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk'));

create policy vis_read on visits for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));
create policy vis_add on visits for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));
create policy vis_upd on visits for update
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner')
         or (has_role(org_id, 'data_entry') and status = 'draft'))
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner')
              or (has_role(org_id, 'data_entry') and status = 'draft'));

create policy fm_add on formulary for insert with check (has_role(org_id, 'admin', 'practitioner'));
create policy fm_upd on formulary for update
  using (has_role(org_id, 'admin', 'practitioner')) with check (has_role(org_id, 'admin', 'practitioner'));

create policy audit_read on audit_log for select using (has_role(org_id, 'admin'));
create policy access_read on access_log for select using (has_role(org_id, 'admin'));

create policy pc_add on patient_consents for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner'));

create policy vr_read on visit_reviews for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));
create policy vr_send_back on visit_reviews for insert
  with check (action = 'sent_back' and has_role(org_id, 'practitioner', 'visiting_practitioner'));

create policy scan_read on scans for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));
create policy scan_add on scans for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));
create policy scan_upd on scans for update
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'))
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));

-- 3. Functions that checked a single role ---------------------------------------------------------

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
  changed := (new.visit_date, new.visit_type, new.data, new.source_text, new.source_page_ref, new.entry_mode, new.scan_ids)
             is distinct from
             (old.visit_date, old.visit_type, old.data, old.source_text, old.source_page_ref, old.entry_mode, old.scan_ids);

  if changed then
    new.status := 'draft';
    new.verified_by := null;
    new.verified_at := null;
  elsif new.status = 'verified' and old.status = 'draft' then
    if not has_role(new.org_id, 'practitioner', 'visiting_practitioner') then
      raise exception 'Only a practitioner can verify a visit';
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

create or replace function guard_scan() returns trigger language plpgsql as $$
declare
  ext text;
begin
  if tg_op = 'INSERT' then
    ext := case new.content_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png' else 'webp' end;
    if new.object_key is distinct from format('org/%s/patient/%s/%s.%s', new.org_id, new.patient_id, new.id, ext) then
      raise exception 'Scan storage name must be org/<practice>/patient/<patient>/<scan id>.<type>';
    end if;
    new.uploaded_by := current_user_id();
    new.uploaded_at := now();
    new.updated_at := now();
    new.status := 'active';
    return new;
  end if;

  -- What the file is, whose it is and who uploaded it never change.
  new.org_id := old.org_id;
  new.patient_id := old.patient_id;
  new.object_key := old.object_key;
  new.content_type := old.content_type;
  new.byte_size := old.byte_size;
  new.sha256 := old.sha256;
  new.width := old.width;
  new.height := old.height;
  new.uploaded_by := old.uploaded_by;
  new.uploaded_at := old.uploaded_at;
  new.updated_at := now();

  -- Anyone may mark a page as an identity page; only practitioners and admins may unmark it
  -- (otherwise data entry could unmark page 1 and open it).
  if old.is_identity_page and not new.is_identity_page
     and not has_role(new.org_id, 'admin', 'practitioner', 'visiting_practitioner') then
    raise exception 'Only a practitioner or admin can unmark an identity page';
  end if;
  -- Anyone may withdraw a page uploaded by mistake; only practitioners and admins may restore it.
  if old.status = 'withdrawn' and new.status = 'active'
     and not has_role(new.org_id, 'admin', 'practitioner', 'visiting_practitioner') then
    raise exception 'Only a practitioner or admin can restore a withdrawn page';
  end if;
  return new;
end $$;

create or replace function log_access(o uuid, p_kind text, p_patient uuid, p_object uuid, p_count integer)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_user_id() is null or cardinality(my_roles(o)) = 0 then
    raise exception 'Only people in this practice can be logged as viewing its records';
  end if;
  insert into access_log(org_id, user_id, kind, patient_id, object_id, result_count)
  values (o, current_user_id(), p_kind, p_patient, p_object, p_count);
end $$;

create or replace function require_admin(o uuid) returns void language plpgsql stable as $$
begin
  if not has_role(o, 'admin') then
    raise exception 'Only an admin of this practice can manage people';
  end if;
end $$;

-- Would practice o still have an active admin if person `leaving` lost the admin role?
create or replace function keep_an_admin(o uuid, leaving uuid) returns void language plpgsql stable as $$
begin
  if exists (select 1 from memberships where org_id = o and user_id = leaving and status = 'active' and 'admin' = any(roles))
     and not exists (select 1 from memberships where org_id = o and status = 'active' and 'admin' = any(roles) and user_id <> leaving) then
    raise exception 'A practice must keep at least one admin';
  end if;
end $$;

create function check_roles(p_roles text[]) returns void language plpgsql immutable as $$
begin
  if not valid_roles(p_roles) then
    raise exception 'Choose one or more roles from: admin, practitioner, visiting practitioner, data entry, front desk, therapist, pharmacist';
  end if;
end $$;

drop function invite_member(uuid, uuid, text, text, text);
drop function set_member_role(uuid, uuid, text);
drop function list_members(uuid);

create function invite_member(o uuid, uid uuid, p_email text, p_name text, p_roles text[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  clean_email text := lower(trim(p_email));
begin
  perform require_admin(o);
  perform check_roles(p_roles);
  if coalesce(trim(p_name), '') = '' or length(trim(p_name)) > 100 then
    raise exception 'A display name of up to 100 characters is needed';
  end if;
  if clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'That does not look like an email address';
  end if;
  if exists (select 1 from users where email = clean_email and id <> uid) then
    raise exception 'This email address belongs to another account';
  end if;
  if exists (select 1 from memberships where org_id = o and user_id = uid and status = 'active') then
    raise exception 'This person is already in the practice. Change their roles instead';
  end if;
  insert into users(id, email) values (uid, clean_email) on conflict (id) do nothing;
  insert into memberships(user_id, org_id, roles, status, updated_at) values (uid, o, p_roles, 'active', now())
    on conflict (user_id, org_id) do update set roles = excluded.roles, status = 'active', updated_at = now();
  insert into practice_staff(org_id, user_id, display_name) values (o, uid, trim(p_name))
    on conflict (org_id, user_id) do update set display_name = excluded.display_name;
  perform log_people(o, uid, 'INVITE:' || array_to_string(p_roles, ','));
end $$;

create function set_member_roles(o uuid, uid uuid, p_roles text[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform require_admin(o);
  perform check_roles(p_roles);
  if not exists (select 1 from memberships where org_id = o and user_id = uid and status = 'active') then
    raise exception 'This person is not in the practice';
  end if;
  if not ('admin' = any(p_roles)) then
    perform keep_an_admin(o, uid);
  end if;
  update memberships set roles = p_roles, updated_at = now() where org_id = o and user_id = uid;
  perform log_people(o, uid, 'ROLES:' || array_to_string(p_roles, ','));
end $$;

-- Everyone who is or was in the practice, with emails: for the practice's admins only.
create function list_members(o uuid)
returns table(user_id uuid, display_name text, email text, roles text[], status text, updated_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform require_admin(o);
  return query
    select m.user_id, s.display_name, u.email, m.roles, m.status, m.updated_at
      from memberships m
      join users u on u.id = m.user_id
      left join practice_staff s on s.org_id = m.org_id and s.user_id = m.user_id
     where m.org_id = o
     order by m.status, s.display_name;
end $$;

revoke execute on function invite_member(uuid, uuid, text, text, text[]), set_member_roles(uuid, uuid, text[]),
  list_members(uuid), check_roles(text[]) from public;
grant execute on function invite_member(uuid, uuid, text, text, text[]), set_member_roles(uuid, uuid, text[]),
  list_members(uuid) to practice_app;

create or replace function create_practice(p_name text, admin_id uuid, admin_email text, admin_name text)
returns uuid language plpgsql set search_path = public, pg_temp as $$
declare
  o uuid;
  clean_email text := lower(trim(admin_email));
begin
  if coalesce(trim(p_name), '') = '' or length(trim(p_name)) > 200 then
    raise exception 'A practice name of up to 200 characters is needed';
  end if;
  if coalesce(trim(admin_name), '') = '' or length(trim(admin_name)) > 100 then
    raise exception 'A display name of up to 100 characters is needed for the first admin';
  end if;
  if clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'That does not look like an email address';
  end if;
  if exists (select 1 from users where email = clean_email and id <> admin_id) then
    raise exception 'This email address belongs to another account';
  end if;
  -- The id is made here: "returning" would also need the read rule, and the owner reads no practice.
  o := gen_random_uuid();
  insert into organizations(id, name) values (o, trim(p_name));
  insert into users(id, email) values (admin_id, clean_email) on conflict (id) do nothing;
  insert into memberships(user_id, org_id, roles) values (admin_id, o, array['admin']);
  insert into practice_staff(org_id, user_id, display_name) values (o, admin_id, trim(admin_name));
  insert into audit_log(org_id, table_name, row_id, action, user_id) values (o, 'organizations', o, 'CREATE_PRACTICE', null);
  return o;
end $$;
