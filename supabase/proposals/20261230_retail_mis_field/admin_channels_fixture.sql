-- Extends the existing synthetic scope fixture only, no production rows.
ALTER TABLE public.profiles ADD COLUMN full_name text, ADD COLUMN display_name text,
 ADD COLUMN mobile text, ADD COLUMN email text, ADD COLUMN department text,
 ADD COLUMN state text, ADD COLUMN designation text, ADD COLUMN requires_password_change boolean,
 ADD COLUMN web_access_enabled boolean DEFAULT true;
ALTER TABLE public.retail_mis_assignments ADD PRIMARY KEY(profile_id),
 ADD COLUMN previous_profile jsonb, ADD COLUMN changed_by uuid, ADD COLUMN changed_at timestamptz;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE public.retail_mis_audit(actor_id uuid,action text,target_id uuid,reason text,before_value jsonb,after_value jsonb);
CREATE TABLE public.retail_central_mis_promotion_authorizations(profile_id uuid,auth_user_id uuid,employee_code text,
 prior_role text,expected_revision int,approved_by uuid,reason text,consumed_at timestamptz,expires_at timestamptz);
-- Test-only exact admin identity; production uses the existing real verifier.
CREATE FUNCTION public.retail_mis_super(p_actor uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT p_actor='00000000-0000-4000-8000-000000000090'::uuid
$$;
-- Live production definitions, catalog-only verified on 30 Dec 2026 (schema body, no rows).
-- Fingerprints: assign f5dabe00790396f1331315996c1c40b9;
-- assignments 6db4682cad082d848adc362c579845d0; save b8de038fc5ec0fbf0131c36594cb9ec2.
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
 return result-'previous_profile';end;$function$;

CREATE OR REPLACE FUNCTION public.rpc_retail_mis_assignments(p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$begin
 if not public.retail_mis_super(p_actor) then raise exception using errcode='42501',message='Super Admin required';end if;
 return coalesce((select jsonb_agg(to_jsonb(a)-'previous_profile' order by a.employee_code) from public.retail_mis_assignments a),'[]');end;$function$;

CREATE OR REPLACE FUNCTION public.rpc_retail_mis_user_save(p_actor uuid, p_target uuid, p_auth uuid, p_employee text, p_role text, p_states text[], p_reason text, p_expected integer, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare p public.profiles%rowtype;before_profile jsonb;begin
 if not public.retail_mis_super(p_actor) or p_actor=p_target then raise exception using errcode='42501',message='Exact Super Admin required; self assignment forbidden';end if;
 if p_patch is null or jsonb_typeof(p_patch)<>'object' or exists(select 1 from jsonb_object_keys(p_patch) k where k<>all(array['full_name','display_name','mobile','email','state','designation','department','business','role','requires_password_change','mobile_access_enabled','web_access_enabled','status','is_active'])) then raise exception 'Unsupported MIS profile edit';end if;
 select * into strict p from public.profiles where id=p_target for update;before_profile:=to_jsonb(p);
 if p.role in ('Admin','QPMS Admin','Developer','Super Admin') then raise exception using errcode='42501',message='Administration accounts cannot become MIS';end if;
 if p.role in ('MIS_HK','MIS_MEPC','MIS_OOS') and p.role<>p_role and exists(select 1 from public.retail_mis_assignments a where a.profile_id=p_target and a.role<>p.role) then raise exception 'Assignment/profile drift';end if;
 -- Assignment owns role/business/designation. Preserve credentials and identity columns.
 perform public.rpc_retail_mis_assign(p_actor,p_target,p_auth,p_employee,p_role,p_states,p_reason,p_expected);
 select * into p from jsonb_populate_record(null::public.profiles,(select to_jsonb(x) from public.profiles x where x.id=p_target)||(p_patch-'role'-'business'-'designation'-'state'));
 update public.profiles set full_name=p.full_name,display_name=p.display_name,mobile=p.mobile,email=p.email,department=p.department,requires_password_change=p.requires_password_change,mobile_access_enabled=p.mobile_access_enabled,web_access_enabled=p.web_access_enabled,status=p.status,is_active=p.is_active where id=p_target returning * into p;
 insert into public.retail_mis_audit(actor_id,action,target_id,reason,before_value,after_value) values(p_actor,'MIS_USER_EDIT',p_target,p_reason,before_profile,to_jsonb(p));
 return to_jsonb(p);
end;$function$;

CREATE OR REPLACE FUNCTION public.rpc_retail_mis_user_contract(p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$begin
 if not public.retail_mis_super(p_actor) then raise exception using errcode='42501',message='Exact Super Admin required';end if;
 return jsonb_build_object('roles',jsonb_build_object('MIS_HK','HK-MIS','MIS_MEPC','MEPC-MIS','MIS_OOS','OOS-MIS'),'states',jsonb_build_array('TN','KA','KL','TG','AP-1','AP-2'),'version',1);
end;$function$;
