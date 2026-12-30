CREATE OR REPLACE FUNCTION public.rpc_retail_cleaning_delivery_v1(p_actor uuid, p_auth uuid, p_stores uuid[], p_from date, p_to date, p_schedule uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare actor public.profiles%rowtype; is_fo boolean; result jsonb;
begin
 select * into actor from public.profiles where id=p_actor and auth_user_id=p_auth and upper(status)='ACTIVE';
 if not found or coalesce((to_jsonb(actor)->>'is_active')::boolean,false)=false then raise exception using errcode='42501',message='Verified active identity required'; end if;
 is_fo:=upper(regexp_replace(coalesce(actor.role,''),'[^a-zA-Z]','','g')) in ('FO','FIELDOFFICER');
 if is_fo and upper(regexp_replace(coalesce(actor.business,''),'[^a-zA-Z]','','g')) not in ('RELIANCE','RELIANCERETAIL') then raise exception using errcode='42501',message='Reliance FO required'; end if;
 if not is_fo and p_stores is null then raise exception using errcode='42501',message='Verified server-side scope required'; end if;
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>92 then raise exception using errcode='22023',message='Invalid range'; end if;
 select coalesce(jsonb_agg(row_data order by scheduled_date,schedule_id),'[]') into result from (
  select c.scheduled_date,c.id schedule_id,jsonb_build_object(
   'id',c.id,'schedule_id',c.id,'retail_store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,
   'state',s.state,'geographic_state',case when s.state='KN' then 'KA' else s.state end,'reporting_state',case when s.state in ('TN','PY') then 'TN' when s.state='KN' then 'KA' else s.state end,
   'zone_id',case when s.state in ('TN','PY') then public.retail_unified_owner(s.id,now())->>'zone_id' else s.zone_id::text end,
   'zone',case when z.id is null then null else jsonb_build_object('id',z.id,'code',z.zone_code,'name',z.zone_name) end,
   'zone_code',z.zone_code,'zone_name',z.zone_name,
   'scheduled_date',c.scheduled_date,'status',c.status,'activity','Deep Cleaning','notes',c.metadata->>'notes',
   'city',to_jsonb(s)->>'city','latitude',to_jsonb(s)->>'latitude','longitude',to_jsonb(s)->>'longitude',
   'assigned_fo_profile_id',x.executor,'assignment_status',case when x.executor is null then 'Assignment Pending' else 'Assigned' end,
   'completed_at',c.completed_at,'not_done_reason',c.not_done_reason,'executor_profile_id',case when c.status in ('Completed','Not Done') then x.executor else null end,
   'permitted_actions',case when is_fo and x.executor=p_actor and c.status in ('Planned','Scheduled') and c.scheduled_date<=(now() at time zone 'Asia/Kolkata')::date then jsonb_build_array('view','execute') else jsonb_build_array('view') end
  ) row_data
  from public.client_deep_cleaning_schedules c join public.reliance_retail_store_master s on s.id=c.retail_store_id
  cross join lateral (select public.retail_cleaning_executor_v1(c.id) executor) x
  left join public.reliance_retail_zones z on z.id=case when s.state in ('TN','PY') then (public.retail_unified_owner(s.id,now())->>'zone_id')::uuid else s.zone_id end
  where (p_schedule is null and c.scheduled_date between p_from and p_to or c.id=p_schedule)
   and (case when is_fo then x.executor=p_actor else s.id=any(p_stores) end)
 ) rows;
 return jsonb_build_object('contract_version','retail-cleaning.v1','rows',result);
end $function$

