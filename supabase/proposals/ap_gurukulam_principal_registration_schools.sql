begin;

-- Only lists school identifiers for drafting; returns no contacts or credentials.
create function public.gurukulam_principal_draft_schools(p_actor uuid)
returns table(code text, name text, district text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.profiles p where p.id = p_actor and p.is_active
      and p.web_access_enabled is distinct from false
      and regexp_replace(upper(p.role::text), '[^A-Z0-9]', '', 'g')
        in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN')
      and regexp_replace(upper(coalesce(p.status::text, '')), '[^A-Z0-9]', '', 'g')
        not in ('INACTIVE','DISABLED','DEACTIVATED')
  ) then raise insufficient_privilege using message = 'Active platform admin required.'; end if;

  return query
    select s.code::text, s.name::text, s.district::text
      from gurukulam.schools s
     where s.client_code = 'AP_GURUKULAM'
       and nullif(btrim(s.district), '') is not null
     order by s.district, s.name, s.code;
end;
$$;
revoke all on function public.gurukulam_principal_draft_schools(uuid) from public, anon, authenticated;
grant execute on function public.gurukulam_principal_draft_schools(uuid) to service_role;

commit;
