-- 013: branches within a practice (clinic suite step 1b).
--
-- A practice may work from more than one place. Each practice has one main branch, made with the
-- practice, and admins may add more. Patients belong to the practice, not to a branch, so a patient
-- seen at two branches keeps one record. Each visit records the branch it took place at; a visit
-- saved without one is put at the main branch.
--
-- Branches are never deleted: a branch that is no longer used is closed, and its visits keep
-- pointing at it. The main branch cannot be closed.

create table branches(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  name text not null,
  is_main boolean not null default false,
  status text not null default 'active' check (status in ('active', 'closed')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id));
create unique index branches_one_main on branches (org_id) where is_main;
create unique index branches_unique_name on branches (org_id, lower(name));

alter table branches enable row level security;
alter table branches force row level security;
-- Everyone in the practice may see its branches (names of places, not patient data).
create policy br_read on branches for select using (org_id in (select my_orgs()));
create policy br_add on branches for insert with check (has_role(org_id, 'admin'));
create policy br_upd on branches for update using (has_role(org_id, 'admin')) with check (has_role(org_id, 'admin'));
grant select, insert, update on branches to practice_app;   -- no delete

-- The owner makes each practice's main branch (trigger below) and fills in existing visits. Same
-- pattern as migrations 009 and 011: the owner's name is read here and written into the rule.
do $$
declare
  owner name;
begin
  select c.relowner::regrole::name into owner from pg_class c where c.oid = 'public.branches'::regclass;
  if owner is distinct from current_user then
    raise exception 'Run this migration as the owner of table branches (%), not as %', owner, current_user;
  end if;
  execute format('create policy br_system on branches using (current_user = %1$L) with check (current_user = %1$L)', owner);
end $$;

create function guard_branch() returns trigger language plpgsql as $$
begin
  new.name := trim(new.name);
  if new.name = '' or length(new.name) > 100 then
    raise exception 'A branch name of up to 100 characters is needed';
  end if;
  if tg_op = 'INSERT' then
    -- Only the owner's trigger makes a main branch; admins add other branches, always active.
    if new.is_main and current_user_id() is not null then
      raise exception 'A practice has one main branch, made with the practice';
    end if;
    new.created_by := current_user_id();
    new.created_at := now();
    new.updated_at := now();
    if not new.is_main then
      new.status := 'active';
    end if;
    return new;
  end if;
  new.id := old.id;
  new.org_id := old.org_id;
  new.is_main := old.is_main;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  new.updated_at := now();
  if new.is_main and new.status <> 'active' then
    raise exception 'The main branch cannot be closed';
  end if;
  return new;
end $$;
create trigger branches_guard before insert or update on branches for each row execute function guard_branch();
create trigger branches_audit after insert or update on branches for each row execute function audit();

-- Every practice gets its main branch the moment it is made, however it is made (create_practice in
-- AWS, the dummy seed locally).
create function add_main_branch() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into branches(org_id, name, is_main) values (new.id, 'Main branch', true);
  return new;
end $$;
revoke execute on function add_main_branch() from public;
create trigger organizations_main_branch after insert on organizations for each row execute function add_main_branch();

-- Existing practices get theirs here. Row-level security binds the owner too, and the owner may not
-- read practices, so it is lifted on organizations for this one statement.
alter table organizations no force row level security;
insert into branches(org_id, name, is_main)
  select o.id, 'Main branch', true from organizations o
   where not exists (select 1 from branches b where b.org_id = o.id and b.is_main);
alter table organizations force row level security;

-- Visits record their branch. Existing visits took place at the main branch. They are filled in with
-- the visit rules switched off for this one statement, so nothing else about them changes (no new
-- version, no return to draft, no audit entry for a column that did not exist).
alter table visits add column branch_id uuid;
alter table visits add foreign key (branch_id, org_id) references branches (id, org_id);
alter table visits no force row level security;
alter table visits disable trigger user;
update visits v set branch_id = b.id from branches b where b.org_id = v.org_id and b.is_main;
alter table visits enable trigger user;
alter table visits force row level security;
alter table visits alter column branch_id set not null;
create index on visits (org_id, branch_id, visit_date);

-- A visit saved without a branch is at the main branch. A new visit, or a visit moved to another
-- branch, must name an open branch of its own practice (the foreign key checks the practice).
create function visit_branch() returns trigger language plpgsql as $$
begin
  if new.branch_id is null then
    select id into new.branch_id from branches where org_id = new.org_id and is_main;
  end if;
  if (tg_op = 'INSERT' or new.branch_id is distinct from old.branch_id)
     and not exists (select 1 from branches where id = new.branch_id and org_id = new.org_id and status = 'active') then
    raise exception 'Choose an open branch of this practice';
  end if;
  return new;
end $$;
create trigger visits_branch before insert or update of branch_id on visits for each row execute function visit_branch();

-- Moving a verified visit to another branch changes the record, so it goes back to draft like any
-- other change. Same function as migration 012, with branch_id added to what counts as a change.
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
  changed := (new.visit_date, new.visit_type, new.data, new.source_text, new.source_page_ref, new.entry_mode, new.scan_ids, new.branch_id)
             is distinct from
             (old.visit_date, old.visit_type, old.data, old.source_text, old.source_page_ref, old.entry_mode, old.scan_ids, old.branch_id);

  if changed then
    new.status := 'draft';
    new.verified_by := null;
    new.verified_at := null;
  elsif new.status = 'verified' and old.status = 'draft' then
    if not has_role(new.org_id, 'practitioner', 'visiting_practitioner') then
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
