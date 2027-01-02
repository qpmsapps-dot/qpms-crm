begin;
-- Restrict this report-only performance change to the exact reviewed contract.
-- Existing service-role-only EXECUTE, owner, security definer, volatility and
-- every authorization predicate / response field are preserved.
do $$ begin
 if md5(replace(pg_get_functiondef('public.rpc_retail_operations_snapshot(uuid,date)'::regprocedure),chr(13),'')) <> '5f4e2771be3edeae1698c0f76d67cbfa'
 then raise exception 'Operations snapshot contract changed; stop and re-review';end if;
end $$;

create or replace function public.rpc_retail_operations_snapshot(p_actor uuid,p_month date)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
 if p_month is null or extract(day from p_month)<>1 then raise exception using errcode='22023',message='First day of reporting month required';end if;
 if not public.retail_operations_access(p_actor,null,false) then raise exception using errcode='42501',message='Active authorized Retail MIS account and state grant required';end if;

 -- State authorization is stable within one statement. Evaluate the very same
 -- helper exactly once per distinct state, not on every store and audit row.
 -- Null states retain the old helper's null-state semantics.
 with store_states as materialized (
   select distinct state from public.reliance_retail_store_master
 ), permissions as materialized (
   select state, public.retail_operations_access(p_actor,state,false) can_read,
     public.retail_operations_access(p_actor,state,true) can_write from store_states
 ), accessible_stores as materialized (
   select s.*,p.can_write from public.reliance_retail_store_master s
   join permissions p on p.state is not distinct from s.state where p.can_read
 ), calls as materialized (
   select c.* from public.retail_maintenance_calls c
   join accessible_stores s on s.id=c.retail_store_id where c.report_month=p_month
 ), inspections as materialized (
   select t.* from public.retail_thermography_inspections t
   join accessible_stores s on s.id=t.retail_store_id
   where t.scheduled_date>=p_month and t.scheduled_date<(p_month+interval '1 month')::date
 ), inventory as materialized (
   select s.* from accessible_stores s where s.status='Active'
   or exists(select 1 from calls c where c.retail_store_id=s.id)
   or exists(select 1 from inspections t where t.retail_store_id=s.id)
 )
 select jsonb_build_object('today',public.retail_operations_today(),'month',p_month,
 'stores',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'store_code',s.store_code,'store_name',s.store_name,'state',s.state,'store_format',s.store_format,'city',s.city,'status',s.status,'can_save',s.status='Active' and s.can_write) order by s.store_code) from inventory s),'[]'::jsonb),
 'calls',coalesce((select jsonb_agg(to_jsonb(c) order by c.completed_at) from calls c),'[]'::jsonb),
 'thermography',coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object('approval_overdue',t.status='Completed' and public.retail_operations_today()>t.approval_due_on) order by t.scheduled_date,t.id) from inspections t),'[]'::jsonb),
 'events',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'entity_id',a.entity_id,'action',a.action,'actor_profile_id',a.actor_profile_id,'created_at',a.created_at,'before_state',a.before_state,'after_state',a.after_state) order by a.created_at)
 from public.reliance_retail_management_audit a
 where (a.entity_type='retail_maintenance' and exists(select 1 from calls c where c.id=a.entity_id))
 or (a.entity_type='retail_thermography' and exists(select 1 from inspections t where t.id=a.entity_id))),'[]'::jsonb)) into result;
 return result;
end; $$;

-- CREATE OR REPLACE preserves the existing owner and ACL. Do not loosen them.
do $$ begin
 if has_function_privilege('anon','public.rpc_retail_operations_snapshot(uuid,date)','execute')
 or has_function_privilege('authenticated','public.rpc_retail_operations_snapshot(uuid,date)','execute')
 or not has_function_privilege('service_role','public.rpc_retail_operations_snapshot(uuid,date)','execute')
 then raise exception 'Unexpected Operations snapshot grants';end if;
end $$;
commit;
