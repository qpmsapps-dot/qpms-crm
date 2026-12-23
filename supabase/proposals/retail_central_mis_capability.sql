-- Central MIS operational capability; preserves existing function ACLs and all records.
-- A Central MIS promotion requires a private, single-use authorized identity record.
BEGIN;
set local lock_timeout='5s';
set local statement_timeout='60s';
CREATE TABLE public.retail_central_mis_promotion_authorizations (
 profile_id uuid PRIMARY KEY, auth_user_id uuid NOT NULL, employee_code text NOT NULL,
 prior_role text NOT NULL CHECK (prior_role IN ('MIS_HK','MIS_MEPC','MIS_OOS')),
 expected_revision integer NOT NULL CHECK(expected_revision>=1), approved_by uuid NOT NULL,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 2000),
 expires_at timestamptz NOT NULL, consumed_at timestamptz
);
ALTER TABLE public.retail_central_mis_promotion_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retail_central_mis_promotion_authorizations FROM PUBLIC,anon,authenticated,service_role;
DO $guard$ BEGIN IF replace(pg_get_functiondef('public.retail_hk_store_states_v2(uuid, uuid)'::regprocedure),chr(13),'') IS DISTINCT FROM $expected$CREATE OR REPLACE FUNCTION public.retail_hk_store_states_v2(p_actor uuid, p_auth uuid)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare scopes text[];
begin
 select a.states into scopes from public.retail_mis_assignments a join public.profiles p on p.id=a.profile_id
 where a.profile_id=p_actor and a.auth_user_id=p_auth and p.auth_user_id=p_auth
 and a.employee_code=p.employee_code and a.role='MIS_HK' and p.role=a.role
 and a.active and p.is_active and upper(coalesce(p.status,'Active'))='ACTIVE' and p.web_access_enabled is true;
 if scopes is null or cardinality(scopes)=0 or not scopes<@array['AP-1','AP-2','TN','PY','KA','KL','TG'] then
 raise exception using errcode='42501',message='Active explicitly assigned HK-MIS identity required';end if;
 return scopes;
end $function$
$expected$ THEN RAISE EXCEPTION 'Unexpected live definition for retail_hk_store_states_v2; re-review before deployment'; END IF; END $guard$;
CREATE OR REPLACE FUNCTION public.retail_hk_store_states_v2(p_actor uuid, p_auth uuid)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare scopes text[];
begin
 select case when a.role='CENTRAL_MIS' then array['AP-1','AP-2','TN','PY','KA','KL','TG'] else a.states end into scopes from public.retail_mis_assignments a join public.profiles p on p.id=a.profile_id
 where a.profile_id=p_actor and a.auth_user_id=p_auth and p.auth_user_id=p_auth
 and a.employee_code=p.employee_code and a.role in ('MIS_HK','CENTRAL_MIS') and p.role=a.role
 and a.active and p.is_active and upper(coalesce(p.status,'Active'))='ACTIVE' and p.web_access_enabled is true;
 if scopes is null or cardinality(scopes)=0 or not scopes<@array['AP-1','AP-2','TN','PY','KA','KL','TG'] then
 raise exception using errcode='42501',message='Active explicitly assigned Retail MIS identity required';end if;
 return scopes;
end $function$
;
DO $guard$ BEGIN IF replace(pg_get_functiondef('public.rpc_fault_tracker_import(uuid, jsonb, text, text, jsonb)'::regprocedure),chr(13),'') IS DISTINCT FROM $expected$CREATE OR REPLACE FUNCTION public.rpc_fault_tracker_import(p_actor uuid, p_rows jsonb, p_file_name text, p_sheet_name text, p_metadata jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare p public.profiles%rowtype;b public.fault_tracker_import_batches%rowtype;n integer;
begin
 select * into p from public.profiles where id=p_actor;
 if not found or p.is_active is not true or upper(coalesce(p.status,'Active'))<>'ACTIVE' or regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g') not in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN') then raise exception using errcode='42501',message='Existing ticket manager required';end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 20000 then raise exception using errcode='22023',message='Invalid import rows';end if;
 perform pg_advisory_xact_lock(hashtextextended('fault-tracker-import:Reliance Retail IFMS',0));
 insert into public.fault_tracker_import_batches(uploaded_by_auth_user_id,uploaded_by_employee_code,uploaded_by_name,uploaded_by_role,source_name,original_file_name,sheet_name,ticket_count,metadata,imported_at)
 values(p.auth_user_id,p.employee_code,coalesce(p.full_name,p.display_name,p.email),p.role,'Reliance Retail IFMS',p_file_name,p_sheet_name,jsonb_array_length(p_rows),coalesce(p_metadata,'{}'),clock_timestamp()) returning * into b;
 insert into public.fault_tracker_tickets(import_batch_id,ticket_no,created_at_source,updated_at_source,store_code,store_name,city,state_code,state_label,category,category_group,stage,stage_group,ageing_days,ageing_bucket,supervisor_name,supervisor_employee_code,supervisor_mobile,supervisor_email,vendor_name,vendor_code,remarks,raw_row,metadata,is_active)
 select b.id,r.ticket_no,r.created_at_source,r.updated_at_source,r.store_code,r.store_name,r.city,r.state_code,r.state_label,r.category,r.category_group,r.stage,r.stage_group,r.ageing_days,r.ageing_bucket,r.supervisor_name,r.supervisor_employee_code,r.supervisor_mobile,r.supervisor_email,r.vendor_name,r.vendor_code,r.remarks,coalesce(r.raw_row,'{}'),coalesce(r.metadata,'{}'),coalesce(r.is_active,true)
 from jsonb_populate_recordset(null::public.fault_tracker_tickets,p_rows) r;
 get diagnostics n=row_count;
 if n<>b.ticket_count then raise exception 'Incomplete import';end if;
 return to_jsonb(b);
end $function$
$expected$ THEN RAISE EXCEPTION 'Unexpected live definition for rpc_fault_tracker_import; re-review before deployment'; END IF; END $guard$;
CREATE OR REPLACE FUNCTION public.rpc_fault_tracker_import(p_actor uuid, p_rows jsonb, p_file_name text, p_sheet_name text, p_metadata jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare p public.profiles%rowtype;b public.fault_tracker_import_batches%rowtype;n integer;
begin
 select * into p from public.profiles where id=p_actor;
 if not found or p.is_active is not true or upper(coalesce(p.status,'Active'))<>'ACTIVE' or (regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g') not in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN') and not (p.role='CENTRAL_MIS' and p.business='Reliance Retail' and p.web_access_enabled is true and public.retail_mis_allowed(p_actor,'fault',null,true))) then raise exception using errcode='42501',message='Existing ticket manager required';end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 20000 then raise exception using errcode='22023',message='Invalid import rows';end if;
 perform pg_advisory_xact_lock(hashtextextended('fault-tracker-import:Reliance Retail IFMS',0));
 insert into public.fault_tracker_import_batches(uploaded_by_auth_user_id,uploaded_by_employee_code,uploaded_by_name,uploaded_by_role,source_name,original_file_name,sheet_name,ticket_count,metadata,imported_at)
 values(p.auth_user_id,p.employee_code,coalesce(p.full_name,p.display_name,p.email),p.role,'Reliance Retail IFMS',p_file_name,p_sheet_name,jsonb_array_length(p_rows),coalesce(p_metadata,'{}'),clock_timestamp()) returning * into b;
 insert into public.fault_tracker_tickets(import_batch_id,ticket_no,created_at_source,updated_at_source,store_code,store_name,city,state_code,state_label,category,category_group,stage,stage_group,ageing_days,ageing_bucket,supervisor_name,supervisor_employee_code,supervisor_mobile,supervisor_email,vendor_name,vendor_code,remarks,raw_row,metadata,is_active)
 select b.id,r.ticket_no,r.created_at_source,r.updated_at_source,r.store_code,r.store_name,r.city,r.state_code,r.state_label,r.category,r.category_group,r.stage,r.stage_group,r.ageing_days,r.ageing_bucket,r.supervisor_name,r.supervisor_employee_code,r.supervisor_mobile,r.supervisor_email,r.vendor_name,r.vendor_code,r.remarks,coalesce(r.raw_row,'{}'),coalesce(r.metadata,'{}'),coalesce(r.is_active,true)
 from jsonb_populate_recordset(null::public.fault_tracker_tickets,p_rows) r;
 get diagnostics n=row_count;
 if n<>b.ticket_count then raise exception 'Incomplete import';end if;
 return to_jsonb(b);
end $function$
;
DO $guard$ BEGIN IF replace(pg_get_functiondef('public.rpc_retail_mis_assign(uuid, uuid, uuid, text, text, text[], text, integer)'::regprocedure),chr(13),'') IS DISTINCT FROM $expected$CREATE OR REPLACE FUNCTION public.rpc_retail_mis_assign(p_actor uuid, p_target uuid, p_auth uuid, p_employee text, p_role text, p_states text[], p_reason text, p_expected integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
 return result-'previous_profile';end;$function$
$expected$ THEN RAISE EXCEPTION 'Unexpected live definition for rpc_retail_mis_assign; re-review before deployment'; END IF; END $guard$;
CREATE OR REPLACE FUNCTION public.rpc_retail_mis_assign(p_actor uuid, p_target uuid, p_auth uuid, p_employee text, p_role text, p_states text[], p_reason text, p_expected integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare p public.profiles%rowtype;a public.retail_mis_assignments%rowtype;prior jsonb;result jsonb;begin
 if not public.retail_mis_super(p_actor) or p_target=p_actor then raise exception using errcode='42501',message='Super Admin required; self assignment prohibited';end if;
 if p_reason is null or length(btrim(p_reason)) not between 3 and 2000 or (p_role is not null and p_role not in ('MIS_HK','MIS_MEPC','MIS_OOS','CENTRAL_MIS')) then raise exception using errcode='22023',message='Role and audit reason required';end if;
 perform pg_advisory_xact_lock(hashtextextended('retail_mis_assignment:'||p_target::text,0));
 select * into p from public.profiles where id=p_target for update;
 if not found or p.auth_user_id is distinct from p_auth or p.employee_code is distinct from p_employee
 or not exists(select 1 from auth.users where id=p_auth) or (select count(*) from public.profiles where auth_user_id=p_auth)<>1 or (select count(*) from public.profiles where employee_code=p_employee)<>1 then raise exception using errcode='42501',message='Exact unique active profile/auth/employee identity required';end if;
 if p_role='CENTRAL_MIS' and (p.is_active is not true or p.web_access_enabled is not true or upper(coalesce(p.status,'Active'))<>'ACTIVE' or p.business<>'Reliance Retail') then raise exception using errcode='42501',message='Active verified Retail account required';end if;
 if p.role in ('Admin','QPMS Admin','Developer','Super Admin') then raise exception using errcode='42501',message='Do not replace an administration account';end if;
 select * into a from public.retail_mis_assignments where profile_id=p_target for update;
 if a.profile_id is not null and (a.auth_user_id is distinct from p_auth or a.employee_code is distinct from p_employee) then raise exception using errcode='40001',message='Assignment identity changed; independent reconciliation required';end if;
 if coalesce(a.revision,0) is distinct from p_expected then raise exception using errcode='40001',message='Assignment changed; refresh';end if;
 if p_role='CENTRAL_MIS' then
  UPDATE public.retail_central_mis_promotion_authorizations
  SET consumed_at=clock_timestamp()
  WHERE profile_id=p_target AND auth_user_id=p_auth AND employee_code=p_employee
   AND prior_role=p.role AND expected_revision=p_expected AND approved_by=p_actor
   AND reason=p_reason AND consumed_at IS NULL AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION USING errcode='42501',MESSAGE='Exact unconsumed Central MIS promotion authorization required';END IF;
 end if;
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
 insert into public.retail_mis_audit(actor_id,action,target_id,reason,before_value,after_value) values(p_actor,'ROLE_STATE_ASSIGNMENT',p_target,p_reason,prior,result||jsonb_build_object('role_label',case p_role when 'MIS_HK' then 'HK-MIS' when 'MIS_MEPC' then 'MEPC-MIS' when 'MIS_OOS' then 'OOS-MIS' when 'CENTRAL_MIS' then 'Central MIS' end));
 return result-'previous_profile';end;$function$
;
DO $guard$ BEGIN IF replace(pg_get_functiondef('public.thermo_report_access(uuid, text, text)'::regprocedure),chr(13),'') IS DISTINCT FROM $expected$CREATE OR REPLACE FUNCTION public.thermo_report_access(p_actor uuid, p_state text, p_mode text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN p_mode = 'super' THEN
      public.retail_mis_super(p_actor)

    WHEN p_mode = 'write' THEN
      public.retail_mis_super(p_actor)
      OR (
        EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id = p_actor
            AND p.role = 'MIS_MEPC'
            AND regexp_replace(
              upper(coalesce(p.business, '')),
              '[^A-Z0-9]', '', 'g'
            ) IN ('RELIANCE', 'RELIANCERETAIL')
        )
        AND public.retail_mis_allowed(
          p_actor, 'thermography', p_state, true
        )
      )

    ELSE
      public.retail_mis_super(p_actor)
      OR (
        EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id = p_actor
            AND regexp_replace(
              upper(coalesce(p.business, '')),
              '[^A-Z0-9]', '', 'g'
            ) IN ('RELIANCE', 'RELIANCERETAIL')
        )
        AND public.retail_mis_allowed(
          p_actor, 'thermography', p_state, false
        )
      )
      OR public.retail_operations_access(
        p_actor, p_state, false
      )
  END;
$function$
$expected$ THEN RAISE EXCEPTION 'Unexpected live definition for thermo_report_access; re-review before deployment'; END IF; END $guard$;
CREATE OR REPLACE FUNCTION public.thermo_report_access(p_actor uuid, p_state text, p_mode text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN p_mode = 'super' THEN
      public.retail_mis_super(p_actor)

    WHEN p_mode = 'write' THEN
      public.retail_mis_super(p_actor)
      OR (
        EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id = p_actor
            AND p.role in ('MIS_MEPC','CENTRAL_MIS')
            AND regexp_replace(
              upper(coalesce(p.business, '')),
              '[^A-Z0-9]', '', 'g'
            ) IN ('RELIANCE', 'RELIANCERETAIL')
        )
        AND public.retail_mis_allowed(
          p_actor, 'thermography', p_state, true
        )
      )

    ELSE
      public.retail_mis_super(p_actor)
      OR (
        EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id = p_actor
            AND regexp_replace(
              upper(coalesce(p.business, '')),
              '[^A-Z0-9]', '', 'g'
            ) IN ('RELIANCE', 'RELIANCERETAIL')
        )
        AND public.retail_mis_allowed(
          p_actor, 'thermography', p_state, false
        )
      )
      OR public.retail_operations_access(
        p_actor, p_state, false
      )
  END;
$function$
;
COMMIT;
