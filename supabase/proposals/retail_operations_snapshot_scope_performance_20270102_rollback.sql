begin;
CREATE OR REPLACE FUNCTION public.rpc_retail_operations_snapshot(p_actor uuid, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
 if p_month is null or extract(day from p_month)<>1 then raise exception using errcode='22023',message='First day of reporting month required';end if;
 if not public.retail_operations_access(p_actor,null,false) then raise exception using errcode='42501',message='Active authorized Retail MIS account and state grant required';end if;
 return jsonb_build_object('today',public.retail_operations_today(),'month',p_month,
 'stores',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'store_code',s.store_code,'store_name',s.store_name,'state',s.state,'store_format',s.store_format,'city',s.city,'status',s.status,'can_save',s.status='Active' and public.retail_operations_access(p_actor,s.state,true)) order by s.store_code)
 from public.reliance_retail_store_master s where public.retail_operations_access(p_actor,s.state,false) and (s.status='Active' or exists(select 1 from public.retail_maintenance_calls c where c.retail_store_id=s.id and c.report_month=p_month) or exists(select 1 from public.retail_thermography_inspections t where t.retail_store_id=s.id and t.scheduled_date>=p_month and t.scheduled_date<(p_month+interval '1 month')::date))),'[]'::jsonb),
 'calls',coalesce((select jsonb_agg(to_jsonb(c) order by c.completed_at) from public.retail_maintenance_calls c join public.reliance_retail_store_master s on s.id=c.retail_store_id where c.report_month=p_month and public.retail_operations_access(p_actor,s.state,false)),'[]'::jsonb),
 'thermography',coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object('approval_overdue',t.status='Completed' and public.retail_operations_today()>t.approval_due_on) order by t.scheduled_date,t.id) from public.retail_thermography_inspections t join public.reliance_retail_store_master s on s.id=t.retail_store_id where t.scheduled_date>=p_month and t.scheduled_date<(p_month+interval '1 month')::date and public.retail_operations_access(p_actor,s.state,false)),'[]'::jsonb),
 'events',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'entity_id',a.entity_id,'action',a.action,'actor_profile_id',a.actor_profile_id,'created_at',a.created_at,'before_state',a.before_state,'after_state',a.after_state) order by a.created_at) from public.reliance_retail_management_audit a
 where (a.entity_type='retail_maintenance' and exists(select 1 from public.retail_maintenance_calls c join public.reliance_retail_store_master s on s.id=c.retail_store_id where c.id=a.entity_id and c.report_month=p_month and public.retail_operations_access(p_actor,s.state,false)))
 or (a.entity_type='retail_thermography' and exists(select 1 from public.retail_thermography_inspections t join public.reliance_retail_store_master s on s.id=t.retail_store_id where t.id=a.entity_id and t.scheduled_date>=p_month and t.scheduled_date<(p_month+interval '1 month')::date and public.retail_operations_access(p_actor,s.state,false)))),'[]'::jsonb));
end;$function$;
commit;
