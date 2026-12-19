-- Draft / pilot only. No existing rows, policies, Field Officer, or finance tables are changed.
begin;
create schema qpms_mis_travel;
revoke all on schema qpms_mis_travel from public, anon, authenticated;

create table qpms_mis_travel.entitlements (
  profile_id uuid primary key references public.profiles(id),
  enabled boolean not null default false,
  approval_reference text not null check (length(trim(approval_reference)) between 3 and 200),
  created_at timestamptz not null default now()
);
create table qpms_mis_travel.days (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id),
  work_date date not null,
  start_key uuid not null,
  started_at timestamptz not null,
  ended_at timestamptz,
  end_source text check(end_source in ('user','last_known')),
  measured_m double precision not null default 0 check (measured_m >= 0),
  point_count integer not null default 0 check(point_count between 0 and 12000),
  segment_count integer not null default 0 check(segment_count >= 0),
  gap_count integer not null default 0 check(gap_count >= 0),
  last_recorded_at timestamptz,
  last_usable_at timestamptz,
  anchor_lat double precision,
  anchor_lon double precision,
  anchor_at timestamptz,
  unique(profile_id, work_date),
  unique(profile_id, start_key),
  check((ended_at is null) = (end_source is null)),
  check(ended_at is null or ended_at >= started_at)
);
create unique index mis_travel_one_open_day on qpms_mis_travel.days(profile_id) where ended_at is null;
create table qpms_mis_travel.points (
  day_id uuid not null references qpms_mis_travel.days(id) on delete cascade,
  point_key uuid not null,
  recorded_at timestamptz not null,
  lat double precision not null check(lat between -90 and 90),
  lon double precision not null check(lon between -180 and 180),
  accuracy_m double precision not null check(accuracy_m > 0 and accuracy_m <= 1000),
  primary key(day_id, point_key)
);
alter table qpms_mis_travel.entitlements enable row level security;
alter table qpms_mis_travel.days enable row level security;
alter table qpms_mis_travel.points enable row level security;
revoke all on all tables in schema qpms_mis_travel from public, anon, authenticated;

-- Never serialize an entire row: coordinates, actor IDs and internal counters stay private.
create function qpms_mis_travel.summary(d qpms_mis_travel.days)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'day_id', d.id, 'work_date', d.work_date, 'started_at', d.started_at, 'ended_at', d.ended_at,
    'end_source', d.end_source, 'last_fix_at', d.last_usable_at,
    'km', case when d.segment_count > 0 then pg_catalog.round((d.measured_m/1000)::numeric,3) end,
    'coverage', case when d.segment_count = 0 then 'insufficient_gps'
      when d.gap_count > 0 or (d.ended_at is not null and d.ended_at - d.last_usable_at > interval '5 minutes')
        then 'partial' else 'recorded' end
  )
$$;
revoke all on function qpms_mis_travel.summary(qpms_mis_travel.days) from public, anon, authenticated;

-- One mobile API. The subject always comes from the authenticated token, not from input.
create function public.rpc_mis_my_travel_v1(
  p_action text, p_day_id uuid default null, p_start_key uuid default null, p_points jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  subject_id uuid := auth.uid();
  actor_id uuid;
  clock_at timestamptz := statement_timestamp();
  work_day date := (clock_at at time zone 'Asia/Kolkata')::date;
  d qpms_mis_travel.days;
  v_existing qpms_mis_travel.points;
  point jsonb;
  v_point_key uuid;
  fix_at timestamptz;
  lat double precision;
  lon double precision;
  accuracy double precision;
  seconds double precision;
  delta double precision;
  h double precision;
  history jsonb;
begin
  if subject_id is null then raise exception using errcode='42501', message='Sign in to use My Travel.'; end if;
  if p_action is null or p_action not in ('status','history','start','append','end')
    or (p_action in ('append','end')) <> (p_day_id is not null)
    or (p_action = 'start') <> (p_start_key is not null)
    or (p_points is not null and p_action not in ('append','end'))
    or (p_action='append' and p_points is null) then
    raise exception using errcode='22023', message='Invalid My Travel action or parameters.';
  end if;
  -- Lock the grant to serialize one person's uploads, revocation and End Day.
  -- Expected role, business, mobile access and active assignment must still match on every call.
  select p.id into actor_id
  from qpms_mis_travel.entitlements e
  join public.profiles p on p.id=e.profile_id
  join public.retail_mis_assignments a on a.profile_id=p.id
    and a.auth_user_id=p.auth_user_id and a.employee_code=p.employee_code and a.role=p.role
  where p.auth_user_id=subject_id and e.enabled and p.is_active is true and p.mobile_access_enabled is true
    and pg_catalog.upper(p.status)='ACTIVE' and p.business='Reliance Retail'
    and p.role in ('MIS_HK','MIS_MEPC','CENTRAL_MIS','MIS_OOS') and a.active is true
    and case when p.role='CENTRAL_MIS' then cardinality(a.states)=0
      else cardinality(a.states)>0 and array_position(a.states,null) is null
        and a.states <@ array['AP-1','AP-2','KA','KL','TG','TN','PY']::text[]
    end
  for update of e for share of p,a;
  if actor_id is null then
    if p_action='status' then return jsonb_build_object('enabled',false); end if;
    raise exception using errcode='42501', message='My Travel is not enabled for this account.';
  end if;
  if p_action in ('status','start') then
    if p_action='start' then
      select * into d from qpms_mis_travel.days x where x.profile_id=actor_id and x.start_key=p_start_key;
      if found then return qpms_mis_travel.summary(d); end if;
    end if;
    select * into d from qpms_mis_travel.days x where x.profile_id=actor_id and x.ended_at is null;
    if p_action='status' then
      return jsonb_build_object('enabled',true,'work_date',work_day,'active_day',case when d.id is not null then qpms_mis_travel.summary(d) end);
    end if;
    if d.id is not null then
      raise exception using errcode='23505', message='An existing work day must be ended first.';
    end if;
    insert into qpms_mis_travel.days(profile_id,work_date,start_key,started_at)
    values(actor_id,work_day,p_start_key,clock_at) returning * into d;
    return qpms_mis_travel.summary(d);
  end if;
  if p_action='history' then
    select jsonb_agg(qpms_mis_travel.summary(x) order by x.work_date desc) into history
    from (select * from qpms_mis_travel.days where profile_id=actor_id order by work_date desc limit 60) x;
    return coalesce(history,'[]'::jsonb);
  end if;
  select * into d from qpms_mis_travel.days x where x.id=p_day_id and x.profile_id=actor_id for update;
  if d.id is null then raise exception using errcode='42501', message='Work day unavailable.'; end if;
  if p_points is not null then
    if jsonb_typeof(p_points)<>'array' then
      raise exception using errcode='22023', message='GPS points must be an array.';
    end if;
    if jsonb_array_length(p_points)>100 or (p_action='append' and jsonb_array_length(p_points)=0) then
      raise exception using errcode='22023', message='Send 1 to 100 GPS points per batch.';
    end if;
    -- Process in client-supplied time order. Existing immutable IDs can be retried.
    for point in select value from jsonb_array_elements(p_points) loop
      if jsonb_typeof(point) is distinct from 'object'
        or jsonb_typeof(point->'id') is distinct from 'string'
        or jsonb_typeof(point->'recorded_at') is distinct from 'string'
        or jsonb_typeof(point->'lat') is distinct from 'number'
        or jsonb_typeof(point->'lon') is distinct from 'number'
        or jsonb_typeof(point->'accuracy_m') is distinct from 'number'
        or (point->>'recorded_at') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then
        raise exception using errcode='22023', message='Invalid GPS point.';
      end if;
      v_point_key := (point->>'id')::uuid; fix_at := (point->>'recorded_at')::timestamptz;
      lat := (point->>'lat')::double precision; lon := (point->>'lon')::double precision;
      accuracy := (point->>'accuracy_m')::double precision;
      select * into v_existing from qpms_mis_travel.points x where x.day_id=d.id and x.point_key=v_point_key;
      if found then
        if (v_existing.recorded_at,v_existing.lat,v_existing.lon,v_existing.accuracy_m) is distinct from (fix_at,lat,lon,accuracy) then
          raise exception using errcode='23505', message='A GPS point ID cannot be reused with different data.';
        end if;
        continue;
      end if;
      if d.ended_at is not null or clock_at > d.started_at + interval '48 hours'
        or fix_at < d.started_at or fix_at > clock_at or (fix_at at time zone 'Asia/Kolkata')::date<>d.work_date
        or (d.last_recorded_at is not null and fix_at <= d.last_recorded_at)
        or d.point_count>=12000 or lat not between -90 and 90 or lon not between -180 and 180
        or accuracy<=0 or accuracy>1000 then
        raise exception using errcode='22023', message='GPS point is outside the active work day or accepted range.';
      end if;
      insert into qpms_mis_travel.points values(d.id,v_point_key,fix_at,lat,lon,accuracy);
      d.point_count := d.point_count+1;
      d.last_recorded_at := fix_at;
      if accuracy > 75 then
        d.gap_count := d.gap_count+1;
        d.anchor_at := null;
        continue;
      end if;
      if d.anchor_at is not null then
        seconds := extract(epoch from fix_at-d.anchor_at);
        h := power(sin(radians(lat-d.anchor_lat)/2),2)
          + cos(radians(d.anchor_lat))*cos(radians(lat))*power(sin(radians(lon-d.anchor_lon)/2),2);
        delta := 12742000 * asin(sqrt(least(1::double precision,greatest(0::double precision,h))));
        if seconds>300 or delta>greatest(30,seconds*50) then
          d.gap_count := d.gap_count+1;
        else
          d.segment_count := d.segment_count+1;
          if delta>=greatest(8,least(20,accuracy/2)) then d.measured_m:=d.measured_m+delta; end if;
        end if;
      elsif d.last_usable_at is null and fix_at-d.started_at>interval '5 minutes' then
        d.gap_count := d.gap_count+1;
      end if;
      d.anchor_at := fix_at; d.anchor_lat := lat; d.anchor_lon := lon;
      d.last_usable_at := fix_at;
    end loop;
  end if;
  if p_action='end' and d.ended_at is null then
    d.end_source := case when d.work_date=work_day then 'user' else 'last_known' end;
    d.ended_at := case when d.work_date=work_day then clock_at else coalesce(d.last_usable_at,d.started_at) end;
    -- Once closed, history and immutable retries need no coordinate anchor.
    d.anchor_lat := null;
    d.anchor_lon := null;
    d.anchor_at := null;
  end if;
  update qpms_mis_travel.days set
    ended_at=d.ended_at,end_source=d.end_source,measured_m=d.measured_m,point_count=d.point_count,
    segment_count=d.segment_count,gap_count=d.gap_count,last_recorded_at=d.last_recorded_at,
    last_usable_at=d.last_usable_at,anchor_at=d.anchor_at,anchor_lat=d.anchor_lat,anchor_lon=d.anchor_lon
  where id=d.id;
  return qpms_mis_travel.summary(d);
end
$$;
revoke all on function public.rpc_mis_my_travel_v1(text,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.rpc_mis_my_travel_v1(text,uuid,uuid,jsonb) to authenticated;
commit;
