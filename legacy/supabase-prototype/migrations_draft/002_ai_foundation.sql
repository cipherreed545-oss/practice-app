-- DRAFT migration 002. Not tested. Claude Code must review it, add isolation tests, and adapt it in Phase 1b.

-- Practice-level AI settings. Changed only by the platform owner (no update policy exists for the app).
alter table organizations
  add column allow_frontier_api boolean not null default false,      -- may send de-identified text to a third-party model API
  add column allow_inhouse_training boolean not null default false,  -- may use own de-identified data to train in-house models
  add column allow_pooled_training boolean not null default false;   -- may contribute de-identified data to a dataset shared across practices

-- Consent by purpose. Append-only: a withdrawal is a new row. The latest row per patient and purpose wins.
create table patient_consents(
  id uuid primary key default gen_random_uuid(), org_id uuid not null, patient_id uuid not null,
  purpose text not null check(purpose in('care_record','ai_decision_support','ai_model_training','pooled_training')),
  status text not null check(status in('given','withdrawn')),
  given_by text not null check(given_by in('patient','parent_or_guardian')),
  notice_version text not null,
  recorded_by uuid default auth.uid(), recorded_at timestamptz default now(),
  foreign key(patient_id,org_id) references patients(id,org_id));
create index on patient_consents(org_id,patient_id,purpose,recorded_at desc);
alter table patient_consents enable row level security;
create policy pc_read on patient_consents for select using (org_id in (select my_orgs()));
create policy pc_add on patient_consents for insert with check (my_role(org_id) in ('admin','practitioner','data_entry'));
-- no update or delete policies

-- Provenance and original text for every visit.
alter table visits
  add column source_text text,            -- verbatim transcription of the page (Marathi or English)
  add column source_page_ref text,        -- scan file and page number
  add column data_origin text not null default 'manual' check(data_origin in('manual','ai_extracted','ai_extracted_edited')),
  add column extraction_meta jsonb;       -- model id, prompt version, per-field confidence

-- Canonical vocabulary shared by all practices. Written by the platform owner only.
create table terminology(kind text not null, code text not null, label_en text not null, label_mr text,
  synonyms text[] not null default '{}', active boolean not null default true, primary key(kind,code));
alter table terminology enable row level security;
create policy term_read on terminology for select to authenticated using (true);
alter table formulary add column medicine_code text;  -- maps a practice's local name to terminology(kind='medicine')

-- The only door to AI training data: verified visits, practice allows it, latest patient consent is 'given'.
-- Training exports use this view (via a service job), then de-identify. Repeat the pattern for other purposes.
create view ai_eligible_for_training with (security_invoker=true) as
select v.* from visits v join organizations o on o.id=v.org_id
where v.status='verified' and o.allow_inhouse_training
  and (select c.status from patient_consents c where c.org_id=v.org_id and c.patient_id=v.patient_id
       and c.purpose='ai_model_training' order by c.recorded_at desc limit 1)='given';
