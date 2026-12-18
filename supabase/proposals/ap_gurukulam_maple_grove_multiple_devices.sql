begin;

alter table gurukulam.maple_grove_demo_devices
  add column device_id uuid not null default gen_random_uuid(),
  add column label text not null default 'Demo phone' check(length(btrim(label)) between 1 and 60),
  add column legacy boolean not null default true,
  drop constraint maple_grove_demo_devices_pkey,
  add primary key (device_id);
create index maple_grove_demo_devices_owner_expiry on gurukulam.maple_grove_demo_devices(actor_id,expires_at);
create unique index maple_grove_demo_devices_one_legacy_slot on gurukulam.maple_grove_demo_devices(actor_id) where legacy;

-- Retain the prior RPC while the existing API deploy is draining. It can only touch
-- the legacy slot, never the new individually named phones.
create or replace function public.gurukulam_manage_maple_grove_demo_device(
  p_actor uuid, p_auth uuid, p_action text, p_code_hash text
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not gurukulam.is_maple_grove_admin(p_actor,p_auth)
    then raise insufficient_privilege using message='Active platform admin required.'; end if;
  perform 1 from public.profiles where id=p_actor for update;
  if p_action='revoke' then
    delete from gurukulam.maple_grove_demo_devices where actor_id=p_actor and legacy;
  elsif p_action='issue' and p_code_hash ~ '^[a-f0-9]{64}$' then
    delete from gurukulam.maple_grove_demo_devices where actor_id=p_actor and (legacy or expires_at<=now());
    if (select count(*) from gurukulam.maple_grove_demo_devices where actor_id=p_actor)>=10
      then raise sqlstate 'PT409' using message='Revoke an unused demo phone before issuing another QR.'; end if;
    insert into gurukulam.maple_grove_demo_devices(actor_id,actor_auth_id,code_hash,expires_at,legacy)
      values(p_actor,p_auth,p_code_hash,now()+interval '20 minutes',true);
  else raise sqlstate 'PT400' using message='Invalid demo operation.';
  end if;
end;
$$;

create function public.gurukulam_manage_maple_grove_demo_slots(
  p_actor uuid, p_auth uuid, p_action text, p_label text default null,
  p_code_hash text default null, p_device_id uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_device_id uuid;
begin
  if not gurukulam.is_maple_grove_admin(p_actor,p_auth)
    then raise insufficient_privilege using message='Active platform admin required.'; end if;

  if p_action='list' then
    return (select coalesce(jsonb_agg(jsonb_build_object(
      'id',d.device_id,'label',d.label,'expires_at',d.expires_at,
      'status',case when d.device_hash is not null then 'signed_in' else 'waiting_for_scan' end
    ) order by d.expires_at desc,d.device_id), '[]'::jsonb)
    from gurukulam.maple_grove_demo_devices d
    where d.actor_id=p_actor and d.actor_auth_id=p_auth and d.expires_at>now());
  end if;

  -- Serialize state changes for this issuer; device redemption uses a row lock.
  perform 1 from public.profiles where id=p_actor for update;
  if p_action='revoke' and p_device_id is not null then
    delete from gurukulam.maple_grove_demo_devices
      where actor_id=p_actor and actor_auth_id=p_auth and device_id=p_device_id;
    if not found then raise sqlstate 'PT404' using message='Demo phone not found.'; end if;
    return jsonb_build_object('revoked',true);
  elsif p_action='issue' and length(btrim(p_label)) between 1 and 60 and p_code_hash ~ '^[a-f0-9]{64}$' then
    delete from gurukulam.maple_grove_demo_devices where actor_id=p_actor and expires_at<=now();
    if (select count(*) from gurukulam.maple_grove_demo_devices where actor_id=p_actor)>=10
      then raise sqlstate 'PT409' using message='Revoke an unused demo phone before issuing another QR.'; end if;
    insert into gurukulam.maple_grove_demo_devices(actor_id,actor_auth_id,label,code_hash,expires_at,legacy)
      values(p_actor,p_auth,btrim(p_label),p_code_hash,now()+interval '20 minutes',false)
      returning device_id into v_device_id;
    return jsonb_build_object('id',v_device_id);
  else raise sqlstate 'PT400' using message='Invalid demo phone operation.';
  end if;
end;
$$;
revoke all on function public.gurukulam_manage_maple_grove_demo_slots(uuid,uuid,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.gurukulam_manage_maple_grove_demo_slots(uuid,uuid,text,text,text,uuid) to service_role;

create or replace function public.gurukulam_maple_grove_demo_device(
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
     expires_at=now()+interval '24 hours' where device_id=v_grant.device_id;
 elsif p_action='sign-out' then
   delete from gurukulam.maple_grove_demo_devices where device_id=v_grant.device_id;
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
