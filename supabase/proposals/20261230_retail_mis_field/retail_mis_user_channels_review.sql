-- REVIEW ONLY; same existing myQPMS database. Install after the eight reviewed
-- field proposals, with control.enabled=false and zero entitlements. No seed,
-- no existing RPC replacement. Rollback drops only these three new functions.
BEGIN;
CREATE FUNCTION public.rpc_retail_mis_user_save_channels_v1(
 p_actor uuid,p_target uuid,p_auth uuid,p_employee text,p_role text,p_states text[],
 p_reason text,p_expected integer,p_patch jsonb,p_mobile_change boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p public.profiles%rowtype;
 a public.retail_mis_assignments%rowtype;
 next_a public.retail_mis_assignments%rowtype;
 ent retail_mis_field.entitlements%rowtype;
 saved jsonb; patch jsonb; same_scope boolean; keep_enabled boolean;
 changing boolean; ready boolean;
BEGIN
 IF NOT public.retail_mis_super(p_actor) OR p_actor=p_target THEN
  RAISE EXCEPTION 'Exact Super Admin required; self assignment forbidden' USING ERRCODE='42501';
 END IF;
 IF p_role NOT IN ('MIS_HK','MIS_MEPC','MIS_OOS') OR p_role IS NULL
 OR p_patch IS NULL OR jsonb_typeof(p_patch)<>'object'
 OR p_reason IS NULL OR length(btrim(p_reason))<3 THEN
  RAISE EXCEPTION 'Supported MIS role and audited editor required' USING ERRCODE='22023';
 END IF;
 -- Preserve the established transition/start-day and assignment locks. Never
 -- modify attendance, tracking logs, reimbursement or stored duty history.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('retail-mis-field:'||p_target::text,0));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('retail_mis_assignment:'||p_target::text,0));
 SELECT * INTO p FROM public.profiles WHERE id=p_target FOR UPDATE;
 IF NOT FOUND OR p.auth_user_id IS DISTINCT FROM p_auth
 OR p.employee_code IS DISTINCT FROM p_employee THEN
  RAISE EXCEPTION 'Verified exact profile identity required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO a FROM public.retail_mis_assignments WHERE profile_id=p_target FOR UPDATE;
 IF coalesce(a.revision,0) IS DISTINCT FROM p_expected THEN
  RAISE EXCEPTION 'Assignment changed; refresh' USING ERRCODE='40001';
 END IF;
 SELECT * INTO ent FROM retail_mis_field.entitlements WHERE profile_id=p_target FOR UPDATE;
 SELECT enabled INTO ready FROM retail_mis_field.control WHERE singleton;
 same_scope:=coalesce(a.active IS TRUE AND a.role=p_role AND a.auth_user_id=p_auth
   AND a.employee_code=p_employee AND ARRAY(SELECT DISTINCT unnest(a.states) ORDER BY 1)
      =ARRAY(SELECT DISTINCT unnest(p_states) ORDER BY 1),false);
 keep_enabled:=coalesce(same_scope AND ent.enabled IS TRUE AND ent.auth_user_id=p_auth
   AND ent.employee_code=p_employee AND ent.role=a.role AND ent.assignment_revision=a.revision
   AND p.mobile_access_enabled IS TRUE AND p.is_active IS TRUE
   AND upper(coalesce(p.status,''))='ACTIVE',false);

 -- Absence of explicit mobile intent is a web/profile edit, not an admission.
 -- Ignore legacy UI raw mobile flag for this operation. A scope/identity/status
 -- change invalidates a prior grant; it cannot silently re-enrol a user.
 patch:=p_patch-'mobile_access_enabled';
 IF p_mobile_change IS NOT NULL THEN
  patch:=patch||jsonb_build_object('mobile_access_enabled',p_mobile_change);
 END IF;
 IF p_mobile_change IS TRUE THEN
  IF ready IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'MIS mobile access is not yet available' USING ERRCODE='P0001';
  END IF;
  IF NOT coalesce((patch->>'is_active')::boolean,p.is_active,false)
  OR upper(coalesce(patch->>'status',p.status,''))<>'ACTIVE' THEN
   RAISE EXCEPTION 'Active employee required for mobile access' USING ERRCODE='42501';
  END IF;
  -- Do not re-bind a previously configured identity to another Auth ID.
  IF ent.profile_id IS NOT NULL AND (ent.auth_user_id IS DISTINCT FROM p_auth
  OR ent.employee_code IS DISTINCT FROM p_employee) THEN
   RAISE EXCEPTION 'Mobile identity changed; reconcile before granting' USING ERRCODE='40001';
  END IF;
 END IF;

 changing:=p_mobile_change IS NOT NULL AND (ent.profile_id IS NULL OR p_mobile_change IS DISTINCT FROM keep_enabled)
   OR (ent.enabled IS TRUE AND (
     NOT same_scope OR NOT coalesce((patch->>'is_active')::boolean,p.is_active,false)
     OR upper(coalesce(patch->>'status',p.status,''))<>'ACTIVE'
   ));
 -- Ordinary web-only edits on the same active mobile scope do not block
 -- ongoing duties. A new mobile enrolment or revocation requires clean duty.
 IF changing AND (
   EXISTS(SELECT 1 FROM public.fo_attendance f WHERE f.logout_time IS NULL
    AND lower(f.status)='active' AND (f.fo_user_id=p_employee OR f.employee_code=p_employee))
   OR EXISTS(SELECT 1 FROM qpms_mis_travel.days d WHERE d.profile_id=p_target AND d.ended_at IS NULL)
 ) THEN
  RAISE EXCEPTION 'Finish and sync the active duty before changing Mobile Access' USING ERRCODE='40001';
 END IF;

 saved:=public.rpc_retail_mis_user_save(p_actor,p_target,p_auth,p_employee,p_role,p_states,p_reason,p_expected,patch);
 SELECT * INTO next_a FROM public.retail_mis_assignments WHERE profile_id=p_target;
 IF NOT FOUND OR next_a.active IS NOT TRUE OR next_a.auth_user_id IS DISTINCT FROM p_auth
 OR next_a.employee_code IS DISTINCT FROM p_employee OR next_a.role IS DISTINCT FROM p_role THEN
  RAISE EXCEPTION 'Verified current assignment required' USING ERRCODE='42501';
 END IF;
 IF p_mobile_change IS TRUE THEN
  INSERT INTO retail_mis_field.entitlements(profile_id,auth_user_id,employee_code,role,assignment_revision,enabled,approval_reference)
  VALUES(p_target,p_auth,p_employee,next_a.role,next_a.revision,true,'User Management: '||btrim(p_reason))
  ON CONFLICT(profile_id) DO UPDATE SET role=excluded.role,assignment_revision=excluded.assignment_revision,
    enabled=true,approval_reference=excluded.approval_reference;
  IF NOT EXISTS(SELECT 1 FROM retail_mis_field.scope_for(p_target,p_auth)) THEN
   RAISE EXCEPTION 'Mobile role or state could not be verified' USING ERRCODE='42501';
  END IF;
 ELSIF p_mobile_change IS FALSE THEN
  -- Retain an explicit disabled row, even if no previous one existed.
  INSERT INTO retail_mis_field.entitlements(profile_id,auth_user_id,employee_code,role,assignment_revision,enabled,approval_reference)
  VALUES(p_target,p_auth,p_employee,next_a.role,next_a.revision,false,'User Management: '||btrim(p_reason))
  ON CONFLICT(profile_id) DO UPDATE SET enabled=false,approval_reference=excluded.approval_reference;
 ELSIF ent.profile_id IS NOT NULL THEN
  IF keep_enabled AND next_a.role=ent.role AND same_scope
   AND coalesce((saved->>'is_active')::boolean,false)
   AND upper(coalesce(saved->>'status',''))='ACTIVE' THEN
   -- Existing approved unchanged assignment; old user-save increments the
   -- revision on every edit, including web toggle. Carry this grant forward.
   UPDATE retail_mis_field.entitlements SET assignment_revision=next_a.revision WHERE profile_id=p_target;
  ELSE
   UPDATE retail_mis_field.entitlements SET enabled=false WHERE profile_id=p_target;
  END IF;
 END IF;
 IF p_mobile_change IS NOT NULL OR (ent.enabled IS TRUE AND NOT EXISTS(SELECT 1 FROM retail_mis_field.entitlements z WHERE z.profile_id=p_target AND z.enabled)) THEN
  INSERT INTO public.retail_mis_audit(actor_id,action,target_id,reason,before_value,after_value)
  SELECT p_actor,'MIS_MOBILE_ACCESS',p_target,p_reason,
   jsonb_build_object('configured',ent.profile_id IS NOT NULL,'enabled',coalesce(ent.enabled,false)),
   jsonb_build_object('configured',e.profile_id IS NOT NULL,'enabled',coalesce(e.enabled,false),'assignment_revision',next_a.revision)
  FROM (SELECT 1) x LEFT JOIN retail_mis_field.entitlements e ON e.profile_id=p_target;
 END IF;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.rpc_retail_mis_user_save_channels_v1(uuid,uuid,uuid,text,text,text[],text,integer,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_mis_user_save_channels_v1(uuid,uuid,uuid,text,text,text[],text,integer,jsonb,boolean) TO service_role;

CREATE FUNCTION public.rpc_retail_mis_assignments_channels_v1(p_actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(a.value||jsonb_build_object(
    'retail_mis_mobile_access_configured',e.profile_id IS NOT NULL,
    'retail_mis_mobile_access_enabled',coalesce(e.enabled AND e.auth_user_id=x.auth_user_id
       AND e.employee_code=x.employee_code AND e.role=x.role AND e.assignment_revision=x.revision
       AND x.active,false),
    'retail_mis_mobile_access_effective',EXISTS(SELECT 1 FROM retail_mis_field.scope_for(x.profile_id,x.auth_user_id)),
    'retail_mis_mobile_access_ready',coalesce((SELECT enabled FROM retail_mis_field.control WHERE singleton),false)
 ) ORDER BY x.employee_code),'[]'::jsonb)
 FROM jsonb_array_elements(public.rpc_retail_mis_assignments(p_actor)) a(value)
 JOIN public.retail_mis_assignments x ON x.profile_id=(a.value->>'profile_id')::uuid
 LEFT JOIN retail_mis_field.entitlements e ON e.profile_id=x.profile_id
$$;
REVOKE ALL ON FUNCTION public.rpc_retail_mis_assignments_channels_v1(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_mis_assignments_channels_v1(uuid) TO service_role;
CREATE FUNCTION public.rpc_retail_mis_user_contract_channels_v1(p_actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT public.rpc_retail_mis_user_contract(p_actor)||jsonb_build_object(
    'retail_mis_mobile_access_ready',coalesce((SELECT enabled FROM retail_mis_field.control WHERE singleton),false))
$$;
REVOKE ALL ON FUNCTION public.rpc_retail_mis_user_contract_channels_v1(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_mis_user_contract_channels_v1(uuid) TO service_role;
COMMIT;
