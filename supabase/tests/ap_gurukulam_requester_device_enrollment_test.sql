-- Requires a disposable database with the Gurukulam ticketing, pilot and
-- requester-device proposals installed. All test records are synthetic.
begin;

insert into auth.users (id, phone, phone_confirmed_at) values
  ('00000000-0000-4000-8000-000000000001', '910000000001', now()),
  ('00000000-0000-4000-8000-000000000002', '910000000002', now()),
  ('00000000-0000-4000-8000-000000000003', null, null),
  ('00000000-0000-4000-8000-000000000004', null, null);

update gurukulam.clients set active = true where code = 'AP_GURUKULAM';
insert into gurukulam.schools (code, client_code, name, active) values
  ('DEVICE-FIXTURE-A', 'AP_GURUKULAM', 'Device Fixture School A', true),
  ('DEVICE-FIXTURE-B', 'AP_GURUKULAM', 'Device Fixture School B', true);
insert into gurukulam.requesters (auth_user_id, school_code) values
  ('00000000-0000-4000-8000-000000000001', 'DEVICE-FIXTURE-A'),
  ('00000000-0000-4000-8000-000000000002', 'DEVICE-FIXTURE-B');

do $$
begin
  begin
    perform gurukulam.issue_requester_device_code(
      'DEVICE-FIXTURE-A', '00000000-0000-4000-8000-000000000001', repeat('a', 64));
    raise exception 'Issued a code for a school without an active area';
  exception when sqlstate 'PT403' then null;
  end;
end;
$$;

insert into gurukulam.areas (id, school_code, code, name) values
  ('00000000-0000-4000-8000-000000000011', 'DEVICE-FIXTURE-A', 'HALL', 'Hall'),
  ('00000000-0000-4000-8000-000000000012', 'DEVICE-FIXTURE-B', 'HALL', 'Hall');
insert into public.profiles (id, auth_user_id, full_name, role, mobile_access_enabled) values
  ('00000000-0000-4000-8000-000000000031', '00000000-0000-4000-8000-000000000003', 'Fixture Officer A', 'FO', true),
  ('00000000-0000-4000-8000-000000000032', '00000000-0000-4000-8000-000000000004', 'Fixture Officer B', 'FO', true);
insert into gurukulam.fo_assignments (school_code, profile_id) values
  ('DEVICE-FIXTURE-A', '00000000-0000-4000-8000-000000000031'),
  ('DEVICE-FIXTURE-B', '00000000-0000-4000-8000-000000000032');

select gurukulam.issue_requester_device_code(
  'DEVICE-FIXTURE-A', '00000000-0000-4000-8000-000000000001', repeat('a', 64));

do $$
begin
  if has_function_privilege('authenticated', 'public.gurukulam_requester_device(text,text,text,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.gurukulam_device_ticket_api(text,text,text,jsonb)', 'EXECUTE')
    or has_function_privilege('service_role', 'gurukulam.issue_requester_device_code(text,uuid,text)', 'EXECUTE')
    or has_table_privilege('authenticated', 'gurukulam.requester_device_grants', 'SELECT') then
    raise exception 'An unauthorized role can read or issue an enrollment';
  end if;
end;
$$;

set local role service_role;

do $$
declare
  school constant text := 'DEVICE-FIXTURE-A';
  other_school constant text := 'DEVICE-FIXTURE-B';
  device constant text := repeat('b', 64);
  other_device constant text := repeat('c', 64);
  code constant text := repeat('a', 64);
  principal constant uuid := '00000000-0000-4000-8000-000000000001';
  other_principal constant uuid := '00000000-0000-4000-8000-000000000002';
  officer constant uuid := '00000000-0000-4000-8000-000000000003';
  other_officer constant uuid := '00000000-0000-4000-8000-000000000004';
  school_area constant uuid := '00000000-0000-4000-8000-000000000011';
  other_area constant uuid := '00000000-0000-4000-8000-000000000012';
  before_photo constant text := 'aGVsbG8=';
  submission jsonb := jsonb_build_object(
    'request_id', gen_random_uuid(), 'area_id', school_area, 'issue', 'Fixture test', 'photo', before_photo);
  ticket_a jsonb;
  ticket_b jsonb;
  cancellable jsonb;
  evidence_input jsonb;
begin
  if public.gurukulam_requester_device('enroll', school, device, '+910000000001') is not null
    or public.gurukulam_requester_device('enroll', school, device, '+910000000002', code) is not null then
    raise exception 'An invalid enrollment was granted';
  end if;
  if public.gurukulam_requester_device('enroll', school, device, '+910000000001', code)->>'auth_user_id'
      is distinct from principal::text then
    raise exception 'The verified requester could not enroll';
  end if;
  if public.gurukulam_requester_device('enroll', school, device, '+910000000001', code) is null
    or public.gurukulam_requester_device('enroll', school, other_device, '+910000000001', code) is not null
    or public.gurukulam_requester_device('session', other_school, device) is not null then
    raise exception 'Enrollment retry or cross-device or cross-school policy failed';
  end if;
  begin
    perform public.gurukulam_device_ticket_api(school, device, 'submit', submission || jsonb_build_object('area_id', other_area));
    raise exception 'Requester could use another school area';
  exception when sqlstate 'PT400' then null;
  end;

  ticket_a := public.gurukulam_device_ticket_api(school, device, 'submit', submission);
  if public.gurukulam_device_ticket_api(school, device, 'submit', submission)->>'id'
    is distinct from ticket_a->>'id' then
    raise exception 'Retry created a second ticket';
  end if;
  ticket_b := public.gurukulam_ticket_api(other_principal, 'requester', 'submit',
    submission || jsonb_build_object('request_id', gen_random_uuid(), 'area_id', other_area, 'session_school', other_school));
  if jsonb_array_length(public.gurukulam_device_ticket_api(school, device, 'list', '{}')) <> 1
    or jsonb_array_length(public.gurukulam_ticket_api(officer, 'fo', 'list', jsonb_build_object('pilot_school', school))) <> 1
    or jsonb_array_length(public.gurukulam_ticket_api(other_officer, 'fo', 'list', jsonb_build_object('pilot_school', other_school))) <> 1 then
    raise exception 'School or assigned-FO queue returned the wrong tickets';
  end if;
  begin
    perform public.gurukulam_device_ticket_api(school, device, 'evidence', jsonb_build_object('id', ticket_b->>'id', 'kind', 'before'));
    raise exception 'Requester read the other school photo';
  exception when sqlstate 'PT404' then null;
  end;

  evidence_input := jsonb_build_object('id', ticket_a->>'id', 'kind', 'before');
  if public.gurukulam_device_ticket_api(school, device, 'evidence', evidence_input)
       is distinct from to_jsonb(before_photo) then
    raise exception 'Requester could not view their open ticket photo';
  end if;
  perform public.gurukulam_ticket_api(officer, 'fo', 'close', jsonb_build_object(
    'id', ticket_a->>'id', 'photo', 'd29ybGQ=', 'pilot_school', school));
  if jsonb_array_length(public.gurukulam_device_ticket_api(school, device, 'list', '{}')) <> 0 then
    raise exception 'Closed ticket is still in Open Tickets';
  end if;
  if public.gurukulam_device_ticket_api(school, device, 'receipt', submission)->>'status' is distinct from 'closed'
    or (public.gurukulam_device_ticket_api(school, device, 'receipt', submission) ? 'issue') then
    raise exception 'Closed receipt did not preserve safe retry metadata';
  end if;
  begin
    perform public.gurukulam_device_ticket_api(school, device, 'evidence', evidence_input);
    raise exception 'Requester read closed ticket evidence';
  exception when sqlstate 'PT404' then null;
  end;

  cancellable := public.gurukulam_device_ticket_api(school, device, 'submit',
    submission || jsonb_build_object('request_id', gen_random_uuid()));
  for attempt in 1..2 loop
    if public.gurukulam_device_ticket_api(school, device, 'cancel',
      jsonb_build_object('id', cancellable->>'id'))->>'status' is distinct from 'cancelled' then
      raise exception 'Requester cancellation retry could not confirm cancellation';
    end if;
  end loop;

  perform public.gurukulam_requester_device('sign-out', school, device);
  if public.gurukulam_requester_device('session', school, device) is not null then
    raise exception 'Signed-out device still has access';
  end if;
end;
$$;

rollback;
