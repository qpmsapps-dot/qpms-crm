CREATE OR REPLACE FUNCTION public.retail_cleaning_executor_v1(p_schedule uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare c public.client_deep_cleaning_schedules%rowtype; s public.reliance_retail_store_master%rowtype; f public.profiles%rowtype; owner_info jsonb; candidate uuid; geography text; fo_state text;
begin
 select * into c from public.client_deep_cleaning_schedules where id=p_schedule;
 if not found then return null; end if;
 if c.status in ('Completed','Not Done') then
  return coalesce((c.metadata->>'executor_profile_id')::uuid,c.assigned_fo_profile_id);
 end if;
 if c.status not in ('Planned','Scheduled') then return null; end if;
 select * into s from public.reliance_retail_store_master where id=c.retail_store_id;
 if upper(s.status) is distinct from 'ACTIVE' then return null; end if;
 geography:=case upper(s.state) when 'KN' then 'KA' else upper(s.state) end;
 if geography in ('TN','PY') then
  owner_info:=public.retail_unified_owner(s.id,now());
  if coalesce((owner_info->>'known')::boolean,false) is not true then return null; end if;
  candidate:=(owner_info->>'fo_profile_id')::uuid;
 else
  -- Explicit schedule or store assignment only. No state-wide FO fallback.
  candidate:=coalesce(c.assigned_fo_profile_id,s.assigned_fo_profile_id);
 end if;
 select * into f from public.profiles where id=candidate;
 fo_state:=case upper(f.state) when 'KN' then 'KA' when 'PY' then 'TN' else upper(f.state) end;
 if upper(f.status) is distinct from 'ACTIVE' or coalesce((to_jsonb(f)->>'is_active')::boolean,false)=false or upper(regexp_replace(coalesce(f.role,''),'[^a-zA-Z]','','g')) not in ('FO','FIELDOFFICER')
  or upper(regexp_replace(coalesce(f.business,''),'[^a-zA-Z]','','g')) not in ('RELIANCE','RELIANCERETAIL') or f.auth_user_id is null
  or geography not in ('TN','PY','KA','KL','TG','AP-1','AP-2') or fo_state is distinct from (case when geography='PY' then 'TN' else geography end) then return null; end if;
 return candidate;
end $function$

