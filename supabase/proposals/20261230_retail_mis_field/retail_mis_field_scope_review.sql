-- REVIEW ONLY, not installed. Requires exact source/schema preflight,
-- disposable database verification, approval, and backout before production.
-- Single database activation authority, default OFF; no existing grants seeded.
BEGIN;
CREATE SCHEMA retail_mis_field;
REVOKE ALL ON SCHEMA retail_mis_field FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA retail_mis_field TO authenticated, service_role;
CREATE TABLE retail_mis_field.control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO retail_mis_field.control(singleton,enabled) VALUES (true,false);
REVOKE ALL ON TABLE retail_mis_field.control FROM PUBLIC, anon, authenticated, service_role;
-- Explicit per-profile pilot rows, bound to the exact current assignment revision.
-- No grants are inserted here. Activation/expansion requires separate approval.
CREATE TABLE retail_mis_field.entitlements (
  profile_id uuid PRIMARY KEY,
  auth_user_id uuid NOT NULL,
  employee_code text NOT NULL,
  role text NOT NULL CHECK(role IN ('MIS_HK','MIS_MEPC','MIS_OOS','CENTRAL_MIS')),
  assignment_revision integer NOT NULL CHECK(assignment_revision>=1),
  enabled boolean NOT NULL DEFAULT false,
  approval_reference text NOT NULL CHECK(length(btrim(approval_reference))>0)
);
REVOKE ALL ON TABLE retail_mis_field.entitlements FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION retail_mis_field.scope_for(p_profile uuid,p_auth uuid)
RETURNS TABLE(profile_id uuid,role text,employee_code text,states text[],revision integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT p.id,p.role,p.employee_code,
   CASE WHEN p.role='CENTRAL_MIS' THEN ARRAY['AP-1','AP-2','KA','KL','TG','TN','PY']::text[] ELSE a.states END,
   a.revision
 FROM public.profiles p
 JOIN public.retail_mis_assignments a ON a.profile_id=p.id AND a.auth_user_id=p.auth_user_id
   AND a.employee_code=p.employee_code AND a.role=p.role
 JOIN retail_mis_field.control c ON c.singleton AND c.enabled
 JOIN retail_mis_field.entitlements e ON e.profile_id=p.id AND e.auth_user_id=p.auth_user_id
   AND e.employee_code=p.employee_code AND e.role=p.role AND e.assignment_revision=a.revision AND e.enabled
 WHERE p.id=p_profile AND p.auth_user_id=p_auth AND p.is_active IS TRUE
   AND p.mobile_access_enabled IS TRUE AND upper(coalesce(p.status,''))='ACTIVE'
   AND p.business='Reliance Retail'
   AND p.role IN ('MIS_HK','MIS_MEPC','MIS_OOS','CENTRAL_MIS')
   AND p.employee_code ~ '^[A-Za-z0-9_-]+$'
   AND a.active IS TRUE AND a.revision>=1
   AND (SELECT count(*) FROM public.profiles q WHERE q.auth_user_id=p_auth)=1
   AND (SELECT count(*) FROM public.profiles q WHERE q.employee_code=p.employee_code)=1
   AND ((p.role='CENTRAL_MIS' AND cardinality(a.states)=0)
     OR (p.role<>'CENTRAL_MIS' AND cardinality(a.states)>0
       AND array_position(a.states,NULL) IS NULL
       AND a.states <@ ARRAY['AP-1','AP-2','KA','KL','TG','TN','PY']::text[]
       AND cardinality(a.states)=(SELECT count(DISTINCT v) FROM unnest(a.states) AS v)))
$$;
REVOKE ALL ON FUNCTION retail_mis_field.scope_for(uuid,uuid) FROM PUBLIC, anon, authenticated;

-- Service-only; same control/scope used by direct RLS predicates. No Admin OOS
-- operator fallback, no role inferred from JWT user_metadata or designation.
CREATE FUNCTION public.rpc_retail_mis_field_access(p_actor uuid,p_auth uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce((SELECT jsonb_build_object('profile_id',s.profile_id,'role',s.role,
  'active',true,'states',s.states,'revision',s.revision)
  FROM retail_mis_field.scope_for(p_actor,p_auth) s),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.rpc_retail_mis_field_access(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_retail_mis_field_access(uuid,uuid) TO service_role;

-- New guards apply only to explicitly configured identities, preserving every
-- pre-existing policy for unconfigured accounts even while control is off.
-- Configured identities stay guarded when disabled/revoked or reassigned.
CREATE FUNCTION retail_mis_field.is_mis()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM retail_mis_field.entitlements e
 WHERE e.auth_user_id=auth.uid() OR EXISTS(SELECT 1 FROM public.profiles p
 WHERE p.id=e.profile_id AND p.auth_user_id=auth.uid()))
$$;
CREATE FUNCTION retail_mis_field.self_scope()
RETURNS TABLE(profile_id uuid,role text,employee_code text,states text[],revision integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT s.* FROM public.profiles p CROSS JOIN LATERAL
 retail_mis_field.scope_for(p.id,p.auth_user_id) s WHERE p.auth_user_id=auth.uid()
$$;
REVOKE ALL ON FUNCTION retail_mis_field.self_scope() FROM PUBLIC, anon, authenticated;
CREATE FUNCTION retail_mis_field.owns(p_fo text,p_employee text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM retail_mis_field.self_scope() s
 WHERE (p_fo=s.employee_code OR p_employee=s.employee_code)
 AND (p_fo IS NULL OR p_fo=s.employee_code)
 AND (p_employee IS NULL OR p_employee=s.employee_code))
$$;
CREATE FUNCTION retail_mis_field.own_duty(p_attendance uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.fo_attendance a
 WHERE a.id=p_attendance AND retail_mis_field.owns(a.fo_user_id,a.employee_code))
$$;
CREATE FUNCTION retail_mis_field.can_start()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM retail_mis_field.self_scope() s
 WHERE NOT EXISTS(SELECT 1 FROM qpms_mis_travel.days d
 WHERE d.profile_id=s.profile_id AND d.ended_at IS NULL))
$$;
CREATE FUNCTION retail_mis_field.own_active_duty(p_attendance uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.fo_attendance a
 WHERE a.id=p_attendance AND retail_mis_field.owns(a.fo_user_id,a.employee_code)
 AND a.logout_time IS NULL AND lower(a.status)='active')
$$;
CREATE FUNCTION retail_mis_field.store_allowed(p_store uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM retail_mis_field.self_scope() s
 JOIN public.reliance_retail_store_master r ON r.id=p_store
 AND r.status='Active' AND r.state=ANY(s.states))
$$;
CREATE FUNCTION retail_mis_field.visit_store_allowed(p_store uuid,p_code text,p_state text,p_business text,p_legacy_store uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.reliance_retail_store_master r
 WHERE r.id=p_store AND retail_mis_field.store_allowed(r.id)
 AND upper(btrim(coalesce(p_code,'')))=upper(btrim(r.store_code))
 AND p_state=r.state AND p_business='Reliance Retail'
 AND (p_legacy_store IS NULL OR EXISTS(SELECT 1 FROM public.store_master m
   WHERE m.id=p_legacy_store AND upper(btrim(m.store_code))=upper(btrim(r.store_code))
   AND m.state=r.state AND m.business='Reliance Retail')))
$$;
CREATE FUNCTION retail_mis_field.visit_owned(p_attendance uuid,p_visit uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.fo_site_visits v
 WHERE v.id=p_visit AND v.attendance_id=p_attendance
 AND retail_mis_field.owns(v.fo_user_id,v.employee_code) AND retail_mis_field.own_duty(p_attendance))
$$;
CREATE FUNCTION retail_mis_field.active_visit(p_attendance uuid,p_visit uuid,p_store uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.fo_site_visits v
 WHERE v.id=p_visit AND v.attendance_id=p_attendance
 AND v.retail_store_id=p_store AND v.check_in_time IS NOT NULL
 AND v.check_out_time IS NULL AND v.checkout_time IS NULL
 AND retail_mis_field.owns(v.fo_user_id,v.employee_code)
 AND retail_mis_field.own_active_duty(p_attendance)
 AND retail_mis_field.store_allowed(p_store))
$$;
CREATE FUNCTION retail_mis_field.activity_allowed(p_activity text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM retail_mis_field.self_scope() s WHERE
 p_activity='inspection' OR (p_activity='deep_cleaning' AND s.role IN ('MIS_HK','CENTRAL_MIS')))
$$;
CREATE FUNCTION retail_mis_field.activity_upload_allowed(p_submission uuid,p_attendance uuid,p_visit uuid,p_activity text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.fo_activity_submissions a
 WHERE a.id=p_submission AND a.attendance_id=p_attendance AND a.site_visit_id=p_visit
 AND a.activity_type=p_activity AND retail_mis_field.owns(a.fo_user_id,a.employee_code)
 AND retail_mis_field.activity_allowed(a.activity_type)
 AND retail_mis_field.active_visit(p_attendance,p_visit,a.retail_store_id))
$$;
CREATE FUNCTION retail_mis_field.generic_store_allowed(p_store uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.store_master m
 JOIN public.reliance_retail_store_master r
 ON upper(btrim(r.store_code))=upper(btrim(m.store_code)) AND r.state=m.state
 WHERE m.id=p_store AND m.business='Reliance Retail' AND m.status='Active'
 AND retail_mis_field.store_allowed(r.id)
 AND (SELECT count(*) FROM public.reliance_retail_store_master z
 WHERE upper(btrim(z.store_code))=upper(btrim(m.store_code)) AND z.state=m.state AND z.status='Active')=1)
$$;
-- RLS policy helper execution only; private scope_for/self_scope remain private.
DO $$ DECLARE sig text; BEGIN
 FOREACH sig IN ARRAY ARRAY[
 'is_mis()','owns(text,text)','own_duty(uuid)','can_start()','own_active_duty(uuid)','store_allowed(uuid)',
 'visit_store_allowed(uuid,text,text,text,uuid)','visit_owned(uuid,uuid)','active_visit(uuid,uuid,uuid)',
 'activity_allowed(text)','activity_upload_allowed(uuid,uuid,uuid,text)','generic_store_allowed(uuid)']
 LOOP
 EXECUTE 'REVOKE ALL ON FUNCTION retail_mis_field.'||sig||' FROM PUBLIC, anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION retail_mis_field.'||sig||' TO authenticated';
 END LOOP;
END $$;

-- RESTRICTIVE predicates AND against every existing permissive policy; only
-- canonical MIS identities are restricted. Service-role web reports use existing
-- scoped endpoints. No broad grants, no FO calculation changes.
CREATE POLICY retail_mis_field_attendance_read ON public.fo_attendance AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR retail_mis_field.owns(fo_user_id,employee_code));
CREATE POLICY retail_mis_field_attendance_insert ON public.fo_attendance AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.can_start()
 AND lower(status)='active' AND logout_time IS NULL));
CREATE POLICY retail_mis_field_attendance_update ON public.fo_attendance AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR retail_mis_field.owns(fo_user_id,employee_code))
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR retail_mis_field.owns(fo_user_id,employee_code));

CREATE POLICY retail_mis_field_visits_read ON public.fo_site_visits AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)));
CREATE POLICY retail_mis_field_visits_insert ON public.fo_site_visits AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_active_duty(attendance_id)
 AND retail_mis_field.visit_store_allowed(retail_store_id,store_code,state,business,store_id)
 AND check_in_time IS NOT NULL AND check_out_time IS NULL AND checkout_time IS NULL));
CREATE POLICY retail_mis_field_visits_update ON public.fo_site_visits AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)))
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)
 AND retail_mis_field.visit_store_allowed(retail_store_id,store_code,state,business,store_id)));

CREATE POLICY retail_mis_field_gps_read ON public.fo_location_logs AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)));
CREATE POLICY retail_mis_field_gps_insert ON public.fo_location_logs AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)
 AND (site_visit_id IS NULL OR retail_mis_field.visit_owned(attendance_id,site_visit_id))));
CREATE POLICY retail_mis_field_gps_update ON public.fo_location_logs AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis())) WITH CHECK (NOT (SELECT retail_mis_field.is_mis()));

CREATE POLICY retail_mis_field_legs_read ON public.fo_travel_legs AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)));
CREATE POLICY retail_mis_field_legs_insert ON public.fo_travel_legs AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_active_duty(attendance_id)));
CREATE POLICY retail_mis_field_legs_update ON public.fo_travel_legs AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)))
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)));

CREATE POLICY retail_mis_field_claims_read ON public.fo_travel_expense_claims AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)));
CREATE POLICY retail_mis_field_claims_insert ON public.fo_travel_expense_claims AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)
 AND (site_visit_id IS NULL OR retail_mis_field.visit_owned(attendance_id,site_visit_id))
 AND lower(status) IN ('draft','submitted','pending')));
CREATE POLICY retail_mis_field_claims_update ON public.fo_travel_expense_claims AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id) AND lower(status) IN ('draft','submitted','pending')))
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)
 AND (site_visit_id IS NULL OR retail_mis_field.visit_owned(attendance_id,site_visit_id))
 AND lower(status) IN ('draft','submitted','pending')));

CREATE POLICY retail_mis_field_live_read ON public.fo_live_status AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR retail_mis_field.owns(fo_user_id,NULL));
CREATE POLICY retail_mis_field_live_insert ON public.fo_live_status AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,NULL) AND (attendance_id IS NULL OR retail_mis_field.own_duty(attendance_id))
 AND (active_site_visit_id IS NULL OR retail_mis_field.visit_owned(attendance_id,active_site_visit_id))));
CREATE POLICY retail_mis_field_live_update ON public.fo_live_status AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR retail_mis_field.owns(fo_user_id,NULL))
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,NULL) AND (attendance_id IS NULL OR retail_mis_field.own_duty(attendance_id))
 AND (active_site_visit_id IS NULL OR retail_mis_field.visit_owned(attendance_id,active_site_visit_id))));

CREATE POLICY retail_mis_field_activities_read ON public.fo_activity_submissions AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)));
CREATE POLICY retail_mis_field_activities_insert ON public.fo_activity_submissions AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.activity_allowed(activity_type)
 AND retail_mis_field.active_visit(attendance_id,site_visit_id,retail_store_id)));
CREATE POLICY retail_mis_field_activities_update ON public.fo_activity_submissions AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.activity_allowed(activity_type) AND retail_mis_field.active_visit(attendance_id,site_visit_id,retail_store_id)))
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.activity_allowed(activity_type) AND retail_mis_field.active_visit(attendance_id,site_visit_id,retail_store_id)));
CREATE POLICY retail_mis_field_uploads_read ON public.fo_activity_uploads AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.own_duty(attendance_id)));
CREATE POLICY retail_mis_field_uploads_insert ON public.fo_activity_uploads AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()) OR
 (retail_mis_field.owns(fo_user_id,employee_code) AND retail_mis_field.activity_upload_allowed(submission_id,attendance_id,site_visit_id,activity_type)));

CREATE POLICY retail_mis_field_generic_store_read ON public.store_master AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (SELECT retail_mis_field.is_mis()) OR retail_mis_field.generic_store_allowed(id));
-- Add Site needs a controlled canonical Retail workflow. Do not allow arbitrary
-- generic store writes via permissive legacy "active profile" policies.
CREATE POLICY retail_mis_field_generic_store_insert ON public.store_master AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (NOT (SELECT retail_mis_field.is_mis()));

-- Serialize transition away from the older measured-only My Travel start.
-- Existing legacy days can append/end and history is preserved; no new legacy
-- day after this person's explicit field entitlement activates.
CREATE FUNCTION retail_mis_field.block_new_legacy_day()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('retail-mis-field:'||NEW.profile_id::text,0));
 IF EXISTS(SELECT 1 FROM public.profiles p CROSS JOIN LATERAL retail_mis_field.scope_for(p.id,p.auth_user_id) s
 WHERE p.id=NEW.profile_id) THEN
  RAISE EXCEPTION 'legacy_travel_start_disabled_use_field_duty' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retail_mis_field.block_new_legacy_day() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER retail_mis_field_legacy_start BEFORE INSERT ON qpms_mis_travel.days
 FOR EACH ROW EXECUTE FUNCTION retail_mis_field.block_new_legacy_day();
CREATE FUNCTION retail_mis_field.prevent_overlapping_legacy_day()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE pid uuid;
BEGIN
 IF retail_mis_field.is_mis() THEN
  SELECT s.profile_id INTO pid FROM retail_mis_field.self_scope() s;
  IF pid IS NULL THEN RAISE EXCEPTION 'retail_mis_field_not_enabled' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('retail-mis-field:'||pid::text,0));
  IF EXISTS(SELECT 1 FROM qpms_mis_travel.days d WHERE d.profile_id=pid AND d.ended_at IS NULL) THEN
   RAISE EXCEPTION 'close_legacy_travel_day_first' USING ERRCODE='42501';
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retail_mis_field.prevent_overlapping_legacy_day() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER retail_mis_field_new_duty_guard BEFORE INSERT ON public.fo_attendance
 FOR EACH ROW EXECUTE FUNCTION retail_mis_field.prevent_overlapping_legacy_day();

-- Prevent authenticated MIS from moving a previously accepted row to another
-- (even self-owned) duty/store/category through UPDATE. Existing FO and service
-- role worker operations keep their original behavior.
CREATE FUNCTION retail_mis_field.immutable_context()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE k text;
BEGIN
 IF NOT retail_mis_field.is_mis() THEN RETURN NEW; END IF;
 FOREACH k IN ARRAY ARRAY['id','fo_user_id','employee_code','attendance_id','site_visit_id',
  'retail_store_id','store_id','store_code','state','business','activity_type']
 LOOP
 IF (to_jsonb(NEW)->k) IS DISTINCT FROM (to_jsonb(OLD)->k) THEN
  RAISE EXCEPTION 'retail_mis_field_context_immutable' USING ERRCODE='42501';
 END IF;
 END LOOP;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retail_mis_field.immutable_context() FROM PUBLIC, anon, authenticated;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['fo_attendance','fo_site_visits','fo_travel_legs','fo_travel_expense_claims','fo_activity_submissions']
 LOOP
 EXECUTE format('CREATE TRIGGER retail_mis_field_immutable BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION retail_mis_field.immutable_context()',t);
 END LOOP;
END $$;

COMMIT;
