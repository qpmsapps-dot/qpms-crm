-- REVIEW ONLY. Apply after reviewed field-scope migration in an isolated DB.
BEGIN;
CREATE TABLE retail_mis_field.checkin_receipts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 profile_id uuid NOT NULL, auth_user_id uuid NOT NULL, employee_code text NOT NULL,
 revision integer NOT NULL, attendance_id uuid NOT NULL, store_id uuid NOT NULL,
 local_id text NOT NULL CHECK(length(local_id) BETWEEN 1 AND 160),
 latitude numeric(10,7) NOT NULL, longitude numeric(10,7) NOT NULL,
 gps_timestamp timestamptz NOT NULL, accuracy numeric(10,2) NOT NULL,
 site_latitude numeric(10,7) NOT NULL, site_longitude numeric(10,7) NOT NULL,
 evidence jsonb NOT NULL, issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT(clock_timestamp()+interval '5 minutes'),
 consumed_visit_id uuid,
 UNIQUE(profile_id,local_id)
);
REVOKE ALL ON TABLE retail_mis_field.checkin_receipts FROM PUBLIC,anon,authenticated,service_role;
-- Backend only. Verify current official scope and current authoritative store
-- a second time after the existing FO GPS policy evaluated the location.
CREATE FUNCTION public.rpc_retail_mis_issue_checkin(p_actor uuid,p_auth uuid,p_duty uuid,p_store uuid,p_local text,p_evidence jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s record; a public.fo_attendance%rowtype; r public.reliance_retail_store_master%rowtype;
  old retail_mis_field.checkin_receipts%rowtype; answer uuid;
  ts timestamptz; lat numeric(10,7); lon numeric(10,7); acc numeric(10,2);
BEGIN
 SELECT * INTO s FROM retail_mis_field.scope_for(p_actor,p_auth);
 IF NOT FOUND OR p_local IS NULL OR length(p_local) NOT BETWEEN 1 AND 160 THEN
  RAISE EXCEPTION 'retail_mis_checkin_denied' USING ERRCODE='42501';
 END IF;
 SELECT * INTO a FROM public.fo_attendance WHERE id=p_duty FOR UPDATE;
 SELECT * INTO r FROM public.reliance_retail_store_master WHERE id=p_store AND status='Active' AND state=ANY(s.states) FOR SHARE;
 IF a.id IS NULL OR a.fo_user_id IS DISTINCT FROM s.employee_code OR a.employee_code IS DISTINCT FROM s.employee_code
 OR a.logout_time IS NOT NULL OR lower(a.status) IS DISTINCT FROM 'active' OR r.id IS NULL OR r.latitude IS NULL OR r.longitude IS NULL
 THEN RAISE EXCEPTION 'retail_mis_checkin_denied' USING ERRCODE='42501'; END IF;
 ts := (p_evidence->>'gps_timestamp')::timestamptz;
 lat := (p_evidence->>'actual_latitude')::numeric; lon := (p_evidence->>'actual_longitude')::numeric;
 acc := (p_evidence->>'accuracy_meters')::numeric;
 IF ts IS NULL OR a.login_time IS NULL OR ts<a.login_time OR ts<clock_timestamp()-interval '30 seconds' OR ts>clock_timestamp()+interval '5 seconds'
 OR lat IS NULL OR lon IS NULL OR abs(lat)>90 OR abs(lon)>180 OR lat=0 OR lon=0
 OR acc IS NULL OR acc<=0 OR acc>50
 OR r.latitude IS DISTINCT FROM (p_evidence->>'site_latitude')::numeric(10,7)
 OR r.longitude IS DISTINCT FROM (p_evidence->>'site_longitude')::numeric(10,7)
 OR coalesce(p_evidence->>'radius_outcome','') NOT IN ('normal','warning_100m_to_1km','strong_warning_over_1km')
 THEN RAISE EXCEPTION 'retail_mis_checkin_evidence_invalid' USING ERRCODE='22023'; END IF;
 SELECT * INTO old FROM retail_mis_field.checkin_receipts WHERE profile_id=p_actor AND local_id=p_local FOR UPDATE;
 IF FOUND THEN
   IF old.auth_user_id=p_auth AND old.revision=s.revision AND old.attendance_id=p_duty AND old.store_id=p_store
    AND old.latitude=lat AND old.longitude=lon AND old.accuracy=acc AND old.gps_timestamp=ts
    AND old.site_latitude=r.latitude AND old.site_longitude=r.longitude
    AND old.expires_at>clock_timestamp() AND old.consumed_visit_id IS NULL
   THEN RETURN old.id; END IF;
   RAISE EXCEPTION 'retail_mis_checkin_local_id_conflict' USING ERRCODE='22023';
 END IF;
 IF EXISTS(SELECT 1 FROM public.fo_site_visits v WHERE v.attendance_id=p_duty AND v.check_out_time IS NULL AND v.checkout_time IS NULL)
 THEN RAISE EXCEPTION 'retail_mis_open_visit_exists' USING ERRCODE='22023'; END IF;
 INSERT INTO retail_mis_field.checkin_receipts(profile_id,auth_user_id,employee_code,revision,attendance_id,store_id,local_id,
 latitude,longitude,gps_timestamp,accuracy,site_latitude,site_longitude,evidence)
 VALUES(p_actor,p_auth,s.employee_code,s.revision,p_duty,p_store,p_local,lat,lon,ts,acc,r.latitude,r.longitude,p_evidence)
 RETURNING id INTO answer; RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.rpc_retail_mis_issue_checkin(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_mis_issue_checkin(uuid,uuid,uuid,uuid,text,jsonb) TO service_role;
CREATE FUNCTION retail_mis_field.consume_checkin_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s record; r retail_mis_field.checkin_receipts%rowtype; a public.fo_attendance%rowtype;
BEGIN
 IF NOT retail_mis_field.is_mis() THEN RETURN NEW; END IF;
 SELECT * INTO s FROM retail_mis_field.self_scope();
 IF NOT FOUND OR NEW.id IS NULL OR NEW.local_id IS NULL OR NEW.employee_code IS DISTINCT FROM s.employee_code OR NEW.fo_user_id IS DISTINCT FROM s.employee_code THEN
  RAISE EXCEPTION 'retail_mis_checkin_denied' USING ERRCODE='42501';
 END IF;
 SELECT * INTO a FROM public.fo_attendance WHERE id=NEW.attendance_id FOR UPDATE;
 IF a.id IS NULL OR a.logout_time IS NOT NULL OR lower(a.status) IS DISTINCT FROM 'active'
 OR a.employee_code IS DISTINCT FROM s.employee_code OR a.fo_user_id IS DISTINCT FROM s.employee_code THEN
  RAISE EXCEPTION 'retail_mis_checkin_duty_closed' USING ERRCODE='42501';
 END IF;
 SELECT * INTO r FROM retail_mis_field.checkin_receipts WHERE id::text=NEW.metadata->>'retail_mis_checkin_receipt' AND profile_id=s.profile_id FOR UPDATE;
 IF NOT FOUND OR r.auth_user_id IS DISTINCT FROM auth.uid() OR r.revision<>s.revision
 OR r.attendance_id IS DISTINCT FROM NEW.attendance_id OR r.store_id IS DISTINCT FROM NEW.retail_store_id
 OR r.local_id IS DISTINCT FROM NEW.local_id OR r.consumed_visit_id IS NOT NULL OR r.expires_at<=clock_timestamp()
 OR r.latitude IS DISTINCT FROM NEW.check_in_latitude OR r.longitude IS DISTINCT FROM NEW.check_in_longitude
 OR r.gps_timestamp IS DISTINCT FROM (NEW.metadata->>'checkin_gps_timestamp')::timestamptz
 OR r.accuracy IS DISTINCT FROM (NEW.metadata->>'checkin_accuracy')::numeric(10,2)
 OR NEW.check_in_time IS DISTINCT FROM r.gps_timestamp
 OR a.login_time IS NULL OR r.gps_timestamp<a.login_time
 OR NOT EXISTS(SELECT 1 FROM public.reliance_retail_store_master m WHERE m.id=r.store_id AND m.status='Active' AND m.state=ANY(s.states)
  AND m.latitude=r.site_latitude AND m.longitude=r.site_longitude)
 OR EXISTS(SELECT 1 FROM public.fo_site_visits v WHERE v.attendance_id=a.id AND v.check_out_time IS NULL AND v.checkout_time IS NULL)
 THEN RAISE EXCEPTION 'retail_mis_checkin_receipt_invalid' USING ERRCODE='42501'; END IF;
 -- Preserve other FO evidence metadata; server overwrites all check-in facts.
 NEW.metadata := (coalesce(NEW.metadata,'{}'::jsonb)-'retail_mis_checkin_receipt'-'checkin_warning_category')||
 jsonb_build_object('retail_mis_checkin_receipt_id',r.id,'checkin_gps_timestamp',r.gps_timestamp,
 'checkin_actual_latitude',r.latitude,'checkin_actual_longitude',r.longitude,'checkin_accuracy_meters',r.accuracy,
 'checkin_accuracy',r.accuracy,'checkin_site_latitude',r.site_latitude,'checkin_site_longitude',r.site_longitude,
 'checkin_calculated_distance_meters',r.evidence->'calculated_distance_meters',
 'checkin_minimum_plausible_distance_meters',r.evidence->'minimum_plausible_distance_meters',
 'checkin_radius_outcome',r.evidence->'radius_outcome','checkin_warning_category',r.evidence->'warning_category',
 'checkin_location_validation_source','backend_reliance_retail_store_master');
 UPDATE retail_mis_field.checkin_receipts SET consumed_visit_id=NEW.id WHERE id=r.id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retail_mis_field.consume_checkin_receipt() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER retail_mis_field_checkin_receipt BEFORE INSERT ON public.fo_site_visits FOR EACH ROW
 EXECUTE FUNCTION retail_mis_field.consume_checkin_receipt();
-- Protect immutable server-confirmed GPS facts from later direct edits while
-- allowing valid Checkout and existing worker updates.
CREATE FUNCTION retail_mis_field.checkin_facts_immutable()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE k text;
BEGIN
 IF NOT retail_mis_field.is_mis() OR OLD.metadata->>'retail_mis_checkin_receipt_id' IS NULL THEN RETURN NEW; END IF;
 IF NEW.local_id IS DISTINCT FROM OLD.local_id OR NEW.check_in_time IS DISTINCT FROM OLD.check_in_time
 OR NEW.check_in_latitude IS DISTINCT FROM OLD.check_in_latitude OR NEW.check_in_longitude IS DISTINCT FROM OLD.check_in_longitude
 THEN RAISE EXCEPTION 'retail_mis_checkin_facts_immutable' USING ERRCODE='42501'; END IF;
 FOREACH k IN ARRAY ARRAY['retail_mis_checkin_receipt_id','checkin_gps_timestamp','checkin_actual_latitude','checkin_actual_longitude',
 'checkin_accuracy_meters','checkin_accuracy','checkin_site_latitude','checkin_site_longitude','checkin_calculated_distance_meters',
 'checkin_minimum_plausible_distance_meters','checkin_radius_outcome','checkin_warning_category','checkin_location_validation_source']
 LOOP
  -- Existing checkout client may round-trip metadata from local pre-insert;
  -- preserve authoritative values rather than allowing alteration.
  NEW.metadata := (coalesce(NEW.metadata,'{}'::jsonb)-k) || CASE WHEN OLD.metadata ? k THEN jsonb_build_object(k,OLD.metadata->k) ELSE '{}'::jsonb END;
 END LOOP;
 NEW.metadata := NEW.metadata-'retail_mis_checkin_receipt';
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retail_mis_field.checkin_facts_immutable() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER retail_mis_field_checkin_facts BEFORE UPDATE ON public.fo_site_visits FOR EACH ROW
 EXECUTE FUNCTION retail_mis_field.checkin_facts_immutable();
COMMIT;
