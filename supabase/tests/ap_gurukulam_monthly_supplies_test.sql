-- Run in a disposable database after the Gurukulam ticketing, pilot,
-- device-enrollment and monthly-supplies proposals. Identities are synthetic.
begin;

insert into auth.users (id, phone, phone_confirmed_at) values
  ('00000000-0000-4000-8000-000000000001', '910000000001', now()),
  ('00000000-0000-4000-8000-000000000002', '910000000002', now()),
  ('00000000-0000-4000-8000-000000000003', null, null),
  ('00000000-0000-4000-8000-000000000004', null, null),
  ('00000000-0000-4000-8000-000000000005', null, null);
insert into public.profiles (id, auth_user_id, full_name, role, mobile_access_enabled, web_access_enabled) values
  ('00000000-0000-4000-8000-000000000031', '00000000-0000-4000-8000-000000000003', 'Fixture Officer A', 'FO', true, false),
  ('00000000-0000-4000-8000-000000000032', '00000000-0000-4000-8000-000000000004', 'Fixture Officer B', 'FO', true, false),
  ('00000000-0000-4000-8000-000000000033', '00000000-0000-4000-8000-000000000005', 'Fixture Monitor', 'AP Gurukulam Head Office', false, true);
insert into gurukulam.head_office (profile_id) values ('00000000-0000-4000-8000-000000000033');

update gurukulam.clients set active = true where code = 'AP_GURUKULAM';
insert into gurukulam.schools (code, client_code, name, active) values
  ('SUPPLIES-TEST-A', 'AP_GURUKULAM', 'Duppalavalasa', true),
  ('SUPPLIES-TEST-B', 'AP_GURUKULAM', 'Fixture School B', true);
insert into gurukulam.fo_assignments (school_code, profile_id) values
  ('SUPPLIES-TEST-A', '00000000-0000-4000-8000-000000000031'),
  ('SUPPLIES-TEST-B', '00000000-0000-4000-8000-000000000032');
insert into gurukulam.requesters (auth_user_id, school_code) values
  ('00000000-0000-4000-8000-000000000001', 'SUPPLIES-TEST-A'),
  ('00000000-0000-4000-8000-000000000002', 'SUPPLIES-TEST-B');
insert into gurukulam.areas (school_code, code, name)
values ('SUPPLIES-TEST-B', 'BUILDING', 'School Building');
select gurukulam.configure_duppalavalasa_supplies('SUPPLIES-TEST-A');
select gurukulam.configure_duppalavalasa_supplies('SUPPLIES-TEST-A');
update gurukulam.supplies_pilots
set first_month = (first_month - interval '1 month')::date
where school_code = 'SUPPLIES-TEST-A';
select gurukulam.issue_requester_device_code(
  'SUPPLIES-TEST-A', '00000000-0000-4000-8000-000000000001', repeat('a', 64));
select gurukulam.issue_requester_device_code(
  'SUPPLIES-TEST-B', '00000000-0000-4000-8000-000000000002', repeat('b', 64));

do $$
begin
  if has_function_privilege('anon', 'public.gurukulam_requester_supplies(text,text,text,date,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.gurukulam_requester_supplies(text,text,text,date,text)', 'EXECUTE')
    or has_table_privilege('authenticated', 'gurukulam.supplies_reviews', 'SELECT') then
    raise exception 'Supplies access was granted to a public role';
  end if;
  if (select array_agg(name order by name) from gurukulam.areas where school_code = 'SUPPLIES-TEST-A' and active)
    is distinct from array['Open Area', 'School Building'] then
    raise exception 'The school must have exactly the two requested areas';
  end if;
end;
$$;

set local role service_role;
do $$
declare
  school constant text := 'SUPPLIES-TEST-A';
  other_school constant text := 'SUPPLIES-TEST-B';
  device constant text := repeat('c', 64);
  other_device constant text := repeat('d', 64);
  officer constant uuid := '00000000-0000-4000-8000-000000000003';
  other_officer constant uuid := '00000000-0000-4000-8000-000000000004';
  monitor constant uuid := '00000000-0000-4000-8000-000000000005';
  this_month constant date := gurukulam.supplies_month_at(statement_timestamp());
  last_month constant date := (this_month - interval '1 month')::date;
  first_result jsonb;
  result jsonb;
  ticket text;
begin
  if gurukulam.supplies_month_at('2026-12-31 18:29:59+00') <> '2026-12-01'::date
    or gurukulam.supplies_month_at('2026-12-31 18:30:00+00') <> '2027-01-01'::date then
    raise exception 'Supply month must switch at midnight IST';
  end if;
  if public.gurukulam_requester_device('enroll', school, device, '+910000000001', repeat('a',64)) is null
    or public.gurukulam_requester_device('enroll', other_school, other_device, '+910000000002', repeat('b',64)) is null then
    raise exception 'Could not enroll both test schools';
  end if;
  begin
    perform public.gurukulam_requester_supplies(school, other_device, 'submit', this_month, 'not_received');
    raise exception 'Another school submitted to the pilot';
  exception when sqlstate 'PT401' then null;
  end;
  begin
    perform public.gurukulam_requester_supplies(school, device, 'submit', (this_month + interval '1 month')::date, 'received');
    raise exception 'A future month accepted a supplies status';
  exception when sqlstate 'PT400' then null;
  end;
  result := public.gurukulam_requester_supplies(school, device, 'list');
  if jsonb_array_length(result->'reviews') <> 2 or result->'reviews'->0->>'status' <> 'pending' then
    raise exception 'Both unresolved months should be visible';
  end if;
  result := public.gurukulam_requester_supplies(school, device, 'submit', last_month, 'received');
  if result->>'status' <> 'received' or result->'ticket' is distinct from 'null'::jsonb then
    raise exception 'Received should create no ticket';
  end if;
  first_result := public.gurukulam_requester_supplies(school, device, 'submit', this_month, 'not_received');
  result := public.gurukulam_requester_supplies(school, device, 'submit', this_month, 'not_received');
  ticket := first_result->'ticket'->>'id';
  if ticket is null or result->'ticket'->>'id' is distinct from ticket
    or result->'ticket'->>'area' <> 'Cleaning Supplies' or result->'ticket'->>'has_before' <> 'false'
    or (select count(*) from gurukulam.tickets t where t.school_code = school) <> 1 then
    raise exception 'One photo-free Cleaning Supplies ticket should exist after retry';
  end if;
  if jsonb_array_length(public.gurukulam_requester_supplies(school, device, 'list')->'reviews') <> 1 then
    raise exception 'Not Received must remain visible';
  end if;
  if public.gurukulam_ticket_api(officer, 'fo', 'list', jsonb_build_object('pilot_school', school))->0->>'id' is distinct from ticket
    or jsonb_array_length(public.gurukulam_ticket_api(other_officer, 'fo', 'list', '{}')) <> 0
    or public.gurukulam_ticket_api(monitor, 'head-office', 'list', jsonb_build_object('pilot_school', school))->0->>'id'
      is distinct from ticket then
    raise exception 'Supplies ticket visibility is incorrectly scoped';
  end if;
  result := public.gurukulam_requester_supplies(school, device, 'submit', this_month, 'received');
  if result->'ticket'->>'id' is distinct from ticket or result->'ticket'->>'status' <> 'open'
    or jsonb_array_length(public.gurukulam_requester_supplies(school, device, 'list')->'reviews') <> 0 then
    raise exception 'Received must leave the prior ticket open and dismiss the monthly review';
  end if;
  perform public.gurukulam_ticket_api(officer, 'fo', 'start', jsonb_build_object('id', ticket, 'pilot_school', school));
  result := public.gurukulam_ticket_api(officer, 'fo', 'close',
    jsonb_build_object('id', ticket, 'pilot_school', school, 'photo', 'aGVsbG8='));
  if result->>'status' <> 'closed' or result->>'has_after' <> 'true' then
    raise exception 'Existing FO accept and close operations must handle supplies tickets';
  end if;
end;
$$;

rollback;
