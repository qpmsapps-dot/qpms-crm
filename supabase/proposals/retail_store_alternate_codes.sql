-- One physical store / one AOP. Owner-managed alternate codes live in the
-- canonical store's metadata; no alias row is added to the Store Master.
begin;
create or replace function public.retail_store_code_matches(p_primary text,p_metadata jsonb,p_code text)
returns boolean language sql immutable set search_path=pg_catalog,public as $$
 select coalesce(nullif(upper(btrim(p_code)),'') is not null and
  (upper(btrim(p_primary))=upper(btrim(p_code)) or
   (jsonb_typeof(p_metadata->'alternate_store_codes')='array' and
    (p_metadata->'alternate_store_codes') ? upper(btrim(p_code)))),false)
$$;
revoke all on function public.retail_store_code_matches(text,jsonb,text) from public,anon,authenticated;
grant execute on function public.retail_store_code_matches(text,jsonb,text) to service_role;

-- All canonical inserts/alias edits serialize. An alternate code can never
-- become a second physical identity. Do not rewrite old store/AOP rows.
create or replace function public.retail_guard_alternate_store_codes()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare aliases jsonb:=coalesce(new.metadata->'alternate_store_codes','[]'::jsonb); candidate text;
begin
 if tg_op='UPDATE' and new.store_code is not distinct from old.store_code and
    new.metadata->'alternate_store_codes' is not distinct from old.metadata->'alternate_store_codes' then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('retail-store-code-alias-identity',0));
 if jsonb_typeof(aliases)<>'array' or jsonb_array_length(aliases)>20 then
   raise exception using errcode='22023',message='Alternate store codes must be a bounded array';
 end if;
 if exists(select 1 from jsonb_array_elements(aliases) a where jsonb_typeof(a)<>'string' or (a#>>'{}') !~ '^[A-Z0-9][A-Z0-9_-]{0,99}$' or a#>>'{}'=upper(btrim(new.store_code)))
 or (select count(*) from jsonb_array_elements_text(aliases))<>(select count(distinct a) from jsonb_array_elements_text(aliases) a) then
   raise exception using errcode='22023',message='Alternate store codes must be unique normalized codes';
 end if;
 for candidate in select upper(btrim(new.store_code)) union select value from jsonb_array_elements_text(aliases)
 loop
   if exists(select 1 from public.reliance_retail_store_master s where s.id is distinct from new.id
     and public.retail_store_code_matches(s.store_code,s.metadata,candidate)) then
      raise exception using errcode='23505',message='Store Code already belongs to another canonical store';
   end if;
 end loop;
 return new;
end $$;
revoke all on function public.retail_guard_alternate_store_codes() from public,anon,authenticated,service_role;
drop trigger if exists trg_retail_guard_alternate_store_codes on public.reliance_retail_store_master;
create trigger trg_retail_guard_alternate_store_codes before insert or update of store_code,metadata
on public.reliance_retail_store_master for each row execute function public.retail_guard_alternate_store_codes();

-- Preserve deployed security definer RPCs, signatures, grants, and all other
-- behavior; make only the explicit, verified code-match/search substitutions.
do $patch$
declare fn regprocedure; before_text text; after_text text; spec record;
begin
 for spec in select * from (values
  ('public.retail_hk_store_rows_v2(text[])','''store_code'',s.store_code,''store_name''','''store_code'',s.store_code,''alternate_store_codes'',coalesce(s.metadata->''alternate_store_codes'',''[]''::jsonb),''store_name'''),
  ('public.rpc_retail_hk_store_master_v2(uuid,uuid,text,jsonb)','lower((value->>''store_code'')||'' ''||(value->>''store_name''))','lower((value->>''store_code'')||'' ''||(value->>''store_name'')||'' ''||coalesce(value->>''alternate_store_codes'',''''))'),
  ('public.rpc_retail_mis_report(uuid,text,date,date,text)','''store_code'',s.store_code,''store_name'',s.store_name,''state'',s.state,''status'',s.status','''store_code'',s.store_code,''alternate_store_codes'',coalesce(s.metadata->''alternate_store_codes'',''[]''::jsonb),''store_name'',s.store_name,''state'',s.state,''status'',s.status'),
  ('public.rpc_retail_mis_report(uuid,text,date,date,text)','upper(btrim(s.store_code))=upper(btrim(t.store_code))','public.retail_store_code_matches(s.store_code,s.metadata,t.store_code)'),
  ('public.rpc_retail_fault_update(uuid,uuid,text,text,timestamp with time zone,uuid)','upper(btrim(s.store_code))=upper(btrim(t.store_code))','public.retail_store_code_matches(s.store_code,s.metadata,t.store_code)'),
  ('public.retail_mis_fault_update(uuid,uuid,text,text,timestamp with time zone,uuid)','upper(btrim(s.store_code))=upper(btrim(t.store_code))','public.retail_store_code_matches(s.store_code,s.metadata,t.store_code)'),
  ('public.rpc_retail_mepc_fault_import(uuid,jsonb,text,text,jsonb)','upper(btrim(m.store_code))=upper(btrim(r.store_code))','public.retail_store_code_matches(m.store_code,m.metadata,r.store_code)'),
  ('public.rpc_retail_mepc_fault_import(uuid,jsonb,text,text,jsonb)','r.updated_at_source,m.store_code,m.store_name','r.updated_at_source,upper(btrim(r.store_code)),m.store_name'),
  ('public.fault_tracker_verified_updates(uuid)','upper(btrim(s.store_code))=upper(btrim(target.store_code))','public.retail_store_code_matches(s.store_code,s.metadata,target.store_code)'),
  ('public.fault_tracker_verified_updates(uuid)','upper(btrim(x.store_code))=upper(btrim(target.store_code))','public.retail_store_code_matches(x.store_code,x.metadata,target.store_code)'),
  ('public.fault_tracker_verified_updates(uuid)','upper(btrim(original.store_code))=upper(btrim(target.store_code))','public.retail_store_code_matches(s.store_code,s.metadata,original.store_code)'),
  ('public.fault_tracker_verified_updates(uuid)','upper(btrim(target.ticket_no)),upper(btrim(target.store_code)),s.id','upper(btrim(target.ticket_no)),upper(btrim(original.store_code)),s.id')
 ) as patches(signature,old_fragment,new_fragment)
 loop
   fn:=to_regprocedure(spec.signature);
   if fn is null then raise exception 'Required reviewed function missing: %',spec.signature;end if;
   before_text:=pg_get_functiondef(fn);
   if strpos(before_text,spec.new_fragment)>0 and strpos(before_text,spec.old_fragment)=0 then continue; end if;
   after_text:=replace(before_text,spec.old_fragment,spec.new_fragment);
   if after_text=before_text then raise exception 'Reviewed source fragment missing: %',spec.signature;end if;
   execute after_text;
 end loop;
end $patch$;
commit;
