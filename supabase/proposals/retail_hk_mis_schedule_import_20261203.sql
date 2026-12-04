-- REVIEW ONLY. Install after independent approval; do not run in production for testing.
-- Existing monthly plan RPC, validator, roles, assignments and other capabilities are untouched.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtextextended('hk-mis-cleaning-plan.v1',0));

CREATE OR REPLACE FUNCTION qpms_cleaning_plan.hk_mis_import_allowed(p_actor uuid,p_auth uuid,p_state text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,qpms_cleaning_plan AS $fn$
  select exists(
    select 1 from public.profiles p
    join public.retail_mis_assignments a on a.profile_id=p.id
      and a.auth_user_id=p.auth_user_id and a.employee_code=p.employee_code
    where p.id=p_actor and p.auth_user_id=p_auth and a.role='MIS_HK' and p.role='MIS_HK'
      and p.is_active is true and a.active is true and p.web_access_enabled is true
      and upper(btrim(coalesce(p.status,'')))='ACTIVE'
      and regexp_replace(upper(coalesce(p.business,'')),'[^A-Z]','','g') in ('RELIANCE','RELIANCERETAIL')
      and coalesce(to_jsonb(p)->>'is_demo','false')<>'true'
      and coalesce(to_jsonb(p)->'metadata'->>'is_demo','false')<>'true'
      and coalesce(to_jsonb(p)->>'read_only','false')<>'true'
      and coalesce(to_jsonb(p)->'metadata'->>'read_only','false')<>'true'
      and cardinality(a.states)>0 and array_position(a.states,null) is null
      and a.states <@ array['AP-1','AP-2','KA','KL','TG','TN','PY']::text[]
      and (p_state is null or (qpms_cleaning_plan.state(p_state)=any(a.states)
           and qpms_cleaning_plan.state(p_state) in ('AP-1','AP-2','KA','KL','TG','TN','PY')))
  );
$fn$;
REVOKE ALL ON FUNCTION qpms_cleaning_plan.hk_mis_import_allowed(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.rpc_retail_hk_mis_schedule_access_v1(p_actor uuid,p_auth uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,qpms_cleaning_plan AS $fn$
  select qpms_cleaning_plan.hk_mis_import_allowed(p_actor,p_auth,null);
$fn$;
REVOKE ALL ON FUNCTION public.rpc_retail_hk_mis_schedule_access_v1(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_hk_mis_schedule_access_v1(uuid,uuid) TO service_role;

-- Derive a dedicated HK lane from the exact reviewed canonical contract. No
-- caller-supplied SQL enters these replacements. Drift aborts the transaction.
-- Preserve canonical store resolution, date/duplicate
-- validation, transactional write fence, store locks, audit and receipts.
DO $derive$
DECLARE def text; deny_old text; deny_new text;
BEGIN
  SELECT replace(pg_get_functiondef(to_regprocedure('qpms_cleaning_plan.validate_row(uuid,jsonb)')),E'\r\n',E'\n') INTO def;
  IF md5(def) IS DISTINCT FROM '530d3f42e315dee1e479328586136ae5' THEN
    RAISE EXCEPTION 'HK schedule proposal requires the reviewed canonical row validator';
  END IF;
  def:=replace(def,'qpms_cleaning_plan.validate_row(p_actor uuid, p_row jsonb)',
                   'qpms_cleaning_plan.validate_hk_import_row(p_actor uuid, p_auth uuid, p_row jsonb)');
  def:=replace(def,'UNKNOWN_OR_AMBIGUOUS_STORE_CODE','UNKNOWN_OR_OUT_OF_SCOPE_STORE_CODE');
  deny_old:=$old$ if s.status<>'Active' then raise exception using errcode='22023',message='INACTIVE_STORE';end if;
 if not (public.retail_mis_cleaning_access(p_actor,(case when qpms_cleaning_plan.state(s.state)='PY' then 'TN' else s.state end),'edit') OR qpms_cleaning_plan.monthly_admin_access_v1(p_actor) OR qpms_cleaning_plan.state_writer_access(p_actor,s.state)) then raise exception using errcode='42501',message='STATE_SCOPE_DENIED';end if;
 if (case when qpms_cleaning_plan.state(p_row->>'STATE') in ('TN','PY') then 'TN' else qpms_cleaning_plan.state(p_row->>'STATE') end) is distinct from (case when qpms_cleaning_plan.state(s.state) in ('TN','PY') then 'TN' else qpms_cleaning_plan.state(s.state) end) then raise exception using errcode='22023',message='STATE_MISMATCH';end if;$old$;
  deny_new:=$new$ if not qpms_cleaning_plan.hk_mis_import_allowed(p_actor,p_auth,s.state) then raise exception using errcode='22023',message='UNKNOWN_OR_OUT_OF_SCOPE_STORE_CODE';end if;
 if s.status<>'Active' then raise exception using errcode='22023',message='INACTIVE_STORE';end if;
 if nullif(btrim(p_row->>'FO_EMPLOYEE_CODE'),'') is not null then raise exception using errcode='22023',message='HK_IMPORT_FO_ASSIGNMENT_NOT_AUTHORIZED';end if;
 if qpms_cleaning_plan.state(p_row->>'STATE') is distinct from qpms_cleaning_plan.state(s.state) then raise exception using errcode='22023',message='STATE_MISMATCH';end if;$new$;
  IF strpos(def,deny_old)=0 THEN RAISE EXCEPTION 'Canonical monthly validator scope block is unknown'; END IF;
  EXECUTE replace(def,deny_old,deny_new);
END $derive$;
REVOKE ALL ON FUNCTION qpms_cleaning_plan.validate_hk_import_row(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

DO $derive$
DECLARE def text; start_pos integer; row_pos integer; end_pos integer; body text; lock_pos text; fo_lock text;
BEGIN
  SELECT replace(pg_get_functiondef(to_regprocedure('public.rpc_retail_cleaning_plan_v1(uuid,uuid,text,jsonb)')),E'\r\n',E'\n') INTO def;
  IF md5(def) IS DISTINCT FROM '70b88ca2e51a15e9ee7627e4366f798a' THEN
    RAISE EXCEPTION 'HK schedule proposal requires the reviewed canonical monthly plan RPC';
  END IF;
  start_pos:=strpos(def,'declare row_value jsonb;');
  row_pos:=strpos(def,' if p_action in (''preview'',''import'') then');
  end_pos:=strpos(def,' -- Lock parent BEFORE checking drafts');
  IF start_pos=0 OR row_pos<=start_pos OR end_pos<=row_pos THEN RAISE EXCEPTION 'Canonical monthly import boundaries are unknown'; END IF;
  body:=substring(def from row_pos for end_pos-row_pos);
  IF strpos(body,'qpms_cleaning_plan.validate_row(p_actor,row_value)')=0
     OR strpos(body,'   if found then')=0 THEN
    RAISE EXCEPTION 'Canonical monthly import validation or receipt branch is unknown';
  END IF;
  body:=replace(body,'qpms_cleaning_plan.validate_row(p_actor,row_value)',
                     'qpms_cleaning_plan.validate_hk_import_row(p_actor,p_auth,row_value)');
  -- Idempotent retries remain possible, but replay must not disclose store IDs
  -- after a state grant is narrowed. Lock canonical stores on both paths.
  lock_pos:=$lock$   perform 1 from public.reliance_retail_store_master s where upper(btrim(s.store_code)) in (select upper(btrim(x->>'STORE_CODE')) from jsonb_array_elements(p_data->'rows') x) order by s.id for update;
$lock$;
  IF strpos(body,lock_pos)=0 THEN RAISE EXCEPTION 'Canonical monthly import store lock is unknown'; END IF;
  fo_lock:=$lock$   perform 1 from public.profiles f where upper(btrim(f.employee_code)) in (select upper(btrim(x->>'FO_EMPLOYEE_CODE')) from jsonb_array_elements(p_data->'rows') x) order by f.id for share;
$lock$;
  IF strpos(body,fo_lock)=0 THEN RAISE EXCEPTION 'Canonical monthly import FO lock is unknown'; END IF;
  body:=replace(replace(body,lock_pos,''),fo_lock,'');
  body:=replace(body,'   if found then',$replay$   if found then
    -- Check FOUND before the lock statement, which updates the PL/pgSQL flag.
    if exists(select 1 from jsonb_array_elements(p_data->'rows') x
      where not exists(select 1 from public.reliance_retail_store_master target
        where upper(btrim(target.store_code))=upper(btrim(x->>'STORE_CODE'))
        and qpms_cleaning_plan.hk_mis_import_allowed(p_actor,p_auth,target.state))) then
        raise exception using errcode='42501',message='Monthly import receipt scope denied';
    end if;
$replay$||lock_pos||$replay$
    if exists(select 1 from jsonb_array_elements(p_data->'rows') x
      where not exists(select 1 from public.reliance_retail_store_master target
        where upper(btrim(target.store_code))=upper(btrim(x->>'STORE_CODE'))
        and qpms_cleaning_plan.hk_mis_import_allowed(p_actor,p_auth,target.state))) then
        raise exception using errcode='42501',message='Monthly import receipt scope denied';
    end if;$replay$);
  body:=replace(body,'   -- Deterministic lock order prevents simultaneous imports/corrections changing validation.',$guard$   -- Don't take locks on a workbook rejected for unknown or out-of-scope stores.
   if exists(select 1 from jsonb_array_elements(p_data->'rows') x
     where not exists(select 1 from public.reliance_retail_store_master target
       where upper(btrim(target.store_code))=upper(btrim(x->>'STORE_CODE'))
       and qpms_cleaning_plan.hk_mis_import_allowed(p_actor,p_auth,target.state))) then
       raise exception using errcode='22023',message='Import rejected: unknown or out-of-scope store; no rows imported';
   end if;
$guard$||lock_pos);

  EXECUTE $definition$CREATE OR REPLACE FUNCTION public.rpc_retail_hk_mis_cleaning_plan_v1(
    p_actor uuid,p_auth uuid,p_action text,p_data jsonb DEFAULT '{}'::jsonb)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
  SET search_path=pg_catalog,public,qpms_cleaning_plan AS $function$
declare row_value jsonb; v jsonb; results jsonb:='[]'; issues jsonb; keys text[]:='{}'; key text;
 valid_count integer:=0; row_number integer:=1; request uuid; receipt jsonb; digest text;
 c public.client_deep_cleaning_schedules%rowtype;
begin
  if not coalesce(p_action in ('preview','import'),false) then
    raise exception using errcode='42501',message='Only HK monthly preview and import are authorized';
  end if;
  if not qpms_cleaning_plan.hk_mis_import_allowed(p_actor,p_auth,null) then
    raise exception using errcode='42501',message='Active assigned HK MIS required';
  end if;
  if p_action='import' then
    -- Serialize with the assignment workflow: same advisory key and the same
    -- profile-then-assignment lock order. A revoked grant cannot go on writing.
    perform qpms_release.assert_mutation();
    perform pg_advisory_xact_lock(hashtextextended('retail_mis_assignment:'||p_actor::text,0));
    perform 1 from public.profiles where id=p_actor for share;
    perform 1 from public.retail_mis_assignments where profile_id=p_actor for share;
    if not qpms_cleaning_plan.hk_mis_import_allowed(p_actor,p_auth,null) then
      raise exception using errcode='42501',message='HK MIS scope changed; retry after refreshing';
    end if;
  end if;
$definition$||body||E'\n raise exception using errcode=''42501'',message=''Unsupported HK plan action'';\nend $function$';
END $derive$;
REVOKE ALL ON FUNCTION public.rpc_retail_hk_mis_cleaning_plan_v1(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_hk_mis_cleaning_plan_v1(uuid,uuid,text,jsonb) TO service_role;
COMMIT;
