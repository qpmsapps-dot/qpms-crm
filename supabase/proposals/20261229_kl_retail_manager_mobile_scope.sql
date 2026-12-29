-- REVIEW ONLY. Read-only service-role scope check for KL OM/KAM, default-off
-- route enrollment. All existing FO/pilot/MIS functions and policies unchanged.
create or replace function public.rpc_mobile_kl_retail_manager_scope_v1(p_auth_user_id uuid,p_profile_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'pg_catalog','public'
as $function$
declare p public.profiles%rowtype; r text; s text; mepc boolean;
begin
 if p_auth_user_id is null or p_profile_id is null then raise exception 'Mobile identity denied' using errcode='42501'; end if;
 select * into p from public.profiles where id=p_profile_id and auth_user_id=p_auth_user_id;
 if not found then raise exception 'Mobile identity denied' using errcode='42501'; end if;
 if exists(select 1 from fo_login_pilot_private.admission a where a.auth_user_id=p_auth_user_id or a.profile_id=p_profile_id or upper(btrim(a.employee_code))=upper(btrim(p.employee_code))) then
   return jsonb_build_object('kind','pilot');
 end if;
 r:=regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g');
 r:=case r when 'OM' then 'OPERATIONSMANAGER' when 'KEYACCOUNTMANAGER' then 'KAM' else r end;
 s:=regexp_replace(upper(coalesce(p.state,'')),'[^A-Z0-9]','','g');
 if p.is_active is distinct from true or p.mobile_access_enabled is distinct from true
 or upper(btrim(coalesce(p.status,'')))<>'ACTIVE'
 or r not in ('OPERATIONSMANAGER','KAM') or s not in ('KL','KERALA')
 or regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') not in ('RELIANCERETAIL','RELIANCE')
 or nullif(btrim(p.employee_code),'') is null
 or (select count(*) from public.profiles where auth_user_id=p_auth_user_id)<>1
 or (select count(*) from public.profiles where upper(btrim(employee_code))=upper(btrim(p.employee_code)))<>1 then
  raise exception 'Mobile scope denied' using errcode='42501';
 end if;
 select exists(select 1 from public.training_categories c where c.code='technical_mep' and c.is_active
  and public.training_category_allowed_v4(p.id,c.id)) into mepc;
 return jsonb_build_object('kind','kl_retail_manager','auth_user_id',p.auth_user_id,'profile_id',p.id,
   'employee_code',btrim(p.employee_code),'role',r,'state',p.state,'mepc_training',mepc);
end;
$function$;
revoke all on function public.rpc_mobile_kl_retail_manager_scope_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.rpc_mobile_kl_retail_manager_scope_v1(uuid,uuid) to service_role;
