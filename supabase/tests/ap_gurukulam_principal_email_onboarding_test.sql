begin;
do $$
declare
  admin_id constant uuid := '10000000-0000-4000-8000-000000000011';
  fo_id constant uuid := '10000000-0000-4000-8000-000000000012';
  principal_id constant uuid := '10000000-0000-4000-8000-000000000103';
  other_id constant uuid := '10000000-0000-4000-8000-000000000104';
  request_id constant uuid := '10000000-0000-4000-8000-000000000305';
  school constant text := 'EMAIL-FIXTURE-A';
  other_school constant text := 'EMAIL-FIXTURE-B';
  address constant text := 'principal@example.invalid';
  phone constant text := '+919000000123';
  digest constant text := repeat('a',64);
  next_digest constant text := repeat('b',64);
begin
  if has_table_privilege('authenticated','gurukulam.principal_email_invites','SELECT')
     or has_function_privilege('anon','public.gurukulam_principal_email_access(text,text,uuid,text,text)','EXECUTE')
     or has_function_privilege('authenticated','public.gurukulam_principal_email_profile_exclusions()','EXECUTE')
     or not has_function_privilege('service_role','public.gurukulam_principal_email_access(text,text,uuid,text,text)','EXECUTE')
  then raise exception 'Invalid grants'; end if;
  insert into public.profiles(id,auth_user_id,full_name,role,email,mobile) values
    (admin_id,admin_id,'Fixture Admin','Admin','admin@example.invalid',null),
    (fo_id,fo_id,'Fixture Officer','FO','staff@example.invalid','9000000130');
  update gurukulam.clients set active=true where code='AP_GURUKULAM';
  insert into gurukulam.schools(code,client_code,name,district,active) values
    (school,'AP_GURUKULAM','Email Fixture A','Fixture',true),
    (other_school,'AP_GURUKULAM','Email Fixture B','Fixture',true);
  insert into gurukulam.areas(school_code,code,name,active) values
    (school,'SCHOOL_BUILDING','School Building',true),
    (other_school,'SCHOOL_BUILDING','School Building',true);
  insert into gurukulam.fo_assignments(school_code,profile_id,active) values
    (school,fo_id,true),(other_school,fo_id,true);
  insert into gurukulam.principal_registrations(school_code,full_name,mobile,updated_by)
    values(school,'Fixture Principal',phone,admin_id);

  begin
    perform public.gurukulam_principal_email_invite('reserve',school,request_id,fo_id,'Fixture Principal',phone,address);
    raise exception 'FO could invite';
  exception when insufficient_privilege then null; end;
  begin
    perform public.gurukulam_principal_email_invite('reserve',school,request_id,admin_id,'Incorrect name',phone,address);
    raise exception 'Changed saved draft accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.gurukulam_principal_email_invite('reserve',school,request_id,admin_id,'Fixture Principal',phone,'staff@example.invalid');
    raise exception 'Staff email accepted';
  exception when sqlstate 'PT409' then null; end;
  perform public.gurukulam_principal_email_invite('reserve',school,request_id,admin_id,'Fixture Principal',phone,address);
  begin
    perform public.gurukulam_principal_email_invite('reserve',school,request_id,admin_id,'Fixture Principal',phone,address);
    raise exception 'Duplicate reservation accepted';
  exception when sqlstate 'PT409' then null; end;

  insert into auth.users(id,email,invited_at) values
    (principal_id,address,now()),(other_id,'other@example.invalid',now());
  if public.gurukulam_principal_email_profile_exclusions() <> array[principal_id] then
    raise exception 'Pending Principal may be imported as staff';
  end if;
  begin
    perform public.gurukulam_principal_email_invite('release',school,request_id,admin_id);
    raise exception 'Released a delivered invitation';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.gurukulam_principal_email_invite('bind',school,request_id,admin_id,p_auth=>other_id);
    raise exception 'Wrong Auth identity was bound';
  exception when sqlstate 'PT409' then null; end;
  perform public.gurukulam_principal_email_invite('bind',school,request_id,admin_id,p_auth=>principal_id);
  if public.gurukulam_principal_email_access('setup',school,principal_id) is not null
    or public.gurukulam_principal_email_access('lookup',school,p_mobile=>phone) is not null
    or exists(select 1 from gurukulam.requesters where auth_user_id=principal_id)
  then raise exception 'Invite activated before mailbox confirmation'; end if;
  update auth.users set email_confirmed_at=now() where id=principal_id;
  if public.gurukulam_principal_email_access('setup',school,principal_id) is distinct from 'true'::jsonb
    or public.gurukulam_principal_email_access('setup',other_school,principal_id) is not null
    or public.gurukulam_principal_email_access('setup',school,other_id) is not null
  then raise exception 'Setup not restricted to invited school identity'; end if;
  begin
    perform public.gurukulam_principal_email_access('complete',school,principal_id);
    raise exception 'Completed without password';
  exception when sqlstate 'PT409' then null; end;
  -- Fixture represents the boolean result of password creation by Supabase Auth.
  update auth.users set encrypted_password='synthetic-nonempty' where id=principal_id;
  if public.gurukulam_principal_email_access('complete',school,principal_id) is distinct from 'true'::jsonb
    or public.gurukulam_principal_email_access('complete',school,principal_id) is distinct from 'true'::jsonb
    or public.gurukulam_principal_email_access('setup',school,principal_id) is distinct from 'false'::jsonb
  then raise exception 'Complete not safe to retry or setup was not closed'; end if;
  if public.gurukulam_principal_email_access('issue',other_school,principal_id,phone,digest) is not null
    or public.gurukulam_principal_email_access('issue',school,other_id,phone,digest) is not null
  then raise exception 'Cross-school or cross-account issue'; end if;

  insert into gurukulam.requester_device_grants(school_code,auth_user_id,code_hash,redeem_before)
    values(school,principal_id,repeat('c',64),now()+interval '20 minutes');
  begin
    perform public.gurukulam_principal_email_access('issue',school,principal_id,phone,digest);
    raise exception 'Overwrote a legacy enrollment grant';
  exception when sqlstate 'PT409' then null; end;
  delete from gurukulam.requester_device_grants where school_code=school;
  if public.gurukulam_principal_email_access('issue',school,principal_id,phone,digest)->>'school_code' is distinct from school
    or public.gurukulam_requester_device('session',school,digest)->>'auth_user_id' is distinct from principal_id::text
    or public.gurukulam_requester_device('session',other_school,digest) is not null
  then raise exception 'Device session did not respect the school'; end if;
  perform public.gurukulam_principal_email_access('issue',school,principal_id,phone,next_digest);
  if public.gurukulam_requester_device('session',school,digest) is not null
    or public.gurukulam_requester_device('session',school,next_digest)->>'auth_user_id' is distinct from principal_id::text
  then raise exception 'Device session did not rotate'; end if;
  perform public.gurukulam_requester_device('sign-out',school,next_digest);
  if public.gurukulam_requester_device('session',school,next_digest) is not null
    or not exists(select 1 from gurukulam.principal_registrations where school_code=school and mobile=phone)
    or exists(select 1 from public.profiles where auth_user_id=principal_id)
  then raise exception 'Sign-out, draft preservation or role isolation failed'; end if;
end;
$$;
rollback;
