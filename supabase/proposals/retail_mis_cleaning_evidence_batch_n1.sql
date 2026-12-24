-- PROPOSAL ONLY: exact cleaning-only set-based equivalent to the current
-- service-side rpc_retail_mis_existing_evidence, with no new public grants.
begin;
create or replace function public.rpc_retail_mis_cleaning_evidence_batch_v1(p_actor uuid,p_record uuid,p_evidence_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
 if p_actor is null or p_record is null or p_evidence_ids is null or cardinality(p_evidence_ids) not between 1 and 100
 or array_position(p_evidence_ids,null) is not null
 or (select count(distinct id) from unnest(p_evidence_ids) id)<>cardinality(p_evidence_ids)
 then raise exception using errcode='22023',message='Invalid cleaning evidence batch';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'bucket',e.storage_bucket,'path',e.storage_path) order by w.ord),'[]'::jsonb) into result
 from unnest(p_evidence_ids) with ordinality w(id,ord)
 join public.client_deep_cleaning_uploads e on e.id=w.id
 join public.client_deep_cleaning_submissions r on r.id=e.submission_id
 join public.reliance_retail_store_master s on s.id=r.retail_store_id
 where r.id=p_record and upper(btrim(r.store_code))=upper(btrim(s.store_code)) and r.state=s.state
 and e.upload_status='uploaded' and e.storage_bucket='client-deep-cleaning-uploads'
 and starts_with(e.storage_path,'deep-cleaning/reliance-retail/'||regexp_replace(s.store_code,'[^a-zA-Z0-9_-]','-','g')||'/'||r.id::text||'/')
 and public.retail_mis_allowed(p_actor,'cleaning',s.state)
 and e.storage_path !~ '(^|/)(\.\.?)(/|$)' and position(E'\\' in e.storage_path)=0
 and exists(select 1 from storage.buckets where id=e.storage_bucket and public is false)
 and exists(select 1 from storage.objects where bucket_id=e.storage_bucket and name=e.storage_path);
 if jsonb_array_length(result)<>cardinality(p_evidence_ids) then
  raise exception using errcode='42501',message='Private existing evidence outside assigned module/state';
 end if;
 return result;
end $$;
revoke all on function public.rpc_retail_mis_cleaning_evidence_batch_v1(uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.rpc_retail_mis_cleaning_evidence_batch_v1(uuid,uuid,uuid[]) to service_role;
commit;
