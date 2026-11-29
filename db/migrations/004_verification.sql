-- 004_verification: Phase 3. Verification rules, review history, and colleagues' names.

-- 1. When a visit was verified.
alter table visits add column verified_at timestamptz;
alter table visits add constraint visits_id_org_key unique (id, org_id);

-- 2. The visit rules, replacing guard_visit from 001.
--    - New visits are drafts entered by the caller (unchanged).
--    - Practice, patient, author and form version never change (form version is new here: rule 8).
--    - Any change to what the visit says (date, type, form data, original text, page reference,
--      entry mode) puts it back to draft and clears the verifier. Verifying is a separate step,
--      so a verification always applies to the exact content that was checked.
--    - Only a practitioner can verify. A verified visit only returns to draft by being changed.
create or replace function guard_visit() returns trigger language plpgsql as $$
declare
  changed boolean;
begin
  if tg_op = 'INSERT' then
    new.status := 'draft';
    new.entered_by := current_user_id();
    new.verified_by := null;
    new.verified_at := null;
    return new;
  end if;

  new.org_id := old.org_id;
  new.patient_id := old.patient_id;
  new.entered_by := old.entered_by;
  new.schema_version := old.schema_version;
  new.updated_at := now();
  changed := (new.visit_date, new.visit_type, new.data, new.source_text, new.source_page_ref, new.entry_mode)
             is distinct from
             (old.visit_date, old.visit_type, old.data, old.source_text, old.source_page_ref, old.entry_mode);

  if changed then
    new.status := 'draft';
    new.verified_by := null;
    new.verified_at := null;
  elsif new.status = 'verified' and old.status = 'draft' then
    if my_role(new.org_id) is distinct from 'practitioner' then
      raise exception 'Only a practitioner can verify a visit';
    end if;
    new.verified_by := current_user_id();
    new.verified_at := now();
  elsif new.status = 'draft' and old.status = 'verified' then
    raise exception 'A verified visit returns to draft only when it is changed';
  else
    new.verified_by := old.verified_by;   -- nobody can rewrite who verified, or when
    new.verified_at := old.verified_at;
  end if;
  return new;
end $$;

-- 3. Review history: each verification, each return to draft by an edit, and each "sent back with a
--    note". Rows are only ever added. Verifications and returns to draft are written by the database
--    itself (trigger below); the app may only add "sent_back" rows, and only as a practitioner.
create table visit_reviews(
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,
  org_id uuid not null,
  visit_id uuid not null,
  action text not null check (action in ('verified', 'reopened', 'sent_back')),
  note text check (note is null or length(note) between 1 and 1000),
  by_user uuid,
  at timestamptz not null default now(),
  foreign key (visit_id, org_id) references visits (id, org_id));
create index on visit_reviews (org_id, visit_id, seq);

alter table visit_reviews enable row level security;
alter table visit_reviews force row level security;
create policy vr_read on visit_reviews for select using (org_id in (select my_orgs()));
create policy vr_send_back on visit_reviews for insert
  with check (action = 'sent_back' and my_role(org_id) = 'practitioner');
-- Rows written by the visits trigger run as the table owner, never as the application role.
create policy vr_system on visit_reviews for insert
  with check (action in ('verified', 'reopened') and current_user <> 'practice_app');
grant select, insert on visit_reviews to practice_app;   -- no update, no delete

create function guard_review() returns trigger language plpgsql as $$
begin
  new.by_user := current_user_id();
  new.at := now();
  if new.action = 'sent_back' then
    if new.note is null then
      raise exception 'Sending a visit back needs a note';
    end if;
    if (select status from visits where id = new.visit_id and org_id = new.org_id) is distinct from 'draft' then
      -- Also the answer for a visit of another practice, which this check cannot see.
      raise exception 'Only a draft visit of this practice can be sent back';
    end if;
  end if;
  return new;
end $$;
create trigger visit_reviews_guard before insert on visit_reviews
  for each row execute function guard_review();

create function log_visit_review() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.status = 'draft' and new.status = 'verified' then
    insert into visit_reviews(org_id, visit_id, action) values (new.org_id, new.id, 'verified');
  elsif old.status = 'verified' and new.status = 'draft' then
    insert into visit_reviews(org_id, visit_id, action) values (new.org_id, new.id, 'reopened');
  end if;
  return new;
end $$;
create trigger visits_review_log after update on visits
  for each row execute function log_visit_review();

-- 4. Colleagues' names. Staff names are not patient data (CLAUDE.md rule 7 is about patients).
--    Each person's display name in a practice, for example "Dr Kulkarni". Anyone in the practice
--    can read the names of its people; nobody can read another practice's. Email addresses stay in
--    users, readable only by their owner. (A policy letting colleagues read each other's
--    memberships would have to query memberships from its own policy, which PostgreSQL rejects as
--    infinite recursion; this separate table avoids that.)
--    Rows are added by the administrator script for now; admin screens come in Phase 5.
create table practice_staff(
  org_id uuid not null,
  user_id uuid not null,
  display_name text not null check (length(display_name) between 1 and 100),
  primary key (org_id, user_id),
  foreign key (user_id, org_id) references memberships (user_id, org_id) on delete cascade);
alter table practice_staff enable row level security;
alter table practice_staff force row level security;
create policy staff_read on practice_staff for select using (org_id in (select my_orgs()));
grant select on practice_staff to practice_app;   -- read only for now
