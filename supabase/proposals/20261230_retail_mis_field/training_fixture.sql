-- Supplement the core synthetic fixtures just for actual live function bodies.
ALTER TABLE public.profiles ADD COLUMN username text;
ALTER TABLE public.profiles ADD COLUMN state text;
ALTER TABLE public.fo_attendance ADD COLUMN username text;
ALTER TABLE public.reliance_retail_store_master ADD COLUMN store_name text;
ALTER TABLE public.fo_activity_submissions ADD COLUMN store_code text;
ALTER TABLE public.fo_activity_submissions ADD COLUMN status text;
ALTER TABLE public.fo_activity_submissions ADD COLUMN remarks text;
ALTER TABLE public.fo_activity_submissions ADD COLUMN submitted_at timestamptz;
ALTER TABLE public.fo_activity_submissions ADD COLUMN metadata jsonb;
ALTER TABLE public.store_master ADD COLUMN client_name text;
CREATE TABLE public.access_roles(id uuid,code text,active boolean);
CREATE TABLE public.access_user_assignments(profile_id uuid,auth_user_id uuid,role_id uuid,client_id uuid,active boolean,
 verification_status text,effective_from timestamptz,effective_to timestamptz);
CREATE TABLE public.access_clients(id uuid,code text,name text,active boolean);
CREATE TABLE public.training_categories(id uuid,code text,is_active boolean,require_attendee boolean,
 require_selected_topic boolean,topic_evidence_policy text,require_group_photo boolean,require_attendance_sheet boolean,
 require_training_document boolean,max_group_photos integer);
CREATE TABLE public.training_types(id uuid,code text,is_active boolean);
CREATE TABLE public.training_sessions(id uuid PRIMARY KEY,category_id uuid,training_type_id uuid,trainer_profile_id uuid,
 trainer_name_snapshot text,training_date date,remarks text,status text,attendance_id uuid,site_visit_id uuid,
 retail_store_id uuid,store_id uuid,access_client_id uuid,access_client_code text,business_code_snapshot text,
 business_name_snapshot text,state_snapshot text,store_code_snapshot text,store_name_snapshot text,
 require_attendee_snapshot boolean,require_selected_topic_snapshot boolean,topic_evidence_policy_snapshot text,
 require_group_photo_snapshot boolean,require_attendance_sheet_snapshot boolean,require_training_document_snapshot boolean,
 max_group_photos_snapshot integer);
CREATE TABLE public.training_events(training_session_id uuid,event_type text,actor_profile_id uuid,metadata jsonb);
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
 SELECT coalesce(current_setting('request.jwt.claim.role',true),'')
$$;
CREATE FUNCTION public.training_role_v4(p_role text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path='pg_catalog' AS $$
 SELECT CASE regexp_replace(upper(coalesce(p_role,'')),'[^A-Z0-9]','','g')
 WHEN 'FIELDOFFICER' THEN 'FO' WHEN 'KEYACCOUNTMANAGER' THEN 'KAM'
 WHEN 'OM' THEN 'OPERATIONSMANAGER' WHEN 'OPERATIONMANAGER' THEN 'OPERATIONSMANAGER'
 WHEN 'OPSMANAGER' THEN 'OPERATIONSMANAGER' WHEN 'BH' THEN 'BRANCHHEAD'
 ELSE regexp_replace(upper(coalesce(p_role,'')),'[^A-Z0-9]','','g') END
$$;
