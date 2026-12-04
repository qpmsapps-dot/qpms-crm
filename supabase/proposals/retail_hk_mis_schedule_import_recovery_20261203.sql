-- REVIEW ONLY. Disable RETAIL_HK_MIS_SCHEDULE_IMPORT_ENABLED first.
-- Removes only the new capability; legitimate imported schedules/audits remain.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtextextended('hk-mis-cleaning-plan.v1',0));
DROP FUNCTION IF EXISTS public.rpc_retail_hk_mis_cleaning_plan_v1(uuid,uuid,text,jsonb);
DROP FUNCTION IF EXISTS public.rpc_retail_hk_mis_schedule_access_v1(uuid,uuid);
DROP FUNCTION IF EXISTS qpms_cleaning_plan.validate_hk_import_row(uuid,uuid,jsonb);
DROP FUNCTION IF EXISTS qpms_cleaning_plan.hk_mis_import_allowed(uuid,uuid,text);
COMMIT;
