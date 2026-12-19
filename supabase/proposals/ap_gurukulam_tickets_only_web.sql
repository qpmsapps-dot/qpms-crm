-- Apply after ap_gurukulam_admin_maple_grove_dashboard_preview.sql.
-- Schema change is inert: every existing and new Head Office grant defaults to false.
-- Activate a specific, verified person in a separate transaction after the web release.
alter table gurukulam.head_office add column if not exists tickets_only_web boolean not null default false;

do $migration$
declare
  original text := pg_get_functiondef('public.gurukulam_ticket_api(uuid,text,text,jsonb)'::regprocedure);
  before_guard constant text := $guard$and p.web_access_enabled and h.active
      and (
        (h.pilot_preview_until is null and (pilot_school is null
          or (p.role = 'AP Gurukulam Head Office' and not p.mobile_access_enabled)))$guard$;
  after_guard constant text := $guard$and p.web_access_enabled and h.active
      and (
        (h.tickets_only_web and h.pilot_preview_until is null and not h.maple_grove_demo_preview
          and p.role = 'Branch Head' and p.business = 'Gurukulam' and p.state = 'AP'
          and pilot_school is not null and pilot_school <> 'MAPLE-GROVE-DEMO'
          and operation in ('access','list','get','evidence'))
        or
        (not h.tickets_only_web and h.pilot_preview_until is null and (pilot_school is null
          or (p.role = 'AP Gurukulam Head Office' and not p.mobile_access_enabled)))$guard$;
  preview_guard constant text := $guard$          h.pilot_preview_until > statement_timestamp()
          and h.pilot_preview_school = pilot_school$guard$;
  new_preview_guard constant text := $guard$          not h.tickets_only_web and h.pilot_preview_until > statement_timestamp()
          and h.pilot_preview_school = pilot_school$guard$;
begin
  if strpos(original, after_guard) > 0 and strpos(original, new_preview_guard) > 0 then
    return;
  end if;
  if cardinality(string_to_array(original, before_guard)) <> 2
    or cardinality(string_to_array(original, preview_guard)) <> 2 then
    raise exception 'Unexpected Head Office guard. No dashboard permissions changed.';
  end if;
  execute replace(replace(original, before_guard, after_guard), preview_guard, new_preview_guard);
end
$migration$;
