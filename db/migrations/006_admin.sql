-- 006_admin: Phase 5. Managing people (invite, roles, remove), the medicine list, identity details.

-- 1. People. A membership is active or removed; nothing is deleted (rule 10). A removed person loses
--    access at once, and their name stays on the records they entered or verified.
alter table memberships add column status text not null default 'active' check (status in ('active', 'removed'));
alter table memberships add column updated_at timestamptz not null default now();

-- Every access rule uses these two functions, so a removed membership counts for nothing anywhere.
create or replace function my_orgs() returns setof uuid language sql stable
  as $$ select org_id from memberships where user_id = current_user_id() and status = 'active' $$;
create or replace function my_role(o uuid) returns text language sql stable
  as $$ select role from memberships where user_id = current_user_id() and org_id = o and status = 'active' $$;

-- The app may not write users, memberships or staff names directly. Admins manage people only through
-- the functions below, which run as the table owner and check, inside the database, that the caller
-- is an admin of that practice. (A policy letting admins read others' memberships would have to query
-- memberships from its own policy, which PostgreSQL rejects as infinite recursion.)
-- These policies let only the owner (never practice_app) see and write every row.
create policy users_system on users for all
  using (current_user <> 'practice_app') with check (current_user <> 'practice_app');
create policy mem_system on memberships for all
  using (current_user <> 'practice_app') with check (current_user <> 'practice_app');
create policy staff_system on practice_staff for all
  using (current_user <> 'practice_app') with check (current_user <> 'practice_app');

create function require_admin(o uuid) returns void language plpgsql stable as $$
begin
  if my_role(o) is distinct from 'admin' then
    raise exception 'Only an admin of this practice can manage people';
  end if;
end $$;

create function keep_an_admin(o uuid, leaving uuid) returns void language plpgsql stable as $$
begin
  if (select role from memberships where org_id = o and user_id = leaving and status = 'active') = 'admin'
     and not exists (select 1 from memberships where org_id = o and status = 'active' and role = 'admin' and user_id <> leaving) then
    raise exception 'A practice must keep at least one admin';
  end if;
end $$;

create function log_people(o uuid, target uuid, what text) returns void language sql as $$
  insert into audit_log(org_id, table_name, row_id, action, user_id) values (o, 'memberships', target, what, current_user_id());
$$;

-- Add a person to a practice (or bring back someone who was removed). The user id is the account's
-- id from the sign-in service (Cognito's "sub"); the API creates the account there first.
create function invite_member(o uuid, uid uuid, p_email text, p_name text, p_role text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  clean_email text := lower(trim(p_email));
begin
  perform require_admin(o);
  if p_role not in ('admin', 'practitioner', 'data_entry') then
    raise exception 'The role must be admin, practitioner or data entry';
  end if;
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
    raise exception 'This person is already in the practice. Change their role instead';
  end if;
  insert into users(id, email) values (uid, clean_email) on conflict (id) do nothing;
  insert into memberships(user_id, org_id, role, status, updated_at) values (uid, o, p_role, 'active', now())
    on conflict (user_id, org_id) do update set role = excluded.role, status = 'active', updated_at = now();
  insert into practice_staff(org_id, user_id, display_name) values (o, uid, trim(p_name))
    on conflict (org_id, user_id) do update set display_name = excluded.display_name;
  perform log_people(o, uid, 'INVITE:' || p_role);
end $$;

create function set_member_role(o uuid, uid uuid, p_role text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform require_admin(o);
  if p_role not in ('admin', 'practitioner', 'data_entry') then
    raise exception 'The role must be admin, practitioner or data entry';
  end if;
  if not exists (select 1 from memberships where org_id = o and user_id = uid and status = 'active') then
    raise exception 'This person is not in the practice';
  end if;
  if p_role <> 'admin' then
    perform keep_an_admin(o, uid);
  end if;
  update memberships set role = p_role, updated_at = now() where org_id = o and user_id = uid;
  perform log_people(o, uid, 'ROLE:' || p_role);
end $$;

create function remove_member(o uuid, uid uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform require_admin(o);
  if not exists (select 1 from memberships where org_id = o and user_id = uid and status = 'active') then
    raise exception 'This person is not in the practice';
  end if;
  perform keep_an_admin(o, uid);
  update memberships set status = 'removed', updated_at = now() where org_id = o and user_id = uid;
  perform log_people(o, uid, 'REMOVE');
end $$;

create function set_display_name(o uuid, uid uuid, p_name text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform require_admin(o);
  if coalesce(trim(p_name), '') = '' or length(trim(p_name)) > 100 then
    raise exception 'A display name of up to 100 characters is needed';
  end if;
  update practice_staff set display_name = trim(p_name) where org_id = o and user_id = uid;
  if not found then
    raise exception 'This person is not in the practice';
  end if;
  perform log_people(o, uid, 'RENAME');
end $$;

-- Everyone who is or was in the practice, with emails: for the practice's admins only.
create function list_members(o uuid)
returns table(user_id uuid, display_name text, email text, role text, status text, updated_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform require_admin(o);
  return query
    select m.user_id, s.display_name, u.email, m.role, m.status, m.updated_at
      from memberships m
      join users u on u.id = m.user_id
      left join practice_staff s on s.org_id = m.org_id and s.user_id = m.user_id
     where m.org_id = o
     order by m.status, s.display_name;
end $$;

revoke execute on function invite_member(uuid, uuid, text, text, text), set_member_role(uuid, uuid, text),
  remove_member(uuid, uuid), set_display_name(uuid, uuid, text), list_members(uuid),
  require_admin(uuid), keep_an_admin(uuid, uuid), log_people(uuid, uuid, text) from public;
grant execute on function invite_member(uuid, uuid, text, text, text), set_member_role(uuid, uuid, text),
  remove_member(uuid, uuid), set_display_name(uuid, uuid, text), list_members(uuid) to practice_app;

-- 2. Medicine list: medicines are retired, never deleted. Admins and practitioners manage it (001).
alter table formulary add column active boolean not null default true;
alter table formulary add column created_at timestamptz not null default now();

-- 3. Identity details: which patient and practice they belong to never changes; record when edited.
alter table patient_identity add column updated_at timestamptz not null default now();
create function guard_identity() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    new.patient_id := old.patient_id;
    new.org_id := old.org_id;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger patient_identity_guard before insert or update on patient_identity
  for each row execute function guard_identity();
