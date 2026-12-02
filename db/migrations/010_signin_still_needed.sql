-- 010: removing a person also turns off their sign-in account, unless they still work at another
-- practice (security review F17).
--
-- The app cannot see other practices' memberships (row-level security), and must not: practices are
-- independent. This function answers one yes/no question for the admin who has just removed someone:
-- "is this person still active in some other practice?" It never says which practice, and only an
-- admin of practice o may ask, only about someone whose membership in o is removed.
create function signin_still_needed(o uuid, uid uuid) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform require_admin(o);
  if not exists (select 1 from memberships where org_id = o and user_id = uid and status = 'removed') then
    raise exception 'Only someone removed from this practice can be checked';
  end if;
  return exists (select 1 from memberships where user_id = uid and org_id <> o and status = 'active');
end $$;
revoke execute on function signin_still_needed(uuid, uuid) from public;
grant execute on function signin_still_needed(uuid, uuid) to practice_app;
