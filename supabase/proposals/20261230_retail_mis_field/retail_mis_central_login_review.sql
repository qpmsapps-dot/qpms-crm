-- REVIEW ONLY after field scope; no new accounts; preserve prior resolver ACL.
BEGIN;
CREATE OR REPLACE FUNCTION public.rpc_resolve_mobile_login_profile(p_mobile text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_profile public.profiles%rowtype;
  v_normalized_role text;
begin
  if nullif(regexp_replace(coalesce(p_mobile, ''), '[^0-9]', '', 'g'), '') is null then
    return jsonb_build_object('status', 'profile_not_found');
  end if;

  select p.* into v_profile
  from public.profiles p
  where regexp_replace(coalesce(p.mobile, ''), '[^0-9]', '', 'g') =
        regexp_replace(coalesce(p_mobile, ''), '[^0-9]', '', 'g')
  order by p.created_at desc limit 1;

  if not found then
    return jsonb_build_object('status', 'profile_not_found');
  end if;
  if v_profile.auth_user_id is null then
    return jsonb_build_object('status', 'auth_user_missing');
  end if;
  if v_profile.is_active is distinct from true then
    return jsonb_build_object('status', 'inactive_profile');
  end if;

  v_normalized_role := regexp_replace(
    upper(btrim(coalesce(v_profile.role, ''))), '[[:space:]_]+', '', 'g'
  );

  if v_normalized_role in ('MISHK', 'MISMEPC', 'MISOOS') then
    if v_profile.mobile_access_enabled is distinct from true
       or coalesce(v_profile.status, 'Active') <> 'Active'
       or regexp_replace(upper(coalesce(v_profile.business, '')), '[^A-Z0-9]', '', 'g')
          not in ('RELIANCE', 'RELIANCERETAIL')
       or not exists (
         select 1 from public.retail_mis_assignments a
         where a.profile_id = v_profile.id
           and a.auth_user_id = v_profile.auth_user_id
           and a.employee_code = v_profile.employee_code
           and a.role = v_profile.role
           and a.active is true
           and coalesce(cardinality(a.states), 0) > 0
       )
    then
      return jsonb_build_object('status', 'role_not_allowed', 'role', v_profile.role);
    end if;
  elsif v_profile.role = 'CENTRAL_MIS' then
    -- This new entry is only for an explicitly enabled, exact, current field
    -- assignment. Existing phone resolver and other mobile roles are unchanged.
    if (select count(*) from public.profiles q
        where regexp_replace(coalesce(q.mobile,''),'[^0-9]','','g') =
              regexp_replace(coalesce(p_mobile,''),'[^0-9]','','g')) <> 1
       or not exists(select 1 from retail_mis_field.scope_for(v_profile.id,v_profile.auth_user_id) s
                     where s.role='CENTRAL_MIS') then
      return jsonb_build_object('status','role_not_allowed','role',v_profile.role);
    end if;
  elsif v_normalized_role not in (
    'FO', 'FIELDOFFICER', 'KAM', 'KEYACCOUNTMANAGER',
    'OPERATIONSMANAGER', 'MANAGER', 'BRANCHHEAD', 'GM'
  ) then
    return jsonb_build_object('status', 'role_not_allowed', 'role', v_profile.role);
  end if;

  if nullif(btrim(coalesce(v_profile.email, '')), '') is null then
    return jsonb_build_object('status', 'auth_user_missing');
  end if;
  return jsonb_build_object('status', 'ok', 'email', v_profile.email, 'role', v_profile.role);
end
$function$;
COMMIT;
