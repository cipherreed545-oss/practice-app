-- 001_base: multi-practice schema for plain PostgreSQL 15+ (RDS).
-- Isolation rule: a user can only touch rows whose org_id is in their own memberships.
-- The API must, inside every transaction, run:  select set_config('app.user_id', '<cognito sub>', true);
-- Row-level security is FORCED on every table, so even the table owner is subject to it.

create table users(
  id uuid primary key,                       -- Cognito "sub" claim
  email text unique,
  created_at timestamptz not null default now());

create table organizations(
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now());

create table memberships(
  user_id uuid not null references users on delete cascade,
  org_id uuid not null references organizations on delete cascade,
  role text not null check (role in ('admin','practitioner','data_entry')),
  primary key (user_id, org_id));

create table patients(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  code text not null,
  consent_status text not null default 'pending'
    check (consent_status in ('pending','given','not_required','withdrawn')),
  created_at timestamptz not null default now(),
  unique (org_id, code),
  unique (id, org_id));

-- Name, phone and address live here only. Readable by practitioners and admins, never by data entry.
create table patient_identity(
  patient_id uuid primary key,
  org_id uuid not null,
  full_name text, phone text, address text,
  foreign key (patient_id, org_id) references patients (id, org_id));

create table visits(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  patient_id uuid not null,
  visit_date date not null,
  visit_type text not null check (visit_type in ('First visit','Follow-up')),
  entry_mode text not null default 'new' check (entry_mode in ('new','historical')),
  status text not null default 'draft' check (status in ('draft','verified')),
  schema_version text not null,
  data jsonb not null,
  entered_by uuid,
  verified_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- a visit can never point at another practice's patient
  foreign key (patient_id, org_id) references patients (id, org_id));
create index on visits (org_id, patient_id, visit_date);

create table formulary(
  org_id uuid not null references organizations,
  name text not null,
  primary key (org_id, name));

create table schema_versions(
  version text primary key,
  schema jsonb not null,
  created_at timestamptz not null default now());

create table audit_log(
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id uuid,
  org_id uuid,
  table_name text,
  row_id uuid,
  action text);

-- Who is making this request? Unset or empty means nobody, and nobody sees anything.
create function current_user_id() returns uuid language sql stable
  as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

create function my_orgs() returns setof uuid language sql stable
  as $$ select org_id from memberships where user_id = current_user_id() $$;

create function my_role(o uuid) returns text language sql stable
  as $$ select role from memberships where user_id = current_user_id() and org_id = o $$;

alter table visits alter column entered_by set default current_user_id();
alter table audit_log alter column user_id set default current_user_id();

-- Row-level security on every table, forced for the owner too.
alter table users enable row level security;           alter table users force row level security;
alter table organizations enable row level security;   alter table organizations force row level security;
alter table memberships enable row level security;     alter table memberships force row level security;
alter table patients enable row level security;        alter table patients force row level security;
alter table patient_identity enable row level security; alter table patient_identity force row level security;
alter table visits enable row level security;          alter table visits force row level security;
alter table formulary enable row level security;       alter table formulary force row level security;
alter table schema_versions enable row level security; alter table schema_versions force row level security;
alter table audit_log enable row level security;       alter table audit_log force row level security;

create policy users_self on users for select using (id = current_user_id());
create policy org_read on organizations for select using (id in (select my_orgs()));
create policy mem_read on memberships for select using (user_id = current_user_id());
create policy pat_read on patients for select using (org_id in (select my_orgs()));
create policy pat_add on patients for insert
  with check (my_role(org_id) in ('admin','practitioner','data_entry'));
create policy pat_upd on patients for update
  using (my_role(org_id) in ('admin','practitioner'))
  with check (my_role(org_id) in ('admin','practitioner'));
create policy id_read on patient_identity for select using (my_role(org_id) in ('admin','practitioner'));
create policy id_add on patient_identity for insert with check (my_role(org_id) in ('admin','practitioner'));
create policy id_upd on patient_identity for update
  using (my_role(org_id) in ('admin','practitioner'))
  with check (my_role(org_id) in ('admin','practitioner'));
create policy vis_read on visits for select using (org_id in (select my_orgs()));
create policy vis_add on visits for insert
  with check (my_role(org_id) in ('admin','practitioner','data_entry'));
create policy vis_upd on visits for update
  using (my_role(org_id) in ('admin','practitioner') or (my_role(org_id) = 'data_entry' and status = 'draft'))
  with check (my_role(org_id) in ('admin','practitioner') or (my_role(org_id) = 'data_entry' and status = 'draft'));
create policy fm_read on formulary for select using (org_id in (select my_orgs()));
create policy fm_add on formulary for insert with check (my_role(org_id) in ('admin','practitioner'));
create policy fm_upd on formulary for update
  using (my_role(org_id) in ('admin','practitioner')) with check (my_role(org_id) in ('admin','practitioner'));
create policy sv_read on schema_versions for select using (current_user_id() is not null);
create policy audit_read on audit_log for select using (my_role(org_id) = 'admin');
-- The audit trigger (security definer, runs as the owner) needs an insert policy because RLS is forced.
-- The application role has no INSERT privilege on audit_log, so it cannot write here directly.
create policy audit_write on audit_log for insert with check (true);

-- Privileges for the application role. There is no DELETE privilege anywhere:
-- records cannot be deleted through the app. Status changes replace deletion.
grant usage on schema public to practice_app;
grant select on users, organizations, memberships, schema_versions, audit_log to practice_app;
grant select, insert, update on patients, patient_identity, visits, formulary to practice_app;
grant execute on function current_user_id(), my_orgs(), my_role(uuid) to practice_app;

create function guard_visit() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'draft';                 -- new visits always start as drafts
    new.entered_by := current_user_id();   -- cannot be spoofed
    new.verified_by := null;
  else
    new.org_id := old.org_id;              -- cannot move a visit to another practice or patient
    new.patient_id := old.patient_id;
    new.entered_by := old.entered_by;
    new.updated_at := now();
    if new.status = 'verified' and old.status <> 'verified' then
      if my_role(new.org_id) is distinct from 'practitioner' then
        raise exception 'Only a practitioner can verify a visit';
      end if;
      new.verified_by := current_user_id();
    else
      new.verified_by := old.verified_by;  -- nobody can rewrite who verified
    end if;
  end if;
  return new;
end $$;
create trigger visits_guard before insert or update on visits
  for each row execute function guard_visit();

create function audit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into audit_log(org_id, table_name, row_id, action, user_id)
  values (new.org_id, tg_table_name, new.id, tg_op, current_user_id());
  return new;
end $$;
create trigger visits_audit after insert or update on visits for each row execute function audit();
create trigger patients_audit after insert or update on patients for each row execute function audit();
