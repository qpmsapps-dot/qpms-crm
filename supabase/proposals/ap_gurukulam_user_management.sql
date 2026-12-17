begin;

-- Draft registration is not an Auth identity or a ticketing entitlement.
create table gurukulam.principal_registrations (
  school_code text primary key references gurukulam.schools(code),
  full_name text not null check (length(full_name) between 1 and 160),
  designation text not null default 'Principal' check (designation = 'Principal'),
  mobile text not null unique check (mobile ~ '^\+91[6-9][0-9]{9}$'),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now()
);

create table gurukulam.employee_access_drafts (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  ticketing_role text not null check (ticketing_role in ('fo', 'help_desk')),
  school_codes text[] not null,
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  check ((ticketing_role = 'fo' and cardinality(school_codes) between 1 and 250)
      or (ticketing_role = 'help_desk' and cardinality(school_codes) = 0))
);

alter table gurukulam.principal_registrations enable row level security;
alter table gurukulam.employee_access_drafts enable row level security;
revoke all on gurukulam.principal_registrations, gurukulam.employee_access_drafts from public, anon, authenticated;

create function public.gurukulam_admin_draft(p_action text, p_actor uuid, p_input jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_codes text[];
  v_role text := p_input->>'role';
  v_school text := p_input->>'school_code';
  v_profile uuid;
  v_result jsonb;
begin
  if not exists (
    select 1 from public.profiles p where p.id = p_actor and p.is_active
    and p.web_access_enabled is distinct from false
  ) then
    raise exception using errcode='42501', message='An active web administrator is required.';
  end if;

  if p_action = 'schools' then
    select coalesce(jsonb_agg(jsonb_build_object('code',s.code,'name',s.name,'district',s.district) order by s.name, s.code), '[]'::jsonb)
      into v_result from gurukulam.schools s where s.client_code = 'AP_GURUKULAM';
    return jsonb_build_object('schools',v_result);
  end if;

  if p_action = 'principal' then
    if not exists (select 1 from gurukulam.schools s where s.client_code = 'AP_GURUKULAM' and s.code = v_school) then
      raise exception using errcode='22023', message='Choose a Gurukulam school.';
    end if;
    insert into gurukulam.principal_registrations (school_code,full_name,mobile,updated_by)
      values (v_school,trim(p_input->>'full_name'),p_input->>'mobile',p_actor)
      on conflict (school_code) do update set full_name=excluded.full_name,mobile=excluded.mobile,
        updated_by=excluded.updated_by,updated_at=now();
    return jsonb_build_object('school_code',v_school,'draft',true);
  end if;

  if p_action not in ('validate_employee','save_employee') or
      v_role is null or v_role not in ('fo','help_desk') then
    raise exception using errcode='22023', message='Choose a valid Gurukulam role.';
  end if;
  select coalesce(array_agg(distinct x order by x),'{}'::text[]) into v_codes
    from jsonb_array_elements_text(coalesce(p_input->'school_codes','[]'::jsonb)) as codes(x);
  if (v_role='fo' and cardinality(v_codes) not between 1 and 250)
     or (v_role='help_desk' and cardinality(v_codes) <> 0)
     or exists (select 1 from unnest(v_codes) as codes(x) where not exists (
       select 1 from gurukulam.schools s where s.client_code = 'AP_GURUKULAM' and s.code=x
     )) then
    raise exception using errcode='22023', message='Check the Gurukulam school scope.';
  end if;
  if p_action='validate_employee' then return jsonb_build_object('draft',true); end if;

  v_profile := (p_input->>'profile_id')::uuid;
  if not exists (
    select 1 from public.profiles p where p.id=v_profile and p.is_active
    and (v_role<>'fo' or lower(trim(p.role::text)) in ('fo','field officer'))
  ) then
    raise exception using errcode='22023', message='Select an eligible active employee.';
  end if;
  insert into gurukulam.employee_access_drafts(profile_id,ticketing_role,school_codes,updated_by)
    values(v_profile,v_role,v_codes,p_actor)
    on conflict(profile_id) do update set ticketing_role=excluded.ticketing_role,school_codes=excluded.school_codes,
      updated_by=excluded.updated_by,updated_at=now();
  return jsonb_build_object('profile_id',v_profile,'draft',true);
end;
$$;

revoke all on function public.gurukulam_admin_draft(text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_admin_draft(text,uuid,jsonb) to service_role;

commit;
