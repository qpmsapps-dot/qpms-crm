begin;

-- Prerequisites: base AP Gurukulam ticketing and tickets-only web proposals.
-- No school, template, monitor, or submission is activated or seeded here.
create table gurukulam.visit_checklist_templates (
  version integer primary key check (version > 0),
  active boolean not null default false
);
create unique index gurukulam_visit_checklist_one_active
  on gurukulam.visit_checklist_templates (active) where active;
create table gurukulam.visit_checklist_questions (
  version integer not null references gurukulam.visit_checklist_templates(version),
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(trim(label)) between 1 and 180),
  position integer not null check (position between 1 and 50),
  primary key (version, key),
  unique (version, position)
);
create table gurukulam.visit_checklist_monitor_schools (
  profile_id uuid not null references gurukulam.head_office(profile_id) on delete cascade,
  school_code text not null references gurukulam.schools(code) check (school_code <> 'MAPLE-GROVE-DEMO'),
  primary key (profile_id, school_code)
);
create table gurukulam.visit_checklist_submissions (
  id uuid primary key default gen_random_uuid(),
  fo_profile_id uuid not null references public.profiles(id),
  school_code text not null references gurukulam.schools(code) check (school_code <> 'MAPLE-GROVE-DEMO'),
  request_id uuid not null,
  version integer not null references gurukulam.visit_checklist_templates(version),
  answers jsonb not null check (jsonb_typeof(answers) = 'object'),
  question_snapshot jsonb not null check (jsonb_typeof(question_snapshot) = 'array'),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision not null check (accuracy_m > 0 and accuracy_m <= 100000),
  captured_at timestamptz not null,
  submitted_at timestamptz not null default statement_timestamp(),
  check (latitude <> 0 or longitude <> 0),
  check (captured_at between submitted_at - interval '2 minutes' and submitted_at + interval '30 seconds'),
  unique (fo_profile_id, request_id)
);
create index gurukulam_visit_checklist_school_time_idx
  on gurukulam.visit_checklist_submissions (school_code, submitted_at desc, id desc);

alter table gurukulam.visit_checklist_templates enable row level security;
alter table gurukulam.visit_checklist_questions enable row level security;
alter table gurukulam.visit_checklist_monitor_schools enable row level security;
alter table gurukulam.visit_checklist_submissions enable row level security;
revoke all on gurukulam.visit_checklist_templates, gurukulam.visit_checklist_questions,
  gurukulam.visit_checklist_monitor_schools, gurukulam.visit_checklist_submissions from public, anon, authenticated;
grant select on gurukulam.visit_checklist_templates, gurukulam.visit_checklist_questions,
  gurukulam.visit_checklist_monitor_schools, gurukulam.visit_checklist_submissions to service_role;
grant insert on gurukulam.visit_checklist_submissions to service_role;

create function public.gurukulam_visit_checklist_api(
  actor_id uuid, surface text, operation text, input jsonb default '{}'::jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $checklist$
declare
  actor_profile uuid;
  requested_school text := input->>'school_code';
  request_key uuid;
  checklist_version integer;
  questions jsonb;
  submitted_answers jsonb := input->'answers';
  lat double precision;
  lon double precision;
  accuracy double precision;
  fix_time timestamptz;
  saved gurukulam.visit_checklist_submissions%rowtype;
  page_offset integer;
begin
  if not exists (select 1 from gurukulam.clients where code = 'AP_GURUKULAM' and active) then
    raise sqlstate 'PT404' using message = 'Gurukulam Checklist is unavailable.';
  end if;

  if surface = 'head-office' and operation = 'list' then
    select p.id into actor_profile
      from public.profiles p join gurukulam.head_office h on h.profile_id = p.id
      where p.auth_user_id = actor_id and p.is_active and lower(trim(p.status)) = 'active'
        and p.web_access_enabled and h.active and h.tickets_only_web
        and p.role = 'Branch Head' and p.business = 'Gurukulam' and p.state = 'AP';
    if actor_profile is null or not exists (
      select 1 from gurukulam.visit_checklist_monitor_schools m where m.profile_id = actor_profile
    ) then
      raise sqlstate 'PT403' using message = 'Checklist monitoring access is required.';
    end if;
    if input->>'offset' is null or input->>'offset' !~ '^[0-9]{1,6}$' then
      raise sqlstate 'PT400' using message = 'Invalid checklist page.';
    end if;
    page_offset := (input->>'offset')::integer;
    return (
      select coalesce(jsonb_agg(to_jsonb(v) order by v.submitted_at desc, v.id desc), '[]'::jsonb)
      from (
        select c.id, s.name as school, s.code as school_code,
          coalesce(nullif(p.display_name, ''), nullif(p.full_name, ''), p.employee_code, 'Field Officer') as officer,
          c.version, c.answers, c.question_snapshot as questions, c.latitude, c.longitude,
          c.accuracy_m, c.captured_at, c.submitted_at
        from gurukulam.visit_checklist_submissions c
        join gurukulam.schools s on s.code = c.school_code and s.client_code = 'AP_GURUKULAM'
        join public.profiles p on p.id = c.fo_profile_id
        join gurukulam.visit_checklist_monitor_schools m
          on m.school_code = c.school_code and m.profile_id = actor_profile
        order by c.submitted_at desc, c.id desc limit 51 offset page_offset
      ) v
    );
  end if;

  if surface is distinct from 'fo' or operation is null or operation not in ('form','submit') then
    raise sqlstate 'PT403' using message = 'This checklist action is unavailable.';
  end if;
  select p.id into actor_profile from public.profiles p
    where p.auth_user_id = actor_id and p.is_active and lower(trim(p.status)) = 'active'
      and p.mobile_access_enabled and lower(trim(p.business)) = 'gurukulam'
      and regexp_replace(upper(p.role), '[^A-Z0-9]', '', 'g') in ('FO', 'FIELDOFFICER');
  if actor_profile is null then
    raise sqlstate 'PT403' using message = 'Field Officer access is required.';
  end if;

  select t.version into checklist_version from gurukulam.visit_checklist_templates t where t.active;
  select coalesce(jsonb_agg(jsonb_build_object('key',q.key,'label',q.label) order by q.position),'[]'::jsonb)
    into questions from gurukulam.visit_checklist_questions q where q.version = checklist_version;

  if operation = 'form' then
    return jsonb_build_object('version', checklist_version, 'questions', questions, 'schools', (
      select coalesce(jsonb_agg(jsonb_build_object('code',s.code,'name',s.name,'district',s.district)
        order by s.name,s.code), '[]'::jsonb)
      from gurukulam.fo_assignments f join gurukulam.schools s on s.code = f.school_code
      where f.profile_id = actor_profile and f.active and s.active
        and s.client_code = 'AP_GURUKULAM' and s.code <> 'MAPLE-GROVE-DEMO'
    ));
  end if;

  if not exists (
    select 1 from gurukulam.fo_assignments f join gurukulam.schools s on s.code = f.school_code
    where f.profile_id = actor_profile and f.active and s.active and s.client_code = 'AP_GURUKULAM'
      and s.code = requested_school and s.code <> 'MAPLE-GROVE-DEMO'
  ) then
    raise sqlstate 'PT403' using message = 'Choose an active school assigned to your account.';
  end if;

  if input->>'request_id' is null or input->>'request_id' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or input->>'version' is null or input->>'version' !~ '^[1-9][0-9]{0,8}$'
    or jsonb_typeof(submitted_answers) is distinct from 'object' then
    raise sqlstate 'PT400' using message = 'Invalid checklist submission.';
  end if;
  if jsonb_typeof(input->'latitude') is distinct from 'number'
    or jsonb_typeof(input->'longitude') is distinct from 'number'
    or jsonb_typeof(input->'accuracy_m') is distinct from 'number'
    or input->'mocked' is distinct from 'false'::jsonb
    or input->>'captured_at_ms' is null or input->>'captured_at_ms' !~ '^[0-9]{13}$' then
    raise sqlstate 'PT400' using message = 'Capture a current device GPS reading before submitting.';
  end if;
  -- Check numeric ranges before converting to float, so even extremely large inputs fail cleanly.
  if (input->>'latitude')::numeric not between -90 and 90
    or (input->>'longitude')::numeric not between -180 and 180
    or ((input->>'latitude')::numeric = 0 and (input->>'longitude')::numeric = 0)
    or (input->>'accuracy_m')::numeric <= 0 or (input->>'accuracy_m')::numeric > 100000 then
    raise sqlstate 'PT400' using message = 'Invalid device GPS reading.';
  end if;

  request_key := (input->>'request_id')::uuid;
  lat := (input->>'latitude')::double precision;
  lon := (input->>'longitude')::double precision;
  accuracy := (input->>'accuracy_m')::double precision;
  fix_time := to_timestamp((input->>'captured_at_ms')::double precision / 1000);
  select * into saved from gurukulam.visit_checklist_submissions c
    where c.fo_profile_id = actor_profile and c.request_id = request_key;
  if not found then
    if fix_time not between statement_timestamp() - interval '2 minutes'
        and statement_timestamp() + interval '30 seconds' then
      raise sqlstate 'PT400' using message = 'Capture a fresh device GPS reading before submitting.';
    end if;
    if checklist_version is null or questions = '[]'::jsonb then
      raise sqlstate 'PT409' using message = 'No approved checklist is available.';
    end if;
    if checklist_version <> (input->>'version')::integer then
      raise sqlstate 'PT409' using message = 'The checklist changed. Reload it before submitting.';
    end if;
    if (select count(*) from jsonb_object_keys(submitted_answers)) <> jsonb_array_length(questions)
      or exists(select 1 from jsonb_array_elements(questions) q
        where coalesce(submitted_answers->>(q->>'key'), '') not in ('yes','no','not_applicable')) then
      raise sqlstate 'PT400' using message = 'Answer every checklist question before submitting.';
    end if;
    insert into gurukulam.visit_checklist_submissions
      (fo_profile_id, school_code, request_id, version, answers, question_snapshot,
       latitude, longitude, accuracy_m, captured_at)
      values (actor_profile, requested_school, request_key, checklist_version, submitted_answers, questions,
        lat, lon, accuracy, fix_time)
      on conflict (fo_profile_id, request_id) do nothing;
    select * into strict saved from gurukulam.visit_checklist_submissions c
      where c.fo_profile_id = actor_profile and c.request_id = request_key;
  end if;
  if saved.school_code is distinct from requested_school or saved.version is distinct from (input->>'version')::integer
    or saved.answers is distinct from submitted_answers or saved.latitude is distinct from lat
    or saved.longitude is distinct from lon or saved.accuracy_m is distinct from accuracy
    or saved.captured_at is distinct from fix_time then
    raise sqlstate 'PT409' using message = 'This request already belongs to another school visit.';
  end if;
  return jsonb_build_object('id',saved.id,'submitted_at',saved.submitted_at);
end;
$checklist$;
revoke all on function public.gurukulam_visit_checklist_api(uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_visit_checklist_api(uuid,text,text,jsonb) to service_role;
commit;
