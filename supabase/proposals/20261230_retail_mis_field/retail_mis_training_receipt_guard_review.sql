-- REVIEW ONLY. Apply after increment2 Training and increment4 receipt in disposable DB.
BEGIN;
CREATE OR REPLACE FUNCTION public.training_assert_active_context(p_actor_profile_id uuid, p_attendance_id uuid, p_site_visit_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare p public.profiles%rowtype; a public.fo_attendance%rowtype; v public.fo_site_visits%rowtype; code text;
begin
  select * into p from public.profiles where id = p_actor_profile_id;
  if not public.training_retail_actor_v4(p_actor_profile_id)
     or (public.training_role_v4(p.role) not in ('FO','KAM','OPERATIONSMANAGER','BRANCHHEAD')
       and not exists(select 1 from retail_mis_field.scope_for(p.id,p.auth_user_id))) then
    raise exception using errcode = '42501', message = 'training_mutation_forbidden';
  end if;
  code := upper(btrim(coalesce(nullif(p.employee_code,''),p.username,'')));
  if code = '' then raise exception using errcode = '42501', message = 'training_actor_identity_incomplete'; end if;
  -- SHARE locks serialize accepted mutations against concurrent Check-Out/End Day UPDATEs.
  select * into a from public.fo_attendance where id = p_attendance_id for share;
  if not found then raise exception using errcode = 'P0002', message = 'training_attendance_not_found'; end if;
  if code not in (upper(coalesce(a.employee_code,'')),upper(coalesce(a.fo_user_id,'')),upper(coalesce(a.username,''))) then
    raise exception using errcode = '42501', message = 'training_attendance_forbidden';
  end if;
  if a.logout_time is not null or lower(coalesce(a.status,'')) <> 'active' then
    raise exception using errcode = 'P0001', message = 'training_attendance_not_active';
  end if;
  select * into v from public.fo_site_visits where id = p_site_visit_id for share;
  if not found then raise exception using errcode = 'P0002', message = 'training_site_visit_not_found'; end if;
  if v.attendance_id is distinct from a.id or code not in (upper(coalesce(v.employee_code,'')),upper(coalesce(v.fo_user_id,''))) then
    raise exception using errcode = '42501', message = 'training_site_visit_forbidden';
  end if;
  if v.check_in_time is null or v.check_out_time is not null or v.checkout_time is not null then
    raise exception using errcode = 'P0001', message = 'training_site_visit_not_active';
  end if;
  if p.role in ('MIS_HK','MIS_MEPC','MIS_OOS','CENTRAL_MIS') and not exists(
    select 1 from retail_mis_field.scope_for(p.id,p.auth_user_id) s
    join public.reliance_retail_store_master r on r.id=v.retail_store_id and r.status='Active' and r.state=any(s.states)
    where v.state=r.state and v.business='Reliance Retail' and upper(btrim(v.store_code))=upper(btrim(r.store_code))
      and a.employee_code=s.employee_code and a.fo_user_id=s.employee_code
      and v.employee_code=s.employee_code and v.fo_user_id=s.employee_code
      and exists(select 1 from retail_mis_field.checkin_receipts cr
       where cr.id::text=v.metadata->>'retail_mis_checkin_receipt_id'
        and cr.consumed_visit_id=v.id and cr.profile_id=s.profile_id
        and cr.auth_user_id=p.auth_user_id and cr.revision=s.revision
        and cr.attendance_id=a.id and cr.store_id=r.id
        and cr.employee_code=s.employee_code)
  ) then raise exception using errcode='42501',message='training_store_scope_forbidden'; end if;
end; $function$;
COMMIT;
