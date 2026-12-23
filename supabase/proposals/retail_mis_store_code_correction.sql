-- Controlled store code correction: the registered canonical identity stays
-- stable, a corrected/current display code is linked as an alternate.
-- Every historical operational record and AOP row remains untouched.
-- Apply after the alternate-code identity guard; never alter role or state scope.
begin;
do $patch$
declare f text; old_fragment text; new_fragment text;
begin
 if not exists(select 1 from pg_trigger where tgrelid='public.reliance_retail_store_master'::regclass and tgname='trg_retail_guard_alternate_store_codes' and not tgisinternal and tgenabled<>'D') then
  raise exception 'Reviewed alternate store-code identity guard required';
 end if;
 f:=pg_get_functiondef('public.retail_hk_store_rows_v2(text[])'::regprocedure);
 if strpos(f,'''preferred_store_code''')=0 then
  old_fragment:='''store_code'',s.store_code,';
  new_fragment:=old_fragment||'''preferred_store_code'',case when public.retail_store_code_matches(s.store_code,s.metadata,s.metadata->>''preferred_store_code'') then s.metadata->>''preferred_store_code'' else s.store_code end,';
  if strpos(f,old_fragment)=0 then raise exception 'Store row contract changed';end if;
  f:=replace(f,old_fragment,new_fragment);
  if strpos(f,'''alternate_store_codes''')=0 then
   f:=replace(f,'''store_name'',s.store_name','''alternate_store_codes'',coalesce(s.metadata->''alternate_store_codes'',''[]''::jsonb),''store_name'',s.store_name');
  end if;
  execute f;
 end if;
 f:=pg_get_functiondef('public.rpc_retail_hk_store_master_v2(uuid,uuid,text,jsonb)'::regprocedure);
 if strpos(f,'''preferred_store_code''')=0 then
  old_fragment:='''confirm_backdate'',''mode''';
  if strpos(f,old_fragment)=0 then raise exception 'Store save field contract changed';end if;
  f:=replace(f,old_fragment,old_fragment||',''preferred_store_code''');
  old_fragment:='change_mode:=p_data->>''mode'';';
  new_fragment:=old_fragment||$insert$
 if p_data?'preferred_store_code' and (change_mode is distinct from 'edit' or p_data?'hk_aop' or p_data?'mepc_aop' or p_data?'store_code' or p_data?'state') then
   raise exception using errcode='22023',message='Save the store-code correction separately from AOP or geography';
 end if;
$insert$;
  if strpos(f,old_fragment)=0 then raise exception 'Store save mode contract changed';end if;
  f:=replace(f,old_fragment,new_fragment);
  old_fragment:='  if change_mode=''edit'' then';
  new_fragment:=old_fragment||$insert$
   if p_data?'preferred_store_code' then
    code:=upper(btrim(p_data->>'preferred_store_code'));
    if coalesce(code,'') !~ '^[A-Z0-9][A-Z0-9_-]{0,99}$' then raise exception using errcode='22023',message='Enter a valid corrected store code';end if;
    if code is distinct from coalesce(s.metadata->>'preferred_store_code',upper(btrim(s.store_code))) then
     update public.reliance_retail_store_master
     set metadata=jsonb_set(jsonb_set(coalesce(metadata,'{}'::jsonb),'{alternate_store_codes}'::text[],
       case when code=upper(btrim(store_code)) or coalesce(metadata->'alternate_store_codes','[]'::jsonb) ? code
            then coalesce(metadata->'alternate_store_codes','[]'::jsonb)
            else coalesce(metadata->'alternate_store_codes','[]'::jsonb)||jsonb_build_array(code) end,true),
       '{preferred_store_code}',to_jsonb(code),true),updated_at=clock_timestamp()
     where id=s.id returning * into s;
    end if;
   end if;
$insert$;
  -- Explicitly require a single matching edit branch.
  if length(f)-length(replace(f,old_fragment,''))<>length(old_fragment) then raise exception 'Store edit contract changed';end if;
  f:=replace(f,old_fragment,new_fragment);
  old_fragment:='''store_name'',before_store->''store_name''';
  new_fragment:='''store_code'',before_store->''store_code'',''preferred_store_code'',coalesce(before_store->''metadata''->''preferred_store_code'',before_store->''store_code''),''alternate_store_codes'',coalesce(before_store->''metadata''->''alternate_store_codes'',''[]''::jsonb),'||old_fragment;
  if strpos(f,old_fragment)=0 then raise exception 'Store audit contract changed';end if;
  f:=replace(f,old_fragment,new_fragment);
  f:=replace(f,'''actor_role'',''MIS_HK''','''actor_role'',(select role from public.profiles where id=p_actor)');
  old_fragment:='lower((value->>''store_code'')||'' ''||(value->>''store_name''))';
  if strpos(f,old_fragment)>0 then f:=replace(f,old_fragment,'lower((value->>''store_code'')||'' ''||(value->>''store_name'')||'' ''||coalesce(value->>''alternate_store_codes'',''''))');end if;
  if strpos(f,'coalesce(value->>''alternate_store_codes'','''')')=0 then raise exception 'Alternate code search contract missing';end if;
  execute f;
 end if;
end $patch$;
commit;

