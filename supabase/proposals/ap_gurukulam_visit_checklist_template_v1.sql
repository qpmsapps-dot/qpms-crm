begin;
-- AP Dr. B. R. Ambedkar Gurukulam School Cleaning Checklist, version 1.
-- Apply only after ap_gurukulam_visit_checklist.sql. Does not activate the template,
-- add monitor grants, submit demo data, or change any existing version.
do $checklist_template$
declare
  expected constant jsonb := '[{"key":"classrooms","label":"Classroom cleaning"},{"key":"laboratories","label":"Lab / practical classroom cleaning"},{"key":"principal_office","label":"Principal’s office cleaning"},{"key":"office_room","label":"Office room cleaning"},{"key":"corridors","label":"All corridors cleaning"},{"key":"staircase","label":"Staircase cleaning"},{"key":"prayer_ground","label":"School prayer ground cleaning"},{"key":"terrace","label":"Terrace cleaning"},{"key":"male_student_washrooms","label":"Male student washrooms cleaning"},{"key":"female_student_washrooms","label":"Female student washrooms cleaning"},{"key":"staff_washrooms","label":"Office staff washrooms cleaning"},{"key":"dormitories","label":"Dormitory cleaning"},{"key":"cobwebs_and_dusting","label":"Cobweb removal and dusting"},{"key":"doors_and_fans","label":"All doors and fans cleaning"},{"key":"dining_hall","label":"Dining hall cleaning"},{"key":"ro_and_water_cooler","label":"RO plant / water cooler area cleaning"},{"key":"playground","label":"Playground cleaning"},{"key":"roads","label":"Road cleaning"},{"key":"store_room","label":"Store room cleaning"},{"key":"materials","label":"Cleaning materials availability"}]'::jsonb;
  existing jsonb;
begin
  insert into gurukulam.visit_checklist_templates (version, active) values (1, false)
  on conflict (version) do nothing;
  perform 1 from gurukulam.visit_checklist_templates where version = 1 for update;
  select jsonb_agg(jsonb_build_object('key',q.key,'label',q.label) order by q.position)
    into existing from gurukulam.visit_checklist_questions q where q.version = 1;
  if existing is null then
    if exists (select 1 from gurukulam.visit_checklist_templates where version = 1 and active) then
      raise exception 'Version 1 already active; do not seed in place.';
    end if;
    insert into gurukulam.visit_checklist_questions (version,key,label,position)
    select 1,j.question->>'key',j.question->>'label',j.ordinal::integer
      from jsonb_array_elements(expected) with ordinality j(question,ordinal);
  elsif existing is distinct from expected or exists (
    select 1 from jsonb_array_elements(expected) with ordinality j(question,ordinal)
    join gurukulam.visit_checklist_questions q on q.version=1 and q.key=j.question->>'key'
    where q.position <> j.ordinal
  ) then
    raise exception 'Version 1 does not match the approved ordered checklist. Do not overwrite it.';
  end if;
end;
$checklist_template$;
commit;
