-- Resolve globally unique store codes once before scoped ticket lookup.
-- Applied after the reviewed alternate-code capability; no data updates.
CREATE OR REPLACE FUNCTION public.rpc_retail_mis_report(p_actor uuid, p_module text, p_from date, p_to date, p_state text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare ids uuid[];rows jsonb:='[]';stores jsonb:='[]';aop jsonb:='[]';evidence jsonb:='[]';begin
 if not public.retail_mis_allowed(p_actor,p_module,p_state) then raise exception using errcode='42501',message='Outside module/state scope';end if;
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>366 then raise exception using errcode='22023',message='Reporting range up to 366 days required';end if;
 select coalesce(array_agg(s.id),'{}') into ids from public.reliance_retail_store_master s where public.retail_mis_allowed(p_actor,p_module,s.state) and (p_state is null or s.state=p_state);
 if p_module<>'stores' and exists(select 1 from public.reliance_retail_store_master s where s.id=any(ids) and not public.retail_mis_unique_store(s.id)) then raise exception using errcode='42501',message='Ambiguous canonical Store Code; report unavailable pending reconciliation';end if;
 if p_module<>'oos' then select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'store_code',s.store_code,'alternate_store_codes',coalesce(s.metadata->'alternate_store_codes','[]'::jsonb),'store_name',s.store_name,'state',s.state,'status',s.status) order by s.store_code),'[]') into stores from public.reliance_retail_store_master s where s.id=any(ids);end if;
 if p_module='stores' then rows:=stores;
 elsif p_module like 'attendance-%' then
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (select a.retail_store_id,a.attendance_date,a.class,sum(a.credit) credit,coalesce(sum(a.credit) filter(where a.attendance_subclass='GOODS_RECEIVING'),0) as goods_receiving_actual from public.retail_employee_daily_attendance a where a.retail_store_id=any(ids) and a.superseded_at is null and a.attendance_date between p_from and p_to and a.class=case when p_module='attendance-hk' then 'HK' else 'MEPC' end group by 1,2,3) x;
  select coalesce(jsonb_agg(jsonb_build_object('retail_store_id',a.retail_store_id,'hk_count',case when p_module='attendance-hk' then a.hk_count else null end,'mepc_count',case when p_module='attendance-mepc' then a.mepc_count else null end,'effective_from',a.effective_from,'effective_to',a.effective_to,'mepc_cycle_anchor',a.mepc_cycle_anchor,'aop_class',a.aop_class)),'[]') into aop from public.retail_attendance_aop_versions a where a.retail_store_id=any(ids) and a.superseded_at is null and a.effective_from<=p_to and (a.effective_to is null or a.effective_to>=p_from) and (a.aop_class is null or a.aop_class=case when p_module='attendance-hk' then 'HK' else 'MEPC' end);
 elsif p_module='maintenance' then select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from public.retail_maintenance_calls x where x.retail_store_id=any(ids) and x.completed_on between p_from and p_to;
 elsif p_module='thermography' then select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from public.retail_thermography_inspections x where x.retail_store_id=any(ids) and x.scheduled_date between p_from and p_to;
 elsif p_module='fault' then
  with code_map as materialized (
    select s.id,upper(btrim(s.store_code)) code from public.reliance_retail_store_master s where nullif(btrim(s.store_code),'') is not null
    union
    select s.id,a.code from public.reliance_retail_store_master s
      cross join lateral jsonb_array_elements_text(case when jsonb_typeof(s.metadata->'alternate_store_codes')='array' then s.metadata->'alternate_store_codes' else '[]'::jsonb end) a(code)
      where nullif(a.code,'') is not null
  ), unique_codes as materialized (
    select code,(array_agg(id))[1] store_id from code_map group by code having count(*)=1
  ), scoped_codes as materialized (
    select c.code from unique_codes c join public.reliance_retail_store_master s on s.id=c.store_id where s.id=any(ids) and s.status='Active'
  )
  select coalesce(jsonb_agg(to_jsonb(t)-'raw_row'),'[]') into rows
  from public.fault_tracker_tickets t join scoped_codes c on c.code=upper(btrim(t.store_code)) where t.is_active is true;
 elsif p_module='oos' then
  select coalesce(jsonb_agg(public.retail_service_public_order(to_jsonb(o))||jsonb_build_object('store_codes_by_id',(select jsonb_object_agg(s.id::text,s.store_code) from public.reliance_retail_store_master s where s.id=any(o.store_ids)),'store_codes',(select jsonb_agg(s.store_code order by s.store_code) from public.reliance_retail_store_master s where s.id=any(o.store_ids)),'retired',exists(select 1 from public.retail_mis_oos_retirements r where r.order_id=o.id))),'[]') into rows from public.retail_service_orders o where public.retail_mis_oos_order_allowed(p_actor,o.id,false) and (p_state is null or o.state=p_state);
 elsif p_module in ('pest','cleaning','training-hk','training-mepc') then
  select coalesce(jsonb_agg(to_jsonb(r)||jsonb_build_object('store_code',s.store_code,'store_name',s.store_name,'state',s.state,'remarks',r.details->>'remarks')),'[]') into rows from public.retail_mis_records r join public.reliance_retail_store_master s on s.id=r.retail_store_id where r.module=p_module and r.retail_store_id=any(ids) and r.activity_date between p_from and p_to;
  if p_module='cleaning' then
   rows:=rows||coalesce((select jsonb_agg(to_jsonb(s)||jsonb_build_object('source_kind','existing_schedule')) from public.client_deep_cleaning_schedules s where s.retail_store_id=any(ids) and s.scheduled_date between p_from and p_to),'[]')
    ||coalesce((select jsonb_agg(to_jsonb(s)||jsonb_build_object('source_kind','existing_submission')) from public.client_deep_cleaning_submissions s join public.reliance_retail_store_master m on m.id=s.retail_store_id and upper(btrim(m.store_code))=upper(btrim(s.store_code)) and m.state=s.state where s.retail_store_id=any(ids) and s.deep_cleaning_date between p_from and p_to),'[]');
  elsif p_module like 'training-%' then
   rows:=rows||coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object('source_kind','existing_fo_training')) from public.training_sessions t join public.training_categories c on c.id=t.category_id join public.reliance_retail_store_master m on m.id=t.retail_store_id and upper(btrim(m.store_code))=upper(btrim(t.store_code_snapshot)) and m.state=case when t.state_snapshot='KN' then 'KA' else t.state_snapshot end where t.retail_store_id=any(ids) and t.access_client_code='reliance_retail' and t.training_date between p_from and p_to and c.code=case when p_module='training-hk' then 'hk' else 'technical_mep' end),'[]');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'record_id',e.record_id,'status',e.status,'mime_type',e.mime_type)),'[]') into evidence from public.retail_mis_evidence e join public.retail_mis_records r on r.id=e.record_id where r.module=p_module and r.retail_store_id=any(ids) and r.activity_date between p_from and p_to;
  if p_module='cleaning' then evidence:=evidence||coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'record_id',r.id,'status','uploaded','existing',true)) from public.client_deep_cleaning_uploads e join public.client_deep_cleaning_submissions r on r.id=e.submission_id join public.reliance_retail_store_master m on m.id=r.retail_store_id and upper(btrim(m.store_code))=upper(btrim(r.store_code)) and m.state=r.state where r.retail_store_id=any(ids) and r.deep_cleaning_date between p_from and p_to and e.upload_status='uploaded'),'[]');
  elsif p_module like 'training-%' then evidence:=evidence||coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'record_id',r.id,'status','uploaded','existing',true)) from public.training_evidence e join public.training_sessions r on r.id=e.training_session_id join public.training_categories c on c.id=r.category_id join public.reliance_retail_store_master m on m.id=r.retail_store_id and upper(btrim(m.store_code))=upper(btrim(r.store_code_snapshot)) and m.state=case when r.state_snapshot='KN' then 'KA' else r.state_snapshot end where r.retail_store_id=any(ids) and r.access_client_code='reliance_retail' and r.training_date between p_from and p_to and c.code=case when p_module='training-hk' then 'hk' else 'technical_mep' end),'[]');end if;
 elsif p_module='imports' then select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'filename',u.filename,'kind',u.kind,'status',u.status,'uploaded_at',u.uploaded_at)),'[]') into rows from public.retail_attendance_uploads u;
 elsif p_module='dashboard' then
  rows:=jsonb_build_array(jsonb_build_object('active_stores',(select count(*) from public.reliance_retail_store_master s where s.id=any(ids) and s.status='Active'),'attendance_credits',(select coalesce(sum(credit),0) from public.retail_employee_daily_attendance a where a.retail_store_id=any(ids) and a.superseded_at is null and a.attendance_date between p_from and p_to),
  'maintenance_completed',(select count(*) from public.retail_maintenance_calls c where c.retail_store_id=any(ids) and c.completed_on between p_from and p_to),
  'thermography_inspections',(select count(*) from public.retail_thermography_inspections c where c.retail_store_id=any(ids) and c.scheduled_date between p_from and p_to),
  'existing_cleaning_submissions',(select count(*) from public.client_deep_cleaning_submissions c join public.reliance_retail_store_master m on m.id=c.retail_store_id and upper(btrim(m.store_code))=upper(btrim(c.store_code)) and m.state=c.state where c.retail_store_id=any(ids) and c.deep_cleaning_date between p_from and p_to),
  'existing_training_sessions',(select count(*) from public.training_sessions c join public.reliance_retail_store_master m on m.id=c.retail_store_id and upper(btrim(m.store_code))=upper(btrim(c.store_code_snapshot)) and m.state=case when c.state_snapshot='KN' then 'KA' else c.state_snapshot end where c.retail_store_id=any(ids) and c.access_client_code='reliance_retail' and c.training_date between p_from and p_to),
  'mis_submitted_activities',(select count(*) from public.retail_mis_records c where c.retail_store_id=any(ids) and c.status='submitted' and c.activity_date between p_from and p_to),
  'oos_orders',(select count(*) from public.retail_service_orders o where public.retail_mis_oos_order_allowed(p_actor,o.id,false))));
 end if;
 return jsonb_build_object('module',p_module,'from',p_from,'to',p_to,'stores',stores,'rows',rows,'aop',aop,'evidence',evidence,'complete',true);
end;$function$;

REVOKE ALL ON FUNCTION public.rpc_retail_mis_report(uuid,text,date,date,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_mis_report(uuid,text,date,date,text) TO service_role;
