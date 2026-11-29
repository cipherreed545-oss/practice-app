-- 005_scans: Phase 4. Scanned page images, and which pages belong to which visit.
-- The image files live in private storage (S3 in AWS, SeaweedFS locally), reachable only by the API.
-- This table describes them. Nothing is ever deleted: a page uploaded by mistake is withdrawn.

create table scans(
  id uuid primary key,                         -- chosen by the API, because the storage name uses it
  org_id uuid not null,
  patient_id uuid not null,
  object_key text not null unique,             -- codes only, never the original file name (rule 7)
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  byte_size integer not null check (byte_size between 1 and 15728640),   -- up to 15 MB
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  width integer check (width > 0),
  height integer check (height > 0),
  page_number integer check (page_number between 1 and 1000),
  rotation smallint not null default 0 check (rotation in (0, 90, 180, 270)),
  is_identity_page boolean not null default false,
  status text not null default 'active' check (status in ('active', 'withdrawn')),
  uploaded_by uuid,
  uploaded_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (patient_id, org_id) references patients (id, org_id));
create index on scans (org_id, patient_id, page_number);
-- The same image twice for one patient is a duplicate, unless the first was withdrawn.
create unique index scans_no_duplicates on scans (org_id, patient_id, sha256) where status = 'active';

alter table scans enable row level security;
alter table scans force row level security;
-- Everyone in the practice may see that a page exists (page number, identity flag, size).
-- Opening an identity page's image is limited to practitioners and admins by the API, which reads
-- the image only after this table says the caller may (see api/src/routes/scans.ts).
create policy scan_read on scans for select using (org_id in (select my_orgs()));
create policy scan_add on scans for insert
  with check (my_role(org_id) in ('admin', 'practitioner', 'data_entry'));
create policy scan_upd on scans for update
  using (my_role(org_id) in ('admin', 'practitioner', 'data_entry'))
  with check (my_role(org_id) in ('admin', 'practitioner', 'data_entry'));
grant select, insert, update on scans to practice_app;   -- no delete

create function guard_scan() returns trigger language plpgsql as $$
declare
  ext text;
begin
  if tg_op = 'INSERT' then
    ext := case new.content_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png' else 'webp' end;
    if new.object_key is distinct from format('org/%s/patient/%s/%s.%s', new.org_id, new.patient_id, new.id, ext) then
      raise exception 'Scan storage name must be org/<practice>/patient/<patient>/<scan id>.<type>';
    end if;
    new.uploaded_by := current_user_id();
    new.uploaded_at := now();
    new.updated_at := now();
    new.status := 'active';
    return new;
  end if;

  -- What the file is, whose it is and who uploaded it never change.
  new.org_id := old.org_id;
  new.patient_id := old.patient_id;
  new.object_key := old.object_key;
  new.content_type := old.content_type;
  new.byte_size := old.byte_size;
  new.sha256 := old.sha256;
  new.width := old.width;
  new.height := old.height;
  new.uploaded_by := old.uploaded_by;
  new.uploaded_at := old.uploaded_at;
  new.updated_at := now();

  -- Anyone may mark a page as an identity page; only practitioners and admins may unmark it
  -- (otherwise data entry could unmark page 1 and open it).
  if old.is_identity_page and not new.is_identity_page and my_role(new.org_id) not in ('admin', 'practitioner') then
    raise exception 'Only a practitioner or admin can unmark an identity page';
  end if;
  -- Anyone may withdraw a page uploaded by mistake; only practitioners and admins may restore it.
  if old.status = 'withdrawn' and new.status = 'active' and my_role(new.org_id) not in ('admin', 'practitioner') then
    raise exception 'Only a practitioner or admin can restore a withdrawn page';
  end if;
  return new;
end $$;
create trigger scans_guard before insert or update on scans for each row execute function guard_scan();
create trigger scans_audit after insert or update on scans for each row execute function audit();

-- Which pages belong to a visit. Stored on the visit, so changing them is a change to the visit:
-- a verified visit goes back to draft, and data entry cannot change a verified visit's pages.
alter table visits add column scan_ids uuid[] not null default '{}';
create index on visits using gin (scan_ids);

create function guard_visit_scans() returns trigger language plpgsql as $$
begin
  if cardinality(new.scan_ids) <> (select count(distinct s) from unnest(new.scan_ids) s) then
    raise exception 'A page is linked to this visit twice';
  end if;
  -- Every page must be this patient's, in this practice, and (when newly linked) not withdrawn.
  if exists (
    select 1 from unnest(new.scan_ids) as linked(id)
     where not exists (
       select 1 from scans s
        where s.id = linked.id and s.org_id = new.org_id and s.patient_id = new.patient_id
          and (s.status = 'active' or (tg_op = 'UPDATE' and linked.id = any(old.scan_ids)))))
  then
    raise exception 'Only this patient''s own pages can be linked to the visit';
  end if;
  return new;
end $$;
create trigger visits_scans_guard before insert or update of scan_ids on visits
  for each row execute function guard_visit_scans();

-- The visit rules from 004, with the linked pages counted as part of what the visit says.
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
  changed := (new.visit_date, new.visit_type, new.data, new.source_text, new.source_page_ref, new.entry_mode, new.scan_ids)
             is distinct from
             (old.visit_date, old.visit_type, old.data, old.source_text, old.source_page_ref, old.entry_mode, old.scan_ids);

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
    new.verified_by := old.verified_by;
    new.verified_at := old.verified_at;
  end if;
  return new;
end $$;
