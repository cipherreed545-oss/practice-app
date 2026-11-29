-- 008_audit_more: found in the Phase 6 review. Changes to identity details and to the medicine list
-- were not written to the audit log, because audit() from 001 reads new.id and these tables have no
-- id column. audit_keyed() takes the key column's name instead (or none).
create function audit_keyed() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  rid uuid;
begin
  if tg_nargs > 0 then
    rid := (to_jsonb(new) ->> tg_argv[0])::uuid;
  end if;
  insert into audit_log(org_id, table_name, row_id, action, user_id)
  values (new.org_id, tg_table_name, rid, tg_op, current_user_id());
  return new;
end $$;

create trigger patient_identity_audit after insert or update on patient_identity
  for each row execute function audit_keyed('patient_id');
-- Medicines are keyed by name (not personal data); the audit row records who changed the list and when.
create trigger formulary_audit after insert or update on formulary
  for each row execute function audit_keyed();
