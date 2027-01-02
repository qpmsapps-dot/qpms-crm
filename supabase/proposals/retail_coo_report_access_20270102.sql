begin;
-- Account-specific reporting only. Existing role, hierarchy and grants remain intact.
DO $$ BEGIN
 IF md5(replace(pg_get_functiondef('public.retail_operations_access(uuid,text,boolean)'::regprocedure),chr(13),'')) <> 'b702f4881a5176f270eaa3cb4878329c'
 OR md5(replace(pg_get_functiondef('public.retail_unified_access(uuid,text,text)'::regprocedure),chr(13),'')) <> '7e4196759d27a4203f841799097834a5'
 THEN RAISE EXCEPTION 'Retail authorization changed since reviewed baseline; stop and re-review'; END IF;
END $$;
create function public.retail_coo_report_access(p_actor uuid,p_state text)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
 select (p_state is null or p_state in ('TN','PY','KA','KL','TG','AP-1','AP-2'))
 and exists(select 1 from public.profiles p
  where p.id=p_actor and p.id='163511d6-932b-49cc-91d5-de94d0095655'::uuid
    and p.employee_code='QPMSTN16278' and p.role='COO' and p.auth_user_id is not null
    and p.is_active is true and upper(coalesce(p.status,''))='ACTIVE' and p.web_access_enabled is true);
$$;
revoke all on function public.retail_coo_report_access(uuid,text) from public,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.retail_unified_access(p_actor uuid, p_state text, p_action text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 select exists(
  select 1 from public.profiles p where p.id=p_actor and p.is_active is true and upper(coalesce(p.status,'Active'))='ACTIVE'
  and (
   regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g') in ('ADMIN','QPMSADMIN')
   or (
    regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') in ('RELIANCE','RELIANCERETAIL')
    and exists(
     select 1 from public.retail_provisional_access a where a.actor_id=p.id and (p_state is null or a.state=p_state)
     and (p_action='view' or (p_action='edit' and a.permission in ('editor','reviewer')) or (p_action='review' and a.permission='reviewer'))
    )
   )
  )
 ) OR public.retail_role_state_access(p_actor,p_state,p_action)
 OR (p_action='view' AND public.retail_coo_report_access(p_actor,p_state));
$function$;
CREATE OR REPLACE FUNCTION public.retail_operations_access(p_actor uuid, p_state text, p_write boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 select exists(select 1 from public.profiles p where p.id=p_actor and p.is_active is true and upper(coalesce(p.status,'Active'))='ACTIVE'
 and (regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]','','g') in ('ADMIN','QPMSADMIN') or
  (regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') in ('RELIANCE','RELIANCERETAIL') and exists(
   select 1 from unnest(array[p.role,p.designation,p.department]) k where (
   regexp_replace(upper(coalesce(k,'')),'[^A-Z0-9]','','g')
    in ('MIS','HKMIS','HOUSEKEEPINGMIS','TECHNICALMIS','TECHMIS','KAM')
   or (p.role in ('South Head','Branch Head') and
       public.retail_role_state_access(p_actor,p_state,case when p_write then 'edit' else 'view' end))
  ))))
 and public.retail_unified_access(p_actor,p_state,case when p_write then 'edit' else 'view' end))
 OR (p_write IS FALSE AND public.retail_coo_report_access(p_actor,p_state));
$function$;
-- Exact functions already have postgres-only EXECUTE; CREATE OR REPLACE preserves ACL.
do $$ begin
 if has_function_privilege('anon','public.retail_unified_access(uuid,text,text)','execute')
 or has_function_privilege('authenticated','public.retail_operations_access(uuid,text,boolean)','execute')
 or has_function_privilege('service_role','public.retail_coo_report_access(uuid,text)','execute')
 then raise exception 'Unexpected authorization function grant'; end if;
end $$;
commit;
