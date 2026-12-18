begin;

-- Run after the device enrollment proposal. Installing this function grants no requester access.
create table gurukulam.demo_principal_enrollment_audit (
  school_code text not null,
  auth_user_id uuid not null,
  actor_id uuid not null,
  issued_at timestamptz not null default now()
);
alter table gurukulam.demo_principal_enrollment_audit enable row level security;
revoke all on gurukulam.demo_principal_enrollment_audit from public, anon, authenticated, service_role;

create function public.gurukulam_enroll_demo_principal(
  p_actor uuid, p_school text, p_principal uuid, p_code_hash text
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.profiles p where p.id = p_actor and p.is_active
      and p.web_access_enabled is distinct from false
      and regexp_replace(upper(p.role::text), '[^A-Z0-9]', '', 'g')
        in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN')
      and regexp_replace(upper(coalesce(p.status::text, '')), '[^A-Z0-9]', '', 'g')
        not in ('INACTIVE','DISABLED','DEACTIVATED')
  ) then raise sqlstate 'PT403' using message = 'Active platform admin required.'; end if;

  -- Serializes enrollment for the pilot school and excludes similarly named schools.
  perform 1 from gurukulam.schools s
    join gurukulam.clients c on c.code = s.client_code
    join gurukulam.school_routing r on r.code = s.code
    where s.code = p_school and lower(btrim(s.name)) = 'duppalavalasa'
      and lower(btrim(s.district)) = 'srikakulam' and s.active
      and c.code = 'AP_GURUKULAM' and c.active and r.assignee_id is not null
    for update of s;
  if not found then raise sqlstate 'PT409' using message = 'Verify the pilot school and FO route.'; end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' or not exists (
    select 1 from auth.users u
    where u.id = p_principal and u.phone_confirmed_at is not null
      and u.phone ~ '^91[6-9][0-9]{9}$'
      and (u.banned_until is null or u.banned_until <= now())
      and not exists (select 1 from public.profiles p where p.id = u.id or p.auth_user_id = u.id)
      and not exists (
        select 1 from gurukulam.principal_registrations p where p.mobile = '+' || u.phone
      )
  ) then raise sqlstate 'PT403' using message = 'A verified, dedicated non-roster demo Auth account is required.'; end if;

  if exists (
    select 1 from gurukulam.requesters r
    where (r.school_code = p_school and r.auth_user_id <> p_principal)
       or (r.auth_user_id = p_principal and r.school_code <> p_school)
  ) then raise sqlstate 'PT409' using message = 'A conflicting requester assignment already exists.'; end if;

  insert into gurukulam.requesters (auth_user_id, school_code, active)
  values (p_principal, p_school, true)
  on conflict (auth_user_id) do update set active = true
    where gurukulam.requesters.school_code = excluded.school_code;
  if not found then raise sqlstate 'PT409' using message = 'A conflicting requester assignment already exists.'; end if;
  perform gurukulam.issue_requester_device_code(p_school, p_principal, p_code_hash);
  insert into gurukulam.demo_principal_enrollment_audit (school_code, auth_user_id, actor_id)
  values (p_school, p_principal, p_actor);
end;
$$;
revoke all on function public.gurukulam_enroll_demo_principal(uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.gurukulam_enroll_demo_principal(uuid,text,uuid,text) to service_role;

commit;
