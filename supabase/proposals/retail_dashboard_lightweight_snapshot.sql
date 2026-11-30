-- Proposed isolated dashboard RPC; not a production migration until approved and tested.
-- Preserve the installed unified scope predicate. Only service_role may invoke this RPC.
begin;
create function public.rpc_retail_dashboard_snapshot(p_actor uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public
as $function$
declare stores jsonb; fos jsonb; attendance jsonb; aop jsonb; dc jsonb; images jsonb; schedules jsonb; report_scope jsonb;
begin
 if not public.retail_unified_access(p_actor,null,'view') then raise exception using errcode='42501',message='Assigned Retail state permission required'; end if;
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>366 then raise exception 'Select a reporting range up to 366 days'; end if;
 select jsonb_object_agg(coalesce(to_jsonb(state)::text,'null'),public.retail_unified_access(p_actor,state,'view'))
 into report_scope from (
  select state from public.reliance_retail_store_master
  union select source_state from public.retail_provisional_rows
  union select state from public.retail_provisional_proposals
  union select state from public.reliance_retail_zones
  union select case when state='KN' then 'KA' else state end from public.profiles
  union select after_state->>'state' from public.reliance_retail_management_audit where action like 'UNIFIED_%'
  union select null::text
 ) state_domains;
 select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'store_code',s.store_code,'store_name',s.store_name,'state',s.state) order by s.store_code),'[]') into stores from public.reliance_retail_store_master s where coalesce((report_scope->>coalesce(to_jsonb(s.state)::text,'null'))::boolean,false);
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'employee_code',p.employee_code,'full_name',p.full_name,'state',p.state)),'[]') into fos from public.profiles p where p.is_active is true and upper(coalesce(p.status,'Active'))='ACTIVE' and regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g') in ('FO','FIELDOFFICER') and regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') in ('RELIANCE','RELIANCERETAIL') and coalesce((report_scope->>coalesce(to_jsonb(case when p.state='KN' then 'KA' else p.state end)::text,'null'))::boolean,false);
 select coalesce(jsonb_agg(to_jsonb(g)),'[]') into attendance from (select a.retail_store_id,a.attendance_date,a.class,sum(a.credit) as credit from public.retail_employee_daily_attendance a join public.reliance_retail_store_master s on s.id=a.retail_store_id where a.superseded_at is null and a.attendance_date between p_from and p_to and coalesce((report_scope->>coalesce(to_jsonb(s.state)::text,'null'))::boolean,false) group by a.retail_store_id,a.attendance_date,a.class) g;
 select coalesce(jsonb_agg(to_jsonb(a)),'[]') into aop from public.retail_attendance_aop_versions a join public.reliance_retail_store_master s on s.id=a.retail_store_id where a.superseded_at is null and a.effective_from<=p_to and (a.effective_to is null or a.effective_to>=p_from) and coalesce((report_scope->>coalesce(to_jsonb(s.state)::text,'null'))::boolean,false);
 select coalesce(jsonb_agg(to_jsonb(d)),'[]') into dc from public.client_deep_cleaning_submissions d join public.reliance_retail_store_master s on (d.retail_store_id=s.id or (d.retail_store_id is null and upper(btrim(d.store_code))=upper(btrim(s.store_code)))) where (d.retail_store_id is not null or regexp_replace(upper(coalesce(to_jsonb(d)->>'business','')),'[^A-Z0-9]','','g') in ('RELIANCE','RELIANCERETAIL')) and d.deep_cleaning_date between p_from and p_to and coalesce((report_scope->>coalesce(to_jsonb(s.state)::text,'null'))::boolean,false);
 select coalesce(jsonb_agg(jsonb_build_object('submission_id',u.submission_id,'photo_type',u.upload_type,'uploaded',u.upload_status='uploaded')),'[]') into images from public.client_deep_cleaning_uploads u where u.submission_id in (select (d->>'id')::uuid from jsonb_array_elements(dc) d);
 if to_regclass('public.client_deep_cleaning_schedules') is not null then
 execute 'select coalesce(jsonb_agg(to_jsonb(d)),''[]'') from public.client_deep_cleaning_schedules d join public.reliance_retail_store_master s on s.id=d.retail_store_id where d.scheduled_date between $1 and $2 and public.retail_unified_access($3,s.state,''view'')' into schedules using p_from,p_to,p_actor;
 end if;
 return jsonb_build_object('stores',stores,'fos',fos,'attendance',attendance,'aop',aop,'deep_cleaning',dc,'images',images,'schedules',schedules,'from',p_from,'to',p_to);
end;
$function$;
revoke all on function public.rpc_retail_dashboard_snapshot(uuid,date,date) from public, anon, authenticated;
grant execute on function public.rpc_retail_dashboard_snapshot(uuid,date,date) to service_role;
commit;
