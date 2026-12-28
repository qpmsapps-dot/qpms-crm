-- REVIEW ONLY. Reference figures, never operational completions. No direct client access.
BEGIN;
CREATE TABLE public.retail_maintenance_reported_status (
 reporting_state text NOT NULL CHECK (reporting_state='TN'),
 kind text NOT NULL CHECK (kind IN ('CM','PM')),
 reported_on date NOT NULL,
 received_on date NOT NULL CHECK (received_on>=reported_on),
 reported_percentage numeric(5,2) NOT NULL CHECK (reported_percentage BETWEEN 0 AND 100),
 completed_tasks integer, pending_tasks integer, total_tasks integer, distinct_stores integer,
 source_label text NOT NULL CHECK (length(source_label)>0),
 source_sha256 text CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (reporting_state,kind,reported_on),
 CHECK ((kind='CM' AND completed_tasks IS NULL AND pending_tasks IS NULL AND total_tasks IS NULL AND distinct_stores IS NULL)
 OR (kind='PM' AND completed_tasks IS NOT NULL AND pending_tasks IS NOT NULL AND total_tasks IS NOT NULL AND distinct_stores IS NOT NULL
 AND completed_tasks>=0 AND pending_tasks>=0 AND total_tasks>0 AND distinct_stores BETWEEN 1 AND total_tasks
 AND completed_tasks+pending_tasks=total_tasks AND reported_percentage=round(completed_tasks::numeric*100/NULLIF(total_tasks,0),2) AND source_sha256 IS NOT NULL))
);
ALTER TABLE public.retail_maintenance_reported_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retail_maintenance_reported_status FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.retail_maintenance_reported_status TO service_role;
INSERT INTO public.retail_maintenance_reported_status
(reporting_state,kind,reported_on,received_on,reported_percentage,completed_tasks,pending_tasks,total_tasks,distinct_stores,source_label,source_sha256)
VALUES
('TN','CM','2026-12-28','2026-12-28',99,NULL,NULL,NULL,NULL,'Management-confirmed percentage; task counts not supplied',NULL),
('TN','PM','2026-12-27','2026-12-28',85.79,2143,355,2498,109,'Client MEPC report · QPMS task rows','c6eb7b49ee1d84e67732c90cb533916b77a9e44beca6877bb02e7a2fd2aa6be4');
COMMIT;
