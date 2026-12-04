-- READ ONLY. No migration, grant, assignment update or RPC mutation is executed.
select now() as checked_at,
 to_regprocedure('public.rpc_retail_unified_apply(uuid,uuid)') as existing_apply,
 to_regprocedure('public.retail_attendance_aop_no_overlap()') as overlap_guard,
 to_regprocedure('public.rpc_retail_hk_store_master_v2(uuid,uuid,text,jsonb)') as v2_rpc;
select state,status,count(*) from public.reliance_retail_store_master group by state,status order by state,status;
select aop_class,count(*) from public.retail_attendance_aop_versions where superseded_at is null group by aop_class;
-- Must be zero before installing the tightened explicit-NULL class semantics.
select count(*) as incompatible_combined_rows from public.retail_attendance_aop_versions where aop_class is null and (hk_count is null or mepc_count is null);
select count(*) as normalized_code_conflicts from (select upper(btrim(store_code)) from public.reliance_retail_store_master group by 1 having count(*)>1) q;
-- Produce a reviewable request for the EXISTING authenticated assignment API.
-- Confirm the identity and fresh revision, then submit through that API only
-- after deployment authorization. This SELECT never applies the assignment.
select a.employee_code,p.full_name,a.states as existing_states,a.revision,
 jsonb_build_object('profile_id',a.profile_id,'auth_user_id',a.auth_user_id,'employee_code',a.employee_code,'role','MIS_HK','states',array['TN','PY'],'revision',a.revision,'reason','Owner-approved Store Master V2 TN/PY scope, Phase 2 requirements 3 December 2026') as proposed_assignment_request
from public.retail_mis_assignments a join public.profiles p on p.id=a.profile_id
where a.active and a.role='MIS_HK' and p.role=a.role and p.auth_user_id=a.auth_user_id and p.employee_code=a.employee_code and a.states=array['TN']::text[];
