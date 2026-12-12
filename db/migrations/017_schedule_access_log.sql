-- 017: log who looked at the calendar and the queue (clinic suite step 2b).
--
-- The calendar and the live queue show patients' names to the roles that may see names (admins,
-- practitioners, visiting practitioners and front desk). Each time names are shown, the API adds one
-- access log row: 'schedule' for the calendar, 'queue' for the live queue, with how many appointments
-- were shown. Search words and names are never stored.

alter table access_log drop constraint access_log_kind_check;
alter table access_log add constraint access_log_kind_check
  check (kind in ('patient', 'timeline', 'visit', 'identity', 'identity_search', 'scans', 'scan_image',
                  'consents', 'members', 'review_queue', 'access_log', 'schedule', 'queue'));
