-- Review-only scope-specific import; existing global imports and employee roles unchanged.
begin;
CREATE FUNCTION public.rpc_retail_mepc_fault_import(p_actor uuid, p_rows jsonb, p_file_name text, p_sheet_name text, p_metadata jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare p public.profiles%rowtype;b public.fault_tracker_import_batches%rowtype;n integer; scoped_states text[];
begin
 select * into p from public.profiles where id=p_actor;
 if not found or p.role<>'MIS_MEPC' or p.is_active is not true or p.web_access_enabled is not true or upper(coalesce(p.status,'Active'))<>'ACTIVE' or regexp_replace(upper(coalesce(p.business,'')),'[^A-Z0-9]','','g') not in ('RELIANCE','RELIANCERETAIL') or not public.retail_mis_allowed(p_actor,'fault',null,true) then raise exception using errcode='42501',message='Verified Retail MEPC MIS editor required';end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 20000 then raise exception using errcode='22023',message='Invalid import rows';end if;
 perform pg_advisory_xact_lock(hashtextextended('fault-tracker-import:Reliance Retail IFMS',0));
 -- Every row must resolve to a unique active canonical store in an assigned state.
 -- Reject the entire workbook rather than silently importing only some states.
 if exists(select 1 from jsonb_populate_recordset(null::public.fault_tracker_tickets,p_rows) r
 where coalesce(btrim(r.ticket_no),'')='' or coalesce(btrim(r.store_code),'')='' or r.is_active is false
 or (select count(*) from public.reliance_retail_store_master m where upper(btrim(m.store_code))=upper(btrim(r.store_code)))<>1
 or not exists(select 1 from public.reliance_retail_store_master m where upper(btrim(m.store_code))=upper(btrim(r.store_code)) and m.status='Active' and public.retail_mis_allowed(p_actor,'fault',m.state,true))) then raise exception using errcode='42501',message='Workbook contains unknown, inactive or out-of-state stores; no tickets imported';end if;
 select array_agg(distinct m.state order by m.state) into scoped_states from jsonb_populate_recordset(null::public.fault_tracker_tickets,p_rows) r
 join public.reliance_retail_store_master m on upper(btrim(m.store_code))=upper(btrim(r.store_code));
 if coalesce(cardinality(scoped_states),0)=0 then raise exception using errcode='22023',message='A complete assigned-state pending dump is required';end if;
 insert into public.fault_tracker_import_batches(uploaded_by_auth_user_id,uploaded_by_employee_code,uploaded_by_name,uploaded_by_role,source_name,original_file_name,sheet_name,ticket_count,metadata,imported_at)
 values(p.auth_user_id,p.employee_code,coalesce(p.full_name,p.display_name,p.email),p.role,'Reliance Retail IFMS',p_file_name,p_sheet_name,jsonb_array_length(p_rows),coalesce(p_metadata,'{}')||jsonb_build_object('mepc_scoped_states',to_jsonb(scoped_states)),clock_timestamp()) returning * into b;
 insert into public.fault_tracker_tickets(import_batch_id,ticket_no,created_at_source,updated_at_source,store_code,store_name,city,state_code,state_label,category,category_group,stage,stage_group,ageing_days,ageing_bucket,supervisor_name,supervisor_employee_code,supervisor_mobile,supervisor_email,vendor_name,vendor_code,remarks,raw_row,metadata,is_active)
 select b.id,r.ticket_no,r.created_at_source,r.updated_at_source,m.store_code,m.store_name,r.city,case m.state when 'KA' then 'KN' when 'AP-1' then 'AP1' when 'AP-2' then 'AP2' when 'PY' then 'TN' else m.state end,m.state,r.category,r.category_group,r.stage,r.stage_group,r.ageing_days,r.ageing_bucket,r.supervisor_name,r.supervisor_employee_code,r.supervisor_mobile,r.supervisor_email,r.vendor_name,r.vendor_code,r.remarks,coalesce(r.raw_row,'{}'),coalesce(r.metadata,'{}'),coalesce(r.is_active,true)
 from jsonb_populate_recordset(null::public.fault_tracker_tickets,p_rows) r join public.reliance_retail_store_master m on upper(btrim(m.store_code))=upper(btrim(r.store_code));
 get diagnostics n=row_count;
 if n<>b.ticket_count then raise exception 'Incomplete import';end if;
 return to_jsonb(b);
end $function$;
revoke all on function public.rpc_retail_mepc_fault_import(uuid,jsonb,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rpc_retail_mepc_fault_import(uuid,jsonb,text,text,jsonb) to service_role;
commit;
