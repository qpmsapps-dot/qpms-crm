-- REVIEW ONLY: no production application without explicit release approval.
-- A bounded read-only scope check; does not insert admissions, create grants on
-- tables, change existing access policies, or alter tracking/payment data.
CREATE OR REPLACE FUNCTION public.rpc_mobile_ordinary_fo_scope_v1(
  p_auth_user_id uuid, p_profile_id uuid
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE p public.profiles%ROWTYPE; hk boolean;
BEGIN
  IF p_auth_user_id IS NULL OR p_profile_id IS NULL THEN
    RAISE EXCEPTION 'Ordinary mobile identity denied' USING ERRCODE='42501';
  END IF;
  SELECT * INTO p FROM public.profiles WHERE id=p_profile_id AND auth_user_id=p_auth_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ordinary mobile identity denied' USING ERRCODE='42501'; END IF;
  -- Preserve the existing pilot's admission/expiry outcomes, even if an
  -- administrator mistakenly configures a pilot in the normal FO cohort.
  IF EXISTS (SELECT 1 FROM fo_login_pilot_private.admission a
             WHERE a.auth_user_id=p_auth_user_id OR a.profile_id=p_profile_id
                OR upper(btrim(a.employee_code))=upper(btrim(p.employee_code))) THEN
    RETURN jsonb_build_object('kind','pilot');
  END IF;
  IF p.is_active IS DISTINCT FROM true OR p.mobile_access_enabled IS DISTINCT FROM true
     OR upper(btrim(coalesce(p.status,''))) <> 'ACTIVE'
     OR regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g') NOT IN ('FO','FIELDOFFICER')
     OR regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') NOT IN ('RELIANCE','RELIANCERETAIL')
     OR regexp_replace(upper(coalesce(p.state,'')),'[^A-Z0-9]','','g') NOT IN
       ('TN','PY','KA','KN','KL','TG','TS','AP1','AP2','TAMILNADU','PUDUCHERRY','PONDICHERRY',
        'KARNATAKA','KERALA','TELANGANA','ANDHRAPRADESH1','ANDHRAPRADESH2')
     OR nullif(btrim(p.employee_code),'') IS NULL
     OR (SELECT count(*) FROM public.profiles WHERE auth_user_id=p_auth_user_id) <> 1
     OR (SELECT count(*) FROM public.profiles WHERE upper(btrim(employee_code))=upper(btrim(p.employee_code))) <> 1 THEN
    RAISE EXCEPTION 'Ordinary mobile scope denied' USING ERRCODE='42501';
  END IF;
  -- Use the existing production category policy; never infer MEPC or MIS
  -- permissions from a role name or a client-provided category.
  SELECT EXISTS (SELECT 1 FROM public.training_categories c
                 WHERE c.code='hk' AND c.is_active
                   AND public.training_category_allowed_v4(p.id,c.id)) INTO hk;
  RETURN jsonb_build_object('kind','ordinary_fo','auth_user_id',p.auth_user_id,
     'profile_id',p.id,'employee_code',btrim(p.employee_code),'state',p.state,'hk_training',hk);
END;
$function$;
REVOKE ALL ON FUNCTION public.rpc_mobile_ordinary_fo_scope_v1(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_mobile_ordinary_fo_scope_v1(uuid,uuid) TO service_role;
