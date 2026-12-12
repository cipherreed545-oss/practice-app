-- 050: billing (clinic suite step 4a).
--
-- Invoices are built from what happened at the clinic: consultations and therapy sessions (their
-- appointments), medicines dispensed from verified prescriptions (migration 022), packages, and other
-- items on the practice's price list. Money is kept in paise (whole numbers, never fractions of a rupee).
--
-- An invoice is never edited or deleted once it is issued. There are no drafts in the database: the
-- whole invoice (header and lines) is written in one step by issue_invoice(), numbered at that moment.
-- A mistake is put right with a credit note (issue_credit_note) that cancels some or all of its lines,
-- never by changing the invoice. Payments (cash, UPI or card, recorded by hand; no payment gateway)
-- and refunds are add-only too. A package with part payments is an invoice with a package line and
-- several payments.
--
-- Numbers run per branch per financial year (1 April to 31 March, India time):
--   invoices      <prefix>/<2627>/<n>      for example B1/2627/14
--   credit notes  <prefix>/CN<2627>/<n>    for example B1/CN2627/3
-- at most 16 characters, as a GST invoice number allows. Each branch has its own prefix.
--
-- GST: the rates are data in gst_rates, one row per category from a date, and are PLACEHOLDERS that
-- the practice's chartered accountant has not confirmed (confirmed = false; the app says so). Prices
-- on the price list include GST, as an MRP does; each line's taxable value and GST are worked out from
-- the price when the invoice is issued and kept on the line, so a later change of rate or price never
-- changes an issued invoice. GST is split equally into CGST and SGST (supply within the state).
-- A branch with no GSTIN is not registered for GST: it charges no GST and its documents are bills of
-- supply. A registered branch's invoice is a tax invoice when any line carries GST, otherwise a bill
-- of supply.
--
-- Who (keep in step with shared/src/roles.ts):
--   bill (see invoices, issue them, record payments): admin, practitioner, visiting_practitioner,
--                                                       front_desk, pharmacist
--   manageBilling (price list, branch GST details, credit notes, refunds, GST report): admin

-- 0. Helpers ------------------------------------------------------------------------------------------

-- The financial year a day falls in, as '2026-27'.
create function financial_year(d date) returns text language sql immutable as $$
  select (extract(year from d)::int - case when extract(month from d) < 4 then 1 else 0 end)::text || '-' ||
         lpad(((extract(year from d)::int - case when extract(month from d) < 4 then 1 else 0 end + 1) % 100)::text, 2, '0')
$$;

-- a / b rounded half up, for a >= 0 and b > 0, in whole numbers (no floating point).
create function div_round(a bigint, b bigint) returns bigint language sql immutable as $$
  select (2 * a + b) / (2 * b)
$$;

-- 1. GST rates (shared by every practice; written only by migrations) ---------------------------------

create table gst_rates(
  category text not null check (category in ('consultation', 'therapy', 'medicine', 'package', 'other')),
  valid_from date not null,
  rate_bp integer not null check (rate_bp between 0 and 4000),   -- basis points: 500 = 5%
  hsn_sac text not null check (hsn_sac ~ '^[0-9]{4,8}$'),
  description text not null,
  confirmed boolean not null default false,
  primary key (category, valid_from));

-- PLACEHOLDERS, not confirmed by an accountant. Change them only with a new migration that adds rows
-- with a later valid_from (and confirmed = true once the accountant has signed them off).
insert into gst_rates(category, valid_from, rate_bp, hsn_sac, description, confirmed) values
  ('consultation', '2017-07-01', 0,    '9993', 'Health care services by a clinic (placeholder: exempt)', false),
  ('therapy',      '2017-07-01', 0,    '9993', 'Therapies by a clinic (placeholder: exempt)', false),
  ('package',      '2017-07-01', 0,    '9993', 'Treatment packages (placeholder: exempt)', false),
  ('medicine',     '2017-07-01', 500,  '3004', 'Ayurvedic medicines (placeholder: 5%)', false),
  ('other',        '2017-07-01', 1800, '9997', 'Other goods and services (placeholder: 18%)', false);

-- Rows are added before row-level security is switched on; later migrations add rates as the owner.
alter table gst_rates enable row level security;
alter table gst_rates force row level security;
create policy gst_read on gst_rates for select using (current_user_id() is not null);
grant select on gst_rates to practice_app;

-- The rate for a category on a day.
create function gst_rate_on(cat text, d date) returns gst_rates language sql stable as $$
  select * from gst_rates where category = cat and valid_from <= d order by valid_from desc limit 1
$$;

-- 2. Branch billing details ---------------------------------------------------------------------------

alter table branches add column invoice_prefix text;
alter table branches add column gstin text;

-- Existing branches get B1, B2, ... in the order they were made (the main branch first).
update branches b set invoice_prefix = x.p
  from (select id, 'B' || row_number() over (partition by org_id order by is_main desc, created_at, id) as p
          from branches) x
 where x.id = b.id;
create unique index branches_unique_prefix on branches (org_id, invoice_prefix);

-- The next free B<n> in a practice. A new branch gets one (rows seeded without triggers get one when
-- they first issue a document, see branch_prefix).
create function free_invoice_prefix(o uuid) returns text language sql stable as $$
  select 'B' || n from generate_series(1, 1000) n
   where not exists (select 1 from branches where org_id = o and invoice_prefix = 'B' || n)
   order by n limit 1
$$;

-- Has this branch issued an invoice or credit note? (Counters are for the owner only.)
create function branch_has_documents(br uuid) returns boolean language plpgsql stable security definer
  set search_path = public, pg_temp as $$
begin
  return exists (select 1 from document_counters where branch_id = br);
end
$$;
revoke execute on function branch_has_documents(uuid) from public;
grant execute on function branch_has_documents(uuid) to practice_app;

create function guard_branch_billing() returns trigger language plpgsql as $$
begin
  if new.invoice_prefix is null then
    new.invoice_prefix := free_invoice_prefix(new.org_id);
  end if;
  new.invoice_prefix := upper(trim(new.invoice_prefix));
  if new.invoice_prefix !~ '^[A-Z0-9]{1,3}$' then
    raise exception 'The invoice prefix must be 1 to 3 letters or digits';
  end if;
  new.gstin := nullif(upper(trim(new.gstin)), '');
  if new.gstin is not null and new.gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
    raise exception 'A GSTIN has 15 characters, such as 27ABCDE1234F1Z5';
  end if;
  if tg_op = 'UPDATE' and old.invoice_prefix is not null and new.invoice_prefix is distinct from old.invoice_prefix
     and branch_has_documents(new.id) then
    raise exception 'The invoice prefix cannot change once the branch has issued an invoice or credit note';
  end if;
  return new;
end $$;

-- 3. Price list ---------------------------------------------------------------------------------------

create table billing_items(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  kind text not null check (kind in ('consultation', 'therapy', 'medicine', 'package', 'other')),
  name text not null,
  medicine_id uuid,
  price_paise bigint not null check (price_paise between 0 and 1000000000),   -- up to Rs 1 crore, GST included
  sessions integer check (sessions between 1 and 365),
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  check ((kind = 'medicine') = (medicine_id is not null)),
  check (kind = 'package' or sessions is null),
  foreign key (medicine_id, org_id) references formulary (id, org_id));
create unique index billing_items_unique_name on billing_items (org_id, kind, lower(name));
create unique index billing_items_one_per_medicine on billing_items (org_id, medicine_id) where medicine_id is not null;

alter table billing_items enable row level security;
alter table billing_items force row level security;
create policy bi_read on billing_items for select
  using (has_role(org_id, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'pharmacist'));
create policy bi_add on billing_items for insert with check (has_role(org_id, 'admin'));
create policy bi_upd on billing_items for update using (has_role(org_id, 'admin')) with check (has_role(org_id, 'admin'));
grant select, insert, update on billing_items to practice_app;   -- no delete: retire with active = false

create function guard_billing_item() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.kind <> old.kind or new.medicine_id is distinct from old.medicine_id then
      raise exception 'The kind and medicine of a price list item cannot change; retire it and add a new one';
    end if;
    new.org_id := old.org_id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  else
    new.created_by := current_user_id();
    new.created_at := now();
  end if;
  if new.kind = 'medicine' and coalesce(trim(new.name), '') = '' then
    select name into new.name from formulary where id = new.medicine_id and org_id = new.org_id;
  end if;
  new.name := regexp_replace(trim(new.name), '\s+', ' ', 'g');
  if new.name = '' or length(new.name) > 120 then
    raise exception 'A name of up to 120 characters is needed';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger billing_items_guard before insert or update on billing_items for each row execute function guard_billing_item();
create trigger billing_items_audit after insert or update on billing_items for each row execute function audit();

-- 4. Documents ----------------------------------------------------------------------------------------

-- The last number used per branch, financial year and kind of document.
create table document_counters(
  org_id uuid not null references organizations,
  branch_id uuid not null,
  financial_year text not null,
  kind text not null check (kind in ('invoice', 'credit_note')),
  last_number integer not null,
  primary key (branch_id, financial_year, kind),
  foreign key (branch_id, org_id) references branches (id, org_id));
alter table document_counters enable row level security;
alter table document_counters force row level security;

create trigger branches_billing_guard before insert or update on branches for each row execute function guard_branch_billing();

create table invoices(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  patient_id uuid not null,
  number text not null,
  financial_year text not null,
  seq integer not null check (seq > 0),
  invoice_date date not null,
  document_type text not null check (document_type in ('tax_invoice', 'bill_of_supply')),
  gstin text,
  taxable_paise bigint not null check (taxable_paise >= 0),
  cgst_paise bigint not null check (cgst_paise >= 0),
  sgst_paise bigint not null check (sgst_paise >= 0),
  total_paise bigint not null check (total_paise = taxable_paise + cgst_paise + sgst_paise),
  line_count integer not null check (line_count between 1 and 100),
  note text,
  issued_by uuid not null references users,
  issued_at timestamptz not null default now(),
  unique (id, org_id),
  unique (org_id, number),
  unique (branch_id, financial_year, seq),
  check (length(number) <= 16),
  foreign key (branch_id, org_id) references branches (id, org_id),
  foreign key (patient_id, org_id) references patients (id, org_id));
create index on invoices (org_id, invoice_date);
create index on invoices (org_id, patient_id);

create table invoice_lines(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  invoice_id uuid not null,
  position integer not null check (position between 0 and 99),
  kind text not null check (kind in ('consultation', 'therapy', 'medicine', 'package', 'other')),
  item_id uuid not null,
  description text not null,
  quantity integer not null check (quantity between 1 and 10000),
  unit_price_paise bigint not null check (unit_price_paise >= 0),
  discount_paise bigint not null check (discount_paise >= 0),
  gst_rate_bp integer not null,
  hsn_sac text not null,
  taxable_paise bigint not null check (taxable_paise >= 0),
  cgst_paise bigint not null check (cgst_paise >= 0),
  sgst_paise bigint not null check (sgst_paise >= 0),
  total_paise bigint not null check (total_paise = taxable_paise + cgst_paise + sgst_paise),
  sessions integer,
  appointment_id uuid,
  visit_id uuid,
  prescription_item integer,
  medicine_id uuid,
  unique (id, org_id),
  unique (invoice_id, position),
  check (total_paise = quantity * unit_price_paise - discount_paise),
  check ((visit_id is null) = (prescription_item is null)),
  check (kind = 'medicine' or visit_id is null),
  check (kind in ('consultation', 'therapy') or appointment_id is null),
  foreign key (invoice_id, org_id) references invoices (id, org_id),
  foreign key (item_id, org_id) references billing_items (id, org_id),
  foreign key (appointment_id, org_id) references appointments (id, org_id),
  foreign key (visit_id, org_id) references visits (id, org_id),
  foreign key (medicine_id, org_id) references formulary (id, org_id));
create index on invoice_lines (appointment_id) where appointment_id is not null;
create index on invoice_lines (visit_id, prescription_item) where visit_id is not null;

create table credit_notes(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  invoice_id uuid not null,
  number text not null,
  financial_year text not null,
  seq integer not null check (seq > 0),
  note_date date not null,
  reason text not null,
  taxable_paise bigint not null check (taxable_paise >= 0),
  cgst_paise bigint not null check (cgst_paise >= 0),
  sgst_paise bigint not null check (sgst_paise >= 0),
  total_paise bigint not null check (total_paise = taxable_paise + cgst_paise + sgst_paise),
  issued_by uuid not null references users,
  issued_at timestamptz not null default now(),
  unique (id, org_id),
  unique (org_id, number),
  unique (branch_id, financial_year, seq),
  check (length(number) <= 16),
  foreign key (branch_id, org_id) references branches (id, org_id),
  foreign key (invoice_id, org_id) references invoices (id, org_id));
create index on credit_notes (org_id, note_date);
create index on credit_notes (invoice_id);

-- Each invoice line is credited at most once, whole.
create table credit_note_lines(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  credit_note_id uuid not null,
  invoice_line_id uuid not null unique,
  taxable_paise bigint not null,
  cgst_paise bigint not null,
  sgst_paise bigint not null,
  total_paise bigint not null,
  unique (id, org_id),
  foreign key (credit_note_id, org_id) references credit_notes (id, org_id),
  foreign key (invoice_line_id, org_id) references invoice_lines (id, org_id));

create table payments(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  invoice_id uuid not null,
  kind text not null check (kind in ('payment', 'refund')),
  method text not null check (method in ('cash', 'upi', 'card')),
  amount_paise bigint not null check (amount_paise > 0),
  reference text check (length(reference) <= 60),
  note text check (length(note) <= 500),
  received_by uuid not null references users,
  received_at timestamptz not null default now(),
  unique (id, org_id),
  check (kind = 'payment' or note is not null),
  foreign key (branch_id, org_id) references branches (id, org_id),
  foreign key (invoice_id, org_id) references invoices (id, org_id));
create index on payments (invoice_id);
create index on payments (org_id, received_at);

-- Row-level security. The app reads; only the functions below (run as the table owner) write.
do $$
declare
  owner name;
  t text;
begin
  select c.relowner::regrole::name into owner from pg_class c where c.oid = 'public.invoices'::regclass;
  if owner is distinct from current_user then
    raise exception 'Run this migration as the owner of table invoices (%), not as %', owner, current_user;
  end if;
  if owner = 'practice_app' then
    raise exception 'The application role must not own the billing tables';
  end if;
  foreach t in array array['document_counters', 'invoices', 'invoice_lines', 'credit_notes', 'credit_note_lines', 'payments'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I using (current_user = %L) with check (current_user = %L)',
                   t || '_system', t, owner, owner);
    if t <> 'document_counters' then
      execute format('create policy %I on %I for select using (has_role(org_id, %L, %L, %L, %L, %L))',
                     t || '_read', t, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'pharmacist');
      execute format('grant select on %I to practice_app', t);   -- no insert, update or delete
    end if;
  end loop;
  -- Owner policies for the reads the functions below make of other practices' neighbours (none) and
  -- of the clinic's records they bill: appointments, stock movements, batches and visits.
  execute format('create policy billing_owner_read on appointments for select using (current_user = %L)', owner);
  execute format('create policy billing_owner_read on stock_movements for select using (current_user = %L)', owner);
  execute format('create policy billing_owner_read on stock_batches for select using (current_user = %L)', owner);
  execute format('create policy billing_owner_read on billing_items for select using (current_user = %L)', owner);
  execute format('create policy billing_owner_read on patients for select using (current_user = %L)', owner);
  execute format('create policy billing_owner_read on formulary for select using (current_user = %L)', owner);
  execute format('create policy billing_owner_read on branches for select using (current_user = %L)', owner);
  execute format('create policy gst_system on gst_rates using (current_user = %L) with check (current_user = %L)', owner, owner);
end $$;

-- Nothing issued is ever changed or deleted, not even by the owner.
create function refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Issued billing records are never changed or deleted; issue a credit note instead';
end $$;
create trigger invoices_frozen before update or delete on invoices for each row execute function refuse_change();
create trigger invoice_lines_frozen before update or delete on invoice_lines for each row execute function refuse_change();
create trigger credit_notes_frozen before update or delete on credit_notes for each row execute function refuse_change();
create trigger credit_note_lines_frozen before update or delete on credit_note_lines for each row execute function refuse_change();
create trigger payments_frozen before update or delete on payments for each row execute function refuse_change();

create trigger invoices_audit after insert on invoices for each row execute function audit();
create trigger invoice_lines_audit after insert on invoice_lines for each row execute function audit();
create trigger credit_notes_audit after insert on credit_notes for each row execute function audit();
create trigger credit_note_lines_audit after insert on credit_note_lines for each row execute function audit();
create trigger payments_audit after insert on payments for each row execute function audit();

-- Balance of each invoice: what was charged, credited, paid and refunded, and what is still due.
create view invoice_balances with (security_invoker = true) as
  select i.id as invoice_id, i.org_id, i.total_paise,
         coalesce((select sum(c.total_paise) from credit_notes c where c.invoice_id = i.id), 0)::bigint as credited_paise,
         coalesce((select sum(p.amount_paise) from payments p where p.invoice_id = i.id and p.kind = 'payment'), 0)::bigint as paid_paise,
         coalesce((select sum(p.amount_paise) from payments p where p.invoice_id = i.id and p.kind = 'refund'), 0)::bigint as refunded_paise
    from invoices i;
grant select on invoice_balances to practice_app;

-- 5. Working out a line ---------------------------------------------------------------------------------

-- The amounts of a line whose price includes GST at rate_bp. Same arithmetic as shared/src/billing.ts.
create function line_amounts(qty integer, unit_price bigint, discount bigint, rate_bp integer,
                             out taxable bigint, out cgst bigint, out sgst bigint, out total bigint)
language plpgsql immutable as $$
declare
  tax bigint;
begin
  total := qty::bigint * unit_price - discount;
  if total < 0 then
    raise exception 'A discount cannot be more than the line''s price';
  end if;
  if rate_bp = 0 then
    taxable := total;
  else
    taxable := div_round(total * 10000, 10000 + rate_bp);
  end if;
  tax := total - taxable;
  cgst := tax - tax / 2;   -- the odd paisa, if any, goes to CGST
  sgst := tax / 2;
end $$;

-- Net quantity of a prescription row dispensed at a branch (dispensed less returned).
create function dispensed_at(br uuid, v uuid, item integer) returns integer language sql stable as $$
  select coalesce(-sum(m.quantity), 0)::integer
    from stock_movements m join stock_batches b on b.id = m.batch_id
   where m.visit_id = v and m.prescription_item = item and b.branch_id = br
     and m.kind in ('dispensed', 'returned')
$$;

-- Net quantity of a prescription row already billed at a branch (lines not credited).
create function billed_at(br uuid, v uuid, item integer) returns integer language sql stable as $$
  select coalesce(sum(l.quantity), 0)::integer
    from invoice_lines l join invoices i on i.id = l.invoice_id
   where l.visit_id = v and l.prescription_item = item and i.branch_id = br
     and not exists (select 1 from credit_note_lines c where c.invoice_line_id = l.id)
$$;

-- Is this appointment on an invoice line that has not been credited?
create function appointment_billed(a uuid) returns boolean language sql stable as $$
  select exists (select 1 from invoice_lines l where l.appointment_id = a
                   and not exists (select 1 from credit_note_lines c where c.invoice_line_id = l.id))
$$;

create function next_document_number(o uuid, br uuid, fy text, k text) returns integer
language sql as $$
  insert into document_counters(org_id, branch_id, financial_year, kind, last_number)
  values (o, br, fy, k, 1)
  on conflict (branch_id, financial_year, kind) do update set last_number = document_counters.last_number + 1
  returning last_number
$$;

-- The branch's invoice prefix, giving it one if it has none yet.
create function branch_prefix(br uuid) returns text language plpgsql as $$
declare
  pr text;
  o uuid;
begin
  select invoice_prefix, org_id into pr, o from branches where id = br;
  if pr is null then
    update branches set invoice_prefix = free_invoice_prefix(o) where id = br returning invoice_prefix into pr;
  end if;
  return pr;
end $$;

-- 6. Issuing an invoice -------------------------------------------------------------------------------

-- Issue an invoice to patient p at branch br. lines is a JSON list of objects:
--   item (price list item id, required), quantity (default 1), discount (paise, default 0),
--   appointment (for a consultation or therapy line), visit + prescription_item (for a medicine line:
--   the dispensed prescription row it bills, required for medicines).
-- Returns the new invoice's id.
create function issue_invoice(o uuid, br uuid, p uuid, lines jsonb, p_note text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  b branches;
  today date := today_in_india();
  fy text := financial_year(today_in_india());
  ln jsonb;
  it billing_items;
  ap appointments;
  rate gst_rates;
  rate_bp integer;
  qty integer;
  disc bigint;
  amt record;
  apt uuid;
  vid uuid;
  pitem integer;
  pmed text;
  used jsonb := '{}'::jsonb;
  key text;
  wanted integer;
  computed jsonb := '[]'::jsonb;
  t_taxable bigint := 0;
  t_cgst bigint := 0;
  t_sgst bigint := 0;
  any_tax boolean := false;
  n integer;
  inv uuid;
  pos integer := 0;
  c jsonb;
begin
  if current_user_id() is null or not has_role(o, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'pharmacist') then
    raise exception 'Only admins, practitioners, front desk and pharmacists can issue invoices';
  end if;
  select * into b from branches where id = br and org_id = o;
  if not found or b.status <> 'active' then
    raise exception 'Choose an open branch of this practice';
  end if;
  if not exists (select 1 from patients where id = p and org_id = o) then
    raise exception 'This patient is not in the practice';
  end if;
  if jsonb_typeof(lines) is distinct from 'array' or jsonb_array_length(lines) = 0 then
    raise exception 'An invoice needs at least one line';
  end if;
  if jsonb_array_length(lines) > 100 then
    raise exception 'An invoice has at most 100 lines';
  end if;
  p_note := nullif(trim(p_note), '');
  if length(p_note) > 500 then
    raise exception 'The note can be at most 500 characters';
  end if;

  -- One biller per patient at a time, so the same appointment or medicine is never billed twice.
  perform pg_advisory_xact_lock(hashtextextended('billing_patient:' || p::text, 0));

  for ln in select * from jsonb_array_elements(lines) loop
    if jsonb_typeof(ln) <> 'object' then
      raise exception 'Each line must be an object';
    end if;
    begin
      select * into it from billing_items where id = (ln->>'item')::uuid and org_id = o;
      qty := coalesce((ln->>'quantity')::integer, 1);
      disc := coalesce((ln->>'discount')::bigint, 0);
      apt := (ln->>'appointment')::uuid;
      vid := (ln->>'visit')::uuid;
      pitem := (ln->>'prescription_item')::integer;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Line % has a value that is not valid', pos + 1;
    end;
    if it.id is null then
      raise exception 'Line %: choose an item from the practice''s price list', pos + 1;
    end if;
    if not it.active then
      raise exception 'Line %: % is no longer on the price list', pos + 1, it.name;
    end if;
    if qty < 1 or qty > 10000 then
      raise exception 'Line %: the quantity must be between 1 and 10000', pos + 1;
    end if;
    if disc < 0 then
      raise exception 'Line %: a discount cannot be less than 0', pos + 1;
    end if;

    if apt is not null then
      if it.kind not in ('consultation', 'therapy') then
        raise exception 'Line %: an appointment can only be billed as a consultation or a therapy', pos + 1;
      end if;
      select * into ap from appointments where id = apt and org_id = o;
      if not found or ap.patient_id <> p then
        raise exception 'Line %: this appointment is not this patient''s', pos + 1;
      end if;
      if ap.branch_id <> br then
        raise exception 'Line %: this appointment was at another branch; bill it there', pos + 1;
      end if;
      if ap.status not in ('checked_in', 'in_consult', 'done') then
        raise exception 'Line %: only an appointment the patient came to can be billed', pos + 1;
      end if;
      if (ap.kind = 'therapy') <> (it.kind = 'therapy') then
        raise exception 'Line %: bill a therapy session as a therapy and other appointments as a consultation', pos + 1;
      end if;
      if qty <> 1 then
        raise exception 'Line %: an appointment is billed once (quantity 1)', pos + 1;
      end if;
      if appointment_billed(apt) or used ? ('a:' || apt::text) then
        raise exception 'Line %: this appointment has already been billed', pos + 1;
      end if;
      used := used || jsonb_build_object('a:' || apt::text, 1);
    end if;

    if it.kind = 'medicine' then
      if vid is null or pitem is null then
        raise exception 'Line %: a medicine is billed from the prescription row it was dispensed for', pos + 1;
      end if;
      select vi.data->'prescription'->'items'->pitem->>'medicine' into pmed
        from visits vi where vi.id = vid and vi.org_id = o and vi.patient_id = p and pitem >= 0;
      if pmed is null then
        raise exception 'Line %: this prescription row is not on this patient''s visit', pos + 1;
      end if;
      if medicine_key(pmed) is distinct from (select medicine_key(name) from formulary where id = it.medicine_id) then
        raise exception 'Line %: the price list item is not the medicine on the prescription row', pos + 1;
      end if;
      key := 'm:' || vid::text || ':' || pitem::text;
      wanted := qty + coalesce((used->>key)::integer, 0);
      if wanted > dispensed_at(br, vid, pitem) - billed_at(br, vid, pitem) then
        raise exception 'Line %: only % of % dispensed at this branch is not billed yet', pos + 1,
          greatest(dispensed_at(br, vid, pitem) - billed_at(br, vid, pitem) - coalesce((used->>key)::integer, 0), 0), it.name;
      end if;
      used := used || jsonb_build_object(key, wanted);
    elsif vid is not null or pitem is not null then
      raise exception 'Line %: only a medicine line names a prescription row', pos + 1;
    end if;

    if b.gstin is null then
      rate_bp := 0;   -- not registered for GST: no GST is charged
    else
      rate := gst_rate_on(it.kind, today);
      rate_bp := rate.rate_bp;
    end if;
    if disc > qty::bigint * it.price_paise then
      raise exception 'Line %: the discount is more than the line''s price', pos + 1;
    end if;
    select * into amt from line_amounts(qty, it.price_paise, disc, rate_bp);
    t_taxable := t_taxable + amt.taxable;
    t_cgst := t_cgst + amt.cgst;
    t_sgst := t_sgst + amt.sgst;
    any_tax := any_tax or rate_bp > 0;
    computed := computed || jsonb_build_array(jsonb_build_object(
      'kind', it.kind, 'item', it.id, 'description', it.name, 'quantity', qty, 'price', it.price_paise,
      'discount', disc, 'rate', rate_bp, 'hsn', coalesce((gst_rate_on(it.kind, today)).hsn_sac, '9993'),
      'taxable', amt.taxable, 'cgst', amt.cgst, 'sgst', amt.sgst, 'total', amt.total,
      'sessions', it.sessions, 'appointment', apt, 'visit', vid, 'pitem', pitem, 'medicine', it.medicine_id));
    pos := pos + 1;
  end loop;

  n := next_document_number(o, br, fy, 'invoice');
  insert into invoices(org_id, branch_id, patient_id, number, financial_year, seq, invoice_date, document_type, gstin,
                       taxable_paise, cgst_paise, sgst_paise, total_paise, line_count, note, issued_by)
  values (o, br, p, branch_prefix(br) || '/' || replace(fy, '-', '') ||  '/' || n, fy, n, today,
          case when b.gstin is not null and any_tax then 'tax_invoice' else 'bill_of_supply' end, b.gstin,
          t_taxable, t_cgst, t_sgst, t_taxable + t_cgst + t_sgst, pos, p_note, current_user_id())
  returning id into inv;

  pos := 0;
  for c in select * from jsonb_array_elements(computed) loop
    insert into invoice_lines(org_id, invoice_id, position, kind, item_id, description, quantity, unit_price_paise,
                              discount_paise, gst_rate_bp, hsn_sac, taxable_paise, cgst_paise, sgst_paise, total_paise,
                              sessions, appointment_id, visit_id, prescription_item, medicine_id)
    values (o, inv, pos, c->>'kind', (c->>'item')::uuid, c->>'description', (c->>'quantity')::integer,
            (c->>'price')::bigint, (c->>'discount')::bigint, (c->>'rate')::integer, c->>'hsn',
            (c->>'taxable')::bigint, (c->>'cgst')::bigint, (c->>'sgst')::bigint, (c->>'total')::bigint,
            (c->>'sessions')::integer, (c->>'appointment')::uuid, (c->>'visit')::uuid, (c->>'pitem')::integer,
            (c->>'medicine')::uuid);
    pos := pos + 1;
  end loop;
  return inv;
end $$;
revoke execute on function issue_invoice(uuid, uuid, uuid, jsonb, text) from public;
grant execute on function issue_invoice(uuid, uuid, uuid, jsonb, text) to practice_app;

-- 7. Credit notes ---------------------------------------------------------------------------------------

-- Cancel lines of an invoice (by position; null = every line not yet credited). Admins only.
create function issue_credit_note(o uuid, inv uuid, p_positions integer[], p_reason text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  i invoices;
  b branches;
  today date := today_in_india();
  fy text := financial_year(today_in_india());
  n integer;
  cn uuid;
  t record;
begin
  if current_user_id() is null or not has_role(o, 'admin') then
    raise exception 'Only admins can issue credit notes';
  end if;
  select * into i from invoices where id = inv and org_id = o;
  if not found then
    raise exception 'This invoice is not in the practice';
  end if;
  p_reason := nullif(regexp_replace(trim(p_reason), '\s+', ' ', 'g'), '');
  if p_reason is null or length(p_reason) < 3 or length(p_reason) > 500 then
    raise exception 'Say why the credit note is issued (3 to 500 characters)';
  end if;
  if p_positions is not null and (cardinality(p_positions) = 0 or exists (
       select 1 from unnest(p_positions) x where x is null or x < 0 or x >= i.line_count)) then
    raise exception 'Choose lines that are on the invoice';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('billing_patient:' || i.patient_id::text, 0));
  if p_positions is not null and exists (
       select 1 from invoice_lines l join credit_note_lines c on c.invoice_line_id = l.id
        where l.invoice_id = inv and l.position = any(p_positions)) then
    raise exception 'A line on this invoice has already been credited';
  end if;
  select coalesce(sum(l.taxable_paise), 0) tx, coalesce(sum(l.cgst_paise), 0) cg, coalesce(sum(l.sgst_paise), 0) sg,
         count(*) k into t
    from invoice_lines l
   where l.invoice_id = inv and (p_positions is null or l.position = any(p_positions))
     and not exists (select 1 from credit_note_lines c where c.invoice_line_id = l.id);
  if t.k = 0 then
    raise exception 'Every line on this invoice has already been credited';
  end if;
  select * into b from branches where id = i.branch_id;
  n := next_document_number(o, i.branch_id, fy, 'credit_note');
  insert into credit_notes(org_id, branch_id, invoice_id, number, financial_year, seq, note_date, reason,
                           taxable_paise, cgst_paise, sgst_paise, total_paise, issued_by)
  values (o, i.branch_id, inv, branch_prefix(i.branch_id) || '/CN' || replace(fy, '-', '') || '/' || n, fy, n, today, p_reason,
          t.tx, t.cg, t.sg, t.tx + t.cg + t.sg, current_user_id())
  returning id into cn;
  insert into credit_note_lines(org_id, credit_note_id, invoice_line_id, taxable_paise, cgst_paise, sgst_paise, total_paise)
  select o, cn, l.id, l.taxable_paise, l.cgst_paise, l.sgst_paise, l.total_paise
    from invoice_lines l
   where l.invoice_id = inv and (p_positions is null or l.position = any(p_positions))
     and not exists (select 1 from credit_note_lines c where c.invoice_line_id = l.id)
   order by l.position;
  return cn;
end $$;
revoke execute on function issue_credit_note(uuid, uuid, integer[], text) from public;
grant execute on function issue_credit_note(uuid, uuid, integer[], text) to practice_app;

-- 8. Payments and refunds -------------------------------------------------------------------------------

-- A payment reference (UPI transaction id, card slip number) must never be a card number.
create function clean_reference(r text) returns text language plpgsql immutable as $$
begin
  r := nullif(regexp_replace(trim(r), '\s+', ' ', 'g'), '');
  if r is not null and (length(r) > 60 or regexp_replace(r, '[\s-]', '', 'g') ~ '[0-9]{13,}') then
    raise exception 'The reference can be at most 60 characters and must not be a card number';
  end if;
  return r;
end $$;

-- Record money received for an invoice: cash, UPI or card. Never more than is still due.
create function record_payment(o uuid, inv uuid, p_method text, p_amount bigint, p_reference text default null,
                               p_note text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  i invoices;
  bal invoice_balances;
  due bigint;
  pid uuid;
begin
  if current_user_id() is null or not has_role(o, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'pharmacist') then
    raise exception 'Only admins, practitioners, front desk and pharmacists can record payments';
  end if;
  select * into i from invoices where id = inv and org_id = o;
  if not found then
    raise exception 'This invoice is not in the practice';
  end if;
  if p_method is null or p_method not in ('cash', 'upi', 'card') then
    raise exception 'Choose cash, UPI or card';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'The amount must be more than 0';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('billing_patient:' || i.patient_id::text, 0));
  select * into bal from invoice_balances where invoice_id = inv;
  due := bal.total_paise - bal.credited_paise - bal.paid_paise + bal.refunded_paise;
  if p_amount > due then
    raise exception 'Only Rs % is still due on this invoice', to_char(greatest(due, 0) / 100.0, 'FM999999990.00');
  end if;
  p_note := nullif(trim(p_note), '');
  insert into payments(org_id, branch_id, invoice_id, kind, method, amount_paise, reference, note, received_by)
  values (o, i.branch_id, inv, 'payment', p_method, p_amount, clean_reference(p_reference), p_note, current_user_id())
  returning id into pid;
  return pid;
end $$;
revoke execute on function record_payment(uuid, uuid, text, bigint, text, text) from public;
grant execute on function record_payment(uuid, uuid, text, bigint, text, text) to practice_app;

-- Record money given back (after a credit note left the invoice overpaid). Admins only, with a note.
create function record_refund(o uuid, inv uuid, p_method text, p_amount bigint, p_note text,
                              p_reference text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  i invoices;
  bal invoice_balances;
  over bigint;
  pid uuid;
begin
  if current_user_id() is null or not has_role(o, 'admin') then
    raise exception 'Only admins can record refunds';
  end if;
  select * into i from invoices where id = inv and org_id = o;
  if not found then
    raise exception 'This invoice is not in the practice';
  end if;
  if p_method is null or p_method not in ('cash', 'upi', 'card') then
    raise exception 'Choose cash, UPI or card';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'The amount must be more than 0';
  end if;
  p_note := nullif(regexp_replace(trim(p_note), '\s+', ' ', 'g'), '');
  if p_note is null or length(p_note) < 3 or length(p_note) > 500 then
    raise exception 'Say why the money is refunded (3 to 500 characters)';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('billing_patient:' || i.patient_id::text, 0));
  select * into bal from invoice_balances where invoice_id = inv;
  over := bal.paid_paise - bal.refunded_paise - (bal.total_paise - bal.credited_paise);
  if p_amount > over then
    raise exception 'Only Rs % was paid beyond what this invoice now charges', to_char(greatest(over, 0) / 100.0, 'FM999999990.00');
  end if;
  insert into payments(org_id, branch_id, invoice_id, kind, method, amount_paise, reference, note, received_by)
  values (o, i.branch_id, inv, 'refund', p_method, p_amount, clean_reference(p_reference), p_note, current_user_id())
  returning id into pid;
  return pid;
end $$;
revoke execute on function record_refund(uuid, uuid, text, bigint, text, text) from public;
grant execute on function record_refund(uuid, uuid, text, bigint, text, text) to practice_app;

-- 9. What a patient can be billed for -------------------------------------------------------------------

-- Appointments the patient came to and medicines dispensed to them at branch br that are not billed
-- yet. For billers who cannot read visits or stock (front desk): it returns the medicine and the
-- quantity, nothing else from the visit.
create function billable_items(o uuid, p uuid, br uuid)
returns table(source text, appointment_id uuid, day date, appointment_kind text, visit_id uuid,
              prescription_item integer, medicine_id uuid, medicine text, quantity integer, item_id uuid)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if current_user_id() is null or not has_role(o, 'admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'pharmacist') then
    raise exception 'Only admins, practitioners, front desk and pharmacists can bill';
  end if;
  return query
    select 'appointment'::text, a.id, (a.starts_at at time zone 'Asia/Kolkata')::date, a.kind,
           null::uuid, null::integer, null::uuid, null::text, 1, null::uuid
      from appointments a
     where a.org_id = o and a.patient_id = p and a.branch_id = br
       and a.status in ('checked_in', 'in_consult', 'done') and not appointment_billed(a.id)
    union all
    select 'dispensed', null, d.visit_date, null, d.visit_id, d.item, f.id, f.name,
           dispensed_at(br, d.visit_id, d.item) - billed_at(br, d.visit_id, d.item), bi.id
      from (select distinct vi.id as visit_id, vi.visit_date, m.prescription_item as item, sb.medicine_id
              from stock_movements m
              join stock_batches sb on sb.id = m.batch_id
              join visits vi on vi.id = m.visit_id
             where m.org_id = o and sb.branch_id = br and vi.patient_id = p
               and m.kind in ('dispensed', 'returned')) d
      join formulary f on f.id = d.medicine_id
      left join billing_items bi on bi.org_id = o and bi.medicine_id = f.id and bi.active
     where dispensed_at(br, d.visit_id, d.item) - billed_at(br, d.visit_id, d.item) > 0
     order by 3, 1, 2, 5, 6;
end $$;
revoke execute on function billable_items(uuid, uuid, uuid) from public;
grant execute on function billable_items(uuid, uuid, uuid) to practice_app;

-- 10. GST report ------------------------------------------------------------------------------------------

-- Invoices and credit notes issued from d1 to d2 (India dates), one row per document and GST rate.
-- Credit notes are negative. Admins only.
create function gst_report(o uuid, d1 date, d2 date, br uuid default null)
returns table(document text, number text, doc_date date, branch text, gstin text, document_type text,
              invoice_number text, hsn_sac text, gst_rate_bp integer, taxable_paise bigint,
              cgst_paise bigint, sgst_paise bigint, total_paise bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if current_user_id() is null or not has_role(o, 'admin') then
    raise exception 'Only admins can see the GST report';
  end if;
  if d1 is null or d2 is null or d2 < d1 or d2 - d1 > 400 then
    raise exception 'Choose a period of up to 400 days';
  end if;
  return query
    select 'invoice'::text, i.number, i.invoice_date, b.name, i.gstin, i.document_type, i.number,
           l.hsn_sac, l.gst_rate_bp, sum(l.taxable_paise)::bigint, sum(l.cgst_paise)::bigint,
           sum(l.sgst_paise)::bigint, sum(l.total_paise)::bigint
      from invoices i join invoice_lines l on l.invoice_id = i.id join branches b on b.id = i.branch_id
     where i.org_id = o and i.invoice_date between d1 and d2 and (br is null or i.branch_id = br)
     group by i.id, i.number, i.invoice_date, b.name, i.gstin, i.document_type, l.hsn_sac, l.gst_rate_bp
    union all
    select 'credit_note', c.number, c.note_date, b.name, i.gstin, i.document_type, i.number,
           l.hsn_sac, l.gst_rate_bp, -sum(cl.taxable_paise)::bigint, -sum(cl.cgst_paise)::bigint,
           -sum(cl.sgst_paise)::bigint, -sum(cl.total_paise)::bigint
      from credit_notes c join credit_note_lines cl on cl.credit_note_id = c.id
      join invoice_lines l on l.id = cl.invoice_line_id
      join invoices i on i.id = c.invoice_id join branches b on b.id = c.branch_id
     where c.org_id = o and c.note_date between d1 and d2 and (br is null or c.branch_id = br)
     group by c.id, c.number, c.note_date, b.name, i.gstin, i.document_type, i.number, l.hsn_sac, l.gst_rate_bp
     order by 3, 1 desc, 2, 9;
end $$;
revoke execute on function gst_report(uuid, date, date, uuid) from public;
grant execute on function gst_report(uuid, date, date, uuid) to practice_app;

-- 11. Reading invoices is logged -------------------------------------------------------------------------

-- Add 'billing' to the kinds of access log rows, keeping whatever kinds other migrations allow.
do $$
declare
  def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.access_log'::regclass and conname = 'access_log_kind_check';
  if def is null or def !~ '^CHECK \(' then
    raise exception 'access_log_kind_check is missing or not a check';
  end if;
  alter table access_log drop constraint access_log_kind_check;
  execute format('alter table access_log add constraint access_log_kind_check check (%s or kind = %L)',
                 substring(def from '^CHECK (.*)$'), 'billing');
end $$;
