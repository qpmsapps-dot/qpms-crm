begin;

alter table gurukulam.head_office
  add column pilot_preview_school text references gurukulam.schools(code),
  add column pilot_preview_until timestamptz,
  add constraint head_office_preview_scope_complete check (
    (pilot_preview_school is null) = (pilot_preview_until is null)
  );

-- Extend only the Head Office access guard. Preserve deployed ticket, staffing,
-- requester, FO, reporting, and demo logic. Fail closed on unexpected drift.
do $migration$
declare
  original text := pg_get_functiondef('public.gurukulam_ticket_api(uuid,text,text,jsonb)'::regprocedure);
  previous_clause constant text := $guard$and p.web_access_enabled and h.active
      and (pilot_school is null or (p.role = 'AP Gurukulam Head Office' and not p.mobile_access_enabled));$guard$;
  next_clause constant text := $guard$and p.web_access_enabled and h.active
      and (
        (h.pilot_preview_until is null and (pilot_school is null
          or (p.role = 'AP Gurukulam Head Office' and not p.mobile_access_enabled)))
        or (
          h.pilot_preview_until > statement_timestamp()
          and h.pilot_preview_school = pilot_school
          and pilot_school <> 'MAPLE-GROVE-DEMO'
          and operation in ('access','list','get','evidence')
          and regexp_replace(upper(p.role::text), '[^A-Z0-9]', '', 'g')
            in ('ADMIN','QPMSADMIN','DEVELOPER','DEV','ITADMIN','MANAGEMENTITADMIN')
        )
      );$guard$;
begin
  if cardinality(string_to_array(original, previous_clause)) <> 2 then
    raise exception 'The Head Office access guard has changed. Review before applying.';
  end if;
  execute replace(original, previous_clause, next_clause);
end;
$migration$;

notify pgrst, 'reload schema';
commit;
