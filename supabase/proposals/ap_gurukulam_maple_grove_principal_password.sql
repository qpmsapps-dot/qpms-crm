begin;

-- Internal demo credentials. This does not create a Principal/requester or an Auth identity.
create table gurukulam.maple_grove_password_binding (
  only_row boolean primary key default true check (only_row),
  tester_id uuid not null,
  sponsor_id uuid not null references public.profiles(id) on delete cascade,
  sponsor_auth_id uuid not null
);
create table gurukulam.maple_grove_password_sessions (
  device_digest text primary key check(device_digest ~ '^[a-f0-9]{64}$'),
  tester_id uuid not null,
  expires_at timestamptz not null
);
alter table gurukulam.maple_grove_password_binding enable row level security;
alter table gurukulam.maple_grove_password_sessions enable row level security;
revoke all on gurukulam.maple_grove_password_binding, gurukulam.maple_grove_password_sessions
  from public, anon, authenticated, service_role;

create function gurukulam.maple_grove_valid_tester(p_tester uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists(select 1 from auth.users u where u.id=p_tester
    and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=now())
    and not exists(select 1 from public.profiles p where p.id=u.id or p.auth_user_id=u.id)
    and not exists(select 1 from gurukulam.requesters r where r.auth_user_id=u.id));
$$;

create function public.gurukulam_bind_maple_grove_password(
  p_actor uuid,p_actor_auth uuid,p_email text,p_action text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_tester uuid;
begin
  if not gurukulam.is_maple_grove_admin(p_actor,p_actor_auth)
    then raise insufficient_privilege using message='Active platform admin required.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(714053,1);
  if p_action='disable' then
    delete from gurukulam.maple_grove_password_binding where sponsor_id=p_actor and sponsor_auth_id=p_actor_auth;
    if not found then raise sqlstate 'PT404' using message='No test login is enabled under your admin account.'; end if;
    delete from gurukulam.maple_grove_password_sessions;
    return jsonb_build_object('enabled',false);
  end if;
  if p_action<>'enable' or p_email is null then raise sqlstate 'PT400' using message='Invalid action.'; end if;
  begin
    select u.id into strict v_tester from auth.users u where lower(u.email)=lower(p_email)
      and gurukulam.maple_grove_valid_tester(u.id);
  exception when no_data_found or too_many_rows then
    raise sqlstate 'PT409' using message='The configured test email needs a verified non-staff account.';
  end;
  insert into gurukulam.maple_grove_password_binding(only_row,tester_id,sponsor_id,sponsor_auth_id)
    values(true,v_tester,p_actor,p_actor_auth) on conflict(only_row) do nothing;
  if not exists(select 1 from gurukulam.maple_grove_password_binding where tester_id=v_tester
      and sponsor_id=p_actor and sponsor_auth_id=p_actor_auth)
    then raise sqlstate 'PT409' using message='Another admin already owns the test login. No access was replaced.'; end if;
  return jsonb_build_object('enabled',true);
end;
$$;

create function gurukulam.prepare_maple_grove_password_scope(p_pilot text,p_expected_fo text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_fo uuid;
begin
  select r.assignee_id into v_fo from gurukulam.schools s
    join gurukulam.clients c on c.code=s.client_code
    join gurukulam.school_routing r on r.code=s.code
    join public.profiles p on p.id=r.assignee_id
    where s.code=p_pilot and s.active and c.active and c.code='AP_GURUKULAM'
      and lower(btrim(s.name))='duppalavalasa' and lower(btrim(s.district))='srikakulam'
      and p.employee_code=p_expected_fo for update of s;
  if v_fo is null then raise sqlstate 'PT409' using message='The expected pilot FO is unavailable.'; end if;
  insert into gurukulam.schools(code,client_code,name,district,active)
    values('MAPLE-GROVE-DEMO','AP_GURUKULAM','Maple Grove Demo School','Internal demo',true)
    on conflict(code) do nothing;
  perform 1 from gurukulam.schools s where s.code='MAPLE-GROVE-DEMO' and s.active
    and s.client_code='AP_GURUKULAM' and s.name='Maple Grove Demo School' and s.district='Internal demo' for update;
  if not found or exists(select 1 from gurukulam.requesters where school_code='MAPLE-GROVE-DEMO')
    then raise sqlstate 'PT409' using message='Demo school needs review.'; end if;
  insert into gurukulam.fo_assignments(school_code,profile_id,active)
    values('MAPLE-GROVE-DEMO',v_fo,true) on conflict do nothing;
  if not exists(select 1 from gurukulam.school_routing where code='MAPLE-GROVE-DEMO' and assignee_id=v_fo)
    then raise sqlstate 'PT409' using message='Demo routing needs review.'; end if;
  insert into gurukulam.areas(school_code,code,name,active)
    values('MAPLE-GROVE-DEMO','SCHOOL-BUILDING','School Building',true),('MAPLE-GROVE-DEMO','OPEN-AREA','Open Area',true)
    on conflict do nothing;
  return v_fo;
end;
$$;
create function public.gurukulam_open_maple_grove_password_session(
  p_tester uuid,p_device text,p_pilot text,p_expected_fo text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_bind gurukulam.maple_grove_password_binding%rowtype;
begin
  if p_device is null or p_device !~ '^[a-f0-9]{64}$'
    then raise sqlstate 'PT401' using message='Sign in again.'; end if;
  select * into v_bind from gurukulam.maple_grove_password_binding where tester_id=p_tester for update;
  if not found or not gurukulam.maple_grove_valid_tester(p_tester)
    or not gurukulam.is_maple_grove_admin(v_bind.sponsor_id,v_bind.sponsor_auth_id)
    then raise sqlstate 'PT401' using message='Maple Grove sign-in was not accepted.'; end if;
  delete from gurukulam.maple_grove_password_sessions where tester_id=p_tester and expires_at<=now();
  if not exists(select 1 from gurukulam.maple_grove_password_sessions where device_digest=p_device and tester_id=p_tester)
    and (select count(*) from gurukulam.maple_grove_password_sessions where tester_id=p_tester)>=10
    then raise sqlstate 'PT409' using message='The Maple Grove device limit has been reached.'; end if;
  insert into gurukulam.maple_grove_password_sessions(device_digest,tester_id,expires_at)
    values(p_device,p_tester,now()+interval '24 hours') on conflict(device_digest)
    do update set expires_at=excluded.expires_at where maple_grove_password_sessions.tester_id=excluded.tester_id;
  if not found then raise sqlstate 'PT401' using message='Maple Grove sign-in was not accepted.'; end if;
  perform gurukulam.prepare_maple_grove_password_scope(p_pilot,p_expected_fo);
  return jsonb_build_object('requester_id',p_tester,'school','Maple Grove Demo School');
end;
$$;
create function public.gurukulam_maple_grove_principal_ui(
  p_device text,p_action text,p_pilot text,p_expected_fo text,p_input jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d constant text := 'MAPLE-GROVE-DEMO';
  u uuid; v_sponsor uuid; v_sponsor_auth uuid;
  v_fo uuid; v_id uuid; v_area uuid; v_request uuid;
  v_issue text; v_photo bytea; v_ticket gurukulam.tickets%rowtype;
begin
  select s.tester_id,b.sponsor_id,b.sponsor_auth_id into u,v_sponsor,v_sponsor_auth
    from gurukulam.maple_grove_password_sessions s join gurukulam.maple_grove_password_binding b on b.tester_id=s.tester_id
    where s.device_digest=p_device and s.expires_at>now() for update of s;
  if not found or not gurukulam.maple_grove_valid_tester(u)
    or not gurukulam.is_maple_grove_admin(v_sponsor,v_sponsor_auth)
    then raise sqlstate 'PT401' using message='Sign in again.'; end if;
  if p_action='session' then return jsonb_build_object('requester_id',u,'school','Maple Grove Demo School'); end if;
  if p_action='sign-out' then
    delete from gurukulam.maple_grove_password_sessions where device_digest=p_device;
    return jsonb_build_object('signed_out',true);
  end if;
  if p_action='schools' then
    return jsonb_build_object('schools',(select coalesce(jsonb_agg(jsonb_build_object(
      'code',s.code,'name',s.name,'district',s.district,'areas',
      (select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name) order by a.name desc),'[]'::jsonb)
        from gurukulam.areas a where a.school_code=s.code and a.active)
    )), '[]'::jsonb) from gurukulam.schools s where s.code=d and s.active));
  end if;
  if p_action='list' then
    return (with results as (
      select v.* from gurukulam.ticket_rows v join gurukulam.tickets t on t.id=v.id
      where t.school_code=d and t.requester_auth_id=u and t.status in ('open','accepted')
      order by v.number desc limit 51 offset least(greatest(coalesce((p_input->>'offset')::integer,0),0),10000)
    ) select jsonb_build_object(
      'tickets',(select coalesce(jsonb_agg(to_jsonb(short) order by short.number desc),'[]'::jsonb)
        from (select * from results order by number desc limit 50) short),
      'has_more',(select count(*)>50 from results)
    ));
  end if;
  if p_action='receipt' then
    return jsonb_build_object('ticket',(select to_jsonb(v) from gurukulam.tickets t join gurukulam.ticket_rows v on v.id=t.id
      where t.school_code=d and t.requester_auth_id=u and t.request_id=(p_input->>'request_id')::uuid));
  end if;
  if p_action='submit' then
    v_fo := gurukulam.prepare_maple_grove_password_scope(p_pilot,p_expected_fo);
    v_request := (p_input->>'request_id')::uuid;
    v_area := (p_input->>'area_id')::uuid;
    v_issue := '[DEMO] '||btrim(p_input->>'issue');
    v_photo := decode(p_input->>'photo','base64');
    if v_request is null or v_issue is null or length(v_issue) not between 8 and 2000
      or v_photo is null or octet_length(v_photo) not between 1 and 2097152
      or not exists(select 1 from gurukulam.areas where id=v_area and school_code=d and active)
      then raise sqlstate 'PT400' using message='Select a demo area and add an issue and photo.'; end if;
    select * into v_ticket from gurukulam.tickets where requester_auth_id=u and request_id=v_request;
    if found then
      if v_ticket.school_code<>d or v_ticket.area_id<>v_area or v_ticket.issue<>v_issue
        or v_ticket.before_photo is distinct from v_photo
        then raise sqlstate 'PT409' using message='This submission ID already belongs to another ticket.'; end if;
      v_id := v_ticket.id;
    else
      if (select count(*) from gurukulam.tickets where school_code=d and status in ('open','accepted'))>=20
        then raise sqlstate 'PT409' using message='The demo ticket queue is full.'; end if;
      insert into gurukulam.tickets(school_code,area_id,requester_auth_id,request_id,issue,assignee_id,before_photo)
        values(d,v_area,u,v_request,v_issue,v_fo,v_photo) returning id into v_id;
    end if;
  elsif p_action in ('get','evidence','cancel') then
    select * into v_ticket from gurukulam.tickets where id=(p_input->>'id')::uuid
      and school_code=d and requester_auth_id=u for update;
    if not found then raise sqlstate 'PT404' using message='Ticket not found.'; end if;
    v_id := v_ticket.id;
    if p_action='evidence' then
      v_photo := case p_input->>'kind' when 'before' then v_ticket.before_photo when 'after' then v_ticket.after_photo end;
      if v_photo is null then raise sqlstate 'PT404' using message='Evidence not found.'; end if;
      return to_jsonb(encode(v_photo,'base64'));
    elsif p_action='cancel' then
      if v_ticket.status='open' then
        update gurukulam.tickets set status='cancelled',cancelled_at=now(),cancelled_by=u where id=v_id;
      elsif v_ticket.status<>'cancelled' then
        raise sqlstate 'PT409' using message='This ticket can only be cancelled before FO work starts.';
      end if;
    end if;
  else raise sqlstate 'PT403' using message='This demo action is unavailable.';
  end if;
  return jsonb_build_object('ticket',(select to_jsonb(v) from gurukulam.ticket_rows v where v.id=v_id));
end;
$$;

revoke all on function gurukulam.maple_grove_valid_tester(uuid), gurukulam.prepare_maple_grove_password_scope(text,text) from public, anon, authenticated, service_role;
revoke all on function public.gurukulam_bind_maple_grove_password(uuid,uuid,text,text),
  public.gurukulam_open_maple_grove_password_session(uuid,text,text,text),
  public.gurukulam_maple_grove_principal_ui(text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_bind_maple_grove_password(uuid,uuid,text,text),
  public.gurukulam_open_maple_grove_password_session(uuid,text,text,text),
  public.gurukulam_maple_grove_principal_ui(text,text,text,text,jsonb) to service_role;
commit;
