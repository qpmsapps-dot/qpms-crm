begin;

-- The service supplies admin_demo only for authenticated FO requests when enabled.
-- Existing requester and Head Office access cannot include Maple Grove.
CREATE OR REPLACE FUNCTION public.gurukulam_ticket_api(actor_id uuid, surface text, operation text, input jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  pilot_school text := nullif(input->>'pilot_school', '');
  demo_scope boolean := coalesce(surface = 'fo' and pilot_school is not null
    and pilot_school <> 'MAPLE-GROVE-DEMO' and input->>'admin_demo' = 'true', false);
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

  demo_scope := demo_scope and exists (
    select 1 from gurukulam.school_routing r
    where r.code = pilot_school and r.assignee_id = actor_profile
  ) and exists (
    select 1 from gurukulam.school_routing r join gurukulam.schools s on s.code = r.code
    where r.code = 'MAPLE-GROVE-DEMO' and r.assignee_id = actor_profile and s.active
      and s.client_code = 'AP_GURUKULAM' and s.name = 'Maple Grove Demo School'
      and s.district = 'Internal demo'
  );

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
    where s.active and s.code <> 'MAPLE-GROVE-DEMO' and (pilot_school is null or s.code = pilot_school)
      and (s.code = requester_school or (surface = 'fo' and r.assignee_id = actor_profile)));
  end if;

  if operation = 'list' then
    page_offset := coalesce((input->>'offset')::integer, 0);
    return (select coalesce(jsonb_agg(to_jsonb(rows) order by rows.number desc), '[]'::jsonb) from (
      select v.* from gurukulam.ticket_rows v join gurukulam.tickets t on t.id = v.id
      where (surface = 'head-office'
        or (surface = 'requester' and t.requester_auth_id = actor_id and t.school_code = requester_school)
        or (surface = 'fo' and t.assignee_id = actor_profile and v.unassigned_reason is null))
        and ((t.school_code <> 'MAPLE-GROVE-DEMO' and (pilot_school is null or t.school_code = pilot_school))
      or (demo_scope and t.school_code = 'MAPLE-GROVE-DEMO'))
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
  where t.id = ticket_id and ((t.school_code <> 'MAPLE-GROVE-DEMO' and (pilot_school is null or t.school_code = pilot_school))
      or (demo_scope and t.school_code = 'MAPLE-GROVE-DEMO')) and (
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
$function$;
revoke all on function public.gurukulam_ticket_api(uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_ticket_api(uuid,text,text,jsonb) to service_role;

-- This synthetic school can never become a live requester destination.
create function gurukulam.deny_demo_requester() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.school_code = 'MAPLE-GROVE-DEMO'
    then raise check_violation using message = 'Admin demo school cannot have requester access.'; end if;
  return new;
end;
$$;
revoke all on function gurukulam.deny_demo_requester() from public, anon, authenticated;
create trigger deny_demo_requester before insert or update of school_code
on gurukulam.requesters for each row execute function gurukulam.deny_demo_requester();

create function public.gurukulam_submit_admin_demo_ticket(
  p_actor uuid, p_auth uuid, p_pilot text, p_expected_fo text,
  p_request uuid, p_photo text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  demo constant text := 'MAPLE-GROVE-DEMO';
  issue constant text := '[DEMO] Example cleaning issue raised by QPMS staff';
  v_fo uuid;
  v_area uuid;
  v_id uuid;
  v_existing gurukulam.tickets%rowtype;
  v_photo bytea;
begin
  if not exists (
    select 1 from public.profiles p where p.id = p_actor and p.auth_user_id = p_auth
      and p.is_active and p.web_access_enabled is distinct from false
      and regexp_replace(upper(p.role::text), '[^A-Z0-9]', '', 'g')
        in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN')
      and regexp_replace(upper(coalesce(p.status::text, '')), '[^A-Z0-9]', '', 'g')
        not in ('INACTIVE','DISABLED','DEACTIVATED')
  ) then raise insufficient_privilege using message = 'Active platform admin required.'; end if;

  select r.assignee_id into v_fo
    from gurukulam.schools s join gurukulam.clients c on c.code = s.client_code
    join gurukulam.school_routing r on r.code = s.code
    join public.profiles p on p.id = r.assignee_id
    where s.code = p_pilot and s.active and c.active and c.code = 'AP_GURUKULAM'
      and lower(btrim(s.name)) = 'duppalavalasa' and lower(btrim(s.district)) = 'srikakulam'
      and p.employee_code = p_expected_fo
    for update of s;
  if v_fo is null then raise sqlstate 'PT409' using message = 'The expected pilot FO is unavailable.'; end if;
  if p_request is null or p_photo is null or length(p_photo) > 2796204
    then raise sqlstate 'PT400' using message = 'A valid demo image and request are required.'; end if;
  v_photo := decode(p_photo, 'base64');
  if octet_length(v_photo) not between 1 and 2097152
    then raise sqlstate 'PT400' using message = 'A valid demo image is required.'; end if;

  -- Reversible scope: no real school or requester records are created or changed.
  insert into gurukulam.schools(code,client_code,name,district,active)
    values (demo,'AP_GURUKULAM','Maple Grove Demo School','Internal demo',true)
    on conflict (code) do nothing;
  perform 1 from gurukulam.schools where code=demo and active and client_code='AP_GURUKULAM'
    and name='Maple Grove Demo School' and district='Internal demo' for update;
  if not found or exists (select 1 from gurukulam.requesters where school_code=demo)
    then raise sqlstate 'PT409' using message = 'Demo school needs review.'; end if;

  insert into gurukulam.fo_assignments(school_code,profile_id,active)
    values (demo,v_fo,true) on conflict do nothing;
  if not exists (select 1 from gurukulam.school_routing where code=demo and assignee_id=v_fo)
    then raise sqlstate 'PT409' using message = 'Demo routing needs review.'; end if;

  insert into gurukulam.areas(school_code,code,name,active)
    values (demo,'SCHOOL-BUILDING','School Building',true) on conflict do nothing;
  select id into v_area from gurukulam.areas where school_code=demo and code='SCHOOL-BUILDING' and active;
  if v_area is null then raise sqlstate 'PT409' using message = 'Demo area is unavailable.'; end if;

  select * into v_existing from gurukulam.tickets
    where requester_auth_id=p_auth and request_id=p_request;
  if found then
    if v_existing.school_code <> demo or v_existing.before_photo is distinct from v_photo
      then raise sqlstate 'PT409' using message = 'Demo request conflicts with another ticket.'; end if;
    return (select to_jsonb(v) from gurukulam.ticket_rows v where v.id=v_existing.id);
  end if;

  if (select count(*) from gurukulam.tickets where school_code=demo and status in ('open','accepted')) >= 20
    then raise sqlstate 'PT409' using message = 'The demo queue is full. Close a demo ticket and try again.'; end if;
  insert into gurukulam.tickets(school_code,area_id,requester_auth_id,request_id,issue,assignee_id,before_photo)
    values (demo,v_area,p_auth,p_request,issue,v_fo,v_photo) returning id into v_id;
  -- Deliberately omit alerts: Dev opens or refreshes Tickets during the demo.
  return (select to_jsonb(v) from gurukulam.ticket_rows v where v.id=v_id);
end;
$$;
revoke all on function public.gurukulam_submit_admin_demo_ticket(uuid,uuid,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.gurukulam_submit_admin_demo_ticket(uuid,uuid,text,text,uuid,text) to service_role;
commit;
