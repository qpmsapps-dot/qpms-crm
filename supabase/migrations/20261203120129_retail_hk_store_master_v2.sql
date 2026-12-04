-- HK-MIS Store Master only. No production records/assignments are rewritten.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $$begin
 if to_regprocedure('public.rpc_retail_unified_apply(uuid,uuid)') is null or to_regprocedure('public.rpc_retail_unified_decide(uuid,uuid,boolean,text)') is null or to_regprocedure('public.rpc_retail_mis_assign(uuid,uuid,uuid,text,text,text[],text,integer)') is null or to_regprocedure('public.retail_mis_allowed(uuid,text,text,boolean)') is null then raise exception 'Existing Unified and MIS prerequisites must be installed first';end if;
end $$;

-- Phase 3.1: scoped final authority; do not change retail_mis_super(), whose
-- verified delegated operators retain all other existing module permissions.
create function public.retail_hk_history_qpmsadmin_v2(p_actor uuid) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
 select exists(select 1 from public.profiles p where p.id=p_actor
 and p.id='d40c2b3f-87f1-4c34-8798-cf9b0d9ca784'::uuid
 and p.auth_user_id='79cd196c-c6f3-404a-b22a-d4683afefa3f'::uuid
 and p.employee_code='QPMSADMIN' and p.role in ('Admin','QPMS Admin')
 and p.is_active is true and upper(coalesce(p.status,'Active'))='ACTIVE'
 and p.web_access_enabled is true)
$$;
revoke all on function public.retail_hk_history_qpmsadmin_v2(uuid) from public,anon,authenticated,service_role;

-- A class-specific NULL is an explicit, effective-dated clear. Old combined
-- records retain their existing shape; do not rewrite the 842-row baseline.
alter table public.retail_attendance_aop_versions drop constraint retail_aop_class_values;
alter table public.retail_attendance_aop_versions add constraint retail_aop_class_values check (
 (aop_class is null and hk_count is not null and mepc_count is not null) or
 (aop_class is not null and ((aop_class='HK' and mepc_count is null) or (aop_class='MEPC' and hk_count is null)))
);

create function public.retail_hk_store_states_v2(p_actor uuid,p_auth uuid) returns text[]
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare scopes text[];
begin
 select a.states into scopes from public.retail_mis_assignments a join public.profiles p on p.id=a.profile_id
 where a.profile_id=p_actor and a.auth_user_id=p_auth and p.auth_user_id=p_auth
 and a.employee_code=p.employee_code and a.role='MIS_HK' and p.role=a.role
 and a.active and p.is_active and upper(coalesce(p.status,'Active'))='ACTIVE' and p.web_access_enabled is true;
 if scopes is null or cardinality(scopes)=0 or not scopes<@array['AP-1','AP-2','TN','PY','KA','KL','TG'] then
 raise exception using errcode='42501',message='Active explicitly assigned HK-MIS identity required';end if;
 return scopes;
end $$;

create function public.retail_hk_store_baseline_v2(p_store uuid) returns text
language sql stable security definer set search_path=pg_catalog,public as $$
 select md5(to_jsonb(s)::text||coalesce((select jsonb_agg(to_jsonb(a) order by a.id)::text from public.retail_attendance_aop_versions a where a.retail_store_id=s.id and a.superseded_at is null),'[]')) from public.reliance_retail_store_master s where s.id=p_store
$$;

-- Split only intersecting versions, retaining the other category, prefixes,
-- suffixes and provenance. Caller serializes through the existing AOP lock.
create function public.retail_hk_store_aop_revision_v2(p_store uuid,p_actor uuid,p_kind text,p_total numeric,p_from date,p_to date,p_batch uuid,p_ref text,p_components jsonb default '{}',p_calculation_ref text default 'Explicit authorized allocation; no inferred component sum',p_proposal uuid default null)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare old public.retail_attendance_aop_versions%rowtype; piece public.retail_attendance_aop_versions%rowtype; finish date:=p_to; next_start date; side text; cycle_anchor date;
begin
 if p_kind not in ('HK','MEPC') or p_from is null or (p_to is not null and p_to<p_from) or
 (p_total is not null and (p_total<0 or p_total>9999999999.9999 or p_total::text in ('NaN','Infinity','-Infinity') or round(p_total,4)<>p_total)) then raise exception 'Invalid AOP value or period';end if;
 select min(effective_from) into next_start from public.retail_attendance_aop_versions where retail_store_id=p_store and superseded_at is null and (aop_class is null or aop_class=p_kind) and effective_from>p_from;
 if next_start is not null and (finish is null or next_start<=finish) then finish:=next_start-1;end if;
 select mepc_cycle_anchor into cycle_anchor from public.retail_attendance_aop_versions where retail_store_id=p_store and superseded_at is null and (aop_class is null or aop_class='MEPC') and effective_from<=p_from and (effective_to is null or effective_to>=p_from) order by effective_from desc limit 1;
 for old in select * from public.retail_attendance_aop_versions where retail_store_id=p_store and superseded_at is null and (aop_class is null or aop_class=p_kind) and daterange(effective_from,effective_to,'[]')&&daterange(p_from,finish,'[]') order by effective_from for update loop
  update public.retail_attendance_aop_versions set superseded_at=clock_timestamp(),superseded_by_batch=p_batch where id=old.id;
  if old.aop_class is null then
   piece:=old;piece.id:=gen_random_uuid();piece.aop_class:=case when p_kind='HK' then 'MEPC' else 'HK' end;
   if p_kind='HK' then piece.hk_count:=null;else piece.mepc_count:=null;end if;
   piece.superseded_at:=null;piece.superseded_by_batch:=null;
   insert into public.retail_attendance_aop_versions select (piece).*;
  end if;
  foreach side in array array['prefix','suffix'] loop
   if (side='prefix' and old.effective_from<p_from) or (side='suffix' and finish is not null and (old.effective_to is null or old.effective_to>finish)) then
    piece:=old;piece.id:=gen_random_uuid();piece.aop_class:=p_kind;
    if p_kind='HK' then piece.mepc_count:=null;else piece.hk_count:=null;end if;
    piece.effective_from:=case when side='prefix' then old.effective_from else finish+1 end;
    piece.effective_to:=case when side='prefix' then p_from-1 else old.effective_to end;
    piece.superseded_at:=null;piece.superseded_by_batch:=null;
    piece.source_version:=case when side='suffix' and p_to is not null and p_from<date_trunc('month',(now() at time zone 'Asia/Kolkata')::date)::date then 'Restored allocation after approved historical correction of '||old.id else 'Preserved '||side||' of '||old.id end;
    insert into public.retail_attendance_aop_versions select (piece).*;
   end if;
  end loop;
 end loop;
 insert into public.retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,aop_class,effective_from,effective_to,source_version,batch_id,created_by,approval_ref,calculation_ref,components,proposal_id,mepc_cycle_anchor)
 values(p_store,case when p_kind='HK' then p_total end,case when p_kind='MEPC' then p_total end,p_kind,p_from,finish,p_ref,p_batch,p_actor,p_ref,p_calculation_ref,p_components,p_proposal,case when p_kind='MEPC' then cycle_anchor end);
end $$;

create function public.retail_hk_store_rows_v2(p_states text[]) returns setof jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object('id',s.id,'store_code',s.store_code,'store_name',s.store_name,'state',s.state,'city',s.city,'store_format',s.store_format,'status',s.status,
 'hk_aop',hk.hk_count,'mepc_aop',m.mepc_count,'hk_effective_from',hk.effective_from,'mepc_effective_from',m.effective_from,'has_aop_record',hk.id is not null or m.id is not null,
 'assigned_fo',s.assigned_fo_name_snapshot,'assigned_fo_code',s.assigned_fo_employee_code,'zone',z.zone_name,'gps_status',s.location_status,'updated_at',s.updated_at,'baseline',public.retail_hk_store_baseline_v2(s.id))
 from public.reliance_retail_store_master s left join public.reliance_retail_zones z on z.id=s.zone_id
 left join lateral (select a.* from public.retail_attendance_aop_versions a where a.retail_store_id=s.id and a.superseded_at is null and (a.aop_class is null or a.aop_class='HK') and a.effective_from<=(now() at time zone 'Asia/Kolkata')::date and (a.effective_to is null or a.effective_to>=(now() at time zone 'Asia/Kolkata')::date) order by a.effective_from desc limit 1) hk on true
 left join lateral (select a.* from public.retail_attendance_aop_versions a where a.retail_store_id=s.id and a.superseded_at is null and (a.aop_class is null or a.aop_class='MEPC') and a.effective_from<=(now() at time zone 'Asia/Kolkata')::date and (a.effective_to is null or a.effective_to>=(now() at time zone 'Asia/Kolkata')::date) order by a.effective_from desc limit 1) m on true
 where s.state=any(p_states)
$$;

create function public.rpc_retail_hk_store_master_v2(p_actor uuid,p_auth uuid,p_action text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare scopes text[]; selected text[]; today date:=(now() at time zone 'Asia/Kolkata')::date; d date; month_start date; s public.reliance_retail_store_master%rowtype; before_store jsonb; baseline text; request uuid; result jsonb; prior jsonb; rows_json jsonb; stats jsonb; regions jsonb; row_data jsonb; total integer; page_no integer; size integer:=50; code text; k text; amount numeric; batch uuid; aop_changed boolean:=false; fingerprint text; change_mode text; history jsonb; aop_history jsonb; detail jsonb; proposal uuid; proposal_status public.retail_provisional_proposals.status%type;
begin
 scopes:=public.retail_hk_store_states_v2(p_actor,p_auth); selected:=scopes;month_start:=date_trunc('month',today)::date;
 if jsonb_typeof(p_data)<>'object' then raise exception 'Object request required';end if;
 if p_action in ('list','export') then
  if coalesce(p_data->>'state','')<>'' then
   selected:=case p_data->>'state' when 'AP' then array['AP-1','AP-2'] when 'TN-PY' then array['TN','PY'] else array[case p_data->>'state' when 'KN' then 'KA' when 'TS' then 'TG' else p_data->>'state' end] end;
   if not selected<@scopes then raise exception using errcode='42501',message='Region outside your explicit assignment';end if;
  end if;
  if coalesce(p_data->>'status','') not in ('','Active','Inactive') or coalesce(p_data->>'aop','') not in ('','missing','no-record','hk-null','mepc-null','both-null','configured') then raise exception 'Invalid Store Master filter';end if;
  page_no:=greatest(1,coalesce(nullif(p_data->>'page','')::integer,1));
  with matches as (select value r from public.retail_hk_store_rows_v2(selected) value where
   (coalesce(p_data->>'q','')='' or strpos(lower((value->>'store_code')||' '||(value->>'store_name')),lower(p_data->>'q'))>0)
   and (coalesce(p_data->>'format','')='' or value->>'store_format'=p_data->>'format')
   and (coalesce(p_data->>'status','')='' or value->>'status'=p_data->>'status')
   and case coalesce(p_data->>'aop','') when 'missing' then value->>'hk_aop' is null or value->>'mepc_aop' is null when 'no-record' then not (value->>'has_aop_record')::boolean when 'hk-null' then value->>'hk_aop' is null when 'mepc-null' then value->>'mepc_aop' is null when 'both-null' then value->>'hk_aop' is null and value->>'mepc_aop' is null when 'configured' then value->>'hk_aop' is not null and value->>'mepc_aop' is not null else true end),
  regional as (select r->>'state' state,count(*) stores,sum((r->>'hk_aop')::numeric) filter(where r->>'status'='Active') hk_aop,sum((r->>'mepc_aop')::numeric) filter(where r->>'status'='Active') mepc_aop,count(*) filter(where r->>'hk_aop' is null or r->>'mepc_aop' is null) pending from matches group by 1)
  select (select count(*) from matches),
   (select coalesce(jsonb_agg(r order by r->>'store_code'),'[]') from (select r from matches order by r->>'store_code' limit case when p_action='export' then 10000 else size end offset case when p_action='export' then 0 else (page_no-1)*size end) p),
   (select jsonb_build_object('total',count(*),'active',count(*) filter(where r->>'status'='Active'),'inactive',count(*) filter(where r->>'status'='Inactive'),'hk_aop',sum((r->>'hk_aop')::numeric) filter(where r->>'status'='Active'),'mepc_aop',sum((r->>'mepc_aop')::numeric) filter(where r->>'status'='Active'),'pending',count(*) filter(where r->>'hk_aop' is null or r->>'mepc_aop' is null),'no_record',count(*) filter(where not (r->>'has_aop_record')::boolean),'hk_null',count(*) filter(where r->>'hk_aop' is null),'mepc_null',count(*) filter(where r->>'mepc_aop' is null),'both_null',count(*) filter(where r->>'hk_aop' is null and r->>'mepc_aop' is null)) from matches),
   (select coalesce(jsonb_agg(to_jsonb(regional) order by state),'[]') from regional)
  into total,rows_json,stats,regions;
  if p_action='export' and total>10000 then raise exception 'Export exceeds safe bound; narrow the filters';end if;
  return jsonb_build_object('rows',rows_json,'total',total,'page',page_no,'page_size',size,'summary',stats,'regions',regions,'states',scopes,'business_date',today,'formats',(select coalesce(jsonb_agg(distinct store_format order by store_format) filter(where store_format is not null),'[]') from public.reliance_retail_store_master where state=any(scopes)));
 end if;
 if p_action not in ('details','save','history-proposal') then raise exception 'Unsupported operation';end if;
 if p_action='save' then
  if exists(select 1 from jsonb_object_keys(p_data) key where key not in ('id','baseline','request_id','store_code','store_name','state','store_format','city','hk_aop','mepc_aop','effective_from','reason','confirm_backdate','mode')) then raise exception 'Unsupported editable field';end if;
  request:=(p_data->>'request_id')::uuid;if request is null then raise exception 'Request ID required';end if;
  fingerprint:=md5(p_data::text);
  perform pg_advisory_xact_lock(hashtextextended('hk-store-request:'||request,0));
  select after_state into prior from public.reliance_retail_management_audit where action='HK_STORE_SAVE' and after_state->>'request_id'=request::text;
  if found then
   if not coalesce(prior->'receipt'->'store'->>'state'=any(scopes),false) then raise exception using errcode='42501',message='Receipt outside current assigned regions';end if;
   if prior->>'input_hash'<>fingerprint or prior->>'actor_id'<>p_actor::text then raise exception using errcode='40001',message='Submission ID belongs to a different request';end if;return prior->'receipt';end if;
 end if;
 if p_action in ('save','history-proposal') then
  perform pg_advisory_xact_lock(hashtextextended('retail_unified_ownership',0));
  perform pg_advisory_xact_lock(hashtextextended('retail_uploaded_attendance',0));
 end if;
 if coalesce(p_data->>'id','')<>'' then
  if p_action='details' then
   select * into s from public.reliance_retail_store_master where id=(p_data->>'id')::uuid and state=any(scopes);
  else
   select * into s from public.reliance_retail_store_master where id=(p_data->>'id')::uuid and state=any(scopes) for update;
  end if;
  if not found then raise exception using errcode='42501',message='Store unavailable in authorized scope';end if;
  baseline:=public.retail_hk_store_baseline_v2(s.id);before_store:=to_jsonb(s);
  select value into prior from public.retail_hk_store_rows_v2(scopes) value where value->>'id'=s.id::text;
 elsif p_action<>'save' or p_data->>'mode'<>'create' then raise exception 'Store ID required';end if;
 if p_action='details' then
  select value into detail from public.retail_hk_store_rows_v2(scopes) value where value->>'id'=s.id::text;
  select coalesce(jsonb_agg(jsonb_build_object('class',a.aop_class,'hk_aop',a.hk_count,'mepc_aop',a.mepc_count,'effective_from',a.effective_from,'effective_to',a.effective_to,'superseded_at',a.superseded_at,'created_at',a.created_at,'actor',(select full_name from public.profiles where id=a.created_by)) order by a.effective_from desc,a.created_at desc),'[]') into aop_history from public.retail_attendance_aop_versions a where a.retail_store_id=s.id;
  select coalesce(jsonb_agg(jsonb_build_object(
   'action',case when e.action='HK_STORE_SAVE' then e.after_state->>'mode' else e.action end,
   'actor',p.full_name,'role',e.after_state->>'actor_role','timestamp',e.created_at,'reason',coalesce(e.after_state->>'reason',e.after_state->'changes'->>'mis_remarks'),
   'before',case when e.action='HK_STORE_SAVE' then e.before_state when e.before_state is null then null else jsonb_build_object('store_name',coalesce(e.before_state->'store'->'store_name',e.before_state->'store_name'),'city',coalesce(e.before_state->'store'->'city',e.before_state->'city'),'store_format',coalesce(e.before_state->'store'->'store_format',e.before_state->'store_format'),'status',coalesce(e.before_state->'store'->'status',e.before_state->'status')) end,
   'after',case when e.action='HK_STORE_SAVE' then e.after_state->'receipt' else jsonb_build_object('store',jsonb_build_object('store_name',coalesce(e.after_state->'changes'->'store_name',e.after_state->'store_name'),'city',coalesce(e.after_state->'changes'->'city',e.after_state->'city'),'status',coalesce(e.after_state->'changes'->'operating_status',e.after_state->'status'),'hk_aop',case when e.after_state->>'kind'='HK' then e.after_state->'changes'->'total' end,'mepc_aop',case when e.after_state->>'kind'='MEPC' then e.after_state->'changes'->'total' end)) end
  ) order by e.created_at desc),'[]') into history from public.reliance_retail_management_audit e left join public.profiles p on p.id=e.actor_profile_id
  where (e.entity_id=s.id and e.action in ('HK_STORE_SAVE','STORE_CREATED','STORE_UPDATED','MANPOWER_BUDGET_SAVED')) or (e.action='UNIFIED_APPLY' and e.after_state->>'store_id'=s.id::text);
  return detail||jsonb_build_object('created_at',s.created_at,'current_responsible_fo',(select full_name from public.profiles where id=(public.retail_unified_owner(s.id,now())->>'fo_profile_id')::uuid),'gps_verified',s.metadata->'gps_verified','latitude',s.latitude,'longitude',s.longitude,'gps_accuracy',s.gps_accuracy,'assigned_fo_contact',s.assigned_fo_phone_snapshot,'supervisor',coalesce(s.metadata->>'supervisor_name',s.metadata->'supervisor'->>'name'),'afm',coalesce(s.metadata->>'afm_name',s.metadata->>'source_afm_name'),'vendor',s.metadata->>'source_hk_vendor','history',history,'aop_history',aop_history,'budgets',(select coalesce(jsonb_agg(jsonb_build_object('period',budget_period,'hk_budget',hk_budget,'mepc_budget',mepc_budget,'updated_at',updated_at)),'[]') from public.reliance_retail_store_manpower_budgets where retail_store_id=s.id));
 end if;
 if coalesce(length(btrim(p_data->>'reason')),0) not between 3 and 2000 then raise exception 'Reason required (3–2000 characters)';end if;
 if p_action='history-proposal' then
  d:=(p_data->>'effective_from')::date;
  if d is null or d>=month_start or p_data->>'kind' not in ('HK','MEPC') then raise exception 'Select a previous-month category correction';end if;

  request:=(p_data->>'request_id')::uuid;
  if request is null or not(p_data?'total') or jsonb_typeof(p_data->'total') not in ('number','null') or nullif(btrim(p_data->>'reference'),'') is null or nullif(btrim(p_data->>'calculation_ref'),'') is null then raise exception 'Request, explicit allocation, correction reference and calculation reference required';end if;
  amount:=(p_data->>'total')::numeric;
  if amount is not null and (amount<0 or amount>9999999999.9999 or round(amount,4)<>amount) then raise exception 'Invalid AOP precision or range';end if;
  fingerprint:=md5(p_data::text);
  select id,changes,status into proposal,prior,proposal_status from public.retail_provisional_proposals where proposed_by=p_actor and changes->>'request_id'=request::text and changes->>'authorization_policy'='HK_MIS_HISTORY_V2';
  if found then
   if prior->>'input_hash' is distinct from fingerprint then raise exception using errcode='40001',message='Submission ID belongs to a different request';end if;
   return jsonb_build_object('proposal_id',proposal,'status',proposal_status);
  end if;
  if p_data->>'baseline' is distinct from baseline then raise exception using errcode='40001',message='Store or AOP changed. Refresh before retrying';end if;
  -- Use the existing independent review record; never invent a checker.
  insert into public.retail_provisional_proposals(revision,kind,target_store,state,changes,reason,proposed_by,baseline)
  values(0,p_data->>'kind',s.id,s.state,jsonb_build_object('total',p_data->'total','components','{}'::jsonb,'effective_from',d,'effective_to',(date_trunc('month',d)+interval '1 month - 1 day')::date,'approval_ref',p_data->>'reference','calculation_ref',p_data->>'calculation_ref','authorization_policy','HK_MIS_HISTORY_V2','request_id',request,'input_hash',fingerprint),p_data->>'reason',p_actor,jsonb_build_object('store',to_jsonb(s),'aop',(select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from public.retail_attendance_aop_versions a where a.retail_store_id=s.id and a.superseded_at is null))) returning id into proposal;
  insert into public.reliance_retail_management_audit(action,entity_type,entity_id,actor_profile_id,after_state) values('UNIFIED_PROPOSE','proposal',proposal,p_actor,jsonb_build_object('state',s.state,'kind',p_data->>'kind','reason',p_data->>'reason','authorization_policy','HK_MIS_HISTORY_V2'));
  return jsonb_build_object('proposal_id',proposal,'status','PENDING','message','QPMSADMIN historical approval required');
 end if;
 change_mode:=p_data->>'mode';
 if change_mode not in ('create','edit','deactivate','reactivate') then raise exception 'Invalid action';end if;
 if s.id is not null and (p_data->>'baseline' is distinct from baseline) then raise exception using errcode='40001',message='Store or AOP changed. Refresh before retrying';end if;
 if p_data?'hk_aop' or p_data?'mepc_aop' then
  if change_mode not in ('create','edit') then raise exception 'Lifecycle actions cannot change AOP';end if;
  d:=coalesce(nullif(p_data->>'effective_from','')::date,today);
  if d<month_start or d>=(month_start+interval '1 month')::date then raise exception using errcode='42501',message='HK-MIS direct AOP changes must be in the current Kolkata month; earlier corrections require QPMSADMIN approval';end if;
  if d<today and coalesce((p_data->>'confirm_backdate')::boolean,false) is not true then raise exception 'Explicit confirmation required for an earlier current-month effective date';end if;
 end if;
 if change_mode='create' then
  if s.id is not null then raise exception 'Create cannot reuse an existing ID';end if;
  code:=upper(btrim(p_data->>'store_code'));
  if coalesce(length(code),0) not between 1 and 100 or coalesce(length(btrim(p_data->>'store_name')),0) not between 1 and 300 or not coalesce(p_data->>'state'=any(scopes),false) then raise exception using errcode='42501',message='Store Code, name and explicitly authorized canonical region required';end if;
  insert into public.reliance_retail_store_master(store_code,store_name,state,city,store_format,status,source_name,metadata)
  values(code,btrim(p_data->>'store_name'),p_data->>'state',nullif(btrim(p_data->>'city'),''),nullif(btrim(p_data->>'store_format'),''),'Active','HK-MIS authorized Store Master V2',jsonb_build_object('operational_model','IDENTITY_ONLY','approval_id',request,'source_sha256',encode(sha256(convert_to(p_data::text,'UTF8')),'hex'),'authorization','HK_MIS_DIRECT_STORE_MASTER_V2','authorized_by',p_actor,'authorization_receipt',request)) returning * into s;
 else
  if p_data?'store_code' or p_data?'state' then raise exception 'Store Code and geography are immutable in normal edits';end if;
  if change_mode='edit' then
   if p_data?'store_name' and coalesce(length(btrim(p_data->>'store_name')),0) not between 1 and 300 then raise exception 'Store name required';end if;
   if (s.store_name,s.city,s.store_format) is distinct from (case when p_data?'store_name' then btrim(p_data->>'store_name') else s.store_name end,case when p_data?'city' then nullif(btrim(p_data->>'city'),'') else s.city end,case when p_data?'store_format' then nullif(btrim(p_data->>'store_format'),'') else s.store_format end) then
    update public.reliance_retail_store_master set store_name=case when p_data?'store_name' then btrim(p_data->>'store_name') else store_name end,city=case when p_data?'city' then nullif(btrim(p_data->>'city'),'') else city end,store_format=case when p_data?'store_format' then nullif(btrim(p_data->>'store_format'),'') else store_format end,updated_at=clock_timestamp() where id=s.id returning * into s;
   end if;
  else
   if change_mode='deactivate' and s.status<>'Active' or change_mode='reactivate' and s.status<>'Inactive' then raise exception using errcode='40001',message='Store status changed; refresh before retrying';end if;
   update public.reliance_retail_store_master set status=case when change_mode='deactivate' then 'Inactive' else 'Active' end,updated_at=clock_timestamp() where id=s.id returning * into s;
  end if;
 end if;
 if p_data?'hk_aop' or p_data?'mepc_aop' then
  insert into public.retail_attendance_uploads(kind,filename,checksum,uploaded_by,total_rows,valid_rows,rejected_rows,status,validation_summary,payload,raw_source,committed_at)
  values('aop','Direct authorized Store Master allocation',request::text,p_actor,1,1,0,'committed',jsonb_build_object('authorization','HK_MIS_DIRECT','request',request),jsonb_build_array(p_data),jsonb_build_object('store_id',s.id,'reason',p_data->>'reason'),now()) returning id into batch;
  foreach k in array array['hk_aop','mepc_aop'] loop
   if p_data?k then
    if jsonb_typeof(p_data->k) not in ('number','null') then raise exception 'AOP must be a number or explicit NULL';end if;
    amount:=(p_data->>k)::numeric;
    perform public.retail_hk_store_aop_revision_v2(s.id,p_actor,case k when 'hk_aop' then 'HK' else 'MEPC' end,amount,d,null,batch,'Direct authorized HK-MIS action '||request);
    aop_changed:=true;
   end if;
  end loop;
 end if;
 if aop_changed then update public.reliance_retail_store_master set updated_at=clock_timestamp() where id=s.id returning * into s;end if;
 select value into row_data from public.retail_hk_store_rows_v2(scopes) value where value->>'id'=s.id::text;
 result:=jsonb_build_object('store',row_data,'store_id',s.id,'request_id',request,'saved_at',clock_timestamp(),'effective_from',d,'aop_changes',(select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(p_data) where key in ('hk_aop','mepc_aop')),'direct_authorized',true);
 if before_store is not null and before_store=to_jsonb(s) and not aop_changed then return result||jsonb_build_object('unchanged',true);end if;
 insert into public.reliance_retail_management_audit(id,action,entity_type,entity_id,actor_profile_id,before_state,after_state)
 values(request,'HK_STORE_SAVE','store',s.id,p_actor,case when before_store is null then null else jsonb_build_object('store_name',before_store->'store_name','city',before_store->'city','store_format',before_store->'store_format','status',before_store->'status','hk_aop',prior->'hk_aop','mepc_aop',prior->'mepc_aop') end,jsonb_build_object('store_id',s.id,'store_code',s.store_code,'state',s.state,'mode',change_mode,'actor_id',p_actor,'actor_role','MIS_HK','reason',p_data->>'reason','request_id',request,'input_hash',fingerprint,'receipt',result));
 return result;
end $$;

revoke all on function public.retail_hk_store_states_v2(uuid,uuid),public.retail_hk_store_baseline_v2(uuid),public.retail_hk_store_aop_revision_v2(uuid,uuid,text,numeric,date,date,uuid,text,jsonb,text,uuid),public.retail_hk_store_rows_v2(text[]),public.rpc_retail_hk_store_master_v2(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rpc_retail_hk_store_master_v2(uuid,uuid,text,jsonb) to service_role;

-- Keep existing non-HK roles unchanged; HK writes use only the scoped V2 RPC.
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

-- Extend the existing independent historical apply, retaining its non-AOP branches.
CREATE OR REPLACE FUNCTION public.rpc_retail_unified_apply(p_actor uuid, p_proposal uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare p public.retail_provisional_proposals%rowtype; c jsonb; s public.reliance_retail_store_master%rowtype; z public.reliance_retail_zones%rowtype; f public.profiles%rowtype; start_at timestamptz; end_at timestamptz; current_assignment public.reliance_retail_zone_fo_assignments%rowtype; previous_aop public.retail_attendance_aop_versions%rowtype; batch uuid; total numeric; receipt jsonb; zid uuid; dfrom date; dto date; historical_maker boolean;
begin
 -- This operational boundary retains the existing strict active Admin requirement.
 perform public.retail_store_import_admin(p_actor);
 perform pg_advisory_xact_lock(hashtextextended('retail_unified_ownership',0));
 perform pg_advisory_xact_lock(hashtextextended('retail_uploaded_attendance',0));
 select * into p from public.retail_provisional_proposals where id=p_proposal for update;
 if not found or p.status<>'APPROVED' or p.decided_by=p.proposed_by or p.decided_by is null then raise exception 'Independent approved proposal required'; end if;
 if p.changes->>'authorization_policy'='HK_MIS_HISTORY_V2' and (not public.retail_hk_history_qpmsadmin_v2(p_actor) or not public.retail_hk_history_qpmsadmin_v2(p.decided_by) or nullif(btrim(p.decision_reason),'') is null) then raise exception using errcode='42501',message='Historical HK-MIS correction requires recorded QPMSADMIN acceptance and application';end if;
 select e.after_state into receipt from public.reliance_retail_management_audit e where e.entity_id=p.id and e.action='UNIFIED_APPLY' limit 1;
 if found then return receipt; end if;
 c:=p.changes;
 if p.target_store is not null then select * into s from public.reliance_retail_store_master where id=p.target_store for update; if to_jsonb(s) is distinct from p.baseline->'store' then raise exception using errcode='40001',message='Canonical store changed; propose again'; end if; end if;
 if p.target_zone is not null then select * into z from public.reliance_retail_zones where id=p.target_zone for update; if to_jsonb(z) is distinct from p.baseline->'zone' then raise exception using errcode='40001',message='Zone changed; propose again'; end if; end if;
 if p.row_id is not null and exists(select 1 from public.retail_provisional_rows r join public.retail_provisional_files pf on pf.id=r.batch_id where r.id=p.row_id and (r.revision<>p.revision or pf.withdrawn_at is not null)) then raise exception using errcode='40001',message='Source changed or withdrawn'; end if;
 if p.kind='identity' then
  if p.target_store is null then raise exception 'New identities must use the existing source-bound identity approval/activation function; staging review is not activation'; end if;
  if exists(select 1 from jsonb_object_keys(c) k where k not in ('store_name','city','store_format','area','district','address','pincode','opening_date','closing_date','operating_status','mis_remarks')) then raise exception 'Unsupported identity fields; codes, geography and GPS require separate verified maintenance'; end if;
  if c ? 'store_name' and nullif(btrim(c->>'store_name'),'') is null then raise exception 'Blank name cannot erase verified identity'; end if;
  if c ? 'operating_status' and c->>'operating_status' not in ('Active','Inactive') then raise exception 'Explicit Active or Inactive required'; end if;
  update public.reliance_retail_store_master set store_name=coalesce(nullif(btrim(c->>'store_name'),''),store_name),city=coalesce(nullif(btrim(c->>'city'),''),city),store_format=coalesce(nullif(btrim(c->>'store_format'),''),store_format),status=coalesce(c->>'operating_status',status),metadata=metadata||jsonb_build_object('unified_details',coalesce(metadata->'unified_details','{}')||jsonb_strip_nulls(c),'unified_approval',p.id),updated_at=now() where id=s.id;
 elsif p.kind='zone' then
  if nullif(btrim(c->>'zone_name'),'') is null or c->>'status' not in ('Active','Inactive') then raise exception 'Zone name and explicit status required'; end if;
  if p.target_zone is null then
   if nullif(btrim(c->>'zone_code'),'') is null then raise exception 'Zone code required'; end if;
   insert into public.reliance_retail_zones(zone_code,zone_name,state,status,created_by_profile_id) values(c->>'zone_code',c->>'zone_name',p.state,c->>'status',p_actor) returning id into zid;
  else update public.reliance_retail_zones set zone_name=c->>'zone_name',status=c->>'status',updated_at=now() where id=z.id;zid:=z.id; end if;
 elsif p.kind in ('store_zone','zone_fo') then
  if p.kind='zone_fo' and (select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from public.reliance_retail_zone_fo_assignments a where a.zone_id=p.target_zone) is distinct from p.baseline->'zone_fo' then raise exception using errcode='40001',message='FO ownership changed since proposal'; end if;
  if p.kind='store_zone' and (select coalesce(jsonb_agg(to_jsonb(h) order by h.id),'[]') from public.reliance_retail_store_zone_history h where h.retail_store_id=p.target_store) is distinct from p.baseline->'store_zone' then raise exception using errcode='40001',message='Store Zone timeline changed since proposal'; end if;
  start_at:=case when c->>'effective_from'='ON_ACTIVATION' then clock_timestamp() else (c->>'effective_from')::timestamptz end;end_at:=nullif(c->>'effective_to','')::timestamptz;
  if start_at is null or start_at<clock_timestamp()-interval '1 minute' or (end_at is not null and end_at<=start_at) then raise exception 'Use a current/future nonempty interval; historical ownership cannot be rewritten'; end if;
  if p.kind='store_zone' then
   zid:=nullif(c->>'zone_id','')::uuid;
   if zid is not null and not exists(select 1 from public.reliance_retail_zones where id=zid and state=p.state and status='Active') then raise exception 'Active same-state zone required'; end if;
   if exists(select 1 from public.reliance_retail_store_zone_history where retail_store_id=s.id and changed_at>=start_at) then raise exception 'Future store mapping exists; review its timeline first'; end if;
   insert into public.reliance_retail_store_zone_history(retail_store_id,previous_zone_id,new_zone_id,changed_by_profile_id,changed_at,reason,metadata) values(s.id,(public.retail_unified_owner(s.id,start_at)->>'zone_id')::uuid,zid,p_actor,start_at,p.reason,jsonb_build_object('proposal_id',p.id));
   if end_at is not null then insert into public.reliance_retail_store_zone_history(retail_store_id,previous_zone_id,new_zone_id,changed_by_profile_id,changed_at,reason,metadata) values(s.id,zid,null,p_actor,end_at,'Approved interval ended',jsonb_build_object('proposal_id',p.id)); end if;
  else
   if nullif(c->>'fo_profile_id','') is not null then
    select * into f from public.profiles where id=(c->>'fo_profile_id')::uuid;
    if not found or f.is_active is not true or upper(coalesce(f.status,'Active'))<>'ACTIVE' or regexp_replace(upper(coalesce(f.business,'')),'[^A-Z0-9]','','g') not in ('RELIANCE','RELIANCERETAIL') or regexp_replace(upper(coalesce(f.role,'')),'[^A-Z0-9]','','g') not in ('FO','FIELDOFFICER') or (case when f.state in ('PY','TN') then 'TN' when f.state='KN' then 'KA' else f.state end)<>(case when p.state in ('TN','PY') then 'TN' else p.state end) then raise exception 'Verified active same-reporting-state QPMS FO required'; end if;
   end if;
   if exists(select 1 from public.reliance_retail_zone_fo_assignments where zone_id=z.id and effective_from>=start_at) then raise exception 'Future FO mapping exists; review its timeline first'; end if;
   select * into current_assignment from public.reliance_retail_zone_fo_assignments where zone_id=z.id and effective_to is null for update;
   if found then update public.reliance_retail_zone_fo_assignments set effective_to=start_at,status='Ended' where id=current_assignment.id; end if;
   if f.id is not null then insert into public.reliance_retail_zone_fo_assignments(zone_id,fo_profile_id,fo_employee_code,effective_from,effective_to,status,assigned_by_profile_id,metadata) values(z.id,f.id,f.employee_code,start_at,end_at,case when end_at is null then 'Active' else 'Ended' end,p_actor,jsonb_build_object('proposal_id',p.id)); end if;
  end if;
 elsif p.kind='DC_SCHEDULE' then
  if nullif(c->>'scheduled_date','') is null then raise exception 'Scheduled date required'; end if;
  insert into public.client_deep_cleaning_schedules(retail_store_id,scheduled_date,source_reference,created_by_profile_id,metadata)
  values(s.id,(c->>'scheduled_date')::date,p.id::text,p_actor,jsonb_build_object('proposal_id',p.id,'approval_ref',p.decision_reason));
 elsif p.kind in ('HK','MEPC') then
  if (select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from public.retail_attendance_aop_versions a where a.retail_store_id=s.id and a.superseded_at is null) is distinct from p.baseline->'aop' then raise exception using errcode='40001',message='Approved AOP changed; propose again'; end if;
  historical_maker:=coalesce(c->>'authorization_policy'='HK_MIS_HISTORY_V2',false) and exists(
   select 1 from public.reliance_retail_management_audit a
   where a.action='UNIFIED_PROPOSE' and a.entity_type='proposal' and a.entity_id=p.id and a.actor_profile_id=p.proposed_by
     and a.after_state->>'authorization_policy'='HK_MIS_HISTORY_V2');
  if nullif(btrim(c->>'approval_ref'),'') is null or nullif(btrim(c->>'calculation_ref'),'') is null or (jsonb_typeof(c->'total') is distinct from 'number' and not coalesce(
   jsonb_typeof(c->'total')='null' and historical_maker,false)) or jsonb_typeof(c->'components') is distinct from 'object' then raise exception 'Explicit total, components, calculation and approval evidence required'; end if;
  total:=(c->>'total')::numeric;if total<0 or total>9999999999.9999 or total::text in ('NaN','Infinity','-Infinity') or round(total,4)<>total then raise exception 'Nonnegative AOP up to four decimal places required'; end if;
  if exists(select 1 from jsonb_each(c->'components') v where jsonb_typeof(v.value) not in ('number','null') or (jsonb_typeof(v.value)='number' and (v.value::text::numeric<0 or round(v.value::text::numeric,4)<>v.value::text::numeric))) then raise exception 'Invalid components'; end if;
  if c->>'effective_from' is null or (nullif(c->>'effective_to','') is not null and (c->>'effective_to')::date<(c->>'effective_from')::date) then raise exception 'AOP effective dates required'; end if;
  insert into public.retail_attendance_uploads(kind,filename,checksum,uploaded_by,committed_at,date_from,date_to,total_rows,valid_rows,rejected_rows,status,validation_summary,payload,raw_source) values('aop','Unified approved '||p.kind,p.id::text,p_actor,now(),(c->>'effective_from')::date,nullif(c->>'effective_to','')::date,1,1,0,'committed',jsonb_build_object('proposal',p.id,'reviewer',p.decided_by,'approval_ref',c->>'approval_ref'),jsonb_build_array(c),jsonb_build_object('proposal',to_jsonb(p))) returning id into batch;
  dfrom:=(c->>'effective_from')::date;dto:=nullif(c->>'effective_to','')::date;
  if historical_maker then
   perform public.retail_hk_store_aop_revision_v2(s.id,p_actor,p.kind,total,dfrom,dto,batch,c->>'approval_ref',c->'components',c->>'calculation_ref',p.id);
  else
   -- Ordinary Unified approvals keep the installed exact-version replacement contract.
   if nullif(c->>'supersede_version_id','') is not null then
    select * into previous_aop from public.retail_attendance_aop_versions where id=(c->>'supersede_version_id')::uuid and retail_store_id=s.id and aop_class=p.kind and superseded_at is null for update;
    if not found or not(daterange(previous_aop.effective_from,previous_aop.effective_to,'[]') && daterange(dfrom,dto,'[]')) then raise exception 'Explicit overlapping same-class version required for replacement'; end if;
    update public.retail_attendance_aop_versions set superseded_at=now(),superseded_by_batch=batch where id=previous_aop.id;
    if previous_aop.effective_from<dfrom then insert into public.retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,aop_class,components,approval_ref,calculation_ref,proposal_id,effective_from,effective_to,source_version,batch_id,created_by,mepc_cycle_anchor)
    values(s.id,previous_aop.hk_count,previous_aop.mepc_count,previous_aop.aop_class,previous_aop.components,previous_aop.approval_ref,previous_aop.calculation_ref,previous_aop.proposal_id,previous_aop.effective_from,dfrom-1,'Preserved prefix of '||previous_aop.id,previous_aop.batch_id,p_actor,previous_aop.mepc_cycle_anchor);end if;
    if dto is not null and (previous_aop.effective_to is null or dto<previous_aop.effective_to) then insert into public.retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,aop_class,components,approval_ref,calculation_ref,proposal_id,effective_from,effective_to,source_version,batch_id,created_by,mepc_cycle_anchor)
    values(s.id,previous_aop.hk_count,previous_aop.mepc_count,previous_aop.aop_class,previous_aop.components,previous_aop.approval_ref,previous_aop.calculation_ref,previous_aop.proposal_id,dto+1,previous_aop.effective_to,'Preserved suffix of '||previous_aop.id,previous_aop.batch_id,p_actor,previous_aop.mepc_cycle_anchor);end if;
   end if;
   insert into public.retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,aop_class,components,approval_ref,calculation_ref,proposal_id,effective_from,effective_to,source_version,batch_id,created_by)
   values(s.id,case when p.kind='HK' then total end,case when p.kind='MEPC' then total end,p.kind,c->'components',c->>'approval_ref',c->>'calculation_ref',p.id,(c->>'effective_from')::date,nullif(c->>'effective_to','')::date,'Unified independently approved '||p.kind,batch,p_actor);
  end if;
 end if;
 receipt:=jsonb_build_object('state',p.state,'proposal_id',p.id,'kind',p.kind,'store_id',p.target_store,'zone_id',coalesce(zid,p.target_zone),'applied_at',now(),'changes',c);
 if c->>'authorization_policy'='HK_MIS_HISTORY_V2' then receipt:=receipt||jsonb_build_object('applied_by',p_actor,'applied_auth_user_id',(select auth_user_id from public.profiles where id=p_actor),'approved_by',p.decided_by,'approved_at',p.decided_at);end if;
 insert into public.reliance_retail_management_audit(action,entity_type,entity_id,actor_profile_id,before_state,after_state) values('UNIFIED_APPLY','proposal',p.id,p_actor,p.baseline,receipt);
 return receipt;
end; $function$;


-- The historical maker cannot route approval through a delegated checker.
CREATE OR REPLACE FUNCTION public.rpc_retail_unified_decide(p_actor uuid, p_proposal uuid, p_approve boolean, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare p public.retail_provisional_proposals%rowtype;
begin
 select * into p from public.retail_provisional_proposals where id=p_proposal for update;
 if not found or not public.retail_unified_access(p_actor,p.state,'review') then raise exception using errcode='42501',message='Authorized state reviewer required'; end if;
 if p.status<>'PENDING' or p_approve is null or coalesce(length(btrim(p_reason)),0) not between 3 and 2000 then raise exception 'Pending proposal and decision evidence required'; end if;
 if p.changes->>'authorization_policy'='HK_MIS_HISTORY_V2' and not public.retail_hk_history_qpmsadmin_v2(p_actor) then raise exception using errcode='42501',message='Historical HK-MIS corrections require QPMSADMIN review';end if;
 if p.proposed_by=p_actor then raise exception using errcode='42501',message='Self approval/rejection is prohibited'; end if;
 if p.kind='identity' and p.changes ? 'state' and not public.retail_unified_access(p_actor,p.changes->>'state','review') then raise exception using errcode='42501',message='Proposed geography is outside reviewer scope'; end if;
 if p.row_id is not null and exists(select 1 from public.retail_provisional_rows r join public.retail_provisional_files pf on pf.id=r.batch_id where r.id=p.row_id and (r.revision<>p.revision or pf.withdrawn_at is not null)) then raise exception using errcode='40001',message='Source changed or withdrawn'; end if;
 update public.retail_provisional_proposals set status=case when p_approve then 'APPROVED' else 'REJECTED' end,decided_by=p_actor,decided_at=now(),decision_reason=p_reason where id=p.id;
 if p_approve and p.kind='identity' and p.target_store is null and p.row_id is not null then
 update public.retail_provisional_rows set review=review||coalesce((select jsonb_object_agg(key,value) from jsonb_each(p.changes) where value not in ('null'::jsonb,'""'::jsonb)),'{}'),revision=revision+1,
 verification_status=case when nullif(p.changes->>'store_name','') is not null and p.changes->>'operating_status' in ('Active','Inactive') then 'VERIFIED' else 'PENDING_VERIFICATION' end where id=p.row_id;
 end if;
 insert into public.reliance_retail_management_audit(action,entity_type,entity_id,actor_profile_id,after_state) values('UNIFIED_REVIEW','proposal',p.id,p_actor,jsonb_build_object('state',p.state,'approved',p_approve,'evidence',p_reason)||case when p.changes->>'authorization_policy'='HK_MIS_HISTORY_V2' then jsonb_build_object('approver_auth_user_id',(select auth_user_id from public.profiles where id=p_actor),'approver_employee_code','QPMSADMIN') else '{}'::jsonb end);
 return p.id;
end; $function$;


-- Preserve the existing assignment administrator, identity, revision and audit
-- contract. Only HK assignments may explicitly include PY in this extension.
create or replace function public.rpc_retail_mis_assign(p_actor uuid,p_target uuid,p_auth uuid,p_employee text,p_role text,p_states text[],p_reason text,p_expected integer) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.profiles%rowtype;a public.retail_mis_assignments%rowtype;prior jsonb;result jsonb;begin
 if not public.retail_mis_super(p_actor) or p_target=p_actor then raise exception using errcode='42501',message='Super Admin required; self assignment prohibited';end if;
 if p_reason is null or length(btrim(p_reason)) not between 3 and 2000 or (p_role is not null and p_role not in ('MIS_HK','MIS_MEPC','MIS_OOS')) then raise exception using errcode='22023',message='Role and audit reason required';end if;
 perform pg_advisory_xact_lock(hashtextextended('retail_mis_assignment:'||p_target::text,0));
 select * into p from public.profiles where id=p_target for update;
 if not found or p.auth_user_id is distinct from p_auth or p.employee_code is distinct from p_employee
 or not exists(select 1 from auth.users where id=p_auth) or (select count(*) from public.profiles where auth_user_id=p_auth)<>1 or (select count(*) from public.profiles where employee_code=p_employee)<>1 then raise exception using errcode='42501',message='Exact unique active profile/auth/employee identity required';end if;
 if p.role in ('Admin','QPMS Admin','Developer','Super Admin') then raise exception using errcode='42501',message='Do not replace an administration account';end if;
 select * into a from public.retail_mis_assignments where profile_id=p_target for update;
 if a.profile_id is not null and (a.auth_user_id is distinct from p_auth or a.employee_code is distinct from p_employee) then raise exception using errcode='40001',message='Assignment identity changed; independent reconciliation required';end if;
 if coalesce(a.revision,0) is distinct from p_expected then raise exception using errcode='40001',message='Assignment changed; refresh';end if;
 prior:=jsonb_build_object('assignment',to_jsonb(a),'profile',jsonb_build_object('role',p.role,'business',p.business,'designation',p.designation,'employee_code',p.employee_code,'auth_user_id',p.auth_user_id));
 if p_role is null then
  if a.profile_id is null or p.role<>a.role then raise exception using errcode='40001',message='Assignment/profile drift';end if;
  update public.profiles set role=a.previous_profile->>'role',business=a.previous_profile->>'business',designation=a.previous_profile->>'designation' where id=p_target;
  update public.retail_mis_assignments set active=false,revision=revision+1,changed_by=p_actor,changed_at=clock_timestamp() where profile_id=p_target returning to_jsonb(retail_mis_assignments) into result;
 else
  if p_states is null or (p_role='CENTRAL_MIS' and cardinality(p_states)<>0) or (p_role<>'CENTRAL_MIS' and cardinality(p_states)=0) or not(p_states <@ array['AP-1','AP-2','KA','KL','TG','TN']::text[] or (p_role='MIS_HK' and p_states <@ array['AP-1','AP-2','KA','KL','TG','TN','PY']::text[])) or array_position(p_states,null) is not null then raise exception using errcode='22023',message='Explicit geographic states required; AP and wildcard are forbidden';end if;
  insert into public.retail_mis_assignments(profile_id,auth_user_id,employee_code,role,states,previous_profile,changed_by,revision)
  values(p_target,p_auth,p_employee,p_role,array(select distinct unnest(p_states) order by 1),coalesce(a.previous_profile,jsonb_build_object('role',p.role,'business',p.business,'designation',p.designation)),p_actor,coalesce(a.revision,0)+1)
  on conflict(profile_id) do update set role=excluded.role,states=excluded.states,active=true,revision=excluded.revision,changed_by=p_actor,changed_at=clock_timestamp() returning to_jsonb(retail_mis_assignments) into result;
  update public.profiles set role=p_role,business='Reliance Retail',designation=case p_role when 'CENTRAL_MIS' then 'Central MIS' when 'MIS_HK' then 'HK-MIS' when 'MIS_MEPC' then 'MEPC-MIS' else 'OOS-MIS' end where id=p_target;
 end if;
 insert into public.retail_mis_audit(actor_id,action,target_id,reason,before_value,after_value) values(p_actor,'ROLE_STATE_ASSIGNMENT',p_target,p_reason,prior,result||jsonb_build_object('role_label',case p_role when 'MIS_HK' then 'HK-MIS' when 'MIS_MEPC' then 'MEPC-MIS' when 'MIS_OOS' then 'OOS-MIS' end));
 return result-'previous_profile';end;$$;
commit;
