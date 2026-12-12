-- 030_ai_scan_reading: clinic suite step 5, part a. The records behind reading scanned pages with Claude.
-- Numbered 030 so it cannot clash with steps 2 and 3, which are built at the same time (016 to 029).
--
-- 1. A consent purpose of its own: sending de-identified page images to an AI service to fill in a draft.
-- 2. ai_runs: every reading, successful or not, with the model, the pages, what came back, tokens and cost.
--    Add-only. Pages marked as identity pages, and page 1 of a file, can never be part of a run.
-- 3. Provenance on visits: a visit made from a reading points to its run, and data_origin is set by the
--    database only ('ai_extracted', then 'ai_extracted_edited' once anyone changes what was read).
-- 4. ai_feedback: the practitioner's field-by-field check of an AI draft. Verifying such a visit needs
--    a check of exactly the version being verified, by the person verifying it.
-- 5. ai_field_accuracy: per field, how often what was read was kept, changed, added or removed.

-- 1. Consent purpose ---------------------------------------------------------------------------------
alter table patient_consents drop constraint patient_consents_purpose_check;
alter table patient_consents add constraint patient_consents_purpose_check
  check (purpose in ('care_record', 'ai_decision_support', 'ai_model_training', 'pooled_training', 'ai_scan_reading'));

-- 2. Runs --------------------------------------------------------------------------------------------
create table ai_runs(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  patient_id uuid not null,
  task text not null check (task in ('scan_reading')),
  provider text not null check (provider in ('fake', 'bedrock')),
  model text not null check (length(model) between 1 and 200),
  scan_ids uuid[] not null check (cardinality(scan_ids) between 1 and 20),
  status text not null check (status in ('succeeded', 'failed')),
  output jsonb,                                   -- what was read, after checking, before anyone edited it
  error text check (length(error) <= 300),        -- a fixed message written by the API, never model text
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  cost_usd numeric(12, 6) check (cost_usd >= 0),
  duration_ms integer check (duration_ms >= 0),
  requested_by uuid,
  requested_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (patient_id, org_id) references patients (id, org_id),
  check ((status = 'succeeded') = (output is not null)),
  check (status = 'failed' or error is null));
create index on ai_runs (org_id, requested_at desc);
create index on ai_runs (org_id, patient_id);

alter table ai_runs enable row level security;
alter table ai_runs force row level security;
-- The same people who read and enter visits and scans.
create policy air_read on ai_runs for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));
create policy air_add on ai_runs for insert
  with check (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));
grant select, insert on ai_runs to practice_app;   -- no update, no delete: the log is add-only

create function guard_ai_run() returns trigger language plpgsql as $$
begin
  new.requested_by := current_user_id();
  new.requested_at := now();
  if cardinality(new.scan_ids) <> (select count(distinct s) from unnest(new.scan_ids) s) then
    raise exception 'A page is listed twice in this reading';
  end if;
  -- Every page must be this patient's, in this practice, active, and never an identity page or page 1.
  if exists (
    select 1 from unnest(new.scan_ids) as listed(id)
     where not exists (
       select 1 from scans s
        where s.id = listed.id and s.org_id = new.org_id and s.patient_id = new.patient_id
          and s.status = 'active' and not s.is_identity_page and s.page_number is distinct from 1))
  then
    raise exception 'Only this patient''s own active pages can be read, never an identity page or page 1';
  end if;
  return new;
end $$;
create trigger ai_runs_guard before insert on ai_runs for each row execute function guard_ai_run();
create trigger ai_runs_audit after insert on ai_runs for each row execute function audit();

-- 3. Provenance on visits ------------------------------------------------------------------------------
alter table visits add column ai_run_id uuid;
alter table visits add constraint visits_ai_run_fkey foreign key (ai_run_id, org_id) references ai_runs (id, org_id);
create unique index visits_one_per_ai_run on visits (ai_run_id) where ai_run_id is not null;

-- Runs after visits_guard (triggers fire in name order), so status here is what that rule decided.
create function guard_visit_origin() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.ai_run_id is null then
      new.data_origin := 'manual';
      new.extraction_meta := null;
      return new;
    end if;
    if not exists (
      select 1 from ai_runs r
       where r.id = new.ai_run_id and r.org_id = new.org_id and r.patient_id = new.patient_id
         and r.status = 'succeeded' and r.requested_by = current_user_id()
         and r.requested_at > now() - interval '1 day')
    then
      raise exception 'A visit can be made from a reading only by the person who ran it, for the same patient, on the same day';
    end if;
    new.data_origin := 'ai_extracted';
    new.extraction_meta := (select jsonb_build_object('ai_run_id', r.id, 'provider', r.provider, 'model', r.model)
                              from ai_runs r where r.id = new.ai_run_id);
    return new;
  end if;

  -- Where a visit came from never changes.
  new.ai_run_id := old.ai_run_id;
  new.extraction_meta := old.extraction_meta;
  if old.data_origin = 'manual' then
    new.data_origin := 'manual';
  elsif (new.visit_date, new.visit_type, new.data, new.source_text)
        is distinct from (old.visit_date, old.visit_type, old.data, old.source_text) then
    new.data_origin := 'ai_extracted_edited';
  else
    new.data_origin := old.data_origin;
  end if;

  -- Verifying a visit made from a reading needs the verifier's field-by-field check of this exact version.
  if new.ai_run_id is not null and new.status = 'verified' and old.status = 'draft' then
    if not exists (
      select 1 from ai_feedback f
       where f.visit_id = new.id and f.org_id = new.org_id and f.visit_version = old.updated_at
         and f.checked_by = current_user_id())
    then
      raise exception 'Check every field Claude filled in before verifying this visit';
    end if;
  end if;
  return new;
end $$;

-- 4. Field-by-field checks -----------------------------------------------------------------------------
create table ai_feedback(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  visit_id uuid not null,
  ai_run_id uuid not null,
  visit_version timestamptz not null,     -- the visit's updated_at when it was checked
  fields jsonb not null,                  -- {"complaints.items.0.score": "kept" | "changed" | "added" | "removed"}
  checked_by uuid,
  checked_at timestamptz not null default now(),
  foreign key (visit_id, org_id) references visits (id, org_id),
  foreign key (ai_run_id, org_id) references ai_runs (id, org_id),
  check (jsonb_typeof(fields) = 'object'));
create index on ai_feedback (org_id, visit_id);

alter table ai_feedback enable row level security;
alter table ai_feedback force row level security;
create policy aif_read on ai_feedback for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'data_entry'));
create policy aif_add on ai_feedback for insert
  with check (has_role(org_id, 'practitioner', 'visiting_practitioner'));
grant select, insert on ai_feedback to practice_app;   -- add-only

create function guard_ai_feedback() returns trigger language plpgsql as $$
begin
  new.checked_by := current_user_id();
  new.checked_at := now();
  if my_registration(new.org_id) is distinct from 'checked' then
    raise exception 'Only a practitioner whose registration has been checked and is current can check a reading';
  end if;
  if not exists (
    select 1 from visits v
     where v.id = new.visit_id and v.org_id = new.org_id and v.ai_run_id = new.ai_run_id
       and v.updated_at = new.visit_version and v.status = 'draft')
  then
    raise exception 'This check does not match the visit as it is now. Reload the visit';
  end if;
  if exists (select 1 from jsonb_each(new.fields) e
              where jsonb_typeof(e.value) <> 'string' or e.value #>> '{}' not in ('kept', 'changed', 'added', 'removed')
                 or length(e.key) > 200) then
    raise exception 'Each checked field must be kept, changed, added or removed';
  end if;
  return new;
end $$;
create trigger ai_feedback_guard before insert on ai_feedback for each row execute function guard_ai_feedback();
create trigger ai_feedback_audit after insert on ai_feedback for each row execute function audit();

-- Created after ai_feedback exists, because the function reads it.
create trigger visits_origin before insert or update on visits for each row execute function guard_visit_origin();

-- 5. Accuracy per field --------------------------------------------------------------------------------
-- Row numbers are folded together (complaints.items.0.score and .1.score count as complaints.items.*.score).
-- The latest check of each visit counts.
create view ai_field_accuracy with (security_invoker = true) as
with latest as (
  select distinct on (f.visit_id) f.org_id, f.fields
    from ai_feedback f
   order by f.visit_id, f.checked_at desc, f.id desc)
select l.org_id,
       regexp_replace(e.key, '\.[0-9]+\.', '.*.', 'g') as field,
       count(*) filter (where e.value #>> '{}' = 'kept')    as kept,
       count(*) filter (where e.value #>> '{}' = 'changed') as changed,
       count(*) filter (where e.value #>> '{}' = 'added')   as added,
       count(*) filter (where e.value #>> '{}' = 'removed') as removed,
       count(*) as total
  from latest l cross join lateral jsonb_each(l.fields) e
 group by l.org_id, regexp_replace(e.key, '\.[0-9]+\.', '.*.', 'g');
grant select on ai_field_accuracy to practice_app;
