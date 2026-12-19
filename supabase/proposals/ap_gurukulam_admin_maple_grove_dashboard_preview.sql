-- Apply after the Gurukulam admin head-office pilot preview policy.
-- This does not grant anyone access. Opt-in is a separately audited operation
-- against an existing, unexpired pilot admin row. MIS must never be opted in.
-- The caller's verified profile and pilot expiry are evaluated on every read.

alter table gurukulam.head_office add column if not exists maple_grove_demo_preview boolean not null default false;

do $maple_patch$
declare
  fn regprocedure := 'public.gurukulam_ticket_api(uuid,text,text,jsonb)'::regprocedure;
  current_def text := pg_get_functiondef(fn);
  anchor text := $anchor$  if operation = 'access' then
    return jsonb_build_object('allowed', true, 'client_code', 'AP_GURUKULAM');
  end if;$anchor$;
  extension text := $extra$  -- Demo evidence remains available only to an explicitly opted-in pilot admin.
  if surface = 'head-office' and operation in ('list','get','evidence') then
    demo_scope := exists (
      select 1
      from gurukulam.head_office h
      join public.profiles p on p.id = h.profile_id
      where h.profile_id = actor_profile and h.active and h.maple_grove_demo_preview
        and h.pilot_preview_school = pilot_school and h.pilot_preview_until > statement_timestamp()
        and p.auth_user_id = actor_id and p.is_active and p.web_access_enabled and p.role::text = 'Admin'
    ) and exists (
      select 1 from gurukulam.schools s
      where s.code = 'MAPLE-GROVE-DEMO' and s.active and s.client_code = 'AP_GURUKULAM'
        and s.name = 'Maple Grove Demo School' and s.district = 'Internal demo'
    );
  end if;

$extra$;
begin
  if strpos(current_def, extension || anchor) > 0 then
    return;
  end if;
  if (length(current_def) - length(replace(current_def, anchor, ''))) <> length(anchor)
    or strpos(current_def, 'h.pilot_preview_school = pilot_school') = 0
    or (length(current_def) - length(replace(current_def, $scope$or (demo_scope and t.school_code = 'MAPLE-GROVE-DEMO')$scope$, ''))) <>
        2 * length($scope$or (demo_scope and t.school_code = 'MAPLE-GROVE-DEMO')$scope$) then
    raise exception 'Unexpected Gurukulam access function definition';
  end if;
  execute replace(current_def, anchor, extension || anchor);
end
$maple_patch$;
