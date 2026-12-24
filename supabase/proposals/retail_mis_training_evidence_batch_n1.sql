-- PROPOSAL ONLY: service-side batch counterpart to the existing verified v4
-- single evidence lookup. No tables, RLS, roles, or write capabilities change.
begin;
create or replace function public.rpc_retail_mis_training_evidence_batch_v1(
 p_actor uuid,p_auth uuid,p_category text,p_session uuid,p_evidence_ids uuid[]
) returns jsonb
language plpgsql stable security definer
set search_path=pg_catalog,public,qpms_training_reports as $$
declare result jsonb;
begin
 if p_actor is null or p_auth is null or p_session is null or p_category not in('hk','technical_mep')
 or p_evidence_ids is null or cardinality(p_evidence_ids) not between 1 and 25
 or array_position(p_evidence_ids,null) is not null
 or (select count(distinct id) from unnest(p_evidence_ids) id)<>cardinality(p_evidence_ids)
 then raise exception using errcode='22023',message='Invalid Training evidence batch';end if;
 -- The existing v4 query's predicates are preserved, including exact class,
 -- state/store identity, effective actor/auth scope, and real private objects.
 -- Only authorized metadata is returned. Missing/denied IDs are omitted and
 -- treated as denied by the server, never assigned somebody else's URL.
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'bucket',e.storage_bucket,'path',e.storage_path) order by e.id),'[]'::jsonb) into result
 from unnest(p_evidence_ids) wanted(id)
 join public.training_evidence e on e.id=wanted.id
 join public.training_sessions t on t.id=e.training_session_id
 join public.training_categories c on c.id=t.category_id
 join public.reliance_retail_store_master m on (t.retail_store_id=m.id or (t.retail_store_id is null and upper(btrim(t.store_code_snapshot))=upper(btrim(m.store_code))))
 where t.id=p_session and c.code=p_category and t.access_client_code='reliance_retail'
 and t.status in ('submitted','completed') and e.metadata->>'upload_status'='uploaded'
 and upper(btrim(t.store_code_snapshot))=upper(btrim(m.store_code))
 and (t.state_snapshot is null or (case upper(t.state_snapshot) when 'KN' then 'KA' else upper(t.state_snapshot) end)=m.state)
 and (select count(*) from public.reliance_retail_store_master x where upper(btrim(x.store_code))=upper(btrim(m.store_code)))=1
 and qpms_training_reports.allowed(p_actor,p_auth,p_category,m.state)
 and e.storage_bucket='training-evidence' and e.storage_path like 'training/'||t.id::text||'/'||e.id::text||'/%'
 and exists(select 1 from storage.buckets b where b.id='training-evidence' and b.public=false)
 and exists(select 1 from storage.objects o where o.bucket_id=e.storage_bucket and o.name=e.storage_path);
 return result;
end $$;
revoke all on function public.rpc_retail_mis_training_evidence_batch_v1(uuid,uuid,text,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.rpc_retail_mis_training_evidence_batch_v1(uuid,uuid,text,uuid,uuid[]) to service_role;
commit;
