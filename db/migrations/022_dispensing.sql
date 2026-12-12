-- 022: dispensing from verified prescriptions (clinic suite step 3c).
--
-- A pharmacist (or an admin, practitioner or visiting practitioner) gives a patient the medicines on
-- a verified visit's prescription. Each prescription row is one line of visits.data->prescription->items,
-- named here by its position (prescription_item, counted from 0). Dispensing takes stock out of the
-- branch's usable batches, the one that expires first first, and records each batch used as a
-- 'dispensed' movement against the visit and the row. Expired stock is never dispensed. A mistake is
-- put right with a 'returned' movement back into the same batch, never more than was dispensed.
--
-- Pharmacists still cannot read visits. prescriptions_to_dispense() gives them, for verified visits
-- only, the date, branch, patient code and the prescription rows (medicine, form, dose, frequency,
-- timing, taken with, days): no complaints, findings, diagnosis or identity details. It runs as the
-- table owner, so visits gets one more owner-only rule, written with the owner's name as in 009.
--
-- Who may dispense (ability "dispense"): admin, pharmacist, practitioner, visiting_practitioner.

-- 1. Movements against a visit ----------------------------------------------------------------------

alter table stock_movements add column visit_id uuid;
alter table stock_movements add column prescription_item integer check (prescription_item between 0 and 999);
alter table stock_movements add foreign key (visit_id, org_id) references visits (id, org_id);
create index on stock_movements (visit_id) where visit_id is not null;

alter table stock_movements drop constraint stock_movements_kind_check;
alter table stock_movements add constraint stock_movements_kind_check
  check (kind in ('received', 'adjusted', 'transfer_out', 'transfer_in', 'dispensed', 'returned'));
alter table stock_movements add constraint stock_movements_dispense_check check (
  case kind
    when 'dispensed' then visit_id is not null and prescription_item is not null and quantity < 0 and reason is null
    when 'returned' then visit_id is not null and prescription_item is not null and quantity > 0 and reason is null
    else visit_id is null and prescription_item is null
  end);

drop policy sm_add on stock_movements;
create policy sm_add on stock_movements for insert with check (
  (kind in ('received', 'adjusted', 'transfer_out', 'transfer_in') and has_role(org_id, 'admin', 'pharmacist'))
  or (kind in ('dispensed', 'returned') and has_role(org_id, 'admin', 'pharmacist', 'practitioner', 'visiting_practitioner')));

-- 2. Reading a prescription without reading the visit ------------------------------------------------

do $$
declare
  owner name;
begin
  select c.relowner::regrole::name into owner from pg_class c where c.oid = 'public.visits'::regclass;
  if owner is distinct from current_user then
    raise exception 'Run this migration as the owner of table visits (%), not as %', owner, current_user;
  end if;
  if owner = 'practice_app' then
    raise exception 'The application role must not own table visits';
  end if;
  execute format('create policy vis_owner_read on visits for select using (current_user = %L)', owner);
end $$;

create function medicine_key(t text) returns text language sql immutable as $$
  select nullif(lower(regexp_replace(trim(t), '\s+', ' ', 'g')), '')
$$;

-- One prescription row of a verified visit, for someone who may dispense. Null if there is no such row.
create function prescription_line(o uuid, v uuid, item integer)
returns table(branch_id uuid, verified boolean, medicine text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not has_role(o, 'admin', 'pharmacist', 'practitioner', 'visiting_practitioner') then
    raise exception 'Only admins, pharmacists and practitioners can dispense medicines';
  end if;
  return query
    select vi.branch_id, vi.status = 'verified', vi.data->'prescription'->'items'->item->>'medicine'
      from visits vi
     where vi.id = v and vi.org_id = o
       and item >= 0 and item < coalesce(jsonb_array_length(
             case jsonb_typeof(vi.data->'prescription'->'items') when 'array' then vi.data->'prescription'->'items' end), 0);
end $$;
revoke execute on function prescription_line(uuid, uuid, integer) from public;
grant execute on function prescription_line(uuid, uuid, integer) to practice_app;

-- Prescription rows of verified visits in practice o, for the dispensing list. Optional filters: one
-- visit, one branch, visit dates from..to. Each row says which medicine in the practice's list it
-- names (matched on the name, ignoring case and extra spaces), and how much has been dispensed for it.
create function prescriptions_to_dispense(o uuid, p_visit uuid default null, p_branch uuid default null,
                                          p_from date default null, p_to date default null)
returns table(visit_id uuid, visit_date date, branch_id uuid, patient_id uuid, patient_code text,
              item integer, medicine text, form text, dose text, frequency text, timing text,
              anupana text, days numeric, medicine_id uuid, dispensed integer)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not has_role(o, 'admin', 'pharmacist', 'practitioner', 'visiting_practitioner') then
    raise exception 'Only admins, pharmacists and practitioners can see prescriptions to dispense';
  end if;
  return query
    select vi.id, vi.visit_date, vi.branch_id, p.id, p.code,
           (r.n - 1)::integer, r.x->>'medicine', r.x->>'form', r.x->>'dose', r.x->>'frequency',
           r.x->>'timing', r.x->>'anupana',
           case when jsonb_typeof(r.x->'days') = 'number' then (r.x->>'days')::numeric end,
           f.id,
           coalesce((select -sum(m.quantity)::integer from stock_movements m
                      where m.visit_id = vi.id and m.prescription_item = r.n - 1
                        and m.kind in ('dispensed', 'returned')), 0)
      from visits vi
      join patients p on p.id = vi.patient_id and p.org_id = vi.org_id
      cross join lateral jsonb_array_elements(
        case jsonb_typeof(vi.data->'prescription'->'items') when 'array' then vi.data->'prescription'->'items'
             else '[]'::jsonb end) with ordinality as r(x, n)
      left join formulary f on f.org_id = vi.org_id and medicine_key(f.name) = medicine_key(r.x->>'medicine')
     where vi.org_id = o and vi.status = 'verified'
       and jsonb_typeof(r.x) = 'object' and medicine_key(r.x->>'medicine') is not null
       and (p_visit is null or vi.id = p_visit)
       and (p_branch is null or vi.branch_id = p_branch)
       and (p_from is null or vi.visit_date >= p_from)
       and (p_to is null or vi.visit_date <= p_to)
     order by vi.visit_date desc, vi.created_at desc, vi.id, r.n;
end $$;
revoke execute on function prescriptions_to_dispense(uuid, uuid, uuid, date, date) from public;
grant execute on function prescriptions_to_dispense(uuid, uuid, uuid, date, date) to practice_app;

-- 3. Checks on every movement ------------------------------------------------------------------------

-- Same checks as migration 021, plus the rules for dispensing and returns.
create or replace function guard_stock_movement() returns trigger language plpgsql as $$
declare
  b stock_batches;
  balance integer;
  line record;
  given integer;
begin
  select * into b from stock_batches where id = new.batch_id and org_id = new.org_id;
  if not found then
    raise exception 'This batch is not in the practice''s stock';
  end if;
  new.branch_id := b.branch_id;
  new.created_by := current_user_id();
  new.created_at := now();
  new.reference := nullif(trim(new.reference), '');
  new.note := nullif(trim(new.note), '');

  if new.kind in ('received', 'transfer_in')
     and not exists (select 1 from branches where id = b.branch_id and status = 'active') then
    raise exception 'Stock can only be received at an open branch';
  end if;
  if new.kind = 'transfer_out' and b.expires_on < today_in_india() then
    raise exception 'Batch % expired on % and cannot be sent to another branch; write it off instead', b.batch_no, b.expires_on;
  end if;

  if new.kind = 'dispensed' then
    if b.expires_on < today_in_india() then
      raise exception 'Batch % expired on %; expired stock cannot be dispensed', b.batch_no, b.expires_on;
    end if;
    if not exists (select 1 from branches where id = b.branch_id and status = 'active') then
      raise exception 'Medicines can only be dispensed at an open branch';
    end if;
    select * into line from prescription_line(new.org_id, new.visit_id, new.prescription_item);
    if not found then
      raise exception 'This prescription row is not on the visit';
    end if;
    if not line.verified then
      raise exception 'Only a verified prescription can be dispensed';
    end if;
    if medicine_key(line.medicine) is distinct from
       (select medicine_key(name) from formulary where id = b.medicine_id) then
      raise exception 'This batch is not the medicine on the prescription row';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stock_batch:' || new.batch_id::text, 0));

  if new.kind = 'returned' then
    select coalesce(-sum(quantity), 0) into given from stock_movements
     where visit_id = new.visit_id and prescription_item = new.prescription_item and batch_id = new.batch_id
       and kind in ('dispensed', 'returned');
    if new.quantity > given then
      raise exception 'Only % % of batch % were dispensed for this prescription row', given, b.unit, b.batch_no;
    end if;
  end if;

  balance := batch_on_hand(new.batch_id);
  if balance + new.quantity < 0 then
    raise exception 'Not enough stock: batch % has % %', b.batch_no, balance, b.unit;
  end if;
  return new;
end $$;

-- 4. Dispensing --------------------------------------------------------------------------------------

-- Give qty of prescription row `item` of visit v from branch br's usable stock, the batch that expires
-- first first. Returns the movements made, one per batch used.
create function dispense(o uuid, v uuid, item integer, br uuid, qty integer, note text default null)
returns table(movement_id uuid, batch_id uuid, quantity integer)
language plpgsql as $$
declare
  line record;
  med formulary;
  bt record;
  left_over integer := qty;
  take integer;
  usable integer;
  unit text;
  mid uuid;
begin
  if qty is null or qty <= 0 then
    raise exception 'The quantity to dispense must be more than 0';
  end if;
  select * into line from prescription_line(o, v, item);
  if not found then
    raise exception 'This prescription row is not on the visit';
  end if;
  if not line.verified then
    raise exception 'Only a verified prescription can be dispensed';
  end if;
  select * into med from formulary f where f.org_id = o and medicine_key(f.name) = medicine_key(line.medicine);
  if not found then
    raise exception 'The medicine "%" is not in the practice''s medicine list, so it has no stock', line.medicine;
  end if;
  if not exists (select 1 from branches where id = br and org_id = o and status = 'active') then
    raise exception 'Medicines can only be dispensed at an open branch';
  end if;

  -- One dispenser at a time per medicine and branch, so two people cannot both take the last pack.
  perform pg_advisory_xact_lock(hashtextextended('stock_medicine:' || br::text || ':' || med.id::text, 0));

  select coalesce(sum(batch_on_hand(sb.id)), 0), min(sb.unit) into usable, unit
    from stock_batches sb
   where sb.org_id = o and sb.branch_id = br and sb.medicine_id = med.id and sb.expires_on >= today_in_india();
  if usable < qty then
    raise exception 'Not enough usable stock of % at this branch: % % left', med.name, usable, coalesce(unit, 'units');
  end if;

  for bt in
    select sb.id, batch_on_hand(sb.id) as on_hand
      from stock_batches sb
     where sb.org_id = o and sb.branch_id = br and sb.medicine_id = med.id and sb.expires_on >= today_in_india()
     order by sb.expires_on, sb.created_at, sb.batch_no
  loop
    exit when left_over = 0;
    take := least(left_over, bt.on_hand);
    continue when take <= 0;
    insert into stock_movements(org_id, batch_id, kind, quantity, visit_id, prescription_item, note)
      values (o, bt.id, 'dispensed', -take, v, item, note) returning id into mid;
    movement_id := mid;
    batch_id := bt.id;
    quantity := take;
    return next;
    left_over := left_over - take;
  end loop;
end $$;
grant execute on function dispense(uuid, uuid, integer, uuid, integer, text) to practice_app;

-- 5. Reading prescriptions is logged ------------------------------------------------------------------

-- Add 'prescriptions' to the kinds of access log rows, keeping whatever kinds other migrations allow.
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
                 substring(def from '^CHECK (.*)$'), 'prescriptions');
end $$;
