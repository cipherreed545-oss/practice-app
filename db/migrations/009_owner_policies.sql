-- 009: owner-only rules name the owner (security review F16).
--
-- Five rules (from 004, 006 and 007) let the table owner write through its own functions and
-- triggers. They were written as "any role except practice_app", so any role added later and given
-- grants (for example a role for AI datasets) would pass them too. They now say "only the owner".
--
-- The owner's name is not fixed (migrator locally and in tests; not yet chosen in AWS), so it is
-- read from the catalog when this migration runs and written into each rule. If the owner role is
-- ever renamed, these rules let nobody through (fail closed) until a new migration updates them.
-- tests/test_catalog.py fails if a rule of the old "<> practice_app" kind ever comes back.
do $$
declare
  t text;
  owner name;
begin
  foreach t in array array['users', 'memberships', 'practice_staff', 'access_log', 'visit_reviews'] loop
    select c.relowner::regrole::name into owner from pg_class c where c.oid = format('public.%I', t)::regclass;
    if owner is distinct from current_user then
      raise exception 'Run this migration as the owner of table % (%), not as %', t, owner, current_user;
    end if;
    if owner = 'practice_app' then
      raise exception 'The application role must not own table %', t;
    end if;
  end loop;

  execute format('alter policy users_system on users using (current_user = %1$L) with check (current_user = %1$L)', owner);
  execute format('alter policy mem_system on memberships using (current_user = %1$L) with check (current_user = %1$L)', owner);
  execute format('alter policy staff_system on practice_staff using (current_user = %1$L) with check (current_user = %1$L)', owner);
  execute format('alter policy access_write on access_log with check (current_user = %L)', owner);
  execute format('alter policy vr_system on visit_reviews with check (action in (%L, %L) and current_user = %L)',
                 'verified', 'reopened', owner);
end $$;
