-- Disposable fixture only. Intentionally broad policies simulate legacy
-- permissive paths; this is NOT a copy of production or proof full parity.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
GRANT USAGE ON SCHEMA auth TO authenticated, service_role;
CREATE SCHEMA qpms_mis_travel;
CREATE TABLE qpms_mis_travel.days(profile_id uuid,ended_at timestamptz);
CREATE TABLE public.profiles(id uuid PRIMARY KEY,auth_user_id uuid,role text,employee_code text,
 is_active boolean,mobile_access_enabled boolean,status text,business text);
CREATE TABLE public.retail_mis_assignments(profile_id uuid,auth_user_id uuid,employee_code text,role text,
 states text[],active boolean,revision integer);
CREATE TABLE public.reliance_retail_store_master(id uuid PRIMARY KEY,store_code text,state text,status text);
CREATE TABLE public.store_master(id uuid PRIMARY KEY,store_code text,state text,business text,status text);
CREATE TABLE public.fo_attendance(id uuid PRIMARY KEY,fo_user_id text,employee_code text,status text,logout_time timestamptz);
CREATE TABLE public.fo_site_visits(id uuid PRIMARY KEY,fo_user_id text,employee_code text,attendance_id uuid,
 retail_store_id uuid,store_code text,state text,business text,store_id uuid,
 check_in_time timestamptz,check_out_time timestamptz,checkout_time timestamptz);
CREATE TABLE public.fo_location_logs(id uuid PRIMARY KEY,fo_user_id text,employee_code text,attendance_id uuid,site_visit_id uuid);
CREATE TABLE public.fo_travel_legs(id uuid PRIMARY KEY,fo_user_id text,employee_code text,attendance_id uuid);
CREATE TABLE public.fo_travel_expense_claims(id uuid PRIMARY KEY,fo_user_id text,employee_code text,attendance_id uuid,site_visit_id uuid,status text);
CREATE TABLE public.fo_live_status(id uuid PRIMARY KEY,fo_user_id text,attendance_id uuid,active_site_visit_id uuid);
CREATE TABLE public.fo_activity_submissions(id uuid PRIMARY KEY,fo_user_id text,employee_code text,attendance_id uuid,site_visit_id uuid,retail_store_id uuid,activity_type text);
CREATE TABLE public.fo_activity_uploads(id uuid PRIMARY KEY,fo_user_id text,employee_code text,attendance_id uuid,site_visit_id uuid,submission_id uuid,activity_type text);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['store_master','fo_attendance','fo_site_visits','fo_location_logs','fo_travel_legs',
 'fo_travel_expense_claims','fo_live_status','fo_activity_submissions','fo_activity_uploads']
 LOOP EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON public.%I TO authenticated,service_role',t);
 EXECUTE format('CREATE POLICY fixture_broad ON public.%I FOR ALL TO authenticated USING(true) WITH CHECK(true)',t);
 END LOOP;
END $$;
