-- 007_access_log: Phase 6. Who looked at what. One row per record viewed, only ever added.
-- Changes are already in audit_log; this records reads. Search words are never stored (they are
-- personal data themselves): only that a search happened and how many results it returned.

create table access_log(
  id bigint generated always as identity primary key,
  org_id uuid not null references organizations,
  user_id uuid not null,
  at timestamptz not null default now(),
  kind text not null check (kind in ('patient', 'timeline', 'visit', 'identity', 'identity_search', 'scans',
                                     'scan_image', 'consents', 'members', 'review_queue', 'access_log')),
  patient_id uuid,
  object_id uuid,
  result_count integer check (result_count >= 0),
  foreign key (patient_id, org_id) references patients (id, org_id));
create index on access_log (org_id, at desc);
create index on access_log (org_id, patient_id, at desc);
create index on access_log (org_id, user_id, at desc);

alter table access_log enable row level security;
alter table access_log force row level security;
-- Admins read their own practice's log. Nobody else reads it through the app.
create policy access_read on access_log for select using (my_role(org_id) = 'admin');
-- Rows are written only by log_access() below, which runs as the owner.
create policy access_write on access_log for insert with check (current_user <> 'practice_app');
grant select on access_log to practice_app;   -- no insert, update or delete for the app

-- Record a read by the signed-in person. The API calls this in the same transaction as the read,
-- so if the log cannot be written, the read fails too. Anyone may only log in their own name, and
-- only in a practice they belong to.
create function log_access(o uuid, p_kind text, p_patient uuid, p_object uuid, p_count integer) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_user_id() is null or my_role(o) is null then
    raise exception 'Only people in this practice can be logged as viewing its records';
  end if;
  insert into access_log(org_id, user_id, kind, patient_id, object_id, result_count)
  values (o, current_user_id(), p_kind, p_patient, p_object, p_count);
end $$;
revoke execute on function log_access(uuid, text, uuid, uuid, integer) from public;
grant execute on function log_access(uuid, text, uuid, uuid, integer) to practice_app;
