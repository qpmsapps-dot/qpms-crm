CREATE OR REPLACE FUNCTION public.rpc_client_cleaning_store_lock_v1(p_actor uuid, p_auth uuid, p_store uuid, p_code text)
 RETURNS reliance_retail_store_master
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  actor public.profiles%rowtype; s public.reliance_retail_store_master%rowtype;
  grant_row record; geo text; actor_geo text; token uuid:=gen_random_uuid();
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
  if not found or upper(regexp_replace(actor.role,'[^a-zA-Z]','','g')) not in ('FO','FIELDOFFICER')
    or upper(regexp_replace(actor.business,'[^a-zA-Z]','','g')) not in ('RELIANCE','RELIANCERETAIL') then
    raise exception using errcode='42501',message='Active authenticated Retail FO required';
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
    or not (actor_geo=geo or (actor_geo='AP' and geo in ('AP1','AP2'))) then
    raise exception using errcode='42501',message='Authorized active Store Master store required';
  end if;
  perform public.rpc_combined_release_end(token,p_actor);
  return s;
end $function$

