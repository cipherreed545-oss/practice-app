-- 002_ai_foundation: consent by purpose, practice AI settings, provenance, shared terminology,
-- and the single view through which data may become AI training material.
-- See AI_FOUNDATION.md.

-- Practice-level AI settings. The application role has no UPDATE privilege on organizations,
-- so only the platform owner (migration role) can change them.
alter table organizations
  add column allow_frontier_api boolean not null default false,
  add column allow_inhouse_training boolean not null default false,
  add column allow_pooled_training boolean not null default false;

-- Consent by purpose. Append-only: a withdrawal is a new row; the latest row per patient and purpose wins.
create table patient_consents(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  patient_id uuid not null,
  purpose text not null
    check (purpose in ('care_record','ai_decision_support','ai_model_training','pooled_training')),
  status text not null check (status in ('given','withdrawn')),
  given_by text not null check (given_by in ('patient','parent_or_guardian')),
  notice_version text not null,
  recorded_by uuid default current_user_id(),
  recorded_at timestamptz not null default now(),
  foreign key (patient_id, org_id) references patients (id, org_id));
create index on patient_consents (org_id, patient_id, purpose, recorded_at desc);
alter table patient_consents enable row level security;
alter table patient_consents force row level security;
create policy pc_read on patient_consents for select using (org_id in (select my_orgs()));
-- Recording consent is a legal act: practitioners and admins only, not data entry operators.
create policy pc_add on patient_consents for insert with check (my_role(org_id) in ('admin','practitioner'));
grant select, insert on patient_consents to practice_app;   -- no update, no delete

-- Provenance and original text for every visit.
alter table visits
  add column source_text text,
  add column source_page_ref text,
  add column data_origin text not null default 'manual'
    check (data_origin in ('manual','ai_extracted','ai_extracted_edited')),
  add column extraction_meta jsonb;

-- Canonical vocabulary shared by all practices. Written by the platform owner only.
create table terminology(
  kind text not null,
  code text not null,
  label_en text not null,
  label_mr text,
  synonyms text[] not null default '{}',
  active boolean not null default true,
  primary key (kind, code));
alter table terminology enable row level security;
alter table terminology force row level security;
create policy term_read on terminology for select using (current_user_id() is not null);
grant select on terminology to practice_app;

alter table formulary add column medicine_code text;   -- maps a practice's local name to terminology(kind='medicine')

-- The only door to AI training data: verified visits, practice allows it, latest patient consent is 'given'.
-- security_invoker makes the caller's row-level security apply. Training exports run as a dedicated
-- service job, then de-identify. Repeat this pattern for other purposes.
create view ai_eligible_for_training with (security_invoker = true) as
select v.*
from visits v
join organizations o on o.id = v.org_id
where v.status = 'verified'
  and o.allow_inhouse_training
  and (select c.status from patient_consents c
        where c.org_id = v.org_id and c.patient_id = v.patient_id and c.purpose = 'ai_model_training'
        order by c.recorded_at desc, c.id desc limit 1) = 'given';
grant select on ai_eligible_for_training to practice_app;
