begin;
-- Apply after roster/device enrollment. Adds no users, invites, or access.
create table if not exists gurukulam.principal_email_invites (
  school_code text primary key references gurukulam.schools(code),
  reservation uuid unique not null,
  full_name text not null check (length(full_name) between 1 and 160),
  mobile text unique not null check (mobile ~ '^\+91[6-9][0-9]{9}$'),
  email text unique not null check (email = lower(email) and length(email) <= 254),
  invited_by uuid not null references public.profiles(id),
  reserved_at timestamptz not null default now(),
  auth_user_id uuid unique references auth.users(id),
  completed_at timestamptz,
  check (completed_at is null or auth_user_id is not null)
);
alter table gurukulam.principal_email_invites enable row level security;
revoke all on gurukulam.principal_email_invites from public, anon, authenticated, service_role;

create or replace function public.gurukulam_principal_email_invite(
  p_action text, p_school text, p_reservation uuid, p_actor uuid,
  p_name text default null, p_mobile text default null, p_email text default null, p_auth uuid default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_invite gurukulam.principal_email_invites%rowtype;
begin
  if not exists (
    select 1 from public.profiles p where p.id = p_actor and p.is_active
      and p.web_access_enabled is distinct from false
      and regexp_replace(upper(p.role::text), '[^A-Z0-9]', '', 'g')
        in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN')
      and regexp_replace(upper(coalesce(p.status::text, '')), '[^A-Z0-9]', '', 'g')
        not in ('INACTIVE','DISABLED','DEACTIVATED')
  ) then raise insufficient_privilege; end if;

  perform 1 from gurukulam.schools s join gurukulam.clients c on c.code = s.client_code
    join gurukulam.school_routing route on route.code = s.code
    where s.code = p_school and s.code <> 'MAPLE-GROVE-DEMO' and s.active and c.active
      and c.code = 'AP_GURUKULAM' and route.assignee_id is not null
      and exists (select 1 from gurukulam.areas a where a.school_code = s.code and a.active)
    for update of s;
  if not found then raise sqlstate 'PT409'; end if;

  if p_action = 'reserve' then
    if p_name is null or btrim(p_name) = '' or length(p_name) > 160 or p_mobile is null
       or p_mobile !~ '^\+91[6-9][0-9]{9}$' or p_email is null or length(p_email) > 254
       or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or p_reservation is null
       or exists (select 1 from gurukulam.requesters where school_code = p_school)
       or exists (select 1 from gurukulam.principal_registrations d where
          (d.school_code = p_school and
             (d.mobile is distinct from p_mobile or lower(btrim(d.full_name)) is distinct from lower(btrim(p_name))))
          or (d.school_code <> p_school and d.mobile = p_mobile))
       or exists (select 1 from auth.users u where lower(u.email) = lower(p_email)
           or trim(leading '+' from u.phone) in (substring(p_mobile from 2), right(p_mobile, 10)))
       or exists (select 1 from public.profiles p where lower(p.email) = lower(p_email)
           or regexp_replace(coalesce(p.mobile::text,''),'[^0-9]','','g')
                in (substring(p_mobile from 2), right(p_mobile, 10)))
    then raise sqlstate 'PT409'; end if;
    insert into gurukulam.principal_email_invites(school_code,reservation,full_name,mobile,email,invited_by)
      values(p_school,p_reservation,btrim(p_name),p_mobile,lower(p_email),p_actor);
    return true;
  end if;

  select i.* into v_invite from gurukulam.principal_email_invites i where i.school_code=p_school
    and i.reservation=p_reservation and i.invited_by=p_actor and i.auth_user_id is null for update;
  if not found then raise sqlstate 'PT409'; end if;

  if p_action = 'release' and not exists (select 1 from auth.users u where lower(u.email)=v_invite.email) then
    delete from gurukulam.principal_email_invites where reservation=p_reservation;
    return true;
  end if;
  if p_action = 'bind' and exists (select 1 from auth.users u where u.id=p_auth
      and lower(u.email)=v_invite.email and u.invited_at>=v_invite.reserved_at
      and not exists (select 1 from public.profiles p where p.id=u.id or p.auth_user_id=u.id
        or lower(p.email)=v_invite.email or regexp_replace(coalesce(p.mobile::text,''),'[^0-9]','','g')
                in (substring(v_invite.mobile from 2), right(v_invite.mobile,10))))
      and not exists (select 1 from gurukulam.requesters where school_code=p_school or auth_user_id=p_auth)
  then
    update gurukulam.principal_email_invites set auth_user_id=p_auth where reservation=p_reservation;
    return true;
  end if;
  raise sqlstate 'PT409';
exception when unique_violation then raise sqlstate 'PT409';
end;
$$;
revoke all on function public.gurukulam_principal_email_invite(text,text,uuid,uuid,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.gurukulam_principal_email_invite(text,text,uuid,uuid,text,text,text,uuid) to service_role;

create or replace function public.gurukulam_principal_email_access(
  p_action text, p_school text, p_auth uuid default null,
  p_mobile text default null, p_session_hash text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_invite gurukulam.principal_email_invites%rowtype;
begin
  if p_action not in ('lookup','setup','complete','issue') then return null; end if;

  -- Serialize against the existing roster activation path and conflicting credentials.
  perform 1 from gurukulam.schools s join gurukulam.clients c on c.code = s.client_code
    join gurukulam.school_routing route on route.code = s.code
    where s.code = p_school and s.code <> 'MAPLE-GROVE-DEMO' and s.active and c.active
      and c.code = 'AP_GURUKULAM' and route.assignee_id is not null
      and exists (select 1 from gurukulam.areas a where a.school_code = s.code and a.active)
    for update of s;
  if not found then return null; end if;

  select i.* into v_invite from gurukulam.principal_email_invites i
    join auth.users u on u.id=i.auth_user_id
    where i.school_code=p_school and lower(u.email)=i.email and u.email_confirmed_at is not null
      and coalesce(u.is_anonymous,false)=false
      and (u.banned_until is null or u.banned_until <= now())
      and (case when p_action='lookup' then i.mobile=p_mobile else i.auth_user_id=p_auth end)
      and not exists (select 1 from public.profiles p where p.id=u.id or p.auth_user_id=u.id
        or lower(p.email)=i.email or regexp_replace(coalesce(p.mobile::text,''),'[^0-9]','','g')
                in (substring(i.mobile from 2), right(i.mobile,10)))
      and not exists (select 1 from gurukulam.principal_registrations d where d.school_code=p_school
        and (d.mobile is distinct from i.mobile or lower(btrim(d.full_name)) is distinct from lower(i.full_name)))
    for update of i;
  if not found then return null; end if;

  if p_action='setup' then
    return to_jsonb(v_invite.completed_at is null and not exists (
      select 1 from gurukulam.requesters where school_code=p_school or auth_user_id=p_auth));
  end if;

  if p_action='complete' and v_invite.completed_at is null then
    if not exists (select 1 from auth.users u where u.id=p_auth and coalesce(u.encrypted_password,'')<>'')
        or exists (select 1 from gurukulam.requesters where school_code=p_school or auth_user_id=p_auth)
    then raise sqlstate 'PT409'; end if;
    insert into gurukulam.requesters(auth_user_id,school_code,active) values(p_auth,p_school,true);
    update gurukulam.principal_email_invites set completed_at=now() where school_code=p_school;
    return 'true'::jsonb;
  end if;

  if v_invite.completed_at is null or not exists (
    select 1 from gurukulam.requesters r where r.auth_user_id=v_invite.auth_user_id and r.school_code=p_school and r.active
  ) then return null; end if;

  if p_action='complete' then return 'true'::jsonb; end if;
  if p_action='lookup' then
    return jsonb_build_object('email',v_invite.email,'auth_user_id',v_invite.auth_user_id);
  end if;
  if p_action='issue' and p_mobile=v_invite.mobile and p_session_hash ~ '^[0-9a-f]{64}$' then
    -- Password-bound grants have no usable enrollment code. Never replace a code-backed grant.
    insert into gurukulam.requester_device_grants as g
        (school_code,auth_user_id,code_hash,redeem_before,session_hash,session_expires_at)
      values(p_school,p_auth,p_session_hash,'-infinity',p_session_hash,now()+interval '24 hours')
    on conflict (school_code) do update
      set session_hash=excluded.session_hash,session_expires_at=excluded.session_expires_at,revoked_at=null
      where g.auth_user_id=excluded.auth_user_id and g.redeem_before='-infinity';
    if not found then raise sqlstate 'PT409'; end if;
    return jsonb_build_object('auth_user_id',p_auth,'school_code',p_school);
  end if;
  return null;
exception when unique_violation then raise sqlstate 'PT409';
end;
$$;
revoke all on function public.gurukulam_principal_email_access(text,text,uuid,text,text) from public, anon, authenticated;
grant execute on function public.gurukulam_principal_email_access(text,text,uuid,text,text) to service_role;

-- The bulk employee sync must never adopt invitation-only Principal identities,
-- including the brief interval before the invite API returns an Auth ID.
create or replace function public.gurukulam_principal_email_profile_exclusions()
returns uuid[] language sql security definer set search_path = '' stable as $$
  select coalesce(array_agg(distinct u.id), '{}'::uuid[])
  from auth.users u join gurukulam.principal_email_invites i on
    u.id=i.auth_user_id or (i.auth_user_id is null and lower(u.email)=i.email);
$$;
revoke all on function public.gurukulam_principal_email_profile_exclusions() from public, anon, authenticated;
grant execute on function public.gurukulam_principal_email_profile_exclusions() to service_role;
commit;
