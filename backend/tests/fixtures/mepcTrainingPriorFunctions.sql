-- Production function definitions used for migration drift testing. No real records.
CREATE OR REPLACE FUNCTION public.retail_mis_allowed(p_actor uuid, p_module text, p_state text, p_write boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 select (p_module='oos' and public.retail_oos_operator_allowed(p_actor,(case when p_module='oos' then public.retail_oos_state(p_state) else p_state end))) or exists(select 1 from public.retail_mis_assignments a join public.profiles p on p.id=a.profile_id
 where a.profile_id=p_actor and a.active and p.is_active is true and upper(coalesce(p.status,'Active'))='ACTIVE'
 and p.auth_user_id=a.auth_user_id and p.employee_code=a.employee_code and p.role=a.role
 and ((case when p_module='oos' then public.retail_oos_state(p_state) else p_state end) is null or ((case when p_module='oos' then public.retail_oos_state(p_state) else p_state end) in ('AP-1','AP-2','KA','KL','TG','TN','PY') and (a.role='CENTRAL_MIS' or (case when p_module='oos' then public.retail_oos_state(p_state) else p_state end)=any(a.states))))
 and case a.role when 'CENTRAL_MIS' then p_module=any(array['dashboard','stores','attendance-hk','attendance-mepc','cleaning','pest','training-hk','training-mepc','fault','maintenance','thermography','oos','imports'])
 when 'MIS_HK' then not p_write and p_module=any(array['stores','attendance-hk','cleaning','training-hk'])
 when 'MIS_MEPC' then p_module=any(array['stores','attendance-mepc','fault','maintenance','thermography']) when 'MIS_OOS' then p_module='oos' else false end);
$function$;
CREATE OR REPLACE FUNCTION public.rpc_retail_mis_command(p_actor uuid, p_module text, p_action text, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare s public.reliance_retail_store_master%rowtype;r public.retail_mis_records%rowtype;prior jsonb;outcome jsonb;o public.retail_service_orders%rowtype;begin
 if not public.retail_mis_allowed(p_actor,p_module,null,true) then raise exception using errcode='42501',message='Assigned module editor required';end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' then raise exception using errcode='22023',message='Command object required';end if;
 if p_module in ('pest','cleaning','training-hk','training-mepc') and p_action<>'LINK_FO' then
  if p_action='CREATE' then
   select * into s from public.reliance_retail_store_master where upper(btrim(store_code))=upper(btrim(p_data->>'store_code'));
   if not found or (select count(*) from public.reliance_retail_store_master where upper(btrim(store_code))=upper(btrim(p_data->>'store_code')))<>1 or s.status<>'Active' or not public.retail_mis_allowed(p_actor,p_module,s.state,true) then raise exception using errcode='42501',message='One active canonical Store Code in assigned state required';end if;
   if (p_data->>'activity_date')::date>(now() at time zone 'Asia/Kolkata')::date or length(coalesce(p_data->>'remarks',''))>2000 then raise exception using errcode='22023',message='Valid activity date and remarks required';end if;
   insert into public.retail_mis_records(module,retail_store_id,activity_date,details,created_by) values(p_module,s.id,(p_data->>'activity_date')::date,jsonb_build_object('remarks',p_data->>'remarks','source_kind','mis_operational','training_category',case when p_module='training-hk' then 'hk' when p_module='training-mepc' then 'technical_mep' else null end),p_actor) returning * into r;
  else
   select * into r from public.retail_mis_records where id=(p_data->>'id')::uuid for update;
   select * into s from public.reliance_retail_store_master where id=r.retail_store_id;
   if not public.retail_mis_unique_store(s.id) or r.id is null or r.module<>p_module or not public.retail_mis_allowed(p_actor,p_module,s.state,true) or r.revision is distinct from (p_data->>'revision')::integer then raise exception using errcode='40001',message='Record unavailable or changed';end if;
   prior:=to_jsonb(r);
   if r.status<>'draft' then raise exception using errcode='42501',message='Submitted records are immutable';end if;
   if p_action='UPDATE' and length(coalesce(p_data->>'remarks',''))<=2000 then update public.retail_mis_records set details=details||jsonb_build_object('remarks',p_data->>'remarks'),revision=revision+1,updated_at=clock_timestamp() where id=r.id returning * into r;
   elsif p_action='SUBMIT' then
    if not exists(select 1 from public.retail_mis_evidence where record_id=r.id and status='uploaded') or exists(select 1 from public.retail_mis_evidence where record_id=r.id and status='pending') then raise exception using errcode='22023',message='Finalize image evidence before submission';end if;
    update public.retail_mis_records set status='submitted',revision=revision+1,updated_at=clock_timestamp() where id=r.id returning * into r;
   else raise exception using errcode='22023',message='Unsupported record action';end if;
  end if;
  outcome:=to_jsonb(r);
 elsif p_module='stores' and p_action='PROPOSE' then
  -- Identity/AOP/ownership activation remains independently reviewed, never direct CRUD.
  select * into s from public.reliance_retail_store_master where upper(btrim(store_code))=upper(btrim(p_data->>'store_code'));
  if s.id is null or (select count(*) from public.reliance_retail_store_master x where upper(btrim(x.store_code))=upper(btrim(s.store_code)))<>1 or not public.retail_mis_allowed(p_actor,'stores',s.state,true) then raise exception using errcode='42501',message='Unique canonical Store Code in assigned state required';end if;
  if length(btrim(coalesce(p_data->>'store_name','')))=0 or length(p_data->>'store_name')>250 or length(coalesce(p_data->>'city',''))>250 or length(btrim(coalesce(p_data->>'reason','')))<3 then raise exception using errcode='22023',message='Proposed name/city and evidence reason required';end if;
  insert into public.retail_mis_store_proposals(store_id,maker_id,changes,baseline,reason) values(s.id,p_actor,jsonb_build_object('store_name',p_data->>'store_name','city',p_data->>'city'),jsonb_build_object('store_name',s.store_name,'city',s.city),p_data->>'reason') returning jsonb_build_object('proposal_id',id,'status',status,'store_id',store_id) into outcome;
 elsif p_module='maintenance' and p_action='COMPLETE' then
  outcome:=public.retail_mis_maintenance_complete(p_actor,(p_data->>'store_id')::uuid,p_data->>'kind',(p_data->>'month')::date,(p_data->>'request_id')::uuid);
 elsif p_module='thermography' then
  outcome:=public.retail_mis_thermography_command(p_actor,p_action,(p_data->>'store_id')::uuid,(p_data->>'id')::uuid,(p_data->>'scheduled_date')::date,(p_data->>'revision')::integer,(p_data->>'request_id')::uuid);
 elsif p_module='fault' and p_action='UPDATE' then
  outcome:=public.retail_mis_fault_update(p_actor,(p_data->>'id')::uuid,p_data->>'stage',p_data->>'remarks',(p_data->>'expected_updated_at')::timestamptz,(p_data->>'request_id')::uuid);
 elsif p_module='cleaning' and p_action='LINK_FO' then outcome:=public.retail_mis_cleaning_link_fo(p_actor,(p_data->>'schedule_id')::uuid,(p_data->>'source_id')::uuid);
 elsif p_module='oos' then
  if not public.retail_mis_oos_enabled() then raise exception using errcode='42501',message='MIS OOS writes await separate activation';end if;
  select * into o from public.retail_service_orders where id=(p_data->>'order_id')::uuid for update;
  if o.id is null or not public.retail_mis_oos_order_allowed(p_actor,o.id,true) then raise exception using errcode='42501',message='OOS order outside assignment';end if;
  if p_action='RETIRE' then
   if o.revision is distinct from (p_data->>'revision')::integer then raise exception using errcode='40001',message='Order changed';end if;
   if o.status<>'QUOTED' or o.details ?| array['po_number','confirmation_ref','fund_ref','payment_ref','delivery_ref'] or exists(select 1 from public.retail_service_events e where e.order_id=o.id and e.action in ('PO_RECORDED','COMMERCIALLY_CONFIRMED','FUND_RECORDED','PAYMENT_RECORDED','DELIVERED')) then raise exception using errcode='42501',message='Financially referenced or progressed quotations cannot be retired';end if;
   insert into public.retail_mis_oos_retirements(order_id,actor_id,reason,request_id,revision) values(o.id,p_actor,p_data->>'reason',(p_data->>'request_id')::uuid,o.revision);
   outcome:=jsonb_build_object('order_id',o.id,'retired',true,'history_preserved',true);
  else outcome:=public.retail_mis_service_command(p_actor,(p_data->>'request_id')::uuid,p_action,o.id,(p_data->>'revision')::integer,coalesce(p_data->'fields','{}'));
  end if;
 else raise exception using errcode='22023',message='Unsupported module action';end if;
 insert into public.retail_mis_audit(actor_id,action,target_id,reason,before_value,after_value) values(p_actor,p_module||':'||p_action,coalesce(r.id,o.id,s.id),coalesce(nullif(p_data->>'reason',''),p_module||' operational '||p_action),prior,outcome);
 return outcome;
end;$function$;
CREATE OR REPLACE FUNCTION public.rpc_retail_mis_evidence_object(p_actor uuid, p_evidence uuid, p_write boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare e public.retail_mis_evidence%rowtype;r public.retail_mis_records%rowtype;s public.reliance_retail_store_master%rowtype;begin
 select * into e from public.retail_mis_evidence where id=p_evidence;select * into r from public.retail_mis_records where id=e.record_id;select * into s from public.reliance_retail_store_master where id=r.retail_store_id;
 if not public.retail_mis_unique_store(s.id) or e.id is null or not public.retail_mis_allowed(p_actor,r.module,s.state,p_write) or (p_write and (r.status<>'draft' or e.created_by<>p_actor or e.status<>'pending')) or (not p_write and (e.status<>'uploaded' or r.status='retired')) then raise exception using errcode='42501',message='Evidence outside scope or immutable';end if;return to_jsonb(e);end;$function$;
CREATE OR REPLACE FUNCTION public.rpc_retail_mis_evidence_prepare(p_actor uuid, p_module text, p_record uuid, p_mime text, p_size bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare r public.retail_mis_records%rowtype;s public.reliance_retail_store_master%rowtype;e public.retail_mis_evidence%rowtype;eid uuid:=gen_random_uuid();begin
 select * into r from public.retail_mis_records where id=p_record for update;select * into s from public.reliance_retail_store_master where id=r.retail_store_id;
 if not public.retail_mis_unique_store(s.id) or r.id is null or r.module is distinct from p_module or r.status<>'draft' or not public.retail_mis_allowed(p_actor,r.module,s.state,true) then raise exception using errcode='42501',message='Scoped draft required';end if;
 insert into public.retail_mis_evidence(id,record_id,path,mime_type,file_size,created_by) values(eid,r.id,p_actor::text||'/'||s.id::text||'/'||r.module||'/'||r.id::text||'/'||eid::text,p_mime,p_size,p_actor) returning * into e;
 insert into public.retail_mis_audit(actor_id,action,target_id,reason,after_value) values(p_actor,'EVIDENCE_PREPARED',e.id,'Private draft evidence upload',to_jsonb(e));return to_jsonb(e);end;$function$;
CREATE OR REPLACE FUNCTION public.rpc_retail_mis_evidence_retire(p_actor uuid, p_evidence uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$declare e jsonb;begin
 perform 1 from public.retail_mis_records where id=(select record_id from public.retail_mis_evidence where id=p_evidence) for update;
 e:=public.rpc_retail_mis_evidence_object(p_actor,p_evidence,false);
 if not exists(select 1 from public.retail_mis_records where id=(e->>'record_id')::uuid and status='draft') then raise exception using errcode='42501',message='Submitted evidence is immutable';end if;
 if not public.retail_mis_allowed(p_actor,(select module from public.retail_mis_records where id=(e->>'record_id')::uuid),(select s.state from public.retail_mis_records r join public.reliance_retail_store_master s on s.id=r.retail_store_id where r.id=(e->>'record_id')::uuid),true) then raise exception using errcode='42501',message='Scoped editor required';end if;
 update public.retail_mis_evidence set status='retired' where id=p_evidence;
 insert into public.retail_mis_audit(actor_id,action,target_id,reason,before_value,after_value) values(p_actor,'EVIDENCE_RETIRED',p_evidence,p_reason,e,e||'{"status":"retired"}');return jsonb_build_object('retired',true);end;$function$;
CREATE OR REPLACE FUNCTION public.rpc_retail_mis_evidence_finalize(p_actor uuid, p_evidence uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$declare e jsonb;begin
 perform 1 from public.retail_mis_records where id=(select record_id from public.retail_mis_evidence where id=p_evidence) for update;
 e:=public.rpc_retail_mis_evidence_object(p_actor,p_evidence,true);
 if not exists(select 1 from storage.objects o where o.bucket_id=e->>'bucket' and o.name=e->>'path' and (o.metadata->>'size')::bigint=(e->>'file_size')::bigint and o.metadata->>'mimetype'=e->>'mime_type') then raise exception using errcode='22023',message='Stored object size/type mismatch';end if;
 update public.retail_mis_evidence set status='uploaded' where id=p_evidence;
 insert into public.retail_mis_audit(actor_id,action,target_id,reason,before_value,after_value) values(p_actor,'EVIDENCE_FINALIZED',p_evidence,'Stored private object verified',e,e||'{"status":"uploaded"}');return jsonb_build_object('id',p_evidence,'status','uploaded');end;$function$;
