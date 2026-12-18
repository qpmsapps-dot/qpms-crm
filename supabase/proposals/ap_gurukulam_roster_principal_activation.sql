begin;

-- Requires the existing school master, ticketing pilot and device enrollment SQL.
-- Applying this proposal does not enroll or activate an account.
create table gurukulam.principal_activation_audit (
  school_code text not null,
  auth_user_id uuid not null,
  actor_id uuid not null,
  activated_at timestamptz not null default now()
);
alter table gurukulam.principal_activation_audit enable row level security;
revoke all on gurukulam.principal_activation_audit from public, anon, authenticated, service_role;

create function public.gurukulam_activate_roster_principal(
  p_actor uuid, p_school text, p_code_hash text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_mobile text;
  v_principal uuid;
begin
  if not exists (
    select 1 from public.profiles p where p.id = p_actor and p.is_active
      and p.web_access_enabled is distinct from false
      and regexp_replace(upper(p.role::text), '[^A-Z0-9]', '', 'g')
        in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN')
      and regexp_replace(upper(coalesce(p.status::text, '')), '[^A-Z0-9]', '', 'g')
        not in ('INACTIVE','DISABLED','DEACTIVATED')
  ) then raise insufficient_privilege using message = 'Active platform admin required.'; end if;

  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise sqlstate 'PT409' using message = 'Invalid enrollment material.';
  end if;

  -- Serialize against all activation paths for this pilot school.
  perform 1 from gurukulam.schools s
    join gurukulam.clients c on c.code = s.client_code
    join gurukulam.school_routing r on r.code = s.code
    where s.code = p_school and s.active and c.active and c.code = 'AP_GURUKULAM'
      and lower(btrim(s.name)) = 'duppalavalasa' and lower(btrim(s.district)) = 'srikakulam'
      and r.assignee_id is not null
      and exists (select 1 from gurukulam.areas a where a.school_code = s.code and a.active)
    for update of s;
  if not found then raise sqlstate 'PT409' using message = 'Pilot school or routing is unavailable.'; end if;

  select d.mobile into v_mobile
    from gurukulam.principal_registrations d
    where d.school_code = p_school and d.designation = 'Principal'
    for update;
  if not found then raise sqlstate 'PT409' using message = 'No saved Principal draft.'; end if;

  begin
    select u.id into strict v_principal
      from auth.users u
      where u.phone = trim(leading '+' from v_mobile)
        and u.phone_confirmed_at is not null
        and (u.banned_until is null or u.banned_until <= now())
        and not exists (
          select 1 from public.profiles p
          where p.id = u.id or p.auth_user_id = u.id
             or regexp_replace(coalesce(p.mobile::text,''), '[^0-9]', '', 'g')
                in (u.phone, right(u.phone, 10))
        )
      for update of u;
  exception when no_data_found or too_many_rows then
    raise sqlstate 'PT412' using message = 'Verified non-staff Principal identity required.';
  end;

  if exists (select 1 from gurukulam.requesters r where r.school_code = p_school or r.auth_user_id = v_principal)
  then raise sqlstate 'PT409' using message = 'Existing requester access requires review.'; end if;

  insert into gurukulam.requesters(auth_user_id, school_code, active)
  values (v_principal, p_school, true);
  perform gurukulam.issue_requester_device_code(p_school, v_principal, p_code_hash);
  insert into gurukulam.principal_activation_audit(school_code, auth_user_id, actor_id)
  values (p_school, v_principal, p_actor);
exception when unique_violation then
  raise sqlstate 'PT409' using message = 'Conflicting requester activation.';
end;
$$;
revoke all on function public.gurukulam_activate_roster_principal(uuid,text,text) from public, anon, authenticated;
grant execute on function public.gurukulam_activate_roster_principal(uuid,text,text) to service_role;

commit;
