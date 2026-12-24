-- Disposable synthetic-only local database, no production credentials or employee data.
SELECT version();
CREATE TABLE public.retail_employee_daily_attendance(
 id uuid PRIMARY KEY, attendance_date date NOT NULL, employee_code text NOT NULL,
 retail_store_id uuid NOT NULL, class text, credit numeric, superseded_at timestamptz
);
INSERT INTO public.retail_employee_daily_attendance
SELECT md5(i::text)::uuid, date '2026-06-01'+(i/1023)%200,
 'SYN-'||i, md5((i%1023)::text)::uuid, CASE WHEN i%2=0 THEN 'HK' ELSE 'MEPC' END,
 1, CASE WHEN i%11=0 THEN timestamptz '2026-12-01' ELSE NULL END
FROM generate_series(1,235000) i;
CREATE INDEX ix_retail_daily_store_date ON public.retail_employee_daily_attendance(retail_store_id, attendance_date) WHERE superseded_at IS NULL;
CREATE UNIQUE INDEX ux_retail_daily_current_employee_date ON public.retail_employee_daily_attendance(employee_code,attendance_date,retail_store_id) WHERE superseded_at IS NULL;
ANALYZE public.retail_employee_daily_attendance;
