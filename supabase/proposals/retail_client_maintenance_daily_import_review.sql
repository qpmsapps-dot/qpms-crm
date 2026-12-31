-- REVIEW ONLY: apply after explicit release approval. No operational call mutation.
BEGIN;
ALTER TABLE public.retail_maintenance_reported_status
 DROP CONSTRAINT retail_maintenance_reported_status_reporting_state_check,
 ADD CONSTRAINT retail_maintenance_reported_status_reporting_state_check CHECK(reporting_state IN ('TN','KN','KL','AP-1','AP-2','TG'));
-- Also capture the approved 31 December live constraint change in source control.
ALTER TABLE public.retail_maintenance_reported_status
 DROP CONSTRAINT retail_maintenance_reported_status_check1,
 ADD CONSTRAINT retail_maintenance_reported_status_check1 CHECK (
  (kind='CM' AND completed_tasks IS NULL AND pending_tasks IS NULL AND total_tasks IS NULL AND distinct_stores IS NULL)
  OR (kind IN ('CM','PM') AND completed_tasks IS NOT NULL AND pending_tasks IS NOT NULL AND total_tasks IS NOT NULL AND distinct_stores IS NOT NULL
      AND completed_tasks>=0 AND pending_tasks>=0 AND total_tasks>0 AND distinct_stores BETWEEN 1 AND total_tasks
      AND completed_tasks+pending_tasks=total_tasks AND reported_percentage=round(completed_tasks::numeric*100/NULLIF(total_tasks,0),2) AND source_sha256 IS NOT NULL)
 );
-- Existing December CM percentage-only history and fully validated CM/PM counts remain unchanged.
CREATE TABLE public.retail_client_maintenance_imports (
 sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 actor_id uuid NOT NULL,
 report_month date NOT NULL CHECK(extract(day from report_month)=1),
 as_of date NOT NULL CHECK(as_of>=report_month AND as_of<(report_month+interval '1 month')),
 filename text NOT NULL CHECK(length(filename) BETWEEN 1 AND 240),
 source_rows jsonb NOT NULL,
 prior_rows jsonb NOT NULL,
 evidence jsonb NOT NULL,
 imported_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.retail_client_maintenance_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retail_client_maintenance_imports FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.retail_client_maintenance_imports TO service_role;
CREATE FUNCTION public.rpc_import_retail_client_maintenance(
 p_actor uuid,p_month date,p_as_of date,p_sha text,p_filename text,p_rows jsonb,p_expected jsonb,p_evidence jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r record; old_row jsonb; prev jsonb='[]'::jsonb; prior public.retail_client_maintenance_imports%ROWTYPE; expected jsonb; n integer=0;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor AND employee_code='QPMSADMIN' AND is_active IS TRUE AND upper(status)='ACTIVE' AND regexp_replace(upper(role),'[^A-Z0-9]','','g') IN ('ADMIN','QPMSADMIN')) THEN
  RAISE EXCEPTION 'Active approved Admin required' USING ERRCODE='42501';
 END IF;
 IF p_month IS NULL OR extract(day from p_month)<>1 OR p_as_of IS NULL OR p_as_of<p_month OR p_as_of>=p_month+interval '1 month' OR p_as_of>(now() AT TIME ZONE 'Asia/Kolkata')::date
 OR p_sha IS NULL OR p_sha !~ '^[a-f0-9]{64}$' OR coalesce(length(p_filename),0) NOT BETWEEN 1 AND 240
 OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_typeof(p_expected) IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 12 OR jsonb_array_length(p_expected)<>jsonb_array_length(p_rows)
 THEN RAISE EXCEPTION 'Invalid report' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('retail_client_maintenance_import'));
 SELECT * INTO prior FROM public.retail_client_maintenance_imports WHERE sha256=p_sha;
 IF FOUND THEN RETURN jsonb_build_object('duplicate',true,'as_of',prior.as_of,'rows',prior.source_rows); END IF;
 -- Validate identical group keys and previous version before any mutation.
 FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(reporting_state text,kind text,completed_tasks integer,pending_tasks integer,total_tasks integer,distinct_stores integer,reported_percentage numeric)
 LOOP
  IF r.reporting_state IS NULL OR r.reporting_state NOT IN ('TN','KN','KL','AP-1','AP-2','TG') OR r.kind IS NULL OR r.kind NOT IN ('CM','PM')
   OR r.completed_tasks IS NULL OR r.pending_tasks IS NULL OR r.total_tasks IS NULL OR r.distinct_stores IS NULL OR r.reported_percentage IS NULL
   OR r.completed_tasks<0 OR r.pending_tasks<0 OR r.total_tasks<=0 OR r.distinct_stores NOT BETWEEN 1 AND r.total_tasks OR r.completed_tasks+r.pending_tasks<>r.total_tasks
   OR r.reported_percentage<>round(100*r.completed_tasks::numeric/r.total_tasks,2)
   OR (SELECT count(*) FROM jsonb_array_elements(p_rows) x WHERE x->>'reporting_state'=r.reporting_state AND x->>'kind'=r.kind)<>1
  THEN RAISE EXCEPTION 'Invalid client task counts' USING ERRCODE='22023'; END IF;
  SELECT x->'previous' INTO expected FROM jsonb_array_elements(p_expected) x WHERE x->>'reporting_state'=r.reporting_state AND x->>'kind'=r.kind;
  IF NOT FOUND THEN RAISE EXCEPTION 'Preview missing' USING ERRCODE='22023'; END IF;
  SELECT to_jsonb(t) INTO old_row FROM public.retail_maintenance_reported_status t WHERE t.reporting_state=r.reporting_state AND t.kind=r.kind AND t.reported_on BETWEEN p_month AND p_as_of ORDER BY t.reported_on DESC LIMIT 1;
  IF (expected->>'reported_on') IS DISTINCT FROM (old_row->>'reported_on') OR (expected->>'source_sha256') IS DISTINCT FROM (old_row->>'source_sha256')
  THEN RAISE EXCEPTION 'Report changed after preview' USING ERRCODE='40001'; END IF;
  prev=prev||jsonb_build_array(old_row);
  n=n+1;
 END LOOP;
 INSERT INTO public.retail_client_maintenance_imports(sha256,actor_id,report_month,as_of,filename,source_rows,prior_rows,evidence)
 VALUES(p_sha,p_actor,p_month,p_as_of,p_filename,p_rows,prev,p_evidence);
 INSERT INTO public.retail_maintenance_reported_status(reporting_state,kind,reported_on,received_on,reported_percentage,completed_tasks,pending_tasks,total_tasks,distinct_stores,source_label,source_sha256)
 SELECT x.reporting_state,x.kind,p_as_of,(now() AT TIME ZONE 'Asia/Kolkata')::date,x.reported_percentage,x.completed_tasks,x.pending_tasks,x.total_tasks,x.distinct_stores,'Client Excel · QPMS task rows',p_sha
 FROM jsonb_to_recordset(p_rows) AS x(reporting_state text,kind text,completed_tasks integer,pending_tasks integer,total_tasks integer,distinct_stores integer,reported_percentage numeric)
 ON CONFLICT(reporting_state,kind,reported_on) DO UPDATE SET received_on=EXCLUDED.received_on,reported_percentage=EXCLUDED.reported_percentage,completed_tasks=EXCLUDED.completed_tasks,pending_tasks=EXCLUDED.pending_tasks,total_tasks=EXCLUDED.total_tasks,distinct_stores=EXCLUDED.distinct_stores,source_label=EXCLUDED.source_label,source_sha256=EXCLUDED.source_sha256,recorded_at=now();
 RETURN jsonb_build_object('duplicate',false,'as_of',p_as_of,'groups',n,'rows',p_rows);
END $$;
REVOKE ALL ON FUNCTION public.rpc_import_retail_client_maintenance(uuid,date,date,text,text,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rpc_import_retail_client_maintenance(uuid,date,date,text,text,jsonb,jsonb,jsonb) TO service_role;
COMMIT;
