begin;

-- Install after requester device enrollment. No school is enabled by this migration.
create table gurukulam.supplies_pilots (
  school_code text primary key references gurukulam.schools(code),
  building_area uuid not null,
  first_month date not null check (extract(day from first_month) = 1),
  foreign key (school_code, building_area) references gurukulam.areas(school_code, id)
);

create table gurukulam.supplies_reviews (
  school_code text references gurukulam.supplies_pilots(school_code),
  month date check (extract(day from month) = 1),
  status text not null default 'pending' check (status in ('pending', 'received', 'not_received')),
  ticket_id uuid unique references gurukulam.tickets(id),
  primary key (school_code, month),
  check (status <> 'not_received' or ticket_id is not null)
);
alter table gurukulam.supplies_pilots enable row level security;
alter table gurukulam.supplies_reviews enable row level security;
revoke all on gurukulam.supplies_pilots, gurukulam.supplies_reviews from public, anon, authenticated;
grant select on gurukulam.supplies_pilots to service_role;
grant select, insert, update on gurukulam.supplies_reviews to service_role;

create function gurukulam.supplies_month_at(p_time timestamptz)
returns date language sql stable security invoker set search_path = '' as $$
  select date_trunc('month', p_time at time zone 'Asia/Kolkata')::date;
$$;
revoke all on function gurukulam.supplies_month_at(timestamptz) from public, anon, authenticated;
grant execute on function gurukulam.supplies_month_at(timestamptz) to service_role;

-- An operator calls this only for the verified school. Existing area records
-- are left alone. An unexpected area's presence stops configuration.
create function gurukulam.configure_duppalavalasa_supplies(p_school text)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  building uuid;
begin
  perform 1 from gurukulam.schools s
  join gurukulam.clients c on c.code = s.client_code
  join gurukulam.school_routing r on r.code = s.code
  where s.code = p_school and lower(btrim(s.name)) = 'duppalavalasa'
    and c.code = 'AP_GURUKULAM' and c.active and s.active and r.assignee_id is not null
  for update of s;
  if not found then
    raise sqlstate 'PT403' using message = 'Verify the active Duppalavalasa school and FO assignment first.';
  end if;
  insert into gurukulam.areas (school_code, code, name) values
    (p_school, 'SCHOOL_BUILDING', 'School Building'),
    (p_school, 'OPEN_AREA', 'Open Area')
  on conflict (school_code, code) do nothing;
  if (
    select array_agg(a.code order by a.code) from gurukulam.areas a
    where a.school_code = p_school and a.active
  ) is distinct from array['OPEN_AREA', 'SCHOOL_BUILDING']
    or not exists (
      select 1 from gurukulam.areas a where a.school_code = p_school
        and a.code = 'OPEN_AREA' and a.name = 'Open Area' and a.active
    ) then
    raise sqlstate 'PT409' using message = 'Review the school area configuration.';
  end if;
  select a.id into building from gurukulam.areas a
    where a.school_code = p_school and a.code = 'SCHOOL_BUILDING' and a.name = 'School Building' and a.active;
  if building is null then
    raise sqlstate 'PT409' using message = 'Review the School Building area configuration.';
  end if;
  insert into gurukulam.supplies_pilots (school_code, building_area, first_month)
  values (p_school, building, gurukulam.supplies_month_at(statement_timestamp()))
  on conflict (school_code) do nothing;
end;
$$;
revoke all on function gurukulam.configure_duppalavalasa_supplies(text)
  from public, anon, authenticated, service_role;

-- Preserve the ticket API and all column names consumed by existing FO builds.
create or replace view gurukulam.ticket_rows with (security_invoker = true) as
select t.id, t.number, 'APG-' || t.number as reference, t.school_code,
  s.name as school, s.district, s.zone,
  case when supply.ticket_id is null then a.name else 'Cleaning Supplies' end as area,
  t.issue, t.status,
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
left join public.profiles p on p.id = t.assignee_id
left join gurukulam.supplies_reviews supply on supply.ticket_id = t.id;

create function public.gurukulam_requester_supplies(
  pilot_school text, session_digest text, action text,
  supply_month date default null, decision text default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  enrolment jsonb;
  pilot gurukulam.supplies_pilots%rowtype;
  review gurukulam.supplies_reviews%rowtype;
  route gurukulam.school_routing%rowtype;
  linked_ticket uuid;
  current_month date := gurukulam.supplies_month_at(statement_timestamp());
begin
  enrolment := public.gurukulam_requester_device('session', pilot_school, session_digest);
  if enrolment is null then
    raise sqlstate 'PT401' using message = 'Sign in again to access AP Gurukulam.';
  end if;
  select p.* into pilot from gurukulam.supplies_pilots p where p.school_code = pilot_school;
  if not found then
    if action = 'list' then return jsonb_build_object('reviews', '[]'::jsonb); end if;
    raise sqlstate 'PT403' using message = 'Monthly supplies review is unavailable for this school.';
  end if;

  if action = 'list' then
    return jsonb_build_object('reviews', coalesce((
      select jsonb_agg(jsonb_build_object(
        'month', months.start_at::date, 'status', coalesce(r.status, 'pending'), 'reference', v.reference
      ) order by months.start_at desc)
      from generate_series(pilot.first_month::timestamp, current_month::timestamp, interval '1 month') months(start_at)
      left join gurukulam.supplies_reviews r on r.school_code = pilot_school and r.month = months.start_at::date
      left join gurukulam.ticket_rows v on v.id = r.ticket_id
      where r.status is distinct from 'received'
    ), '[]'::jsonb));
  end if;

  if action is distinct from 'submit' or decision is null or decision not in ('received', 'not_received')
    or supply_month is null or extract(day from supply_month) <> 1
    or supply_month < pilot.first_month or supply_month > current_month then
    raise sqlstate 'PT400' using message = 'Choose a supplies status for an available month.';
  end if;

  insert into gurukulam.supplies_reviews (school_code, month) values (pilot_school, supply_month)
    on conflict (school_code, month) do nothing;
  select r.* into strict review from gurukulam.supplies_reviews r
    where r.school_code = pilot_school and r.month = supply_month for update;

  if review.status <> 'received' then
    linked_ticket := review.ticket_id;
    if decision = 'not_received' and linked_ticket is null then
      if not exists (
        select 1 from gurukulam.areas a where a.school_code = pilot_school and a.id = pilot.building_area and a.active
      ) then
        raise sqlstate 'PT409' using message = 'The school area configuration needs review.';
      end if;
      select r.* into strict route from gurukulam.school_routing r where r.code = pilot_school;
      insert into gurukulam.tickets (
        school_code, area_id, requester_auth_id, request_id, issue, assignee_id, routing_issue
      ) values (
        pilot_school, pilot.building_area, (enrolment->>'auth_user_id')::uuid, gen_random_uuid(),
        'Monthly cleaning supplies not received for ' || to_char(supply_month, 'FMMonth YYYY') || '.',
        route.assignee_id, route.routing_issue
      ) returning id into linked_ticket;
    end if;
    update gurukulam.supplies_reviews r set status = decision, ticket_id = linked_ticket
      where r.school_code = pilot_school and r.month = supply_month returning r.* into review;
  end if;

  return jsonb_build_object('month', review.month, 'status', review.status, 'ticket', (
    select case when v.status in ('open', 'accepted') then to_jsonb(v)
      else jsonb_build_object('id', v.id, 'status', v.status, 'reference', v.reference) end
    from gurukulam.ticket_rows v where v.id = review.ticket_id
  ));
end;
$$;
revoke all on function public.gurukulam_requester_supplies(text, text, text, date, text)
  from public, anon, authenticated;
grant execute on function public.gurukulam_requester_supplies(text, text, text, date, text) to service_role;

commit;
