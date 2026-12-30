-- REVIEW ONLY. Keep unconfigured former My Travel accounts on the original
-- login resolver; once a profile has field entitlement configured, revocation
-- is fail-closed and cannot silently start a new measured-only day.
BEGIN;
CREATE FUNCTION public.rpc_retail_mis_field_configured(p_actor uuid,p_auth uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM retail_mis_field.entitlements e
  WHERE e.profile_id=p_actor OR e.auth_user_id=p_auth)
$$;
REVOKE ALL ON FUNCTION public.rpc_retail_mis_field_configured(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_mis_field_configured(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION retail_mis_field.block_new_legacy_day()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('retail-mis-field:'||NEW.profile_id::text,0));
 IF EXISTS(SELECT 1 FROM retail_mis_field.entitlements e WHERE e.profile_id=NEW.profile_id) THEN
  RAISE EXCEPTION 'legacy_travel_start_disabled_use_field_duty' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
-- Existing mobile flow always looks up today's active/completed attendance and
-- reopens the same record instead of creating a second. Enforce this for newly
-- enabled field users under the same actor lock used by the legacy guard.
CREATE FUNCTION retail_mis_field.duty_integrity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s record; k text; today date; key_metadata jsonb;
BEGIN
 IF NOT retail_mis_field.is_mis() THEN RETURN NEW; END IF;
 SELECT * INTO s FROM retail_mis_field.self_scope();
 IF NOT FOUND OR NEW.employee_code IS DISTINCT FROM s.employee_code OR NEW.fo_user_id IS DISTINCT FROM s.employee_code
 THEN RAISE EXCEPTION 'retail_mis_field_not_enabled' USING ERRCODE='42501'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('retail-mis-field:'||s.profile_id::text,0));
 today:=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date;
 IF TG_OP='INSERT' THEN
  IF NEW.attendance_date IS DISTINCT FROM today OR NEW.login_time IS NULL
   OR (NEW.login_time AT TIME ZONE 'Asia/Kolkata')::date IS DISTINCT FROM today
   OR NEW.login_time>clock_timestamp()+interval '30 seconds'
   OR lower(NEW.status) IS DISTINCT FROM 'active' OR NEW.logout_time IS NOT NULL
   OR EXISTS(SELECT 1 FROM public.fo_attendance a WHERE a.employee_code=s.employee_code
       AND (a.attendance_date=today OR (a.logout_time IS NULL AND lower(a.status)='active')))
  THEN RAISE EXCEPTION 'retail_mis_duty_already_exists_or_invalid' USING ERRCODE='42501'; END IF;
  key_metadata:='{}'::jsonb;
  -- fo_attendance.route_sync_status is NOT NULL with the existing 'pending' default.
  IF NEW.route_sync_status IS DISTINCT FROM 'pending_canonical_end_day_recalculation' THEN NEW.route_sync_status:='pending'; END IF;
 ELSE
  FOREACH k IN ARRAY ARRAY['attendance_date','login_time','start_latitude','start_longitude','start_battery_percentage','local_id']
  LOOP IF (to_jsonb(NEW)->k) IS DISTINCT FROM (to_jsonb(OLD)->k) THEN
   RAISE EXCEPTION 'retail_mis_start_day_facts_immutable' USING ERRCODE='42501'; END IF; END LOOP;
  IF OLD.logout_time IS NOT NULL AND NEW.logout_time IS NULL THEN
   IF NEW.attendance_date IS DISTINCT FROM today OR lower(NEW.status) IS DISTINCT FROM 'active'
    OR EXISTS(SELECT 1 FROM public.fo_attendance a WHERE a.employee_code=s.employee_code AND a.id<>NEW.id
        AND a.logout_time IS NULL AND lower(a.status)='active')
    OR EXISTS(SELECT 1 FROM qpms_mis_travel.days d WHERE d.profile_id=s.profile_id AND d.ended_at IS NULL)
   THEN RAISE EXCEPTION 'retail_mis_duty_already_exists_or_invalid' USING ERRCODE='42501'; END IF;
  ELSIF OLD.logout_time IS NOT NULL AND NEW.logout_time IS DISTINCT FROM OLD.logout_time THEN
   RAISE EXCEPTION 'retail_mis_end_day_facts_immutable' USING ERRCODE='42501';
  END IF;
  IF NEW.logout_time IS NOT NULL AND NEW.logout_time<NEW.login_time THEN
   RAISE EXCEPTION 'retail_mis_duty_boundary_invalid' USING ERRCODE='42501';
  END IF;
  key_metadata:=coalesce(OLD.metadata,'{}'::jsonb);
  -- Clients may request pending status only, never a confirmed receipt status.
  IF NEW.route_sync_status IS DISTINCT FROM OLD.route_sync_status AND
     NEW.route_sync_status IS DISTINCT FROM 'pending_canonical_end_day_recalculation'
  THEN NEW.route_sync_status:=OLD.route_sync_status; END IF;
 END IF;
 -- Backend receipt IDs/digests/version remain authoritative even when the local
 -- handset round-trips older metadata. Existing native financial guards still
 -- protect the totals; no reimbursement computation is modified here.
 FOREACH k IN ARRAY ARRAY['shared_km_last_receipt','km_calculation_version','km_calculation_run_id','km_input_digest','financial_authority']
 LOOP
   NEW.metadata:=(coalesce(NEW.metadata,'{}'::jsonb)-k)||
    CASE WHEN key_metadata ? k THEN jsonb_build_object(k,key_metadata->k) ELSE '{}'::jsonb END;
 END LOOP;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retail_mis_field.duty_integrity() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER retail_mis_field_duty_integrity BEFORE INSERT OR UPDATE ON public.fo_attendance FOR EACH ROW
 EXECUTE FUNCTION retail_mis_field.duty_integrity();
COMMIT;
