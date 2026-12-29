-- REVIEW ONLY: separate service-role-only resolver. Existing v1 and pilot RPC unchanged.
-- Preserves established AP combined FO store selection and explicitly permits
-- only a confirmed currently valid ongoing pilot transition, never an expired one.
CREATE OR REPLACE FUNCTION public.rpc_mobile_ordinary_fo_scope_v2(
 p_auth_user_id uuid, p_profile_id uuid, p_transition_active_pilot boolean
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog','public'
AS $function$
DECLARE p public.profiles%ROWTYPE; hk boolean; pilot_exists boolean; pilot_access jsonb;
BEGIN
 IF p_auth_user_id IS NULL OR p_profile_id IS NULL THEN RAISE EXCEPTION 'Ordinary mobile identity denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO p FROM public.profiles WHERE id=p_profile_id AND auth_user_id=p_auth_user_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Ordinary mobile identity denied' USING ERRCODE='42501'; END IF;
 SELECT EXISTS (SELECT 1 FROM fo_login_pilot_private.admission a
    WHERE a.auth_user_id=p_auth_user_id OR a.profile_id=p_profile_id
       OR upper(btrim(a.employee_code))=upper(btrim(p.employee_code))) INTO pilot_exists;
 IF pilot_exists AND p_transition_active_pilot IS DISTINCT FROM true THEN
  RETURN jsonb_build_object('kind','pilot');
 END IF;
 IF p.is_active IS DISTINCT FROM true OR p.mobile_access_enabled IS DISTINCT FROM true
  OR upper(btrim(coalesce(p.status,'')))<>'ACTIVE'
  OR regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g') NOT IN ('FO','FIELDOFFICER')
  OR regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') NOT IN ('RELIANCE','RELIANCERETAIL')
  OR regexp_replace(upper(coalesce(p.state,'')),'[^A-Z0-9]','','g') NOT IN
    ('TN','PY','KA','KN','KL','TG','TS','AP','AP1','AP2','TAMILNADU','PUDUCHERRY','PONDICHERRY','KARNATAKA','KERALA','TELANGANA',
     'ANDHRAPRADESH','ANDHRAPRADESH1','ANDHRAPRADESH2')
  OR nullif(btrim(p.employee_code),'') IS NULL
  OR (SELECT count(*) FROM public.profiles WHERE auth_user_id=p_auth_user_id)<>1
  OR (SELECT count(*) FROM public.profiles WHERE upper(btrim(employee_code))=upper(btrim(p.employee_code)))<>1 THEN
  RAISE EXCEPTION 'Ordinary mobile scope denied' USING ERRCODE='42501';
 END IF;
 IF p_transition_active_pilot IS TRUE THEN
  -- Must match the exact ongoing owner-approved pilot already active in production.
  -- The existing resolver must still independently allow the identity.
  IF NOT pilot_exists OR p.state<>'TN'
    OR NOT EXISTS(SELECT 1 FROM fo_login_pilot_private.admission a
      WHERE a.auth_user_id=p_auth_user_id AND a.profile_id=p_profile_id AND a.employee_code=p.employee_code
        AND a.approval_reference='fo-owner-ongoing-login-approved-20261210' AND a.expires_at>now()) THEN
   RAISE EXCEPTION 'Pilot transition denied' USING ERRCODE='42501';
  END IF;
  pilot_access:=public.rpc_mobile_effective_access_v1(p_auth_user_id);
  IF pilot_access->'identity'->>'auth_user_id' IS DISTINCT FROM p_auth_user_id::text
    OR pilot_access->'identity'->>'profile_id' IS DISTINCT FROM p_profile_id::text
    OR pilot_access->'identity'->>'employee_code' IS DISTINCT FROM p.employee_code
    OR NOT coalesce((pilot_access->'permissions') ? 'mobile.login',false)
    OR (pilot_access->>'admission_enabled') IS DISTINCT FROM 'true'
    OR (pilot_access->'account'->>'active') IS DISTINCT FROM 'true'
    OR (pilot_access->'account'->>'mobile_access_enabled') IS DISTINCT FROM 'true'
    OR NOT coalesce((pilot_access->>'expires_at')::timestamptz>now(),false) THEN
   RAISE EXCEPTION 'Pilot transition denied' USING ERRCODE='42501';
  END IF;
 END IF;
 SELECT EXISTS(SELECT 1 FROM public.training_categories c WHERE c.code='hk' AND c.is_active AND public.training_category_allowed_v4(p.id,c.id)) INTO hk;
 RETURN jsonb_build_object('kind','ordinary_fo','auth_user_id',p.auth_user_id,'profile_id',p.id,
    'employee_code',btrim(p.employee_code),'state',p.state,'hk_training',hk);
END;
$function$;
REVOKE ALL ON FUNCTION public.rpc_mobile_ordinary_fo_scope_v2(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_mobile_ordinary_fo_scope_v2(uuid,uuid,boolean) TO service_role;
