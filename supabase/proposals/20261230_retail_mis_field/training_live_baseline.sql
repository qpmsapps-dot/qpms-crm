CREATE OR REPLACE FUNCTION public.training_retail_actor_v4(p_actor_profile_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=p_actor_profile_id AND p.is_active IS TRUE
 AND regexp_replace(upper(coalesce(p.status,'Active')),'[^A-Z0-9]','','g')='ACTIVE'
 AND p.auth_user_id IS NOT NULL AND (regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') IN ('RELIANCE','RELIANCERETAIL')
 OR EXISTS(SELECT 1 FROM public.access_user_assignments a JOIN public.access_roles r ON r.id=a.role_id AND r.active
 WHERE a.profile_id=p.id AND a.auth_user_id=p.auth_user_id AND a.client_id='369d2d5f-396f-49f9-a47d-bfbc8f7cb922'::uuid
 AND a.active AND a.verification_status='verified' AND a.effective_from<=now() AND (a.effective_to IS NULL OR a.effective_to>now())
 AND public.training_role_v4(r.code)=public.training_role_v4(p.role))));
$function$;
CREATE OR REPLACE FUNCTION public.training_category_allowed_v4(p_actor_profile_id uuid, p_category_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT public.training_retail_actor_v4(p_actor_profile_id) AND EXISTS(SELECT 1 FROM public.profiles p CROSS JOIN public.training_categories c
 WHERE p.id=p_actor_profile_id AND c.id=p_category_id AND c.is_active AND
 ((c.code='hk' AND public.training_role_v4(p.role)='FO') OR
 (c.code='technical_mep' AND public.training_role_v4(p.role) IN ('KAM','OPERATIONSMANAGER','BRANCHHEAD'))));
$function$;
CREATE OR REPLACE FUNCTION public.training_retail_store_allowed(p_actor_profile_id uuid, p_store_id uuid, p_category_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH aliases(raw,canonical) AS (VALUES
  ('TN','TN'),('TAMILNADU','TN'),('PY','PY'),('PUDUCHERRY','PY'),('PONDICHERRY','PY'),
  ('AP','AP'),('ANDHRAPRADESH','AP'),('AP1','AP1'),('ANDHRAPRADESH1','AP1'),
  ('AP2','AP2'),('ANDHRAPRADESH2','AP2'),('KA','KA'),('KN','KA'),('KARNATAKA','KA'),
  ('KL','KL'),('KERALA','KL'),('TG','TG'),('TS','TG'),('TELANGANA','TG')
 )
 SELECT EXISTS (
  SELECT 1 FROM public.profiles p
  JOIN public.reliance_retail_store_master s ON s.id=p_store_id AND s.status='Active'
  JOIN public.training_categories c ON c.id=p_category_id AND c.is_active
  JOIN aliases actor_state ON actor_state.raw=regexp_replace(upper(coalesce(p.state,'')),'[^A-Z0-9]+','','g')
  JOIN aliases store_state ON store_state.raw=regexp_replace(upper(coalesce(s.state,'')),'[^A-Z0-9]+','','g')
  WHERE p.id=p_actor_profile_id AND p.is_active IS TRUE
   AND regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]+','','g') IN ('RELIANCE','RELIANCERETAIL')
   AND nullif(btrim(p.state),'') IS NOT NULL
   AND (
    (regexp_replace(upper(coalesce(p.role,'')),'[^A-Z0-9]+','','g') IN ('FO','FIELDOFFICER')
     AND upper(coalesce(nullif(btrim(p.status),''),'Active'))='ACTIVE'
     AND c.code IN ('hk','technical_mep')
     AND (actor_state.canonical=store_state.canonical
      OR (actor_state.canonical='AP' AND store_state.canonical IN ('AP1','AP2'))))
   )
 );
$function$;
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
     or public.training_role_v4(p.role) not in ('FO','KAM','OPERATIONSMANAGER','BRANCHHEAD') then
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
end; $function$;
CREATE OR REPLACE FUNCTION public.training_session_write_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if not public.training_category_allowed_v4(new.trainer_profile_id,new.category_id) then
    raise exception using errcode='42501',message='training_category_forbidden';
  end if;
  perform public.training_assert_active_context(new.trainer_profile_id, new.attendance_id, new.site_visit_id);
  if tg_op = 'INSERT' then
    if new.retail_store_id is null or not public.training_retail_store_allowed(new.trainer_profile_id, new.retail_store_id, new.category_id) then
      raise exception using errcode = '42501', message = 'training_store_scope_forbidden';
    end if;
    new.training_date := (clock_timestamp() at time zone 'Asia/Kolkata')::date;
  else
    if old.status <> 'draft' then raise exception using errcode = 'P0001', message = 'training_session_immutable'; end if;
    new.training_date := old.training_date;
    if new.category_id is distinct from old.category_id then
      raise exception using errcode='42501',message='training_category_change_forbidden';
    end if;
    if new.attendance_id is distinct from old.attendance_id or new.site_visit_id is distinct from old.site_visit_id
       or new.trainer_profile_id is distinct from old.trainer_profile_id or new.store_id is distinct from old.store_id
       or new.retail_store_id is distinct from old.retail_store_id then
      raise exception using errcode = '42501', message = 'training_session_context_immutable';
    end if;
    if new.retail_store_id is not null and not public.training_retail_store_allowed(new.trainer_profile_id, new.retail_store_id, new.category_id) then
      raise exception using errcode = '42501', message = 'training_store_scope_forbidden';
    end if;
  end if;
  -- Explicit mobile policy applies to new and edited drafts; terminal rows stay immutable.
  new.require_attendee_snapshot := false;
  new.require_selected_topic_snapshot := true;
  new.topic_evidence_policy_snapshot := 'required';
  new.require_group_photo_snapshot := false;
  new.require_attendance_sheet_snapshot := false;
  new.require_training_document_snapshot := false;
  return new;
end; $function$;
CREATE OR REPLACE FUNCTION public.rpc_create_reliance_training_session_v3(p_actor_profile_id uuid, p_attendance_id uuid, p_site_visit_id uuid, p_category_id uuid, p_training_type_id uuid, p_training_date date, p_trainer_name text, p_retail_store_id uuid, p_remarks text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_profile public.profiles%rowtype;
  v_attendance public.fo_attendance%rowtype;
  v_visit public.fo_site_visits%rowtype;
  v_store public.reliance_retail_store_master%rowtype;
  v_category public.training_categories%rowtype;
  v_type public.training_types%rowtype;
  v_client public.access_clients%rowtype;
  v_session_id uuid := gen_random_uuid();
  v_employee_code text;
begin
  perform public.training_assert_active_context(p_actor_profile_id, p_attendance_id, p_site_visit_id);
  select * into v_profile from public.profiles where id = p_actor_profile_id;
  select * into v_attendance from public.fo_attendance where id = p_attendance_id;
  select * into v_visit from public.fo_site_visits where id = p_site_visit_id;
  v_employee_code := btrim(coalesce(nullif(v_profile.employee_code,''), v_profile.username));
  if not public.training_retail_store_allowed(p_actor_profile_id, p_retail_store_id, p_category_id) then
    raise exception using errcode = '42501', message = 'training_store_scope_forbidden';
  end if;
  select * into v_store from public.reliance_retail_store_master where id = p_retail_store_id for share;
  select * into v_client from public.access_clients
    where id = '369d2d5f-396f-49f9-a47d-bfbc8f7cb922'::uuid and code = 'reliance_retail' and active is true;
  select * into v_category from public.training_categories where id = p_category_id and is_active is true;
  select * into v_type from public.training_types where id = p_training_type_id and is_active is true;
  if v_client.id is null or v_category.id is null or v_type.id is null then
    raise exception using errcode = 'P0002', message = 'training_master_data_not_found';
  end if;
  if p_training_date is null or btrim(coalesce(p_trainer_name, '')) = '' then
    raise exception using errcode = '22023', message = 'training_required_field_missing';
  end if;
  if p_remarks is not null and char_length(p_remarks) > 500 then
    raise exception using errcode = '22023', message = 'training_remarks_too_long';
  end if;
  insert into public.fo_activity_submissions (
    id, fo_user_id, employee_code, attendance_id, site_visit_id, retail_store_id,
    store_code, activity_type, status, remarks, submitted_at, metadata
  ) values (
    v_session_id, v_employee_code, v_employee_code, v_attendance.id, v_visit.id, v_store.id,
    v_store.store_code, 'training', 'draft', p_remarks, now(),
    jsonb_build_object('training_schema','structured_v1','training_source','reliance_retail_master','structured_status','draft')
  );
  insert into public.training_sessions (
    id, category_id, training_type_id, trainer_profile_id, trainer_name_snapshot,
    training_date, remarks, status, attendance_id, site_visit_id, retail_store_id,
    access_client_id, access_client_code, business_code_snapshot, business_name_snapshot,
    state_snapshot, store_code_snapshot, store_name_snapshot, require_attendee_snapshot,
    require_selected_topic_snapshot, topic_evidence_policy_snapshot, require_group_photo_snapshot,
    require_attendance_sheet_snapshot, require_training_document_snapshot, max_group_photos_snapshot
  ) values (
    v_session_id, v_category.id, v_type.id, v_profile.id, btrim(p_trainer_name),
    (clock_timestamp() at time zone 'Asia/Kolkata')::date, nullif(btrim(coalesce(p_remarks,'')),''), 'draft', v_attendance.id, v_visit.id, v_store.id,
    v_client.id, v_client.code, 'reliance_retail', v_client.name, v_store.state, v_store.store_code,
    v_store.store_name, case when v_category.code = 'hk' then false else v_category.require_attendee end, v_category.require_selected_topic,
    v_category.topic_evidence_policy, v_category.require_group_photo, v_category.require_attendance_sheet,
    v_category.require_training_document, v_category.max_group_photos
  );
  insert into public.training_events(training_session_id, event_type, actor_profile_id, metadata)
  values (
    v_session_id, 'session_created', v_profile.id,
    jsonb_build_object('category_code', v_category.code, 'training_type_code', v_type.code,
      'store_source', 'RELIANCE_RETAIL')
  );
  return v_session_id;
end;
$function$;
CREATE OR REPLACE FUNCTION public.training_legacy_write_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare code text; p public.profiles%rowtype; training_write boolean;
begin
  training_write := new.activity_type = 'training';
  if tg_op = 'UPDATE' then training_write := training_write or old.activity_type = 'training'; end if;
  if tg_table_name = 'fo_activity_uploads' then
    training_write := training_write or exists(select 1 from public.training_sessions where id = new.submission_id);
  end if;
  if not training_write then return new; end if;
  code := upper(btrim(coalesce(nullif(new.employee_code,''),new.fo_user_id,'')));
  if coalesce(auth.role(),'') = 'authenticated' then
    select * into p from public.profiles where auth_user_id = auth.uid();
  else
    select * into p from public.profiles where upper(btrim(coalesce(nullif(employee_code,''),username,''))) = code limit 1;
  end if;
  if not found then return new; end if;
  if regexp_replace(upper(coalesce(p.business,'')), '[^A-Z0-9]+','','g') not in ('RELIANCE','RELIANCERETAIL')
     and not exists (
       select 1 from public.fo_site_visits v left join public.store_master s on s.id = v.store_id
       where v.id = new.site_visit_id and (v.retail_store_id is not null
         or regexp_replace(upper(coalesce(s.business,'')), '[^A-Z0-9]+','','g') in ('RELIANCE','RELIANCERETAIL')
         or regexp_replace(upper(coalesce(s.client_name,'')), '[^A-Z0-9]+','','g') in ('RELIANCE','RELIANCERETAIL'))
     ) then return new; end if;
  if tg_table_name = 'fo_activity_uploads' or coalesce(auth.role(),'') = 'authenticated'
     or coalesce(new.metadata ->> 'training_schema','') <> 'structured_v1' then
    raise exception using errcode = '42501', message = 'training_legacy_read_only';
  end if;
  perform public.training_assert_active_context(p.id,new.attendance_id,new.site_visit_id);
  return new;
end; $function$;
