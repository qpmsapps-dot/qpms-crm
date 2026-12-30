CREATE OR REPLACE FUNCTION public.rpc_create_reliance_training_session_v4(p_actor_profile_id uuid, p_attendance_id uuid, p_site_visit_id uuid, p_category_id uuid, p_training_type_id uuid, p_training_date date, p_trainer_name text, p_retail_store_id uuid, p_creation_key text, p_remarks text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE sid uuid; existing public.training_sessions%rowtype;
BEGIN
 IF length(btrim(coalesce(p_creation_key,''))) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'training_creation_key_required'; END IF;
 IF NOT public.training_category_allowed_v4(p_actor_profile_id,p_category_id) THEN RAISE EXCEPTION USING errcode='42501',message='training_category_forbidden'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_profile_id::text||':'||p_creation_key,0));
 SELECT * INTO existing FROM public.training_sessions WHERE trainer_profile_id=p_actor_profile_id AND mobile_creation_key=p_creation_key;
 IF FOUND THEN
  IF existing.attendance_id IS DISTINCT FROM p_attendance_id OR existing.site_visit_id IS DISTINCT FROM p_site_visit_id
   OR existing.category_id IS DISTINCT FROM p_category_id OR existing.retail_store_id IS DISTINCT FROM p_retail_store_id
   OR existing.training_type_id IS DISTINCT FROM p_training_type_id THEN RAISE EXCEPTION 'training_creation_key_conflict'; END IF;
  RETURN existing.id;
 END IF;
 sid:=public.rpc_create_reliance_training_session_v3(p_actor_profile_id,p_attendance_id,p_site_visit_id,p_category_id,p_training_type_id,p_training_date,p_trainer_name,p_retail_store_id,p_remarks);
 UPDATE public.training_sessions SET mobile_creation_key=p_creation_key WHERE id=sid;
 UPDATE public.fo_activity_submissions SET metadata=metadata||jsonb_build_object('training_mobile_policy','topic_photo_v4') WHERE id=sid;
 RETURN sid;
END; $function$

