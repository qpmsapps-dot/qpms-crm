begin;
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
 ) OR public.retail_role_state_access(p_actor,p_state,p_action);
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
 and public.retail_unified_access(p_actor,p_state,case when p_write then 'edit' else 'view' end));
$function$;
drop function public.retail_coo_report_access(uuid,text);
commit;
