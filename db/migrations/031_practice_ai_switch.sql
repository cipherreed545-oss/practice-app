-- 031: the platform owner switches reading pages with AI on or off for one practice (step 5b).
--
-- organizations.allow_frontier_api (migration 002) is the practice's AI switch, and the app role has
-- no UPDATE on organizations, so only the owner can change it. But row-level security is forced even
-- for the owner, and until now the owner had no rule to read or change a practice, so in AWS nobody
-- could switch it on. The owner gets two rules here (same pattern as migrations 009 and 011: the
-- owner's name is read here) and one function, run through scripts/aws_db_task.py.
-- Practice names and settings are not patient data.
do $$
declare
  owner name;
begin
  select c.relowner::regrole::name into owner from pg_class c where c.oid = 'public.organizations'::regclass;
  if owner is distinct from current_user then
    raise exception 'Run this migration as the owner of table organizations (%), not as %', owner, current_user;
  end if;
  execute format('create policy org_system_read on organizations for select using (current_user = %L)', owner);
  execute format('create policy org_system_ai on organizations for update using (current_user = %1$L) with check (current_user = %1$L)', owner);
end $$;

create function set_practice_ai_reading(o uuid, p_allowed boolean) returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  if p_allowed is null then
    raise exception 'Say true or false';
  end if;
  update organizations set allow_frontier_api = p_allowed where id = o;
  if not found then
    raise exception 'No practice has id %', o;
  end if;
  insert into audit_log(org_id, table_name, row_id, action, user_id)
  values (o, 'organizations', o, case when p_allowed then 'AI_READING_ON' else 'AI_READING_OFF' end, null);
end $$;
-- Nobody but the owner (who owns the function) may run it; in particular not the app.
revoke execute on function set_practice_ai_reading(uuid, boolean) from public;
