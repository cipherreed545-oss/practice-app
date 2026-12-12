-- 021: moving stock between branches (clinic suite step 3b).
--
-- A transfer takes stock out of a batch at one branch and puts the same quantity into the same batch
-- (same medicine, batch number, expiry date and unit) at another open branch of the practice. It is
-- two movements with one transfer_id: transfer_out (negative) and transfer_in (positive). They are
-- made together by transfer_stock(), and a check at the end of the transaction refuses any transfer
-- that is not exactly one matching pair, so stock can never appear from nothing.
--
-- Expired stock cannot be sent to another branch (write it off where it is). Admins and pharmacists
-- transfer stock, as they receive and adjust it.

alter table stock_movements add column transfer_id uuid;
alter table stock_movements drop constraint stock_movements_kind_check;
alter table stock_movements add constraint stock_movements_kind_check
  check (kind in ('received', 'adjusted', 'transfer_out', 'transfer_in'));
alter table stock_movements add constraint stock_movements_transfer_check check (
  case kind
    when 'transfer_out' then transfer_id is not null and quantity < 0 and reason is null
    when 'transfer_in' then transfer_id is not null and quantity > 0 and reason is null
    else transfer_id is null
  end);
create index on stock_movements (transfer_id) where transfer_id is not null;

drop policy sm_add on stock_movements;
create policy sm_add on stock_movements for insert
  with check (kind in ('received', 'adjusted', 'transfer_out', 'transfer_in') and has_role(org_id, 'admin', 'pharmacist'));

-- Same checks as migration 020, plus: nothing leaves an expired batch for another branch, and stock
-- only arrives at an open branch.
create or replace function guard_stock_movement() returns trigger language plpgsql as $$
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

  if new.kind in ('received', 'transfer_in')
     and not exists (select 1 from branches where id = b.branch_id and status = 'active') then
    raise exception 'Stock can only be received at an open branch';
  end if;
  if new.kind = 'transfer_out' and b.expires_on < today_in_india() then
    raise exception 'Batch % expired on % and cannot be sent to another branch; write it off instead', b.batch_no, b.expires_on;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stock_batch:' || new.batch_id::text, 0));
  balance := batch_on_hand(new.batch_id);
  if balance + new.quantity < 0 then
    raise exception 'Not enough stock: batch % has % %', b.batch_no, balance, b.unit;
  end if;
  return new;
end $$;

-- At the end of the transaction: each transfer is one transfer_out and one transfer_in of the same
-- quantity, of the same medicine, batch number, expiry date and unit, between two different branches.
create function check_stock_transfer() returns trigger language plpgsql as $$
declare
  n integer;
  good integer;
begin
  select count(*) into n from stock_movements where transfer_id = new.transfer_id;
  select count(*) into good
    from stock_movements o
    join stock_batches ob on ob.id = o.batch_id
    join stock_movements i on i.transfer_id = o.transfer_id and i.kind = 'transfer_in'
    join stock_batches ib on ib.id = i.batch_id
   where o.transfer_id = new.transfer_id and o.kind = 'transfer_out'
     and i.quantity = -o.quantity and i.org_id = o.org_id
     and ob.branch_id <> ib.branch_id
     and (ob.medicine_id, ob.batch_no, ob.expires_on, ob.unit) = (ib.medicine_id, ib.batch_no, ib.expires_on, ib.unit);
  if n <> 2 or good <> 1 then
    raise exception 'A transfer must take stock out of one branch and put the same stock into another';
  end if;
  return null;
end $$;
create constraint trigger stock_movements_transfer_pair after insert on stock_movements
  deferrable initially deferred for each row when (new.transfer_id is not null)
  execute function check_stock_transfer();

-- Move qty from batch b to the same batch at branch dest. Returns the batch at dest.
create function transfer_stock(o uuid, b uuid, dest uuid, qty integer, note text default null)
returns uuid language plpgsql as $$
declare
  src stock_batches;
  there stock_batches;
  t uuid := gen_random_uuid();
begin
  if qty is null or qty <= 0 then
    raise exception 'The quantity to send must be more than 0';
  end if;
  select * into src from stock_batches where id = b and org_id = o;
  if not found then
    raise exception 'This batch is not in the practice''s stock';
  end if;
  if dest = src.branch_id then
    raise exception 'Choose a different branch to send the stock to';
  end if;
  select * into there from stock_batches where branch_id = dest and medicine_id = src.medicine_id and batch_no = src.batch_no;
  if found then
    if there.org_id <> o or there.expires_on <> src.expires_on or there.unit <> src.unit then
      raise exception 'Batch % at that branch has a different expiry date or unit; check both packs', src.batch_no;
    end if;
  else
    insert into stock_batches(org_id, branch_id, medicine_id, batch_no, expires_on, unit)
      values (o, dest, src.medicine_id, src.batch_no, src.expires_on, src.unit) returning * into there;
  end if;
  insert into stock_movements(org_id, batch_id, kind, quantity, transfer_id, note)
    values (o, src.id, 'transfer_out', -qty, t, note);
  insert into stock_movements(org_id, batch_id, kind, quantity, transfer_id, note)
    values (o, there.id, 'transfer_in', qty, t, note);
  return there.id;
end $$;

grant execute on function transfer_stock(uuid, uuid, uuid, integer, text) to practice_app;
