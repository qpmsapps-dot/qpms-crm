begin;

-- Reuse the canonical master installed by the draft-import release, without
-- replacing its school rows, changing activation, or granting draft access.
create schema if not exists gurukulam;
revoke all on schema gurukulam from public, anon, authenticated;

create table if not exists gurukulam.clients (
  code text primary key check (code = 'AP_GURUKULAM'),
  name text not null,
  active boolean not null default false
);
insert into gurukulam.clients (code, name) values ('AP_GURUKULAM', 'AP Gurukulam')
on conflict (code) do nothing;

create table if not exists gurukulam.schools (
  code text primary key check (code = upper(trim(code)) and code <> ''),
  client_code text not null references gurukulam.clients(code),
  name text not null,
  district text,
  zone text,
  active boolean not null default false
);

create table gurukulam.areas (
  id uuid primary key default gen_random_uuid(),
  school_code text not null references gurukulam.schools(code),
  code text not null check (code = upper(trim(code)) and code <> ''),
  name text not null,
  active boolean not null default true,
  unique (school_code, code),
  unique (school_code, id)
);

create table gurukulam.requesters (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  school_code text not null references gurukulam.schools(code),
  active boolean not null default true
);

create table gurukulam.head_office (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  active boolean not null default true
);

create table gurukulam.fo_assignments (
  school_code text not null references gurukulam.schools(code),
  profile_id uuid not null references public.profiles(id),
  active boolean not null default true,
  primary key (school_code, profile_id)
);

create table gurukulam.tickets (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  school_code text not null,
  area_id uuid not null,
  requester_auth_id uuid not null,
  request_id uuid not null,
  issue text not null check (length(trim(issue)) between 1 and 2000),
  assignee_id uuid references public.profiles(id),
  routing_issue text check (routing_issue in ('missing_fo', 'inactive_fo', 'ambiguous_fo')),
  status text not null default 'open' check (status in ('open', 'accepted', 'closed')),
  before_photo bytea check (octet_length(before_photo) between 1 and 2097152),
  after_photo bytea check (octet_length(after_photo) between 1 and 2097152),
  resolution text check (length(trim(resolution)) between 1 and 2000),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  closed_at timestamptz,
  foreign key (school_code, area_id) references gurukulam.areas (school_code, id),
  unique (requester_auth_id, request_id),
  check ((assignee_id is null) = (routing_issue is not null)),
  check ((accepted_at is not null) = (status in ('accepted', 'closed'))),
  check ((closed_at is not null) = (status = 'closed')),
  check ((resolution is not null) = (status = 'closed')),
  check ((after_photo is not null) = (status = 'closed'))
);

create index gurukulam_tickets_assignee_order on gurukulam.tickets (assignee_id, number desc);
create index gurukulam_tickets_requester_order on gurukulam.tickets (requester_auth_id, number desc);

alter table gurukulam.clients enable row level security;
alter table gurukulam.schools enable row level security;
alter table gurukulam.areas enable row level security;
alter table gurukulam.requesters enable row level security;
alter table gurukulam.head_office enable row level security;
alter table gurukulam.fo_assignments enable row level security;
alter table gurukulam.tickets enable row level security;

-- Count mappings before checking whether the sole mapped employee is eligible.
-- A second active mapping always requires reconciliation.
create view gurukulam.school_routing with (security_invoker = true) as
select s.code,
  case when count(f.profile_id) = 1 and count(p.id) = 1
       then (array_agg(p.id))[1] end as assignee_id,
  case
    when count(f.profile_id) > 1 then 'ambiguous_fo'
    when count(f.profile_id) = 0 and exists (
      select 1 from gurukulam.fo_assignments disabled where disabled.school_code = s.code
    ) then 'inactive_fo'
    when count(f.profile_id) = 0 then 'missing_fo'
    when count(p.id) = 0 then 'inactive_fo'
  end as routing_issue
from gurukulam.schools s
left join gurukulam.fo_assignments f on f.school_code = s.code and f.active
left join public.profiles p on p.id = f.profile_id and p.auth_user_id is not null
  and p.is_active and p.mobile_access_enabled and lower(trim(p.status)) = 'active'
  and regexp_replace(upper(p.role), '[^A-Z0-9]', '', 'g') in ('FO', 'FIELDOFFICER')
group by s.code;

create view gurukulam.ticket_rows with (security_invoker = true) as
select t.id, t.number, 'APG-' || t.number as reference, t.school_code,
  s.name as school, s.district, s.zone, a.name as area, t.issue, t.status,
  case when t.status = 'closed' or (s.active and r.assignee_id = t.assignee_id)
    then coalesce(nullif(p.display_name, ''), nullif(p.full_name, ''), p.employee_code, 'Field Officer') end as assignee,
  case when t.status <> 'closed' then
    case when t.assignee_id is null then t.routing_issue
         when r.assignee_id is distinct from t.assignee_id or not s.active
           then coalesce(r.routing_issue, 'assignment_changed') end end as unassigned_reason,
  t.created_at, t.accepted_at, t.closed_at, t.resolution,
  (t.before_photo is not null) as has_before, (t.after_photo is not null) as has_after
from gurukulam.tickets t
join gurukulam.schools s on s.code = t.school_code
join gurukulam.areas a on a.id = t.area_id
join gurukulam.school_routing r on r.code = t.school_code
left join public.profiles p on p.id = t.assignee_id;

revoke all on all tables in schema gurukulam from public, anon, authenticated;
revoke all on all sequences in schema gurukulam from public, anon, authenticated;
grant usage on schema gurukulam to service_role;
grant select on gurukulam.clients, gurukulam.schools, gurukulam.areas,
  gurukulam.requesters, gurukulam.head_office, gurukulam.fo_assignments, gurukulam.tickets,
  gurukulam.school_routing, gurukulam.ticket_rows to service_role;
grant insert, update on gurukulam.tickets to service_role;
grant usage on all sequences in schema gurukulam to service_role;

create function public.gurukulam_ticket_api(
  actor_id uuid, surface text, operation text, input jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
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

  if surface = 'requester' then
    select r.school_code into requester_school
    from gurukulam.requesters r join gurukulam.schools s on s.code = r.school_code
    where r.auth_user_id = actor_id and r.active and s.active;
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
      );
  elsif surface = 'head-office' then
    select p.id into actor_profile from public.profiles p join gurukulam.head_office h on h.profile_id = p.id
    where p.auth_user_id = actor_id and p.is_active and lower(trim(p.status)) = 'active'
      and p.web_access_enabled and h.active;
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
    where s.active and (s.code = requester_school or (surface = 'fo' and r.assignee_id = actor_profile)));
  end if;

  if operation = 'list' then
    page_offset := coalesce((input->>'offset')::integer, 0);
    return (select coalesce(jsonb_agg(to_jsonb(rows) order by rows.number desc), '[]'::jsonb) from (
      select v.* from gurukulam.ticket_rows v join gurukulam.tickets t on t.id = v.id
      where (surface = 'head-office'
        or (surface = 'requester' and t.requester_auth_id = actor_id and t.school_code = requester_school)
        or (surface = 'fo' and t.assignee_id = actor_profile and v.unassigned_reason is null))
        and (not coalesce((input->>'unassigned')::boolean, false) or v.unassigned_reason is not null)
      order by v.number desc limit 51 offset page_offset
    ) rows);
  end if;

  if operation = 'submit' and surface = 'requester' then
    area := (input->>'area_id')::uuid;
    note := trim(input->>'issue');
    photo := decode(input->>'photo', 'base64');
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
    end if;
    return (select to_jsonb(v) from gurukulam.ticket_rows v where v.id = ticket_id);
  end if;

  if operation = 'receipt' and surface = 'requester' then
    return (select to_jsonb(v) from gurukulam.tickets t join gurukulam.ticket_rows v on v.id = t.id
      where t.request_id = (input->>'request_id')::uuid and t.requester_auth_id = actor_id
        and t.school_code = requester_school);
  end if;

  if operation not in ('get', 'evidence', 'accept', 'close')
    or (operation in ('accept', 'close') and surface <> 'fo') then
    raise sqlstate 'PT403' using message = 'This ticket action is unavailable for your account.';
  end if;

  ticket_id := (input->>'id')::uuid;
  select t.* into ticket from gurukulam.tickets t
  where t.id = ticket_id and (
    surface = 'head-office'
    or (surface = 'requester' and t.requester_auth_id = actor_id and t.school_code = requester_school)
    or (surface = 'fo' and t.assignee_id = actor_profile and (
      t.status = 'closed' or exists (
        select 1 from gurukulam.school_routing r join gurukulam.schools s on s.code = r.code
        where r.code = t.school_code and r.assignee_id = actor_profile and s.active
      )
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
  elsif operation = 'accept' then
    if ticket.status = 'open' then
      update gurukulam.tickets set status = 'accepted', accepted_at = now() where id = ticket_id;
    end if;
  elsif operation = 'close' then
    note := trim(input->>'resolution');
    photo := decode(input->>'photo', 'base64');
    if ticket.status = 'accepted' then
      update gurukulam.tickets set status = 'closed', resolution = note, after_photo = photo, closed_at = now()
      where id = ticket_id;
    elsif ticket.status <> 'closed' or ticket.resolution is distinct from note or ticket.after_photo is distinct from photo then
      raise sqlstate 'PT409' using message = 'Only an accepted ticket can be closed with new evidence.';
    end if;
  end if;
  return (select to_jsonb(v) from gurukulam.ticket_rows v where v.id = ticket_id);
end;
$$;

revoke all on function public.gurukulam_ticket_api(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_ticket_api(uuid, text, text, jsonb) to service_role;

commit;
