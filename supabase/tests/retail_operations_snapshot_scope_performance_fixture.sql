-- Run after the COO report access fixture and proposal. Synthetic rows only.
create table public.reliance_retail_store_master(id integer primary key,store_code text,store_name text,state text,store_format text,city text,status text);
create table public.retail_maintenance_calls(id integer primary key,retail_store_id integer,report_month date,completed_at timestamptz,completed_on date,kind text);
create table public.retail_thermography_inspections(id integer primary key,retail_store_id integer,scheduled_date date,status text,approval_due_on date);
create table public.reliance_retail_management_audit(id integer primary key,entity_id integer,entity_type text,action text,actor_profile_id uuid,created_at timestamptz,before_state jsonb,after_state jsonb);
create function public.retail_operations_today() returns date language sql stable as $$select date '2027-01-02'$$;
insert into public.reliance_retail_store_master values
(1,'TN1','TN active','TN','Test','City','Active'),(2,'TN2','TN old','TN','Test','City','Inactive'),
(3,'TN3','TN no history','TN','Test','City','Inactive'),(4,'KL1','KL active','KL','Test','City','Active'),
(5,'KL2','KL old','KL','Test','City','Inactive'),(6,'KA1','KA active','KA','Test','City','Active'),
(7,'ZZ1','Unknown state','ZZ','Test','City','Active'),(8,'N1','Nullable state',null,'Test','City','Active');
insert into public.retail_maintenance_calls values
(101,1,'2026-12-01','2026-12-15 08:00+00','2026-12-15','CM'),
(102,2,'2026-12-01','2026-12-16 08:00+00','2026-12-16','PM'),
(103,4,'2026-12-01','2026-12-20 08:00+00','2026-12-20','PM'),
(104,6,'2026-12-01','2026-12-21 08:00+00','2026-12-21','PM'),
(105,3,'2026-11-01','2026-11-15 08:00+00','2026-11-15','CM');
insert into public.retail_thermography_inspections values
(201,1,'2026-12-15','Completed','2026-12-29'),(202,5,'2026-12-19','Scheduled',null),
(203,6,'2026-12-20','Completed','2027-01-04'),(204,3,'2026-11-18','Completed','2026-11-25');
insert into public.reliance_retail_management_audit
select x.id,x.entity_id,x.entity_type,'TEST',null,x.created_at,'{}'::jsonb,'{"verified":true}'::jsonb
from (values(1,101,'retail_maintenance','2026-12-15 09:00+00'::timestamptz),
(2,102,'retail_maintenance','2026-12-16 09:00+00'),(3,103,'retail_maintenance','2026-12-20 09:00+00'),
(4,201,'retail_thermography','2026-12-15 10:00+00'),(5,202,'retail_thermography','2026-12-19 10:00+00'),
(6,105,'retail_maintenance','2026-11-15 09:00+00'),(7,101,'other','2026-12-15 11:00+00')) x(id,entity_id,entity_type,created_at);

CREATE OR REPLACE FUNCTION public.rpc_retail_operations_snapshot(p_actor uuid, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
 if p_month is null or extract(day from p_month)<>1 then raise exception using errcode='22023',message='First day of reporting month required';end if;
 if not public.retail_operations_access(p_actor,null,false) then raise exception using errcode='42501',message='Active authorized Retail MIS account and state grant required';end if;
 return jsonb_build_object('today',public.retail_operations_today(),'month',p_month,
 'stores',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'store_code',s.store_code,'store_name',s.store_name,'state',s.state,'store_format',s.store_format,'city',s.city,'status',s.status,'can_save',s.status='Active' and public.retail_operations_access(p_actor,s.state,true)) order by s.store_code)
 from public.reliance_retail_store_master s where public.retail_operations_access(p_actor,s.state,false) and (s.status='Active' or exists(select 1 from public.retail_maintenance_calls c where c.retail_store_id=s.id and c.report_month=p_month) or exists(select 1 from public.retail_thermography_inspections t where t.retail_store_id=s.id and t.scheduled_date>=p_month and t.scheduled_date<(p_month+interval '1 month')::date))),'[]'::jsonb),
 'calls',coalesce((select jsonb_agg(to_jsonb(c) order by c.completed_at) from public.retail_maintenance_calls c join public.reliance_retail_store_master s on s.id=c.retail_store_id where c.report_month=p_month and public.retail_operations_access(p_actor,s.state,false)),'[]'::jsonb),
 'thermography',coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object('approval_overdue',t.status='Completed' and public.retail_operations_today()>t.approval_due_on) order by t.scheduled_date,t.id) from public.retail_thermography_inspections t join public.reliance_retail_store_master s on s.id=t.retail_store_id where t.scheduled_date>=p_month and t.scheduled_date<(p_month+interval '1 month')::date and public.retail_operations_access(p_actor,s.state,false)),'[]'::jsonb),
 'events',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'entity_id',a.entity_id,'action',a.action,'actor_profile_id',a.actor_profile_id,'created_at',a.created_at,'before_state',a.before_state,'after_state',a.after_state) order by a.created_at) from public.reliance_retail_management_audit a
 where (a.entity_type='retail_maintenance' and exists(select 1 from public.retail_maintenance_calls c join public.reliance_retail_store_master s on s.id=c.retail_store_id where c.id=a.entity_id and c.report_month=p_month and public.retail_operations_access(p_actor,s.state,false)))
 or (a.entity_type='retail_thermography' and exists(select 1 from public.retail_thermography_inspections t join public.reliance_retail_store_master s on s.id=t.retail_store_id where t.id=a.entity_id and t.scheduled_date>=p_month and t.scheduled_date<(p_month+interval '1 month')::date and public.retail_operations_access(p_actor,s.state,false)))),'[]'::jsonb));
end;$function$;
revoke all on function public.rpc_retail_operations_snapshot(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.rpc_retail_operations_snapshot(uuid,date) to service_role;
create table public.snapshot_baseline as
select p.id,m.month,public.rpc_retail_operations_snapshot(p.id,m.month) result
from public.profiles p cross join (values(date '2026-11-01'),(date '2026-12-01'),(date '2027-01-01')) m(month)
where public.retail_operations_access(p.id,null,false);
