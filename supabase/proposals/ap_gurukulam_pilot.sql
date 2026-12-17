begin;

-- Apply after ap_gurukulam_ticketing.sql. This change neither provisions nor activates a client.
alter table gurukulam.tickets add column cancelled_at timestamptz, add column cancelled_by uuid;
-- Remove the original generated lifecycle checks by their definitions.
do $$
declare c record;
begin
  for c in select conname from pg_catalog.pg_constraint
    where conrelid = 'gurukulam.tickets'::regclass and contype = 'c'
      and (pg_get_constraintdef(oid) like 'CHECK ((status = ANY%'
        or pg_get_constraintdef(oid) like '% IS NOT NULL) = (status%')
  loop
    execute format('alter table gurukulam.tickets drop constraint %I', c.conname);
  end loop;
end;
$$;
alter table gurukulam.tickets
  add constraint gurukulam_pilot_status check (status in ('open', 'accepted', 'closed', 'cancelled')),
  add constraint gurukulam_pilot_work_started check (
    status = 'closed' or (accepted_at is not null) = (status = 'accepted')),
  add constraint gurukulam_pilot_close check ((closed_at is not null) = (status = 'closed')
    and (after_photo is not null) = (status = 'closed')
    and (resolution is null or status = 'closed')),
  add constraint gurukulam_pilot_cancel check (
    (cancelled_at is not null) = (status = 'cancelled')
    and (cancelled_by is not null) = (status = 'cancelled')
    and (cancelled_by is null or cancelled_by = requester_auth_id));

create table gurukulam.requester_sessions (
  token_hash text primary key,
  auth_user_id uuid not null references gurukulam.requesters(auth_user_id) on delete cascade,
  school_code text not null references gurukulam.schools(code),
  expires_at timestamptz not null default (now() + interval '12 hours')
);
create index on gurukulam.requester_sessions (auth_user_id);
create table gurukulam.push_devices (
  token text primary key check (length(token) between 1 and 4096),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  registered_at timestamptz not null default now()
);
create index on gurukulam.push_devices (profile_id, registered_at desc);
create table gurukulam.assignment_alerts (
  ticket_id uuid primary key references gurukulam.tickets(id),
  profile_id uuid not null references public.profiles(id),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  completed_at timestamptz
);
create index on gurukulam.assignment_alerts (next_attempt_at) where completed_at is null;
alter table gurukulam.requester_sessions enable row level security;
alter table gurukulam.push_devices enable row level security;
alter table gurukulam.assignment_alerts enable row level security;

-- Phone lookup checks entitlement before requesting an SMS. A successful SMS verification
-- must supply the same Auth user ID before the server can issue a session.
create function public.gurukulam_requester_auth(action text, phone text, actor uuid, token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare permitted record;
begin
  select r.auth_user_id, r.school_code into permitted
    from gurukulam.requesters r join gurukulam.schools s on s.code = r.school_code
    join gurukulam.clients c on c.code = s.client_code
    join auth.users u on u.id = r.auth_user_id
    where r.active and s.active and c.active and case
      when action = 'lookup' then u.phone = ltrim(gurukulam_requester_auth.phone, '+')
      when action = 'issue' then u.phone = ltrim(gurukulam_requester_auth.phone, '+') and r.auth_user_id = actor
        and u.phone_confirmed_at is not null
      when action = 'session' then exists (
        select 1 from gurukulam.requester_sessions g
        where g.token_hash = gurukulam_requester_auth.token_hash and g.expires_at > now()
          and g.auth_user_id = r.auth_user_id and g.school_code = s.code
      )
      else false end;
  if not found then return null; end if;
  if action = 'issue' then
    delete from gurukulam.requester_sessions g
      where g.auth_user_id = permitted.auth_user_id and g.expires_at <= now();
    insert into gurukulam.requester_sessions (token_hash, auth_user_id, school_code)
      values (token_hash, permitted.auth_user_id, permitted.school_code);
  end if;
  return to_jsonb(permitted);
end;
$$;

-- Claim with a lease, then finish or retry. Pending work is eligible only for the
-- current assigned FO, with a recently registered device.
create function public.gurukulam_assignment_alert(action text, target uuid default null, pilot_school text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare alert record;
begin
  if action = 'complete' then
    update gurukulam.assignment_alerts set completed_at = now() where ticket_id = target;
    return null;
  end if;
  if action <> 'claim' then return null; end if;
  select a.ticket_id, device.token, p.auth_user_id into alert
    from gurukulam.assignment_alerts a
    join gurukulam.tickets t on t.id = a.ticket_id
    join gurukulam.schools s on s.code = t.school_code and s.active
    join gurukulam.clients c on c.code = s.client_code and c.active
    join gurukulam.school_routing r on r.code = s.code and r.assignee_id = a.profile_id
    join public.profiles p on p.id = a.profile_id
    join lateral (select d.token from gurukulam.push_devices d
      where d.profile_id = a.profile_id and d.registered_at > now() - interval '30 days'
      order by d.registered_at desc limit 1) device on true
    where a.completed_at is null and a.next_attempt_at <= now() and a.attempts < 8
      and (pilot_school is null or s.code = pilot_school)
      and t.status in ('open', 'accepted') and t.assignee_id = a.profile_id
    order by a.next_attempt_at, a.ticket_id limit 1 for update of a skip locked;
  if not found then return null; end if;
  update gurukulam.assignment_alerts set attempts = attempts + 1,
    next_attempt_at = now() + interval '2 minutes' * (attempts + 1) where ticket_id = alert.ticket_id;
  return to_jsonb(alert);
end;
$$;
revoke all on function public.gurukulam_requester_auth(text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.gurukulam_requester_auth(text, text, uuid, text) to service_role;
revoke all on function public.gurukulam_assignment_alert(text, uuid, text) from public, anon, authenticated;
grant execute on function public.gurukulam_assignment_alert(text, uuid, text) to service_role;
grant select, insert on gurukulam.assignment_alerts to service_role;
grant select, insert, update, delete on gurukulam.push_devices to service_role;

create or replace view gurukulam.ticket_rows with (security_invoker = true) as
select t.id, t.number, 'APG-' || t.number as reference, t.school_code,
  s.name as school, s.district, s.zone, a.name as area, t.issue, t.status,
  case when t.status in ('closed', 'cancelled') or (s.active and r.assignee_id = t.assignee_id)
    then coalesce(nullif(p.display_name, ''), nullif(p.full_name, ''), p.employee_code, 'Field Officer') end as assignee,
  case when t.status in ('open', 'accepted') then
    case when t.assignee_id is null then t.routing_issue
         when r.assignee_id is distinct from t.assignee_id or not s.active
           then coalesce(r.routing_issue, 'assignment_changed') end end as unassigned_reason,
  t.created_at, t.accepted_at, t.closed_at, t.resolution,
  (t.before_photo is not null) as has_before, (t.after_photo is not null) as has_after,
  t.cancelled_at, t.cancelled_by
from gurukulam.tickets t
join gurukulam.schools s on s.code = t.school_code
join gurukulam.areas a on a.id = t.area_id
join gurukulam.school_routing r on r.code = t.school_code
left join public.profiles p on p.id = t.assignee_id;

create or replace function public.gurukulam_ticket_api(
  actor_id uuid, surface text, operation text, input jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  pilot_school text := nullif(input->>'pilot_school', '');
  actor_profile uuid;
  requester_school text;
  ticket_id uuid;
  ticket gurukulam.tickets%rowtype;
  route gurukulam.school_routing%rowtype;
  area uuid;
  photo bytea;
  note text;
  page_offset integer;
begin
  if not exists (select 1 from gurukulam.clients where code = 'AP_GURUKULAM' and active) then
    raise sqlstate 'PT404' using message = 'AP Gurukulam ticketing is unavailable.';
  end if;
  if pilot_school is not null and not exists (
    select 1 from gurukulam.schools where code = pilot_school and active
  ) then
    raise sqlstate 'PT404' using message = 'AP Gurukulam ticketing is unavailable.';
  end if;

  if surface = 'requester' then
    select r.school_code into requester_school
    from gurukulam.requesters r join gurukulam.schools s on s.code = r.school_code
    where r.auth_user_id = actor_id and r.active and s.active
      and (pilot_school is null or s.code = pilot_school)
      and r.school_code = input->>'session_school';
    if requester_school is null then
      raise sqlstate 'PT403' using message = 'School requester access is required.';
    end if;
  elsif surface = 'fo' then
    select p.id into actor_profile from public.profiles p
    where p.auth_user_id = actor_id and p.is_active and p.mobile_access_enabled and lower(trim(p.status)) = 'active'
      and regexp_replace(upper(p.role), '[^A-Z0-9]', '', 'g') in ('FO', 'FIELDOFFICER')
      and exists (
        select 1 from gurukulam.fo_assignments f join gurukulam.schools s on s.code = f.school_code
        where f.profile_id = p.id and f.active and s.active
          and (pilot_school is null or s.code = pilot_school)
      );
  elsif surface = 'head-office' then
    select p.id into actor_profile from public.profiles p join gurukulam.head_office h on h.profile_id = p.id
    where p.auth_user_id = actor_id and p.is_active and lower(trim(p.status)) = 'active'
      and p.web_access_enabled and h.active
      and (pilot_school is null or (p.role = 'AP Gurukulam Head Office' and not p.mobile_access_enabled));
  end if;
  if requester_school is null and actor_profile is null then
    raise sqlstate 'PT403' using message = 'AP Gurukulam access is required.';
  end if;

  if operation = 'access' then
    return jsonb_build_object('allowed', true, 'client_code', 'AP_GURUKULAM');
  end if;

  if operation = 'schools' and surface in ('requester', 'fo') then
    return (select coalesce(jsonb_agg(jsonb_build_object(
      'code', s.code, 'name', s.name, 'district', s.district, 'zone', s.zone,
      'areas', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name) order by a.name, a.id)
        from gurukulam.areas a where a.school_code = s.code and a.active), '[]'::jsonb)
    ) order by s.name, s.code), '[]'::jsonb)
    from gurukulam.schools s join gurukulam.school_routing r on r.code = s.code
    where s.active and (pilot_school is null or s.code = pilot_school)
      and (s.code = requester_school or (surface = 'fo' and r.assignee_id = actor_profile)));
  end if;

  if operation = 'list' then
    page_offset := coalesce((input->>'offset')::integer, 0);
    return (select coalesce(jsonb_agg(to_jsonb(rows) order by rows.number desc), '[]'::jsonb) from (
      select v.* from gurukulam.ticket_rows v join gurukulam.tickets t on t.id = v.id
      where (surface = 'head-office'
        or (surface = 'requester' and t.requester_auth_id = actor_id and t.school_code = requester_school)
        or (surface = 'fo' and t.assignee_id = actor_profile and v.unassigned_reason is null))
        and (pilot_school is null or t.school_code = pilot_school)
        and (surface = 'head-office' or t.status in ('open', 'accepted'))
        and (not coalesce((input->>'unassigned')::boolean, false) or v.unassigned_reason is not null)
      order by v.number desc limit 51 offset page_offset
    ) rows);
  end if;

  if operation = 'submit' and surface = 'requester' then
    area := (input->>'area_id')::uuid;
    note := trim(input->>'issue');
    photo := decode(input->>'photo', 'base64');
    if photo is null then
      raise sqlstate 'PT400' using message = 'An issue photo is required.';
    end if;
    if not exists (select 1 from gurukulam.areas a where a.id = area and a.school_code = requester_school and a.active) then
      raise sqlstate 'PT400' using message = 'Choose an active area within your school.';
    end if;
    select * into route from gurukulam.school_routing where code = requester_school;
    insert into gurukulam.tickets (school_code, area_id, requester_auth_id, request_id, issue, assignee_id, routing_issue, before_photo)
    values (requester_school, area, actor_id, (input->>'request_id')::uuid, note, route.assignee_id, route.routing_issue, photo)
    on conflict (requester_auth_id, request_id) do nothing returning id into ticket_id;
    if ticket_id is null then
      select * into ticket from gurukulam.tickets t where t.requester_auth_id = actor_id
        and t.request_id = (input->>'request_id')::uuid;
      if ticket.school_code <> requester_school or ticket.area_id <> area or ticket.issue <> note
        or ticket.before_photo is distinct from photo then
        raise sqlstate 'PT409' using message = 'This submission ID already belongs to another ticket.';
      end if;
      ticket_id := ticket.id;
    elsif route.assignee_id is not null then
      insert into gurukulam.assignment_alerts (ticket_id, profile_id) values (ticket_id, route.assignee_id);
    end if;
    return (select to_jsonb(v) from gurukulam.ticket_rows v where v.id = ticket_id);
  end if;

  if operation = 'receipt' and surface = 'requester' then
    return (select to_jsonb(v) from gurukulam.tickets t join gurukulam.ticket_rows v on v.id = t.id
      where t.request_id = (input->>'request_id')::uuid and t.requester_auth_id = actor_id
        and t.school_code = requester_school);
  end if;

  if operation in ('register_device', 'remove_device') and surface = 'fo' then
    if operation = 'register_device' then
      insert into gurukulam.push_devices (token, profile_id) values (input->>'token', actor_profile)
      on conflict (token) do update set profile_id = excluded.profile_id, registered_at = now();
    else
      delete from gurukulam.push_devices d where d.token = input->>'token' and d.profile_id = actor_profile;
    end if;
    return '{}'::jsonb;
  end if;

  if operation not in ('get', 'evidence', 'start', 'close', 'cancel')
    or (operation in ('start', 'close') and surface <> 'fo')
    or (operation = 'cancel' and surface <> 'requester') then
    raise sqlstate 'PT403' using message = 'This ticket action is unavailable for your account.';
  end if;

  ticket_id := (input->>'id')::uuid;
  select t.* into ticket from gurukulam.tickets t
  where t.id = ticket_id and (pilot_school is null or t.school_code = pilot_school) and (
    surface = 'head-office'
    or (surface = 'requester' and t.requester_auth_id = actor_id and t.school_code = requester_school)
    or (surface = 'fo' and t.assignee_id = actor_profile and (
      t.status = 'closed' or (t.status in ('open', 'accepted') and exists (
        select 1 from gurukulam.school_routing r join gurukulam.schools s on s.code = r.code
        where r.code = t.school_code and r.assignee_id = actor_profile and s.active
      ))
    ))
  ) for update of t;
  if not found then
    raise sqlstate 'PT404' using message = 'Ticket not found.';
  end if;

  if operation = 'evidence' then
    photo := case input->>'kind' when 'before' then ticket.before_photo when 'after' then ticket.after_photo end;
    if photo is null then
      raise sqlstate 'PT404' using message = 'Evidence not found.';
    end if;
    return to_jsonb(encode(photo, 'base64'));
  elsif operation = 'start' then
    if ticket.status = 'open' then
      update gurukulam.tickets set status = 'accepted', accepted_at = now() where id = ticket_id;
    elsif ticket.status <> 'accepted' then
      raise sqlstate 'PT409' using message = 'This ticket is no longer open.';
    end if;
  elsif operation = 'cancel' then
    if ticket.status = 'open' then
      update gurukulam.tickets set status = 'cancelled', cancelled_at = now(), cancelled_by = actor_id
      where id = ticket_id;
    elsif ticket.status <> 'cancelled' then
      raise sqlstate 'PT409' using message = 'This ticket can only be cancelled before FO work starts.';
    end if;
  elsif operation = 'close' then
    photo := decode(input->>'photo', 'base64');
    if photo is null then
      raise sqlstate 'PT400' using message = 'An after photo is required.';
    end if;
    if ticket.status in ('open', 'accepted') then
      update gurukulam.tickets set status = 'closed', after_photo = photo, closed_at = now()
      where id = ticket_id;
    elsif ticket.status <> 'closed' or ticket.after_photo is distinct from photo then
      raise sqlstate 'PT409' using message = 'This ticket is already closed with different evidence.';
    end if;
  end if;
  return (select to_jsonb(v) from gurukulam.ticket_rows v where v.id = ticket_id);
end;
$$;

revoke all on function public.gurukulam_ticket_api(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_ticket_api(uuid, text, text, jsonb) to service_role;

commit;
