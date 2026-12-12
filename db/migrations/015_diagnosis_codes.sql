-- 015: coded diagnosis (clinic suite step 1e).
--
-- Form 2.0 lets a practitioner add diagnosis codes beside the free-text diagnosis, in
-- assessment.diagnosis_codes (a list of codes; the form schema allows at most 10, no repeats). Each code
-- must be in the shared vocabulary, terminology(kind = 'diagnosis'), which only the platform owner
-- writes. A code that is no longer offered (active = false) stays valid on records that already have
-- it, but cannot be newly added. The free-text diagnosis stays: codes are optional.
--
-- Until the source and licence of the real AYUSH list are confirmed, only clearly marked test codes
-- exist, in the dummy seed.

create function check_visit_terms() returns trigger language plpgsql
set search_path = public, pg_temp as $$
declare
  new_codes text[];
  old_codes text[] := '{}';
  bad text;
begin
  select coalesce(array_agg(c), '{}') into new_codes
    from jsonb_array_elements_text(case when jsonb_typeof(new.data #> '{assessment,diagnosis_codes}') = 'array'
                                        then new.data #> '{assessment,diagnosis_codes}' else '[]' end) c;
  if tg_op = 'UPDATE' then
    select coalesce(array_agg(c), '{}') into old_codes
      from jsonb_array_elements_text(case when jsonb_typeof(old.data #> '{assessment,diagnosis_codes}') = 'array'
                                          then old.data #> '{assessment,diagnosis_codes}' else '[]' end) c;
  end if;
  select c into bad from unnest(new_codes) c
   where not exists (select 1 from terminology t where t.kind = 'diagnosis' and t.code = c) limit 1;
  if bad is not null then
    raise exception 'Choose each diagnosis code from the list. "%" is not on it', left(bad, 40);
  end if;
  select c into bad from unnest(new_codes) c
   where c <> all(old_codes)
     and exists (select 1 from terminology t where t.kind = 'diagnosis' and t.code = c and not t.active) limit 1;
  if bad is not null then
    raise exception 'The diagnosis code "%" is no longer offered. Choose another from the list', bad;
  end if;
  return new;
end $$;

create trigger visits_terms before insert or update of data on visits
  for each row execute function check_visit_terms();
