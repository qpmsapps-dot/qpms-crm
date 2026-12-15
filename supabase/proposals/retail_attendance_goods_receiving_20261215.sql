-- Keep HK as the authorization and AOP class. Goods Receiving is only a reporting subclass.
-- No data backfill is performed by this proposal.
begin;
alter table public.retail_employee_daily_attendance add column attendance_subclass text;
alter table public.retail_employee_daily_attendance add constraint retail_attendance_goods_receiving_is_hk
  check (attendance_subclass is null or (attendance_subclass='GOODS_RECEIVING' and class='HK' and attendance_date>=date '2026-12-01'));

CREATE OR REPLACE FUNCTION public.rpc_commit_retail_attendance_upload(p_batch uuid, p_actor uuid, p_replace boolean DEFAULT false, p_reason text DEFAULT NULL::text, p_preview_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare b public.retail_attendance_uploads%rowtype; current_ids jsonb; p public.profiles%rowtype;
begin
  select * into p from public.profiles where id = p_actor;
  if not found or p.is_active is not true or not exists(select 1 from unnest(array[p.role,p.designation,p.department]) r
    where regexp_replace(upper(coalesce(r,'')),'[^A-Z0-9]+','','g') in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','MD','COO')) then
    raise exception using errcode='42501',message='Administrative upload authorization required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('retail_uploaded_attendance',0));
  select * into b from public.retail_attendance_uploads where id = p_batch for update;
  if not found or b.uploaded_by <> p_actor then raise exception using errcode='42501',message='Upload owner mismatch'; end if;
  if b.status = 'committed' then return b.id; end if;
  if p_preview_key is distinct from b.validation_summary ->> 'preview_key' then raise exception using errcode='40001',message='Preview changed; review it again'; end if;
  if b.valid_rows = 0 then raise exception 'Resolve upload validation errors first'; end if;
  if b.kind = 'attendance' then
    select coalesce(jsonb_agg(x.id::text order by x.id::text),'[]'::jsonb) into current_ids
      from public.retail_employee_daily_attendance x where x.superseded_at is null and exists(
        select 1 from jsonb_array_elements(b.payload) v where v->>'employee_code'=x.employee_code and (v->>'attendance_date')::date=x.attendance_date);
  else
    select coalesce(jsonb_agg(x.id::text order by x.id::text),'[]'::jsonb) into current_ids
      from public.retail_attendance_aop_versions x where x.superseded_at is null and exists(
        select 1 from jsonb_array_elements(b.payload) v where (v->>'retail_store_id')::uuid=x.retail_store_id
          and daterange(x.effective_from,x.effective_to,'[]') && daterange((v->>'effective_from')::date,(v->>'effective_to')::date,'[]'));
  end if;
  if current_ids <> b.expected_ids then raise exception using errcode='40001',message='Data changed since preview; upload again for a new preview'; end if;
  if jsonb_array_length(current_ids)>0 and (not p_replace or nullif(btrim(p_reason),'') is null) then raise exception 'Explicit correction confirmation and reason required'; end if;
  if b.kind = 'attendance' then
    update public.retail_employee_daily_attendance set superseded_at=now(),superseded_by_batch=b.id where id::text in(select jsonb_array_elements_text(current_ids));
    insert into public.retail_employee_daily_attendance(attendance_date,employee_code,employee_name,retail_store_id,store_code_snapshot,class,original_status,credit,batch_id,source_row,attendance_subclass)
      select (v->>'attendance_date')::date,v->>'employee_code',v->>'employee_name',(v->>'retail_store_id')::uuid,v->>'store_code',v->>'class',v->>'original_status',(v->>'credit')::numeric,b.id,(v->>'source_row')::integer,v->>'attendance_subclass'
      from jsonb_array_elements(b.payload) v;
  else
    -- Only exact-window corrections; do not silently erase/split historical periods.
    if exists(select 1 from public.retail_attendance_aop_versions x join jsonb_array_elements(b.payload) v on (v->>'retail_store_id')::uuid=x.retail_store_id
      and daterange(x.effective_from,x.effective_to,'[]') && daterange((v->>'effective_from')::date,(v->>'effective_to')::date,'[]')
      where x.id::text in(select jsonb_array_elements_text(current_ids))
        and (x.effective_from is distinct from (v->>'effective_from')::date or x.effective_to is distinct from (v->>'effective_to')::date)) then
      raise exception 'AOP correction must preserve the existing effective window';
    end if;
    update public.retail_attendance_aop_versions set superseded_at=now(),superseded_by_batch=b.id where id::text in(select jsonb_array_elements_text(current_ids));
    insert into public.retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,effective_from,effective_to,source_version,batch_id,created_by,mepc_cycle_anchor)
      select (v->>'retail_store_id')::uuid,(v->>'hk_count')::numeric,(v->>'mepc_count')::numeric,(v->>'effective_from')::date,(v->>'effective_to')::date,v->>'source_version',b.id,p_actor,(v->>'mepc_cycle_anchor')::date
      from jsonb_array_elements(b.payload) v;
  end if;
  update public.retail_attendance_uploads set status='committed',committed_at=now(),correction_reason=nullif(btrim(p_reason),'') where id=b.id;
  return b.id;
end; $function$;

CREATE OR REPLACE FUNCTION public.rpc_retail_attendance_report_source(p_store_ids uuid[], p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select jsonb_build_object(
    'attendance',coalesce((select jsonb_agg(g) from (
      select retail_store_id,attendance_date,class,sum(credit) as credit,coalesce(sum(credit) filter(where attendance_subclass='GOODS_RECEIVING'),0) as goods_receiving_actual
      from public.retail_employee_daily_attendance
      where superseded_at is null and retail_store_id=any(p_store_ids) and attendance_date between p_from and p_to
      group by retail_store_id,attendance_date,class
    ) g),'[]'::jsonb),
    'employee_counts',(select jsonb_build_object('unique_employees',count(distinct employee_code),'employee_days',count(distinct (employee_code,attendance_date)),
      'hk_employee_days',count(distinct (employee_code,attendance_date)) filter(where class='HK'),
      'mepc_employee_days',count(distinct (employee_code,attendance_date)) filter(where class='MEPC'))
      from public.retail_employee_daily_attendance where superseded_at is null and credit>0 and retail_store_id=any(p_store_ids) and attendance_date between p_from and p_to),
    'aop',coalesce((select jsonb_agg(a) from public.retail_attendance_aop_versions a
      where a.superseded_at is null and a.retail_store_id=any(p_store_ids)
        and a.effective_from<=p_to and (a.effective_to is null or a.effective_to>=p_from)),'[]'::jsonb),
    'latest_date',(select max(attendance_date) from public.retail_employee_daily_attendance
      where superseded_at is null and retail_store_id=any(p_store_ids))
  );
$function$;

CREATE OR REPLACE FUNCTION public.rpc_retail_mis_attendance_commit(p_batch uuid, p_actor uuid, p_replace boolean DEFAULT false, p_reason text DEFAULT NULL::text, p_preview_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare b public.retail_attendance_uploads%rowtype; current_ids uuid[]; p public.profiles%rowtype;
begin
  select * into p from public.profiles where id=p_actor;
  if not found or p.is_active is not true or not (public.retail_mis_allowed(p_actor,'attendance-hk',null,true)
    or public.retail_mis_allowed(p_actor,'attendance-mepc',null,true)) then
    raise exception using errcode='42501',message='Administrative upload authorization required';
  end if;
  -- Same lock as every existing attendance writer/trigger; fail fast rather
  -- than accumulating requests that outlive the browser's deadline.
  if not pg_try_advisory_xact_lock(hashtextextended('retail_uploaded_attendance',0)) then
    raise exception using errcode='55P03',message='Another attendance writer is active. Check batch status before retrying.';
  end if;
  select * into b from public.retail_attendance_uploads where id=p_batch for update nowait;
  if not found or b.uploaded_by<>p_actor then raise exception using errcode='42501',message='Upload owner mismatch';end if;
  if b.kind<>'attendance' then raise exception using errcode='42501',message='Attendance upload required';end if;

  -- Same canonical-code uniqueness and role/class/state predicates as installed.
  -- Group normalized Store Master codes once; evaluate the existing authorization
  -- helper once per distinct state/class, not once per employee row.
  if exists(
    with rows as materialized (
      select distinct * from jsonb_to_recordset(b.payload) as r(retail_store_id uuid,store_code text,class text)
    ), canonical_codes as materialized (
      select upper(btrim(store_code)) code,count(*) n from public.reliance_retail_store_master group by upper(btrim(store_code))
    ), scopes as materialized (
      select distinct s.state,r.class from rows r left join public.reliance_retail_store_master s on s.id=r.retail_store_id
    ), permissions as materialized (
      select state,class,public.retail_mis_allowed(p_actor,case when class='HK' then 'attendance-hk' when class='MEPC' then 'attendance-mepc' else '' end,state,true) allowed from scopes
    ) select 1 from rows r left join public.reliance_retail_store_master s on s.id=r.retail_store_id
      left join canonical_codes c on c.code=upper(btrim(s.store_code))
      left join permissions a on a.state=s.state and a.class=r.class
    where s.id is null or nullif(btrim(s.store_code),'') is null or c.n is distinct from 1::bigint
      or upper(btrim(r.store_code)) is distinct from upper(btrim(s.store_code)) or a.allowed is not true
  ) then raise exception using errcode='42501',message='Entire attendance upload must remain within assigned class/state';end if;

  with keys as materialized (
    select distinct employee_code,attendance_date from jsonb_to_recordset(b.payload) as r(employee_code text,attendance_date date)
  ) select coalesce(array_agg(x.id order by x.id::text),'{}'::uuid[]) into current_ids
    from public.retail_employee_daily_attendance x join keys k using(employee_code,attendance_date) where x.superseded_at is null;
  if exists(
    with scopes as materialized (
      select distinct x.class,s.state from public.retail_employee_daily_attendance x
      join unnest(current_ids) ids(id) on ids.id=x.id
      left join public.reliance_retail_store_master s on s.id=x.retail_store_id
    ) select 1 from scopes where state is null or not public.retail_mis_allowed(p_actor,case when class='HK' then 'attendance-hk' else 'attendance-mepc' end,state,true)
  ) then raise exception using errcode='42501',message='Cross-scope employee/day correction denied';end if;
  if b.status='committed' then return b.id;end if;
  if p_preview_key is distinct from b.validation_summary->>'preview_key' then raise exception using errcode='40001',message='Preview changed; review it again';end if;
  if b.valid_rows=0 or b.valid_rows<>jsonb_array_length(b.payload) then raise exception 'Resolve upload validation errors first';end if;
  if to_jsonb(current_ids)<>b.expected_ids then raise exception using errcode='40001',message='Data changed since preview; upload again for a new complete preview';end if;
  if cardinality(current_ids)>0 and (not p_replace or nullif(btrim(p_reason),'') is null) then raise exception 'Explicit correction confirmation and reason required';end if;

  -- UUID predicate retains the primary-key index. Existing row triggers still run
  -- for every change, including employee-day cap and evidence immutability checks.
  update public.retail_employee_daily_attendance a set superseded_at=now(),superseded_by_batch=b.id
    from unnest(current_ids) ids(id) where a.id=ids.id;
  insert into public.retail_employee_daily_attendance(attendance_date,employee_code,employee_name,retail_store_id,store_code_snapshot,class,original_status,credit,batch_id,source_row,attendance_subclass)
    select r.attendance_date,r.employee_code,r.employee_name,r.retail_store_id,r.store_code,r.class,r.original_status,r.credit,b.id,r.source_row,r.attendance_subclass
    from jsonb_to_recordset(b.payload) as r(attendance_date date,employee_code text,employee_name text,retail_store_id uuid,store_code text,class text,original_status text,credit numeric,source_row integer,attendance_subclass text);
  update public.retail_attendance_uploads set status='committed',committed_at=now(),correction_reason=nullif(btrim(p_reason),'') where id=b.id;
  return b.id;
end;$function$;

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
 if p_module<>'oos' then select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'store_code',s.store_code,'store_name',s.store_name,'state',s.state,'status',s.status) order by s.store_code),'[]') into stores from public.reliance_retail_store_master s where s.id=any(ids);end if;
 if p_module='stores' then rows:=stores;
 elsif p_module like 'attendance-%' then
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (select a.retail_store_id,a.attendance_date,a.class,sum(a.credit) credit,coalesce(sum(a.credit) filter(where a.attendance_subclass='GOODS_RECEIVING'),0) as goods_receiving_actual from public.retail_employee_daily_attendance a where a.retail_store_id=any(ids) and a.superseded_at is null and a.attendance_date between p_from and p_to and a.class=case when p_module='attendance-hk' then 'HK' else 'MEPC' end group by 1,2,3) x;
  select coalesce(jsonb_agg(jsonb_build_object('retail_store_id',a.retail_store_id,'hk_count',case when p_module='attendance-hk' then a.hk_count else null end,'mepc_count',case when p_module='attendance-mepc' then a.mepc_count else null end,'effective_from',a.effective_from,'effective_to',a.effective_to,'mepc_cycle_anchor',a.mepc_cycle_anchor,'aop_class',a.aop_class)),'[]') into aop from public.retail_attendance_aop_versions a where a.retail_store_id=any(ids) and a.superseded_at is null and a.effective_from<=p_to and (a.effective_to is null or a.effective_to>=p_from) and (a.aop_class is null or a.aop_class=case when p_module='attendance-hk' then 'HK' else 'MEPC' end);
 elsif p_module='maintenance' then select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from public.retail_maintenance_calls x where x.retail_store_id=any(ids) and x.completed_on between p_from and p_to;
 elsif p_module='thermography' then select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from public.retail_thermography_inspections x where x.retail_store_id=any(ids) and x.scheduled_date between p_from and p_to;
 elsif p_module='fault' then
  select coalesce(jsonb_agg(to_jsonb(t)-'raw_row'),'[]') into rows from public.fault_tracker_tickets t where t.is_active is true and (select count(*) from public.reliance_retail_store_master s where upper(btrim(s.store_code))=upper(btrim(t.store_code)))=1 and exists(select 1 from public.reliance_retail_store_master s where s.id=any(ids) and upper(btrim(s.store_code))=upper(btrim(t.store_code)) and s.status='Active');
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

revoke all on function public.rpc_commit_retail_attendance_upload(uuid,uuid,boolean,text,text),
  public.rpc_retail_attendance_report_source(uuid[],date,date),
  public.rpc_retail_mis_attendance_commit(uuid,uuid,boolean,text,text),
  public.rpc_retail_mis_report(uuid,text,date,date,text) from public,anon,authenticated;
grant execute on function public.rpc_commit_retail_attendance_upload(uuid,uuid,boolean,text,text),
  public.rpc_retail_attendance_report_source(uuid[],date,date),
  public.rpc_retail_mis_attendance_commit(uuid,uuid,boolean,text,text),
  public.rpc_retail_mis_report(uuid,text,date,date,text) to service_role;
commit;
