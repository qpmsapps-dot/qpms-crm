-- Isolated, expiring internal demo. No real visit/tracking tables, GPS or employee grants.
create table if not exists gurukulam.checklist_demo_checkins (
  id uuid primary key default gen_random_uuid(),
  submitted_by uuid not null references public.profiles(id),
  checked_in_at timestamptz not null default statement_timestamp(),
  completed_at timestamptz
);
create unique index if not exists checklist_demo_one_open
  on gurukulam.checklist_demo_checkins(submitted_by) where completed_at is null;
alter table gurukulam.checklist_demo_checkins enable row level security;
revoke all on gurukulam.checklist_demo_checkins from public,anon,authenticated;
grant select,insert,update on gurukulam.checklist_demo_checkins to service_role;
create table if not exists gurukulam.checklist_demo_submissions (
  id uuid primary key default gen_random_uuid(),
  submitted_by uuid not null references public.profiles(id),
  request_id uuid not null,
  visit_id uuid not null unique references gurukulam.checklist_demo_checkins(id),
  answers jsonb not null check(jsonb_typeof(answers)='object'),
  submitted_at timestamptz not null default statement_timestamp(),
  unique(submitted_by,request_id)
);
alter table gurukulam.checklist_demo_submissions enable row level security;
revoke all on gurukulam.checklist_demo_submissions from public,anon,authenticated;
grant select,insert on gurukulam.checklist_demo_submissions to service_role;
create or replace function public.gurukulam_demo_checklist_submission(p_actor uuid,p_action text,p_input jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $demo$
declare
  actor_profile uuid;
  questions constant jsonb := '[{"key":"classrooms","label":"Classroom cleaning"},{"key":"laboratories","label":"Lab / practical classroom cleaning"},{"key":"principal_office","label":"Principal’s office cleaning"},{"key":"office_room","label":"Office room cleaning"},{"key":"corridors","label":"All corridors cleaning"},{"key":"staircase","label":"Staircase cleaning"},{"key":"prayer_ground","label":"School prayer ground cleaning"},{"key":"terrace","label":"Terrace cleaning"},{"key":"male_student_washrooms","label":"Male student washrooms cleaning"},{"key":"female_student_washrooms","label":"Female student washrooms cleaning"},{"key":"staff_washrooms","label":"Office staff washrooms cleaning"},{"key":"dormitories","label":"Dormitory cleaning"},{"key":"cobwebs_and_dusting","label":"Cobweb removal and dusting"},{"key":"doors_and_fans","label":"All doors and fans cleaning"},{"key":"dining_hall","label":"Dining hall cleaning"},{"key":"ro_and_water_cooler","label":"RO plant / water cooler area cleaning"},{"key":"playground","label":"Playground cleaning"},{"key":"roads","label":"Road cleaning"},{"key":"store_room","label":"Store room cleaning"},{"key":"materials","label":"Cleaning materials availability"}]'::jsonb;
  submitted_answers jsonb := p_input->'answers';
  receipt gurukulam.checklist_demo_submissions%rowtype;
  req uuid;
  v_id uuid;
  checkin gurukulam.checklist_demo_checkins%rowtype;
begin
  if statement_timestamp() >= '2027-01-01T00:00:00+05:30'::timestamptz then
    raise sqlstate 'PT403' using message='The Maple Grove checklist demo has expired.';
  end if;
  if not exists(select 1 from gurukulam.schools s join gurukulam.clients c on c.code=s.client_code
    where s.code='MAPLE-GROVE-DEMO' and s.name='Maple Grove Demo School' and s.district='Internal demo'
      and s.active and c.code='AP_GURUKULAM' and c.active) then
    raise sqlstate 'PT404' using message='The Maple Grove checklist demo is unavailable.';
  end if;
  if p_action='list' then
    -- Exact same pre-existing named Nagaraj demo-viewer scope; does not grant access.
    perform public.gurukulam_checklist_demo_roster(p_actor);
    return (select jsonb_build_object('submissions',coalesce(jsonb_agg(jsonb_build_object(
      'id',v.id::text,'school','Maple Grove Demo School','school_code','MAPLE-GROVE-DEMO',
      'officer','Demo Field Officer · mobile submission','version',1,'submitted_at',v.submitted_at,
      'questions',questions,'answers',v.answers,'latitude',null,'longitude',null,'gps_collected',false
    ) order by v.submitted_at desc,v.id),'[]'::jsonb)) from
      (select * from gurukulam.checklist_demo_submissions order by submitted_at desc,id limit 50) v);
  end if;
  if p_action not in ('access','form','check-in','submit') then raise sqlstate 'PT403' using message='Demo action unavailable.'; end if;
  select p.id into actor_profile from public.profiles p join gurukulam.fo_assignments f on f.profile_id=p.id
    where p.auth_user_id=p_actor and p.employee_code='QPMSAPC17018' and p.role='FO' and p.business='Gurukulam' and p.state='AP'
      and p.is_active and lower(trim(p.status))='active' and p.mobile_access_enabled and f.active and f.school_code='MAPLE-GROVE-DEMO';
  if actor_profile is null then raise sqlstate 'PT403' using message='The demo checklist is not available to this account.'; end if;
  if p_action='access' then return '{"allowed":true}'::jsonb; end if;
  perform pg_advisory_xact_lock(hashtextextended('gurukulam-demo-checklist:'||actor_profile::text,0));
  select * into checkin from gurukulam.checklist_demo_checkins where submitted_by=actor_profile and completed_at is null;
  if p_action='form' then return jsonb_build_object('school_code','MAPLE-GROVE-DEMO','school','Maple Grove Demo School',
    'version',1,'questions',questions,'demo_only',true,'open_visit',case when checkin.id is null then null else jsonb_build_object('id',checkin.id,'checked_in_at',checkin.checked_in_at) end); end if;
  if p_action='check-in' then
    if checkin.id is null then
      if (select count(*) from gurukulam.checklist_demo_checkins where submitted_by=actor_profile)>=100 then raise sqlstate 'PT409' using message='Demo visit limit reached.'; end if;
      insert into gurukulam.checklist_demo_checkins(submitted_by) values(actor_profile) returning * into checkin;
    end if;
    return jsonb_build_object('visit_id',checkin.id,'checked_in_at',checkin.checked_in_at,'demo_only',true);
  end if;
  if (p_input->>'version') is distinct from '1'
      or p_input->>'request_id' is null or p_input->>'request_id' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or p_input->>'visit_id' is null or p_input->>'visit_id' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or jsonb_typeof(submitted_answers) is distinct from 'object'
      or coalesce(p_input->>'school_code','MAPLE-GROVE-DEMO')<>'MAPLE-GROVE-DEMO' then
    raise sqlstate 'PT400' using message='Complete the Maple Grove demo checklist.';
  end if;
  if (select count(*) from jsonb_object_keys(submitted_answers))<>jsonb_array_length(questions)
      or exists(select 1 from jsonb_array_elements(questions) q where coalesce(submitted_answers->>(q->>'key'),'') not in ('yes','no','not_applicable')) then
    raise sqlstate 'PT400' using message='Answer all 20 demo checklist items.';
  end if;
  req:=(p_input->>'request_id')::uuid;
  v_id:=(p_input->>'visit_id')::uuid;
  select * into receipt from gurukulam.checklist_demo_submissions where submitted_by=actor_profile and request_id=req;
  if not found then
    if checkin.id is null or checkin.id<>v_id then raise sqlstate 'PT409' using message='Check in to open the demo checklist.'; end if;
    if (select count(*) from gurukulam.checklist_demo_submissions where submitted_by=actor_profile)>=100 then
      raise sqlstate 'PT409' using message='This demo has reached its submission limit.';
    end if;
    insert into gurukulam.checklist_demo_submissions(submitted_by,request_id,visit_id,answers)
      values(actor_profile,req,v_id,submitted_answers) returning * into receipt;
    update gurukulam.checklist_demo_checkins set completed_at=statement_timestamp() where id=v_id;
  elsif receipt.answers is distinct from submitted_answers or receipt.visit_id<>v_id then
    raise sqlstate 'PT409' using message='This request already belongs to another demo checklist.';
  end if;
  return jsonb_build_object('id',receipt.id,'submitted_at',receipt.submitted_at,'demo_only',true);
end;
$demo$;
revoke all on function public.gurukulam_demo_checklist_submission(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.gurukulam_demo_checklist_submission(uuid,text,jsonb) to service_role;
