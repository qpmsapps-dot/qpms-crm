-- Stage zero-credit policy without rewriting immutable attendance evidence.
-- Existing active WO/WO-P credit=1 rows remain temporarily grandfathered
-- by NOT VALID; new/changed active rows must comply. Correct via audited upload,
-- then VALIDATE CONSTRAINT in a separate controlled operation.
begin;
set local lock_timeout = '5s';
select pg_advisory_xact_lock(hashtextextended('retail_uploaded_attendance',0));
alter table public.retail_employee_daily_attendance
  drop constraint retail_employee_daily_attendance_check,
  add constraint retail_employee_daily_attendance_check check (
    credit = case upper(regexp_replace(regexp_replace(original_status, '^\s+|\s+$', '', 'g'), '\s*[-–]\s*', '-', 'g'))
      when 'A' then 0 when 'T' then 0 when 'H' then 0 when 'NO-SHOW' then 0
      when 'P' then 1 when 'H-P' then 1
      when 'WO' then 0 when 'WO-P' then 0
      when 'HD' then 0.5 when 'H-HD' then 0.5 else -1 end
    or (superseded_at is not null and credit = 1
      and upper(regexp_replace(regexp_replace(original_status, '^\s+|\s+$', '', 'g'), '\s*[-–]\s*', '-', 'g')) in ('WO','WO-P'))
  ) not valid;
commit;
-- After all affected active rows are superseded through authorized correction:
-- ALTER TABLE public.retail_employee_daily_attendance VALIDATE CONSTRAINT retail_employee_daily_attendance_check;
