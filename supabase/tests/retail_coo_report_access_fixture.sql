create role anon nologin; create role authenticated nologin; create role service_role nologin;
create table public.profiles(id uuid primary key,auth_user_id uuid,employee_code text,role text,status text,is_active boolean,web_access_enabled boolean,business text,designation text,department text);
create table public.retail_provisional_access(actor_id uuid,state text,permission text);
create function public.retail_role_state_access(p_actor uuid,p_state text,p_action text) returns boolean language sql stable as $$
 select exists(select 1 from public.profiles p where p.id=p_actor and p.role='South Head' and (p_state is null or p_state='TN') and p_action in ('view','edit','review'));
$$;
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
revoke all on function public.retail_unified_access(uuid,text,text),public.retail_operations_access(uuid,text,boolean) from public,anon,authenticated,service_role;
insert into public.profiles values
('163511d6-932b-49cc-91d5-de94d0095655','10000000-0000-4000-8000-000000000001','QPMSTN16278','COO','Active',true,true,null,null,null),
('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','SYN-ADMIN','Admin','Active',true,true,null,null,null),
('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003','SYN-MIS','MIS','Active',true,true,'Reliance Retail',null,null),
('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000004','SYN-COO','COO','Active',true,true,null,null,null),
('20000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000005','SYN-SOUTH','South Head','Active',true,true,'Reliance Retail',null,null);
insert into public.retail_provisional_access values('20000000-0000-4000-8000-000000000003','KL','editor');
create table baseline as select p.id,s.state,a.action,
 public.retail_unified_access(p.id,s.state,a.action) as unified,
 public.retail_operations_access(p.id,s.state,a.action<>'view') as ops
 from profiles p cross join (values(null::text),('TN'),('PY'),('KA'),('KL'),('TG'),('AP-1'),('AP-2'),('__ALL__'),('UNKNOWN')) s(state)
 cross join (values('view'),('edit'),('review')) a(action);
