-- DUMMY DATA ONLY, for local development and API tests. Never load into staging or production.
-- Must match shared/src/devUsers.ts. Run as a superuser (row-level security is forced, even for the owner).
-- Practice A and practice B both have a patient coded P001, so tests can prove codes never leak across practices.
set session_replication_role = replica;  -- load raw rows without firing triggers

insert into organizations(id, name) values
  ('a0000000-0000-0000-0000-00000000000a', 'Practice A (dummy)'),
  ('b0000000-0000-0000-0000-00000000000b', 'Practice B (dummy)');

-- Each practice's main branch (made by a trigger, which replica mode skips).
insert into branches(id, org_id, name, is_main) values
  ('a6000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'Main branch', true),
  ('b6000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000b', 'Main branch', true);

insert into users(id, email) values
  ('a1000000-0000-0000-0000-000000000001', 'a.admin@example.test'),
  ('a1000000-0000-0000-0000-000000000002', 'a.practitioner@example.test'),
  ('a1000000-0000-0000-0000-000000000003', 'a.entry@example.test'),
  ('b1000000-0000-0000-0000-000000000001', 'b.admin@example.test'),
  ('b1000000-0000-0000-0000-000000000002', 'b.practitioner@example.test'),
  ('b1000000-0000-0000-0000-000000000003', 'b.entry@example.test'),
  ('c1000000-0000-0000-0000-000000000009', 'nobody@example.test');

insert into memberships(user_id, org_id, roles) values
  ('a1000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', '{admin}'),
  ('a1000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-00000000000a', '{practitioner}'),
  ('a1000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-00000000000a', '{data_entry}'),
  ('b1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000b', '{admin}'),
  ('b1000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-00000000000b', '{practitioner}'),
  ('b1000000-0000-0000-0000-000000000003', 'b0000000-0000-0000-0000-00000000000b', '{data_entry}');

-- Display names of staff in each practice (staff, not patients). Obviously dummy.
insert into practice_staff(org_id, user_id, display_name) values
  ('a0000000-0000-0000-0000-00000000000a', 'a1000000-0000-0000-0000-000000000001', 'Admin A (dummy)'),
  ('a0000000-0000-0000-0000-00000000000a', 'a1000000-0000-0000-0000-000000000002', 'Dr Practitioner A (dummy)'),
  ('a0000000-0000-0000-0000-00000000000a', 'a1000000-0000-0000-0000-000000000003', 'Data entry A (dummy)'),
  ('b0000000-0000-0000-0000-00000000000b', 'b1000000-0000-0000-0000-000000000001', 'Admin B (dummy)'),
  ('b0000000-0000-0000-0000-00000000000b', 'b1000000-0000-0000-0000-000000000002', 'Dr Practitioner B (dummy)'),
  ('b0000000-0000-0000-0000-00000000000b', 'b1000000-0000-0000-0000-000000000003', 'Data entry B (dummy)');

-- Practitioners' registrations, already checked by the platform owner, so they can verify visits.
insert into practitioner_registrations(org_id, user_id, council, registration_number, valid_until, checked_at) values
  ('a0000000-0000-0000-0000-00000000000a', 'a1000000-0000-0000-0000-000000000002', 'Dummy council', 'DUMMY-A-1', '2099-12-31', now()),
  ('b0000000-0000-0000-0000-00000000000b', 'b1000000-0000-0000-0000-000000000002', 'Dummy council', 'DUMMY-B-1', '2099-12-31', now());

insert into patients(id, org_id, code) values
  ('a2000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'P001'),
  ('a2000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-00000000000a', 'P002'),
  ('b2000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000b', 'P001');

-- Identity rows exist so tests can prove the API never returns them. Obviously fake values only.
insert into patient_identity(patient_id, org_id, full_name, phone, address) values
  ('a2000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'Dummy Person A1', 'DUMMY-PHONE', 'Dummy address A'),
  ('b2000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000b', 'Dummy Person B1', 'DUMMY-PHONE', 'Dummy address B');

set session_replication_role = default;

-- Diagnosis codes for testing only (migration 015). Not real codes: the real AYUSH list is loaded once
-- its source and licence are confirmed.
insert into terminology(kind, code, label_en, label_mr, synonyms, active) values
  ('diagnosis', 'TEST-D001', 'Joint pain (test code)', 'सांधेदुखी (चाचणी)', '{sandhivata}', true),
  ('diagnosis', 'TEST-D002', 'Indigestion (test code)', 'अपचन (चाचणी)', '{ajirna,agnimandya}', true),
  ('diagnosis', 'TEST-D003', 'Poor sleep (test code)', 'निद्रानाश (चाचणी)', '{anidra}', true),
  ('diagnosis', 'TEST-D009', 'No longer offered (test code)', null, '{}', false)
on conflict do nothing;
