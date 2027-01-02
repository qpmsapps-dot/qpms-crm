do $$ declare v_coo constant uuid:='163511d6-932b-49cc-91d5-de94d0095655'; s text;
begin
 if exists(select 1 from baseline b where b.id<>v_coo and
 (b.unified is distinct from public.retail_unified_access(b.id,b.state,b.action)
  or b.ops is distinct from public.retail_operations_access(b.id,b.state,b.action<>'view'))) then
 raise exception 'Another role changed';end if;
 foreach s in array array['TN','PY','KA','KL','TG','AP-1','AP-2'] loop
  if not public.retail_unified_access(v_coo,s,'view') or not public.retail_operations_access(v_coo,s,false) then raise exception 'Read denied %',s;end if;
  if public.retail_unified_access(v_coo,s,'edit') or public.retail_unified_access(v_coo,s,'review') or public.retail_operations_access(v_coo,s,true) then raise exception 'COO write granted %',s;end if;
 end loop;
 if not public.retail_unified_access(v_coo,null,'view') or not public.retail_operations_access(v_coo,null,false)
 or public.retail_unified_access(v_coo,'__ALL__','view') or public.retail_unified_access(v_coo,'UNKNOWN','view')
 or public.retail_operations_access(v_coo,null,true) then raise exception 'Global/read-only boundary failure';end if;
 update profiles set web_access_enabled=false where id=v_coo;
 if public.retail_unified_access(v_coo,'TN','view') or public.retail_operations_access(v_coo,'TN',false) then raise exception 'Disabled web access accepted';end if;
 update profiles set web_access_enabled=true,is_active=false where id=v_coo;
 if public.retail_unified_access(v_coo,'TN','view') then raise exception 'Inactive accepted';end if;
 update profiles set is_active=true,role='COO' where id=v_coo;
 if has_function_privilege('anon','public.retail_coo_report_access(uuid,text)','execute')
 or has_function_privilege('authenticated','public.retail_coo_report_access(uuid,text)','execute')
 or has_function_privilege('service_role','public.retail_coo_report_access(uuid,text)','execute') then raise exception 'Helper exposed';end if;
end $$;
