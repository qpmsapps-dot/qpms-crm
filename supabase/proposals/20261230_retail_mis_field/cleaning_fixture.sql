-- Disposable minimal schema for exact live independent RPCs. Combined-release,
-- Storage and evidence-retirement integration is represented by fixture stubs.
ALTER TABLE public.profiles ADD COLUMN state text;
ALTER TABLE public.reliance_retail_store_master ADD COLUMN store_name text;
ALTER TABLE public.reliance_retail_store_master ADD COLUMN city text;
ALTER TABLE public.reliance_retail_store_master ADD COLUMN store_format text;
CREATE TABLE public.client_deep_cleaning_submissions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),business text,retail_store_id uuid,store_code text,store_name text,client_name text,state text,city text,store_format text,
 deep_cleaning_date date,performed_by_type text,vendor_name text,submitted_by_user_id uuid,submitted_by_employee_code text,
 remarks text,status text,request_id uuid,metadata jsonb,schedule_id uuid,final_outcome text,submitted_at timestamptz,
 UNIQUE(submitted_by_user_id,request_id)
);
CREATE TABLE public.client_deep_cleaning_uploads(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),submission_id uuid,upload_type text,storage_bucket text,storage_path text,
 original_filename text,mime_type text,file_size bigint,sequence_no int,uploaded_by_user_id uuid,upload_status text,uploaded_at timestamptz,metadata jsonb,
 UNIQUE(storage_bucket,storage_path)
);
CREATE TABLE public.evidence_storage_retirements(bucket text,path text,evidence_id uuid,parent_id uuid,owner_id uuid);
CREATE SCHEMA storage;
CREATE TABLE storage.objects(bucket_id text,name text,metadata jsonb,PRIMARY KEY(bucket_id,name));
GRANT USAGE ON SCHEMA storage TO service_role;
GRANT SELECT,UPDATE ON public.profiles,public.reliance_retail_store_master,storage.objects TO service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.client_deep_cleaning_submissions,public.client_deep_cleaning_uploads,public.evidence_storage_retirements TO service_role;
ALTER TABLE public.client_deep_cleaning_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_deep_cleaning_uploads ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.rpc_combined_release_begin(uuid,uuid,text) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END $$;
CREATE FUNCTION public.rpc_combined_release_end(uuid,uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN RETURN; END $$;
CREATE FUNCTION public.fixture_retire() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 INSERT INTO public.evidence_storage_retirements VALUES(OLD.storage_bucket,OLD.storage_path,OLD.id,OLD.submission_id,OLD.uploaded_by_user_id);
 RETURN OLD;
END $$;
CREATE TRIGGER fixture_retirement BEFORE DELETE ON public.client_deep_cleaning_uploads FOR EACH ROW EXECUTE FUNCTION public.fixture_retire();
