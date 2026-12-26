-- REVIEW ONLY: authorized deployment requires a separate approval.
-- Run this single statement outside an explicit transaction. Do not use IF NOT EXISTS:
-- inspect exact index identity and validity before applying.
CREATE INDEX CONCURRENTLY idx_retail_daily_current_date_store_class_n1
ON public.retail_employee_daily_attendance (attendance_date, retail_store_id, class)
INCLUDE (credit) WHERE superseded_at IS NULL;
