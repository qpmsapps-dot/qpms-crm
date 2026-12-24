-- PROPOSAL ONLY. Set-based bounded counterpart to the two existing linked
-- cleaning source readers. No mutation, policy, table or role changes.
begin;
create or replace function public.rpc_retail_cleaning_link_sources_n1_v1(
 p_actor uuid,p_schedules uuid[],p_mis boolean
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare checked jsonb; first_error jsonb;
begin
 if p_actor is null or p_mis is null or p_schedules is null or cardinality(p_schedules) not between 1 and 50
 or array_position(p_schedules,null) is not null
 or (select count(distinct id) from unnest(p_schedules) id)<>cardinality(p_schedules)
 then raise exception using errcode='22023',message='Invalid cleaning source batch';end if;
 with requested as materialized (
  select id,ord from unnest(p_schedules) with ordinality r(id,ord)
 ), scheduled as materialized (
  select r.id requested_id,r.ord,s.id schedule_id,s.retail_store_id,s.scheduled_date,s.created_at schedule_created,s.assigned_fo_profile_id,
  s.metadata->'retail_fo_completion'->>'source_id' source_id,m.id store_id,m.store_code,m.state
  from requested r left join public.client_deep_cleaning_schedules s on s.id=r.id
  left join public.reliance_retail_store_master m on m.id=s.retail_store_id
 ), state_scopes as materialized (
  select state,case when p_mis then public.retail_mis_cleaning_access(p_actor,state,'view')
   else public.retail_unified_access(p_actor,state,'view') end allowed
  from (select distinct state from scheduled where store_id is not null) s
 ), scoped as materialized (
  select s.*,case when s.schedule_id is null then 'schedule' when s.store_id is null or a.allowed is not true then 'scope'
   when s.source_id is not null and not exists(select 1 from storage.buckets where id='fo-activity-uploads' and public=false) then 'bucket'
   when s.source_id is not null and s.source_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then 'source'
   else null end error
  from scheduled s left join state_scopes a on a.state=s.state
 ), linked as materialized (
  select s.*,f.id submission_id,f.employee_code,f.submitted_at,
   case when f.id is null or lower(f.activity_type) is distinct from 'deep_cleaning' or lower(f.status) is distinct from 'submitted'
    or f.metadata->>'pending_images' is distinct from 'false' or f.submitted_at is null or s.schedule_created is null
    or f.submitted_at<s.schedule_created or f.submitted_at>clock_timestamp()
    or nullif(upper(btrim(f.store_code)),'') is distinct from nullif(upper(btrim(s.store_code)),'') or f.store_code is null
    or f.metadata->>'activity_date' is distinct from s.scheduled_date::text or upper(coalesce(f.metadata->>'state','')) is distinct from upper(s.state)
    then 'source' else null end linked_error
  from scoped s left join public.fo_activity_submissions f on f.id=case when s.source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then s.source_id::uuid end
  where s.error is null and s.source_id is not null
 ), store_counts as materialized (
  select upper(btrim(store_code)) code,count(*) n from public.reliance_retail_store_master
  where upper(btrim(store_code)) in(select upper(btrim(store_code)) from linked where linked_error is null)
  group by 1
 ), unique_links as materialized (
  select l.*,case when coalesce(c.n,0)<>1 then 'ambiguous' else null end identity_error
  from linked l left join store_counts c on c.code=upper(btrim(l.store_code))
  where l.linked_error is null
 ), historical_owners as materialized (
  select store_id,scheduled_date,public.retail_unified_owner(store_id,(scheduled_date::text||'T23:59:59+05:30')::timestamptz) owner
  from (select distinct store_id,scheduled_date from unique_links where identity_error is null) s
 ), owned as materialized (
  select l.*,case when o.owner->>'known' is distinct from 'true' or o.owner->>'fo_profile_id' is null or p.id is null
  or (l.assigned_fo_profile_id is not null and l.assigned_fo_profile_id is distinct from (o.owner->>'fo_profile_id')::uuid)
  then 'owner' else null end owner_error
  from unique_links l join historical_owners o on o.store_id=l.store_id and o.scheduled_date=l.scheduled_date
  left join public.profiles p on p.id=(o.owner->>'fo_profile_id')::uuid and p.employee_code=l.employee_code
  where l.identity_error is null
 ), upload_sets as materialized (
  select o.requested_id,coalesce(jsonb_agg(to_jsonb(a) order by a.id) filter(where a.id is not null),'[]'::jsonb) uploads,
   coalesce(bool_or(a.upload_role='deep_cleaning_before'),false) has_before,
   coalesce(bool_or(a.upload_role='deep_cleaning_after'),false) has_after
  from owned o left join public.fo_activity_uploads a on a.submission_id=o.submission_id and a.activity_type='deep_cleaning' and a.employee_code=o.employee_code
   and upper(btrim(a.store_code))=upper(btrim(o.store_code)) and a.uploaded_at is not null
   and a.storage_bucket='fo-activity-uploads' and a.upload_role in ('deep_cleaning_before','deep_cleaning_after')
   and a.file_type in ('image/jpeg','image/png','image/webp') and a.file_size between 1 and 5242880
   and starts_with(a.file_url,'fo-activity-uploads/'||o.employee_code||'/'||o.scheduled_date::text||'/deep_cleaning/'||o.submission_id::text||'/')
   and a.file_url !~ '(^|/)(\.\.?)(/|$)'
   and exists(select 1 from storage.objects x where x.bucket_id='fo-activity-uploads' and x.name=substring(a.file_url from length('fo-activity-uploads/')+1))
  where o.owner_error is null group by o.requested_id
 ), results as (
  select s.ord,coalesce(s.error,l.linked_error,u.identity_error,o.owner_error,
    case when s.source_id is not null and (a.has_before is distinct from true or a.has_after is distinct from true) then 'uploads' end) error,
   case when s.source_id is null then null else jsonb_build_object(
    'id','fo:'||o.submission_id::text,'source_kind','verified_fo_link','schedule_id',s.schedule_id,'retail_store_id',s.store_id,
    'store_code',s.store_code,'state',s.state,'deep_cleaning_date',s.scheduled_date,'status','submitted',
    'submitted_at',o.submitted_at,'employee_code',o.employee_code,'uploads',a.uploads) end source
  from scoped s left join linked l on l.requested_id=s.requested_id
  left join unique_links u on u.requested_id=s.requested_id
  left join owned o on o.requested_id=s.requested_id
  left join upload_sets a on a.requested_id=s.requested_id
 )
 select jsonb_agg(jsonb_build_object('error',error,'source',source) order by ord) into checked from results;
 select x into first_error from jsonb_array_elements(checked) x where x->>'error' is not null limit 1;
 case first_error->>'error'
  when 'schedule' then raise exception using errcode='42501',message='Schedule unavailable';
  when 'scope' then raise exception using errcode='42501',message='Outside schedule scope';
  when 'bucket' then raise exception using errcode='42501',message='Private legacy FO evidence bucket required';
  when 'source' then raise exception using errcode='22023',message='Verified submitted store/date evidence required';
  when 'ambiguous' then raise exception 'Ambiguous Store Code';
  when 'owner' then raise exception using errcode='42501',message='Verified historical FO ownership required';
  when 'uploads' then raise exception using errcode='22023',message='Stored before and after evidence required';
  else null;
 end case;
 return (select jsonb_agg(x->'source' order by ord) from jsonb_array_elements(checked) with ordinality e(x,ord));
end $$;
revoke all on function public.rpc_retail_cleaning_link_sources_n1_v1(uuid,uuid[],boolean) from public,anon,authenticated;
grant execute on function public.rpc_retail_cleaning_link_sources_n1_v1(uuid,uuid[],boolean) to service_role;
commit;
