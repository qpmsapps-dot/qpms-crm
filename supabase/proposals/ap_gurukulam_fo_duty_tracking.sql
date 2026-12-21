-- Review-only until the approved one-FO, duty-hours pilot. No rows are seeded.
create table gurukulam.fo_tracking_officers (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  active boolean not null default false
);
create table gurukulam.fo_tracking_viewers (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  active boolean not null default false
);
create table gurukulam.fo_tracking_duties (
  id uuid primary key default gen_random_uuid(),
  fo_profile_id uuid not null references public.profiles(id),
  duty_date date not null,
  started_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > started_at and expires_at <= started_at+interval '16 hours'),
  ended_at timestamptz check (ended_at >= started_at),
  last_latitude double precision not null check (last_latitude between -90 and 90),
  last_longitude double precision not null check (last_longitude between -180 and 180),
  last_recorded_at timestamptz not null,
  unique (fo_profile_id,duty_date)
);
create table gurukulam.fo_tracking_visits (
  id uuid primary key default gen_random_uuid(),
  duty_id uuid not null references gurukulam.fo_tracking_duties(id),
  school_code text not null references gurukulam.schools(code) check(school_code <> 'MAPLE-GROVE-DEMO'),
  checked_in_at timestamptz not null,
  check_in_latitude double precision not null check(check_in_latitude between -90 and 90),
  check_in_longitude double precision not null check(check_in_longitude between -180 and 180),
  checked_out_at timestamptz check(checked_out_at >= checked_in_at),
  check_out_latitude double precision check(check_out_latitude between -90 and 90),
  check_out_longitude double precision check(check_out_longitude between -180 and 180),
  check ((checked_out_at is null) = (check_out_latitude is null) and (checked_out_at is null) = (check_out_longitude is null))
);
create unique index fo_tracking_one_open_visit on gurukulam.fo_tracking_visits(duty_id) where checked_out_at is null;
alter table gurukulam.fo_tracking_officers enable row level security;
alter table gurukulam.fo_tracking_viewers enable row level security;
alter table gurukulam.fo_tracking_duties enable row level security;
alter table gurukulam.fo_tracking_visits enable row level security;
revoke all on gurukulam.fo_tracking_officers,gurukulam.fo_tracking_viewers,gurukulam.fo_tracking_duties,
  gurukulam.fo_tracking_visits from public,anon,authenticated;
grant select on gurukulam.fo_tracking_officers,gurukulam.fo_tracking_viewers,gurukulam.fo_tracking_duties,
  gurukulam.fo_tracking_visits to service_role;
grant insert,update on gurukulam.fo_tracking_duties,gurukulam.fo_tracking_visits to service_role;

-- School pins are submitted by assigned officers and independently verified once.
-- Existing pins cannot be overwritten through the FO API.
create table gurukulam.fo_tracking_sites (
  school_code text primary key references gurukulam.schools(code) check(school_code <> 'MAPLE-GROVE-DEMO'),
  submitted_by uuid not null references public.profiles(id),
  latitude double precision not null check(latitude between -90 and 90),
  longitude double precision not null check(longitude between -180 and 180),
  accuracy_m double precision not null check(accuracy_m > 0 and accuracy_m <= 50),
  captured_at timestamptz not null,
  verified_by uuid references public.profiles(id),
  verified_at timestamptz,
  check((verified_by is null)=(verified_at is null)),
  check(verified_by is distinct from submitted_by)
);
create table gurukulam.fo_tracking_site_reviewers (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  active boolean not null default false
);
alter table gurukulam.fo_tracking_sites enable row level security;
alter table gurukulam.fo_tracking_site_reviewers enable row level security;
revoke all on gurukulam.fo_tracking_sites,gurukulam.fo_tracking_site_reviewers from public,anon,authenticated;
grant select on gurukulam.fo_tracking_sites,gurukulam.fo_tracking_site_reviewers to service_role;
grant insert on gurukulam.fo_tracking_sites to service_role;
grant update(verified_by,verified_at) on gurukulam.fo_tracking_sites to service_role;

-- Existing router authenticates every actor; SQL independently checks the tracking grant.
create function public.gurukulam_fo_duty_tracking(p_actor uuid,p_surface text,p_action text,p_input jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $duty$
declare
  actor_profile uuid;
  t_now timestamptz := statement_timestamp();
  ist_today date := (statement_timestamp() at time zone 'Asia/Kolkata')::date;
  report_day date;
  duty gurukulam.fo_tracking_duties%rowtype;
  visit gurukulam.fo_tracking_visits%rowtype;
  site gurukulam.fo_tracking_sites%rowtype;
  distance_m double precision;
  school text := p_input->>'school_code';
  lat double precision;
  lon double precision;
  fix_at timestamptz;
  open_duty boolean;
begin
  if not exists(select 1 from gurukulam.clients where code='AP_GURUKULAM' and active)
  then raise sqlstate 'PT404' using message='Gurukulam tracking is unavailable.'; end if;
  if p_surface='head-office' and p_action='verify-site' then
    select p.id into actor_profile from public.profiles p
    join gurukulam.fo_tracking_site_reviewers g on g.profile_id=p.id
    where p.auth_user_id=p_actor and p.is_active and lower(trim(p.status))='active'
      and p.business='Gurukulam' and p.state='AP' and p.web_access_enabled and g.active;
    if actor_profile is null then raise sqlstate 'PT403' using message='School pin reviewer access is required.'; end if;
    update gurukulam.fo_tracking_sites s set verified_by=actor_profile,verified_at=t_now
      where s.school_code=school and s.verified_at is null and s.submitted_by<>actor_profile
        and exists(select 1 from gurukulam.schools r where r.code=school and r.active and r.client_code='AP_GURUKULAM');
    if not found then raise sqlstate 'PT409' using message='No eligible pending school pin.'; end if;
    return jsonb_build_object('school_code',school,'site_status','verified');
  end if;
  if p_surface='head-office' and p_action in('access','list') then
    select p.id into actor_profile from public.profiles p join gurukulam.fo_tracking_viewers g on g.profile_id=p.id
    where p.auth_user_id=p_actor and p.is_active and lower(trim(p.status))='active' and p.web_access_enabled and g.active
      and p.business='Gurukulam' and p.state='AP';
    if actor_profile is null then raise sqlstate 'PT403' using message='Tracking monitoring access is required.'; end if;
    if p_action='access' then return '{"allowed":true}'::jsonb; end if;
    if (p_input->>'date') is null or (p_input->>'date') !~ '^20[0-9]{2}-(0[1-9]|1[0-2])-([0-2][0-9]|3[01])$' then
      raise sqlstate 'PT400' using message='Choose a valid tracking date.';
    end if;
    begin report_day := (p_input->>'date')::date; exception when datetime_field_overflow then
      raise sqlstate 'PT400' using message='Choose a valid tracking date.';
    end;
    if report_day > ist_today then raise sqlstate 'PT400' using message='Choose today or an earlier date.'; end if;
    return (select jsonb_build_object('officers',coalesce(jsonb_agg(jsonb_build_object(
      'id',p.id,'name',coalesce(nullif(p.display_name,''),nullif(p.full_name,''),p.employee_code,'Field Officer'),
      'status',case when d.id is null then 'not_started' when d.ended_at is null and d.expires_at>t_now then 'on_duty' else 'ended' end,
      'tracking_enabled',coalesce(g.active,false),
      'started_at',d.started_at,'ended_at',d.ended_at,'expires_at',d.expires_at,
      'last_location',case when d.id is null then null else jsonb_build_object(
        'latitude',d.last_latitude,'longitude',d.last_longitude,'recorded_at',d.last_recorded_at
      ) end,
      'school_visits',coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'school',s.name,
        'checked_in_at',v.checked_in_at,'checked_out_at',v.checked_out_at,
        'check_in_location',jsonb_build_object('latitude',v.check_in_latitude,'longitude',v.check_in_longitude),
        'check_out_location',case when v.checked_out_at is null then null else
          jsonb_build_object('latitude',v.check_out_latitude,'longitude',v.check_out_longitude) end
      ) order by v.checked_in_at desc) from gurukulam.fo_tracking_visits v
        join gurukulam.schools s on s.code=v.school_code where v.duty_id=d.id),'[]'::jsonb)
    ) order by p.display_name,p.id),'[]'::jsonb))
    from public.profiles p left join gurukulam.fo_tracking_officers g on g.profile_id=p.id
    left join gurukulam.fo_tracking_duties d on d.fo_profile_id=p.id and d.duty_date=report_day
    where p.is_active and lower(trim(p.status))='active' and p.business='Gurukulam' and p.state='AP'
      and regexp_replace(upper(p.role),'[^A-Z0-9]','','g') in('FO','FIELDOFFICER'));
  end if;
  if p_surface is distinct from 'fo' or p_action is null
    or p_action not in('status','start-day','location','register-site','check-in','check-out','end-day') then
    raise sqlstate 'PT403' using message='Tracking action not allowed.';
  end if;
  select p.id into actor_profile from public.profiles p join gurukulam.fo_tracking_officers g on g.profile_id=p.id
  where p.auth_user_id=p_actor and p.is_active and lower(trim(p.status))='active' and p.mobile_access_enabled
    and p.business='Gurukulam' and p.state='AP' and g.active
    and regexp_replace(upper(p.role),'[^A-Z0-9]','','g') in('FO','FIELDOFFICER');
  if actor_profile is null then raise sqlstate 'PT403' using message='Field Officer tracking access is required.'; end if;

  perform pg_advisory_xact_lock(hashtextextended('gurukulam-fo-duty:' || actor_profile::text,0));
  t_now := clock_timestamp();
  ist_today := (t_now at time zone 'Asia/Kolkata')::date;
  select * into duty from gurukulam.fo_tracking_duties d where d.fo_profile_id=actor_profile and d.duty_date=ist_today;
  open_duty := duty.id is not null and duty.ended_at is null and duty.expires_at>t_now;
  if open_duty then
    select * into visit from gurukulam.fo_tracking_visits v where v.duty_id=duty.id and v.checked_out_at is null;
  end if;

  if p_action='end-day' then
    -- End Day always stops duty location, even if the officer forgot Check Out or lost GPS.
    if open_duty then update gurukulam.fo_tracking_duties set ended_at=t_now where id=duty.id returning * into duty; end if;
    visit := null;
  elsif p_action <> 'status' then
    if p_action='start-day' and duty.id is not null and not open_duty then
      raise sqlstate 'PT409' using message='Your duty has already ended for today.';
    end if;
    if p_action <> 'start-day' and not open_duty then
      raise sqlstate 'PT409' using message='Start Day before recording a location or school visit.';
    end if;
    if p_action in('check-in','register-site') and ((p_action='check-in' and visit.id is not null) or not exists (
      select 1 from gurukulam.fo_assignments f join gurukulam.schools s on s.code=f.school_code
      where f.profile_id=actor_profile and f.active and s.active and s.client_code='AP_GURUKULAM'
        and s.code=school and s.code<>'MAPLE-GROVE-DEMO'
    )) then raise sqlstate 'PT409' using message='Choose an active assigned school. To check in, first close any open visit.'; end if;
    if p_action='check-out' and (visit.id is null or (p_input->>'visit_id') is distinct from visit.id::text) then
      raise sqlstate 'PT409' using message='No matching open school visit.';
    end if;
    if not (p_action='start-day' and open_duty) then
      if jsonb_typeof(p_input->'latitude') is distinct from 'number'
        or jsonb_typeof(p_input->'longitude') is distinct from 'number'
        or jsonb_typeof(p_input->'accuracy_m') is distinct from 'number'
        or p_input->'mocked' is distinct from 'false'::jsonb or (p_input->>'captured_at_ms') is null
        or (p_input->>'captured_at_ms') !~ '^[0-9]{13}$' then
        raise sqlstate 'PT400' using message='Capture a fresh device GPS reading.';
      end if;
      if (p_input->>'latitude')::numeric not between -90 and 90 or (p_input->>'longitude')::numeric not between -180 and 180
        or ((p_input->>'latitude')::numeric=0 and (p_input->>'longitude')::numeric=0)
        or (p_input->>'accuracy_m')::numeric not between 0.01 and 100000 then
        raise sqlstate 'PT400' using message='Invalid device GPS reading.';
      end if;
      lat := (p_input->>'latitude')::double precision;
      lon := (p_input->>'longitude')::double precision;
      fix_at := to_timestamp((p_input->>'captured_at_ms')::double precision/1000);
      if fix_at not between t_now-interval '2 minutes' and t_now+interval '30 seconds' or
        (p_action<>'start-day' and fix_at<duty.started_at) then
        raise sqlstate 'PT400' using message='Capture a fresh GPS reading during your duty.';
      end if;
      if p_action in('register-site','check-in','check-out') then
        if (p_input->>'accuracy_m')::numeric > 50 then
          raise sqlstate 'PT400' using message='Move outdoors and wait for a more accurate GPS fix.';
        end if;
        if p_action='register-site' then
          insert into gurukulam.fo_tracking_sites(school_code,submitted_by,latitude,longitude,accuracy_m,captured_at)
          values(school,actor_profile,lat,lon,(p_input->>'accuracy_m')::double precision,fix_at)
          on conflict(school_code) do nothing;
        else
          select * into site from gurukulam.fo_tracking_sites s
            where s.school_code=case when p_action='check-out' then visit.school_code else school end;
          if site.verified_at is null then
            raise sqlstate 'PT409' using message='Add and verify the school GPS pin before checking in or out.';
          end if;
          distance_m := 6371000 * 2 * asin(sqrt(least(1.0,
            power(sin(radians(lat-site.latitude)/2),2) +
            cos(radians(site.latitude))*cos(radians(lat))*power(sin(radians(lon-site.longitude)/2),2)
          )));
          if distance_m > 150 then
            raise sqlstate 'PT409' using message='You must be within 150 m of the registered school pin.';
          end if;
        end if;
      end if;
      if p_action='start-day' then
        insert into gurukulam.fo_tracking_duties(fo_profile_id,duty_date,started_at,expires_at,last_latitude,last_longitude,last_recorded_at)
        values(actor_profile,ist_today,t_now,least(t_now+interval '16 hours',(ist_today+1)::timestamp at time zone 'Asia/Kolkata'),lat,lon,fix_at)
        returning * into duty;
      elsif p_action='check-in' then
        insert into gurukulam.fo_tracking_visits(duty_id,school_code,checked_in_at,check_in_latitude,check_in_longitude)
        values(duty.id,school,t_now,lat,lon) returning * into visit;
      elsif p_action='check-out' then
        update gurukulam.fo_tracking_visits set checked_out_at=t_now,check_out_latitude=lat,check_out_longitude=lon where id=visit.id;
        visit := null;
      end if;
      if fix_at>duty.last_recorded_at and (p_action<>'location' or fix_at>=duty.last_recorded_at+interval '30 seconds') then
        update gurukulam.fo_tracking_duties set last_latitude=lat,last_longitude=lon,last_recorded_at=fix_at where id=duty.id returning * into duty;
      end if;
    end if;
  end if;
  return jsonb_build_object('duty',case when duty.id is null then null else jsonb_build_object(
    'id',duty.id,'status',case when duty.ended_at is null and t_now<duty.expires_at then 'on_duty' else 'ended' end,
    'started_at',duty.started_at,'ended_at',duty.ended_at,'expires_at',duty.expires_at,
    'last_location',jsonb_build_object('latitude',duty.last_latitude,'longitude',duty.last_longitude,'recorded_at',duty.last_recorded_at)) end,
    'open_visit',case when visit.id is null then null else jsonb_build_object(
      'id',visit.id,'school_code',visit.school_code,'checked_in_at',visit.checked_in_at) end,
    'schools',case when p_action in('status','register-site') then (select coalesce(jsonb_agg(jsonb_build_object(
      'code',s.code,'name',s.name,'site_status',case when a.verified_at is not null then 'verified'
        when a.school_code is not null then 'pending' else 'not_registered' end)
      order by s.name,s.code),'[]'::jsonb) from gurukulam.fo_assignments f join gurukulam.schools s on s.code=f.school_code
      left join gurukulam.fo_tracking_sites a on a.school_code=s.code
      where f.profile_id=actor_profile and f.active and s.active and s.client_code='AP_GURUKULAM' and s.code<>'MAPLE-GROVE-DEMO')
      else '[]'::jsonb end);
end;
$duty$;
revoke all on function public.gurukulam_fo_duty_tracking(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.gurukulam_fo_duty_tracking(uuid,text,text,jsonb) to service_role;

-- Wrap the existing checklist transaction with the same officer lock as Check Out.
-- Install only after the core visit checklist proposal.
create function public.gurukulam_tracked_visit_checklist(p_actor uuid,p_action text,p_input jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $gate$
declare
  actor_profile uuid;
  checked_school text;
  checked_visit uuid;
  result jsonb;
begin
  if p_action is null or p_action not in('form','submit') then raise sqlstate 'PT403' using message='Checklist action not allowed.'; end if;
  select p.id into actor_profile from public.profiles p join gurukulam.fo_tracking_officers g on g.profile_id=p.id
  where p.auth_user_id=p_actor and p.is_active and lower(trim(p.status))='active' and p.mobile_access_enabled
    and p.business='Gurukulam' and p.state='AP' and g.active
    and regexp_replace(upper(p.role),'[^A-Z0-9]','','g') in('FO','FIELDOFFICER');
  if actor_profile is null then raise sqlstate 'PT403' using message='Field Officer tracking access is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('gurukulam-fo-duty:' || actor_profile::text,0));
  select v.school_code,v.id into checked_school,checked_visit from gurukulam.fo_tracking_duties d
  join gurukulam.fo_tracking_visits v on v.duty_id=d.id and v.checked_out_at is null
  where d.fo_profile_id=actor_profile and d.ended_at is null and d.expires_at>clock_timestamp();
  if checked_school is null then raise sqlstate 'PT409' using message='Check in at a school to open its checklist.'; end if;
  if p_action='submit' and (p_input->>'school_code' is distinct from checked_school or
    p_input->>'visit_id' is distinct from checked_visit::text) then
    raise sqlstate 'PT409' using message='The checklist is locked to the current school visit.';
  end if;
  result := public.gurukulam_visit_checklist_api(p_actor,'fo',p_action,p_input);
  if p_action='form' then
    result := result || jsonb_build_object('locked_school',checked_school,'visit_id',checked_visit,'schools',
      (select coalesce(jsonb_agg(s),'[]'::jsonb) from jsonb_array_elements(result->'schools') s where s->>'code'=checked_school));
  end if;
  return result;
end;
$gate$;
revoke all on function public.gurukulam_tracked_visit_checklist(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.gurukulam_tracked_visit_checklist(uuid,text,jsonb) to service_role;
