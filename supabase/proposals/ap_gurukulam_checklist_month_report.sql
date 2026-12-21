-- Apply after core checklist schema, only for operational rollout.
create or replace function public.gurukulam_checklist_month_report(
  p_actor uuid, p_school text default null, p_month text default null, p_offset integer default 0
) returns jsonb language plpgsql security invoker set search_path = '' as $report$
declare
  actor_profile uuid;
  school jsonb;
  from_date date;
  from_time timestamptz;
  until_time timestamptz;
  visit_rows jsonb;
begin
  select p.id into actor_profile
    from public.profiles p join gurukulam.head_office h on h.profile_id = p.id
    where p.auth_user_id = p_actor and p.is_active and lower(trim(p.status)) = 'active'
      and p.web_access_enabled and h.active and h.tickets_only_web and p.role='Branch Head'
      and p.business='Gurukulam' and p.state='AP';
  if actor_profile is null then raise sqlstate 'PT403' using message = 'Checklist monitoring access is required.'; end if;
  if p_school is null then
    return (select jsonb_build_object('schools', coalesce(jsonb_agg(jsonb_build_object(
      'code',s.code,'name',s.name,'district',s.district
    ) order by s.name,s.code), '[]'::jsonb))
    from gurukulam.visit_checklist_monitor_schools m join gurukulam.schools s on s.code=m.school_code
    where m.profile_id=actor_profile and s.client_code='AP_GURUKULAM');
  end if;
  select jsonb_build_object('code',s.code,'name',s.name,'district',s.district) into school
  from gurukulam.visit_checklist_monitor_schools m join gurukulam.schools s on s.code=m.school_code
  where m.profile_id=actor_profile and s.client_code='AP_GURUKULAM' and s.code=p_school;
  if school is null then raise sqlstate 'PT403' using message = 'School checklist access is required.'; end if;
  if p_month is null or p_month !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' or p_offset is null or p_offset not between 0 and 999999
  then raise sqlstate 'PT400' using message = 'Choose a valid checklist month.'; end if;
  from_date := (p_month || '-01')::date;
  from_time := from_date::timestamp at time zone 'Asia/Kolkata';
  until_time := (from_date + interval '1 month') at time zone 'Asia/Kolkata';
  select coalesce(jsonb_agg(to_jsonb(v) order by submitted_at desc,id desc), '[]'::jsonb) into visit_rows from (
    select c.id,c.answers,c.question_snapshot as questions,c.latitude,c.longitude,c.captured_at,c.submitted_at,
      coalesce(nullif(p.display_name,''),nullif(p.full_name,''),p.employee_code,'Field Officer') as officer
    from gurukulam.visit_checklist_submissions c join public.profiles p on p.id=c.fo_profile_id
    where c.school_code=p_school and c.submitted_at>=from_time and c.submitted_at<until_time
    order by c.submitted_at desc,c.id desc limit 51 offset p_offset
  ) v;
  return jsonb_build_object('school',school,'has_more',jsonb_array_length(visit_rows)>50,
    'submissions',case when jsonb_array_length(visit_rows)>50 then visit_rows-50 else visit_rows end);
end;
$report$;
revoke all on function public.gurukulam_checklist_month_report(uuid,text,text,integer) from public, anon, authenticated;
grant execute on function public.gurukulam_checklist_month_report(uuid,text,text,integer) to service_role;
