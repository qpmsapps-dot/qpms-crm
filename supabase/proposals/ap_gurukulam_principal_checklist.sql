-- Review-only additive Principal checklist proposal. Apply only after approval.
begin;
create table gurukulam.principal_checklist_catalog (
  point smallint primary key check(point between 1 and 20),
  label text not null unique,
  area_code text not null check(area_code in ('SCHOOL_BUILDING','OPEN_AREA'))
);
insert into gurukulam.principal_checklist_catalog values
(1,'Classroom Cleaning','SCHOOL_BUILDING'),(2,'Lab / Practical Classroom Cleaning','SCHOOL_BUILDING'),
(3,'Principal Office Cleaning','SCHOOL_BUILDING'),(4,'Office Room Cleaning','SCHOOL_BUILDING'),
(5,'All Corridors Cleaning','SCHOOL_BUILDING'),(6,'Staircase Cleaning','SCHOOL_BUILDING'),
(7,'School Prayer Ground Cleaning','OPEN_AREA'),(8,'Terrace Cleaning','SCHOOL_BUILDING'),
(9,'Male Student Washrooms Cleaning','SCHOOL_BUILDING'),(10,'Female Student Washrooms Cleaning','SCHOOL_BUILDING'),
(11,'Office Staff Washrooms Cleaning','SCHOOL_BUILDING'),(12,'Dormitory Cleaning','SCHOOL_BUILDING'),
(13,'Cobweb & Dusting','SCHOOL_BUILDING'),(14,'All Doors and Fans Cleaning','SCHOOL_BUILDING'),
(15,'Dining Hall Cleaning','SCHOOL_BUILDING'),(16,'RO Plant / Water Cooler Area Cleaning','SCHOOL_BUILDING'),
(17,'Playground Cleaning','OPEN_AREA'),(18,'Roads Cleaning','OPEN_AREA'),
(19,'Store Room Cleaning','SCHOOL_BUILDING'),(20,'Cleaning Materials Availability','SCHOOL_BUILDING');
create table gurukulam.principal_daily_checklists (
 school_code text not null references gurukulam.schools(code),
 day date not null,
 request_id uuid not null,
 actor_id uuid not null references auth.users(id),
 submitted_at timestamptz not null default now(),
 answers jsonb not null check(jsonb_typeof(answers)='array' and jsonb_array_length(answers)=20),
 primary key(school_code,day), unique(school_code,request_id)
);
create table gurukulam.principal_checklist_tickets (
 school_code text not null, day date not null,
 point smallint not null references gurukulam.principal_checklist_catalog(point),
 ticket_id uuid not null unique references gurukulam.tickets(id),
 primary key(school_code,day,point),
 foreign key(school_code,day) references gurukulam.principal_daily_checklists(school_code,day)
);
create table gurukulam.principal_periodic_catalog (
 code text primary key, label text not null, interval_months integer check(interval_months in (1,6))
);
insert into gurukulam.principal_periodic_catalog values
 ('septic','Septic Tank Cleaning',6),('garden','Garden and Bush Cleaning',1),
 ('overhead','Overhead Tank Cleaning',6),('drainage','Manholes and Drainage Line Cleaning',null);
create table gurukulam.principal_periodic_events (
 school_code text not null references gurukulam.schools(code),
 request_id uuid not null, code text not null references gurukulam.principal_periodic_catalog(code),
 completed_on date not null, actor_id uuid not null references auth.users(id),
 recorded_at timestamptz not null default now(),
 primary key(school_code,request_id),
 unique(school_code,code,completed_on)
);
alter table gurukulam.principal_checklist_catalog enable row level security;
alter table gurukulam.principal_daily_checklists enable row level security;
alter table gurukulam.principal_checklist_tickets enable row level security;
alter table gurukulam.principal_periodic_catalog enable row level security;
alter table gurukulam.principal_periodic_events enable row level security;
revoke all on gurukulam.principal_checklist_catalog,gurukulam.principal_daily_checklists,gurukulam.principal_checklist_tickets,gurukulam.principal_periodic_catalog,gurukulam.principal_periodic_events from public,anon,authenticated,service_role;
grant select on gurukulam.principal_checklist_catalog,gurukulam.principal_daily_checklists,gurukulam.principal_checklist_tickets,gurukulam.principal_periodic_catalog,gurukulam.principal_periodic_events to service_role;
grant insert on gurukulam.principal_daily_checklists,gurukulam.principal_checklist_tickets,gurukulam.principal_periodic_events to service_role;

create function public.gurukulam_principal_checklist(p_actor uuid,p_action text,p_input jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_school text:=gurukulam.principal_app_school(p_actor);
 v_today date:=(statement_timestamp() at time zone 'Asia/Kolkata')::date;
 v_day date:=v_today;
 v_request uuid;
 v_answers jsonb;
 v_check gurukulam.principal_daily_checklists%rowtype;
 v_event gurukulam.principal_periodic_events%rowtype;
 v_route gurukulam.school_routing%rowtype;
 v_point record;
 v_area uuid;
 v_area_count integer;
 v_ticket uuid;
 v_code text;
 v_result jsonb;
begin
 if p_input is null or jsonb_typeof(p_input)<>'object' or p_input ? 'school_code' then
  raise sqlstate 'PT400' using message='Invalid school operation.';
 end if;
 if p_input ? 'day' then
  if coalesce(p_input->>'day','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then raise sqlstate 'PT400' using message='Invalid report day.'; end if;
  begin v_day:=(p_input->>'day')::date; exception when datetime_field_overflow or invalid_datetime_format then raise sqlstate 'PT400' using message='Invalid report day.'; end;
  if v_day>v_today then raise sqlstate 'PT400' using message='Future report day unavailable.'; end if;
 end if;
 if p_action in ('submit','periodic') then
  if v_day<>v_today then raise sqlstate 'PT409' using message='Only today may be submitted.'; end if;
  if coalesce(p_input->>'request_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
   raise sqlstate 'PT400' using message='A valid submission ID is required.';
  end if;
  v_request:=(p_input->>'request_id')::uuid;
  if p_action='submit' then
   v_answers:=p_input->'answers';
   if jsonb_typeof(v_answers) is distinct from 'array' or jsonb_array_length(v_answers)<>20 then
    raise sqlstate 'PT400' using message='Answer all twenty checklist points.';
   end if;
   if exists(select 1 from jsonb_array_elements(v_answers) e where jsonb_typeof(e)<>'boolean') then
    raise sqlstate 'PT400' using message='Use Yes or No for each point.';
   end if;
   insert into gurukulam.principal_daily_checklists(school_code,day,request_id,actor_id,answers)
    values(v_school,v_day,v_request,p_actor,v_answers) on conflict do nothing returning * into v_check;
   if not found then
    select * into v_check from gurukulam.principal_daily_checklists c where c.school_code=v_school and c.day=v_day;
    if not found or v_check.request_id<>v_request or v_check.actor_id<>p_actor or v_check.answers<>v_answers then
     raise sqlstate 'PT409' using message='A checklist is already submitted or that submission ID is used.';
    end if;
   else
    select * into v_route from gurukulam.school_routing where code=v_school;
    for v_point in select * from gurukulam.principal_checklist_catalog c where v_answers->(c.point-1)='false'::jsonb order by point loop
     select count(*) into v_area_count from gurukulam.areas a where a.school_code=v_school and a.active and replace(a.code,'-','_')=v_point.area_code;
     if v_area_count<>1 then raise sqlstate 'PT409' using message='Checklist area configuration needs review.'; end if;
     select a.id into strict v_area from gurukulam.areas a where a.school_code=v_school and a.active and replace(a.code,'-','_')=v_point.area_code;
     insert into gurukulam.tickets(school_code,area_id,requester_auth_id,request_id,issue,assignee_id,routing_issue)
      values(v_school,v_area,p_actor,gen_random_uuid(),'Daily checklist: '||v_point.label,v_route.assignee_id,
       case when v_route.assignee_id is null then coalesce(v_route.routing_issue,'missing_fo') else null end)
      returning id into v_ticket;
     insert into gurukulam.principal_checklist_tickets values(v_school,v_day,v_point.point,v_ticket);
     if v_route.assignee_id is not null then
      insert into gurukulam.assignment_alerts(ticket_id,profile_id) values(v_ticket,v_route.assignee_id);
     end if;
    end loop;
   end if;
  else
   v_code:=p_input->>'code';
   if not exists(select 1 from gurukulam.principal_periodic_catalog c where c.code=v_code) then
    raise sqlstate 'PT400' using message='Choose a periodic task.';
   end if;
   insert into gurukulam.principal_periodic_events(school_code,request_id,code,completed_on,actor_id)
    values(v_school,v_request,v_code,v_day,p_actor) on conflict do nothing;
   select * into v_event from gurukulam.principal_periodic_events e where e.school_code=v_school and e.request_id=v_request;
   if not found or v_event.code<>v_code or v_event.completed_on<>v_day or v_event.actor_id<>p_actor then
    raise sqlstate 'PT409' using message='Periodic task already recorded or submission ID used.';
   end if;
  end if;
 elsif p_action='confirm' then
  if coalesce(p_input->>'ticket_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
   raise sqlstate 'PT400' using message='Invalid ticket ID.';
  end if;
  v_ticket:=(p_input->>'ticket_id')::uuid;
  -- Verification is separate from the FO's immutable closure.
  update gurukulam.tickets t set requester_confirmed_at=coalesce(t.requester_confirmed_at,statement_timestamp())
   where t.id=v_ticket and t.school_code=v_school and t.requester_auth_id=p_actor
    and t.status='closed' and t.after_photo is not null and t.requester_review_required_at is not null
    and exists(select 1 from gurukulam.principal_checklist_tickets l where l.ticket_id=t.id and l.school_code=v_school and l.day=v_day);
  if not found then raise sqlstate 'PT409' using message='Ticket is not ready for your verification.'; end if;
 elsif p_action is distinct from 'list' then raise sqlstate 'PT400' using message='Invalid checklist operation.';
 end if;
 with points as (
  select c.point,c.label, d.answers->(c.point-1) original_answer,l.ticket_id,t.status ticket_status,
   t.requester_confirmed_at verified_at,
   coalesce(d.answers->(c.point-1)='true'::jsonb or (t.status='closed' and t.after_photo is not null and t.requester_confirmed_at is not null),false) satisfied
  from gurukulam.principal_checklist_catalog c
  left join gurukulam.principal_daily_checklists d on d.school_code=v_school and d.day=v_day
  left join gurukulam.principal_checklist_tickets l on l.school_code=v_school and l.day=v_day and l.point=c.point
  left join gurukulam.tickets t on t.id=l.ticket_id and t.school_code=v_school
 ), periodic as (
  select c.code,c.label,c.interval_months,max(e.completed_on) last_completed,
    (max(e.completed_on)+make_interval(months=>c.interval_months))::date next_due
  from gurukulam.principal_periodic_catalog c left join gurukulam.principal_periodic_events e on e.code=c.code and e.school_code=v_school and e.completed_on<=v_day
  group by c.code,c.label,c.interval_months
 )
 select jsonb_build_object('school_code',v_school,'day',v_day,'submitted',exists(select 1 from gurukulam.principal_daily_checklists d where d.school_code=v_school and d.day=v_day),
 'total',20,'satisfied',(select count(*) from points where satisfied),'points',(select jsonb_agg(to_jsonb(p) order by p.point) from points p),
 'periodic',(select jsonb_agg(to_jsonb(p) order by p.code) from periodic p)) into v_result;
 return v_result;
end;
$$;
revoke all on function public.gurukulam_principal_checklist(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.gurukulam_principal_checklist(uuid,text,jsonb) to service_role;
commit;
