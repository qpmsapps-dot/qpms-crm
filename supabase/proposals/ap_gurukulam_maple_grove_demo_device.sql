begin;

create table gurukulam.maple_grove_demo_devices (
  actor_id uuid primary key references public.profiles(id) on delete cascade,
  actor_auth_id uuid not null,
  code_hash text unique check (code_hash ~ '^[a-f0-9]{64}$'),
  device_hash text unique check (device_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  check ((code_hash is null) <> (device_hash is null))
);
alter table gurukulam.maple_grove_demo_devices enable row level security;
revoke all on gurukulam.maple_grove_demo_devices from public, anon, authenticated, service_role;

create function gurukulam.is_maple_grove_admin(p_id uuid, p_auth uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.profiles p where p.id=p_id and p.auth_user_id=p_auth
      and p.is_active and p.web_access_enabled is distinct from false
      and regexp_replace(upper(p.role::text), '[^A-Z0-9]', '', 'g')
        in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN')
      and regexp_replace(upper(coalesce(p.status::text, '')), '[^A-Z0-9]', '', 'g')
        not in ('INACTIVE','DISABLED','DEACTIVATED')
  );
$$;
revoke all on function gurukulam.is_maple_grove_admin(uuid,uuid) from public, anon, authenticated, service_role;

create function public.gurukulam_manage_maple_grove_demo_device(
  p_actor uuid, p_auth uuid, p_action text, p_code_hash text
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not gurukulam.is_maple_grove_admin(p_actor,p_auth)
    then raise insufficient_privilege using message='Active platform admin required.'; end if;
  if p_action='revoke' then
    delete from gurukulam.maple_grove_demo_devices where actor_id=p_actor;
  elsif p_action='issue' and p_code_hash ~ '^[a-f0-9]{64}$' then
    -- Only one device or pending QR per admin. Reissuing replaces both.
    insert into gurukulam.maple_grove_demo_devices(actor_id,actor_auth_id,code_hash,expires_at)
      values(p_actor,p_auth,p_code_hash,now()+interval '20 minutes')
    on conflict(actor_id) do update set actor_auth_id=excluded.actor_auth_id,
      code_hash=excluded.code_hash,device_hash=null,expires_at=excluded.expires_at;
  else raise sqlstate 'PT400' using message='Invalid demo operation.';
  end if;
end;
$$;
revoke all on function public.gurukulam_manage_maple_grove_demo_device(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.gurukulam_manage_maple_grove_demo_device(uuid,uuid,text,text) to service_role;

create function public.gurukulam_maple_grove_demo_device(
 p_action text, p_device_hash text, p_code_hash text default null,
 p_pilot text default null, p_expected_fo text default null,
 p_request uuid default null, p_photo text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
 v_grant gurukulam.maple_grove_demo_devices%rowtype;
 v_receipt jsonb;
begin
 if p_device_hash is null or p_device_hash !~ '^[a-f0-9]{64}$'
   then raise sqlstate 'PT401' using message='Get a new demo QR from CRM.'; end if;
 if p_action='enroll' and p_code_hash ~ '^[a-f0-9]{64}$' then
   select * into v_grant from gurukulam.maple_grove_demo_devices
     where code_hash=p_code_hash and expires_at>now() for update;
 elsif p_action in ('session','submit','sign-out') then
   select * into v_grant from gurukulam.maple_grove_demo_devices
     where device_hash=p_device_hash and expires_at>now() for update;
 else raise sqlstate 'PT401' using message='Get a new demo QR from CRM.';
 end if;
 if not found or not gurukulam.is_maple_grove_admin(v_grant.actor_id,v_grant.actor_auth_id)
   then raise sqlstate 'PT401' using message='Get a new demo QR from CRM.'; end if;

 if p_action='enroll' then
   update gurukulam.maple_grove_demo_devices set code_hash=null, device_hash=p_device_hash,
     expires_at=now()+interval '24 hours' where actor_id=v_grant.actor_id;
 elsif p_action='sign-out' then
   delete from gurukulam.maple_grove_demo_devices where actor_id=v_grant.actor_id;
   return jsonb_build_object('signed_out',true);
 elsif p_action='submit' then
   v_receipt := public.gurukulam_submit_admin_demo_ticket(
     v_grant.actor_id,v_grant.actor_auth_id,p_pilot,p_expected_fo,p_request,p_photo
   );
   return jsonb_build_object('reference',v_receipt->>'reference');
 end if;
 return jsonb_build_object('school','Maple Grove Demo School');
exception when unique_violation then
 raise sqlstate 'PT401' using message='Get a new demo QR from CRM.';
end;
$$;
revoke all on function public.gurukulam_maple_grove_demo_device(text,text,text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.gurukulam_maple_grove_demo_device(text,text,text,text,text,uuid,text) to service_role;
commit;
