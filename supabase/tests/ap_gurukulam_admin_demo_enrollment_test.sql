-- Run only on a disposable database after the three Gurukulam enrollment proposals.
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
  v_demo constant uuid := '10000000-0000-4000-8000-000000000005';
  v_hash constant text := repeat('a', 64);
  v_identity uuid;
begin
  if has_function_privilege('anon','public.gurukulam_enroll_demo_principal(uuid,text,uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.gurukulam_enroll_demo_principal(uuid,text,uuid,text)','EXECUTE')
    or has_table_privilege('authenticated','gurukulam.demo_principal_enrollment_audit','SELECT') then
    raise exception 'Unsafe permission on enrollment';
  end if;
  begin
    perform public.gurukulam_enroll_demo_principal(v_fo, 'ADMIN-DEMO-A', v_demo, v_hash);
    raise exception 'Non-admin was allowed to enroll';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.gurukulam_enroll_demo_principal(v_admin, 'ADMIN-DEMO-B', v_demo, v_hash);
    raise exception 'An unrelated school was allowed';
  exception when sqlstate 'PT409' then null; end;
  foreach v_identity in array array[
    '10000000-0000-4000-8000-000000000002'::uuid,
    '10000000-0000-4000-8000-000000000003'::uuid,
    '10000000-0000-4000-8000-000000000004'::uuid
  ] loop
    begin
      perform public.gurukulam_enroll_demo_principal(v_admin, 'ADMIN-DEMO-A', v_identity, v_hash);
      raise exception 'An employee, unverified or roster identity was allowed';
    exception when sqlstate 'PT403' then null; end;
  end loop;
  perform public.gurukulam_enroll_demo_principal(v_admin, 'ADMIN-DEMO-A', v_demo, v_hash);
  if (select count(*) from gurukulam.demo_principal_enrollment_audit where school_code = 'ADMIN-DEMO-A' and auth_user_id = v_demo and actor_id = v_admin) <> 1
    or (select count(*) from gurukulam.requesters where school_code = 'ADMIN-DEMO-A' and active) <> 1 then
    raise exception 'Expected one requester and one audit record';
  end if;
  if public.gurukulam_requester_device('enroll', 'ADMIN-DEMO-A', repeat('b',64), '+919000000005', v_hash)->>'auth_user_id'
    is distinct from v_demo::text then raise exception 'Demo device could not enroll'; end if;
  if public.gurukulam_requester_device('session', 'ADMIN-DEMO-B', repeat('b',64)) is not null then
    raise exception 'Demo session crossed school scope';
  end if;
  begin
    perform public.gurukulam_enroll_demo_principal(v_admin, 'ADMIN-DEMO-A', '10000000-0000-4000-8000-000000000006', v_hash);
    raise exception 'A second requester was allowed';
  exception when sqlstate 'PT409' then null; end;
end;
$$;

rollback;
