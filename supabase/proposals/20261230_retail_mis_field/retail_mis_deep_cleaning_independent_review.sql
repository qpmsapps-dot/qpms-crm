-- REVIEW ONLY. Requires prior field-scope activation proposal, exact native source preflight,
-- full schema/trigger checks and approved release. Scheduled executor remains untouched.
BEGIN;
CREATE FUNCTION retail_mis_field.cleaning_states(p_actor uuid,p_auth uuid)
RETURNS text[] LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result text[];
BEGIN
 PERFORM 1 FROM retail_mis_field.control WHERE singleton FOR SHARE;
 PERFORM 1 FROM retail_mis_field.entitlements WHERE profile_id=p_actor AND auth_user_id=p_auth FOR SHARE;
 PERFORM 1 FROM public.retail_mis_assignments WHERE profile_id=p_actor AND auth_user_id=p_auth FOR SHARE;
 SELECT s.states INTO result FROM retail_mis_field.scope_for(p_actor,p_auth) s WHERE s.role IN ('MIS_HK','CENTRAL_MIS');
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION retail_mis_field.cleaning_states(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION retail_mis_field.cleaning_states(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.rpc_client_cleaning_store_lock_v1(p_actor uuid, p_auth uuid, p_store uuid, p_code text)
 RETURNS reliance_retail_store_master
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  actor public.profiles%rowtype; s public.reliance_retail_store_master%rowtype;
  field_states text[]; grant_row record; geo text; actor_geo text; token uuid:=gen_random_uuid();
begin
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception using errcode='25000',message='READ COMMITTED required';
  end if;
  -- Also protect direct service-role calls; definer execution must not bypass
  -- the existing gate's application-role check or operation accounting.
  perform public.rpc_combined_release_begin(token,p_actor,'cleaning:store-lock.v1');
  perform pg_advisory_xact_lock(hashtextextended('retail_unified_ownership',0));
  select * into actor from public.profiles where id=p_actor and auth_user_id=p_auth
    and upper(status)='ACTIVE' and is_active=true for share;
  if not found then raise exception using errcode='42501', message='Active authenticated Retail FO required'; end if;
  if actor.role IN ('MIS_HK','CENTRAL_MIS') then
    field_states:=retail_mis_field.cleaning_states(p_actor,p_auth);
    if coalesce(cardinality(field_states),0)=0 then
      raise exception using errcode='42501', message='Verified Retail HK/Central MIS Deep Cleaning scope required';
    end if;
  elsif upper(regexp_replace(actor.role,'[^a-zA-Z]','','g')) not in ('FO','FIELDOFFICER')
    or upper(regexp_replace(actor.business,'[^a-zA-Z]','','g')) not in ('RELIANCE','RELIANCERETAIL') then
    raise exception using errcode='42501', message='Active authenticated Retail FO required';
  end if;
  select * into s from public.reliance_retail_store_master
    where id=p_store and store_code=p_code for share;

  geo:=upper(regexp_replace(coalesce(s.state,''),'[^a-zA-Z0-9]','','g'));
  actor_geo:=upper(regexp_replace(coalesce(actor.state,''),'[^a-zA-Z0-9]','','g'));
  geo:=case geo when 'TAMILNADU' then 'TN' when 'PUDUCHERRY' then 'PY' when 'PONDICHERRY' then 'PY'
    when 'KN' then 'KA' when 'KARNATAKA' then 'KA' when 'KERALA' then 'KL' when 'TS' then 'TG'
    when 'TELANGANA' then 'TG' when 'ANDHRAPRADESH' then 'AP' when 'ANDHRAPRADESH1' then 'AP1'
    when 'ANDHRAPRADESH2' then 'AP2' else geo end;
  actor_geo:=case actor_geo when 'TAMILNADU' then 'TN' when 'PUDUCHERRY' then 'PY' when 'PONDICHERRY' then 'PY'
    when 'KN' then 'KA' when 'KARNATAKA' then 'KA' when 'KERALA' then 'KL' when 'TS' then 'TG'
    when 'TELANGANA' then 'TG' when 'ANDHRAPRADESH' then 'AP' when 'ANDHRAPRADESH1' then 'AP1'
    when 'ANDHRAPRADESH2' then 'AP2' else actor_geo end;
  if s.id is null or s.status is distinct from 'Active'
    or geo not in ('TN','PY','KA','KL','TG','AP','AP1','AP2')
    or (field_states is null and not (actor_geo=geo or (actor_geo='AP' and geo in ('AP1','AP2'))))
    or (field_states is not null and (s.state is null or not(s.state=any(field_states)))) then
    raise exception using errcode='42501',message='Authorized active Store Master store required';
  end if;
  perform public.rpc_combined_release_end(token,p_actor);
  return s;
end $function$;
CREATE OR REPLACE FUNCTION public.rpc_client_cleaning_phase1b_v1(p_actor uuid, p_auth uuid, p_action text, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  actor public.profiles%rowtype;
  s public.reliance_retail_store_master%rowtype;
  d public.client_deep_cleaning_submissions%rowtype;
  u public.client_deep_cleaning_uploads%rowtype;
  retired public.evidence_storage_retirements%rowtype;
  contract constant text := 'cleaning-independent.phase1b.v1';
  token uuid := gen_random_uuid();
  result jsonb; request uuid; fingerprint jsonb; actual date;
  field_states text[]; actor_geo text; geo text; prefix text; expected_path text; ext text;
  pair uuid; pair_order integer; size_bytes bigint; object_metadata jsonb;
  stamp timestamptz;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception using errcode='25000', message='READ COMMITTED required';
  end if;
  if p_action is null or p_action not in ('begin','update','intent','complete','retire','finalize') then
    raise exception using errcode='22023', message='Unknown independent cleaning command';
  end if;
  -- Invoker ACL/RLS remain effective. The existing public gate calls the private
  -- release guard. This transaction cannot commit a command during a freeze.
  perform public.rpc_combined_release_begin(token,p_actor,'cleaning:phase1b:'||p_action);
  perform pg_advisory_xact_lock(hashtextextended('retail_unified_ownership',0));
  select * into actor from public.profiles where id=p_actor and auth_user_id=p_auth
    and upper(status)='ACTIVE' and is_active=true for share;
  if not found then raise exception using errcode='42501', message='Active authenticated Retail FO required'; end if;
  if actor.role IN ('MIS_HK','CENTRAL_MIS') then
    field_states:=retail_mis_field.cleaning_states(p_actor,p_auth);
    if coalesce(cardinality(field_states),0)=0 then
      raise exception using errcode='42501', message='Verified Retail HK/Central MIS Deep Cleaning scope required';
    end if;
  elsif upper(regexp_replace(actor.role,'[^a-zA-Z]','','g')) not in ('FO','FIELDOFFICER')
    or upper(regexp_replace(actor.business,'[^a-zA-Z]','','g')) not in ('RELIANCE','RELIANCERETAIL') then
    raise exception using errcode='42501', message='Active authenticated Retail FO required';
  end if;
  if p_data->>'schedule_id' is not null or p_data->>'outcome' is not null then
    raise exception using errcode='22023', message='Schedule/outcome commands are not independent work';
  end if;
  if p_action='begin' then
    request := (p_data->>'request_id')::uuid;
    if request is null then raise exception using errcode='22023',message='Request UUID required'; end if;
    select * into s from public.rpc_client_cleaning_store_lock_v1(
      p_actor,p_auth,(p_data->>'retail_store_id')::uuid,p_data->>'store_code');
  else
    select * into d from public.client_deep_cleaning_submissions
      where id=(p_data->>'submission_id')::uuid and submitted_by_user_id=p_auth for update;
    if not found then raise exception using errcode='42501',message='Owned submission required'; end if;
    if field_states is not null and (d.submitted_by_employee_code is distinct from actor.employee_code
      or d.business is distinct from 'Reliance Retail' or d.state is null or not(d.state=any(field_states))
      or not exists(select 1 from public.reliance_retail_store_master r
        where r.id=d.retail_store_id and r.state=d.state and r.state=any(field_states))) then
      raise exception using errcode='42501',message='Owned submission required';
    end if;
    if d.schedule_id is not null or d.metadata->>'source'='retail-cleaning.v1'
      or d.metadata->>'contract_version' is distinct from contract then
      raise exception using errcode='40001',message='Legacy draft requires explicit compatibility review';
    end if;
    -- Terminal replay is ownership-scoped. No new store access, grants or writes
    -- are authorized by a completion receipt after an assignment expires.
    if d.status='submitted' and p_action='finalize' and coalesce(d.final_outcome,'Completed')='Completed' then
      result:=to_jsonb(d);
      perform public.rpc_combined_release_end(token,p_actor);
      return jsonb_build_object('contract_version',contract,'record',result);
    end if;
    if d.status not in ('draft','uploading') then
      raise exception using errcode='40001',message='Submitted evidence is immutable';
    end if;
    select * into s from public.rpc_client_cleaning_store_lock_v1(
      p_actor,p_auth,d.retail_store_id,d.store_code);
  end if;


  -- State scope for authenticated Retail FOs; evidence and ownership checks unchanged.
  geo:=upper(regexp_replace(coalesce(s.state,''),'[^a-zA-Z0-9]','','g'));
  actor_geo:=upper(regexp_replace(coalesce(actor.state,''),'[^a-zA-Z0-9]','','g'));
  geo:=case geo when 'TAMILNADU' then 'TN' when 'PUDUCHERRY' then 'PY' when 'PONDICHERRY' then 'PY'
    when 'KN' then 'KA' when 'KARNATAKA' then 'KA' when 'KERALA' then 'KL' when 'TS' then 'TG'
    when 'TELANGANA' then 'TG' when 'ANDHRAPRADESH' then 'AP' when 'ANDHRAPRADESH1' then 'AP1'
    when 'ANDHRAPRADESH2' then 'AP2' else geo end;
  actor_geo:=case actor_geo when 'TAMILNADU' then 'TN' when 'PUDUCHERRY' then 'PY' when 'PONDICHERRY' then 'PY'
    when 'KN' then 'KA' when 'KARNATAKA' then 'KA' when 'KERALA' then 'KL' when 'TS' then 'TG'
    when 'TELANGANA' then 'TG' when 'ANDHRAPRADESH' then 'AP' when 'ANDHRAPRADESH1' then 'AP1'
    when 'ANDHRAPRADESH2' then 'AP2' else actor_geo end;
  if s.id is null or s.status is distinct from 'Active'
    or geo not in ('TN','PY','KA','KL','TG','AP','AP1','AP2')
    or (field_states is null and not (actor_geo=geo or (actor_geo='AP' and geo in ('AP1','AP2'))))
    or (field_states is not null and (s.state is null or not(s.state=any(field_states)))) then
    raise exception using errcode='42501',message='Authorized unique active canonical store required';
  end if;

  if p_action='begin' or (p_action='update' and p_data ? 'deep_cleaning_date') then
    if coalesce(p_data->>'deep_cleaning_date','') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception using errcode='22023',message='Actual cleaning date required';
    end if;
    actual := (p_data->>'deep_cleaning_date')::date;
    if actual > (clock_timestamp() at time zone 'Asia/Kolkata')::date then
      raise exception using errcode='22023',message='Future actual date forbidden';
    end if;
  end if;
  if p_action='begin' then
    fingerprint:=jsonb_build_object('retail_store_id',s.id,'store_code',s.store_code,
      'deep_cleaning_date',actual,'vendor_name',p_data->>'vendor_name','remarks',p_data->>'remarks',
      'evidence_format','paired_v1');
    select * into d from public.client_deep_cleaning_submissions
      where submitted_by_user_id=p_auth and request_id=request for update;
    if found then
      if d.metadata->'creation_request' is distinct from fingerprint then
        raise exception using errcode='23505',message='Request reused with different payload';
      end if;
    else
      insert into public.client_deep_cleaning_submissions(
        business,retail_store_id,store_code,store_name,client_name,state,city,store_format,
        deep_cleaning_date,performed_by_type,vendor_name,submitted_by_user_id,submitted_by_employee_code,
        remarks,status,request_id,metadata)
      values('Reliance Retail',s.id,s.store_code,s.store_name,'Reliance Retail',s.state,
        to_jsonb(s)->>'city',to_jsonb(s)->>'store_format',actual,'vendor',p_data->>'vendor_name',p_auth,
        actor.employee_code,p_data->>'remarks','draft',request,
        jsonb_build_object('source','client-cleaning.phase1b','contract_version',contract,
          'evidence_format','paired_v1','creation_request',fingerprint)) returning * into d;
    end if;
    result:=to_jsonb(d);
  elsif p_action='update' then
    update public.client_deep_cleaning_submissions set
      deep_cleaning_date=case when p_data ? 'deep_cleaning_date' then actual else deep_cleaning_date end,
      vendor_name=case when p_data ? 'vendor_name' then p_data->>'vendor_name' else vendor_name end,
      remarks=case when p_data ? 'remarks' then p_data->>'remarks' else remarks end
      where id=d.id returning * into d;
    result:=to_jsonb(d);
  else
    prefix:='deep-cleaning/reliance-retail/'||coalesce(nullif(left(regexp_replace(regexp_replace(btrim(d.store_code),'[^a-zA-Z0-9._-]+','-','g'),'^-+|-+$','','g'),120),''),'store')||'/'||d.id::text||'/';
    if p_action='intent' then
      request:=(p_data->>'request_id')::uuid;
      size_bytes:=(p_data->>'file_size')::bigint;
      ext:=case p_data->>'mime_type' when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/webp' then 'webp' when 'application/pdf' then 'pdf' end;
      if request is null or ext is null or size_bytes is null or size_bytes not between 1 and 5242880
        or coalesce(p_data->>'upload_type','') not in ('before','after','checklist','document')
        or (p_data->>'upload_type' in ('before','after') and ext='pdf') then
        raise exception using errcode='22023',message='Valid evidence type MIME and size required';
      end if;
      if p_data->>'upload_type' in ('before','after') then
        pair:=(p_data->>'pair_id')::uuid; pair_order:=(p_data->>'pair_order')::integer;
        if pair is null or pair_order is null or pair_order not between 1 and 100 then
          raise exception using errcode='22023',message='Pair identity/order required';
        end if;
      end if;
      expected_path:=prefix||case when p_data->>'upload_type' in ('before','after') then p_data->>'upload_type' else 'documents' end||'/'||request::text||'.'||ext;
      if p_data->>'storage_path' is distinct from expected_path then
        raise exception using errcode='42501',message='Server-issued object path required';
      end if;
      -- Canonicalize before BOTH storage and replay comparison. Metadata is
      -- recursively stripped below; document null pair fields must match it.
      fingerprint:=jsonb_strip_nulls(jsonb_build_object('upload_type',p_data->>'upload_type','mime_type',p_data->>'mime_type',
        'file_size',size_bytes,'original_filename',p_data->>'original_filename',
        'storage_path',expected_path,'pair_id',pair,'pair_order',pair_order));
      select * into u from public.client_deep_cleaning_uploads where submission_id=d.id
        and metadata->>'request_id'=request::text for update;
      if found then
        if u.metadata->'intent_request' is distinct from fingerprint
          or (p_data->>'upload_id' is not null and u.id<>(p_data->>'upload_id')::uuid) then
          raise exception using errcode='23505',message='Upload request payload changed';
        end if;
      else
        if p_data->>'upload_id' is not null then raise exception using errcode='40001',message='Original intent unavailable'; end if;
        insert into public.client_deep_cleaning_uploads(submission_id,upload_type,storage_bucket,storage_path,
          original_filename,mime_type,file_size,sequence_no,uploaded_by_user_id,upload_status,metadata)
        values(d.id,p_data->>'upload_type','client-deep-cleaning-uploads',expected_path,
          p_data->>'original_filename',p_data->>'mime_type',size_bytes,
          (select count(*)+1 from public.client_deep_cleaning_uploads where submission_id=d.id),p_auth,'pending',
          jsonb_strip_nulls(jsonb_build_object('contract_version',contract,'request_id',request,
            'intent_request',fingerprint,'pair_id',pair,'pair_order',pair_order))) returning * into u;
      end if;
      update public.client_deep_cleaning_submissions set status='uploading' where id=d.id and status='draft';
      result:=to_jsonb(u);
    elsif p_action in ('complete','retire') then
      select * into u from public.client_deep_cleaning_uploads where id=(p_data->>'upload_id')::uuid
        and submission_id=d.id for update;
      if not found then
        if p_action='retire' then
          select * into retired from public.evidence_storage_retirements where bucket='client-deep-cleaning-uploads'
            and evidence_id=(p_data->>'upload_id')::uuid and parent_id=d.id and owner_id=p_auth;
          if found then result:=jsonb_build_object('storage_bucket',retired.bucket,'storage_path',retired.path); end if;
        end if;
        if result is null then raise exception using errcode='42501',message='Owned intent required'; end if;
      else
        if u.uploaded_by_user_id is distinct from p_auth or u.storage_bucket<>'client-deep-cleaning-uploads'
          or left(u.storage_path,length(prefix))<>prefix or u.metadata->>'contract_version' is distinct from contract then
          raise exception using errcode='42501',message='Owned server-issued object required';
        end if;
        if p_action='complete' then
          if p_data->>'storage_bucket' is distinct from u.storage_bucket or p_data->>'storage_path' is distinct from u.storage_path
            or p_data->>'mime_type' is distinct from u.mime_type or (p_data->>'file_size')::bigint is distinct from u.file_size
            or p_data->>'upload_type' is distinct from u.upload_type then
            raise exception using errcode='42501',message='Intent metadata mismatch';
          end if;
          select metadata into object_metadata from storage.objects where bucket_id=u.storage_bucket and name=u.storage_path;
          if not found then raise exception using errcode='P0002',message='Storage object missing'; end if;
          if (object_metadata->>'size')::bigint is distinct from u.file_size or
            lower(coalesce(object_metadata->>'mimetype',object_metadata->>'contentType',''))<>lower(u.mime_type) then
            raise exception using errcode='22023',message='Stored object MIME/size mismatch';
          end if;
          if u.upload_status='pending' then
            update public.client_deep_cleaning_uploads set upload_status='uploaded',uploaded_at=clock_timestamp()
              where id=u.id returning * into u;
          end if;
          result:=to_jsonb(u);
        else
          -- Existing trigger locks parent and permanently tombstones the path.
          -- Never remove Storage before this transaction commits.
          delete from public.client_deep_cleaning_uploads where id=u.id;
          if not exists(select 1 from public.evidence_storage_retirements where bucket=u.storage_bucket
            and path=u.storage_path and evidence_id=u.id and parent_id=d.id and owner_id=p_auth) then
            raise exception using errcode='40001',message='Retirement not confirmed';
          end if;
          result:=to_jsonb(u);
        end if;
      end if;
    elsif p_action='finalize' then
      if d.deep_cleaning_date is null or d.deep_cleaning_date>(clock_timestamp() at time zone 'Asia/Kolkata')::date then
        raise exception using errcode='22023',message='Valid actual date required';
      end if;
      -- Parent lock serializes intents/completion/retirement and finalization.
      if exists(select 1 from public.client_deep_cleaning_uploads where submission_id=d.id and upload_status is distinct from 'uploaded')
        or not exists(select 1 from public.client_deep_cleaning_uploads where submission_id=d.id and upload_type='before')
        or not exists(select 1 from public.client_deep_cleaning_uploads where submission_id=d.id and upload_type='after')
        or (select count(*) from public.client_deep_cleaning_uploads where submission_id=d.id and upload_type in ('checklist','document'))<>1 then
        raise exception using errcode='22023',message='Complete pairs and exactly one document required';
      end if;
      if exists(select 1 from public.client_deep_cleaning_uploads where submission_id=d.id and upload_type in ('before','after')
        group by metadata->>'pair_id' having nullif(metadata->>'pair_id','') is null
          or count(*) filter(where upload_type='before')<>1 or count(*) filter(where upload_type='after')<>1
          or count(distinct metadata->>'pair_order')<>1 or min((metadata->>'pair_order')::int)<1)
        or (select count(distinct metadata->>'pair_id')<>count(distinct metadata->>'pair_order')
          from public.client_deep_cleaning_uploads where submission_id=d.id and upload_type in ('before','after')) then
        raise exception using errcode='22023',message='Complete ordered pairs required';
      end if;
      if exists(select 1 from public.client_deep_cleaning_uploads evidence_upload where submission_id=d.id and (
        evidence_upload.uploaded_by_user_id is distinct from p_auth or evidence_upload.storage_bucket<>'client-deep-cleaning-uploads'
        or evidence_upload.upload_type not in ('before','after','checklist','document')
        or left(evidence_upload.storage_path,length(prefix))<>prefix or evidence_upload.file_size not between 1 and 5242880
        or evidence_upload.metadata->>'contract_version' is distinct from contract
        or (evidence_upload.upload_type in ('before','after') and evidence_upload.mime_type not in ('image/jpeg','image/png','image/webp'))
        or (evidence_upload.upload_type in ('checklist','document') and evidence_upload.mime_type not in ('image/jpeg','image/png','image/webp','application/pdf'))
        or not exists(select 1 from storage.objects o where o.bucket_id=evidence_upload.storage_bucket and o.name=evidence_upload.storage_path
          and (o.metadata->>'size')::bigint=evidence_upload.file_size
          and lower(coalesce(o.metadata->>'mimetype',o.metadata->>'contentType',''))=lower(evidence_upload.mime_type)))) then
        raise exception using errcode='22023',message='Evidence object validation failed';
      end if;
      stamp:=clock_timestamp();
      update public.client_deep_cleaning_submissions set status='submitted',submitted_at=stamp,final_outcome='Completed'
        where id=d.id returning * into d;
      -- No assignment to deep_cleaning_date. No schedule statement in this RPC.
      result:=to_jsonb(d);
    end if;
  end if;
  perform public.rpc_combined_release_end(token,p_actor);
  return jsonb_build_object('contract_version',contract,'record',result);
end $function$;
COMMIT;
