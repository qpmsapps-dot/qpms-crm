-- Run only on a disposable database after the roster activation proposal.
begin;

insert into auth.users (id, phone, phone_confirmed_at) values
  ('10000000-0000-4000-8000-000000000001', null, null),
  ('10000000-0000-4000-8000-000000000002', '919000000002', now()),
  ('10000000-0000-4000-8000-000000000003', '919000000003', null),
  ('10000000-0000-4000-8000-000000000004', '919000000004', now()),
  ('10000000-0000-4000-8000-000000000005', '919000000005', now()),
  ('10000000-0000-4000-8000-000000000006', '919000000006', now());

insert into public.profiles (id, auth_user_id, full_name, role, mobile_access_enabled, is_active, web_access_enabled) values
  ('10000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000001', 'Fixture Admin', 'Admin', false, true, true),
  ('10000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-000000000002', 'Fixture Officer', 'FO', true, true, true);

update gurukulam.clients set active = true where code = 'AP_GURUKULAM';
insert into gurukulam.schools (code, client_code, name, district, active) values
  ('ADMIN-DEMO-A', 'AP_GURUKULAM', 'Duppalavalasa', 'Srikakulam', true),
  ('ADMIN-DEMO-B', 'AP_GURUKULAM', 'Other school', 'Srikakulam', true);
insert into gurukulam.areas (school_code, code, name, active) values
  ('ADMIN-DEMO-A', 'SCHOOL_BUILDING', 'School Building', true),
  ('ADMIN-DEMO-B', 'SCHOOL_BUILDING', 'School Building', true);
insert into gurukulam.fo_assignments (school_code, profile_id, active) values
  ('ADMIN-DEMO-A', '10000000-0000-4000-8000-000000000012', true),
  ('ADMIN-DEMO-B', '10000000-0000-4000-8000-000000000012', true);
insert into gurukulam.principal_registrations (school_code, full_name, mobile, updated_by) values
  ('ADMIN-DEMO-A', 'Roster Fixture', '+919000000004', '10000000-0000-4000-8000-000000000011');

do $$
declare
  v_admin constant uuid := '10000000-0000-4000-8000-000000000011';
  v_fo constant uuid := '10000000-0000-4000-8000-000000000012';
  v_principal constant uuid := '10000000-0000-4000-8000-000000000004';
  v_school constant text := 'ADMIN-DEMO-A';
  v_code constant text := repeat('a',64);
  v_session constant text := repeat('b',64);
  v_draft jsonb;
  v_grant jsonb;
  v_phone text;
begin
  if has_function_privilege('authenticated','public.gurukulam_activate_roster_principal(uuid,text,text)','EXECUTE')
    or has_function_privilege('anon','public.gurukulam_activate_roster_principal(uuid,text,text)','EXECUTE')
    or has_table_privilege('authenticated','gurukulam.principal_activation_audit','SELECT') then
    raise exception 'Public access to activation or audit';
  end if;
  begin
    perform public.gurukulam_activate_roster_principal(v_fo, v_school, v_code);
    raise exception 'Non-admin was allowed to activate';
  exception when insufficient_privilege then null; end;
  begin
    perform public.gurukulam_activate_roster_principal(v_admin, 'ADMIN-DEMO-B', v_code);
    raise exception 'A different school was allowed';
  exception when sqlstate 'PT409' then null; end;
  foreach v_phone in array array['+919000000002','+919000000003','+919000000099'] loop
    update gurukulam.principal_registrations set mobile=v_phone where school_code=v_school;
    begin
      perform public.gurukulam_activate_roster_principal(v_admin, v_school, v_code);
      raise exception 'Employee, unverified, or nonexistent identity was accepted';
    exception when sqlstate 'PT412' then null; end;
  end loop;
  update gurukulam.principal_registrations set mobile='+919000000004' where school_code=v_school;
  update public.profiles set mobile='9000000004' where id=v_fo;
  begin
    perform public.gurukulam_activate_roster_principal(v_admin, v_school, v_code);
    raise exception 'Staff phone on a different Auth identity was accepted';
  exception when sqlstate 'PT412' then null; end;
  update public.profiles set mobile=null where id=v_fo;
  if exists (select 1 from gurukulam.requesters where school_code=v_school) then
    raise exception 'Failed activations mutated the school';
  end if;

  select to_jsonb(d) into v_draft from gurukulam.principal_registrations d where school_code=v_school;
  perform public.gurukulam_activate_roster_principal(v_admin, v_school, v_code);
  if (select to_jsonb(d) from gurukulam.principal_registrations d where school_code=v_school) is distinct from v_draft
    or (select count(*) from gurukulam.principal_activation_audit where school_code=v_school and auth_user_id=v_principal and actor_id=v_admin) <> 1 then
    raise exception 'Activation changed the draft or failed to record its audit';
  end if;
  select to_jsonb(g) into v_grant from gurukulam.requester_device_grants g where g.school_code=v_school;
  if v_grant->>'code_hash' is distinct from v_code then raise exception 'Enrollment grant missing'; end if;
  begin
    perform public.gurukulam_activate_roster_principal(v_admin, v_school, repeat('c',64));
    raise exception 'Duplicate activation replaced existing access';
  exception when sqlstate 'PT409' then null; end;
  if (select to_jsonb(g) from gurukulam.requester_device_grants g where g.school_code=v_school) is distinct from v_grant then
    raise exception 'Existing grant was changed';
  end if;
  if public.gurukulam_requester_device('enroll', v_school, v_session, '+919000000004', v_code)->>'auth_user_id'
    is distinct from v_principal::text then raise exception 'Saved Principal could not enroll'; end if;
  if public.gurukulam_requester_device('session', 'ADMIN-DEMO-B', v_session) is not null then
    raise exception 'Roster Principal session crossed school scope';
  end if;
end;
$$;

rollback;
