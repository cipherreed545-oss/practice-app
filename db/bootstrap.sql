-- Run ONCE per database by an administrator (on RDS: the master user), before any migration.
-- It creates the application role. Migrations are then run by a separate owner role that
-- owns the tables. Both roles must NOT be superusers and must NOT have BYPASSRLS.
--
-- practice_app: what the API connects as. It has only the grants the migrations give it.
-- In AWS: give it a login and a password stored in Secrets Manager, e.g.
--   alter role practice_app login password '...';
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'practice_app') then
    create role practice_app nologin nosuperuser nobypassrls;
  end if;
end $$;
