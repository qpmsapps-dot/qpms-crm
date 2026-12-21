-- The demo catalogue is populated separately from the verified workbook.
-- It grants no school/mobile access and is never joined to live FO submissions.
create table if not exists gurukulam.checklist_demo_catalogue (
  ordinal integer primary key check (ordinal between 1 and 1000),
  name text not null check (length(trim(name)) between 1 and 200),
  district text not null check (length(trim(district)) between 1 and 100)
);
alter table gurukulam.checklist_demo_catalogue enable row level security;
revoke all on gurukulam.checklist_demo_catalogue from public, anon, authenticated;
grant select on gurukulam.checklist_demo_catalogue to service_role;

create or replace function public.gurukulam_checklist_demo_roster(p_actor uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $roster$
begin
  if statement_timestamp() >= '2027-01-01T00:00:00+05:30'::timestamptz or not exists (
    select 1 from public.profiles p join gurukulam.head_office h on h.profile_id = p.id
    where p.auth_user_id = p_actor and p.employee_code = 'QPMSAPC17012'
      and p.role = 'Branch Head' and p.business = 'Gurukulam' and p.state = 'AP'
      and p.is_active and lower(trim(p.status)) = 'active' and p.web_access_enabled
      and h.active and h.tickets_only_web
  ) then
    raise sqlstate 'PT403' using message = 'The checklist demo roster is unavailable for this account.';
  end if;
  return (select jsonb_build_object('schools', coalesce(jsonb_agg(jsonb_build_object(
    'code', 'roster-' || lpad(r.ordinal::text,3,'0'), 'name', r.name, 'district', r.district
  ) order by r.ordinal), '[]'::jsonb)) from gurukulam.checklist_demo_catalogue r);
end;
$roster$;
revoke all on function public.gurukulam_checklist_demo_roster(uuid) from public, anon, authenticated;
grant execute on function public.gurukulam_checklist_demo_roster(uuid) to service_role;
