-- Minimal disposable reproduction of current restrictive MIS policies and
-- legacy FO-only allowance, plus actual receipt-related columns. Not full schema.
ALTER TABLE profiles ADD COLUMN state text;
ALTER TABLE profiles ADD COLUMN mobile text;
ALTER TABLE profiles ADD COLUMN email text;
ALTER TABLE profiles ADD COLUMN created_at timestamptz DEFAULT now();
ALTER TABLE reliance_retail_store_master ADD COLUMN store_name text;
ALTER TABLE reliance_retail_store_master ADD COLUMN latitude numeric(10,7);
ALTER TABLE reliance_retail_store_master ADD COLUMN longitude numeric(10,7);
ALTER TABLE fo_attendance ADD COLUMN login_time timestamptz DEFAULT(now()-interval '1 hour');
ALTER TABLE fo_attendance ADD COLUMN attendance_date date DEFAULT ((now() at time zone 'Asia/Kolkata')::date);
ALTER TABLE fo_attendance ADD COLUMN local_id text;
ALTER TABLE fo_attendance ADD COLUMN start_latitude numeric;
ALTER TABLE fo_attendance ADD COLUMN start_longitude numeric;
ALTER TABLE fo_attendance ADD COLUMN start_battery_percentage integer;
ALTER TABLE fo_attendance ADD COLUMN metadata jsonb;
ALTER TABLE fo_attendance ADD COLUMN route_sync_status text NOT NULL DEFAULT 'pending';
ALTER TABLE fo_site_visits ADD COLUMN local_id text UNIQUE;
ALTER TABLE fo_site_visits ADD COLUMN metadata jsonb;
ALTER TABLE fo_site_visits ADD COLUMN check_in_latitude numeric(10,7);
ALTER TABLE fo_site_visits ADD COLUMN check_in_longitude numeric(10,7);
ALTER TABLE fo_activity_submissions ADD COLUMN store_id uuid;
ALTER TABLE fo_activity_submissions ADD COLUMN store_code text;
ALTER TABLE fo_activity_submissions ADD COLUMN status text;
ALTER TABLE fo_activity_submissions ADD COLUMN submitted_at timestamptz;
ALTER TABLE fo_activity_submissions ADD COLUMN metadata jsonb;
ALTER TABLE fo_activity_uploads ADD COLUMN store_code text;
ALTER TABLE fo_activity_uploads ADD COLUMN storage_bucket text;
ALTER TABLE fo_activity_uploads ADD COLUMN file_url text;
ALTER TABLE fo_activity_uploads ADD COLUMN file_type text;
ALTER TABLE fo_activity_uploads ADD COLUMN file_size bigint;
ALTER TABLE fo_travel_expense_claims ADD COLUMN storage_bucket text;
ALTER TABLE fo_travel_expense_claims ADD COLUMN proof_file_url text;
ALTER TABLE fo_travel_expense_claims ADD COLUMN fare_amount numeric;
CREATE FUNCTION public.retail_mis_current_account() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.profiles p WHERE p.auth_user_id=auth.uid() AND p.role IN ('CENTRAL_MIS','MIS_HK','MIS_MEPC','MIS_OOS'))
 OR EXISTS(SELECT 1 FROM public.retail_mis_assignments a WHERE a.auth_user_id=auth.uid() AND a.active) $$;
CREATE FUNCTION public.fixture_old_fo() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.profiles p WHERE p.auth_user_id=auth.uid() AND p.role='FO') $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['fo_attendance','fo_site_visits','fo_location_logs','fo_travel_legs','fo_travel_expense_claims','fo_live_status','fo_activity_submissions','fo_activity_uploads']
 LOOP
  EXECUTE format('DROP POLICY fixture_broad ON public.%I',t);
  EXECUTE format('CREATE POLICY fixture_old_fo ON public.%I FOR ALL TO authenticated USING(public.fixture_old_fo()) WITH CHECK(public.fixture_old_fo())',t);
  EXECUTE format('GRANT DELETE ON public.%I TO authenticated',t);
 END LOOP;
END $$;
CREATE POLICY retail_mis_api_only ON public.fo_activity_submissions AS RESTRICTIVE FOR ALL TO authenticated
 USING(NOT retail_mis_current_account()) WITH CHECK(NOT retail_mis_current_account());
CREATE POLICY retail_mis_api_only ON public.fo_activity_uploads AS RESTRICTIVE FOR ALL TO authenticated
 USING(NOT retail_mis_current_account()) WITH CHECK(NOT retail_mis_current_account());
CREATE TABLE public.fault_tracker_tickets(id uuid);
ALTER TABLE public.fault_tracker_tickets ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.fault_tracker_tickets TO authenticated;
CREATE POLICY fixture_fault_broad ON public.fault_tracker_tickets FOR SELECT TO authenticated USING(true);
CREATE POLICY retail_mis_api_only ON public.fault_tracker_tickets AS RESTRICTIVE FOR ALL TO authenticated
 USING(NOT retail_mis_current_account()) WITH CHECK(NOT retail_mis_current_account());
CREATE SCHEMA storage;
CREATE TABLE storage.objects(bucket_id text,name text,owner uuid,owner_id text,metadata jsonb,PRIMARY KEY(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated,service_role;
CREATE POLICY fo_activity_uploads_authenticated_read ON storage.objects FOR SELECT TO authenticated USING(bucket_id='fo-activity-uploads');
CREATE POLICY fo_activity_uploads_authenticated_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK(bucket_id='fo-activity-uploads');
CREATE POLICY fo_activity_uploads_authenticated_update ON storage.objects FOR UPDATE TO authenticated USING(bucket_id='fo-activity-uploads') WITH CHECK(bucket_id='fo-activity-uploads');
CREATE POLICY fo_activity_uploads_authenticated_delete ON storage.objects FOR DELETE TO authenticated USING(bucket_id='fo-activity-uploads');
CREATE POLICY fixture_old_claim_storage ON storage.objects FOR ALL TO authenticated
 USING(bucket_id='travel-claim-proofs' AND public.fixture_old_fo()) WITH CHECK(bucket_id='travel-claim-proofs' AND public.fixture_old_fo());
CREATE POLICY fixture_other_private ON storage.objects FOR ALL TO authenticated
 USING(bucket_id IN ('training-evidence','client-deep-cleaning-uploads')) WITH CHECK(bucket_id IN ('training-evidence','client-deep-cleaning-uploads'));
CREATE POLICY retail_mis_legacy_private_read ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING(NOT retail_mis_current_account() OR bucket_id<>ALL(ARRAY['fo-activity-uploads','training-evidence','client-deep-cleaning-uploads']));
CREATE POLICY retail_mis_legacy_private_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(NOT retail_mis_current_account() OR bucket_id<>ALL(ARRAY['fo-activity-uploads','training-evidence','client-deep-cleaning-uploads']));
CREATE POLICY retail_mis_legacy_private_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(NOT retail_mis_current_account() OR bucket_id<>ALL(ARRAY['fo-activity-uploads','training-evidence','client-deep-cleaning-uploads']))
 WITH CHECK(NOT retail_mis_current_account() OR bucket_id<>ALL(ARRAY['fo-activity-uploads','training-evidence','client-deep-cleaning-uploads']));
CREATE POLICY retail_mis_legacy_private_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING(NOT retail_mis_current_account() OR bucket_id<>ALL(ARRAY['fo-activity-uploads','training-evidence','client-deep-cleaning-uploads']));
