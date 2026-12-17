begin;

-- Canonical Gurukulam master only. No ticket/auth schemas or access are created.
create schema gurukulam;
revoke all on schema gurukulam from public, anon, authenticated;

create table gurukulam.clients (
  code text primary key check (code = 'AP_GURUKULAM'),
  name text not null,
  active boolean not null default false
);
insert into gurukulam.clients (code, name) values ('AP_GURUKULAM', 'AP Gurukulam');

create table gurukulam.schools (
  code text primary key check (code = upper(trim(code)) and code <> ''),
  client_code text not null references gurukulam.clients(code),
  name text not null,
  district text,
  zone text,
  active boolean not null default false
);

alter table gurukulam.clients enable row level security;
alter table gurukulam.schools enable row level security;
create table gurukulam.principal_registrations (
  school_code text primary key references gurukulam.schools(code),
  full_name text not null check (length(full_name) between 1 and 160),
  designation text not null default 'Principal' check (designation = 'Principal'),
  mobile text not null unique check (mobile ~ '^\+91[6-9][0-9]{9}$'),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now()
);

alter table gurukulam.principal_registrations enable row level security;
revoke all on all tables in schema gurukulam from public, anon, authenticated;

create function public.gurukulam_bulk_principal_drafts(p_actor uuid, p_commit boolean, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_status text;
  v_result jsonb := '[]'::jsonb;
begin
  if not exists (
    select 1 from public.profiles p where p.id = p_actor and p.is_active
      and p.web_access_enabled is distinct from false
      and regexp_replace(upper(p.role::text), '[^A-Z0-9]', '', 'g')
        in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN')
      and regexp_replace(upper(coalesce(p.status::text, '')), '[^A-Z0-9]', '', 'g')
        not in ('INACTIVE','DISABLED','DEACTIVATED')
  ) then
    raise exception using errcode = '42501', message = 'An active platform admin is required.';
  end if;
  if p_commit is null or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception using errcode='22023', message='Provide an onboarding list.';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 250 then
    raise exception using errcode='22023', message='Provide 1 to 250 candidate rows.';
  end if;

  -- Serialize the import against both manual draft edits and school master changes.
  if p_commit then
    lock table gurukulam.schools in share mode;
    lock table gurukulam.principal_registrations in share row exclusive mode;
  end if;

  for v_row in
    with source as (
      select x.*,
        lower(regexp_replace(btrim(x.district),'\s+',' ','g')) district_key,
        lower(regexp_replace(btrim(x.school_name),'\s+',' ','g')) school_key
      from jsonb_to_recordset(p_rows) as x(
        source_row integer, district text, school_name text, full_name text, mobile text, expected_school_code text
      )
    ), matches as (
      select x.*, m.n, m.code
      from source x
      cross join lateral (
        select count(*) as n, min(s.code) as code
        from gurukulam.schools s
        where s.client_code = 'AP_GURUKULAM'
          and lower(regexp_replace(btrim(s.district),'\s+',' ','g')) = x.district_key
          and lower(regexp_replace(btrim(s.name),'\s+',' ','g')) = x.school_key
      ) m
    )
    select m.*, count(*) over (partition by m.source_row) repeated_row,
      count(*) over (partition by m.mobile) repeated_mobile,
      count(*) over (partition by m.code) repeated_school
    from matches m
    order by m.source_row
  loop
    v_status := case
      when v_row.source_row is null or v_row.source_row < 1
        or v_row.full_name is null or length(btrim(v_row.full_name)) not between 1 and 160
        or v_row.mobile is null or v_row.mobile !~ '^\+91[6-9][0-9]{9}$'
        or coalesce(v_row.district_key,'') = '' or coalesce(v_row.school_key,'') = ''
        then 'invalid_row'
      when v_row.repeated_row > 1 then 'duplicate_source_row'
      when v_row.repeated_mobile > 1 then 'duplicate_mobile'
      when v_row.n = 0 then 'school_not_found'
      when v_row.n > 1 then 'ambiguous_school'
      when v_row.repeated_school > 1 then 'duplicate_school'
      when p_commit and v_row.expected_school_code is distinct from v_row.code then 'review_required'
      when exists (select 1 from gurukulam.principal_registrations p
        where p.school_code = v_row.code and p.mobile = v_row.mobile and p.full_name = btrim(v_row.full_name))
        then 'already_saved'
      when exists (select 1 from gurukulam.principal_registrations p
        where p.school_code = v_row.code or p.mobile = v_row.mobile)
        then 'existing_draft_conflict'
      else 'ready'
    end;
    if p_commit and v_status = 'ready' then
      insert into gurukulam.principal_registrations(school_code, full_name, mobile, updated_by)
      values (v_row.code, btrim(v_row.full_name), v_row.mobile, p_actor);
      v_status := 'saved';
    end if;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'source_row',v_row.source_row, 'status',v_status,
      'school_code',case when v_status in ('ready','saved','already_saved') then v_row.code end
    ));
  end loop;
  return jsonb_build_object('rows',v_result,'draft_only',true);
end;
$$;
revoke all on function public.gurukulam_bulk_principal_drafts(uuid,boolean,jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_bulk_principal_drafts(uuid,boolean,jsonb) to service_role;

commit;
