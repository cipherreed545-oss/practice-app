-- 041: oils for panchakarma sessions come out of pharmacy stock (clinic suite step 7c).
--
-- A template therapy can name an oil from the practice's medicine list and how much a session uses
-- (migration 040). When such a session's appointment starts, that quantity is taken out of the
-- programme branch's usable batches of the oil, the batch that expires first first, as one
-- 'session_use' movement per batch used, against the session. If there is not enough usable oil, the
-- session does not start, and the message says how much is left. Expired oil is never used.
--
-- Oil that was not used goes back into the same batch as a 'session_return', never more than was
-- taken for that session from that batch; admins and pharmacists record returns.
--
-- Therapists cannot read stock (migration 020). The use is taken by the owner-run trigger below, so a
-- therapist starting their own session takes the oil without seeing the rest of the pharmacy, and
-- programme_oil_used() shows, for one programme, how much oil each session used and from which batch.

-- 1. Movements against a session ----------------------------------------------------------------------

alter table stock_movements add column programme_session_id uuid;
alter table stock_movements add foreign key (programme_session_id, org_id) references programme_sessions (id, org_id);
create index on stock_movements (programme_session_id) where programme_session_id is not null;

alter table stock_movements drop constraint stock_movements_kind_check;
alter table stock_movements add constraint stock_movements_kind_check
  check (kind in ('received', 'adjusted', 'transfer_out', 'transfer_in', 'dispensed', 'returned', 'session_use', 'session_return'));
alter table stock_movements add constraint stock_movements_session_check check (
  case kind
    when 'session_use' then programme_session_id is not null and quantity < 0 and reason is null
    when 'session_return' then programme_session_id is not null and quantity > 0 and reason is null
    else programme_session_id is null
  end);

-- Nobody adds session movements directly: they come only from the functions below, run as the owner.
do $$
declare
  owner name;
begin
  select c.relowner::regrole::name into owner from pg_class c where c.oid = 'public.stock_movements'::regclass;
  if owner is distinct from current_user then
    raise exception 'Run this migration as the owner of table stock_movements (%), not as %', owner, current_user;
  end if;
  if owner = 'practice_app' then
    raise exception 'The application role must not own table stock_movements';
  end if;
  execute format('create policy sm_owner_read on stock_movements for select using (current_user = %L)', owner);
  execute format('create policy sm_owner_add on stock_movements for insert with check (current_user = %L and kind in (%L, %L))',
                 owner, 'session_use', 'session_return');
  execute format('create policy sb_owner_read on stock_batches for select using (current_user = %L)', owner);
end $$;

-- 2. Checks on every movement ---------------------------------------------------------------------------

-- Same checks as migration 022, plus the rules for oil used in sessions and returned.
create or replace function guard_stock_movement() returns trigger language plpgsql as $$
declare
  b stock_batches;
  balance integer;
  line record;
  given integer;
  sess record;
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

  if new.kind in ('session_use', 'session_return') then
    select s.oil_medicine_id, p.branch_id into sess
      from programme_sessions s join therapy_programmes p on p.id = s.programme_id
     where s.id = new.programme_session_id and s.org_id = new.org_id;
    if not found then
      raise exception 'This session is not in the practice';
    end if;
    if sess.oil_medicine_id is distinct from b.medicine_id then
      raise exception 'This batch is not the oil of the session';
    end if;
    if new.kind = 'session_use' then
      if b.expires_on < today_in_india() then
        raise exception 'Batch % expired on %; expired oil cannot be used', b.batch_no, b.expires_on;
      end if;
      if b.branch_id <> sess.branch_id then
        raise exception 'Oil for a session comes from the programme''s own branch';
      end if;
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
  if new.kind = 'session_return' then
    select coalesce(-sum(quantity), 0) into given from stock_movements
     where programme_session_id = new.programme_session_id and batch_id = new.batch_id
       and kind in ('session_use', 'session_return');
    if new.quantity > given then
      raise exception 'Only % % of batch % were used for this session', given, b.unit, b.batch_no;
    end if;
  end if;

  balance := batch_on_hand(new.batch_id);
  if balance + new.quantity < 0 then
    raise exception 'Not enough stock: batch % has % %', b.batch_no, balance, b.unit;
  end if;
  return new;
end $$;

-- 3. Taking the oil when a session starts -------------------------------------------------------------

-- Take a session's oil from its programme branch's usable stock, the batch that expires first first.
-- Does nothing for a session without oil, or one whose oil was already taken. Not granted to anyone:
-- it runs from the trigger below.
create function use_session_oil(sess uuid) returns void language plpgsql security definer
  set search_path = public, pg_temp as $$
declare
  s record;
  med formulary;
  bt record;
  left_over integer;
  take integer;
  usable integer;
  unit text;
begin
  select ps.id, ps.org_id, ps.oil_medicine_id, ps.oil_quantity, ps.therapy, ps.day_no, p.branch_id into s
    from programme_sessions ps join therapy_programmes p on p.id = ps.programme_id
   where ps.id = sess;
  if not found or s.oil_medicine_id is null then
    return;
  end if;
  if exists (select 1 from stock_movements where programme_session_id = sess and kind = 'session_use') then
    return;
  end if;
  select * into med from formulary where id = s.oil_medicine_id;

  -- One user of a medicine at a branch at a time, the same lock as dispensing, so two people cannot
  -- both take the last bottle.
  perform pg_advisory_xact_lock(hashtextextended('stock_medicine:' || s.branch_id::text || ':' || med.id::text, 0));

  select coalesce(sum(batch_on_hand(sb.id)), 0), min(sb.unit) into usable, unit
    from stock_batches sb
   where sb.org_id = s.org_id and sb.branch_id = s.branch_id and sb.medicine_id = med.id and sb.expires_on >= today_in_india();
  if usable < s.oil_quantity then
    raise exception 'Not enough usable % at this branch for % (day %): it needs %, and % % are left. Receive more oil first',
      med.name, s.therapy, s.day_no, s.oil_quantity, usable, coalesce(unit, 'units');
  end if;

  left_over := s.oil_quantity;
  for bt in
    select sb.id, batch_on_hand(sb.id) as on_hand
      from stock_batches sb
     where sb.org_id = s.org_id and sb.branch_id = s.branch_id and sb.medicine_id = med.id and sb.expires_on >= today_in_india()
     order by sb.expires_on, sb.created_at, sb.batch_no
  loop
    exit when left_over = 0;
    take := least(left_over, bt.on_hand);
    continue when take <= 0;
    insert into stock_movements(org_id, batch_id, kind, quantity, programme_session_id)
      values (s.org_id, bt.id, 'session_use', -take, sess);
    left_over := left_over - take;
  end loop;
end $$;
revoke execute on function use_session_oil(uuid) from public;

create function take_oil_on_start() returns trigger language plpgsql security definer
  set search_path = public, pg_temp as $$
declare
  sess uuid;
begin
  if new.status = 'in_consult' and old.status is distinct from 'in_consult' and new.kind = 'therapy' then
    select id into sess from programme_sessions where appointment_id = new.id and org_id = new.org_id and status = 'planned';
    if sess is not null then
      perform use_session_oil(sess);
    end if;
  end if;
  return new;
end $$;
create trigger appointments_programme_oil after update of status on appointments
  for each row execute function take_oil_on_start();

-- 4. Returning oil that was not used -----------------------------------------------------------------------

create function return_session_oil(sess uuid, batch uuid, qty integer, note text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o uuid;
  mid uuid;
begin
  select org_id into o from programme_sessions where id = sess and org_id in (select my_orgs());
  if not found then
    raise exception 'This session is not in the practice';
  end if;
  if not has_role(o, 'admin', 'pharmacist') then
    raise exception 'Only admins and pharmacists take oil back into stock';
  end if;
  if qty is null or qty <= 0 then
    raise exception 'The quantity to take back must be more than 0';
  end if;
  insert into stock_movements(org_id, batch_id, kind, quantity, programme_session_id, note)
    values (o, batch, 'session_return', qty, sess, note) returning id into mid;
  return mid;
end $$;
revoke execute on function return_session_oil(uuid, uuid, integer, text) from public;
grant execute on function return_session_oil(uuid, uuid, integer, text) to practice_app;

-- 5. What each session used ---------------------------------------------------------------------------------

-- For one programme: per session and batch, how much oil was taken and how much of it is still out
-- (taken minus returned). For anyone who sees programmes, and pharmacists.
create function programme_oil_used(prog uuid)
returns table(session_id uuid, batch_id uuid, batch_no text, unit text, used integer)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  o uuid;
begin
  select org_id into o from therapy_programmes where id = prog and org_id in (select my_orgs());
  if not found then
    return;
  end if;
  if not has_role(o, 'admin', 'practitioner', 'visiting_practitioner', 'therapist', 'pharmacist') then
    raise exception 'Programmes are shown to admins, practitioners, therapists and pharmacists only';
  end if;
  return query
    select m.programme_session_id, m.batch_id, sb.batch_no, sb.unit, (-sum(m.quantity))::integer
      from stock_movements m
      join stock_batches sb on sb.id = m.batch_id
      join programme_sessions ps on ps.id = m.programme_session_id
     where ps.programme_id = prog and m.org_id = o and m.kind in ('session_use', 'session_return')
     group by m.programme_session_id, m.batch_id, sb.batch_no, sb.unit, sb.expires_on
     order by m.programme_session_id, sb.expires_on, sb.batch_no;
end $$;
revoke execute on function programme_oil_used(uuid) from public;
grant execute on function programme_oil_used(uuid) to practice_app;
