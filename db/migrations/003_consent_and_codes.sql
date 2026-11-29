-- 003_consent_and_codes: fixes found reviewing 002, one source of truth for consent, and visit type codes.

-- 1. Consent order. "Latest" was decided by recorded_at with a random id as tie-break. Two rows saved in
--    one transaction share recorded_at (now() is the transaction start), so a withdrawal could lose to
--    the consent it withdrew. seq numbers rows in the order they were saved; nobody can set it.
alter table patient_consents add column seq bigint generated always as identity;
alter table patient_consents add constraint patient_consents_seq_key unique (seq);
create index on patient_consents (org_id, patient_id, purpose, seq desc);

-- 2. Who recorded consent, and when, is set by the database. The app could previously record consent
--    in someone else's name or backdate it.
create function guard_consent() returns trigger language plpgsql as $$
begin
  new.recorded_by := current_user_id();
  new.recorded_at := now();
  return new;
end $$;
create trigger patient_consents_guard before insert on patient_consents
  for each row execute function guard_consent();

-- 3. Consent is a legal record: put it in the audit log like visits and patients.
create trigger patient_consents_audit after insert on patient_consents
  for each row execute function audit();

-- 4. One source of truth for consent: patient_consents. The single status on patients is removed
--    (it was never used for saved data). The current status per purpose is the latest row.
alter table patients drop column consent_status;

create view patient_consent_current with (security_invoker = true) as
select distinct on (org_id, patient_id, purpose)
       org_id, patient_id, purpose, status, given_by, notice_version, recorded_by, recorded_at
  from patient_consents
 order by org_id, patient_id, purpose, seq desc;
grant select on patient_consent_current to practice_app;

-- The AI gate uses the same ordering.
create or replace view ai_eligible_for_training with (security_invoker = true) as
select v.*
from visits v
join organizations o on o.id = v.org_id
where v.status = 'verified'
  and o.allow_inhouse_training
  and (select c.status from patient_consents c
        where c.org_id = v.org_id and c.patient_id = v.patient_id and c.purpose = 'ai_model_training'
        order by c.seq desc limit 1) = 'given';

-- 5. Visit type is stored as a code, like every option (schema version 2.0). If any visit still holds
--    an old label, adding the constraint fails and the whole migration is rolled back: nothing is
--    changed silently.
alter table visits drop constraint visits_visit_type_check;
alter table visits add constraint visits_visit_type_check check (visit_type in ('first_visit', 'follow_up'));
