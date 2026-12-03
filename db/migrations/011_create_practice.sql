-- 011: creating a practice and its first admin, and registering form versions, by the database
-- owner only (Phase 7.6).
--
-- Locally, practices come from the dummy seed, loaded by a superuser. In AWS there is no superuser,
-- and row-level security is forced even for the owner, so the owner needs a rule of its own to add
-- a practice. The app (practice_app) still cannot create practices: only an administrator, running
-- the one-off database task as the owner (the migration role), can.
--
-- The first admin's user id is their Cognito account id ("sub"), created by hand once (see
-- infra/README.md); from then on that admin adds everyone else in the app.

-- Only the owner may add organizations and register form versions (the database task does both;
-- same pattern as migration 009: the owner's name is read here). Locally these were loaded by a
-- superuser, which AWS does not have.
do $$
declare
  t text;
  owner name;
begin
  foreach t in array array['organizations', 'schema_versions'] loop
    select c.relowner::regrole::name into owner from pg_class c where c.oid = format('public.%I', t)::regclass;
    if owner is distinct from current_user then
      raise exception 'Run this migration as the owner of table % (%), not as %', t, owner, current_user;
    end if;
  end loop;
  execute format('create policy org_system on organizations for insert with check (current_user = %L)', owner);
  execute format('create policy sv_system on schema_versions for insert with check (current_user = %L)', owner);
  -- Registering a version uses "on conflict do nothing", which also needs to see existing versions.
  -- Form definitions are not patient data.
  execute format('create policy sv_system_read on schema_versions for select using (current_user = %L)', owner);
end $$;

create function create_practice(p_name text, admin_id uuid, admin_email text, admin_name text) returns uuid
language plpgsql set search_path = public, pg_temp as $$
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
  insert into memberships(user_id, org_id, role) values (admin_id, o, 'admin');
  insert into practice_staff(org_id, user_id, display_name) values (o, admin_id, trim(admin_name));
  insert into audit_log(org_id, table_name, row_id, action, user_id) values (o, 'organizations', o, 'CREATE_PRACTICE', null);
  return o;
end $$;
-- Nobody but the owner (who owns the function) may run it; in particular not the app.
revoke execute on function create_practice(text, uuid, text, text) from public;
