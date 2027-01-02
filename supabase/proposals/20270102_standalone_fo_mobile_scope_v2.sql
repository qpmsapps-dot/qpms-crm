-- REVIEW ONLY. New read-only service-role scope check for explicitly enrolled
-- active Standalone FOs in supported reporting states. Existing KL, FO, pilot,
-- MIS functions and policies remain unchanged. No data or RLS changes.
create or replace function public.rpc_mobile_standalone_fo_scope_v2(p_auth_user_id uuid,p_profile_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'pg_catalog','public'
as $function$
declare p public.profiles%rowtype; r text; s text;
begin
 if p_auth_user_id is null or p_profile_id is null then raise exception 'Mobile identity denied' using errcode='42501'; end if;
 select * into p from public.profiles where id=p_profile_id and auth_user_id=p_auth_user_id;
 if not found then raise exception 'Mobile identity denied' using errcode='42501'; end if;
 if exists(select 1 from fo_login_pilot_private.admission a where a.auth_user_id=p_auth_user_id or a.profile_id=p_profile_id or upper(btrim(a.employee_code))=upper(btrim(p.employee_code))) then
   return jsonb_build_object('kind','pilot');
 end if;
 r:=regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g');
 r:=case r when 'FIELDOFFICER' then 'FO' else r end;
 s:=regexp_replace(upper(coalesce(p.state,'')),'[^A-Z0-9]','','g');
 if p.is_active is distinct from true or p.mobile_access_enabled is distinct from true
 or upper(btrim(coalesce(p.status,'')))<>'ACTIVE'
 or r<>'FO' or s not in
   ('TN','PY','KA','KN','KL','TG','TS','AP','AP1','AP2','TAMILNADU','PUDUCHERRY','PONDICHERRY','KARNATAKA','KERALA','TELANGANA','ANDHRAPRADESH','ANDHRAPRADESH1','ANDHRAPRADESH2')
 or lower(btrim(coalesce(p.auth_provisioning_status,'')))<>'provisioned'
 or regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') <>'STANDALONE'
 or nullif(btrim(p.employee_code),'') is null
 or (select count(*) from public.profiles where auth_user_id=p_auth_user_id)<>1
 or (select count(*) from public.profiles where upper(btrim(employee_code))=upper(btrim(p.employee_code)))<>1 then
  raise exception 'Mobile scope denied' using errcode='42501';
 end if;
 return jsonb_build_object('kind','standalone_fo','auth_user_id',p.auth_user_id,'profile_id',p.id,
   'employee_code',btrim(p.employee_code),'role',r,'state',p.state);
end;
$function$;
revoke all on function public.rpc_mobile_standalone_fo_scope_v2(uuid,uuid) from public,anon,authenticated;
grant execute on function public.rpc_mobile_standalone_fo_scope_v2(uuid,uuid) to service_role;
