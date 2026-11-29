-- Multi-practice schema for Supabase / PostgreSQL. Run once in the SQL editor.
-- Isolation rule: a user can only touch rows whose org_id is in their own memberships.
create extension if not exists pgcrypto;

create table organizations(id uuid primary key default gen_random_uuid(), name text not null, created_at timestamptz default now());
create table memberships(user_id uuid not null references auth.users on delete cascade,
  org_id uuid not null references organizations on delete cascade,
  role text not null check(role in('admin','practitioner','data_entry')), primary key(user_id,org_id));
create table patients(id uuid primary key default gen_random_uuid(), org_id uuid not null references organizations,
  code text not null, consent_status text not null default 'pending' check(consent_status in('pending','given','not_required','withdrawn')),
  created_at timestamptz default now(), unique(org_id,code), unique(id,org_id));
-- Name/phone/address live here, readable only by practitioners and admins.
create table patient_identity(patient_id uuid primary key, org_id uuid not null, full_name text, phone text, address text,
  foreign key(patient_id,org_id) references patients(id,org_id));
create table visits(id uuid primary key default gen_random_uuid(), org_id uuid not null, patient_id uuid not null,
  visit_date date not null, visit_type text not null check(visit_type in('First visit','Follow-up')),
  entry_mode text not null default 'new' check(entry_mode in('new','historical')),
  status text not null default 'draft' check(status in('draft','verified')),
  schema_version text not null, data jsonb not null,
  entered_by uuid default auth.uid(), verified_by uuid, created_at timestamptz default now(), updated_at timestamptz default now(),
  foreign key(patient_id,org_id) references patients(id,org_id));  -- a visit can never point at another practice's patient
create index on visits(org_id,patient_id,visit_date);
create table formulary(org_id uuid not null references organizations, name text not null, primary key(org_id,name));
create table schema_versions(version text primary key, schema jsonb not null, created_at timestamptz default now());
create table audit_log(id bigserial primary key, at timestamptz default now(), user_id uuid default auth.uid(), org_id uuid, table_name text, row_id uuid, action text);

create function my_orgs() returns setof uuid language sql stable security definer set search_path=public
  as $$ select org_id from memberships where user_id=auth.uid() $$;
create function my_role(o uuid) returns text language sql stable security definer set search_path=public
  as $$ select role from memberships where user_id=auth.uid() and org_id=o $$;

alter table organizations enable row level security;  alter table memberships enable row level security;
alter table patients enable row level security;       alter table patient_identity enable row level security;
alter table visits enable row level security;         alter table formulary enable row level security;
alter table schema_versions enable row level security; alter table audit_log enable row level security;

create policy org_read on organizations for select using (id in (select my_orgs()));
create policy mem_read on memberships for select using (user_id=auth.uid());
create policy pat_read on patients for select using (org_id in (select my_orgs()));
create policy pat_add on patients for insert with check (my_role(org_id) in ('admin','practitioner','data_entry'));
create policy pat_upd on patients for update using (my_role(org_id) in ('admin','practitioner')) with check (my_role(org_id) in ('admin','practitioner'));
create policy id_all on patient_identity for all using (my_role(org_id) in ('admin','practitioner')) with check (my_role(org_id) in ('admin','practitioner'));
create policy vis_read on visits for select using (org_id in (select my_orgs()));
create policy vis_add on visits for insert with check (my_role(org_id) in ('admin','practitioner','data_entry'));
create policy vis_upd on visits for update using (my_role(org_id) in ('admin','practitioner') or (my_role(org_id)='data_entry' and status='draft'))
  with check (my_role(org_id) in ('admin','practitioner','data_entry'));
create policy fm_read on formulary for select using (org_id in (select my_orgs()));
create policy fm_write on formulary for all using (my_role(org_id) in ('admin','practitioner')) with check (my_role(org_id) in ('admin','practitioner'));
create policy sv_read on schema_versions for select to authenticated using (true);
create policy audit_read on audit_log for select using (my_role(org_id)='admin');
-- No delete policies anywhere: records cannot be deleted from the app.

create function guard_visit() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='INSERT' then new.status:='draft'; new.entered_by:=auth.uid();
  else
    new.org_id:=old.org_id; new.patient_id:=old.patient_id; new.entered_by:=old.entered_by; new.updated_at:=now();
    if new.status='verified' and old.status<>'verified' then
      if my_role(new.org_id) is distinct from 'practitioner' then raise exception 'Only a practitioner can verify a visit'; end if;
      new.verified_by:=auth.uid();
    end if;
  end if; return new;
end $$;
create trigger visits_guard before insert or update on visits for each row execute function guard_visit();

create function audit() returns trigger language plpgsql security definer set search_path=public as $$
begin insert into audit_log(org_id,table_name,row_id,action) values (coalesce(new.org_id,old.org_id),tg_table_name,coalesce(new.id,old.id),tg_op);
  return coalesce(new,old); end $$;
create trigger visits_audit after insert or update on visits for each row execute function audit();
create trigger patients_audit after insert or update on patients for each row execute function audit();
