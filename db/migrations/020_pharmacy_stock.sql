-- 020: pharmacy stock (clinic suite step 3a).
--
-- Each branch keeps its own stock of medicines from the practice's medicine list (formulary). Stock
-- comes in batches: a batch number and expiry date as printed on the pack, received at one branch.
-- Every change in stock is a row in stock_movements, an add-only ledger: a batch's stock is the sum
-- of its movements, so the history can never disagree with the balance. Nothing here is ever changed
-- or deleted; a mistake is put right with another movement (an adjustment), and every movement is in
-- the audit log.
--
-- Kinds of movement: received (stock in), adjusted (counted, damaged, expired, returned to the
-- supplier: in or out, with a reason). Transfers between branches and dispensing come in later
-- migrations.
--
-- A batch is expired from the day after its expiry date (dates in India). Expired stock can be
-- written off but never dispensed or sent to another branch.
--
-- Who (keep in step with shared/src/roles.ts):
--   stock (see stock):          admin, pharmacist, practitioner, visiting_practitioner
--   manageStock (receive, adjust, set reorder levels): admin, pharmacist

-- 1. Medicines get a stable id, so stock follows a medicine when it is renamed ---------------------

alter table formulary add column id uuid not null default gen_random_uuid();
alter table formulary add constraint formulary_id_key unique (id);
alter table formulary add constraint formulary_id_org_key unique (id, org_id);

create function keep_formulary_id() returns trigger language plpgsql as $$
begin
  new.id := old.id;
  new.org_id := old.org_id;
  return new;
end $$;
create trigger formulary_keep_id before update on formulary for each row execute function keep_formulary_id();

-- 2. Batches -------------------------------------------------------------------------------------

create table stock_batches(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  medicine_id uuid not null,
  batch_no text not null,
  expires_on date not null,
  unit text not null check (unit in ('tablet', 'capsule', 'g', 'ml', 'bottle', 'packet', 'unit')),
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (branch_id, org_id) references branches (id, org_id),
  foreign key (medicine_id, org_id) references formulary (id, org_id));
create unique index stock_batches_one_per_branch on stock_batches (branch_id, medicine_id, batch_no);
create index on stock_batches (org_id, branch_id, medicine_id, expires_on);

alter table stock_batches enable row level security;
alter table stock_batches force row level security;
create policy sb_read on stock_batches for select
  using (has_role(org_id, 'admin', 'pharmacist', 'practitioner', 'visiting_practitioner'));
create policy sb_add on stock_batches for insert with check (has_role(org_id, 'admin', 'pharmacist'));
grant select, insert on stock_batches to practice_app;   -- no update, no delete

create function guard_stock_batch() returns trigger language plpgsql as $$
declare
  other_unit text;
begin
  new.batch_no := upper(regexp_replace(trim(new.batch_no), '\s+', ' ', 'g'));
  if new.batch_no = '' or length(new.batch_no) > 50 then
    raise exception 'A batch number of up to 50 characters is needed (write NA if the pack has none)';
  end if;
  if new.expires_on < date '2000-01-01' or new.expires_on > date '2100-12-31' then
    raise exception 'The expiry date must be between 2000 and 2100';
  end if;
  if not exists (select 1 from branches where id = new.branch_id and org_id = new.org_id and status = 'active') then
    raise exception 'Choose an open branch of this practice';
  end if;
  -- All stock of one medicine is counted in one unit, so totals add up.
  select unit into other_unit from stock_batches where org_id = new.org_id and medicine_id = new.medicine_id limit 1;
  if other_unit is not null and other_unit <> new.unit then
    raise exception 'This medicine is already counted in % (all its batches use one unit)', other_unit;
  end if;
  new.created_by := current_user_id();
  new.created_at := now();
  return new;
end $$;
create trigger stock_batches_guard before insert on stock_batches for each row execute function guard_stock_batch();
create trigger stock_batches_audit after insert on stock_batches for each row execute function audit();

-- 3. Movements: the add-only ledger --------------------------------------------------------------

create table stock_movements(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  batch_id uuid not null,
  kind text not null check (kind in ('received', 'adjusted')),
  quantity integer not null check (quantity <> 0 and quantity between -1000000 and 1000000),
  reason text check (reason in ('count_correction', 'damaged', 'expired', 'returned_to_supplier', 'other')),
  reference text,
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (batch_id, org_id) references stock_batches (id, org_id),
  foreign key (branch_id, org_id) references branches (id, org_id),
  check (kind <> 'received' or (quantity > 0 and reason is null)),
  check (kind <> 'adjusted' or reason is not null),
  check (reference is null or length(reference) <= 100),
  check (note is null or length(note) <= 500));
create index on stock_movements (batch_id);
create index on stock_movements (org_id, branch_id, created_at);

alter table stock_movements enable row level security;
alter table stock_movements force row level security;
create policy sm_read on stock_movements for select
  using (has_role(org_id, 'admin', 'pharmacist', 'practitioner', 'visiting_practitioner'));
create policy sm_add on stock_movements for insert
  with check (kind in ('received', 'adjusted') and has_role(org_id, 'admin', 'pharmacist'));
grant select, insert on stock_movements to practice_app;   -- no update, no delete

-- The stock of a batch (sum of its movements).
create function batch_on_hand(b uuid) returns integer language sql stable as $$
  select coalesce(sum(quantity), 0)::integer from stock_movements where batch_id = b
$$;

-- Each movement is checked against its batch. Movements of one batch are taken one at a time (an
-- advisory lock for the rest of the transaction), so two people cannot both take the last packs.
create function guard_stock_movement() returns trigger language plpgsql as $$
declare
  b stock_batches;
  balance integer;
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

  if new.kind = 'received'
     and not exists (select 1 from branches where id = b.branch_id and status = 'active') then
    raise exception 'Stock can only be received at an open branch';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stock_batch:' || new.batch_id::text, 0));
  balance := batch_on_hand(new.batch_id);
  if balance + new.quantity < 0 then
    raise exception 'Not enough stock: batch % has % %', b.batch_no, balance, b.unit;
  end if;
  return new;
end $$;
create trigger stock_movements_guard before insert on stock_movements for each row execute function guard_stock_movement();
create trigger stock_movements_audit after insert on stock_movements for each row execute function audit();

-- Receive stock: find or add the batch at this branch, then add the stock. A batch number already
-- received at the branch must have the same expiry date and unit.
create function receive_stock(o uuid, branch uuid, medicine uuid, batch text, expires date, u text,
                              qty integer, ref text default null, note text default null)
returns uuid language plpgsql as $$
declare
  b stock_batches;
  clean text := upper(regexp_replace(trim(batch), '\s+', ' ', 'g'));
  m uuid;
begin
  if qty is null or qty <= 0 then
    raise exception 'The quantity received must be more than 0';
  end if;
  if not exists (select 1 from formulary where id = medicine and org_id = o and active) then
    raise exception 'Choose a medicine from the practice''s list';
  end if;
  select * into b from stock_batches where branch_id = branch and medicine_id = medicine and batch_no = clean;
  if found then
    if b.org_id <> o then
      raise exception 'This batch is not in the practice''s stock';
    end if;
    if b.expires_on <> expires or b.unit <> u then
      raise exception 'Batch % was received here before with expiry % and unit %; check the pack', b.batch_no, b.expires_on, b.unit;
    end if;
  else
    insert into stock_batches(org_id, branch_id, medicine_id, batch_no, expires_on, unit)
      values (o, branch, medicine, batch, expires, u) returning * into b;
  end if;
  insert into stock_movements(org_id, batch_id, kind, quantity, reference, note)
    values (o, b.id, 'received', qty, ref, note) returning id into m;
  return b.id;
end $$;

-- 4. Reorder levels ------------------------------------------------------------------------------

create table stock_levels(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations,
  branch_id uuid not null,
  medicine_id uuid not null,
  reorder_level integer not null check (reorder_level between 0 and 1000000),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  unique (branch_id, medicine_id),
  foreign key (branch_id, org_id) references branches (id, org_id),
  foreign key (medicine_id, org_id) references formulary (id, org_id));

alter table stock_levels enable row level security;
alter table stock_levels force row level security;
create policy sl_read on stock_levels for select
  using (has_role(org_id, 'admin', 'pharmacist', 'practitioner', 'visiting_practitioner'));
create policy sl_add on stock_levels for insert with check (has_role(org_id, 'admin', 'pharmacist'));
create policy sl_upd on stock_levels for update
  using (has_role(org_id, 'admin', 'pharmacist')) with check (has_role(org_id, 'admin', 'pharmacist'));
grant select, insert, update on stock_levels to practice_app;   -- no delete

create function guard_stock_level() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    new.id := old.id;
    new.org_id := old.org_id;
    new.branch_id := old.branch_id;
    new.medicine_id := old.medicine_id;
  end if;
  new.updated_by := current_user_id();
  new.updated_at := now();
  return new;
end $$;
create trigger stock_levels_guard before insert or update on stock_levels for each row execute function guard_stock_level();
create trigger stock_levels_audit after insert or update on stock_levels for each row execute function audit();

-- 5. What the screens read -----------------------------------------------------------------------

-- Each batch with its stock. security_invoker: the caller's own rules apply, so another practice,
-- or a role without stock access, sees nothing.
create view batch_stock with (security_invoker = true) as
  select b.id, b.org_id, b.branch_id, b.medicine_id, f.name as medicine, b.batch_no, b.expires_on, b.unit,
         coalesce(s.on_hand, 0)::integer as on_hand,
         b.expires_on < today_in_india() as expired,
         b.created_at
    from stock_batches b
    join formulary f on f.id = b.medicine_id
    left join (select batch_id, sum(quantity) as on_hand from stock_movements group by batch_id) s on s.batch_id = b.id;

grant select on batch_stock to practice_app;
grant execute on function batch_on_hand(uuid), receive_stock(uuid, uuid, uuid, text, date, text, integer, text, text)
  to practice_app;
