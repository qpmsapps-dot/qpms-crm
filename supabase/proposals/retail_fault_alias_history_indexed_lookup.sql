-- Preserve alternate-code matching without a per-ticket full-table function scan.
begin;
create or replace function public.fault_tracker_verified_updates(p_ticket uuid)
 returns setof public.fault_tracker_ticket_updates
 language sql stable
 set search_path to 'pg_catalog','public'
as $function$
 with target_row as materialized (
  select upper(btrim(t.ticket_no)) ticket_key,upper(btrim(t.store_code)) code,b.source_name
  from public.fault_tracker_tickets t join public.fault_tracker_import_batches b on b.id=t.import_batch_id and b.source_name='Reliance Retail IFMS'
  where t.id=p_ticket and btrim(t.ticket_no)<>'' and btrim(t.store_code)<>''
 ), store_candidates as materialized (
  select s.id,s.store_code,s.metadata,t.ticket_key,t.source_name
  from target_row t join public.reliance_retail_store_master s on upper(btrim(s.store_code))=t.code
  union all
  select s.id,s.store_code,s.metadata,t.ticket_key,t.source_name
  from target_row t join public.reliance_retail_store_master s on (s.metadata->'alternate_store_codes') ? t.code
  where upper(btrim(s.store_code))<>t.code
 ), identity as materialized (
  select s.*,array[upper(btrim(s.store_code))]||array(
   select value from jsonb_array_elements_text(case when jsonb_typeof(s.metadata->'alternate_store_codes')='array' then s.metadata->'alternate_store_codes' else '[]'::jsonb end)
  ) codes
  from store_candidates s where (select count(*) from store_candidates)=1
 )
 select u.*
 from identity s
 join public.fault_tracker_tickets original on upper(btrim(original.ticket_no))=s.ticket_key
  and upper(btrim(original.store_code))=any(s.codes)
 join public.fault_tracker_import_batches ob on ob.id=original.import_batch_id and ob.source_name=s.source_name
 join public.fault_tracker_ticket_updates u on u.ticket_id=original.id
 join public.profiles actor on actor.id::text=u.metadata->>'actor_profile_id'
  and actor.auth_user_id=u.updated_by_auth_user_id and actor.employee_code=u.updated_by_employee_code
 where u.metadata->>'retail_workflow_version'='1'
 and u.metadata->>'retail_request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 and u.update_type in ('STAGE_OR_REMARKS','WORK_COMPLETED')
 and u.new_stage=any(public.fault_tracker_ifms_stages()) and u.remarks is not null
 and (not(u.metadata ? 'ifms_identity') or u.metadata->'ifms_identity'=jsonb_build_array(s.source_name,s.ticket_key,upper(btrim(original.store_code)),s.id))
$function$;
-- Pure invoker helper; no elevated privileges or data access. Removing its
-- function-local config lets PostgreSQL inline the indexed code predicates.
alter function public.retail_store_code_matches(text,jsonb,text) reset search_path;
create index if not exists retail_store_alternate_code_lookup_idx on public.reliance_retail_store_master using gin ((metadata->'alternate_store_codes'));
commit;
